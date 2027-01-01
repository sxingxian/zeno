import { errorMessage } from '@zeno/ui';

/** Supabase allows so many new guests an hour from one address, which everyone on the same Wi-Fi shares. */
export function isGuestLimit(e: unknown): boolean {
  const err = (e ?? {}) as { code?: string; status?: number; message?: string };
  return (
    err.status === 429 || err.code === 'over_request_rate_limit' || /rate limit/i.test(err.message ?? '')
  );
}

/**
 * Why guest mode didn't start. The code is shown under the message so the
 * owner can match it to a setting (see docs/deployment.md, Supabase).
 */
export function guestError(e: unknown): { text: string; code: string } {
  const err = (e ?? {}) as { code?: string; status?: number; message?: string; name?: string };
  const msg = err.message ?? '';
  if (msg === 'challenge_failed' || /captcha/i.test(msg) || err.code === 'captcha_failed')
    return {
      text: 'The quick security check didn’t go through. Refresh the page and try again.',
      code: err.code ?? (msg === 'challenge_failed' ? 'turnstile_failed' : 'captcha_failed'),
    };
  if (err.code === 'anonymous_provider_disabled' || /anonymous sign-ins are disabled/i.test(msg))
    return {
      text: 'Guest mode is switched off right now. Create a free account to start scanning.',
      code: 'anonymous_provider_disabled',
    };
  if (err.name === 'AuthRetryableFetchError' || e instanceof TypeError)
    return { text: errorMessage('network'), code: 'network' };
  return { text: errorMessage('request_failed'), code: err.code ?? (msg.slice(0, 60) || 'unknown') };
}
