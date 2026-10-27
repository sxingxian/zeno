// Post-build: fail the build if anything search engines, link previews or AI
// assistants rely on is missing or wrong. Runs on apps/site/dist after csp.mjs.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIST = 'dist';
const SITE = 'https://zeno.midnightpoetry.studio';
const problems = [];
const fail = (where, msg) => problems.push(`${where}: ${msg}`);

const attr = (html, re) => html.match(re)?.[1]?.replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();
const meta = (html, key) =>
  attr(html, new RegExp(`<meta[^>]+(?:name|property)="${key}"[^>]+content="([^"]*)"`));

const pages = readdirSync(DIST).filter((f) => f.endsWith('.html'));
const indexable = new Map(); // canonical URL -> file

for (const file of pages) {
  const html = readFileSync(join(DIST, file), 'utf8');
  const title = attr(html, /<title>([^<]*)<\/title>/);
  const robots = meta(html, 'robots') ?? '';
  const noindex = robots.includes('noindex');

  if (!title) fail(file, 'no <title>');
  if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) fail(file, 'needs exactly one <h1>');
  if (!/<html lang="en-SG"/.test(html)) fail(file, 'missing lang="en-SG"');

  if (file === '404.html') {
    if (!noindex) fail(file, 'must be noindex');
    if (/rel="canonical"/.test(html)) fail(file, 'must not have a canonical URL');
    continue;
  }
  if (noindex) {
    fail(file, 'public page is noindex (add it to PAGES in src/data/seo.ts)');
    continue;
  }

  const desc = meta(html, 'description') ?? '';
  if (title.length > 65) fail(file, `title is ${title.length} characters (keep ≤ 65 so it isn't cut off)`);
  if (desc.length < 70 || desc.length > 160) fail(file, `description is ${desc.length} characters (70–160)`);

  const canonical = attr(html, /<link rel="canonical" href="([^"]+)"/);
  if (!canonical?.startsWith(SITE)) fail(file, 'canonical URL missing or not on the site');
  else indexable.set(canonical, file);
  if (meta(html, 'og:url') !== canonical) fail(file, 'og:url differs from the canonical URL');
  if (meta(html, 'og:image') !== `${SITE}/og-image.png`) fail(file, 'og:image is not the link-preview image');
  if (!meta(html, 'og:image:alt')) fail(file, 'og:image:alt missing');
  if (meta(html, 'twitter:card') !== 'summary_large_image')
    fail(file, 'twitter:card should be summary_large_image');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (ld.length !== 1) {
    fail(file, `expected one JSON-LD block, found ${ld.length}`);
    continue;
  }
  let data;
  try {
    data = JSON.parse(ld[0][1]);
  } catch (e) {
    fail(file, `JSON-LD does not parse: ${e.message}`);
    continue;
  }
  if (data['@context'] !== 'https://schema.org') fail(file, 'JSON-LD @context');
  const types = (data['@graph'] ?? []).map((n) => n['@type']);
  for (const t of ['Organization', 'WebSite', 'WebPage'])
    if (!types.includes(t)) fail(file, `JSON-LD has no ${t}`);
  const page = data['@graph'].find((n) => n['@type'] === 'WebPage');
  if (page && page.url !== canonical) fail(file, 'JSON-LD WebPage url differs from the canonical URL');

  if (file === 'index.html') {
    for (const t of ['WebApplication', 'FAQPage']) if (!types.includes(t)) fail(file, `JSON-LD has no ${t}`);
    const faq = data['@graph'].find((n) => n['@type'] === 'FAQPage');
    const shown = (html.match(/<details[\s>]/g) ?? []).length;
    if (faq && faq.mainEntity.length !== shown)
      fail(file, `FAQPage has ${faq.mainEntity.length} questions but the page shows ${shown}`);
    const app = data['@graph'].find((n) => n['@type'] === 'WebApplication');
    for (const o of app?.offers ?? [])
      if (!/^\d+(\.\d{2})?$/.test(o.price) || o.priceCurrency !== 'SGD') fail(file, `bad offer ${o.name}`);
    const h1 = attr(html, /<h1[^>]*>([\s\S]*?)<\/h1>/)?.replace(/<[^>]+>/g, '');
    if (!/bill splitter/i.test(h1 ?? '')) fail(file, 'the <h1> should say what Zeno is ("bill splitter")');
  }
}

// Older and upcoming legal versions (/terms/v/2, /privacy/v/1/changes…): readable, but kept out of search.
const nested = (dir) =>
  readdirSync(join(DIST, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? nested(join(dir, e.name)) : e.name.endsWith('.html') ? [join(dir, e.name)] : [],
  );
let versionPages = 0;
for (const dir of ['terms', 'privacy']) {
  if (!existsSync(join(DIST, dir))) {
    fail(`${dir}/`, 'no version pages (expected at least Version 1)');
    continue;
  }
  for (const file of nested(dir)) {
    versionPages++;
    const html = readFileSync(join(DIST, file), 'utf8');
    if (!(meta(html, 'robots') ?? '').includes('noindex')) fail(file, 'version pages must be noindex');
    if (/rel="canonical"/.test(html)) fail(file, 'version pages must not have a canonical URL');
    if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) fail(file, 'needs exactly one <h1>');
    if (!/<html lang="en-SG"/.test(html)) fail(file, 'missing lang="en-SG"');
  }
}

// Sitemap: exactly the indexable pages.
const sitemap = existsSync(join(DIST, 'sitemap.xml')) ? readFileSync(join(DIST, 'sitemap.xml'), 'utf8') : '';
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
if (!locs.length) fail('sitemap.xml', 'missing or empty');
for (const l of locs) if (!indexable.has(l)) fail('sitemap.xml', `${l} is not an indexable page`);
for (const u of indexable.keys()) if (!locs.includes(u)) fail('sitemap.xml', `${u} is missing`);
for (const d of lastmods)
  if (Number.isNaN(Date.parse(d)) || Date.parse(d) > Date.now() + 864e5)
    fail('sitemap.xml', `bad lastmod ${d}`);

// robots.txt: sitemap listed, /admin closed, search never blocked for everyone.
const robots = readFileSync(join(DIST, 'robots.txt'), 'utf8');
if (!robots.includes(`Sitemap: ${SITE}/sitemap.xml`)) fail('robots.txt', 'no Sitemap line');
const star = robots.split(/User-agent: \*/)[1] ?? '';
if (!/Disallow: \/admin/.test(star)) fail('robots.txt', 'must disallow /admin');
if (/^Disallow: \/\s*$/m.test(star)) fail('robots.txt', 'blocks every crawler');
for (const bot of ['Googlebot', 'Bingbot', 'OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot']) {
  const group = robots.split(/\n(?=User-agent:)/).find((g) => new RegExp(`User-agent: ${bot}\\b`).test(g));
  if (group && /^Disallow: \/\s*$/m.test(group)) fail('robots.txt', `${bot} is blocked`);
}

// Images and llms.txt.
const png = (f) => {
  const b = readFileSync(join(DIST, f));
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};
for (const [f, w, h] of [
  ['og-image.png', 1200, 630],
  ['favicon-96.png', 96, 96],
  ['icon-192.png', 192, 192],
]) {
  if (!existsSync(join(DIST, f))) fail(f, 'missing');
  else if (png(f).w !== w || png(f).h !== h) fail(f, `should be ${w}×${h}`);
}
if (!existsSync(join(DIST, 'favicon.ico'))) fail('favicon.ico', 'missing');
const llms = existsSync(join(DIST, 'llms.txt')) ? readFileSync(join(DIST, 'llms.txt'), 'utf8') : '';
if (!llms.startsWith('# Zeno\n\n> ')) fail('llms.txt', 'missing or not in llms.txt format');

if (problems.length) {
  console.error(`seo-check: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `seo-check: ${indexable.size} indexable pages, ${versionPages} legal version pages, sitemap, robots.txt, images and llms.txt OK`,
);
