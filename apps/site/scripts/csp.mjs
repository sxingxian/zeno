// Post-build: write dist/_headers with a strict Content-Security-Policy.
// Every inline <script>, <style> and style="" attribute that Astro emitted is
// allowed by its SHA-256 hash, so no 'unsafe-inline' is ever needed.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIST = 'dist';
const api = process.env.PUBLIC_API_URL || 'https://zenoapi.midnightpoetry.studio';
const hash = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

function htmlFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? htmlFiles(p) : p.endsWith('.html') ? [p] : [];
  });
}

const scripts = new Set();
const styles = new Set();
const attrs = new Set();
for (const file of htmlFiles(DIST)) {
  const html = readFileSync(file, 'utf8');
  // JSON-LD (type="application/ld+json") is data, never run, so CSP doesn't apply to it.
  for (const m of html.matchAll(
    /<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/g,
  ))
    if (m[1].trim()) scripts.add(hash(m[1]));
  for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) styles.add(hash(m[1]));
  for (const m of html.matchAll(/\sstyle="([^"]*)"/g))
    attrs.add(
      hash(
        m[1]
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, '&'),
      ),
    );
}

const styleSrc = ["'self'", ...styles, ...(attrs.size ? ["'unsafe-hashes'", ...attrs] : [])];
const csp = [
  "default-src 'self'",
  `script-src 'self' ${[...scripts].join(' ')}`.trim(),
  `style-src ${styleSrc.join(' ')}`,
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ${api}`,
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

writeFileSync(
  join(DIST, '_headers'),
  `/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin

/_astro/*
  Cache-Control: public, max-age=31536000, immutable

/llms.txt
  X-Robots-Tag: noindex
  Cache-Control: public, max-age=3600

/sitemap.xml
  Cache-Control: public, max-age=3600

/og-image.png
  Cache-Control: public, max-age=86400
`,
);
console.log(
  `csp: ${scripts.size} inline scripts, ${styles.size} inline styles, ${attrs.size} style attributes hashed`,
);
