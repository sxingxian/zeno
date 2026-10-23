import { useTurnstile as useWidget } from '@zeno/ui';
import { config } from './config';

/** Cloudflare Turnstile with the app's site key. */
export function useTurnstile(enabled: boolean) {
  return useWidget(config.turnstileSiteKey, enabled);
}
