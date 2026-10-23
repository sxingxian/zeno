import { ApiRequestError, errorMessage } from '@zeno/ui';

const ADMIN_COPY: Record<string, string> = {
  admin_only: 'This account does not have admin access.',
  role_not_allowed: 'Your role can’t do this.',
  audit_failed: 'The change was not saved because it could not be logged.',
  invite_email_mismatch: 'This invite was sent to a different email address.',
  cannot_remove_self: 'You can’t remove yourself.',
  cannot_reset_self: 'You can’t reset your own authenticator here.',
  email_failed: 'The invite email could not be sent.',
  stripe_mode_not_ready:
    'That Stripe mode isn’t ready: add its key and webhook secret, then sync the prices.',
  price_not_set: 'Set the Plus price first.',
  billing_not_configured: 'Stripe isn’t connected yet. Add the Stripe keys to the API.',
  validation_failed: 'Please check the values and try again.',
};

export function apiError(e: unknown): string {
  const code = e instanceof ApiRequestError ? e.code : 'network';
  return ADMIN_COPY[code] ?? errorMessage(code);
}
