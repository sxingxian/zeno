import type { Env } from '../env';

const HOOK =
  /^https:\/\/api\.cloudflare\.com\/client\/v4\/workers\/builds\/deploy_hooks\/[A-Za-z0-9_-]{8,128}$/;

/**
 * Rebuild the landing site (zeno-site Worker) so the prices in its page,
 * structured data and llms.txt match what an owner just saved. Uses a
 * Cloudflare Workers Builds deploy hook. The hook URL is itself the
 * credential, so it lives only in the SITE_DEPLOY_HOOK_URL secret and is never
 * logged. Cloudflare drops a repeat while a build is still queued, so a burst
 * of saves gives one build. Never throws: a failed rebuild doesn't fail the save.
 */
export async function rebuildSite(env: Env): Promise<'started' | 'not_configured' | 'failed'> {
  const url = env.SITE_DEPLOY_HOOK_URL?.trim();
  if (!url) return 'not_configured';
  if (!HOOK.test(url)) {
    console.error('site_rebuild', 'SITE_DEPLOY_HOOK_URL is not a Workers Builds deploy hook URL');
    return 'failed';
  }
  try {
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000) });
    if (res.ok) return 'started';
    console.error('site_rebuild', `deploy hook answered ${res.status}`);
  } catch (e) {
    console.error('site_rebuild', e instanceof Error ? e.name : 'error');
  }
  return 'failed';
}
