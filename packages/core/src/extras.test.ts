import { describe, expect, it } from 'vitest';
import {
  creditWithout,
  discountSaving,
  isPersonalDiscount,
  splitBill,
  treatWithout,
  type BillSplitInput,
} from './extras';
import { withDiscountTiming } from './fees';
import type { Adjustment } from './receipt';

// The bill in the mockups: Jun Wei, Mei, Arif, Priya.
const who = ['J', 'M', 'A', 'P'];
const half = { num: 1, den: 2 };
const items: BillSplitInput['items'] = [
  { totalCents: 1200, assignees: who },
  { totalCents: 1800, assignees: ['M'] },
  { totalCents: 3200, assignees: ['J'] },
  { totalCents: 1600, assignees: ['A'] },
  { totalCents: 2000, assignees: ['P'] },
  { totalCents: 2700, assignees: ['J', 'A'], portions: { J: { num: 1, den: 3 }, A: { num: 2, den: 3 } } },
  { totalCents: 700, assignees: ['M'] },
  { totalCents: 1100, assignees: ['M', 'P'], portions: { M: half, P: half } },
];
const charges: Adjustment[] = [
  { kind: 'service', label: 'Service charge 10%', ratePercent: 10, amountCents: 1430 },
  { kind: 'tax', label: 'GST 9%', ratePercent: 9, amountCents: 1416 },
];
const voucher = (cents: number, credit?: Adjustment['credit']): Adjustment => ({
  kind: 'discount',
  label: 'Dining voucher',
  amountCents: -cents,
  afterCharges: true,
  credit,
});
const split = (o: Partial<BillSplitInput> = {}) => {
  const r = splitBill({
    items,
    adjustments: charges,
    totalCents: 17146,
    participants: who,
    payerId: 'J',
    ...o,
  });
  return { ...r, cents: r.shares.map((s) => s.shareCents) };
};
const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);

describe('treats', () => {
  it('splits the cost equally between everyone else', () => {
    expect(split().cents).toEqual([5276, 4017, 4436, 3417]);
    const r = split({ treat: { who: [1] } });
    expect(r.cents).toEqual([6615, 0, 5775, 4756]);
    expect(r.shares[0]!.extras).toEqual([{ kind: 'treating', cents: 1339, people: [1] }]);
    expect(r.shares[1]!.extras).toEqual([{ kind: 'treated', cents: -4017, people: [0, 2, 3] }]);
  });
  it('only the chosen people pay, and the odd cent is placed once', () => {
    expect(split({ treat: { who: [1], by: [0, 2] } }).cents).toEqual([7285, 0, 6444, 3417]);
    expect(split({ treat: { who: [1, 2], by: [0] } }).cents).toEqual([13729, 0, 0, 3417]);
  });
  it('whoever paid the restaurant can be treated too', () => {
    const r = split({ treat: { who: [0] } });
    expect(r.cents[0]).toBe(0);
    expect(sum(r.cents)).toBe(17146);
  });
  it('ignores a treat that covers everyone, or people who are gone', () => {
    expect(split({ treat: { who: [0, 1, 2, 3] } }).cents).toEqual(split().cents);
    expect(split({ treat: { who: [9] } }).cents).toEqual(split().cents);
  });
});

describe('whose discount', () => {
  const paid = (cents: number, credit?: Adjustment['credit']) =>
    split({ adjustments: [...charges, voucher(cents, credit)], totalCents: 17146 - cents });
  it('everyone’s: shared by what each had', () => {
    expect(paid(2000).cents).toEqual([4660, 3548, 3919, 3019]);
  });
  it('one person’s: they get all of it', () => {
    const r = paid(2000, { to: 3 });
    expect(r.cents).toEqual([5276, 4017, 4436, 1417]);
    expect(r.shares[3]!.feesCents).toBe(567);
  });
  it('worth more than their share: pay them back', () => {
    expect(paid(5000, { to: 3, rest: 'back' }).cents).toEqual([5276, 4017, 4436, -1583]);
    expect(paid(5000, { to: 3 }).cents).toEqual([5276, 4017, 4436, -1583]);
  });
  it('worth more than their share: share the rest with chosen people', () => {
    expect(paid(5000, { to: 3, rest: [0, 1, 2] }).cents).toEqual([4668, 3554, 3924, 0]);
    expect(paid(5000, { to: 3, rest: [1] }).cents).toEqual([5276, 2434, 4436, 0]);
  });
  it('never takes anyone below nothing; what nobody can use goes back to its owner', () => {
    const r = paid(9000, { to: 3, rest: [1] });
    expect(r.cents).toEqual([5276, 0, 4436, -1566]);
  });
  it('a discount before service charge and GST saves those too', () => {
    const adj: Adjustment[] = [
      { kind: 'discount', label: 'DBS card', amountCents: -2000, credit: { to: 3 } },
      { kind: 'service', label: 'Service', ratePercent: 10, amountCents: 1230 },
      { kind: 'tax', label: 'GST', ratePercent: 9, amountCents: 1218 },
    ];
    expect(discountSaving(items, adj, 0)).toBe(2398);
    const r = split({ adjustments: adj, totalCents: 14748 });
    expect(r.cents).toEqual([5276, 4017, 4436, 1019]);
  });
  it('works with an equal split and with a treat', () => {
    const r = split({
      even: true,
      adjustments: [...charges, voucher(2000, { to: 3 })],
      totalCents: 15146,
      treat: { who: [1], by: [0] },
    });
    expect(sum(r.cents)).toBe(15146);
    expect(r.cents[1]).toBe(0);
  });
  it('while items are still open, nobody is owed money yet', () => {
    const open = items.map((it, i) => (i === 4 ? { ...it, assignees: [] } : it));
    const r = split({ items: open, adjustments: [...charges, voucher(5000, { to: 3 })], totalCents: 12146 });
    expect(r.complete).toBe(false);
    expect(r.cents[3]).toBe(0);
  });
  it('always adds up to what was paid', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let k = 0; k < 400; k++) {
      const people = Array.from({ length: 2 + rnd(5) }, (_, i) => `p${i}`);
      const list = Array.from({ length: 1 + rnd(7) }, () => ({
        totalCents: 100 + rnd(5000),
        assignees: [people[rnd(people.length)]!, people[rnd(people.length)]!].filter(
          (x, i, a) => a.indexOf(x) === i,
        ),
      }));
      const off = 1 + rnd(4000);
      const to = rnd(people.length);
      const others = people.map((_, i) => i).filter((i) => i !== to && rnd(2));
      const rest = rnd(2) || !others.length ? ('back' as const) : others;
      const total = Math.max(1, sum(list.map((i) => i.totalCents)) - off);
      const r = splitBill({
        items: list,
        adjustments: [{ kind: 'discount', label: 'x', amountCents: -off, credit: { to, rest } }],
        totalCents: total,
        participants: people,
        payerId: 'p0',
        treat: rnd(2) ? { who: [rnd(people.length)] } : null,
      });
      expect(sum(r.shares.map((s) => s.shareCents))).toBe(total);
      for (const s of r.shares)
        expect(s.itemsCents + s.feesCents + sum(s.extras.map((e) => e.cents))).toBe(s.shareCents);
    }
  });
});

describe('keeping them right as the bill changes', () => {
  it('moves people up when someone is removed', () => {
    expect(creditWithout({ to: 3, rest: [0, 1] }, 1)).toEqual({ to: 2, rest: [0] });
    expect(creditWithout({ to: 1 }, 1)).toBeNull();
    expect(treatWithout({ who: [1, 3], by: [0, 2] }, 1)).toEqual({ who: [2], by: [0, 1] });
    expect(treatWithout({ who: [1] }, 1)).toBeNull();
  });
  it('sees when a voucher came off after service charge and GST', () => {
    const receipt = {
      items: [{ name: 'x', qty: 1, totalCents: 14300 }],
      adjustments: [...charges, { kind: 'discount' as const, label: 'Voucher', amountCents: -2000 }],
      totalCents: 15146,
    };
    expect(withDiscountTiming(receipt, 15146).adjustments[2]!.afterCharges).toBe(true);
    // Taken off first: 12300 + 1230 + 1218.
    expect(withDiscountTiming(receipt, 14748).adjustments[2]!.afterCharges).toBeUndefined();
  });
  it('asks about vouchers and cards, not the shop’s own promotion', () => {
    const d = (label: string) => isPersonalDiscount({ kind: 'discount', label, amountCents: -100 });
    for (const l of ['Dining voucher', 'DBS Card 10%', 'E-VOUCHER', 'Member discount', 'UOB 1-for-1'])
      expect(d(l)).toBe(true);
    for (const l of ['Discount', 'Happy hour', 'Lunch promo', 'Set discount']) expect(d(l)).toBe(false);
  });
});
