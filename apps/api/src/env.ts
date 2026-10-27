import type { Tier } from '@zeno/core';

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  AI: Ai;
  SCAN_BURST: RateLimiter;
  API_BURST: RateLimiter;
  SENSITIVE_BURST: RateLimiter;

  ENVIRONMENT: 'production' | 'staging' | 'development';
  SUPABASE_URL: string;
  SUPABASE_PUBLISHABLE_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  /** Only for projects still on the legacy shared JWT secret. New projects verify with JWKS. */
  SUPABASE_JWT_SECRET?: string;

  APP_ORIGIN: string;
  SITE_ORIGIN: string;
  ADMIN_ORIGIN: string;
  EMAIL_FROM: string;
  /** Where replies to Zeno emails go. */
  EMAIL_REPLY_TO?: string;

  OCR_MODEL: string;
  OCR_STRUCTURE_MODEL: string;
  /** Second vision model, raced against OCR_MODEL when it is slow or fails. Empty to turn off. */
  OCR_FALLBACK_MODEL?: string;

  /** Live and test keys side by side (sk_live_… / sk_test_…), each with its webhook secret. */
  STRIPE_SECRET_KEY_LIVE?: string;
  STRIPE_SECRET_KEY_TEST?: string;
  STRIPE_WEBHOOK_SECRET_LIVE?: string;
  STRIPE_WEBHOOK_SECRET_TEST?: string;
  /** Older single key + secret: used for whichever mode the key belongs to. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;

  RESEND_API_KEY: string;
  IP_HASH_SECRET: string;
  /** Turnstile secret, checked by the API before it emails a sign-in code. Required in production. */
  TURNSTILE_SECRET_KEY?: string;
  /** Key for sign-in code HMACs. Optional: derived from IP_HASH_SECRET when not set. */
  CODE_HMAC_SECRET?: string;
  /**
   * Workers Builds deploy hook for the zeno-site Worker (secret). Called when an owner saves
   * Plus prices or the Lifetime sale, so the landing page and its search data show them.
   */
  SITE_DEPLOY_HOOK_URL?: string;
  /** Resend webhook signing secret (whsec_…), for bounces of legal notice emails. Optional. */
  RESEND_WEBHOOK_SECRET?: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
  aal: 'aal1' | 'aal2';
  isAnonymous: boolean;
  /** When an authenticator code was last entered in this session (seconds), if ever. */
  totpAt: number | null;
  /** Raw access token, used to make RLS-enforced calls on the user's behalf. */
  token: string;
}

export interface Variables {
  requestId: string;
  ipHash: string;
  user: AuthUser;
  tier: Tier;
  adminRole: 'owner' | 'support' | 'compliance' | 'viewer';
}

export type AppEnv = { Bindings: Env; Variables: Variables };
