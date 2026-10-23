# Deploying Zeno

Everything deploys from the `main` branch of `sxingxian/zeno`:

| What | Where it runs | How it deploys |
|---|---|---|
| `apps/site` — landing page | Worker `zeno-site` · `zeno.midnightpoetry.studio` | Cloudflare Workers Builds |
| `apps/admin` — admin portal | Worker `zeno-admin` · route `zeno.midnightpoetry.studio/admin*` | Cloudflare Workers Builds |
| `apps/app` — the PWA | Worker `zeno-app` · `zenoapp.midnightpoetry.studio` | Cloudflare Workers Builds |
| `apps/api` — the API | Worker `zeno-api` · `zenoapi.midnightpoetry.studio` | Cloudflare Workers Builds |
| `supabase/migrations` — database | Supabase project (Singapore) | GitHub Action `Database` |

A push to `main` rebuilds only the Workers whose files changed (build watch paths), and pushes any new migration to Supabase after it passes tests on a throwaway database.

The order below matters the first time. After that, it's just `git push`.

---

## 1. Supabase (once)

### 1.1 GitHub secrets for migrations

In GitHub › `sxingxian/zeno` › Settings › Secrets and variables › Actions, add:

| Secret | Where to find it |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | supabase.com › Account › Access tokens › Generate (name it "GitHub Actions") |
| `SUPABASE_PROJECT_ID` | Project › Settings › General › Project ID (the 20-letter ref) |
| `SUPABASE_DB_PASSWORD` | The database password you set when creating the project (reset it under Settings › Database if unknown) |

Then Settings › Environments › New environment `production`. Optional but recommended: add yourself as a required reviewer, so every production schema change waits for a click.

The first push to `main` runs `.github/workflows/database.yml`, which starts a local Supabase, applies all migrations, runs `supabase/tests/*.sql` (RLS, quotas, MFA, bill saving), and then `supabase db push` to production.

> If the project already has tables you created by hand, run `supabase db diff` locally first. `db push` only adds migrations; it never drops what's already there.

### 1.2 Auth settings (dashboard; not pushed by the workflow)

Authentication › Sign In / Providers:

- **Email:** on. **Confirm email:** off (the 6-digit code is the confirmation). **Secure email change:** on.
- **Email OTP expiration:** 600 seconds. **OTP length:** 6.
- **Allow anonymous sign-ins:** on (guests).
- **Allow new users to sign up:** on.

Authentication › Multi-Factor: **TOTP** enrolment and verification on.

Authentication › Attack Protection:

- **Enable Captcha protection:** on, provider **Cloudflare Turnstile**, secret = your Turnstile secret key (see 3.1). This protects anonymous sign-ins and code requests.
- Rate limits: keep defaults; lower "emails per hour" once you're on custom SMTP.

Authentication › URL Configuration:

- **Site URL:** `https://zenoapp.midnightpoetry.studio`
- **Redirect URLs:** `https://zenoapp.midnightpoetry.studio/**`, `https://zeno.midnightpoetry.studio/admin/**`

Authentication › Emails:

- **SMTP settings:** custom SMTP with Resend — host `smtp.resend.com`, port `465`, user `resend`, password = a Resend API key, sender `hello@midnightpoetry.studio` (after verifying the domain in Resend).
- Templates **Magic link** and **Confirm signup**: subject "Your Zeno sign-in code", body from `supabase/templates/sign-in-code.html`. The body must contain `{{ .Token }}` — that's what makes Supabase send a 6-digit code instead of a link.

### 1.3 First admin (owner)

Admins are invited from the portal, but the very first owner has to be created by hand:

1. Open `https://zenoapp.midnightpoetry.studio`, choose **Continue with email**, and sign in with your admin email once (this creates the account).
2. In Supabase › SQL editor, run:

   ```sql
   insert into public.admin_roles (user_id, role)
   select id, 'owner' from auth.users where email = 'you@yourdomain.com';
   ```

3. Open `https://zeno.midnightpoetry.studio/admin`, sign in with the same email, and set up your authenticator app when asked. Invite other staff from **Staff**.

---

## 2. Cloudflare Workers Builds (once per Worker)

For each of the four Workers: Cloudflare dashboard › Workers & Pages › Create › Import a repository › GitHub › `sxingxian/zeno`. Use the same settings pattern for all four:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Root directory | `apps/<name>` (table below) |
| Build command | `pnpm install --frozen-lockfile && pnpm turbo run build --filter=@zeno/<name>` |
| Deploy command | `npx wrangler deploy` |
| Non-production branch deploys | Off (enable later for staging if wanted) |

Build variables for every Worker (Settings › Build › Variables and secrets):

| Variable | Value | Why |
|---|---|---|
| `SKIP_DEPENDENCY_INSTALL` | `1` | The build command installs the whole pnpm workspace from the repo-root lockfile |
| `PNPM_VERSION` | `10.28.0` | Matches `packageManager` in package.json |
| `NODE_VERSION` | `22` | Matches `.nvmrc` |

| Worker | Root directory | Build watch paths | Extra build variables |
|---|---|---|---|
| `zeno-api` | `apps/api` | `apps/api/*`, `packages/core/*`, `pnpm-lock.yaml` | — (build command: use `pnpm turbo run typecheck test --filter=@zeno/api` so a failing test stops the deploy) |
| `zeno-app` | `apps/app` | `apps/app/*`, `packages/*`, `pnpm-lock.yaml` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL=https://zenoapi.midnightpoetry.studio`, `VITE_TURNSTILE_SITE_KEY` |
| `zeno-admin` | `apps/admin` | `apps/admin/*`, `packages/ui/*`, `packages/tokens/*`, `pnpm-lock.yaml` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL=https://zenoapi.midnightpoetry.studio`, `VITE_TURNSTILE_SITE_KEY` |
| `zeno-site` | `apps/site` | `apps/site/*`, `packages/tokens/*`, `pnpm-lock.yaml` | optional: `PUBLIC_PLUS_MONTHLY` (e.g. `S$4.90`), `PUBLIC_PLUS_YEARLY`, `PUBLIC_CONTACT_EMAIL` |

The custom domains and the `/admin*` route are declared in each `wrangler.jsonc`, so the first deploy creates them (the `midnightpoetry.studio` zone must be on the same Cloudflare account). A Worker route takes precedence over a Custom Domain on the same hostname, so `/admin*` goes to `zeno-admin` and everything else to `zeno-site`.

Deploy `zeno-api` first, then the others.

### 2.1 API runtime variables and secrets

`zeno-api` › Settings › Variables and secrets (runtime, not build). `keep_vars` in `wrangler.jsonc` stops deploys from wiping them.

| Name | Type | Value |
|---|---|---|
| `SUPABASE_URL` | Text | `https://<project-ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Text | Project › Settings › API keys › Publishable key |
| `STRIPE_PRICE_MONTHLY` | Text | `price_…` (Stripe › Products › Zeno Plus › monthly price) |
| `STRIPE_PRICE_YEARLY` | Text | `price_…` |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret | Settings › API keys › Secret key (`sb_secret_…`) |
| `STRIPE_SECRET_KEY` | Secret | Stripe › Developers › API keys › Secret key. Prefer a **restricted key** with write access to Checkout Sessions, Customers, Billing Portal and read access to Subscriptions |
| `STRIPE_WEBHOOK_SECRET` | Secret | `whsec_…` from the webhook below |
| `RESEND_API_KEY` | Secret | Resend › API keys (sending access, domain `midnightpoetry.studio`) |
| `TURNSTILE_SECRET_KEY` | Secret | Turnstile widget secret (3.1) |
| `IP_HASH_SECRET` | Secret | 32+ random characters (`openssl rand -base64 32`). Never change it casually: it resets guest per-network limits |
| `SUPABASE_JWT_SECRET` | Secret, optional | Only if your project still signs tokens with the legacy HS256 secret. New projects use JWKS automatically |

Workers AI needs nothing extra: the `AI` binding is in `wrangler.jsonc`. The Rate Limiting bindings are created on first deploy.

---

## 3. Other services (once)

### 3.1 Turnstile

Cloudflare › Turnstile › Add widget "Zeno", hostnames `zenoapp.midnightpoetry.studio` and `zeno.midnightpoetry.studio` (the admin portal; add `localhost` for development), mode **Managed**. Put the site key in `VITE_TURNSTILE_SITE_KEY` (build variable on both zeno-app and zeno-admin) and the secret key in both `TURNSTILE_SECRET_KEY` (zeno-api) and Supabase › Attack Protection.

### 3.2 Stripe

1. Products › Add product "Zeno Plus" with a monthly and a yearly recurring price in SGD (tax behaviour: inclusive, if GST-registered). Copy both price ids into the API variables.
2. Developers › Webhooks › Add endpoint `https://zenoapi.midnightpoetry.studio/v1/webhooks/stripe` with events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Settings › Billing › Customer portal: allow cancelling and switching between the two prices.

### 3.3 Resend

Add and verify the domain `midnightpoetry.studio` (SPF, DKIM, and a DMARC record). Used for Supabase sign-in codes (SMTP) and API emails (bill requests, staff invites, monthly reports).

### 3.4 Cloudflare Access for the admin portal (strongly recommended)

The admin portal shares a hostname (and so a browser origin) with the public landing page. To keep the portal invisible to everyone else: Zero Trust › Access › Applications › Self-hosted, domain `zeno.midnightpoetry.studio`, path `admin`, policy "Allow" for your staff emails (one-time PIN or your identity provider). The free plan covers up to 50 users. Staff then pass Access, the email code and the authenticator.

---

## 4. Everyday flow

- Change code → open a PR → **CI** (typecheck, lint, tests, build, dependency audit) and, for `supabase/**`, **Database** (migrations + RLS tests) run.
- Merge to `main` → Cloudflare rebuilds the affected Workers; the Database workflow pushes new migrations.
- New migration: `pnpm db:new <name>`, write SQL in `supabase/migrations/`, add assertions to `supabase/tests/`. Never edit a migration that has already reached production; add a new one.

Turn on branch protection for `main` (Settings › Branches) requiring the **CI** and **Database** checks, so nothing deploys without passing them.

## 5. Local development

```bash
pnpm install
supabase start                      # local Postgres, Auth and Studio; applies migrations
cp apps/api/.dev.vars.example apps/api/.dev.vars    # fill in from `supabase status`
cp apps/app/.env.example apps/app/.env.local
cp apps/admin/.env.example apps/admin/.env.local
pnpm dev                            # api :8787, app :5173, admin :5174/admin, site :4321
```

Local sign-in codes appear in the local mail viewer at http://127.0.0.1:54324.
