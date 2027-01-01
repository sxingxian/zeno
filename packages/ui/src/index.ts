export { Monkey, Logo } from './Monkey';
export { createApi, ApiRequestError, type ApiClient } from './api';
export { createBrowserSupabase, mfaState, type MfaState } from './supabase';
export { useTurnstile } from './turnstile';
export {
  AuthFlow,
  AuthScreen,
  CodeBoxes,
  MIN_PASSWORD,
  rememberAuthenticator,
  type AuthFlowProps,
} from './auth';
export { applyTheme, readTheme, effectiveTheme, type ThemePreference } from './theme';

/** Friendly copy for API error codes, shared by the app and the admin portal. */
export const ERROR_COPY: Record<string, string> = {
  scan_limit_reached: "You've used all your scans for now.",
  receipt_unreadable: "Zeno couldn't read that receipt. Try a flatter, brighter photo.",
  ocr_failed: 'Zeno couldn’t read the receipt just now. Please try again, or type it in.',
  ocr_timeout:
    'Reading the receipt took too long. Try again with the receipt flat, filling the frame, in good light.',
  photos_used_up: 'That receipt has used all its photos. Carry on with what’s been read.',
  translate_failed: 'The names couldn’t be translated just now. Please try again.',
  translations_used_up: 'That’s all the translations for today. Please try again tomorrow.',
  too_many_kinds: 'You’ve moved as many items as Zeno can remember.',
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
  rate_unavailable: 'No exchange rate right now. Please try again later.',
  not_found: 'That isn’t here any more. It may have been deleted.',
  cancel_store_subscription_first:
    'Your Plus subscription is billed by the App Store or Google Play. Cancel it there first, then delete your account.',
  avatar_upload_failed: 'Your photo couldn’t be saved just now. Please try again.',
  username_invalid: 'Usernames are 5 to 20 letters or numbers, with no spaces or symbols.',
  username_taken: 'That username is taken. Try another.',
  username_not_found: 'No one has that username. Check the spelling.',
  subscription_cancel_failed:
    'We couldn’t cancel your Plus subscription just now, so your account wasn’t deleted. Please try again in a minute.',
  billing_not_configured: 'Payments are not set up yet.',
  price_not_set: 'Plus isn’t on sale just yet. Please check back soon.',
  lifetime_not_on_sale: 'Lifetime Plus isn’t on sale right now.',
  already_lifetime: 'You already have lifetime Plus.',
  link_closed: 'This link has closed. Ask whoever paid to send a new one.',
  name_taken: 'Someone is already using that name on another phone.',
  nothing_left: 'Someone just took the last of that.',
  link_changed: 'Someone just changed something. Have a look, then try again.',
  bill_locked: 'The bill is locked, so nothing can change now.',
  too_many_links: 'You have 20 bills waiting for friends. Finish or delete one first.',
  too_many_people: 'This bill already has 30 people.',
  network: "You're offline. Check your connection and try again.",
  // Server set-up problems: the code shown with the message names the setting.
  invalid_token: 'Zeno couldn’t confirm your sign-in. Please try again shortly.',
  jwt_secret_needed: 'Zeno couldn’t confirm your sign-in. Please try again shortly.',
  jwt_secret_mismatch: 'Zeno couldn’t confirm your sign-in. Please try again shortly.',
  token_wrong_project: 'Zeno couldn’t confirm your sign-in. Please try again shortly.',
  jwks_unavailable: 'Zeno couldn’t confirm your sign-in. Please try again shortly.',
  jwks_no_matching_key: 'Zeno couldn’t confirm your sign-in. Please try again shortly.',
  token_expired: 'Your session ended. Please try again.',
  database_error: 'Zeno’s server had a problem. Please try again shortly.',
  internal_error: 'Zeno’s server had a problem. Please try again shortly.',
  server_not_configured: 'Zeno isn’t fully set up yet. Please try again later.',
  quota_unavailable: 'Zeno couldn’t check your scans left. Please try again shortly.',
  mfa_check_failed: 'Zeno couldn’t confirm your sign-in. Please sign out and in again.',
  ai_daily_limit:
    'Zeno has read all the receipts it can for today. Please try again tomorrow, or type it in.',
  ai_busy: 'Zeno’s reader is busy right now. Please try again in a minute.',
  ai_unavailable: 'Zeno’s reader isn’t available right now. Please try again shortly, or type it in.',
};

export function errorMessage(code: string | undefined | null): string {
  return (code && ERROR_COPY[code]) || 'Something went wrong. Please try again.';
}
export {
  DateField,
  TimeField,
  DateTimeField,
  formatDateLabel,
  formatTimeLabel,
  todayIso,
  isoToSgt,
  sgtToIso,
  type DateFieldProps,
  type TimeFieldProps,
  type DateTimeFieldProps,
} from './datetime';
