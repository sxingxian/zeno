/**
 * Search and sharing: page titles, descriptions, dates and the structured data
 * (JSON-LD) that tells search engines and AI assistants what Zeno is.
 * One source for the pages, the sitemap and llms.txt, so they never disagree.
 */
import { plainInline } from '@zeno/core';
import type { FaqEntry } from './content';
import type { Plans } from './plans';
import { APP_URL, CONTACT_EMAIL } from './site';

export const SITE_URL = 'https://zeno.midnightpoetry.studio';
export const SITE_NAME = 'Zeno';
export const STUDIO = 'Midnight Poetry Studio';
export const LOCALE = 'en-SG';

export const DEFAULT_TITLE = 'Zeno — Scan a receipt, split the bill by item';
export const DEFAULT_DESCRIPTION =
  'Snap any receipt and Zeno splits the bill by what each person ordered, sharing GST, service charge and discounts fairly. Free to start, no sign-up.';

/** The link-preview image (L1 "Peek receipt"). Source: scripts/og/og-image.html. */
export const OG_IMAGE = {
  path: '/og-image.png',
  width: 1200,
  height: 630,
  alt: 'Zeno: every line, fairly yours. Peek the monkey looks over a receipt from Midnight Poetry Cafe split between Alicia, Ben and Chen.',
};

export interface PageInfo {
  path: string;
  title: string;
  description: string;
  /**
   * Last real content change, YYYY-MM-DD (Singapore), used as the sitemap lastmod. For the privacy
   * policy and terms it is replaced at build time by the start date of the version in effect.
   */
  updated: string;
  changefreq: 'weekly' | 'monthly' | 'yearly';
  priority: number;
}

/** Every page that search engines may index. Anything not listed here is not in the sitemap. */
export const PAGES = {
  home: {
    path: '/',
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    updated: '2026-10-27',
    changefreq: 'weekly',
    priority: 1,
  },
  privacy: {
    path: '/privacy',
    title: 'Privacy policy · Zeno',
    description:
      "How Zeno collects, uses and protects your personal data under Singapore's PDPA, and how to download or delete it.",
    updated: '2026-10-23',
    changefreq: 'yearly',
    priority: 0.3,
  },
  terms: {
    path: '/terms',
    title: 'Terms of use · Zeno',
    description:
      'The terms for using Zeno, the receipt-scanning bill splitter, including accounts, Zeno Plus and Lifetime Plus.',
    updated: '2026-10-23',
    changefreq: 'yearly',
    priority: 0.3,
  },
} as const satisfies Record<string, PageInfo>;

export const absolute = (path: string) => new URL(path, SITE_URL).toString();

/** "23 October 2026" for a YYYY-MM-DD date. */
export function longDate(ymd: string): string {
  return new Date(`${ymd}T12:00:00+08:00`).toLocaleDateString('en-SG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Singapore',
  });
}

/** Start-of-day Singapore time as ISO 8601, for dateModified and lastmod. */
export const isoDate = (ymd: string) => `${ymd}T00:00:00+08:00`;

/**
 * Serialise JSON-LD for an inline <script type="application/ld+json">.
 * Escapes <, >, & and line separators so no text (including prices from the
 * API) can close the script element or break out of it.
 */
export function jsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'));
}

const ORG_ID = `${SITE_URL}/#organization`;
const SITE_ID = `${SITE_URL}/#website`;
const APP_ID = `${SITE_URL}/#app`;

/** On every page: who publishes Zeno, and the website itself. */
export function siteGraph() {
  return [
    {
      '@type': 'Organization',
      '@id': ORG_ID,
      name: SITE_NAME,
      url: SITE_URL,
      logo: {
        '@type': 'ImageObject',
        url: absolute('/icon-512.png'),
        width: 512,
        height: 512,
      },
      email: CONTACT_EMAIL,
      contactPoint: {
        '@type': 'ContactPoint',
        contactType: 'customer support',
        email: CONTACT_EMAIL,
        availableLanguage: ['en'],
      },
      parentOrganization: { '@type': 'Organization', name: STUDIO },
      address: { '@type': 'PostalAddress', addressCountry: 'SG' },
    },
    {
      '@type': 'WebSite',
      '@id': SITE_ID,
      name: SITE_NAME,
      alternateName: 'Zeno bill splitter',
      url: `${SITE_URL}/`,
      inLanguage: LOCALE,
      publisher: { '@id': ORG_ID },
    },
  ];
}

export function webPage(page: PageInfo, extra: Record<string, unknown> = {}) {
  const url = absolute(page.path);
  return {
    '@type': 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: page.title,
    description: page.description,
    inLanguage: LOCALE,
    isPartOf: { '@id': SITE_ID },
    dateModified: isoDate(page.updated),
    ...extra,
  };
}

const price = (cents: number) => (cents / 100).toFixed(2);

/**
 * The app, with its plans. Plus prices come from the admin portal at build
 * time; the API rebuilds the site when an owner saves new prices, so these
 * stay current. Lifetime Plus is left out: it is only on sale in a window.
 */
export function appEntity(plans: Plans) {
  const offers: Record<string, unknown>[] = [
    {
      '@type': 'Offer',
      name: 'Free',
      description: 'Scan and split receipts as a guest, or with a free account that keeps your history.',
      price: '0',
      priceCurrency: 'SGD',
      url: `${SITE_URL}/#plans`,
    },
  ];
  for (const [period, unit, label] of [
    ['monthly', 'MON', 'Zeno Plus, monthly'],
    ['yearly', 'ANN', 'Zeno Plus, yearly'],
  ] as const) {
    const p = plans.prices?.[period];
    if (!p || p.currency !== 'SGD' || !Number.isInteger(p.amountCents) || p.amountCents <= 0) continue;
    offers.push({
      '@type': 'Offer',
      name: label,
      price: price(p.amountCents),
      priceCurrency: 'SGD',
      url: `${SITE_URL}/#plans`,
      priceSpecification: {
        '@type': 'UnitPriceSpecification',
        price: price(p.amountCents),
        priceCurrency: 'SGD',
        referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: unit },
      },
    });
  }
  return {
    '@type': 'WebApplication',
    '@id': APP_ID,
    name: SITE_NAME,
    url: `${SITE_URL}/`,
    installUrl: APP_URL,
    description:
      'Zeno reads a photo of a receipt with AI, lets you tap who had each item, and splits the bill fairly: tax (such as GST), service charge and discounts are shared in proportion to what each person ordered. Share an itemised picture of who owes what.',
    applicationCategory: 'FinanceApplication',
    applicationSubCategory: 'Bill splitter',
    operatingSystem: 'Any (web browser)',
    browserRequirements: 'Requires JavaScript. Scanning works best on a phone.',
    inLanguage: LOCALE,
    image: absolute(OG_IMAGE.path),
    publisher: { '@id': ORG_ID },
    featureList: [
      'AI receipt scanning (the photo is never stored)',
      'Itemised bill splitting: tap who had what',
      'Shared items split evenly between the people who had them',
      'GST, VAT or sales tax, service charge, tips and discounts shared proportionally',
      'Shareable itemised summary picture',
      'No account needed to start; friends do not need the app',
      'History saved with a free account',
      'Plus: desktop dashboard, spending insights, PDF and CSV reports',
    ],
    offers,
  };
}

/** The FAQ as shown on the page (the admin portal's published, visible questions). */
export function faqEntity(faqs: FaqEntry[]) {
  return {
    '@type': 'FAQPage',
    '@id': `${SITE_URL}/#faq`,
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: plainInline(f.a) },
    })),
  };
}

export function graph(nodes: unknown[]) {
  return { '@context': 'https://schema.org', '@graph': [...siteGraph(), ...nodes] };
}
