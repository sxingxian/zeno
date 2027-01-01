import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedReceipt, SpendLine } from '@zeno/core';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
const scanReceipt = vi.hoisted(() => vi.fn());
vi.mock('./clients', () => ({ api, supabase: {}, scanReceipt }));
const saved = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('./guest-store', () => ({ listLocalBills: async () => saved.list }));

import { ApiRequestError } from '@zeno/ui';
import { emptyReceipt, newDraft } from './draft';
import type { LocalBill } from './guest-store';
import { photosLeft, readWaiting, type LongReceipt } from './long-receipt';
import {
  against,
  byItem,
  byKind,
  currenciesIn,
  loadSpending,
  localSpendBill,
  monthName,
  monthsTo,
  moveItem,
} from './spending';
import { asPrinted, languageOf, translateReceipt } from './translate';

beforeEach(() => {
  vi.clearAllMocks();
  saved.list = [];
});

const receipt = (): ParsedReceipt => ({
  ...emptyReceipt(),
  merchant: '居酒屋さくら',
  currency: 'JPY',
  items: [
    { name: '枝豆', qty: 1, totalCents: 380 },
    { name: '', qty: 1, totalCents: 0 },
    { name: 'Water', qty: 1, totalCents: 200, discountCents: 50 },
  ],
  totalCents: 580,
});

describe('translating names', () => {
  it('sends names only, keeps prices, and undoes exactly', async () => {
    api.post.mockResolvedValue({ merchant: 'Sakura Izakaya', names: ['Edamame', 'Water'] });
    const before = receipt();
    const after = await translateReceipt(before, 'en');
    expect(api.post).toHaveBeenCalledWith('/v1/translate', {
      to: 'en',
      merchant: '居酒屋さくら',
      names: ['枝豆', 'Water'],
    });
    expect(after.merchant).toBe('Sakura Izakaya');
    expect(after.items.map((i) => [i.name, i.printed, i.totalCents])).toEqual([
      ['Edamame', '枝豆', 380],
      ['', undefined, 0],
      ['Water', undefined, 200],
    ]);
    expect(after.items[2]!.discountCents).toBe(50);
    expect({ ...asPrinted(after), translation: undefined }).toEqual({ ...before, translation: undefined });
  });
  it('still knows the language once translated, and translates from the printed names again', async () => {
    api.post.mockResolvedValueOnce({ merchant: 'Sakura', names: ['Edamame', 'Water'] });
    const en = await translateReceipt(receipt(), 'en');
    expect(languageOf(en)?.name).toBe('Japanese');
    api.post.mockResolvedValueOnce({ merchant: '樱花', names: ['毛豆', '水'] });
    const zh = await translateReceipt(en, 'zh');
    expect(api.post.mock.calls[1]![1].names).toEqual(['枝豆', 'Water']);
    expect(zh.items[0]).toMatchObject({ name: '毛豆', printed: '枝豆' });
  });
});

describe('a receipt in several photos', () => {
  const read = {
    merchant: null,
    date: null,
    time: null,
    country: null,
    currency: 'SGD',
    items: [],
    subtotal: null,
    adjustments: [],
    total: null,
    included: [],
  };
  const long = (waiting: number, reads = 3): LongReceipt => ({
    scanId: 's',
    reads,
    parts: [
      { id: 0, blob: new Blob(), url: '', part: read },
      ...Array.from({ length: waiting }, (_, i) => ({ id: i + 1, blob: new Blob(), url: '', part: null })),
    ],
    view: 'parts',
    retake: null,
    answers: {},
    question: null,
  });
  it('keeps a reading back for every photo that is waiting', () => {
    expect(photosLeft(long(0))).toBe(3);
    expect(photosLeft(long(2))).toBe(1);
    expect(photosLeft(long(3))).toBe(0);
  });
  it('reads only what is waiting, and says which one failed', async () => {
    scanReceipt
      .mockResolvedValueOnce({ part: read })
      .mockRejectedValueOnce(new ApiRequestError(422, 'receipt_unreadable', {}))
      .mockRejectedValueOnce(new ApiRequestError(422, 'ocr_failed', { detail: 'timeout' }));
    const got = await readWaiting(long(3));
    expect(scanReceipt).toHaveBeenCalledTimes(3);
    expect(scanReceipt.mock.calls[0]![2]).toBe('/v1/scans/s/photos');
    expect(got.parts.map((p) => [!!p.part, !!p.error])).toEqual([
      [true, false],
      [true, false],
      [false, true],
      [false, true],
    ]);
    // The one that timed out wasn't used up; the unreadable one was.
    expect(got.reads).toBe(1);
  });
});

describe('spending', () => {
  const local = (over: Partial<ReturnType<typeof newDraft>> = {}): LocalBill => {
    const r: ParsedReceipt = {
      ...emptyReceipt(),
      merchant: 'Kopi Corner',
      date: '2026-12-12',
      items: [
        { name: 'Kopi C', qty: 4, totalCents: 720 },
        { name: 'Kaya toast', qty: 1, totalCents: 400 },
      ],
      totalCents: 1120,
    };
    const d = {
      ...newDraft(r, undefined, 'Jun'),
      people: [
        { name: 'Jun', colourIndex: 1, isOwner: true },
        { name: 'Mei', colourIndex: 0 },
      ],
      allocations: [[0], [0, 1]],
      mode: 'items',
      ...over,
    } as ReturnType<typeof newDraft>;
    return {
      id: 'l1',
      createdAt: '2026-12-13T00:00:00Z',
      merchant: r.merchant,
      totalCents: 1120,
      currency: 'SGD',
      people: 2,
      draft: d,
    };
  };
  it('a bill on this phone counts only your part', () => {
    const b = localSpendBill(local())!;
    expect([b.mineCents, b.totalCents, b.date]).toEqual([920, 1120, '2026-12-12']);
    expect(b.lines.map((l) => [l.name, l.cents, l.alone])).toEqual([
      ['Kopi C', 720, true],
      ['Kaya toast', 200, false],
    ]);
    const even = localSpendBill(local({ mode: 'even' }))!;
    expect(even.mineCents).toBe(560);
    expect(even.lines.map((l) => l.cents)).toEqual([360, 200]);
  });
  it('a guest gets totals, never the breakdown, and nothing is asked of the server', async () => {
    saved.list = [local()];
    const s = await loadSpending('2026-12', 6, false);
    expect(api.get).not.toHaveBeenCalled();
    expect(s).toEqual({
      plus: false,
      lines: [],
      totals: [{ month: '2026-12', currency: 'SGD', mineCents: 920, billsCents: 1120, bills: 1 }],
    });
  });
  it('a year asks twice and adds this phone to the account', async () => {
    saved.list = [local()];
    api.get.mockImplementation(async (p: string) => ({
      plus: true,
      totals: p.endsWith('2026-12')
        ? [{ month: '2026-12', currency: 'SGD', mineCents: 100, billsCents: 100, bills: 1 }]
        : [],
      bills: [],
      rules: [],
    }));
    const s = await loadSpending('2026-12', 12, true);
    expect(api.get.mock.calls.map((c) => c[0])).toEqual([
      '/v1/spending?month=2026-12',
      '/v1/spending?month=2026-06',
    ]);
    expect(s.totals[0]).toMatchObject({ mineCents: 1020, bills: 2 });
    expect(s.lines.reduce((n, l) => n + l.cents, 0)).toBe(920);
  });
  const line = (o: Partial<SpendLine>): SpendLine => ({
    billId: 'b1',
    merchant: 'A',
    date: '2026-12-01',
    currency: 'SGD',
    name: 'Yuzu soda',
    key: 'yuzu soda',
    kind: 'soft',
    times: 1,
    cents: 100,
    eachCents: 100,
    eachCurrency: 'SGD',
    ...o,
  });
  it('moves every one, or only those on these bills', () => {
    const list = [line({}), line({ billId: 'b2' }), line({ key: 'cola', name: 'Cola' })];
    expect(moveItem(list, 'yuzu soda', 'dessert', null).map((l) => l.kind)).toEqual([
      'dessert',
      'dessert',
      'soft',
    ]);
    expect(moveItem(list, 'yuzu soda', 'dessert', ['b2']).map((l) => l.kind)).toEqual([
      'soft',
      'dessert',
      'soft',
    ]);
  });
  it('sums by kind and by item, with "Other" last and the latest price', () => {
    const list = [
      line({ kind: 'other', cents: 900, key: 'x' }),
      line({ cents: 200, eachCents: 200, date: '2026-12-09', merchant: 'B', billId: 'b2' }),
      line({}),
    ];
    expect(byKind(list).map((k) => [k.kind, k.cents])).toEqual([
      ['soft', 300],
      ['other', 900],
    ]);
    expect(byItem(list)[1]).toMatchObject({ times: 2, cents: 300, eachCents: 200, places: ['B', 'A'] });
  });
  it('words and months', () => {
    expect(monthsTo('2027-01', 3)).toEqual(['2026-11', '2026-12', '2027-01']);
    expect(monthName('2026-12', '2027-01')).toBe('December');
    expect(monthName('2026-01', '2027-01')).toBe('January 2026');
    expect(against(100, 0, 'SGD', 'May')).toBeNull();
    expect(against(100, 300, 'SGD', 'May')).toBe('S$2.00 less than May.');
    expect(
      currenciesIn(
        [
          { month: '2026-12', currency: 'JPY', mineCents: 900000, billsCents: 0, bills: 1 },
          { month: '2026-12', currency: 'SGD', mineCents: 1, billsCents: 0, bills: 2 },
        ],
        ['2026-12'],
      ),
    ).toEqual(['SGD', 'JPY']);
  });
});
