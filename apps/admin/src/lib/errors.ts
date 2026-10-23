import { ApiRequestError, errorMessage } from '@zeno/ui';

const ADMIN_COPY: Record<string, string> = {
  admin_only: 'This account does not have admin access.',
  role_not_allowed: 'Your role can’t do this.',
  audit_failed: 'The change was not saved because it could not be logged.',
  invite_email_mismatch: 'This invite was sent to a different email address.',
  cannot_remove_self: 'You can’t remove yourself.',
  cannot_reset_self: 'You can’t reset your own authenticator here.',
  email_failed: 'The invite email could not be sent.',
  validation_failed: 'Please check the values and try again.',
};

export function apiError(e: unknown): string {
  const code = e instanceof ApiRequestError ? e.code : 'network';
  return ADMIN_COPY[code] ?? errorMessage(code);
}
