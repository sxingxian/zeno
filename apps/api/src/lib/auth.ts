import type { MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, decodeProtectedHeader, errors, jwtVerify, type JWTPayload } from 'jose';
import type { AppEnv, AuthUser, Env } from '../env';
import { ApiError, forbidden, unauthorized } from './http';
import { assertTermsAccepted, termsExempt } from './legal-gate';
import { serviceClient, supabaseOrigin, userClient } from './supabase';

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export function jwks(env: Env) {
  const url = `${supabaseOrigin(env)}/auth/v1/.well-known/jwks.json`;
  let set = jwksCache.get(url);
  if (!set) {
    set = createRemoteJWKSet(new URL(url), { cooldownDuration: 30_000, cacheMaxAge: 600_000 });
    jwksCache.set(url, set);
  }
  return set;
}

interface SupabaseClaims extends JWTPayload {
  email?: string;
  role?: string;
  aal?: string;
  is_anonymous?: boolean;
  /** How and when the session was confirmed, e.g. [{ method: 'totp', timestamp: 1730000000 }]. */
  amr?: { method?: string; timestamp?: number }[];
}

/**
 * Why a token was refused. Codes name the setting to check; none of them
 * reveal a secret. A forged or tampered token simply gets "invalid_token".
 */
function tokenFailure(e: unknown, alg: string | undefined): string {
  if (e instanceof Error && e.message === 'jwt_secret_needed') return 'jwt_secret_needed';
  if (e instanceof errors.JWTExpired) return 'token_expired';
  if (e instanceof errors.JWTClaimValidationFailed && e.claim === 'iss') return 'token_wrong_project';
  if (e instanceof errors.JWKSNoMatchingKey) return 'jwks_no_matching_key';
  if (e instanceof errors.JWKSTimeout || e instanceof errors.JWKSInvalid || e instanceof TypeError)
    return 'jwks_unavailable';
  if (e instanceof errors.JWSSignatureVerificationFailed && alg === 'HS256') return 'jwt_secret_mismatch';
  return 'invalid_token';
}

export async function verifyAccessToken(env: Env, token: string): Promise<AuthUser> {
  const options = { issuer: `${supabaseOrigin(env)}/auth/v1`, audience: 'authenticated' };
  let payload: SupabaseClaims;
  let alg: string | undefined;
  try {
    // Pick the check by the token's own algorithm: projects on Supabase's signing keys
    // issue ES256/RS256 tokens (verified with the public JWKS); only legacy projects
    // issue HS256 tokens, which need SUPABASE_JWT_SECRET. A legacy secret left set on a
    // new project therefore can't lock everyone out.
    ({ alg } = decodeProtectedHeader(token));
    if (alg === 'HS256') {
      if (!env.SUPABASE_JWT_SECRET) throw new Error('jwt_secret_needed');
      ({ payload } = await jwtVerify<SupabaseClaims>(
        token,
        new TextEncoder().encode(env.SUPABASE_JWT_SECRET.trim()),
        { ...options, algorithms: ['HS256'] },
      ));
    } else {
      ({ payload } = await jwtVerify<SupabaseClaims>(token, jwks(env), {
        ...options,
        algorithms: ['ES256', 'RS256'],
      }));
    }
  } catch (e) {
    throw unauthorized(tokenFailure(e, alg));
  }
  if (!payload.sub || payload.role !== 'authenticated') throw unauthorized('invalid_token');
  const totp = (Array.isArray(payload.amr) ? payload.amr : [])
    .filter((a) => a?.method === 'totp' && Number.isFinite(a.timestamp))
    .map((a) => a.timestamp as number);
  return {
    id: payload.sub,
    email: payload.email ?? null,
    aal: payload.aal === 'aal2' ? 'aal2' : 'aal1',
    isAnonymous: payload.is_anonymous === true,
    totpAt: totp.length ? Math.max(...totp) : null,
    token,
  };
}

function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = header.match(/^Bearer\s+([A-Za-z0-9\-_.]+)$/);
  return m ? m[1]! : null;
}

/** Require a Supabase session. Guests (anonymous sessions) are allowed only when opted in. */
export function requireUser(opts: { allowGuest?: boolean } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = bearer(c.req.header('Authorization'));
    if (!token) throw unauthorized('missing_token');
    const user = await verifyAccessToken(c.env, token);
    if (user.isAnonymous && !opts.allowGuest) throw forbidden('account_required');
    if (!user.isAnonymous && !termsExempt(c.req.method, c.req.path))
      await assertTermsAccepted(c.env, user.id);
    c.set('user', user);
    await next();
  };
}

/**
 * Staff actions that change legal pages need an authenticator code entered in
 * the last few minutes, not just an AAL2 session from earlier in the day.
 */
export function assertRecentTotp(user: AuthUser, maxAgeSeconds = 300): void {
  const now = Math.floor(Date.now() / 1000);
  if (!user.totpAt || now - user.totpAt > maxAgeSeconds || user.totpAt > now + 60)
    throw new ApiError(403, 'step_up_required');
}

/**
 * Users who turned on an authenticator must be at AAL2 for anything that
 * touches their data. RLS enforces this too; this check covers service-role
 * paths and gives a clear error code the app can act on.
 */
export async function assertMfa(env: Env, user: AuthUser): Promise<void> {
  if (user.aal === 'aal2' || user.isAnonymous) return;
  const { data, error } = await userClient(env, user.token).rpc('mfa_satisfied');
  if (error) throw unauthorized('mfa_check_failed');
  if (data !== true) throw forbidden('mfa_required');
}

/** Staff only: AAL2 is mandatory and the role must be allowed. */
export function requireAdmin(roles: AppEnv['Variables']['adminRole'][]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = bearer(c.req.header('Authorization'));
    if (!token) throw unauthorized('missing_token');
    const user = await verifyAccessToken(c.env, token);
    if (user.isAnonymous) throw forbidden('admin_only');
    if (user.aal !== 'aal2') throw forbidden('mfa_required');
    const { data, error } = await serviceClient(c.env)
      .from('admin_roles')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle();
    // A failed lookup is a server problem, not "not staff": say so, so it can be fixed.
    if (error) throw new ApiError(503, 'staff_check_failed');
    if (!data) throw forbidden('admin_only');
    if (!roles.includes(data.role)) throw forbidden('role_not_allowed');
    c.set('user', user);
    c.set('adminRole', data.role);
    await next();
  };
}
