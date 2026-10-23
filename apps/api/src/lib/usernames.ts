import type { Env } from '../env';
import { serviceClient } from './supabase';

/** Usernames: 5–20 letters or digits, no symbols, compared without case. */
export const USERNAME_RE = /^[a-z0-9]{5,20}$/;

// Names people could mistake for Zeno itself or its staff.
const RESERVED = new Set([
  'admin',
  'administrator',
  'zeno',
  'zenoapp',
  'zenoteam',
  'support',
  'helpdesk',
  'staff',
  'system',
  'official',
  'moderator',
  'security',
  'billing',
  'midnightpoetry',
  'root',
  'owner',
  'noreply',
  'everyone',
]);

/** "@Alicia88 " → "alicia88"; null when it can't be a username. */
export function normaliseUsername(raw: string): string | null {
  const u = raw.trim().replace(/^@/, '').toLowerCase();
  return USERNAME_RE.test(u) ? u : null;
}

export function isReserved(u: string): boolean {
  return RESERVED.has(u) || /^zeno/.test(u) || /admin/.test(u);
}

/** The account with this username (service role; callers decide what to reveal). */
export async function findByUsername(
  env: Env,
  username: string,
): Promise<{ id: string; display_name: string | null; username: string } | null> {
  const { data } = await serviceClient(env)
    .from('profiles')
    .select('id, display_name, username')
    .eq('username', username)
    .maybeSingle();
  return (data as { id: string; display_name: string | null; username: string } | null) ?? null;
}

/** user id → username, for the given accounts. */
export async function usernamesFor(env: Env, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return out;
  const { data } = await serviceClient(env).from('profiles').select('id, username').in('id', unique);
  for (const r of data ?? []) if (r.username) out.set(r.id as string, r.username as string);
  return out;
}
