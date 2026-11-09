/**
 * What the sales tax on a bill is called where someone is: GST in Singapore,
 * VAT in the UK and Europe, SST in Malaysia, sales tax in the US, and so on.
 * Used for wording only; it never changes any amount.
 */

export type TaxName = 'GST' | 'VAT' | 'SST' | 'sales tax' | 'consumption tax' | 'tax';

const GST = ['SG', 'AU', 'NZ', 'IN', 'CA'];
const VAT = [
  // EU, EEA, UK and Switzerland
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'GB',
  'IS',
  'LI',
  'NO',
  'CH',
  'MC',
  'AL',
  'BA',
  'ME',
  'MK',
  'RS',
  'MD',
  'UA',
  'GE',
  'AM',
  'TR',
  'RU',
  'BY',
  'KZ',
  'UZ',
  'AZ',
  // Asia
  'CN',
  'TW',
  'KR',
  'TH',
  'VN',
  'PH',
  'ID',
  'KH',
  'LA',
  'BD',
  'LK',
  'NP',
  'MN',
  // Middle East and Africa
  'AE',
  'SA',
  'BH',
  'OM',
  'IL',
  'EG',
  'JO',
  'LB',
  'ZA',
  'NG',
  'KE',
  'GH',
  'TZ',
  'UG',
  'MA',
  'TN',
  // Latin America (IVA)
  'MX',
  'AR',
  'CL',
  'CO',
  'PE',
  'UY',
  'EC',
  'PY',
  'BO',
  'CR',
  'GT',
  'DO',
  'PA',
];
export const TAX_BY_COUNTRY: Record<string, TaxName> = {
  ...Object.fromEntries(GST.map((c) => [c, 'GST' as const])),
  ...Object.fromEntries(VAT.map((c) => [c, 'VAT' as const])),
  MY: 'SST',
  JP: 'consumption tax',
  US: 'sales tax',
  PK: 'sales tax',
};

/** The local name for sales tax in a country (ISO 3166-1 alpha-2). Unknown → "tax". */
export function taxName(country: string | null | undefined): TaxName {
  if (!country) return 'tax';
  return TAX_BY_COUNTRY[country.toUpperCase()] ?? 'tax';
}

/** For a heading or a field label: "GST", "VAT", "Sales tax". */
export function taxLabel(name: TaxName): string {
  return name === name.toUpperCase() ? name : name.charAt(0).toUpperCase() + name.slice(1);
}

// Currencies used in a single tax system, so a receipt's own currency says
// what its tax is called (a Singapore visitor scanning a bill in Tokyo sees
// "consumption tax", not "GST").
const CURRENCY_COUNTRY: Record<string, string> = {
  SGD: 'SG',
  MYR: 'MY',
  JPY: 'JP',
  USD: 'US',
  GBP: 'GB',
  EUR: 'FR',
  AUD: 'AU',
  NZD: 'NZ',
  INR: 'IN',
  CAD: 'CA',
  THB: 'TH',
  PHP: 'PH',
  IDR: 'ID',
  VND: 'VN',
  KRW: 'KR',
  CNY: 'CN',
  TWD: 'TW',
  CHF: 'CH',
  AED: 'AE',
  SAR: 'SA',
  ZAR: 'ZA',
  MXN: 'MX',
  HKD: 'HK',
  MOP: 'HK',
};

/** The country a currency belongs to, when it belongs to one tax system (EUR gives FR). */
export function currencyCountry(currency: string | null | undefined): string | null {
  return (currency && CURRENCY_COUNTRY[currency.toUpperCase()]) || null;
}

/** What tax on this receipt is called: by its currency when that's clear, otherwise where the person is. */
export function receiptTaxName(
  currency: string | null | undefined,
  country: string | null | undefined,
): TaxName {
  const fromCurrency = currency ? CURRENCY_COUNTRY[currency.toUpperCase()] : undefined;
  return taxName(fromCurrency ?? country);
}

// Main time zones → country, so the browser can tell where someone is without
// a network request. Only zones whose country changes the wording are listed.
export const TAX_ZONES: Record<string, string> = {
  'Asia/Singapore': 'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY',
  'Asia/Tokyo': 'JP',
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Asia/Hong_Kong': 'HK',
  'Asia/Macau': 'HK',
  'Asia/Bangkok': 'TH',
  'Asia/Manila': 'PH',
  'Asia/Jakarta': 'ID',
  'Asia/Makassar': 'ID',
  'Asia/Jayapura': 'ID',
  'Asia/Ho_Chi_Minh': 'VN',
  'Asia/Saigon': 'VN',
  'Asia/Seoul': 'KR',
  'Asia/Shanghai': 'CN',
  'Asia/Taipei': 'TW',
  'Asia/Dubai': 'AE',
  'Asia/Riyadh': 'SA',
  'Asia/Jerusalem': 'IL',
  'Asia/Karachi': 'PK',
  'Asia/Dhaka': 'BD',
  'Asia/Colombo': 'LK',
  'Asia/Phnom_Penh': 'KH',
  'Asia/Brunei': 'BN',
  'Asia/Yangon': 'MM',
  'Pacific/Auckland': 'NZ',
  'Pacific/Chatham': 'NZ',
  'Pacific/Honolulu': 'US',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Phoenix': 'US',
  'America/Los_Angeles': 'US',
  'America/Anchorage': 'US',
  'America/Detroit': 'US',
  'America/Boise': 'US',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Edmonton': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
  'America/St_Johns': 'CA',
  'America/Regina': 'CA',
  'America/Moncton': 'CA',
  'America/Mexico_City': 'MX',
  'America/Sao_Paulo': 'BR',
  'America/Argentina/Buenos_Aires': 'AR',
  'America/Bogota': 'CO',
  'America/Lima': 'PE',
  'America/Santiago': 'CL',
  'Africa/Johannesburg': 'ZA',
  'Africa/Lagos': 'NG',
  'Africa/Nairobi': 'KE',
  'Africa/Cairo': 'EG',
  'Europe/London': 'GB',
};

/** Best guess of the person's country from the browser (time zone, then language). */
export function browserCountry(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    if (TAX_ZONES[tz]) return TAX_ZONES[tz]!;
    if (tz.startsWith('Australia/')) return 'AU';
    if (tz.startsWith('America/Indiana/') || tz.startsWith('America/Kentucky/')) return 'US';
    // Any other European zone: VAT everywhere, the exact country doesn't matter.
    if (tz.startsWith('Europe/')) return 'FR';
  } catch {
    /* no Intl time zone support */
  }
  if (typeof navigator !== 'undefined') {
    for (const lang of navigator.languages ?? [navigator.language]) {
      const region = /-([A-Za-z]{2})(?:-|$)/.exec(lang ?? '')?.[1];
      if (region) return region.toUpperCase();
    }
  }
  return null;
}
