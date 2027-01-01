import { describe, expect, it } from 'vitest';
import { parseModelReceipt } from './parse';
import { checkArithmetic, checkCount } from './validate';

/**
 * Real first reads from the owner's New Year receipts (1 Jan 2027) that didn't add up, next to the
 * right reads. A misread item can't be fixed here (the reader reads again for that), but nothing else
 * may go wrong because of it: a savings summary is never counted twice, and GST inside the prices is
 * never added on top.
 */
const NOW = { now: Date.parse('2027-01-01T12:00:00Z') };
type Row = [name: string, qty: number, total: string, promo: string | null, each: string | null];
const item = ([name, qty, total, promo, unitPrice]: Row) => ({ name, qty, total, promo, unitPrice });
const parse = (raw: object) => {
  const r = parseModelReceipt(raw, NOW);
  if (!r.ok) throw new Error(r.error);
  return r.receipt;
};

describe('Sheng Siong: amounts on the barcode lines', () => {
  const head: Row[] = [
    ['HDL FISH MAW&CKN SB 160G', 3, '13.50', '1.70', '4.50'],
    ['T/B F/BEAN CURD 150G', 2, '5.20', '1.21', '2.60'],
    ['LEBAO IBE. PORK S. BU 250G', 2, '27.90', '13.95', '13.95'],
  ];
  const tail: Row[] = [
    ['OBASAN TAU POK 10S', 1, '1.52', null, null],
    ['FORTUNE ES SKEN TOFU 250G', 2, '1.80', null, '0.90'],
    ['CORDYCEPS MILITARIS 230G', 1, '1.68', null, null],
    ['HF CHN BABY ABALONE 425G', 2, '11.98', null, '5.99'],
  ];
  const read = (middle: Row[]) => ({
    merchant: 'SHENG SIONG SUPERMARKET PTE LTD',
    date: '2026-12-31',
    currency: 'SGD',
    country: 'SG',
    items: [...head, ...middle, ...tail].map(item),
    subtotal: '78.44',
    adjustments: [
      { kind: 'discount', label: 'Total Saving', amount: '-16.86' },
      { kind: 'tax', label: 'GST', amount: '7.06', ratePercent: 9 },
    ],
    included: [],
    total: '85.50',
    totalLine: 'Total Amount $85.50',
  });

  it('reads right: 85.50 with GST 7.06 inside, no second saving', () => {
    const r = parse(
      read([
        ['CAM HUANG JING BAI 400G', 1, '2.45', null, null],
        ['RED SNAPPER', 1, '10.90', null, null],
        ['TUSK FISH (B)', 1, '6.20', null, null],
        ['CHILL VANNAMEI PRAWN', 1, '19.23', null, null],
      ]),
    );
    expect(checkArithmetic(r).ok).toBe(true);
    expect(r.adjustments).toEqual([{ kind: 'tax', label: 'GST', ratePercent: 9, amountCents: 706 }]);
    expect(r.inclusive).toEqual(['tax']);
    expect(r.subtotalCents).toBeNull();
  });

  it('misread (prices moved up one item): still no second saving and GST still inside', () => {
    const r = parse(
      read([
        ['CAM HUANG JING BAI 400G', 1, '10.90', null, null],
        ['RED SNAPPER', 1, '6.20', null, null],
        ['TUSK FISH (B)', 1, '19.23', null, null],
        ['CHILL VANNAMEI PRAWN', 1, '19.23', null, null],
      ]),
    );
    expect(checkArithmetic(r).ok).toBe(false); // so the reader reads it again
    expect(r.adjustments.map((a) => a.label)).toEqual(['GST']);
    expect(r.inclusive).toEqual(['tax']);
  });
});

describe('Lee He: numbers printed a line above their names, a weighed item', () => {
  const read = (items: Row[], subtotal: string | null) => ({
    merchant: 'LEE HE TRADING PTE LTD',
    date: '2026-12-31',
    currency: 'SGD',
    country: 'SG',
    items: items.map(item),
    subtotal,
    adjustments: [{ kind: 'tax', label: 'GST 9%', amount: '2.51', ratePercent: 9 }],
    included: [],
    total: '30.35',
    totalLine: '应收: $30.35',
  });
  const start: Row[] = [
    ['上等酱青', 1, '4.20', null, '4.20'],
    ['小磨芝麻香油', 1, '3.50', null, '3.50'],
  ];

  it('reads right: 30.35 with GST 2.51 inside', () => {
    const r = parse(
      read(
        [
          ...start,
          ['金针菇', 1, '0.40', null, '0.40'],
          ['金针菇', 1, '0.40', null, '0.40'],
          ['金针菇', 1, '0.40', null, '0.40'],
          ['白玉菇', 1, '0.60', null, '0.60'],
          ['平菇', 1, '1.30', null, '1.30'],
          ['美国肥牛羊卷', 1, '15.00', null, '15.00'],
          ['水饺', 1, '3.90', null, '3.90'],
          ['泰国香菜', 1, '0.65', null, '1.00'],
        ],
        '30.35',
      ),
    );
    expect(checkArithmetic(r).ok).toBe(true);
    expect(r.items.reduce((n, i) => n + i.totalCents, 0)).toBe(3035);
    expect(r.inclusive).toEqual(['tax']);
    expect(r.subtotalCents).toBe(3035); // the same as the total: kept, it adds up
  });

  it('first scan (a fourth 金针菇): GST inside, never added on top', () => {
    const r = parse(
      read(
        [
          ...start,
          ['金针菇', 1, '0.40', null, null],
          ['金针菇', 1, '0.40', null, null],
          ['金针菇', 1, '0.40', null, null],
          ['金针菇', 1, '0.60', null, null],
          ['白玉菇', 1, '1.30', null, null],
          ['平菇', 1, '15.00', null, null],
          ['美国肥牛羊卷', 1, '3.90', null, null],
          ['水饺', 1, '0.65', null, null],
          ['泰国香菜', 1, '1.00', null, null],
        ],
        null,
      ),
    );
    expect(checkArithmetic(r).ok).toBe(false);
    expect(r.inclusive).toEqual(['tax']);
  });

  it('second scan (one 金针菇 dropped): the subtotal equal to the total says GST is inside', () => {
    const r = parse(
      read(
        [
          ...start,
          ['金针菇', 1, '0.40', null, null],
          ['金针菇', 1, '0.40', null, null],
          ['金针菇', 1, '0.60', null, null],
          ['白玉菇', 1, '1.30', null, null],
          ['平菇', 1, '15.00', null, null],
          ['美国肥牛羊卷', 1, '3.90', null, null],
          ['水芹', 1, '0.65', null, null],
          ['泰国香菜', 1, '1.00', null, null],
        ],
        '30.35',
      ),
    );
    expect(checkArithmetic(r).ok).toBe(false);
    expect(r.inclusive).toEqual(['tax']);
  });
});

describe('tax added on top stays on top', () => {
  it('a US bill that adds up with tax added', () => {
    const r = parse({
      merchant: 'Corner Cafe',
      currency: 'USD',
      country: 'US',
      items: [item(['Flat white', 2, '3.40', null, '1.70']), item(['Toast', 1, '2.80', null, null])],
      subtotal: '6.20',
      adjustments: [{ kind: 'tax', label: 'Sales tax 9%', amount: '0.56', ratePercent: 9 }],
      total: '6.76',
    });
    expect(checkArithmetic(r).ok).toBe(true);
    expect(r.inclusive ?? []).toEqual([]);
  });
});

describe('Lee He, tilted photo: every amount there, one moved, so the sums still fit', () => {
  // The owner's scan of 1 Jan, 16:25: one 0.40 skipped and put on the last line instead, so every row from
  // 白玉菇 down took the amount above it. 30.35 either way; only the printed count (项:(9.650)) shows it.
  const raw = (rows: [string, number, string][], q: string | null) => ({
    merchant: '好鲜生 LEE HE TRADING PTE LTD',
    date: '31/12/2026',
    country: 'SG',
    currency: 'SGD',
    items: rows.map(([name, qty, total]) => ({ name, qty, total, promo: null })),
    subtotal: null,
    adjustments: [{ kind: 'tax', label: 'GST 9%', amount: '2.51', ratePercent: 9 }],
    included: ['tax'],
    total: '30.35',
    printedCount: q,
  });
  const outcome = (rows: [string, number, string][], q: string | null = '(9.650)') => {
    const r = parseModelReceipt(raw(rows, q), NOW);
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const head: [string, number, string][] = [
    ['上等酱青', 1, '4.20'],
    ['小磨芝麻香油', 1, '3.50'],
    ['金针菇', 1, '0.40'],
    ['金针菇', 1, '0.40'],
  ];
  const moved = outcome([
    ...head,
    ['金针菇', 1, '0.60'],
    ['白玉菇', 1, '1.30'],
    ['平菇', 1, '15.00'],
    ['美国肥牛羊卷', 1, '3.90'],
    ['水芹', 1, '0.65'],
    ['泰国香菜', 1, '0.40'],
  ]);
  const right = (coriander: number) =>
    outcome([
      ...head,
      ['金针菇', 1, '0.40'],
      ['白玉菇', 1, '0.60'],
      ['平菇', 1, '1.30'],
      ['美国肥牛羊卷', 1, '15.00'],
      ['水饺', 1, '3.90'],
      ['泰国香菜', coriander, '0.65'],
    ]);

  it('the sums fit, so they alone can’t tell', () => {
    expect(checkArithmetic(moved.receipt).ok).toBe(true);
  });

  it('the count printed under the items does: 9.650, but the items read come to 10', () => {
    expect(moved.count).toEqual({ printed: 9.65, read: 10, lines: 10 });
    expect(checkCount(moved.count)?.code).toBe('count_vs_items');
  });

  it('the right read, the coriander a weight of 0.65, matches it', () => {
    const r = right(0.65);
    expect(checkArithmetic(r.receipt).ok).toBe(true);
    expect(r.count).toEqual({ printed: 9.65, read: 9.65, lines: 10 });
    expect(checkCount(r.count)).toBeNull();
    expect(r.receipt.items.at(-1)).toMatchObject({ name: '泰国香菜', qty: 1, totalCents: 65 });
  });

  it('a count of lines ("Items: 10") matches too, and no count printed is no check', () => {
    expect(checkCount(right(1).count)).not.toBeNull();
    expect(checkCount(outcome(head, 'Items: 4').count)).toBeNull();
    expect(outcome(head, null).count).toBeNull();
  });
});
