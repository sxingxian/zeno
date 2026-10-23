// Single-page fallback and security headers for the admin Worker.
// Assets live in dist/admin/*; the SPA fallback serves dist/index.html, so we
// copy the admin index there. _headers must sit at the assets root.
import { copyFileSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist/index.html', { force: true });
copyFileSync('dist/admin/index.html', 'dist/index.html');

const api = process.env.VITE_API_URL || 'https://zenoapi.midnightpoetry.studio';
const csp = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${api} https://*.supabase.co https://challenges.cloudflare.com`,
  'frame-src https://challenges.cloudflare.com',
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

writeFileSync(
  'dist/_headers',
  `/admin*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store

/admin/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
`,
);
console.log('postbuild: wrote dist/index.html and dist/_headers');
