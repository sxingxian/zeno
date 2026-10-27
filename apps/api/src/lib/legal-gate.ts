import type { Env } from '../env';
import { ApiError } from './http';
import { serviceClient } from './supabase';

/**
 * "Accept to continue": when an owner switched it on for a version of the
 * terms and its start date has passed, account holders who haven't accepted
 * get 428 terms_acceptance_required from everything except what they need to
 * read and accept the terms, take their data or leave.
 */
const EXEMPT: [method: string | '*', path: RegExp][] = [
  ['GET', /^\/v1\/me\/?$/],
  ['DELETE', /^\/v1\/me\/?$/],
  ['GET', /^\/v1\/me\/export$/],
  ['*', /^\/v1\/me\/legal(\/|$)/],
  ['POST', /^\/v1\/me\/pdpa$/],
  ['POST', /^\/v1\/billing\/portal$/],
  ['GET', /^\/v1\/scans\/quota$/],
  ['*', /^\/v1\/admin\//],
  ['*', /^\/v1\/auth\//],
];

export function termsExempt(method: string, path: string): boolean {
  return EXEMPT.some(([m, re]) => (m === '*' || m === method.toUpperCase()) && re.test(path));
}

const TTL = 60_000;
let anyRequired: { at: number; value: boolean } | null = null;
const okUsers = new Map<string, number>();

/** For tests. */
export function resetTermsGate() {
  anyRequired = null;
  okUsers.clear();
}

async function acceptanceInForce(env: Env): Promise<boolean> {
  if (anyRequired && Date.now() - anyRequired.at < TTL) return anyRequired.value;
  const { data, error } = await serviceClient(env)
    .from('legal_versions')
    .select('id')
    .eq('status', 'published')
    .eq('require_acceptance', true)
    .lte('effective_at', new Date().toISOString())
    .limit(1);
  // If the check itself fails, don't lock everyone out.
  if (error) {
    console.error('terms_gate_check_failed', error.code);
    anyRequired = { at: Date.now() - TTL + 10_000, value: false }; // try again in 10 s
    return false;
  }
  anyRequired = { at: Date.now(), value: (data ?? []).length > 0 };
  return anyRequired.value;
}

export async function assertTermsAccepted(env: Env, userId: string): Promise<void> {
  const ok = okUsers.get(userId);
  if (ok && Date.now() - ok < TTL) return;
  if (!(await acceptanceInForce(env))) return;
  const { data, error } = await serviceClient(env).rpc('legal_pending', { p_user: userId });
  if (error) {
    console.error('terms_gate_user_failed', error.code);
    return;
  }
  const required = (data as { acceptRequired?: unknown[] } | null)?.acceptRequired ?? [];
  if (required.length)
    throw new ApiError(428, 'terms_acceptance_required', undefined, { acceptRequired: required });
  if (okUsers.size > 5000) okUsers.clear();
  okUsers.set(userId, Date.now());
}

/** After someone accepts, let them straight through. */
export function markTermsAccepted(userId: string) {
  okUsers.set(userId, Date.now());
}
