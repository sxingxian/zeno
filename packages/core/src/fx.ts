import { minorUnits, type Cents } from './money';

/**
 * Currency conversion for a bill: the receipt stays in the currency it was
 * paid in, and each person's share is also shown in the currency the group
 * settles in. `rate` is how many units of `to` one unit of the receipt's
 * currency buys (1 JPY = 0.0092 SGD → 0.0092).
 */
export interface Conversion {
  to: string;
  rate: number;
  /** Date the rate is for (YYYY-MM-DD), when known. */
  date: string | null;
  /** 'reference': official central-bank reference rate for the date; 'market': daily market rate; 'manual': typed in. */
  source: 'reference' | 'market' | 'manual';
}

export const MIN_RATE = 1e-7;
export const MAX_RATE = 1e7;

export function validRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= MIN_RATE && rate <= MAX_RATE;
}

/** Minor units of `from` → minor units of `to` (unrounded). */
function factor(from: string, to: string, rate: number): number {
  return rate * 10 ** (minorUnits(to) - minorUnits(from));
}

/** Convert one amount, rounding half away from zero. */
export function convertCents(cents: Cents, from: string, to: string, rate: number): Cents {
  const v = cents * factor(from, to, rate);
  // Round on a 1e-9 grid first so binary floating point can't turn x.5 into x.4999…
  const r = Math.round(Math.abs(v) * 1e9) / 1e9;
  return Math.sign(v) * Math.round(r);
}

/**
 * Convert every person's share so the converted shares add up exactly to the
 * converted total (largest remainder), like the original split does.
 */
export function convertShares(
  shares: readonly Cents[],
  totalCents: Cents,
  from: string,
  to: string,
  rate: number,
): { totalCents: Cents; shares: Cents[] } {
  const target = convertCents(totalCents, from, to, rate);
  const f = factor(from, to, rate);
  const raw = shares.map((s) => s * f);
  const base = raw.map((v) => Math.floor(Math.round(v * 1e9) / 1e9));
  let left = target - base.reduce((a, b) => a + b, 0);
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(Math.round(v * 1e9) / 1e9) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  const out = [...base];
  // Hand out the remaining minor units one at a time (or take them back when negative).
  for (let k = 0; left !== 0 && order.length; k = (k + 1) % order.length) {
    const idx = left > 0 ? order[k]!.i : order[order.length - 1 - k]!.i;
    out[idx]! += left > 0 ? 1 : -1;
    left += left > 0 ? -1 : 1;
  }
  return { totalCents: target, shares: out };
}

/** Rate shown to people: "1 JPY = 0.0092 SGD" (4 significant figures, never 0). */
export function formatRate(from: string, to: string, rate: number): string {
  const digits = rate >= 1 ? Math.max(2, 4 - Math.floor(Math.log10(rate)) - 1) : 4;
  const shown = rate >= 1 ? rate.toFixed(Math.min(4, digits)) : Number(rate.toPrecision(4)).toString();
  return `1 ${from} = ${shown} ${to}`;
}

/** Currencies offered in the pickers (the receipt reader may still return others). */
export const CURRENCIES = [
  'SGD',
  'MYR',
  'IDR',
  'THB',
  'VND',
  'PHP',
  'JPY',
  'KRW',
  'CNY',
  'HKD',
  'TWD',
  'MOP',
  'INR',
  'LKR',
  'AUD',
  'NZD',
  'USD',
  'CAD',
  'MXN',
  'BRL',
  'GBP',
  'EUR',
  'CHF',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'TRY',
  'AED',
  'SAR',
  'QAR',
  'ILS',
  'ZAR',
  'EGP',
] as const;

const COUNTRY_CURRENCY: Record<string, string> = {
  SG: 'SGD',
  MY: 'MYR',
  ID: 'IDR',
  TH: 'THB',
  VN: 'VND',
  PH: 'PHP',
  JP: 'JPY',
  KR: 'KRW',
  CN: 'CNY',
  HK: 'HKD',
  TW: 'TWD',
  MO: 'MOP',
  IN: 'INR',
  LK: 'LKR',
  AU: 'AUD',
  NZ: 'NZD',
  US: 'USD',
  CA: 'CAD',
  MX: 'MXN',
  BR: 'BRL',
  GB: 'GBP',
  CH: 'CHF',
  SE: 'SEK',
  NO: 'NOK',
  DK: 'DKK',
  PL: 'PLN',
  CZ: 'CZK',
  HU: 'HUF',
  TR: 'TRY',
  AE: 'AED',
  SA: 'SAR',
  QA: 'QAR',
  IL: 'ILS',
  ZA: 'ZAR',
  EG: 'EGP',
  AT: 'EUR',
  BE: 'EUR',
  CY: 'EUR',
  DE: 'EUR',
  EE: 'EUR',
  ES: 'EUR',
  FI: 'EUR',
  FR: 'EUR',
  GR: 'EUR',
  HR: 'EUR',
  IE: 'EUR',
  IT: 'EUR',
  LT: 'EUR',
  LU: 'EUR',
  LV: 'EUR',
  MT: 'EUR',
  NL: 'EUR',
  PT: 'EUR',
  SI: 'EUR',
  SK: 'EUR',
};

/** The currency people use in a country, if we know it. */
export function currencyForCountry(country: string | null | undefined): string | null {
  return country ? (COUNTRY_CURRENCY[country.toUpperCase()] ?? null) : null;
}
