// Post-build step for the zeno-site Worker (same approach as Zyra):
// 1. Copies the admin portal build into the website build at /admin, so one
//    Worker serves zeno.midnightpoetry.studio and zeno.midnightpoetry.studio/admin.
// 2. Adds the admin portal's own security headers (its CSP allows Supabase Auth
//    and Cloudflare Turnstile; the website's doesn't) and page links (_redirects).
// Run after `turbo run build --filter=@zeno/site --filter=@zeno/admin`.
import { appendFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const site = resolve(root, 'apps/site/dist');
const admin = resolve(root, 'apps/admin/dist');

if (!existsSync(site)) throw new Error('assemble-site: build apps/site first');
if (!existsSync(admin)) throw new Error('assemble-site: build apps/admin first');

const target = resolve(site, 'admin');
rmSync(target, { recursive: true, force: true });
cpSync(admin, target, { recursive: true });
console.log('assemble-site: admin portal copied to apps/site/dist/admin');

// Client-side routes of the admin portal (BrowserRouter, basename /admin).
const routes = ['accept', 'pricing', 'limits', 'ads', 'legal', 'users', 'promos', 'compliance', 'staff'];
writeFileSync(resolve(site, '_redirects'), routes.map((r) => `/admin/${r} /admin 200`).join('\n') + '\n');

const api = process.env.VITE_API_URL || 'https://zenoapi.midnightpoetry.studio';
const turnstile = 'https://challenges.cloudflare.com';
const adminCsp = [
  "default-src 'self'",
  `script-src 'self' ${turnstile}`,
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${api} https://*.supabase.co ${turnstile}`,
  `frame-src ${turnstile}`,
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

const adminBlock = (pattern) => `
${pattern}
  ! Content-Security-Policy
  ! Referrer-Policy
  Content-Security-Policy: ${adminCsp}
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
`;

const headers = resolve(site, '_headers');
if (!existsSync(headers) || !readFileSync(headers, 'utf8').includes('Content-Security-Policy')) {
  throw new Error('assemble-site: apps/site/dist/_headers missing (apps/site build runs scripts/csp.mjs)');
}
appendFileSync(
  headers,
  adminBlock('/admin') +
    adminBlock('/admin/*') +
    `
/admin/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
`,
);
console.log('assemble-site: admin headers and page links written');
