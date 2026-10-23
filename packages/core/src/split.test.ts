import { describe, expect, it } from 'vitest';
import { largestRemainder, splitByItems, splitEvenly } from './split';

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
