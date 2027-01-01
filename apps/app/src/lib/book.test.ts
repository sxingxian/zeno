import { describe, expect, it, vi } from 'vitest';
import type { Balances } from './balances';
import { openByBill, standing } from './book';
import { computeShares, isEqual, newDraft, splitByItem, splitEqually, type Draft } from './draft';

// No server here: only the sums are tested.
vi.mock('./clients', () => ({ api: {}, supabase: {} }));

const line = (billId: string, cents: number) => ({
  id: `${billId}${cents}`,
  billId,
  merchant: null,
  category: null,
  date: '2026-12-31',
  currency: 'SGD',
  totalCents: 10_000,
  cents,
  youPaid: cents > 0,
  canMark: true,
});
const who = (name: string, colourIndex: number, lines: ReturnType<typeof line>[]) => ({
  ref: name,
  refs: [name],
  name,
  colourIndex,
  onZeno: false,
  lines,
});
const balances: Balances = {
  friends: [who('Mei', 1, [line('a', 4017)]), who('Arif', 2, [line('a', 4436), line('b', -820)])],
  settled: [],
};

describe('a bill in the list', () => {
  const open = openByBill(balances);
  const bill = { totalCents: 17146, mineCents: 5276, currency: 'SGD', people: 4, settled: false };

  it('says what is still to come, and its bar adds up to the bill', () => {
    const s = standing(open.get('a') ?? [], bill);
    expect(s).toMatchObject({ status: 'S$84.53 to come', way: 'in' });
    expect(s.strip.reduce((n, p) => n + p.weight, 0)).toBeCloseTo(17146);
  });

  it('says what you owe, when it is somebody else’s', () => {
    const s = standing(open.get('b') ?? [], { ...bill, totalCents: 2460, mineCents: 820, people: 3 });
    expect(s).toMatchObject({ status: 'You owe S$8.20', way: 'out' });
  });

  it('is settled with nothing open, and just yours alone', () => {
    expect(standing([], bill).status).toBe('Settled');
    expect(standing([], { ...bill, people: 1 }).status).toBe('Just you');
  });
});

describe('splitting equally', () => {
  const d: Draft = {
    ...newDraft(
      {
        merchant: 'Cafe',
        date: null,
        time: null,
        currency: 'SGD',
        items: [
          { name: 'A', qty: 1, totalCents: 1000 },
          { name: 'B', qty: 3, totalCents: 1501 },
        ],
        subtotalCents: null,
        adjustments: [],
        totalCents: 2501,
      } as never,
      undefined,
      'Jun Wei',
    ),
    people: ['Jun Wei', 'Mei', 'Arif'].map((name, i) => ({
      name,
      colourIndex: i,
      isOwner: i === 0,
      paid: i === 0,
    })),
    allocations: [[0], [1, 2]],
    portions: [null, { 1: { num: 2, den: 3 }, 2: { num: 1, den: 3 } }],
  };
  const cents = (x: Draft) => computeShares(x).shares.map((s) => s.shareCents);

  it('leaves someone out without losing a cent, and lets them back in', () => {
    const all = splitEqually(d);
    expect(cents(all).reduce((a, b) => a + b)).toBe(2501);
    const two = splitEqually(all, [2]);
    expect(isEqual(two)).toBe(true);
    expect(cents(two)[2]).toBe(0);
    expect(Math.abs(cents(two)[0]! - cents(two)[1]!)).toBeLessThanOrEqual(1);
    expect(cents(two).reduce((a, b) => a + b)).toBe(2501);
    expect(splitEqually(two).mode).toBe('even');
  });

  it('goes back to who had what', () => {
    for (const x of [splitEqually(d), splitEqually(d, [1]), splitEqually(splitEqually(d, [1]))]) {
      const back = splitByItem(x);
      expect(back.allocations).toEqual(d.allocations);
      expect(back.portions).toEqual(d.portions);
      expect(isEqual(back)).toBe(false);
    }
  });
});
