import { describe, expect, it } from 'vitest';
import {
  fitsIn,
  largestRemainder,
  openPortion,
  portionLabel,
  shareOfFees,
  splitByItems,
  splitEvenly,
  validPortion,
} from './split';

// The sample bill used across the Zeno mockups: Midnight Poetry Cafe, 23 Oct 2026.
const cafe = {
  totalCents: 12949,
  participants: ['alicia', 'ben', 'chen'],
  payerId: 'alicia',
  items: [
    { name: 'Laksa', totalCents: 1800, assignees: ['alicia'] },
    { name: 'Chicken rice', totalCents: 1400, assignees: ['ben'] },
    { name: 'Satay platter', totalCents: 2800, assignees: ['alicia', 'ben', 'chen'] },
    { name: 'Nasi lemak', totalCents: 1600, assignees: ['chen'] },
    { name: 'Teh tarik ×3', totalCents: 1350, assignees: ['alicia', 'ben', 'chen'] },
    { name: 'Chendol ×2', totalCents: 1200, assignees: ['alicia', 'ben'] },
    { name: 'Kopi C', totalCents: 450, assignees: ['chen'] },
    { name: 'Grilled fish', totalCents: 1400, assignees: ['alicia'] },
  ],
};

describe('splitByItems', () => {
  it('matches the mockup shares to the cent', () => {
    const r = splitByItems(cafe);
    expect(r.complete).toBe(true);
    const by = Object.fromEntries(r.shares.map((s) => [s.participantId, s]));
    expect(by.alicia!.shareCents).toBe(5593);
    expect(by.ben!.shareCents).toBe(3651);
    expect(by.chen!.shareCents).toBe(3705);
    expect(r.shares.reduce((s, x) => s + x.shareCents, 0)).toBe(12949);
  });

  it('shows item portions and fee shares like the share image', () => {
    const r = splitByItems(cafe);
    const by = Object.fromEntries(r.shares.map((s) => [s.participantId, s]));
    expect(by.alicia!.itemsCents).toBe(5183);
    expect(by.alicia!.adjustmentsCents).toBe(410);
    expect(by.ben!.itemsCents).toBe(3383);
    expect(by.ben!.adjustmentsCents).toBe(268);
    expect(by.chen!.itemsCents).toBe(3434);
    expect(by.chen!.adjustmentsCents).toBe(271);
    const satayChen = by.chen!.lines.find((l) => l.name === 'Satay platter');
    expect(satayChen?.cents).toBe(934);
  });

  it('reports unassigned items and never charges others for them', () => {
    const items = cafe.items.map((it, i) => (i === 7 ? { ...it, assignees: [] } : it));
    const r = splitByItems({ ...cafe, items });
    expect(r.complete).toBe(false);
    expect(r.unassignedItemIndexes).toEqual([7]);
    const sumShares = r.shares.reduce((s, x) => s + x.shareCents, 0);
    expect(sumShares).toBeLessThan(12949);
  });

  it('always sums to the total for random bills', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 500; n++) {
      const people = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) => `p${i}`);
      const items = Array.from({ length: 1 + Math.floor(rnd() * 15) }, () => {
        const assignees = people.filter(() => rnd() < 0.5);
        return {
          totalCents: 1 + Math.floor(rnd() * 5000),
          assignees: assignees.length ? assignees : [people[0]!],
        };
      });
      const itemsTotal = items.reduce((s, i) => s + i.totalCents, 0);
      const total = Math.max(0, itemsTotal + Math.floor((rnd() - 0.3) * itemsTotal * 0.3));
      const r = splitByItems({ items, totalCents: total, participants: people, payerId: people[0] });
      expect(r.shares.reduce((s, x) => s + x.shareCents, 0)).toBe(total);
      for (const s of r.shares) expect(s.shareCents).toBeGreaterThanOrEqual(0);
    }
  });
});

// The bill in the claim link mockups: 31 Dec 2026, service 10%, GST 9%.
const nye = {
  totalCents: 17146,
  participants: ['jun', 'mei', 'arif', 'priya'],
  payerId: 'jun',
  items: [
    { name: 'Truffle fries', totalCents: 1200, assignees: ['jun', 'mei', 'arif', 'priya'] },
    { name: 'Laksa pasta', totalCents: 1800, assignees: ['mei'] },
    { name: 'Ribeye steak', totalCents: 3200, assignees: ['jun'] },
    { name: 'Nasi lemak', totalCents: 1600, assignees: ['arif'] },
    { name: 'Mushroom risotto', totalCents: 2000, assignees: ['priya'] },
    {
      name: 'Craft beer',
      totalCents: 2700,
      assignees: ['jun', 'arif'],
      portions: { jun: { num: 1, den: 3 }, arif: { num: 2, den: 3 } },
    },
    { name: 'Yuzu soda', totalCents: 700, assignees: ['mei'] },
    {
      name: 'Burnt cheesecake',
      totalCents: 1100,
      assignees: ['mei', 'priya'],
      portions: { mei: { num: 1, den: 2 }, priya: { num: 1, den: 2 } },
    },
  ],
};

describe('uneven portions', () => {
  it('matches the claim link mockups to the cent', () => {
    const r = splitByItems(nye);
    expect(r.complete).toBe(true);
    expect(r.shares.map((s) => s.shareCents)).toEqual([5276, 4017, 4436, 3417]);
    expect(r.shares[2]!.lines.find((l) => l.name === 'Craft beer')).toMatchObject({
      cents: 1800,
      portion: { num: 2, den: 3 },
    });
  });

  it('people without a part share the rest equally', () => {
    const r = splitByItems({
      items: [{ totalCents: 900, assignees: ['a', 'b', 'c'], portions: { a: { num: 1, den: 3 } } }],
      totalCents: 900,
      participants: ['a', 'b', 'c'],
    });
    expect(r.shares.map((s) => s.shareCents)).toEqual([300, 300, 300]);
    const half = splitByItems({
      items: [{ totalCents: 800, assignees: ['a', 'b', 'c'], portions: { a: { num: 1, den: 2 } } }],
      totalCents: 800,
      participants: ['a', 'b', 'c'],
    });
    expect(half.shares.map((s) => s.shareCents)).toEqual([400, 200, 200]);
  });

  it('a part left over keeps the line open, and nobody pays for it', () => {
    const items = nye.items.map((it, i) =>
      i === 7 ? { ...it, assignees: ['mei'], portions: { mei: { num: 1, den: 2 } } } : it,
    );
    const r = splitByItems({ ...nye, items });
    expect(r.complete).toBe(false);
    expect(r.unassignedItemIndexes).toEqual([7]);
    expect(r.shares.map((s) => s.shareCents).reduce((a, b) => a + b)).toBe(16486);
    expect(r.shares[1]!.lines.at(-1)!.cents).toBe(550);
  });

  it('parts over the whole are scaled down, never charged twice', () => {
    const r = splitByItems({
      items: [
        {
          totalCents: 1000,
          assignees: ['a', 'b'],
          portions: { a: { num: 1, den: 1 }, b: { num: 1, den: 1 } },
        },
      ],
      totalCents: 1000,
      participants: ['a', 'b'],
    });
    expect(r.complete).toBe(true);
    expect(r.shares.map((s) => s.shareCents)).toEqual([500, 500]);
  });

  it('always sums to the total with random parts', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 300; n++) {
      const people = Array.from({ length: 2 + Math.floor(rnd() * 6) }, (_, i) => `p${i}`);
      const items = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => {
        const den = 2 + Math.floor(rnd() * 11);
        // The first person takes a part, everyone else shares the rest.
        return {
          totalCents: 1 + Math.floor(rnd() * 9000),
          assignees: people,
          portions: { p0: { num: 1 + Math.floor(rnd() * (den - 1)), den } },
        };
      });
      const total = items.reduce((s, i) => s + i.totalCents, 0) + Math.floor(rnd() * 900);
      const r = splitByItems({ items, totalCents: total, participants: people, payerId: 'p0' });
      expect(r.complete).toBe(true);
      expect(r.shares.reduce((s, x) => s + x.shareCents, 0)).toBe(total);
      items.forEach((it, i) =>
        expect(r.shares.reduce((s, x) => s + x.lines.find((l) => l.itemIndex === i)!.cents, 0)).toBe(
          it.totalCents,
        ),
      );
    }
  });

  it('knows what is left of a line', () => {
    expect(openPortion([])).toEqual({ num: 1, den: 1 });
    expect(openPortion([{ num: 1, den: 2 }])).toEqual({ num: 1, den: 2 });
    expect(
      openPortion([
        { num: 1, den: 2 },
        { num: 1, den: 3 },
      ]),
    ).toEqual({ num: 1, den: 6 });
    expect(openPortion([1, 2, 3].map(() => ({ num: 1, den: 3 })))).toBeNull();
    expect(openPortion([{ num: 1, den: 2 }, null])).toBeNull();
    expect(fitsIn({ num: 1, den: 3 }, { num: 1, den: 3 })).toBe(true);
    expect(fitsIn({ num: 1, den: 2 }, { num: 1, den: 3 })).toBe(false);
    expect(fitsIn({ num: 1, den: 9 }, null)).toBe(false);
  });

  it('breaks a share down into its charges', () => {
    const mei = splitByItems(nye).shares[1]!;
    const fees = [
      { label: 'Service charge', amountCents: 1430 },
      { label: 'GST', amountCents: 1416 },
    ];
    expect(shareOfFees(mei, 14300, fees).map((f) => f.amountCents)).toEqual([335, 332]);
    const odd = shareOfFees({ itemsCents: 333, adjustmentsCents: 34 }, 1000, [
      { label: 'Discount', amountCents: -50 },
      { label: 'GST', amountCents: 150 },
    ]);
    expect(odd.reduce((s, f) => s + f.amountCents, 0)).toBe(34);
  });

  it('names parts the way people say them', () => {
    expect(portionLabel({ num: 2, den: 3 }, 3)).toBe('2 of 3');
    expect(portionLabel({ num: 1, den: 2 })).toBe('half');
    expect(portionLabel({ num: 2, den: 4 })).toBe('half');
    expect(portionLabel({ num: 1, den: 3 })).toBe('a third');
    expect(portionLabel({ num: 1, den: 1 })).toBe('all of it');
    expect(portionLabel({ num: 2, den: 5 })).toBe('2/5');
    expect(validPortion({ num: 0, den: 2 })).toBe(false);
    expect(validPortion({ num: 3, den: 2 })).toBe(false);
    expect(validPortion({ num: 0.5, den: 1 })).toBe(false);
  });
});

describe('splitEvenly', () => {
  it('gives the remainder cent to the payer', () => {
    const m = splitEvenly(12949, ['alicia', 'ben', 'chen'], 'alicia');
    expect(m.get('alicia')).toBe(4317);
    expect(m.get('ben')).toBe(4316);
    expect(m.get('chen')).toBe(4316);
  });
});

describe('largestRemainder', () => {
  it('handles negative totals (refunds)', () => {
    expect(largestRemainder(-100, [1n, 1n, 1n], [0, 1, 2])).toEqual([-34, -33, -33]);
  });
  it('splits evenly when weights are zero', () => {
    expect(largestRemainder(10, [0n, 0n], [0, 1])).toEqual([5, 5]);
  });
});
