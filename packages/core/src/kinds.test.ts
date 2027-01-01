import { describe, expect, it } from 'vitest';
import { itemKey, kindOfItem, priceRises, spendLines, type SpendBill } from './kinds';

const bill = (over: Partial<SpendBill> = {}): SpendBill => ({
  id: 'b1',
  merchant: 'Midnight Poetry Cafe',
  date: '2026-12-31',
  category: 'Dining',
  currency: 'SGD',
  totalCents: 17146,
  mineCents: 5276,
  treatingCents: 0,
  receiptCurrency: 'SGD',
  lines: [
    { name: 'Truffle fries', qty: 1, cents: 300, eachCents: 1200, alone: false, count: null },
    { name: 'Ribeye steak', qty: 1, cents: 3200, eachCents: 3200, alone: true, count: null },
    { name: 'Craft beer', qty: 3, cents: 900, eachCents: 900, alone: false, count: 1 },
  ],
  ...over,
});

describe('kinds of item', () => {
  it.each([
    ['Iced latte', 'Dining', 'coffee'],
    ['Kopi C Siu Dai', 'Dining', 'coffee'],
    ['Teh tarik', null, 'coffee'],
    ['Bak kut teh', 'Dining', 'meals'],
    ['Coffee pork ribs', 'Dining', 'meals'],
    ['Matcha ice cream', 'Dining', 'dessert'],
    ['Hot chocolate', 'Dining', 'coffee'],
    ['Burnt cheesecake', 'Dining', 'dessert'],
    ['Fried carrot cake', 'Dining', 'meals'],
    ['Fish and chips', 'Dining', 'meals'],
    ['Beer-battered fish', 'Dining', 'meals'],
    ['Craft beer', 'Dining', 'alcohol'],
    ['Root beer', 'Dining', 'soft'],
    ['Yuzu soda', 'Dining', 'soft'],
    ['Water spinach', 'Dining', 'meals'],
    ['生ビール', 'Dining', 'alcohol'],
    ['ウーロン茶', 'Dining', 'coffee'],
    ['焼き鳥盛り合わせ', 'Dining', 'meals'],
    ['Nescafe coffee 200g', 'Groceries', 'groceries'],
    ['Tiger beer 6x330ml', 'Groceries', 'alcohol'],
    ['Tiger prawns 500g', 'Groceries', 'groceries'],
    ['Dish soap', 'Groceries', 'household'],
    ['Cotton T-shirt', 'Retail', 'clothes'],
    ['HDMI cable', 'Retail', 'other'],
    ['Latte airport transfer', 'Transport', 'transport'],
    ['Cinema ticket', null, 'fun'],
    ['Something else', null, 'other'],
  ] as const)('%s on a %s bill is %s', (name, category, kind) => {
    expect(kindOfItem(name, category)).toBe(kind);
  });
});

describe('spending by item', () => {
  it('lays your share over what you had, to the cent', () => {
    const l = spendLines(bill());
    expect(l.reduce((n, x) => n + x.cents, 0)).toBe(5276);
    expect(l.map((x) => [x.kind, x.times])).toEqual([
      ['meals', 1],
      ['meals', 1],
      ['alcohol', 1],
    ]);
  });
  it('keeps a treat apart, and counts nothing when someone treated you', () => {
    const l = spendLines(bill({ treatingCents: 1339 }));
    expect(l[0]).toMatchObject({ kind: 'treats', cents: 1339 });
    expect(l.reduce((n, x) => n + x.cents, 0)).toBe(5276);
    expect(spendLines(bill({ mineCents: 0 }))).toEqual([]);
    expect(spendLines(bill({ mineCents: -500 }))).toEqual([]);
  });
  it('goes by the category when there are no lines', () => {
    expect(spendLines(bill({ lines: [] }))).toMatchObject([{ kind: 'meals', cents: 5276 }]);
  });
  it('follows a move, on one bill before everywhere', () => {
    const rules = [
      { name: itemKey('Craft Beer'), kind: 'soft' as const, billId: null },
      { name: itemKey('craft beer'), kind: 'fun' as const, billId: 'b1' },
    ];
    expect(spendLines(bill(), rules)[2]!.kind).toBe('fun');
    expect(spendLines(bill({ id: 'b2' }), rules)[2]!.kind).toBe('soft');
  });
  it('spots what costs more now, at the same place only', () => {
    const at = (date: string, eachCents: number, merchant = 'Cafe') =>
      spendLines(
        bill({
          id: date,
          date,
          merchant,
          mineCents: eachCents,
          lines: [{ name: 'Iced latte', qty: 1, cents: eachCents, eachCents, alone: true, count: null }],
        }),
      );
    const rises = priceRises([
      ...at('2026-08-02', 620),
      ...at('2026-12-20', 670),
      ...at('2026-12-21', 900, 'Other'),
    ]);
    expect(rises).toMatchObject([{ name: 'Iced latte', fromCents: 620, toCents: 670, merchant: 'Cafe' }]);
    expect(priceRises([...at('2026-08-02', 670), ...at('2026-12-20', 620)])).toEqual([]);
  });
});
