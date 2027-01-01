# Security

## Reporting a problem

Please email zeno-support@app.midnightpoetry.studio with "SECURITY" in the subject. Don't open a public issue. We aim to reply within 3 working days.

## Model, in brief

**Data**

- Receipt images are never stored or logged. They're held in memory for the OCR call only, after the phone has stripped EXIF and location data.
- Postgres row-level security on every table, `auto_expose_new_tables = false`, explicit grants, `security definer` functions with an empty `search_path`, and service-only functions revoked from `anon` and `authenticated`.
- Restrictive policies require AAL2 for anyone who has enrolled an authenticator (`mfa_satisfied()`).
- Shared bills are visible to a linked person only after they accept, and only that bill. Account ids of other participants are never sent to clients.
- Email invites carry a random token in the URL fragment (never sent to servers or logs); only its SHA-256 hash is stored. Invite and link responses don't reveal whether an email has an account.
- Claim links (friends tap what they had) work the same way: 256 random bits in the URL fragment, always sent in a request body, kept only as a SHA-256 hash, closed after 30 days or when the payer replaces it. Holding one shows a single bill's names, items and amounts and lets you act as one person on it, in a guest or signed-in session; the tables behind it are closed to clients. Wrong, replaced, expired and deleted links get the same answer. Only an account can start one, at most 20 open at a time. The payer's "how to pay me" line stays on their device and is never sent to Zeno.
- A friend who has to create an account first (the guest limit was reached) has the link's token kept on their own phone, because the confirmation email opens another tab: an hour at most, removed when the bill opens or they sign out.
- Friend balances are worked out per caller by a database function only the API may call, from bills the caller owns or has accepted. Account ids never leave the API: a friend is pointed at by a line on a bill the caller can already see, and anyone else's gives a plain 404. The settled history is checked for Plus on the server. Treats and whose-discount-it-was are validated against the people on the bill, and shares are always recalculated by the server.
- Long receipts: the later photos are tied to a scan that was already counted and to the account that made it, are taken from the scan's allowance before they are read, and go through the same checks as the first. Only a counter is kept, for a day; what was read stays on the phone. Most photos per receipt is a setting in the admin portal (1 to 4).
- Translations send only the shop's and items' names to the text model on Workers AI, as data, never as instructions. The answer must have exactly one name per item or it is refused, so it can't add, drop or reprice a line. Plus is checked by the API, with a limit of 30 a day per account.
- Spending is worked out per caller by a database function only the API may call. Sorting items into kinds happens on the phone from the item's name, without AI. The breakdown is Plus and is left out of the answer, not just hidden, without it.
- Adding up several bills uses the caller's own row-level access, replaces account ids with labels that last for that one answer, and can tick off only what the caller could already tick off one bill at a time.
- Money is integer cents; shares are computed on the server.

**Sign-in (Supabase Auth)**

- 6-digit email code by default; password (12+ characters, set at registration) as the fallback; optional TOTP; staff always TOTP (AAL2).
- Cloudflare Turnstile checked by Supabase Auth on guest start, sign-in, sign-up and password reset. Messages never reveal whether an email has an account.
- 10-minute access tokens with refresh-token rotation; secure email and password change.

**API**

- JWTs verified against Supabase JWKS (ES256/RS256), issuer and audience checked.
- CORS allow-list of Zeno origins only; bearer tokens, no cookies, so no CSRF surface.
- Request body limits per route, magic-byte image checks, zod validation on every input.
- Workers Rate Limiting per user or hashed IP, on top of database-enforced scan quotas.
- Stripe webhooks verified against the live or test signing secret (the event must match the mode), fetched fresh from Stripe, and de-duplicated. A test key can never be used for live payments.
- CSV exports neutralise spreadsheet formulas.
- Superior Niko (another studio app) can look only after the person links it: an 8-character code (keyed hash, ten minutes, once) is swapped for a 256-bit token (SHA-256 kept). `/v1/niko` takes only that token, answers three questions (open bills, who hasn't paid and, for links made with a code since 28 Dec 2026, one bill's items and shares) at most 120 times an hour, and can change nothing. Someone else's bill says nothing until the person accepted it; then what is owed says only their own share, and the items are what the bill's page shows them. Suspending or deleting the account, or ending the link in Your data, stops it.
- Superior Niko opens this app inside itself, as a browser would, so `https://app.midnightpoetry.studio` alone may show it in a frame (`frame-ancestors`); no other site can. It can't read the app: `/niko-frame.js` tells it only the path of the open page, does what its back, forward and reload buttons ask, and opens other sites' pages in a tab of their own.
- Superior Niko also shows the page `/niko-link`, so that the person links it without leaving Superior Niko. They must be signed in here and tap Allow; the page makes the same code and tells it to `https://app.midnightpoetry.studio` alone. Only that address may frame it (its own `frame-ancestors`), its policy allows less than the app's, and every other page stays unframeable. Signing in happens in a new tab, never in the frame.

**Admin**

- Separate Supabase session storage key from the app. Email code + authenticator required; roles: owner, support, compliance, viewer.
- Every admin change requires a reason and is written to an append-only audit log (a trigger blocks updates and deletes) before the change is made. Support sees masked emails.
- 30-minute idle sign-out. `noindex`, strict CSP, `no-store`. Cloudflare Access in front of `/admin*` is recommended (see docs/deployment.md).

**Front ends**

- Strict Content-Security-Policy on all three sites: no `unsafe-inline` or `unsafe-eval`; the landing page allows its few inline snippets by SHA-256 hash, generated at build time.
- HSTS (preload), `X-Content-Type-Options`, `frame-ancestors` (nobody; for the app, Superior Niko alone), a narrow `Permissions-Policy`, COOP.
- Self-hosted fonts; no third-party scripts except Cloudflare Turnstile on the app and admin sign-in.
- The service worker precaches the app shell only; it never caches API responses.

## Known trade-offs

- The admin portal shares the `zeno.midnightpoetry.studio` origin with the public landing page. A script injected into the landing page could read the admin session from local storage. The landing page has no user input and a hash-only CSP, which keeps that risk low; moving the portal to its own host (e.g. `zenoadmin.midnightpoetry.studio`) removes it.
- Supabase sessions live in `localStorage` (supabase-js default). The CSP is the main defence against token theft.
- A claim link is a shared secret: someone it's forwarded to can see that bill and take an unclaimed name. The payer sees who has joined, can clear a person or replace the link, and nothing is saved as a bill until they lock it. Friends saying "I've paid" never marks anything paid; only the payer can.
