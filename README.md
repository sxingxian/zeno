# Zeno

Scan a receipt, split it fairly item by item, and share one tidy picture with the group. A Midnight Poetry Studio app, built in Singapore.

| App                                                | Path         | URL                                      |
| -------------------------------------------------- | ------------ | ---------------------------------------- |
| Landing page (Astro, GSAP, Lenis, React Bits)      | `apps/site`  | https://zeno.midnightpoetry.studio       |
| Admin portal (React, served by the website Worker) | `apps/admin` | https://zeno.midnightpoetry.studio/admin |
| Web app / PWA (React)                              | `apps/app`   | https://zenoapp.midnightpoetry.studio    |
| API (Hono on Cloudflare Workers)                   | `apps/api`   | https://zenoapi.midnightpoetry.studio    |
| Database, auth (Supabase, Singapore)               | `supabase/`  | —                                        |

Shared packages: `packages/core` (money, receipt schema, arithmetic checks, fair-split maths, scan-limit periods), `packages/tokens` (Paper & ink design tokens, self-hosted fonts), `packages/ui` (brand mascot, base styles, API and Supabase clients).

## How it fits together

- **OCR.** The PWA resizes the photo on the phone and strips its metadata, then the API reads it with Cloudflare Workers AI (vision model, then a structuring pass) and re-checks the arithmetic in code. The image only ever lives in memory: it is never stored. Native apps (phase 2) read receipts on the device (Apple RecognizeDocumentsRequest, ML Kit Text Recognition) and send only text to `POST /v1/scans/native`.
- **Limits.** Scan allowances are set per platform (PWA, iOS, Android) and per tier (guest, free, Plus) in the admin portal, and enforced atomically in Postgres (`consume_scan`), with a refund when OCR fails. Guests also get a per-network daily ceiling; their sessions are bot-checked by Supabase Auth (Cloudflare Turnstile).
- **Accounts.** Supabase Auth does it all. Guests are anonymous sessions; their bills stay on the phone (IndexedDB). Accounts sign in with a 6-digit email code by default, with their password as the fallback (set at registration, confirmed by a code), and can add an authenticator app (TOTP). Staff must use an authenticator (AAL2) for every admin call.
- **Shared bills.** An owner can add people by name, by Zeno friend, or by email invite. Linked people get a request, choose to accept, and then see that bill only (row-level security), counting only their share in their own spending.
- **Claim links.** The payer can send a link or QR code instead of splitting it themselves: friends tap what they had, whole items or parts, with no account. The payer locks it and it becomes an ordinary bill.
- **Combined bills.** Several bills added up to one total each: people matched by account or name, what they owe each other taken off, in the fewest payments, one picture to share.
- **Friends.** What each friend owes you (or you owe them) across every open bill, settled in one tap. What you've settled before, by year, is part of Plus.
- **Treats and vouchers.** Someone can be treated, with the cost shared by the people you pick; a voucher or card discount can go to the person who brought it, and whatever is left of it is paid back or shared.
- **Long receipts.** A receipt that runs past the photo can be taken in up to four. It counts as one scan; the parts are put in order and joined, and a line in two photos is counted once.
- **Names in your language (Plus).** Item names stay as printed until you tap Translate (English, Chinese or Malay). The printed name stays underneath, and prices are never touched.
- **Spending.** What was really yours each month, from your share of every bill. The total is free; what it went on, six months side by side and prices that went up are Plus.
- **Money.** Integer cents everywhere. Shares are computed with exact rational maths and largest-remainder rounding, on the server, so they always add up to the receipt total.
- **Payments.** Plus prices are set in the admin portal and created in Stripe automatically. Live and test keys run side by side (as in Zyra) with a mode switch in the admin portal. Stripe Checkout and Billing Portal; entitlements also accept App Store and Google Play sources for the native apps.

## Develop

```bash
pnpm install
pnpm dev          # all apps
pnpm check        # typecheck + lint + tests
pnpm build
```

Database tests: `bash supabase/tests/run.sh` (a throwaway PostgreSQL; CI runs it on every push).

Deployment, secrets and one-time set-up: [docs/deployment.md](docs/deployment.md). Security model: [SECURITY.md](SECURITY.md).
