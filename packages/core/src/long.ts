import type { Cents } from './money';
import { toCents } from './money';
import { parseModelReceipt } from './parse';
import type { ParsedReceipt } from './receipt';
import { checkArithmetic, type ArithmeticResult } from './validate';

/**
 * A long receipt, read from several photos. Each photo gives a part; the parts
 * are put in order and joined here, and a line that is in two photos is counted
 * once. Nothing is stored along the way: the phone holds the parts.
 */

/** As many photos as one receipt can ever take. The admin portal can set fewer. */
export const MAX_PHOTOS = 4;
/** The most pictures one upload can ever hold; the admin setting is usually lower. */
export const MAX_UPLOAD_PICTURES = 10;

export interface PartItem {
  name: string;
  qty: number;
  total: string;
  promo: string | null;
}
export interface ReceiptPart {
  merchant: string | null;
  date: string | null;
  time: string | null;
  country: string | null;
  currency: string | null;
  items: PartItem[];
  subtotal: string | null;
  adjustments: { kind: string; label: string; amount: string; ratePercent: number | null }[];
  total: string | null;
  included: string[];
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);
  return s || null;
};
const rows = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .slice(0, max);

/** What one photo shows, kept to plain bounded text. Null when there isn't a single line with a price. */
export function readPart(raw: unknown): ReceiptPart | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  const currency = str(m.currency, 3)?.toUpperCase() ?? null;
  const cur = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'SGD';
  const items = rows(m.items, 200).flatMap((it): PartItem[] => {
    const name = str(it.name, 120);
    const total = str(it.total, 20);
    if (!name || !total || toCents(total, cur) == null) return [];
    const qty = Math.round(Number(it.qty ?? 1));
    return [{ name, qty: qty >= 1 && qty <= 999 ? qty : 1, total, promo: str(it.promo, 20) }];
  });
  if (items.length === 0) return null;
  const total = str(m.total, 20);
  return {
    merchant: str(m.merchant, 120),
    date: str(m.date, 40),
    time: str(m.time, 20),
    country: str(m.country, 2),
    currency: cur,
    items,
    subtotal: str(m.subtotal, 20),
    adjustments: rows(m.adjustments, 20).flatMap((a) => {
      const amount = str(a.amount, 20);
      const rate = Number(a.ratePercent);
      return amount
        ? [
            {
              kind: str(a.kind, 12) ?? 'other',
              label: str(a.label, 60) ?? 'Charge',
              amount,
              ratePercent: a.ratePercent != null && rate >= 0 && rate <= 100 ? rate : null,
            },
          ]
        : [];
    }),
    total: total && toCents(total, cur) != null ? total : null,
    included: (Array.isArray(m.included) ? m.included : [])
      .map(String)
      .filter((x) => x === 'tax' || x === 'service'),
  };
}

// ------------------------------------------------------------- lining up

const plain = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** How many letters differ, giving up past `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** The same printed line in two photos: same price, and a name that reads the same give or take a letter or two. */
function sameLine(a: PartItem, b: PartItem, cur: string): boolean {
  if (toCents(a.total, cur) !== toCents(b.total, cur)) return false;
  const [x, y] = [plain(a.name), plain(b.name)];
  if (x === y) return true;
  const short = Math.min(x.length, y.length);
  if (short >= 5 && (x.startsWith(y) || y.startsWith(x))) return true;
  const slack = Math.floor(short / 5);
  return slack > 0 && distance(x, y, slack) <= slack;
}

interface Overlap {
  /** Lines in both photos. */
  lines: number;
  /** A line cut through at the bottom of the first photo, or at the top of the next: its whole twin is used. */
  dropLast: boolean;
  dropFirst: boolean;
}
const NONE: Overlap = { lines: 0, dropLast: false, dropFirst: false };

/** Every way these two parts could overlap, the longest first. "No overlap" is always the last. */
function overlaps(a: PartItem[], b: PartItem[], cur: string): Overlap[] {
  const out: Overlap[] = [];
  for (const [dropLast, dropFirst] of [
    [false, false],
    [true, false],
    [false, true],
  ] as const) {
    const top = dropLast ? a.slice(0, -1) : a;
    const next = dropFirst ? b.slice(1) : b;
    for (let n = Math.min(top.length, next.length); n > 0; n--) {
      // One matching line is too little to call the line next to it a misread.
      if ((dropLast || dropFirst) && n < 2) break;
      if (top.slice(-n).every((it, i) => sameLine(it, next[i]!, cur)))
        out.push({ lines: n, dropLast, dropFirst });
    }
  }
  out.sort((x, y) => y.lines - x.lines);
  return [...out, NONE];
}

/** Two or more different lines in a row can't be a coincidence. */
function sure(a: PartItem[], o: Overlap): boolean {
  const tail = (o.dropLast ? a.slice(0, -1) : a).slice(-o.lines);
  return o.lines === 0 || new Set(tail.map((i) => plain(i.name))).size > 1;
}

function orders(n: number): number[][] {
  if (n <= 1) return [[...Array(n).keys()]];
  return orders(n - 1).flatMap((o) =>
    Array.from({ length: n }, (_, i) => [...o.slice(0, n - 1 - i), n - 1, ...o.slice(n - 1 - i)]),
  );
}

/** Which order the parts go in: the one where they share the most lines, else as they were taken. */
function inOrder(parts: readonly ReceiptPart[], cur: string): number[] {
  const taken = [...parts.keys()];
  if (parts.length < 2) return taken;
  const shared = (a: number, b: number) => {
    const o = overlaps(parts[a]!.items, parts[b]!.items, cur)[0]!;
    return sure(parts[a]!.items, o) ? o.lines : 0;
  };
  let best = { order: taken, score: -1 };
  for (const order of orders(parts.length)) {
    // The total is at the end, and the shop's name at the start.
    const total = order.findIndex((i) => parts[i]!.total != null);
    if (total >= 0 && total < order.length - 1 && parts[order[order.length - 1]!]!.total == null) continue;
    const score = order.slice(1).reduce((n, b, i) => n + shared(order[i]!, b), 0);
    const asTaken = order.every((v, i) => v === i);
    if (score > best.score || (score === best.score && asTaken)) best = { order, score };
  }
  return best.score > 0 ? best.order : taken;
}

// ------------------------------------------------------------- joining

export interface JoinQuestion {
  /** Pass it back in `answers`. */
  key: string;
  name: string;
  /** The last lines of one photo and the first of the next. */
  before: { name: string; cents: Cents }[];
  after: { name: string; cents: Cents }[];
  /** What the items come to if it's one, and if it's two. */
  onceCents: Cents;
  twiceCents: Cents;
}
export type JoinAnswers = Record<string, 'once' | 'twice'>;
export interface Joined {
  receipt: ParsedReceipt;
  check: ArithmeticResult;
  /** Lines that were in two photos. */
  repeated: number;
  /** The parts, top to bottom. */
  order: number[];
  /** Asked only when the printed total can't settle it. */
  question: JoinQuestion | null;
}

function merge(parts: readonly ReceiptPart[], picks: readonly Overlap[], cur: string) {
  let items = [...parts[0]!.items];
  parts.slice(1).forEach((p, i) => {
    const o = picks[i]!;
    if (o.dropLast) items = items.slice(0, -1);
    items.push(...p.items.slice(o.lines + (o.dropFirst ? 1 : 0)));
  });
  const first = <K extends keyof ReceiptPart>(k: K) => parts.find((p) => p[k] != null)?.[k] ?? null;
  const last = <K extends keyof ReceiptPart>(k: K) =>
    [...parts].reverse().find((p) => p[k] != null)?.[k] ?? null;
  const seen = new Set<string>();
  const adjustments = parts
    .flatMap((p) => p.adjustments)
    .filter((a) => {
      const k = `${a.kind}|${plain(a.label)}|${toCents(a.amount, cur) ?? a.amount}`;
      return seen.has(k) ? false : (seen.add(k), true);
    });
  return {
    merchant: first('merchant'),
    date: first('date') ?? null,
    time: first('time') ?? null,
    country: first('country'),
    currency: cur,
    items: items.slice(0, 200),
    subtotal: last('subtotal'),
    adjustments: adjustments.slice(0, 20),
    total: last('total'),
    included: [...new Set(parts.flatMap((p) => p.included))],
  };
}

const MAX_TRIES = 200;

/** One receipt from its parts. Null only when nothing in them can be used. */
export function joinParts(
  given: readonly ReceiptPart[],
  answers: JoinAnswers = {},
  opts: { now?: number } = {},
): Joined | null {
  if (given.length === 0) return null;
  // A part with no currency on it is read as SGD, so any other one is the real one.
  const cur = given.map((p) => p.currency).find((c) => c && c !== 'SGD') ?? 'SGD';
  const order = inOrder(given, cur);
  const parts = order.map((i) => given[i]!);
  const read = (picks: readonly Overlap[]) => {
    const r = parseModelReceipt(merge(parts, picks, cur), { ...opts, sumIfNoTotal: true });
    return r.ok ? { receipt: r.receipt, check: checkArithmetic(r.receipt) } : null;
  };
  const key = (i: number) => `${order[i]}-${order[i + 1]}`;
  const ways = parts.slice(1).map((p, i) => {
    const all = overlaps(parts[i]!.items, p.items, cur);
    const said = answers[key(i)];
    if (said) return said === 'once' ? [all.find((o) => o.lines === 1) ?? all[0]!] : [NONE];
    // A run of different lines settles itself; only then is there nothing to weigh up.
    return sure(parts[i]!.items, all[0]!) && all[0]!.lines > 0 ? [all[0]!] : all;
  });
  const usual = ways.map((w) => w[0]!);
  let picks = usual;
  let got = read(usual);
  const hasTotal = parts.some((p) => p.total != null);
  if (hasTotal && !got?.check.ok && ways.some((w) => w.length > 1)) {
    // The printed total knows how many there were.
    let tries: Overlap[][] = [[]];
    for (const w of ways) tries = tries.flatMap((t) => w.map((o) => [...t, o])).slice(0, MAX_TRIES);
    for (const t of tries) {
      const r = read(t);
      if (r?.check.ok) {
        picks = t;
        got = r;
        break;
      }
    }
  }
  if (!got) return null;
  const settled = hasTotal && got.check.ok;
  const unsure = settled ? -1 : picks.findIndex((o, i) => o.lines === 1 && ways[i]!.length > 1);
  let question: JoinQuestion | null = null;
  if (unsure >= 0) {
    const [a, b] = [parts[unsure]!.items, parts[unsure + 1]!.items];
    const two = read(picks.map((o, i) => (i === unsure ? NONE : o)));
    const show = (list: PartItem[]) => list.map((i) => ({ name: i.name, cents: toCents(i.total, cur) ?? 0 }));
    if (two)
      question = {
        key: key(unsure),
        name: b[0]!.name,
        before: show(a.slice(-3)),
        after: show(b.slice(0, 3)),
        onceCents: got.check.itemsTotalCents,
        twiceCents: two.check.itemsTotalCents,
      };
  }
  return { ...got, repeated: picks.reduce((n, o) => n + o.lines, 0), order, question };
}
