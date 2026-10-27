/**
 * The terms of use, privacy policy and FAQ, as published in the admin portal.
 * Read from the API once per build; the API rebuilds the site whenever an
 * owner publishes, and when a scheduled version starts.
 *
 * If the API can't be reached the build FAILS, so Cloudflare keeps the last
 * good site live instead of shipping outdated legal pages. CI and offline
 * builds can set ZENO_CONTENT_OFFLINE=1 to use content-snapshot.json
 * (Version 1) instead.
 */
import { FaqItemSchema, LEGAL_DOCS, type LegalDoc } from '@zeno/core';
import { z } from 'zod';
import snapshot from './content-snapshot.json';
import { API_URL } from './site';

const Version = z.object({
  id: z.string().nullable(),
  version: z.string().regex(/^\d{1,4}(\.\d{1,4})?$/),
  kind: z.enum(['initial', 'minor', 'material']),
  effectiveAt: z.string(),
  publishedAt: z.string().nullable(),
  summary: z.array(z.string().max(200)).max(3),
  requireAcceptance: z.boolean(),
  bodyMd: z.string().min(1).max(60_000),
});
const DocContent = z.object({
  current: Version,
  upcoming: Version.nullable(),
  versions: z.array(Version).min(1),
});
const Legal = z.object({ docs: z.object({ terms: DocContent, privacy: DocContent }) });
const Faq = z.object({
  items: z.array(FaqItemSchema.pick({ id: true, q: true, a: true, privacyLink: true })).max(20),
  publishedAt: z.string().nullable(),
});

export type LegalVersion = z.infer<typeof Version>;
export type LegalContent = z.infer<typeof DocContent>;
export type FaqEntry = z.infer<typeof Faq>['items'][number];

const offline = () => process.env.ZENO_CONTENT_OFFLINE === '1';

async function fetchJson<T>(path: string, schema: z.ZodType<T>, fallback: unknown): Promise<T> {
  try {
    const r = await fetch(`${API_URL}${path}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`${path} answered ${r.status}`);
    const parsed = schema.safeParse(await r.json());
    if (!parsed.success)
      throw new Error(`${path} returned unexpected content: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  } catch (e) {
    if (!offline())
      throw new Error(
        `Legal pages and FAQ: ${(e as Error).message}. The build stops so the live site keeps its current pages. ` +
          'For a build without the API (CI, offline), set ZENO_CONTENT_OFFLINE=1.',
      );
    console.warn(`content: ${(e as Error).message}; using content-snapshot.json (ZENO_CONTENT_OFFLINE=1)`);
    return schema.parse(fallback);
  }
}

let legal: Promise<z.infer<typeof Legal>> | null = null;
let faq: Promise<z.infer<typeof Faq>> | null = null;

export function getLegal(doc: LegalDoc): Promise<LegalContent> {
  legal ??= fetchJson('/v1/public/legal', Legal, snapshot.legal);
  return legal.then((l) => l.docs[doc]);
}

export async function getAllLegal(): Promise<Record<LegalDoc, LegalContent>> {
  const entries = await Promise.all(LEGAL_DOCS.map(async (d) => [d, await getLegal(d)] as const));
  return Object.fromEntries(entries) as Record<LegalDoc, LegalContent>;
}

/** The FAQ questions shown on the landing page (hidden ones never leave the admin portal). */
export function getFaqs(): Promise<FaqEntry[]> {
  faq ??= fetchJson('/v1/public/faq', Faq, snapshot.faq);
  return faq.then((f) => f.items);
}

/** YYYY-MM-DD in Singapore for an instant. */
export const sgDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
