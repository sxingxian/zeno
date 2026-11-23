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
    expect(toCents('1.60-')).toBe(-160);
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

  it('ignores "@ price" lines read as items, giving the item above its quantity', () => {
    const out = parseModelReceipt({
      ...modelOutput,
      items: [
        { name: 'Chicken rice', qty: 1, total: '16.00' },
        { name: '2 @ $8.00', qty: 1, total: '16.00' },
        { name: 'Kopi @ $1.80', qty: 1, total: '1.80' },
        { name: '@ 3.50', qty: 1, total: '3.50' },
      ],
      subtotal: null,
      adjustments: [],
      total: '17.80',
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.receipt.items.map((i) => [i.name, i.qty, i.totalCents, i.unitPriceCents])).toEqual([
      ['Chicken rice', 2, 1600, 800],
      ['Kopi', 1, 180, null],
    ]);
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
  it('keeps "GST included" lines as included, so tax is shown and not charged twice', async () => {
    const { parseModelReceipt } = await import('./parse');
    const { countedTotal } = await import('./fees');
    const r = parseModelReceipt({
      items: [{ name: 'Kopi', qty: 2, total: '4.40' }],
      adjustments: [{ kind: 'tax', label: 'GST 9% incl.', amount: '0.36' }],
      total: '4.40',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.receipt.adjustments).toEqual([
      { kind: 'tax', label: 'GST 9% incl.', amountCents: 36, ratePercent: 9 },
    ]);
    expect(r.receipt.inclusive).toEqual(['tax']);
    expect(r.receipt.notCounted).toEqual(['tax']);
    expect(countedTotal(r.receipt)).toBe(440);
  });

  it('moves service charge, discounts, tips and rounding listed as items into the charges', async () => {
    const { parseModelReceipt } = await import('./parse');
    const r = parseModelReceipt({
      items: [
        { name: 'Laksa', qty: 1, total: '18.00' },
        { name: 'Member discount', qty: 1, total: '-1.80' },
        { name: 'SVC CHG 10%', qty: 1, total: '1.62' },
        { name: 'GST 9%', qty: 1, total: '1.60' },
        { name: 'Gratuity', qty: 1, total: '2.00' },
        { name: 'Rounding', qty: 1, total: '-0.02' },
      ],
      total: '21.40',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.receipt.items.map((i) => i.name)).toEqual(['Laksa']);
    expect(r.receipt.adjustments.map((a) => [a.kind, a.amountCents, a.ratePercent ?? null])).toEqual([
      ['discount', -180, null],
      ['service', 162, 10],
      ['tax', 160, 9],
      ['other', 200, null],
      ['rounding', -2, null],
    ]);
    expect(r.receipt.adjustments[3]!.label).toMatch(/tip/i);
    expect(r.receipt.inclusive).toBeUndefined();
  });

  it('takes "prices include GST and service" from the reader', async () => {
    const { parseModelReceipt } = await import('./parse');
    const r = parseModelReceipt({
      items: [{ name: 'Set lunch', qty: 1, total: '12.90' }],
      total: '12.90',
      included: ['tax', 'service'],
    });
    expect(r.ok && r.receipt.notCounted).toEqual(['tax', 'service']);
  });
});

describe('charges: order, switches and totals', () => {
  const base = {
    items: [{ name: 'Food', qty: 1, totalCents: 12000 }],
    adjustments: [
      { kind: 'discount' as const, label: 'Member 10%', ratePercent: 10, amountCents: 0 },
      { kind: 'service' as const, label: 'Service charge 10%', ratePercent: 10, amountCents: 0 },
      { kind: 'tax' as const, label: 'GST 9%', ratePercent: 9, amountCents: 0 },
    ],
    totalCents: 0,
  };

  it('works out discount, then service charge, then GST on both', async () => {
    const { recalcReceipt } = await import('./fees');
    const r = recalcReceipt(base);
    expect(r.adjustments.map((a) => a.amountCents)).toEqual([-1200, 1080, 1069]);
    expect(r.totalCents).toBe(12949);
  });

  it('leaves a switched-off charge out of the total and out of what comes after it', async () => {
    const { recalcReceipt, offKinds } = await import('./fees');
    const noGst = recalcReceipt({ ...base, notCounted: ['tax' as const] });
    expect(noGst.totalCents).toBe(10800 + 1080);
    expect(offKinds(noGst)).toEqual([]); // GST has no amount yet when it was never counted
    const noService = recalcReceipt({ ...base, notCounted: ['service' as const] });
    // GST on items after discount only: 9% of 108.00
    expect(noService.adjustments[2]!.amountCents).toBe(972);
    expect(noService.totalCents).toBe(10800 + 972);
    const noDiscount = recalcReceipt({ ...base, notCounted: ['discount' as const] });
    expect(noDiscount.adjustments[1]!.amountCents).toBe(1200);
    expect(noDiscount.totalCents).toBe(12000 + 1200 + 1188);
  });

  it('tips go on the items after discount, and saved bills keep the switches', async () => {
    const { recalcReceipt, withCountedFlags, notCountedFrom } = await import('./fees');
    const r = recalcReceipt({
      ...base,
      adjustments: [
        ...base.adjustments,
        { kind: 'other' as const, label: 'Tip 10%', ratePercent: 10, amountCents: 0 },
      ],
      notCounted: ['tax' as const],
    });
    expect(r.adjustments[3]!.amountCents).toBe(1080);
    const saved = withCountedFlags(r);
    expect(saved.map((a) => a.counted)).toEqual([undefined, undefined, false, undefined]);
    expect(notCountedFrom(saved)).toEqual(['tax']);
  });

  it('saved bills tell "included in the prices" apart from "switched off"', async () => {
    const { recalcReceipt, withCountedFlags, savedInPrices, inclusiveFrom } = await import('./fees');
    const included = withCountedFlags(
      recalcReceipt({ ...base, inclusive: ['tax' as const], notCounted: ['tax' as const] }),
    );
    expect(included[2]).toMatchObject({ counted: false, inPrices: true });
    expect(savedInPrices(included[2]!)).toBe(true);
    expect(inclusiveFrom(included)).toEqual(['tax']);

    const switchedOff = withCountedFlags(recalcReceipt({ ...base, notCounted: ['tax' as const] }));
    expect(switchedOff[2]).toMatchObject({ counted: false, inPrices: false });
    expect(savedInPrices(switchedOff[2]!)).toBe(false);
    expect(inclusiveFrom(switchedOff)).toEqual([]);

    // Older bills have no flag: tax or service that wasn't counted was in the prices.
    expect(savedInPrices({ kind: 'tax', label: 'GST', counted: false })).toBe(true);
    expect(savedInPrices({ kind: 'discount', label: 'Member', counted: false })).toBe(false);
    expect(savedInPrices({ kind: 'tax', label: 'GST' })).toBe(false);
  });

  it('tax or service already in the prices reads like a receipt: "GST 9% included"', async () => {
    const { isIncludedCharge, includedLabel } = await import('./fees');
    expect(isIncludedCharge({ kind: 'tax', label: 'GST 9%' }, false)).toBe(true);
    expect(isIncludedCharge({ kind: 'service', label: 'SVC CHG' }, false)).toBe(true);
    expect(isIncludedCharge({ kind: 'tax', label: 'GST 9%' }, true)).toBe(false);
    expect(isIncludedCharge({ kind: 'discount', label: 'Member' }, false)).toBe(false);
    expect(isIncludedCharge({ kind: 'other', label: 'Tip 10%' }, false)).toBe(false);
    const sg = { taxLabel: 'GST' };
    const line = (label: string, ratePercent: number | null = null, amountCents = 120) =>
      ({ kind: 'tax', label, ratePercent, amountCents }) as const;
    // However the receipt words it, it reads "<tax> <rate>% included".
    expect(includedLabel(line('GST 9%', 9), sg)).toBe('GST 9% included');
    expect(includedLabel(line('9% GST included'), sg)).toBe('GST 9% included');
    expect(includedLabel(line('Incl. GST 9%'), sg)).toBe('GST 9% included');
    expect(includedLabel(line('GST INCLUSIVE'), sg)).toBe('GST included');
    expect(includedLabel(line('SST 6% incl.'), sg)).toBe('SST 6% included');
    expect(includedLabel(line('Service tax 8%'), sg)).toBe('Service tax 8% included');
    // No tax word on the line: named by the receipt's currency.
    expect(includedLabel(line('Tax incl. 10%'), { taxLabel: 'VAT' })).toBe('VAT 10% included');
    // No rate printed: worked out from the total when it comes out clean (1.20 in 16.15 is 8%).
    expect(includedLabel(line('GST'), { taxLabel: 'GST', totalCents: 1615 })).toBe('GST 8% included');
    expect(includedLabel(line('GST', null, 137), { taxLabel: 'GST', totalCents: 1615 })).toBe('GST included');
    expect(includedLabel({ kind: 'service', label: 'SVC CHG 10% INCL', amountCents: 500 }, sg)).toBe(
      'Service charge 10% included',
    );
  });
});

describe('item promos', () => {
  const seven = (items: unknown[]) =>
    parseModelReceipt({
      merchant: '7-Eleven',
      currency: 'SGD',
      items,
      adjustments: [{ kind: 'tax', label: 'GST AMT', amount: '0.16' }],
      total: '2.10',
    });

  it('takes a promo given with its item off that item only', () => {
    const r = seven([
      { name: 'NESCAFE GOLD BLACK CAN', qty: 1, total: '2.60', promo: '1.60' },
      { name: 'CHUPA SOUR TUBES', qty: 1, total: '1.30', promo: '0.30-' },
      { name: 'BCRS Deposit Charge', qty: 1, total: '0.10' },
    ]);
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items.map((i) => [i.totalCents, i.discountCents])).toEqual([
      [100, 160],
      [100, 30],
      [10, undefined],
    ]);
    // Items now add up to the total, so the GST is read as already in the prices.
    expect(r.receipt.inclusive).toEqual(['tax']);
    expect(checkArithmetic(r.receipt).ok).toBe(true);
  });

  it('folds a promo line read as an item into the item above it', () => {
    const r = seven([
      { name: 'NESCAFE GOLD BLACK CAN', qty: 1, total: '2.60' },
      { name: 'Unit Promo', qty: 1, total: '1.60-' },
      { name: 'CHUPA SOUR TUBES', qty: 1, total: '1.30' },
      { name: 'Unit Promo', qty: 1, total: '-0.30' },
      { name: 'BCRS Deposit Charge', qty: 1, total: '0.10' },
    ]);
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items.map((i) => [i.name, i.totalCents, i.discountCents ?? 0])).toEqual([
      ['NESCAFE GOLD BLACK CAN', 100, 160],
      ['CHUPA SOUR TUBES', 100, 30],
      ['BCRS Deposit Charge', 10, 0],
    ]);
    expect(r.receipt.adjustments.some((a) => a.kind === 'discount')).toBe(false);
  });

  it('leaves a bill-wide discount with a rate for the whole bill', () => {
    const r = parseModelReceipt({
      currency: 'SGD',
      items: [
        { name: 'Laksa', qty: 1, total: '18.00' },
        { name: 'Discount 10%', qty: 1, total: '-1.80' },
      ],
      total: '16.20',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items).toHaveLength(1);
    expect(r.receipt.items[0]!.discountCents).toBeUndefined();
    expect(r.receipt.adjustments[0]).toMatchObject({ kind: 'discount', amountCents: -180 });
  });

  it('puts Unit Promo discounts read onto the bill back on their items, in order', () => {
    const r = parseModelReceipt({
      merchant: '7-Eleven',
      currency: 'SGD',
      items: [
        { name: 'NESCAFE GOLD BLACK CAN', qty: 1, total: '2.60' },
        { name: 'CHUPA SOUR TUBES', qty: 1, total: '1.30' },
        { name: 'BCRS Deposit Charge', qty: 1, total: '0.10' },
      ],
      adjustments: [
        { kind: 'discount', label: 'Unit Promo', amount: '-1.60' },
        { kind: 'discount', label: 'Unit Promo', amount: '-0.30' },
        { kind: 'tax', label: 'GST AMT', amount: '0.16' },
      ],
      total: '2.10',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items.map((i) => [i.totalCents, i.discountCents ?? 0])).toEqual([
      [100, 160],
      [100, 30],
      [10, 0],
    ]);
    expect(r.receipt.adjustments.map((a) => a.kind)).toEqual(['tax']);
    expect(r.receipt.inclusive).toEqual(['tax']);
  });

  it('keeps a plain bill-wide discount on the bill', () => {
    const r = parseModelReceipt({
      currency: 'SGD',
      items: [{ name: 'Laksa', qty: 1, total: '18.00' }],
      adjustments: [{ kind: 'discount', label: 'Member 10%', amount: '-1.80' }],
      total: '16.20',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items[0]!.discountCents).toBeUndefined();
    expect(r.receipt.adjustments[0]).toMatchObject({ kind: 'discount', amountCents: -180 });
  });

  it('ignores a promo bigger than the item', () => {
    const r = seven([{ name: 'Can', qty: 1, total: '1.00', promo: '5.00' }]);
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items[0]).toMatchObject({ totalCents: 100 });
    expect(r.receipt.items[0]!.discountCents).toBeUndefined();
  });
});

describe('receipt dates', () => {
  it('reads an ambiguous date in the shop’s country’s order', async () => {
    const { normaliseDate, dateOrder } = await import('./parse');
    expect(normaliseDate('8/11/2026', dateOrder('SG', 'SGD'))).toBe('2026-11-08');
    expect(normaliseDate('8/11/2026', dateOrder('US', 'USD'))).toBe('2026-08-11');
    expect(normaliseDate('08/11/26', dateOrder(null, 'MYR'))).toBe('2026-11-08');
    expect(normaliseDate('08/11/26', dateOrder(null, 'USD'))).toBe('2026-08-11');
    expect(normaliseDate('26/11/08', dateOrder('JP', 'JPY'))).toBe('2026-11-08');
    expect(dateOrder(null, null)).toBe('dmy');
  });
  it('lets the date itself settle the order when it can', async () => {
    const { normaliseDate } = await import('./parse');
    expect(normaliseDate('23/10/2026', 'mdy')).toBe('2026-10-23');
    expect(normaliseDate('10/23/2026', 'dmy')).toBe('2026-10-23');
    expect(normaliseDate('2026-11-08', 'mdy')).toBe('2026-11-08');
    expect(normaliseDate('8 Nov 2026', 'mdy')).toBe('2026-11-08');
    expect(normaliseDate('Nov 8, 2026', 'dmy')).toBe('2026-11-08');
    expect(normaliseDate('08-NOV-26 14:39', 'mdy')).toBe('2026-11-08');
    expect(normaliseDate('Sun 08/11/2026 2:39PM', 'dmy')).toBe('2026-11-08');
    expect(normaliseDate('31/02/2026', 'dmy')).toBeNull();
  });
  it('uses the country the model read, else the currency', () => {
    const base = { merchant: 'X', items: [{ name: 'A', qty: 1, total: '5.00' }], total: '5.00' };
    const sg = parseModelReceipt({ ...base, date: '8/11/2026', country: 'SG', currency: 'SGD' });
    const us = parseModelReceipt({ ...base, date: '8/11/2026', country: 'US', currency: 'USD' });
    const usd = parseModelReceipt({ ...base, date: '8/11/2026', currency: 'USD' });
    expect(sg.ok && sg.receipt.date).toBe('2026-11-08');
    expect(us.ok && us.receipt.date).toBe('2026-08-11');
    expect(usd.ok && usd.receipt.date).toBe('2026-08-11');
  });
});

describe('item modifiers are not discounts', () => {
  // Selegie Soyabean, 22 Nov 2026: five items, three printed with "Less Sugar" / "Cold" under them.
  const selegie = (items: unknown[], adjustments: unknown[] = []) =>
    parseModelReceipt({
      merchant: 'Selegie soyabean',
      date: 'Nov-22-2026',
      country: 'SG',
      currency: 'SGD',
      items,
      adjustments,
      subtotal: '14.20',
      total: '14.20',
    });
  const plain = [
    { name: 'Mango Soya Pudding', qty: 1, total: '2.70' },
    { name: 'Almond Soya Pudding', qty: 1, total: '2.70' },
  ];
  const expectAllItems = (r: ReturnType<typeof parseModelReceipt>) => {
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items.map((i) => i.totalCents).sort()).toEqual([260, 270, 270, 300, 320]);
    expect(r.receipt.items.every((i) => !i.discountCents)).toBe(true);
    expect(r.receipt.adjustments).toEqual([]);
    expect(checkArithmetic(r.receipt).ok).toBe(true);
  };

  it('keeps "Less Sugar" items as items at their full price', () => {
    expectAllItems(
      selegie([
        { name: 'Almond Beancurd Less Sugar Cold', qty: 1, total: '2.60' },
        ...plain,
        { name: 'Almond Soymilk w Pearl Cold Less Sugar', qty: 1, total: '3.20' },
        { name: 'Beancurd with Grass Jelly Less Sugar', qty: 1, total: '3.00' },
      ]),
    );
  });

  it('takes items back when the reader filed them as discounts, since only that adds up', () => {
    expectAllItems(
      selegie(plain, [
        { kind: 'discount', label: 'Almond Beancurd Less Sugar Cold', amount: '-2.60' },
        { kind: 'discount', label: 'Almond Soymilk w Pearl Cold Less Sugar', amount: '3.20' },
        { kind: 'discount', label: 'Beancurd with Grass Jelly Less Sugar', amount: '-3.00' },
      ]),
    );
  });

  it('takes items back when the reader gave them a minus sign', () => {
    expectAllItems(
      selegie([
        { name: 'Almond Beancurd Less Sugar Cold', qty: 1, total: '-2.60' },
        ...plain,
        { name: 'Almond Soymilk w Pearl Cold Less Sugar', qty: 1, total: '3.20-' },
        { name: 'Beancurd with Grass Jelly Less Sugar', qty: 1, total: '3.00' },
      ]),
    );
  });

  it('keeps modifiers in any language as part of the item', () => {
    const names = [
      '奶茶 少糖',
      '豆浆 减糖',
      '紅茶 微糖 去冰',
      'Teh Kurang Manis',
      'Kopi Siu Dai',
      'Café moins sucré',
      'Horchata sin hielo',
      'Kaffee weniger Zucker',
      '아메리카노 얼음 적게',
      'ชาเย็น หวานน้อย',
      'Trà sữa ít đường',
      'Iced latte less ice',
    ];
    const r = parseModelReceipt({
      currency: 'SGD',
      items: names.map((name) => ({ name, qty: 1, total: '1.00' })),
      total: '12.00',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items.map((i) => i.name)).toEqual(names);
    expect(r.receipt.adjustments).toEqual([]);
  });

  it('does not fold a priced modifier line into the item above as a promo', () => {
    const r = parseModelReceipt({
      currency: 'SGD',
      items: [
        { name: 'Bubble tea', qty: 1, total: '4.50' },
        { name: 'Less sugar', qty: 1, total: '0.20' },
      ],
      total: '4.70',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items.map((i) => [i.totalCents, i.discountCents ?? 0])).toEqual([
      [450, 0],
      [20, 0],
    ]);
    expect(r.receipt.adjustments).toEqual([]);
  });

  it('still reads a line that is only a discount as a discount', () => {
    const r = parseModelReceipt({
      currency: 'SGD',
      items: [
        { name: 'Laksa', qty: 1, total: '18.00' },
        { name: 'Less', qty: 1, total: '1.80' },
      ],
      total: '16.20',
    });
    if (!r.ok) throw new Error(r.error);
    // A bare "Less" right under an item is that item's promo.
    expect(r.receipt.items.map((i) => [i.name, i.totalCents, i.discountCents])).toEqual([
      ['Laksa', 1620, 180],
    ]);
    expect(r.receipt.adjustments).toEqual([]);
  });

  it('leaves a real discount alone when the receipt adds up with it', () => {
    const r = parseModelReceipt({
      currency: 'SGD',
      items: [{ name: 'Laksa', qty: 1, total: '18.00' }],
      adjustments: [{ kind: 'discount', label: 'Grab promo Nov', amount: '-1.80' }],
      total: '16.20',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.items).toHaveLength(1);
    expect(r.receipt.adjustments[0]).toMatchObject({ kind: 'discount', amountCents: -180 });
  });

  it('tells a discount-only label from a word in an item name, in many languages', async () => {
    const { isDiscountOnlyLabel } = await import('./parse');
    for (const label of [
      'Discount',
      'Member discount 10%',
      'Less',
      'LESS: Voucher',
      'Disc -0.50',
      'Unit Promo',
      'Staff 10% off',
      '会员折扣',
      '九折',
      '優惠',
      '割引',
      '할인',
      '회원 할인',
      'Diskon 10%',
      'Potongan Ahli',
      'Descuento',
      'Remise 10%',
      'Rabatt',
      'Giảm giá',
      'ส่วนลด',
    ]) {
      expect(isDiscountOnlyLabel(label), label).toBe(true);
    }
    for (const label of [
      'Less Sugar',
      'Almond Beancurd Less Sugar Cold',
      '减糖',
      '少糖',
      'Disco fries',
      'Promo set B',
      'Kopi Siu Dai',
      'Coffee',
      'Office lunch',
      'Member',
    ]) {
      expect(isDiscountOnlyLabel(label), label).toBe(false);
    }
  });
});
