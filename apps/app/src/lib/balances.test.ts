import { describe, expect, it, vi } from 'vitest';
import {
  balanceNote,
  balanceTitle,
  headline,
  nets,
  pairTotals,
  reminderFor,
  withLocal,
  type Friend,
  type FriendLine,
} from './balances';
import { reminderText } from './links';

// No server here: only the sums are tested.
vi.mock('./clients', () => ({ api: {}, supabase: {} }));

const line = (id: string, cents: number, over: Partial<FriendLine> = {}): FriendLine => ({
  id,
  billId: id,
  merchant: id,
  category: null,
  date: '2026-12-31',
  currency: 'SGD',
  totalCents: 10_000,
  cents,
  youPaid: cents > 0,
  canMark: true,
  ...over,
});
const friend = (name: string, lines: FriendLine[]): Friend => ({
  ref: name,
  refs: [name],
  name,
  colourIndex: 0,
  onZeno: false,
  lines,
});
const mei = friend('Mei', [line('Cafe', 4017), line('Hotpot', 3210), line('Mart', -1240)]);

describe('balances', () => {
  it('nets one friend across bills, and never across currencies or friends', () => {
    expect(nets(mei.lines)).toEqual([{ currency: 'SGD', cents: 5987 }]);
    const arif = friend('Arif', [line('A', 3210), line('B', 2400, { currency: 'MYR' })]);
    const daniel = friend('Daniel', [line('C', -1550)]);
    const h = headline([mei, arif, daniel]);
    expect(h.back).toEqual([
      { currency: 'SGD', cents: 9197 },
      { currency: 'MYR', cents: 2400 },
    ]);
    expect(h.owe).toEqual([{ currency: 'SGD', cents: 1550 }]);
  });

  it('says it in words, and the reminder explains the sum', () => {
    const n = nets(mei.lines);
    expect(balanceTitle('Mei', n, true)).toBe('Mei owes you S$59.87');
    expect(balanceNote('Mei', mei.lines, n)).toBe('Three bills, with your share of Mei’s bill taken off.');
    expect(reminderText(reminderFor(mei, n))).toContain(
      'it comes to S$59.87 for Cafe and Hotpot, less what I owe you for Mart.',
    );
  });

  it('shares the same total in the picture', () => {
    expect(pairTotals(mei, 'Jun').results[0]!.payments.map((p) => p.cents)).toEqual([5987]);
    // What was left of a voucher goes the other way, even on a bill you paid.
    const priya = friend('Priya', [line('A', 3000), line('B', -1000, { youPaid: true })]);
    expect(pairTotals(priya, 'Jun').results[0]!.payments.map((p) => p.cents)).toEqual([2000]);
  });

  it('adds bills on this phone to the friend of the same name', () => {
    const local = (name: string, paid: boolean, ref: string) => ({
      ...line(ref, 500, { local: true }),
      paid,
      face: { ref: `local-${ref}`, refs: [`local-${ref}`], name, colourIndex: 1, onZeno: false },
    });
    const square = { ref: 'p', refs: ['p'], name: 'Priya', colourIndex: 2, onZeno: true };
    const b = withLocal({ friends: [mei], settled: [square] }, [
      local('mei', false, 'x'),
      local('Priya', false, 'y'),
      local('Daniel', true, 'z'),
    ]);
    expect(b.friends.map((f) => [f.name, f.lines.length])).toEqual([
      ['Mei', 4],
      ['Priya', 1],
    ]);
    expect(b.settled.map((f) => f.name)).toEqual(['Daniel']);
    expect(mei.lines).toHaveLength(3);
  });
});
