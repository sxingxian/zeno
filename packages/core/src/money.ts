/**
 * Money is always handled as integer minor units (cents). Never use floats for
 * stored or summed amounts; floats are only used transiently for display.
 */

export type Cents = number;

const SYMBOLS: Record<string, string> = {
  SGD: 'S$',
  MYR: 'RM',
  USD: 'US$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  AUD: 'A$',
  NZD: 'NZ$',
  CAD: 'C$',
  HKD: 'HK$',
  TWD: 'NT$',
  CNY: 'CN¥',
  KRW: '₩',
  THB: '฿',
  INR: '₹',
  PHP: '₱',
  IDR: 'Rp ',
  VND: '₫',
};

/** Currencies with no minor unit. */
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'IDR']);

export function minorUnits(currency: string): number {
  return ZERO_DECIMAL.has(currency.toUpperCase()) ? 0 : 2;
}

/**
 * Parse a decimal amount ("12.30", "-1.2", "1,234.50", 12.3) into integer cents.
 * Returns null for anything that is not a finite amount.
 */
export function toCents(value: string | number, currency = 'SGD'): Cents | null {
  const digits = minorUnits(currency);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 10 ** digits);
  }
  let cleaned = value.replace(/[\s,]/g, '').replace(/^[^\d.-]+/, '');
  // Receipts often print a minus after the amount: "1.60-".
  if (/^\d*\.?\d+-$/.test(cleaned)) cleaned = `-${cleaned.slice(0, -1)}`;
  if (!/^-?\d*(\.\d+)?$/.test(cleaned) || cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const negative = cleaned.startsWith('-');
  const [whole = '0', fraction = ''] = cleaned.replace('-', '').split('.');
  const padded = (fraction + '0'.repeat(digits)).slice(0, digits);
  const roundUp = digits < fraction.length && Number(fraction[digits]) >= 5;
  let cents = Number(whole || '0') * 10 ** digits + Number(padded || '0') + (roundUp ? 1 : 0);
  if (!Number.isSafeInteger(cents)) return null;
  if (negative) cents = -cents;
  return cents;
}

export function formatMoney(cents: Cents, currency = 'SGD', opts: { symbol?: boolean } = {}): string {
  const digits = minorUnits(currency);
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 10 ** digits);
  const fraction = digits ? '.' + String(abs % 10 ** digits).padStart(digits, '0') : '';
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = cents < 0 ? '-' : '';
  const symbol =
    opts.symbol === false ? '' : (SYMBOLS[currency.toUpperCase()] ?? currency.toUpperCase() + ' ');
  return `${sign}${symbol}${grouped}${fraction}`;
}

/** The currency's symbol, e.g. "S$", "£", or the code when there isn't one. */
export function currencySymbol(currency = 'SGD'): string {
  return (SYMBOLS[currency.toUpperCase()] ?? currency.toUpperCase()).trim();
}

/** Plain amount without symbol, e.g. "12.30" (used on receipts and share images). */
export function formatAmount(cents: Cents, currency = 'SGD'): string {
  return formatMoney(cents, currency, { symbol: false });
}

export function sum(values: readonly Cents[]): Cents {
  let total = 0;
  for (const v of values) total += v;
  return total;
}
