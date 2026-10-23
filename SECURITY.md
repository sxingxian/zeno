# Security

## Reporting a problem

Please email the address in the Privacy policy with "SECURITY" in the subject. Don't open a public issue. We aim to reply within 3 working days.

## Model, in brief

**Data**
- Receipt images are never stored or logged. They're held in memory for the OCR call only, after the phone has stripped EXIF and location data.
- Postgres row-level security on every table, `auto_expose_new_tables = false`, explicit grants, `security definer` functions with an empty `search_path`, and service-only functions revoked from `anon` and `authenticated`.
- Restrictive policies require AAL2 for anyone who has enrolled an authenticator (`mfa_satisfied()`).
- Shared bills are visible to a linked person only after they accept, and only that bill. Account ids of other participants are never sent to clients.
- Email invites carry a random token in the URL fragment (never sent to servers or logs); only its SHA-256 hash is stored. Invite and link responses don't reveal whether an email has an account.
- Money is integer cents; shares are computed on the server.

**API**
- JWTs verified against Supabase JWKS (ES256/RS256), issuer and audience checked.
- CORS allow-list of Zeno origins only; bearer tokens, no cookies, so no CSRF surface.
- Request body limits per route, magic-byte image checks, zod validation on every input.
- Workers Rate Limiting per user or hashed IP, on top of database-enforced scan quotas.
- Stripe webhooks verified with the signing secret and de-duplicated.
- CSV exports neutralise spreadsheet formulas.

**Admin**
- Separate Supabase session storage key from the app. Email code + authenticator required; roles: owner, support, compliance, viewer.
- Every admin change requires a reason and is written to an append-only audit log (a trigger blocks updates and deletes) before the change is made. Support sees masked emails.
- 30-minute idle sign-out. `noindex`, strict CSP, `no-store`. Cloudflare Access in front of `/admin*` is recommended (see docs/deployment.md).

**Front ends**
- Strict Content-Security-Policy on all three sites: no `unsafe-inline` or `unsafe-eval`; the landing page allows its few inline snippets by SHA-256 hash, generated at build time.
- HSTS (preload), `X-Content-Type-Options`, `frame-ancestors 'none'`, a narrow `Permissions-Policy`, COOP.
- Self-hosted fonts; no third-party scripts except Cloudflare Turnstile on the app.
- The service worker precaches the app shell only; it never caches API responses.

## Known trade-offs

- The admin portal shares the `zeno.midnightpoetry.studio` origin with the public landing page. A script injected into the landing page could read the admin session from local storage. The landing page has no user input and a hash-only CSP, which keeps that risk low; moving the portal to its own host (e.g. `zenoadmin.midnightpoetry.studio`) removes it.
- Supabase sessions live in `localStorage` (supabase-js default). The CSP is the main defence against token theft.
