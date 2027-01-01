import { describe, expect, it } from 'vitest';
import { combineBills, matchPeople, similarNames, type CombineBill } from './combine';

type P = [
  name: string,
  cents: number,
  opts?: { me?: boolean; payer?: boolean; paid?: boolean; account?: string },
];
function bill(id: string, people: P[], currency = 'SGD'): CombineBill {
  return {
    id,
    label: id,
    date: null,
    currency,
    totalCents: people.reduce((s, p) => s + p[1], 0),
    people: people.map(([name, cents, o = {}], i) => ({
      ref: `${id}:${i}`,
      account: o.account ?? null,
      name,
      colourIndex: i,
      isMe: !!o.me,
      isPayer: !!o.payer,
      cents,
      paid: !!o.paid || !!o.payer,
    })),
  };
}

// The three bills in the combine mockups.
const cafe = bill('cafe', [
  ['Jun Wei', 5276, { me: true, payer: true }],
  ['Mei', 4017],
  ['Arif', 4436, { paid: true }],
  ['Priya', 3417],
]);
const hotpot = bill('hotpot', [
  ['Jun Wei', 3210, { me: true, payer: true }],
  ['Mei', 3210],
  ['Arif', 3210],
  ['Priya', 3210],
]);
const mart = bill('mart', [
  ['Jun Wei', 1240, { me: true }],
  ['Mei Ling', 1580, { payer: true }],
  ['Arif', 1800],
]);

describe('matching people', () => {
  it('asks about Mei and Mei Ling, and nobody else', () => {
    const m = matchPeople([cafe, hotpot, mart]);
    expect(m.questions.map(([a, b]) => [a.name, b.name])).toEqual([['Mei', 'Mei Ling']]);
    expect(m.groups.find((g) => g.name === 'Arif')!.billIds).toEqual(['cafe', 'hotpot', 'mart']);
  });

  it('remembers the answer either way', () => {
    const yes = matchPeople([cafe, hotpot, mart], { same: [['cafe:1', 'mart:1']], different: [] });
    expect(yes.questions).toEqual([]);
    expect(yes.groups).toHaveLength(4);
    expect(yes.groups.find((g) => g.billIds.length === 3 && !g.isMe && g.name === 'Mei')).toBeTruthy();
    const no = matchPeople([cafe, hotpot, mart], { same: [], different: [['cafe:1', 'mart:1']] });
    expect(no.questions).toEqual([]);
    expect(no.groups).toHaveLength(5);
  });

  it('never merges two people on the same bill, or two different accounts', () => {
    const a = bill('a', [
      ['Me', 1, { me: true, payer: true }],
      ['Ben', 1],
      ['Ben', 1],
    ]);
    expect(matchPeople([a]).groups).toHaveLength(3);
    expect(matchPeople([a]).questions).toEqual([]);
    const b = bill('b', [['Ben', 1, { account: 'x' }]]);
    const c = bill('c', [['Ben', 1, { account: 'y' }]]);
    expect(matchPeople([b, c]).groups).toHaveLength(2);
    expect(matchPeople([b, c]).questions).toEqual([]);
  });

  it('matches an account whatever it is called on each bill', () => {
    const b = bill('b', [['Ben', 1, { account: 'x' }]]);
    const c = bill('c', [['Benjamin', 1, { account: 'x' }]]);
    expect(matchPeople([b, c]).groups).toHaveLength(1);
  });

  it('asks when a typed name could be either of two accounts', () => {
    const m = matchPeople([
      bill('a', [['Ben', 1, { account: 'x' }]]),
      bill('b', [['Ben', 1, { account: 'y' }]]),
      bill('c', [['Ben', 1]]),
    ]);
    expect(m.groups).toHaveLength(3);
    expect(m.questions).toHaveLength(2);
  });

  it('knows close names from different ones', () => {
    expect(similarNames('Mei', 'mei ling')).toBe(true);
    expect(similarNames('Priya', 'Prya')).toBe(true);
    expect(similarNames('Renée', 'Renee')).toBe(true);
    expect(similarNames('Ben', 'Ken')).toBe(false);
    expect(similarNames('Mei', 'Meixin')).toBe(false);
  });
});

describe('combining bills', () => {
  const groups = matchPeople([cafe, hotpot, mart], { same: [['cafe:1', 'mart:1']], different: [] }).groups;
  const name = (id: string) => groups.find((g) => g.id === id)!.name;

  it('matches the mockup: everyone pays Jun Wei once', () => {
    const [r] = combineBills([cafe, hotpot, mart], groups);
    expect(r!.totalCents).toBe(34606);
    expect(r!.payments.map((p) => [name(p.from), name(p.to), p.cents])).toEqual([
      ['Priya', 'Jun Wei', 6627],
      ['Arif', 'Jun Wei', 5010],
      ['Mei', 'Jun Wei', 4187],
    ]);
    expect(r!.separatePayments).toBe(5);
  });

  it('shows what each total is made of', () => {
    const [r] = combineBills([cafe, hotpot, mart], groups);
    const mei = r!.people.find((p) => name(p.group) === 'Mei')!;
    expect(mei.lines.map((l) => [l.billId, l.kind, l.cents])).toEqual([
      ['cafe', 'owes', 4017],
      ['hotpot', 'owes', 3210],
      ['mart', 'owed', 1240],
      ['mart', 'owed', 1800],
    ]);
    const arif = r!.people.find((p) => name(p.group) === 'Arif')!;
    expect(arif.lines.find((l) => l.kind === 'paid')).toMatchObject({ billId: 'cafe', cents: 4436 });
  });

  it('keeps currencies apart', () => {
    const jb = bill(
      'jb',
      [
        ['Jun Wei', 2400, { me: true, payer: true }],
        ['Arif', 2400],
      ],
      'MYR',
    );
    const all = [cafe, hotpot, jb];
    const r = combineBills(all, matchPeople(all).groups);
    expect(r.map((x) => [x.currency, x.billIds.length])).toEqual([
      ['SGD', 2],
      ['MYR', 1],
    ]);
  });

  it('has nothing to pay when it all cancels out or is paid', () => {
    const a = bill('a', [
      ['A', 500, { payer: true }],
      ['B', 500],
    ]);
    const b = bill('b', [
      ['A', 500],
      ['B', 500, { payer: true }],
    ]);
    expect(combineBills([a, b], matchPeople([a, b]).groups)[0]!.payments).toEqual([]);
  });

  it('asks people to pay who they owe when that takes no more payments', () => {
    const brunch = bill('brunch', [
      ['Jun', 4000, { payer: true }],
      ['Arif', 2400],
      ['Priya', 2400],
    ]);
    const mart = bill('mart', [
      ['Mei', 1580, { payer: true }],
      ['Arif', 1800],
    ]);
    const { groups } = matchPeople([brunch, mart]);
    const name = (id: string) => groups.find((g) => g.id === id)!.name;
    const [r] = combineBills([brunch, mart], groups);
    // Priya was never at the supermarket, so she isn't sent to Mei.
    expect(r!.payments.map((p) => `${name(p.from)}>${name(p.to)} ${p.cents}`)).toEqual([
      'Arif>Jun 2400',
      'Priya>Jun 2400',
      'Arif>Mei 1800',
    ]);
  });

  it('always settles to zero, in at most people − 1 payments', () => {
    let seed = 5;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 200; n++) {
      const names = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, 2 + Math.floor(rnd() * 5));
      const bills = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) => {
        const payer = Math.floor(rnd() * names.length);
        return bill(
          `b${i}`,
          names.map((x, k) => [x, Math.floor(rnd() * 9000) - 200, { payer: k === payer, paid: rnd() < 0.2 }]),
        );
      });
      const [r] = combineBills(bills, matchPeople(bills).groups);
      const left = new Map(r!.people.map((p) => [p.group, p.netCents]));
      for (const p of r!.payments) {
        expect(p.cents).toBeGreaterThan(0);
        left.set(p.from, left.get(p.from)! - p.cents);
        left.set(p.to, left.get(p.to)! + p.cents);
      }
      expect([...left.values()].every((v) => v === 0)).toBe(true);
      expect(r!.payments.length).toBeLessThan(names.length);
    }
  });
});
