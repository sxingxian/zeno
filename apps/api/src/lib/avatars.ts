import type { Env } from '../env';
import { serviceClient } from './supabase';

/**
 * Profile pictures live in the private "avatars" bucket. Only the API touches
 * it (service role); people get short-lived signed links, and only for
 * themselves, their Zeno friends and people on a bill they share.
 */
export const AVATAR_BUCKET = 'avatars';
export const AVATAR_MAX_BYTES = 60 * 1024;
const TTL_SECONDS = 6 * 3600;
const PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f]{32}\.(jpg|webp)$/;

// Signed links are reused for a while so the browser can cache the image.
const signed = new Map<string, { url: string; until: number }>();

/** Signed links for the given storage paths (unknown or invalid paths are skipped). */
export async function signAvatars(
  env: Env,
  paths: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const now = Date.now();
  const need: string[] = [];
  for (const p of new Set(paths)) {
    if (!p || !PATH_RE.test(p)) continue;
    const hit = signed.get(p);
    if (hit && hit.until > now) out.set(p, hit.url);
    else need.push(p);
  }
  if (need.length === 0) return out;
  try {
    const { data } = await serviceClient(env).storage.from(AVATAR_BUCKET).createSignedUrls(need, TTL_SECONDS);
    for (const row of data ?? []) {
      if (!row.path || !row.signedUrl || row.error) continue;
      out.set(row.path, row.signedUrl);
      // Hand out the same link for up to 4 of its 6 hours.
      signed.set(row.path, { url: row.signedUrl, until: now + 4 * 3600 * 1000 });
    }
    if (signed.size > 2000) signed.clear();
  } catch (e) {
    // A missing picture falls back to the coloured initial.
    console.error('sign avatars failed', (e as Error).message);
  }
  return out;
}

/** user id → signed picture link, for the given accounts. */
export async function avatarsFor(env: Env, userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const byUser = new Map<string, string>();
  if (ids.length === 0) return byUser;
  const { data } = await serviceClient(env).from('profiles').select('id, avatar_path').in('id', ids);
  const rows = (data ?? []).filter((r) => r.avatar_path);
  if (rows.length === 0) return byUser;
  const urls = await signAvatars(
    env,
    rows.map((r) => r.avatar_path as string),
  );
  for (const r of rows) {
    const url = urls.get(r.avatar_path as string);
    if (url) byUser.set(r.id as string, url);
  }
  return byUser;
}

/** Remove every stored picture for an account (on replace or account deletion). */
export async function removeAvatars(env: Env, userId: string, keep?: string): Promise<void> {
  const store = serviceClient(env).storage.from(AVATAR_BUCKET);
  const { data } = await store.list(userId, { limit: 100 });
  const paths = (data ?? []).map((f) => `${userId}/${f.name}`).filter((p) => p !== keep);
  for (const p of paths) signed.delete(p);
  if (paths.length) await store.remove(paths);
}

export function newAvatarPath(userId: string, ext: 'jpg' | 'webp'): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${userId}/${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}.${ext}`;
}
