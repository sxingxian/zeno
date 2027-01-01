import { formatMoney, type ShareExtra } from '@zeno/core';
import type { ExtraPerson, Tried } from '../components/extras';
import { computeShares, type Draft } from './draft';

/** "Mei", "Mei and Arif", "Mei, Arif and Priya". */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A line on someone's share: "Treating Mei", "Dining voucher", "Dining voucher, from Priya". */
export function extraLabel(
  e: ShareExtra,
  name: (i: number) => string,
  discount: (i: number) => string,
): string {
  if (e.kind === 'treating')
    return e.people.length > 2
      ? `Treating ${e.people.length} people`
      : `Treating ${listNames(e.people.map(name))}`;
  if (e.kind === 'treated')
    return `Treated by ${e.people.length > 2 ? 'the others' : listNames(e.people.map(name))}`;
  const label = discount(e.adjustment ?? -1) || 'Voucher';
  return e.kind === 'voucher' ? label : `${label}, from ${name(e.people[0] ?? -1)}`;
}

/** The people on a draft, as the treat and voucher sheets show them. */
export function extraPeople(d: Draft, myAvatar?: string | null): ExtraPerson[] {
  return d.people.map((p, i) => ({
    name: p.isOwner ? 'You' : p.name,
    face: p.name,
    colourIndex: p.colourIndex,
    isPayer: i === d.payerIndex,
    avatarUrl: p.isOwner ? myAvatar : p.avatarUrl,
  }));
}

/** Everyone's share if the draft were like this. */
export function tryShares(d: Draft): Tried[] {
  const r = computeShares(d);
  return r.shares.map((s) => ({
    cents: s.shareCents,
    extras: s.extras,
    text:
      (s.shareCents < 0 ? '+' : '') +
      (r.fx && s.convertedCents != null
        ? formatMoney(Math.abs(s.convertedCents), r.fx.to)
        : formatMoney(Math.abs(s.shareCents), d.receipt.currency)),
  }));
}
