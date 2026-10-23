import { describe, expect, it } from 'vitest';
import { formatMoney, toCents } from './money';
import { checkArithmetic } from './validate';
import { parseModelReceipt } from './parse';
import { periodEnd, periodStart } from './limits';

describe('money', () => {
  it('parses printed amounts', () => {
    expect(toCents('12.30')).toBe(1230);
    expect(toCents('S$1,234.5')).toBe(123450);
    expect(toCents('-12.00')).toBe(-1200);
    expect(toCents('10.695')).toBe(1070);
    expect(toCents('abc')).toBeNull();
    expect(toCents('')).toBeNull();
    expect(toCents(4.5)).toBe(450);
  });
  it('formats', () => {
    expect(formatMoney(12949)).toBe('S$129.49');
    expect(formatMoney(-1200)).toBe('-S$12.00');
    expect(formatMoney(123456789)).toBe('S$1,234,567.89');
  });
});

const modelOutput = {
  merchant: 'MIDNIGHT POETRY CAFE',
  date: '23/10/2026',
  time: '20:14',
  currency: 'SGD',
  items: [
    { name: 'Laksa', qty: 1, total: '18.00' },
    { name: 'Chicken rice', qty: 1, total: '14.00' },
    { name: 'Satay platter', qty: 1, total: '28.00' },
    { name: 'Nasi lemak', qty: 1, total: '16.00' },
    { name: 'Teh tarik', qty: 3, total: '13.50', unitPrice: '4.50' },
    { name: 'Chendol', qty: 2, total: '12.00', unitPrice: '6.00' },
    { name: 'Kopi C', qty: 1, total: '4.50' },
    { name: 'Grilled fish', qty: 1, total: '14.00' },
  ],
  subtotal: '120.00',
  adjustments: [
    { kind: 'discount', label: 'Member 10%', ratePercent: 10, amount: '12.00' },
    { kind: 'service', label: 'Svc chg 10%', ratePercent: 10, amount: '10.80' },
    { kind: 'tax', label: 'GST 9%', ratePercent: 9, amount: '10.69' },
  ],
  total: '129.49',
};

describe('parseModelReceipt + checkArithmetic', () => {
  it('normalises model output and finds no issues on a correct receipt', () => {
    const out = parseModelReceipt(modelOutput);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.receipt.date).toBe('2026-10-23');
    expect(out.receipt.adjustments[0]!.amountCents).toBe(-1200); // discount made negative
    const check = checkArithmetic(out.receipt);
    expect(check.issues).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it('flags a misread line', () => {
    const bad = JSON.parse(JSON.stringify(modelOutput)) as typeof modelOutput;
    bad.items[1]!.total = '41.00';
    const out = parseModelReceipt(bad);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const check = checkArithmetic(out.receipt);
    expect(check.ok).toBe(false);
    expect(check.issues.map((i) => i.code)).toContain('items_vs_subtotal');
  });

  it('rejects output without a total', () => {
    expect(parseModelReceipt({ items: [] }).ok).toBe(false);
    expect(parseModelReceipt(null).ok).toBe(false);
  });

  it('strips control characters from names', () => {
    const out = parseModelReceipt({
      ...modelOutput,
      items: [{ name: 'Lak\u0000sa', qty: 1, total: '1.00' }],
      subtotal: null,
      adjustments: [],
      total: '1.00',
    });
    expect(out.ok && out.receipt.items[0]!.name).toBe('Laksa');
  });
});

describe('limit windows (Singapore time)', () => {
  const at = new Date('2026-10-22T17:30:00Z'); // 01:30 on Fri 23 Oct in Singapore
  it('uses Singapore dates', () => {
    expect(periodStart('day', at)).toBe('2026-10-23');
    expect(periodStart('month', at)).toBe('2026-10-01');
    expect(periodStart('week', at)).toBe('2026-10-19');
    expect(periodEnd('month', at)).toBe('2026-11-01');
    expect(periodEnd('week', at)).toBe('2026-10-26');
  });
});

describe('tax names', () => {
  it('uses the local name for sales tax', async () => {
    const { taxName, taxLabel, receiptTaxName } = await import('./tax');
    expect(taxName('SG')).toBe('GST');
    expect(taxName('gb')).toBe('VAT');
    expect(taxName('MY')).toBe('SST');
    expect(taxLabel(taxName('US'))).toBe('Sales tax');
    expect(taxName('HK')).toBe('tax');
    expect(taxName(null)).toBe('tax');
    // A receipt's own currency wins over where the person is.
    expect(receiptTaxName('JPY', 'SG')).toBe('consumption tax');
    expect(receiptTaxName(null, 'DE')).toBe('VAT');
  });
});

describe('currency conversion', () => {
  it('converts between currencies with different minor units', async () => {
    const { convertCents } = await import('./fx');
    expect(convertCents(10000, 'JPY', 'SGD', 0.0092)).toBe(9200); // ¥10,000 → S$92.00
    expect(convertCents(9200, 'SGD', 'JPY', 108.7)).toBe(10000); // S$92 → ¥10,000
    expect(convertCents(1005, 'SGD', 'MYR', 3.5)).toBe(3518); // 35.175 → 35.18 (half up)
  });
  it('keeps converted shares adding up to the converted total', async () => {
    const { convertShares } = await import('./fx');
    const shares = [3333, 3333, 3334];
    const out = convertShares(shares, 10000, 'SGD', 'JPY', 113.37);
    expect(out.totalCents).toBe(11337);
    expect(out.shares.reduce((a, b) => a + b, 0)).toBe(11337);
    const odd = convertShares([101, 101, 101, 97], 400, 'USD', 'SGD', 1.3337);
    expect(odd.shares.reduce((a, b) => a + b, 0)).toBe(odd.totalCents);
    for (let i = 0; i < 4; i++)
      expect(Math.abs(odd.shares[i]! - [101, 101, 101, 97][i]! * 1.3337)).toBeLessThan(1);
  });
  it('picks a currency for a country and formats rates', async () => {
    const { currencyForCountry, formatRate } = await import('./fx');
    expect(currencyForCountry('sg')).toBe('SGD');
    expect(currencyForCountry('DE')).toBe('EUR');
    expect(currencyForCountry('ZZ')).toBeNull();
    expect(formatRate('JPY', 'SGD', 0.009234)).toBe('1 JPY = 0.009234 SGD');
    expect(formatRate('SGD', 'JPY', 108.2954)).toBe('1 SGD = 108.30 JPY');
  });
});

describe('tax lines on receipts', () => {
  it('moves anything called tax into the tax field', async () => {
    const { parseModelReceipt } = await import('./parse');
    const r = parseModelReceipt({
      currency: 'USD',
      items: [
        { name: 'Burger', qty: 1, total: '12.00' },
        { name: 'Sales Tax 8.875%', qty: 1, total: '1.07' },
      ],
      adjustments: [{ kind: 'other', label: 'sale_tax', amount: '0.50' }],
      total: '13.57',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.receipt.items.map((i) => i.name)).toEqual(['Burger']);
    expect(r.receipt.adjustments.map((a) => [a.kind, a.ratePercent])).toEqual([
      ['tax', 8.875],
      ['tax', null],
    ]);
  });
  it('keeps service charge and taxi rides as they are', async () => {
    const { isTaxLabel } = await import('./parse');
    expect(isTaxLabel('SVC CHG 10%')).toBe(false);
    expect(isTaxLabel('Taxi to airport')).toBe(false);
    expect(isTaxLabel('Tax Invoice')).toBe(false);
    for (const l of ['GST 9%', 'SST 6%', 'VAT', 'TAX', 'Sales tax', 'Service Tax', 'PPN 11%', 'IVA'])
      expect(isTaxLabel(l)).toBe(true);
  });
  it('drops "GST included" lines so tax is not charged twice', async () => {
    const { parseModelReceipt } = await import('./parse');
    const r = parseModelReceipt({
      items: [{ name: 'Kopi', qty: 2, total: '4.40' }],
      adjustments: [{ kind: 'tax', label: 'GST 9% incl.', amount: '0.36' }],
      total: '4.40',
    });
    expect(r.ok && r.receipt.adjustments).toEqual([]);
  });
});
