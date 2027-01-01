# Deploying Zeno

Zeno is set up the same way as Zyra: **Supabase** (database and sign-in) in Singapore, **Cloudflare Workers with static assets** for the web front ends, **GitHub Actions** for checks and database deploys, **Stripe** with live and test keys side by side, and **Resend** for email. Allow about an hour the first time.

| Host                            | Serves                                                       | Cloudflare Worker | Build output                                  |
| ------------------------------- | ------------------------------------------------------------ | ----------------- | --------------------------------------------- |
| `zeno.midnightpoetry.studio`    | Website, plus the admin portal at `/admin`                   | `zeno-site`       | `apps/site/dist` (admin copied into `/admin`) |
| `zenoapp.midnightpoetry.studio` | PWA                                                          | `zeno-app`        | `apps/app/dist`                               |
| `zenoapi.midnightpoetry.studio` | API (receipt reading with Workers AI, bills, billing, admin) | `zeno-api`        | Worker code                                   |

**One difference from Zyra:** Zyra's server code runs as Supabase Edge Functions. Zeno's API is a Cloudflare Worker, because receipt reading uses Cloudflare Workers AI, which is only available to Workers. Everything else follows Zyra.

## 1. Supabase project

1. Create a project at supabase.com (same organisation as Zyra). Choose **Region: Southeast Asia (Singapore)** and a strong database password (store it in your password manager).
2. GitHub → `sxingxian/zeno` → Settings → Secrets and variables → Actions:
   - secret `SUPABASE_ACCESS_TOKEN` (supabase.com → Account → Access Tokens)
   - variable `SUPABASE_PROJECT_REF` (the id in the project URL)
   - optional variable `AUTO_DEPLOY_SUPABASE` = `true` to apply migrations automatically after CI passes on `main`
   - Settings → Environments → New environment `production` (add yourself as a required reviewer if you want to approve each database change).
3. Apply the migrations: GitHub app → Actions → **Deploy Supabase** → Run workflow (tick _dry run_ first to see what would run). It refuses commits whose CI didn't pass. No database password is needed; if a `SUPABASE_DB_PASSWORD` secret exists it is used instead.

   From a computer instead: `npx supabase link --project-ref <ref>` then `npx supabase db push`.

### Auth settings (Dashboard → Authentication)

Copy these from `supabase/config.toml`. The CLI applies them locally only.

- **URL configuration**
  - Site URL: `https://zenoapp.midnightpoetry.studio`
  - Redirect URLs: `https://zenoapp.midnightpoetry.studio/**` and `https://zeno.midnightpoetry.studio/admin/**`
- **Sessions**
  - Access token (JWT) expiry: 600 seconds
  - Refresh token rotation: on, reuse interval 10 seconds
- **Sign-in methods**
  - Email: on. Anonymous sign-ins: on (guests).
  - Confirm email: on. Secure email change: on. Secure password change: on.
  - Email OTP length 6, expiry 600 seconds.
- **Passwords**
  - Minimum length: 12
  - Leaked-password protection: on (Pro plan; skip on Free)
- **Multi-factor**: TOTP enrolment and verification on.
- **Bot protection**: Cloudflare Turnstile, with the secret key from section 3.
- **Email (SMTP)**: Resend, see section 1b.
- **Email templates**: paste the files in `supabase/templates/`. Confirm signup keeps `{{ .ConfirmationURL }}` (new accounts confirm with the link; it opens `/auth/confirmed`, then they sign in). The other three keep `{{ .Token }}` (6-digit codes). **Sign-in codes don't come from Supabase**: the Zeno API makes the code and emails it through Resend (as Zyra does), because Supabase sends its Confirm signup email instead of the code to anyone who hasn't confirmed yet. Supabase is never asked for a sign-in code, so its Magic link template isn't used (keep it pasted anyway). If the API can't send codes (for example `TURNSTILE_SECRET_KEY` isn't set, section 4), the app says so and offers the password instead.

  | Template         | Subject                                 | File                  |
  | ---------------- | --------------------------------------- | --------------------- |
  | Magic link       | Your Zeno sign-in code                  | `sign-in-code.html`   |
  | Confirm signup   | Confirm your Zeno account               | `confirm-email.html`  |
  | Reset password   | Reset your Zeno password                | `reset-password.html` |
  | Reauthentication | Confirm the change to your Zeno account | `confirm-change.html` |

How people sign in (one code per sign-in):

- **App, default:** email → 6-digit code by email, sent by the Zeno API through Resend (`POST /v1/auth/code`). The authenticator isn't asked for after it. The code lasts 10 minutes, allows 5 tries and works once; a new one can be sent every 30 seconds, at most 5 an hour per address and 20 an hour per network. Only hashes are stored, and the answer is the same whether or not the address has an account. Codes only sign in accounts whose email is confirmed. Check `/v1/health/config` → `signInCodes` after deploying.
- **App, with an authenticator set up** (Account → Security): email → the authenticator code instead (`POST /v1/auth/authenticator`), with "Email me a code instead" as the backup. The device remembers that the account uses an authenticator after signing in there once; on a new device the email code comes first and "Use your authenticator app" is one tap away (the server is never asked whether an email has an authenticator). Authenticator sign-in: Turnstile, 5 tries per 15 minutes per address and 30 an hour per network, and a session only for a right code.
- **Admin portal:** email → authenticator code (default). New staff email themselves a code the first time, then set up their authenticator; staff sessions always need the authenticator (AAL2) before any admin action. The sign-in card shows the build (commit) it's running, so you can check the latest deploy is live.
- **Password:** "Use your password" is always there. When an authenticator is set up, a password sign-in asks for it too.
- **New accounts:** email + password → a confirmation link by email → "Email confirmed" page → sign in. Signing in before confirming sends a fresh link.
- Forgot password: a 6-digit code by email, then a new password.

The database rule behind this is `mfa_satisfied()`: a session counts as complete when it's AAL2, the person has no authenticator, or (not staff) it was made with an email code (`amr` = `otp`).

## 1b. Email (Resend)

1. In the Resend account, add the domain **`app.midnightpoetry.studio`** and the DNS records it asks for (SPF, DKIM; add DMARC too).
2. Create an API key with sending access only → `RESEND_API_KEY`.
3. Supabase Auth → Emails → SMTP settings: host `smtp.resend.com`, port 465, user `resend`, password = a Resend API key, sender name `Zeno`, sender address `zeno-noreply@app.midnightpoetry.studio`.

Every Zeno address ends in `@app.midnightpoetry.studio`:

| Address                                  | Used for                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `zeno-noreply@app.midnightpoetry.studio` | Sender of sign-in codes (Supabase SMTP), bill requests, staff invites and monthly reports (`EMAIL_FROM` in `apps/api/wrangler.jsonc`)        |
| `zeno-support@app.midnightpoetry.studio` | Reply-to on every email (`EMAIL_REPLY_TO`), and the contact address on the website, privacy policy and terms. Set up a mailbox or forwarding |

## 1c. Stripe

Same model as Zyra: live and test keys are both set, and the admin portal chooses which one new checkouts use.

1. Use the business's Stripe account (activated: business details, bank account).
2. Settings → Billing → **Customer portal**: allow cancelling, switching between monthly and yearly, and updating payment methods.
3. Developers → Webhooks → **Add endpoint**, once in **Live** mode and once with **Test mode** on. Both use `https://zenoapi.midnightpoetry.studio/v1/webhooks/stripe` and these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`. The live endpoint's signing secret is `STRIPE_WEBHOOK_SECRET_LIVE`, the test one's `STRIPE_WEBHOOK_SECRET_TEST`. Each event is checked against both and handled in the mode it came from.
4. Developers → API keys (in each mode): `sk_live_…` → `STRIPE_SECRET_KEY_LIVE`, `sk_test_…` → `STRIPE_SECRET_KEY_TEST`. A key is only ever used for its own mode (read from the key itself), so a test key can never take real money. Restricted keys work too: write access to Products, Prices, Customers, Checkout Sessions, Billing Portal and Subscriptions (to stop a subscription renewing when someone moves to lifetime).
5. Put the four values in the `zeno-api` Worker's secrets (section 4.1).
6. **Products and prices are created by Zeno, not by hand.** Admin portal → **Plus pricing**: enter the monthly and yearly prices in S$ (GST included) and save with a reason. Zeno creates the "Zeno Plus" product and the prices in every mode that has a key, archives replaced prices, and the website and app show the new price within five minutes. People already on Plus keep the price they signed up with. Press **Sync to Stripe** after adding a key later.
7. **Lifetime Plus** (same page): set a **Lifetime** price (paid once) and a **sale window** with a start and an optional end, in Singapore time. Lifetime is shown in the app and on the landing page only inside the window, and checkout refuses it outside the window (a checkout page opened just before the end expires with the sale). Buyers keep Plus for good; a subscription they already had stops renewing at the end of its paid period. A **full refund** in Stripe takes lifetime away again (partial refunds don't). Lifetime can also be given with a **Lifetime Plus** promo code or from **Users** (owners). If your webhook endpoints were made before lifetime existed, add `checkout.session.async_payment_succeeded` and `charge.refunded` to both.
8. **Stripe mode** (same page, owners): choose **Live** or **Test**, and for Test whether it applies to **Staff only** (rehearsals) or **Everyone**. A mode can only be chosen once its key, webhook secret and prices are in place; the change is recorded in the audit log. People on Test see a _Test mode_ note on the Plan screen. Test purchases are tagged **Test** in Users and left out of the paid count.

## 2. First owner (admin)

Staff join by invitation only. Create the first owner by hand:

1. Create an account at `https://zenoapp.midnightpoetry.studio/signup` with the email you'll use for administration, and confirm it with the link in the email.
2. Supabase → SQL editor (replace the email; it stops with an error if no account has that email):

   ```sql
   do $$
   declare
     v_email text := 'you@example.com';
     v_id uuid;
   begin
     select id into v_id from auth.users where lower(email) = lower(trim(v_email));
     if v_id is null then
       raise exception 'No Zeno account with email %. Sign up at zenoapp.midnightpoetry.studio/signup first.', v_email;
     end if;
     insert into public.admin_roles (user_id, role) values (v_id, 'owner')
     on conflict (user_id) do update set role = 'owner';
     raise notice 'Owner access granted to % (%)', v_email, v_id;
   end $$;

   -- Check: should list your email with role "owner"
   select u.email, r.role, r.created_at
   from public.admin_roles r join auth.users u on u.id = r.user_id;
   ```

3. Open `https://zeno.midnightpoetry.studio/admin`, sign in **with that same email**, and set up your authenticator app when asked.

If the portal says **No admin access**, it shows which email you're signed in with: sign out and use the owner's email, or check the SQL above listed it. If it says **Couldn't check your access**, the error code points at the API setting to fix (`network`: the API Worker or `ADMIN_ORIGIN`; `invalid_token`: `SUPABASE_URL`; `staff_check_failed`: `SUPABASE_SERVICE_ROLE_KEY`).

From then on, invite staff from **Staff**. Invited staff get an email from `zeno-noreply@app.midnightpoetry.studio`, create their login (email + password, confirmed with the link in the email) at `/admin/accept`, then sign in with an email code, and must enrol an authenticator before any admin action works.

## 3. Cloudflare Turnstile

Cloudflare dashboard → Turnstile → **Add widget**:

- Hostnames: `zenoapp.midnightpoetry.studio`, `zeno.midnightpoetry.studio`
- Mode: Managed

Then:

- Put the **site key** in the build variables below (`VITE_TURNSTILE_SITE_KEY`).
- Put the **secret key** in two places:
  - Supabase → Authentication → Bot protection. Supabase Auth checks the token on guest start, password sign-in, sign-up and password reset.
  - The API Worker, as the secret `TURNSTILE_SECRET_KEY` (section 4). The API checks the token before it emails a sign-in code.

Other network protection is Cloudflare's: keep the proxy on for all three hostnames; optionally Security → Bots → Bot Fight Mode, and a WAF rate-limiting rule on `zenoapi.midnightpoetry.studio/v1/scans*`. The API also uses Workers Rate Limiting and database scan quotas.

## 4. Cloudflare (Workers with static assets)

Workers & Pages → Create → Import a repository → `sxingxian/zeno`, once per Worker. The name must match `name` in the matching `wrangler.jsonc`.

> **Don't use the default deploy command `npx wrangler deploy`.** `npx` runs npm, which can't read the pnpm workspace links (`workspace:*`). Use the `pnpm --filter … exec wrangler …` commands below; Wrangler is installed with the project.

Every Worker: **Root directory** `/` (repository root), production branch `main`, build variable `NODE_VERSION=22`. Optional: build watch paths so a Worker only rebuilds when its files change.

### `zeno-site` (website and admin portal)

- **Build command:** `pnpm install --frozen-lockfile && pnpm turbo run build --filter=@zeno/site --filter=@zeno/admin && node scripts/assemble-site.mjs`
- **Deploy command:** `pnpm --filter @zeno/site exec wrangler deploy`
- **Non-production branch deploy command:** `pnpm --filter @zeno/site exec wrangler versions upload`
- **Build variables:** `NODE_VERSION=22`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL=https://zenoapi.midnightpoetry.studio`, `VITE_TURNSTILE_SITE_KEY`
- **Watch paths:** `apps/site/*`, `apps/admin/*`, `packages/*`, `scripts/*`, `pnpm-lock.yaml`

The site build reads the terms, privacy policy and FAQ from the API (`/v1/public/legal`, `/v1/public/faq`). If the API can't be reached, the build **fails on purpose** and Cloudflare keeps the last good site live, so outdated legal pages are never shipped. Don't set `ZENO_CONTENT_OFFLINE` here; it is only for CI and offline builds, which then use `apps/site/src/data/content-snapshot.json` (Version 1).

`scripts/assemble-site.mjs` copies the admin build into `/admin` and writes its security headers (`_headers`) and page links (`_redirects`).

### `zeno-app` (PWA)

- **Build command:** `pnpm install --frozen-lockfile && pnpm turbo run build --filter=@zeno/app`
- **Deploy command:** `pnpm --filter @zeno/app exec wrangler deploy`
- **Non-production branch deploy command:** the same with `wrangler versions upload`
- **Build variables:** `NODE_VERSION=22`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL=https://zenoapi.midnightpoetry.studio`, `VITE_TURNSTILE_SITE_KEY`
- **Watch paths:** `apps/app/*`, `packages/*`, `pnpm-lock.yaml`

### `zeno-api` (API)

- **Build command:** `pnpm install --frozen-lockfile && pnpm turbo run typecheck test --filter=@zeno/api` (a failing test stops the deploy)
- **Deploy command:** `pnpm --filter @zeno/api exec wrangler deploy`
- **Non-production branch deploy command:** the same with `wrangler versions upload`
- **Build variables:** `NODE_VERSION=22`
- **Watch paths:** `apps/api/*`, `packages/core/*`, `pnpm-lock.yaml`

Deploy `zeno-api` first.

### 4.1 API variables and secrets

`zeno-api` → Settings → Variables and secrets (runtime). `keep_vars` stops deploys from wiping them. Never put these in the repository or a build variable.

| Name                                                   | Type             | Value                                                                                                                                                                                                              |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SUPABASE_URL`                                         | Text             | `https://<project-ref>.supabase.co`                                                                                                                                                                                |
| `SUPABASE_PUBLISHABLE_KEY`                             | Text             | Settings → API keys → Publishable key                                                                                                                                                                              |
| `SUPABASE_SERVICE_ROLE_KEY`                            | Secret           | Settings → API keys → Secret key                                                                                                                                                                                   |
| `STRIPE_SECRET_KEY_LIVE`, `STRIPE_WEBHOOK_SECRET_LIVE` | Secret           | Section 1c                                                                                                                                                                                                         |
| `STRIPE_SECRET_KEY_TEST`, `STRIPE_WEBHOOK_SECRET_TEST` | Secret           | Section 1c                                                                                                                                                                                                         |
| `RESEND_API_KEY`                                       | Secret           | Section 1b                                                                                                                                                                                                         |
| `IP_HASH_SECRET`                                       | Secret           | 32+ random characters (`openssl rand -base64 32`); changing it resets guest per-network limits                                                                                                                     |
| `TURNSTILE_SECRET_KEY`                                 | Secret           | The Turnstile widget's secret key (section 3). Needed for sign-in codes                                                                                                                                            |
| `CODE_HMAC_SECRET`                                     | Secret, optional | 32+ random characters. Keys the sign-in code hashes; if not set, derived from `IP_HASH_SECRET`, else from the service-role key                                                                                     |
| `SUPABASE_JWT_SECRET`                                  | Secret, optional | Only for projects still on the legacy HS256 secret. New projects use JWKS automatically                                                                                                                            |
| `SITE_DEPLOY_HOOK_URL`                                 | Secret, optional | Deploy hook of the `zeno-site` Worker (section 8). Rebuilds the landing page when an owner saves Plus prices or the Lifetime sale, publishes the terms, privacy policy or FAQ, and when a scheduled version starts |
| `RESEND_WEBHOOK_SECRET`                                | Secret, optional | Signing secret (`whsec_…`) of a Resend webhook for bounces of terms and privacy notice emails (section 9)                                                                                                          |

Workers AI and the Rate Limiting bindings come from `wrangler.jsonc`; nothing to set. Exchange rates for currency conversion (`/v1/fx`) need no key either: reference rates from Frankfurter (central banks, by receipt date), falling back to ExchangeRate-API's daily market rate. Only the two currency codes and a date are sent, and answers are cached at the edge.

### Custom domains

Each `wrangler.jsonc` claims its domain as a Worker custom domain, so the first deploy creates the DNS record and certificate, provided `midnightpoetry.studio` is a zone in the same Cloudflare account (as for Zyra).

### Admin portal access (strongly recommended)

The admin portal shares `zeno.midnightpoetry.studio` with the public website. Put Cloudflare Access in front of it: Zero Trust → Access → Applications → Self-hosted, domain `zeno.midnightpoetry.studio`, path `admin`, allow your staff emails. Staff then pass Access, sign-in and their authenticator.

## 5. GitHub

| Workflow            | When                                                                    | What                                                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CI**              | Every push and pull request                                             | Database migrations and access-rule tests on PostgreSQL 16 (`supabase/tests/run.sh`), then type-check, lint, unit tests, build, Workers dry-run and a dependency audit |
| **Deploy Supabase** | Manually, or after CI passes on `main` when `AUTO_DEPLOY_SUPABASE=true` | `supabase db push` of new migrations. Refuses commits whose CI didn't pass                                                                                             |

Turn on branch protection for `main` (Settings → Branches) requiring **CI**. Cloudflare builds each Worker on every push to `main`.

New migration: `pnpm db:new <name>`, write SQL in `supabase/migrations/`, add checks to `supabase/tests/`. Never edit a migration that has reached production; add a new one.

## 6. After the first deploy

1. Sign in to the admin portal and set the Plus prices (section 1c step 6).
2. Check scan limits under **Scan limits and settings** (web app, iPhone and Android are separate).
3. Choose the Stripe mode. Rehearse with **Test → Staff only** and a test card (4242 4242 4242 4242), then switch to **Live**.
4. Set up search and AI visibility (section 8).

## 7. Local development

```bash
pnpm install
cp supabase/.env.example supabase/.env                 # Turnstile test secret for local Auth
npx supabase start                                     # local Postgres, Auth and Studio; applies migrations
cp apps/api/.dev.vars.example apps/api/.dev.vars       # fill in from `supabase status`
cp apps/app/.env.example apps/app/.env.local
cp apps/admin/.env.example apps/admin/.env.local
pnpm dev                                               # api :8787, app :5173, admin :5174/admin, site :4321
bash supabase/tests/run.sh                             # database tests on a throwaway PostgreSQL
```

Local emails (codes) appear in the mail viewer at http://127.0.0.1:54324.

## 8. Search engines and AI assistants

Only the landing site is meant to be found. `zeno.midnightpoetry.studio` has titles, descriptions, link-preview cards, structured data (JSON-LD), `sitemap.xml`, `robots.txt` and `llms.txt`. The app (`zenoapp…`), API (`zenoapi…`) and `/admin` send `X-Robots-Tag: noindex`. Every site build runs `apps/site/scripts/seo-check.mjs` and fails if any of this is missing or inconsistent.

**What the site allows (`apps/site/public/robots.txt`).** Search engines and AI search/answer assistants (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot and others) may read the public pages. AI model training crawlers (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot and others) may not. Blocking Google-Extended and Applebot-Extended does not affect Google Search, AI Overviews or Apple's search.

**Cloudflare (do this first).** Cloudflare's crawler settings can override `robots.txt`.

1. Security → Bots (AI crawl control) for `midnightpoetry.studio`: allow **Search**. Blocking **Training** is fine and matches `robots.txt`, but check that Googlebot, Bingbot and Applebot are not blocked. Cloudflare's defaults from 15 September 2026 can block crawlers that do both search and training when training is blocked.
2. Turn **off** Cloudflare's managed `robots.txt`; the site ships its own.
3. If Bot Fight Mode is on, check that verified search crawlers still get through: Security → Events should show no challenges for Googlebot or Bingbot.
4. Caching → Configuration → **Crawler Hints**: on. This tells Bing and other IndexNow search engines when pages change.

**Search consoles.** Add `zeno.midnightpoetry.studio` (or the whole `midnightpoetry.studio` domain) to [Google Search Console](https://search.google.com/search-console) and [Bing Webmaster Tools](https://www.bing.com/webmasters), verified with a DNS TXT record in Cloudflare (no code change), then submit `https://zeno.midnightpoetry.studio/sitemap.xml`. Bing's index feeds several AI assistants, so don't skip it.

**Prices stay current (deploy hook).** The landing page reads Plus prices when it is built.

1. Cloudflare → Workers & Pages → `zeno-site` → Settings → Builds → Deploy Hooks: create one named `Prices changed` on branch `main`, and copy the URL.
2. Add it to `zeno-api` as the secret `SITE_DEPLOY_HOOK_URL`.

The API calls it after an owner saves prices or the Lifetime sale, after the terms, privacy policy or FAQ are published, and (from the 10-minute cron) when a scheduled legal version starts. The URL is a credential: anyone with it can start builds. If it leaks, delete the hook and make a new one.

**When you edit a page,** update its `updated` date in `apps/site/src/data/seo.ts`; the sitemap uses it. The privacy policy and terms are edited in the admin portal instead (section 9), and their date is the start date of the version in effect. New public pages go in `PAGES` there too.

**The link-preview image** (`apps/site/public/og-image.png`, 1200×630) is drawn from `apps/site/scripts/og/og-image.html`; the command to regenerate it is at the top of that file.

**Checking.** After a deploy, paste the site link into a chat to see the preview, and run the home page through Google's Rich Results Test and the Schema.org validator.

## 9. Terms, privacy policy and FAQ

Edited in the admin portal under **Legal and FAQ** (owners and Compliance for the terms and privacy policy; owners, Compliance and Support for the FAQ; Viewers read only). Each tab autosaves a draft only staff can see.

**Publishing.** Choose **Small fix** (typos and wording: live straight away, version 2 → 2.1, nobody told) or **Important change** (new version with a start date at 00:00 Singapore time and up to three plain-language points). Important changes need at least 14 days' notice; a shorter one asks for a reason, kept with the version and in the audit log. Publishing asks for a fresh authenticator code. Published versions can never be edited or deleted; every one stays readable at `/terms/v/<version>` and `/privacy/v/<version>`, with `/changes` showing what changed (kept out of search). While a change is scheduled, `/terms` shows the current version with a box linking to the new one, and edits (small fixes too) apply to the scheduled version; the version in effect can't be changed until it starts.

**Telling people.** For an important change, tick any of:

- **Notice in the app**: a sheet the next time someone opens Zeno (account holders and guests; not during a scan or split). Account holders' "Got it" is recorded; guests' is remembered on the phone.
- **Email account holders**: every account with a confirmed email gets a service message from `zeno-noreply@app.midnightpoetry.studio`. Emails go out in batches every 10 minutes within **Scan limits and settings › Terms and privacy notice emails per day** (default 50). That limit is separate from sign-in codes but shares your Resend quota, so keep it under your Resend plan's daily limit with room to spare. Progress, pausing and the undelivered list (a fresh authenticator code, and logged) are under **Version history › Notice details**.
- **Ask account holders to accept** (terms only): from the start date, account holders must tap Accept before using Zeno; the API answers other requests with `428 terms_acceptance_required`. Reading their data, exporting it, deleting the account and the Stripe billing portal still work. Never used for the privacy policy: a new purpose that needs consent gets its own consent step.

New accounts are recorded as agreeing to the versions in effect when they sign up. Acknowledgements are in each person's data export and are deleted with the account.

**Bounces (optional).** Resend → Webhooks → add `https://zenoapi.midnightpoetry.studio/v1/webhooks/resend` for `email.bounced` and `email.complained`, and set its signing secret as `RESEND_WEBHOOK_SECRET` on `zeno-api`. Without it, bounces aren't counted.

**Deploy order for this feature:** run **Deploy Supabase** (migration `20261027000100_legal_faq.sql` seeds today's terms, privacy policy and FAQ as Version 1), then let `zeno-api` deploy, then retry the `zeno-site` build if it ran first and failed. The API's cron now runs every 10 minutes (`*/10 * * * *`); the daily purge still runs at 03:10 Singapore time from the same trigger.

## Troubleshooting

**Settings self-check.** Open `https://zenoapi.midnightpoetry.studio/v1/health/config` in a browser. It answers yes/no only (no keys or secrets):

| Field                        | If it's wrong                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `supabaseUrl`                | Must be `https://<project-ref>.supabase.co`, the same project as the apps' `VITE_SUPABASE_URL`.                                                              |
| `publishableKeyWorks: false` | `SUPABASE_PUBLISHABLE_KEY` on the zeno-api Worker isn't this project's publishable key.                                                                      |
| `serviceRoleKeyWorks: false` | `SUPABASE_SERVICE_ROLE_KEY` isn't this project's secret key.                                                                                                 |
| `tokenCheck: NOT POSSIBLE…`  | The project signs with its legacy JWT secret: add `SUPABASE_JWT_SECRET` (Supabase → Project Settings → JWT Keys → Legacy JWT Secret) to the zeno-api Worker. |
| `anonymousSignInsOn: false`  | Guests can't start: Supabase → Authentication → Sign In / Providers → **Allow anonymous sign-ins**.                                                          |

**Error codes shown in the admin portal or on the app's welcome screen:**

- `jwt_secret_needed` / `jwt_secret_mismatch`: set or re-copy `SUPABASE_JWT_SECRET` on the zeno-api Worker.
- `token_wrong_project`: `SUPABASE_URL` on the zeno-api Worker is a different project from the one people sign in to.
- `jwks_unavailable`: the API can't reach `SUPABASE_URL`; check it's spelled correctly.
- `staff_check_failed`: `SUPABASE_SERVICE_ROLE_KEY` is wrong.
- `anonymous_provider_disabled` (Start as a guest): turn on anonymous sign-ins (above).
- Scanning shows its code under the message. `invalid_token`, `jwt_secret_*`, `token_wrong_project`: the sign-in settings above. `ocr_failed:ai_daily_limit`: the Workers AI free allowance (10,000 neurons a day) is used up; it resets at 00:00 UTC, or move the Cloudflare account to Workers Paid. `ocr_failed:ai_busy`: Workers AI was at capacity; try again. `ocr_failed:ai_unavailable`: check the `AI` binding on the zeno-api Worker and `OCR_MODEL`; the Worker's logs (Workers → zeno-api → Logs, search `ocr_failed`) show Cloudflare's exact message. `receipt_unreadable`: the photo itself couldn't be read. `internal_error`: the response includes a `requestId` to find in the logs. A scan only counts towards anyone's allowance once a receipt has been read; failed, timed-out and unreadable scans are never counted.
- `ocr_failed:timeout`: no model returned a receipt in time. The app streams each scan (progress lines, then the result), so it can wait up to 100 seconds; plain JSON requests (other clients) keep a 50-second budget. Each scan first asks `OCR_MODEL` for a compact answer (short keys, rows as arrays: about half the text to write, which is most of a scan's time). If it hasn't answered after 8 seconds (or fails), `OCR_FALLBACK_MODEL` (Mistral Small 3.1, a vision model on Workers AI) reads the same photo in parallel and the first valid receipt wins, so only slow scans use extra neurons; the app says "a second reader is helping". Set `OCR_FALLBACK_MODEL` to an empty string to turn that off, or to another Workers AI vision model (Moondream: `@cf/moondream/moondream3.1-9B-A2B`). If the backup model can't take the request, logs show `ocr_backup_failed <model> <message>`. Logs show `ocr_failed <model> <reason> <ms>`; Admin › Overview shows the median scan time, and `scan_events.model` which model read each scan. A scan is only counted when it worked and the app was still waiting.
- **Profile photos** are stored in the private Storage bucket `avatars`, created by the migration (`20261023000900_avatars.sql`). Leave it private: the API hands out signed links that expire after 6 hours, and only to the person, their Zeno friends and people on a shared bill.
- **Account deletion** cancels a Stripe subscription immediately (no proration, no refund) before the account is removed; if Stripe can't be reached, nothing is deleted and the person is asked to try again. App Store and Google Play subscriptions must be cancelled by the person in their store first.
- `turnstile_failed` / `captcha_failed` (Start as a guest): in Cloudflare → Turnstile, the widget's hostnames must include `zenoapp.midnightpoetry.studio` and `zeno.midnightpoetry.studio`; the app's `VITE_TURNSTILE_SITE_KEY` and Supabase's Bot protection secret must come from that same widget.

After changing a Worker secret or variable, Cloudflare uses it on the next request; after changing a `VITE_` build variable, re-run that Worker's build.

## Ads for free and guest users

Same model as Zyra. Admin portal › **Ads** (owners change, everyone on staff can view):

- **Ads in the app**: on/off, ads per app session (0–6), and where (History, after sharing). With no ad network, the card shows Zeno’s own Plus promotion (sign-up for guests). Plus and Lifetime never see ads, and nothing shows while scanning, checking or splitting.
- **Google AdSense**: paste the publisher ID (`ca-pub-…`) and the ad unit IDs, then switch it on. Google’s code loads only for people who answer the in-app question with **Allow** (and confirm they are 18+); everyone else keeps seeing the Plus promotion. Tick **Ask everyone again** after changing ad partners or the privacy policy.
- Before switching on: have `midnightpoetry.studio` approved in AdSense (the same approval Zyra uses), and publish Google’s “European regulations” message in AdSense › Privacy & messaging.
- The `zeno-app` Worker (`apps/app/worker/index.ts`) reads `/v1/ads/config` (cached 5 minutes). While AdSense or rewarded ads are on it serves `/ads.txt` and switches pages to Google’s nonce-based Content-Security-Policy; when both are off, pages keep the strict first-party policy. Its `API_URL` variable is set in `apps/app/wrangler.jsonc`.

### Scans for watching an ad (rewarded ads)

Guests and free accounts can choose to watch one full-screen Google ad for extra scans: offered on History (under the allowance) and when they run out (the Scan button opens a choice: watch an ad, Plus or a free account, or type it in). Google's AdSense rules forbid rewarding people for ordinary ads; rewarded ads are the allowed exception, so this uses Google Ad Manager's rewarded ads for the web, separately from the AdSense slots above.

1. In [Google Ad Manager](https://admanager.google.com) (free), create an ad unit with the **Rewarded** format for the web. Its path looks like `/12345678/zeno_rewarded_scans`.
2. In Ad Manager › Protections, allow non-instream video ads (Google requires this for rewarded ads).
3. Admin portal › Ads › **Scans for watching an ad**: paste the ad unit path and your Ad Manager publisher ID (`pub-…`, for ads.txt), set per plan the scans per ad, ads per day and ads per month, and the per-network daily cap; switch it on.

How it's kept honest:

- `POST /v1/ads/reward/start` records the ad (limits checked); Google's `rewardedSlotGranted` event in the browser means it was watched long enough; `POST /v1/ads/reward/claim` then adds the scans, once per ad, only for the person who started it, no sooner than 8 seconds after it started, and with the limits checked again.
- On the web, Google confirms the reward in the browser only, so a determined person could fake a claim. The per-day, per-month and per-network caps bound what that's worth.
- Extra scans count for the current allowance period only (`scan_bonus`), and Plus never sees the offer. Ads use non-personalised settings unless the person allowed personalised ads.

## Usernames

Every account picks a unique username once (5–20 letters or digits, no symbols, not case-sensitive), on its first sign-in or, for existing accounts, the next time it opens Zeno. People add each other to bills by exact username; the person gets a request and the bill appears in their history once they accept. Lookups show only the display name and are rate-limited. Names that look official (`admin…`, `zeno…`, `support`, …) are reserved.

## Claim links and combined bills

An account holder sends a link or shows a QR code; friends open it without an account, take a name and tap what they had. Each friend is an anonymous Supabase session, started once per browser after Turnstile.

- **Deploy order:** **Deploy Supabase** first (migration `20270101000100_claim_links.sql`), then `zeno-api`, then `zeno-app`. The migration works with the API already running, and both the new API and the new app need it.
- **Many guests on one Wi-Fi** start their sessions from one address. Supabase → Authentication → Rate Limits → **anonymous sign-ins** defaults to 30 an hour per address, and that's fine to keep: at the limit, new friends are offered a free account (which doesn't count towards it) or mobile data. Raise it only if that screen turns up often. Turnstile still checks each one.
- Links close after 30 days. The daily purge (03:10 Singapore time) then deletes the link with the names and picks on it: at once if the bill was locked, or after another 30 days if it never was, so the payer can still renew it. The saved bill stays.
- Nothing needs switching on, and there are no new secrets.

## Friends, treats and vouchers

- **Deploy order:** **Deploy Supabase** first (migration `20270102000100_friends_treats_discounts.sql`, after `20270101000100_claim_links.sql`), then `zeno-api`, then `zeno-app`. The migration works with the API already running, and both the new API and the new app need it.
- Nothing to configure. Bills saved before this keep their shares exactly as they were.

## Long receipts, translated names and spending

- **Deploy order:** **Deploy Supabase** first (migration `20270103000100_spending_translations_long_receipts.sql`, after the two before it), then `zeno-api`, then `zeno-app` and `zeno-admin`. The migration works with the API already running, and both the new API and the new app need it. An older app that is still open keeps working: it never asks for a long receipt.
- **Nothing to configure.** Admin portal, Limits, has a new setting, **Photos for one long receipt** (4). Each photo is one reading from the daily Workers AI allowance, though the whole receipt counts as one scan for the person. Set it to 1 to turn long receipts off.
- Translating is one short request to `OCR_STRUCTURE_MODEL`, once each time someone taps Translate.
- Check after deploying, with the real reader: photograph only the top half of a long receipt (Zeno should say it keeps going), then the rest; and translate a receipt in another language.
