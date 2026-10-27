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
  step_up_required: 'Enter a fresh code from your authenticator app to publish.',
  draft_changed: 'Someone else changed this draft. Reload to see the latest before publishing.',
  no_draft: 'There’s nothing to publish. Make a change first.',
  no_changes: 'This is the same as the live version, so there’s nothing to publish.',
  early_reason_required: 'Less than 14 days’ notice needs a reason.',
  summary_required: 'Say in at least one point what’s changing.',
  effective_required: 'Pick when the change takes effect.',
  effective_in_past: 'The start date can’t be in the past.',
  effective_before_latest: 'Pick a start date on or after the version that’s already scheduled.',
  accept_terms_only: 'Only the terms of use can ask people to accept.',
  first_version_is_material: 'The first version must be published as an important change.',
  faq_invalid: 'Every question needs a question and an answer of at least 3 characters.',
};

export function apiError(e: unknown): string {
  const code = e instanceof ApiRequestError ? e.code : 'network';
  return ADMIN_COPY[code] ?? errorMessage(code);
}
