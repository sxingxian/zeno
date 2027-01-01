import {
  convertShares,
  formatMoney,
  openPortion,
  shareOfFees,
  splitBill,
  sum,
  type Adjustment,
  type Portion,
  type ShareExtra,
  type Treat,
} from '@zeno/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { config } from './config';
import { listNames } from './extras';

/** A claim link as the API shows it: to its owner, or to a friend holding the link. */
export interface LinkPerson {
  id: string;
  /** Their line on the saved bill (owner only, once locked). */
  participantId?: string;
  name: string;
  colourIndex: number;
  isOwner: boolean;
  isPayer: boolean;
  isYou: boolean;
  /** A phone is using this name. */
  taken: boolean;
  done: boolean;
  saidPaid: boolean;
  paid: boolean;
  shareCents: number | null;
  fxShareCents: number | null;
}
export interface LinkPick {
  item: number;
  person: string;
  portion: Portion | null;
}
export interface LinkView {
  id?: string;
  billId?: string | null;
  state: 'open' | 'locked';
  rev: number;
  expiresAt: string;
  isOwner: boolean;
  splitMode: 'items' | 'even';
  receipt: {
    merchant: string | null;
    date: string | null;
    currency: string;
    totalCents: number;
    items: { name: string; qty: number; totalCents: number; printed?: string }[];
    /** The names are translations. */
    translated?: boolean;
    adjustments: Pick<
      Adjustment,
      'kind' | 'label' | 'amountCents' | 'ratePercent' | 'afterCharges' | 'credit'
    >[];
    treat?: Treat | null;
    fx: { currency: string; rate: number } | null;
  };
  people: LinkPerson[];
  picks: LinkPick[];
}
export interface OpenLink {
  id: string;
  billId: string | null;
  merchant: string | null;
  currency: string;
  totalCents: number;
  createdAt: string;
  friends: number;
  done: number;
}

export type PickMode = { mode: 'none' } | { mode: 'equal' } | { mode: 'part'; num: number; den: number };

export interface LinkShare {
  person: LinkPerson;
  cents: number;
  /** In the currency the group settles in, when the bill is converted. */
  fxCents: number | null;
  itemsCents: number;
  lines: { name: string; qty: number; cents: number; sharedBy: number; portion?: Portion }[];
  fees: { label: string; amountCents: number }[];
  /** A voucher of theirs, or a treat. Already in `cents`. */
  extras: ShareExtra[];
}
export interface LinkTotals {
  shares: LinkShare[];
  /** Items nobody has, or with a part left: what's still open of each. */
  open: { item: number; left: Portion; cents: number }[];
  takenCents: number;
}

/** Everyone's share right now, with the same maths the server uses when it locks the bill. */
export function linkTotals(v: LinkView): LinkTotals {
  const r = v.receipt;
  const ids = v.people.map((p) => p.id);
  const payerId = v.people.find((p) => p.isPayer)?.id;
  const even = v.splitMode === 'even';
  const split = splitBill({
    items: r.items.map((it, i) => {
      const picks = v.picks.filter((k) => k.item === i);
      return {
        name: it.name,
        totalCents: it.totalCents,
        assignees: picks.map((k) => k.person),
        portions: Object.fromEntries(picks.map((k) => [k.person, k.portion ?? undefined])),
      };
    }),
    adjustments: r.adjustments,
    totalCents: r.totalCents,
    even,
    participants: ids,
    payerId,
    treat: r.treat,
  });
  // Once locked, the saved bill has the last word.
  const cents = v.people.map((p, i) => p.shareCents ?? split.shares[i]!.shareCents);
  const taken = sum(cents);
  const fx =
    r.fx && v.people.some((p) => p.fxShareCents == null)
      ? convertShares(cents, taken, r.currency, r.fx.currency, r.fx.rate).shares
      : null;
  const itemsTotal = sum(r.items.map((i) => i.totalCents));
  return {
    shares: v.people.map((person, i) => {
      const s = split.shares[i]!;
      return {
        person,
        cents: cents[i]!,
        fxCents: person.fxShareCents ?? fx?.[i] ?? null,
        itemsCents: s.itemsCents,
        lines: even
          ? []
          : s.lines.map((l) => ({
              name: l.name ?? '',
              qty: r.items[l.itemIndex]?.qty ?? 1,
              cents: l.cents,
              sharedBy: l.sharedBy,
              ...(l.portion ? { portion: l.portion } : {}),
            })),
        fees: even
          ? []
          : shareOfFees(
              { itemsCents: s.itemsCents, adjustmentsCents: s.feesCents },
              itemsTotal,
              // A discount that was one person's isn't in everyone's fees.
              r.adjustments.filter((a) => !a.credit),
            ).filter((f) => f.amountCents !== 0),
        extras: s.extras,
      };
    }),
    open: even
      ? []
      : split.unassignedItemIndexes.flatMap((item) => {
          const left = openPortion(v.picks.filter((k) => k.item === item).map((k) => k.portion));
          return left
            ? [{ item, left, cents: Math.round((r.items[item]!.totalCents * left.num) / left.den) }]
            : [];
        }),
    takenCents: taken,
  };
}

/** Nothing to pay because the others are paying. */
export const isTreated = (s: Pick<LinkShare, 'extras' | 'cents'>) =>
  s.cents === 0 && s.extras.some((e) => e.kind === 'treated');

/** What a person owes, in the currency the group settles in. Less than 0 is shown as what they get back. */
export function owedText(v: LinkView, s: Pick<LinkShare, 'cents' | 'fxCents'>): string {
  return v.receipt.fx && s.fxCents != null
    ? formatMoney(Math.abs(s.fxCents), v.receipt.fx.currency)
    : formatMoney(Math.abs(s.cents), v.receipt.currency);
}

/** The view with one pick changed, shown at once while the server catches up. */
export function withPick(v: LinkView, person: string, item: number, p: PickMode): LinkView {
  const rest = v.picks.filter((k) => !(k.item === item && k.person === person));
  if (p.mode === 'none') return { ...v, picks: rest };
  return {
    ...v,
    picks: [...rest, { item, person, portion: p.mode === 'part' ? { num: p.num, den: p.den } : null }],
  };
}

/** "Mei", "Mei and Arif", "3 friends". */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.length} friends`;
}

// ---------------------------------------------------------------------------
// Kept on this phone only
// ---------------------------------------------------------------------------
const LINKS = 'zeno-links';
const PAY = 'zeno-pay-line';

function readLinks(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(LINKS) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}
/** The server keeps only a hash of the link, so this phone remembers it to show the QR and send it again. */
export function rememberLink(id: string, token: string): void {
  try {
    const all = Object.entries({ ...readLinks(), [id]: token }).slice(-40);
    localStorage.setItem(LINKS, JSON.stringify(Object.fromEntries(all)));
  } catch {
    /* storage off: the link still shows on this screen */
  }
}
export function linkToken(id: string | undefined): string | null {
  return (id && readLinks()[id]) || null;
}
export function joinUrl(token: string): string {
  return `${window.location.origin}/join#${token}`;
}

/** "PayNow me at…": typed by the payer, never sent to Zeno. */
export function readPayLine(): string {
  try {
    return localStorage.getItem(PAY) ?? '';
  } catch {
    return '';
  }
}
export function savePayLine(v: string): void {
  try {
    if (v.trim()) localStorage.setItem(PAY, v.trim().slice(0, PAY_LINE_MAX));
    else localStorage.removeItem(PAY);
  } catch {
    /* storage off */
  }
}
export const PAY_LINE_MAX = 80;

/** Signing out: links and the pay line belong to the person, not the phone. */
const LATER = 'zeno-join-later';
const LATER_MS = 60 * 60 * 1000;
/**
 * The bill a friend was opening when they went to create an account. The
 * confirmation email opens another tab, so this one waits on the phone rather
 * than in the tab: an hour at most, and gone once the bill opens.
 */
export function joinLater(token: string): void {
  try {
    localStorage.setItem(LATER, JSON.stringify({ token, until: Date.now() + LATER_MS }));
  } catch {
    /* storage off: they can open the link again */
  }
}
export function laterToken(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(LATER) ?? 'null') as {
      token?: unknown;
      until?: unknown;
    } | null;
    if (!v) return null;
    const left = Number(v.until) - Date.now();
    if (left > 0 && left <= LATER_MS && typeof v.token === 'string' && /^[A-Za-z0-9_-]{40,60}$/.test(v.token))
      return v.token;
    localStorage.removeItem(LATER);
  } catch {
    /* unreadable: nothing waiting */
  }
  return null;
}
export function forgetLater(): void {
  try {
    localStorage.removeItem(LATER);
  } catch {
    /* storage off */
  }
}

export function forgetLinks(): void {
  forgetLater();
  try {
    localStorage.removeItem(LINKS);
    localStorage.removeItem(PAY);
  } catch {
    /* storage off */
  }
}

// ---------------------------------------------------------------------------
// Messages the payer sends themselves
// ---------------------------------------------------------------------------
export function inviteText(merchant: string | null, payLine: string, url?: string): string {
  const pay = payLine.trim();
  return [
    `Tap what you had at ${merchant ?? 'our meal'}. No app needed.${url ? ` ${url}` : ''}`,
    ...(pay ? [pay] : []),
  ].join('\n\n');
}
export function reminderText(o: {
  name: string;
  merchant: string | null;
  /** Several bills in one message. */
  bills?: string[];
  /** Bills of theirs, where your share is taken off. */
  less?: string[];
  amount: string;
  payLine?: string;
  url?: string | null;
}): string {
  const pay = o.payLine?.trim();
  return [
    o.bills && o.bills.length + (o.less?.length ?? 0) > 1
      ? `Hi ${o.name}, it comes to ${o.amount} for ${listNames(o.bills)}${o.less?.length ? `, less what I owe you for ${listNames(o.less)}` : ''}.`
      : `Hi ${o.name}, your share${o.merchant ? ` at ${o.merchant}` : ''} is ${o.amount}.${o.url ? ` What you had: ${o.url}` : ''}`,
    `${pay ? `${pay.replace(/[.!]?$/, '.')} ` : ''}Thanks!`,
  ].join('\n\n');
}
/**
 * Opens WhatsApp or Telegram with the message ready; the person presses send.
 * `text` gets the link (or nothing) to put in: Telegram adds the link itself.
 */
export function openChat(
  app: 'whatsapp' | 'telegram',
  text: (url?: string) => string,
  url?: string | null,
): void {
  const to =
    app === 'whatsapp'
      ? `https://wa.me/?text=${encodeURIComponent(text(url ?? undefined))}`
      : `https://t.me/share/url?url=${encodeURIComponent(url ?? config.siteUrl)}&text=${encodeURIComponent(text())}`;
  window.open(to, '_blank', 'noopener,noreferrer');
}

// ---------------------------------------------------------------------------
// Keeping a screen up to date
// ---------------------------------------------------------------------------
const FAST = 3000;
const SLOW = 12_000;
const QUIET_AFTER = 3 * 60_000;

/**
 * Loads a link and keeps it fresh while the screen is open: every 3 seconds
 * while people are tapping, easing off when nothing happens, and not at all in
 * the background. An unchanged answer is a few bytes.
 */
export function useLinkView(fetchView: ((rev?: number) => Promise<LinkView | { unchanged: true }>) | null) {
  const [view, setView] = useState<LinkView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const rev = useRef<number | undefined>(undefined);
  // Taps in flight: an older poll must not undo what the finger just did.
  const busy = useRef(0);
  const seq = useRef(0);
  const changedAt = useRef(Date.now());

  const apply = useCallback((v: LinkView) => {
    if (rev.current !== v.rev) changedAt.current = Date.now();
    rev.current = v.rev;
    setView(v);
  }, []);

  const reload = useCallback(async () => {
    if (!fetchView) return;
    const at = seq.current;
    try {
      const r = await fetchView(rev.current);
      if (busy.current > 0 || at !== seq.current) return;
      if (!('unchanged' in r)) apply(r);
      setError((e) => (e === errorMessage('network') ? null : e));
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) setClosed(true);
      else if (rev.current === undefined)
        setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    }
  }, [fetchView, apply]);

  useEffect(() => {
    if (!fetchView) return;
    rev.current = undefined;
    setClosed(false);
    let timer = 0;
    let alive = true;
    const tick = async () => {
      if (document.visibilityState === 'visible') await reload();
      if (!alive) return;
      timer = window.setTimeout(tick, Date.now() - changedAt.current > QUIET_AFTER ? SLOW : FAST);
    };
    void tick();
    const wake = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [fetchView, reload]);

  /** Show `next` at once, run the request, then show what the server says. */
  const change = useCallback(
    async (next: ((v: LinkView) => LinkView) | null, run: () => Promise<LinkView>): Promise<boolean> => {
      setError(null);
      if (next) setView((v) => (v ? next(v) : v));
      busy.current += 1;
      const mine = ++seq.current;
      let ok = true;
      try {
        const v = await run();
        // A newer tap is on its way: its answer will include this one.
        if (mine === seq.current) apply(v);
      } catch (e) {
        ok = false;
        setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
        if (e instanceof ApiRequestError && e.status === 404 && e.code === 'link_closed') setClosed(true);
        rev.current = -1; // whatever was shown ahead of time may be wrong: take the server's version
      } finally {
        busy.current -= 1;
      }
      if (!ok && busy.current === 0) await reload();
      return ok;
    },
    [apply, reload],
  );

  return { view, error, closed, change, reload, setError };
}
