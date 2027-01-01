import { describe, expect, it } from 'vitest';
import { pairColumns, readColumn } from './columns';
import { parseModelReceipt, type ModelReceipt } from './parse';
import { checkArithmetic } from './validate';

const raw = (
  rows: [name: string, qty: number, total: string, promo?: string][],
  total = '30.35',
): ModelReceipt => ({
  currency: 'SGD',
  items: rows.map(([name, qty, t, promo]) => ({
    name,
    qty,
    total: t,
    promo: promo ?? null,
    unitPrice: null,
  })),
  adjustments: [],
  total,
});
const rowsOf = (r: ModelReceipt | null) => r?.items?.map((i) => [i.name, i.total]) ?? null;

// The owner's Lee He receipt, as printed, and the live main reader's answers for each column.
const NAMES = [
  '上等酱青',
  '小磨芝麻香油',
  '金针菇',
  '金针菇',
  '金针菇',
  '白玉菇',
  '平菇',
  '美国肥牛羊卷',
  '水饺',
  '泰国香菜',
];
const AMOUNTS = ['4.20', '3.50', '0.40', '0.40', '0.40', '0.60', '1.30', '15.00', '3.90', '0.65'];
const PRINTED = NAMES.map((n, i) => [n, AMOUNTS[i]]);
const qty = (i: number) => (i === 9 ? 0.65 : 1);

describe('pairing names with amounts from columns read on their own', () => {
  it('a name repeated, the last left out: every name back on its amount', () => {
    const names = [...NAMES.slice(0, 5), '金针菇', ...NAMES.slice(5, 9)];
    const r = pairColumns(raw(names.map((n, i) => [n, qty(i), AMOUNTS[i]!])), {
      names: NAMES,
      amounts: AMOUNTS,
    });
    expect(rowsOf(r)).toEqual(PRINTED);
    // The weight stays with its amount.
    expect(r!.items!.at(-1)!.qty).toBe(0.65);
  });

  it('an amount moved to the end: every amount back on its name', () => {
    const moved = ['4.20', '3.50', '0.40', '0.40', '0.60', '1.30', '15.00', '3.90', '0.65', '0.40'];
    const r = pairColumns(raw(NAMES.map((n, i) => [n, 1, moved[i]!])), { names: NAMES, amounts: AMOUNTS });
    expect(rowsOf(r)).toEqual(PRINTED);
  });

  it('a right read stays untouched, spelling included', () => {
    const right = raw(NAMES.map((n, i) => [n, qty(i), AMOUNTS[i]!]));
    expect(pairColumns(right, { names: ['上等茉莉茶', ...NAMES.slice(1)], amounts: AMOUNTS })).toBeNull();
    // Even one name read as something else altogether: a misreading, not a row out of place.
    expect(
      pairColumns(right, { names: [...NAMES.slice(0, 8), 'XY', NAMES[9]!], amounts: AMOUNTS }),
    ).toBeNull();
  });

  it('keeps the spelling from the rows for names both readings have', () => {
    const names = [...NAMES.slice(0, 5), '金针菇', ...NAMES.slice(5, 9)];
    const r = pairColumns(raw(names.map((n, i) => [n, 1, AMOUNTS[i]!])), {
      names: ['上等茉莉茶', ...NAMES.slice(1)],
      amounts: AMOUNTS,
    });
    expect(r!.items![0]!.name).toBe('上等酱青');
  });

  it('one column is enough when it has as many rows as were read', () => {
    const names = [...NAMES.slice(0, 5), '金针菇', ...NAMES.slice(5, 9)];
    const r = raw(names.map((n, i) => [n, 1, AMOUNTS[i]!]));
    expect(rowsOf(pairColumns(r, { names: NAMES, amounts: null }))).toEqual(PRINTED);
    expect(pairColumns(r, { names: null, amounts: null })).toBeNull();
  });

  it('a column of another length says nothing (the backup reader repeats a name by its quantity)', () => {
    const r = raw([
      ['HDL FISH', 3, '13.50'],
      ['RED SNAPPER', 1, '10.90'],
    ]);
    expect(
      pairColumns(r, { names: ['HDL FISH', 'HDL FISH', 'HDL FISH', 'RED SNAPPER'], amounts: ['13.50'] }),
    ).toBeNull();
  });
});

describe('Sheng Siong, amounts on the barcode lines', () => {
  // The first read of 1 Jan: 2.45 left out, 19.23 twice, four prices one item up. Columns as the live reader gave them.
  const names = [
    'HDL FISH MAW&CKN SB 160G',
    'T/B F/Bean Curd 150G',
    'LEBAO IBE. PORK S. BU 250G',
    'CAM HUANG JING BAI 400G',
    'RED SNAPPER',
    'TUSK FISH (B)',
    'CHILL VANNAMEI PRAWN',
    'OBASAN TAU POK 10S',
    'FORTUNE ES SKEN TOFU 250G',
    'CORDYCEPS MILITARIS 230G',
    'HF CHN BABY ABALONE 425G',
  ];
  const amounts = [
    '13.50',
    '-1.70',
    '5.20',
    '-1.21',
    '27.90',
    '-13.95',
    '2.45',
    '10.90',
    '6.20',
    '19.23',
    '1.52',
    '1.80',
    '1.68',
    '11.98',
  ];
  const read = (mid: string[]) =>
    raw(
      [
        [names[0]!, 3, '13.50', '1.70'],
        [names[1]!, 2, '5.20', '1.21'],
        [names[2]!, 2, '27.90', '13.95'],
        [names[3]!, 1, mid[0]!],
        [names[4]!, 1, mid[1]!],
        [names[5]!, 1, mid[2]!],
        [names[6]!, 1, mid[3]!],
        [names[7]!, 1, '1.52'],
        [names[8]!, 2, '1.80'],
        [names[9]!, 1, '1.68'],
        [names[10]!, 2, '11.98'],
      ],
      '85.50',
    );

  it('the misread comes right, promos and quantities with their items', () => {
    const fixed = pairColumns(read(['10.90', '6.20', '19.23', '19.23']), { names, amounts })!;
    expect(fixed.items!.slice(3, 7).map((i) => i.total)).toEqual(['2.45', '10.90', '6.20', '19.23']);
    const p = parseModelReceipt(fixed);
    expect(p.ok && checkArithmetic(p.receipt).ok).toBe(true);
    expect(p.ok && p.receipt.items[2]).toMatchObject({ qty: 2, totalCents: 1395, discountCents: 1395 });
  });

  it('the right read is left alone', () => {
    expect(pairColumns(read(['2.45', '10.90', '6.20', '19.23']), { names, amounts })).toBeNull();
  });
});

describe('a column answer', () => {
  it('is an array of text, whatever is around it', () => {
    expect(readColumn(['a', 1.5])).toEqual(['a', '1.5']);
    expect(readColumn('Here: ["a","b"] done')).toEqual(['a', 'b']);
    for (const bad of [null, '', 'no', '[oops', [], ['a', ''], [['a']], { a: 1 }])
      expect(readColumn(bad)).toBeNull();
  });
});
