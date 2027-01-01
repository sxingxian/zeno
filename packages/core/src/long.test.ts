import { describe, expect, it } from 'vitest';
import { joinParts, readPart, type ReceiptPart } from './long';
import { receiptLanguage } from './language';

const L: [string, string][] = [
  ['Jasmine rice 5kg', '14.90'],
  ['Eggs, 10s', '3.35'],
  ['Baby spinach', '2.40'],
  ['Olive oil 500ml', '11.90'],
  ['Tofu, 2 packs', '2.60'],
  ['Salmon fillet', '12.80'],
  ['Fresh milk 1L', '3.45'],
  ['Kaya jam', '3.10'],
  ['Dish soap', '3.95'],
  ['Shampoo 400ml', '8.90'],
];
const TOTAL = '67.35';
const part = (from: number, to: number, over: Partial<ReceiptPart> = {}): ReceiptPart => ({
  merchant: null,
  date: null,
  time: null,
  country: null,
  currency: 'SGD',
  items: L.slice(from, to).map(([name, total]) => ({ name, qty: 1, total, promo: null })),
  subtotal: null,
  adjustments: [],
  total: null,
  included: [],
  ...over,
});
const top = (to: number) => part(0, to, { merchant: 'Corner Supermart', date: '29/12/2026' });
const names = (j: ReturnType<typeof joinParts>) => j!.receipt.items.map((i) => i.name);
const all = L.map(([n]) => n);

describe('long receipts', () => {
  it('joins parts and counts lines in both photos once', () => {
    const j = joinParts([top(5), part(3, 8), part(6, 10, { total: TOTAL })]);
    expect(names(j)).toEqual(all);
    expect(j).toMatchObject({ repeated: 4, order: [0, 1, 2], question: null, check: { ok: true } });
    expect(j!.receipt).toMatchObject({
      merchant: 'Corner Supermart',
      totalCents: 6735,
      printedTotalCents: 6735,
    });
  });

  it('puts parts taken in the wrong order right', () => {
    const j = joinParts([part(6, 10, { total: TOTAL }), top(5), part(3, 8)]);
    expect(names(j)).toEqual(all);
    expect(j!.order).toEqual([1, 2, 0]);
  });

  it('allows a misread letter, and a line cut through at the edge', () => {
    const second = part(3, 10, { total: TOTAL });
    second.items[1]!.name = 'Tofu, 2 pacKs';
    second.items[2]!.name = 'Salrnon fillet';
    const first = top(6);
    first.items.push({ name: 'Fre', qty: 1, total: '3.4', promo: null });
    expect(names(joinParts([first, second]))).toEqual(all);
  });

  it('never merges different lines that cost the same', () => {
    const a = part(0, 1);
    const b = part(1, 2, { total: '29.80' });
    b.items[0] = { name: 'Chicken thigh', qty: 1, total: '14.90', promo: null };
    expect(joinParts([a, b])!.receipt.items).toHaveLength(2);
  });

  it('lets the printed total decide between one and two', () => {
    const second = (total: string | null) => part(6, 10, { total });
    const once = joinParts([top(7), second(TOTAL)])!;
    expect([once.receipt.items.length, once.question]).toEqual([10, null]);
    const twice = joinParts([top(7), second('70.80')])!;
    expect([twice.receipt.items.length, twice.question, twice.check.ok]).toEqual([11, null, true]);
  });

  it('asks only when the total can’t settle it, and does as it’s told', () => {
    const parts = [top(7), part(6, 10)];
    const j = joinParts(parts)!;
    expect(j.question).toMatchObject({ name: 'Fresh milk 1L', onceCents: 6735, twiceCents: 7080 });
    expect(j.receipt.printedTotalCents).toBeNull();
    const two = joinParts(parts, { [j.question!.key]: 'twice' })!;
    expect([two.receipt.items.length, two.question, two.receipt.totalCents]).toEqual([11, null, 7080]);
    const one = joinParts(parts, { [j.question!.key]: 'once' })!;
    expect([one.receipt.items.length, one.question]).toEqual([10, null]);
  });

  it('keeps charges printed in two photos once, and works without a total', () => {
    const gst = { kind: 'tax', label: 'GST 9%', amount: '1.00', ratePercent: 9 };
    const j = joinParts([part(0, 5, { adjustments: [gst] }), part(3, 6, { adjustments: [gst] })])!;
    expect(j.receipt.adjustments).toHaveLength(1);
    expect(j.receipt.totalCents).toBe(1490 + 335 + 240 + 1190 + 260 + 1280 + 100);
    expect(j.check.ok).toBe(true);
  });

  it('trusts nothing the reader says', () => {
    expect(readPart(null)).toBeNull();
    expect(readPart({ items: [{ name: 'x' }, { total: '1' }, 'junk'] })).toBeNull();
    const p = readPart({
      items: [{ name: `a\u0000${'b'.repeat(500)}`, qty: -4, total: '1.00' }],
      adjustments: [{ kind: 'tax', amount: {} }],
      total: 'not a number',
      included: ['tax', 'evil'],
    })!;
    expect(p.items[0]!.name.length).toBeLessThanOrEqual(120);
    expect(p).toMatchObject({ total: null, adjustments: [], included: ['tax'], items: [{ qty: 1 }] });
  });
});

describe('what language a receipt is in', () => {
  it('goes by the script, and leaves bilingual and local receipts alone', () => {
    expect(receiptLanguage(['焼き鳥盛り合わせ', '枝豆', '生ビール'], 'JPY')).toEqual({ name: 'Japanese' });
    expect(receiptLanguage(['枝豆', '刺身'], 'JPY')).toEqual({ name: 'Japanese' });
    expect(receiptLanguage(['毛豆', '炸鸡'], 'CNY')).toEqual({ name: 'Chinese', code: 'zh' });
    expect(receiptLanguage(['ผัดไทย'], 'THB')).toEqual({ name: 'Thai' });
    expect(receiptLanguage(['鸡饭 Chicken rice', 'Teh C'], 'SGD')).toBeNull();
    expect(receiptLanguage(['Ayam goreng'], 'MYR')).toBeNull();
    expect(receiptLanguage(['Wiener Schnitzel'], 'EUR')).toEqual({ name: null });
    expect(receiptLanguage([], 'JPY')).toBeNull();
  });
});

describe('what the live reader answered (1 Jan 2027, made-up receipt)', () => {
  const rows = (s: string) =>
    s.split('|').map((x) => {
      const [name, total] = x.split('=');
      return { name, qty: 1, total, promo: null };
    });
  const top = {
    merchant: 'CORNER SUPERMART',
    date: '29 DEC 2026',
    time: '18:42',
    country: 'SG',
    currency: 'SGD',
    total: null,
    items: rows(
      'Jasmine rice 5kg=14.90|Eggs 10s=3.35|Chicken thigh 1kg=9.80|Baby spinach=2.40|Cherry tomatoes=3.20|Bananas=2.15|Greek yogurt=5.60|Cheddar slices=4.95|Wholemeal bread=2.80|Peanut butter=6.45',
    ),
  };
  const middle = {
    total: null,
    items: rows(
      'Wholemeal bread=2.80|Peanut butter=6.45|Oat milk 1L=4.20|Olive oil 500ml=11.90|Tofu 2 packs=2.60|Salmon fillet=12.80|Fresh milk 1L=3.45|Kaya jam=3.10|Instant noodles=4.30|Dish soap=3.95|Kitchen towels=6.90|Bin liners=3.50|Shampoo 400ml=8.90|Tissue 10s=5.20|Laundry liquid=12.95',
    ),
  };
  const end = {
    total: '142.35',
    items: rows('Bin liners=3.50|Shampoo 400ml=8.90|Tissue 10s=5.20|Laundry liquid=12.95|Sponges=3.00'),
  };
  it('joins to the whole receipt, in any order, and adds up to the printed total', () => {
    const parts = [top, middle, end].map((p) => readPart(p)!);
    for (const given of [parts, [parts[2]!, parts[0]!, parts[1]!]]) {
      const j = joinParts(given)!;
      expect(j.question).toBeNull();
      expect(j.receipt.items).toHaveLength(24);
      expect(j.repeated).toBe(6);
      expect(j.receipt).toMatchObject({
        merchant: 'CORNER SUPERMART',
        date: '2026-12-29',
        totalCents: 14235,
      });
      expect(j.check.ok).toBe(true);
    }
  });
});
