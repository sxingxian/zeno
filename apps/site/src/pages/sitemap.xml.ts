import type { APIRoute } from 'astro';
import { getAllLegal, sgDay } from '../data/content';
import { PAGES, absolute, isoDate } from '../data/seo';

/**
 * sitemap.xml, built from PAGES: only indexable pages, with their last real change.
 * The legal pages' date is when the version in effect started (set in the admin portal).
 */
export const GET: APIRoute = async () => {
  const legal = await getAllLegal();
  const pages = {
    ...PAGES,
    terms: { ...PAGES.terms, updated: sgDay(legal.terms.current.effectiveAt) },
    privacy: { ...PAGES.privacy, updated: sgDay(legal.privacy.current.effectiveAt) },
  };
  const urls = Object.values(pages)
    .map(
      (p) => `  <url>
    <loc>${absolute(p.path)}</loc>
    <lastmod>${isoDate(p.updated)}</lastmod>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority.toFixed(1)}</priority>
  </url>`,
    )
    .join('\n');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8' } },
  );
};
