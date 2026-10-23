export { Monkey, Logo } from './Monkey';
export { createApi, ApiRequestError, type ApiClient } from './api';
export { createBrowserSupabase, mfaState, type MfaState } from './supabase';
export { useTurnstile } from './turnstile';
export { AuthFlow, AuthScreen, CodeBoxes, MIN_PASSWORD, type AuthFlowProps } from './auth';
export { applyTheme, readTheme, effectiveTheme, type ThemePreference } from './theme';

/** Friendly copy for API error codes, shared by the app and the admin portal. */
export const ERROR_COPY: Record<string, string> = {
  scan_limit_reached: "You've used all your scans for now.",
  receipt_unreadable: "Zeno couldn't read that receipt. Try a flatter, brighter photo.",
  ocr_failed: 'Reading the receipt took too long. Please try again.',
  image_too_large: 'That photo is too large. Try again with a smaller one.',
  unsupported_image: 'Please use a JPEG, PNG or WebP photo.',
  challenge_failed: 'Please complete the check and try again.',
  account_required: 'Please sign in to do that.',
  mfa_required: 'Enter the code from your authenticator app to continue.',
  rate_limited: 'Too many tries. Please wait a moment.',
  slow_down: 'Too many tries. Please wait a moment.',
  items_unassigned: 'Give every item to at least one person first.',
  already_on_bill: 'That person is already on this bill.',
  already_linked: 'That person is already linked to a Zeno account.',
  already_subscribed: 'You already have Plus. Manage it from Plan.',
  invite_invalid: 'This invite has expired or was already used.',
  promo_invalid: "That code isn't valid.",
  promo_already_used: "You've already used that code.",
  plus_required: 'This needs Zeno Plus.',
  cancel_subscription_first: 'Cancel your Plus subscription first, then delete your account.',
  billing_not_configured: 'Payments are not set up yet.',
  price_not_set: 'Plus isn’t on sale just yet. Please check back soon.',
  network: "You're offline. Check your connection and try again.",
};

export function errorMessage(code: string | undefined | null): string {
  return (code && ERROR_COPY[code]) || 'Something went wrong. Please try again.';
}
