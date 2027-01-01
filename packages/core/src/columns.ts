import type { ModelReceipt } from './parse';

/**
 * Pairing names with amounts, in code.
 *
 * Asked for whole rows, readers lose their place when the two columns don't line up (a tilted photo, or a
 * printer that puts the numbers a line above the names): a name is repeated or an amount moves, and every
 * row after it is one off. The amounts are all still there, so the sums fit and nothing shows it. Asked
 * for one column at a time they don't, because there is nothing to line up. So each column is read on its
 * own as well, and the rows are put together here.
 */
export interface ReceiptColumns {
  /** The item names, top to bottom (null: not read). */
  names: string[] | null;
  /** The line amounts as printed, top to bottom (null: not read). */
  amounts: string[] | null;
}

type Item = NonNullable<ModelReceipt['items']>[number];

/** A reader's answer for one column: a JSON array, perhaps with words around it. Null when it isn't one. */
export function readColumn(answer: unknown): string[] | null {
  let v = answer;
  if (typeof v === 'string') {
    const from = v.indexOf('[');
    const to = v.lastIndexOf(']');
    if (from < 0 || to <= from) return null;
    try {
      v = JSON.parse(v.slice(from, to + 1));
    } catch {
      return null;
    }
  }
  if (!Array.isArray(v) || v.length === 0 || v.length > 300) return null;
  const out = v.map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x).trim() : ''));
  return out.every((x) => x.length > 0) ? out : null;
}

const letters = (s: string) =>
  Array.from(
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ''),
  );

/** How alike two names are, 0 to 1, by the characters they share (readers differ by a character or two). */
function alike(a: string, b: string): number {
  const x = letters(a);
  const y = letters(b);
  if (!x.length || !y.length) return 0;
  const left = new Map<string, number>();
  for (const c of y) left.set(c, (left.get(c) ?? 0) + 1);
  let shared = 0;
  for (const c of x) {
    const n = left.get(c) ?? 0;
    if (n > 0) {
      shared += 1;
      left.set(c, n - 1);
    }
  }
  return (2 * shared) / (x.length + y.length);
}

const GAP = -0.1;
/** Two names with nothing in common in the same place: one of them misread, just better than a gap each. */
const UNLIKE = -0.15;

/**
 * The names column against the names in the rows: for each name in the column, the row name it is (or null
 * for one the rows left out). `moved` when a name was left out or repeated, so the rows after it are off.
 */
function lineUp(
  column: readonly string[],
  rows: readonly string[],
): { of: (number | null)[]; moved: boolean } {
  const n = column.length;
  const m = rows.length;
  const best = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) best[i]![0] = i * GAP;
  for (let j = 1; j <= m; j++) best[0]![j] = j * GAP;
  const pair = (i: number, j: number) => alike(column[i - 1]!, rows[j - 1]!) || UNLIKE;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      best[i]![j] = Math.max(
        best[i - 1]![j - 1]! + pair(i, j),
        best[i - 1]![j]! + GAP,
        best[i]![j - 1]! + GAP,
      );
  const of: (number | null)[] = new Array<number | null>(n).fill(null);
  let moved = false;
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && Math.abs(best[i]![j]! - (best[i - 1]![j - 1]! + pair(i, j))) < 1e-9) {
      of[i - 1] = j - 1;
      i -= 1;
      j -= 1;
    } else {
      moved = true;
      if (i > 0 && (j === 0 || Math.abs(best[i]![j]! - (best[i - 1]![j]! + GAP)) < 1e-9)) i -= 1;
      else j -= 1;
    }
  }
  return { of, moved };
}

/** An amount's digits, to tell whether two readings are the same one ("4.20", "$4.20", 4.2). */
const amountKey = (v: unknown) => {
  const s = String(v ?? '')
    .normalize('NFKC')
    .replace(/[^\d.,-]/g, '');
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? String(n) : s;
};
const isOff = (v: string) => /^\s*[-−–(]|[-−–]\s*$/.test(v);

/**
 * The receipt with each name on its own row of numbers, going by the columns read on their own. Null when
 * they agree with the rows already, or can't tell (the two columns aren't the same length as each other or
 * as the rows). The caller keeps the result only if it adds up.
 *
 * A name keeps the spelling from the rows where both readings have it; the quantity, price each and promo
 * go with their amount.
 */
export function pairColumns(raw: ModelReceipt, columns: ReceiptColumns): ModelReceipt | null {
  const items: Item[] = Array.isArray(raw.items) ? raw.items : [];
  if (items.length < 2) return null;
  // Promos printed in the amount column come off an item; they aren't rows.
  const printed = columns.amounts?.filter((a) => !isOff(a)) ?? null;
  const rows =
    columns.names && printed && columns.names.length === printed.length ? printed.length : items.length;
  const names = columns.names?.length === rows ? columns.names : null;
  const amounts = printed?.length === rows ? printed : null;
  if (!names && !amounts) return null;

  let changed = false;
  let numbers = items;
  if (
    amounts &&
    (amounts.length !== items.length || amounts.some((a, i) => amountKey(a) !== amountKey(items[i]!.total)))
  ) {
    changed = true;
    const left = [...items];
    numbers = amounts.map((a) => {
      const k = left.findIndex((it) => amountKey(it.total) === amountKey(a));
      return k < 0 ? { qty: 1, total: a } : left.splice(k, 1)[0]!;
    });
  }
  const said = items.map((it) => String(it.name ?? ''));
  let called = said;
  if (names) {
    const { of, moved } = lineUp(names, said);
    if (moved) {
      changed = true;
      called = names.map((name, i) => (of[i] == null ? name : said[of[i]!]!));
    }
  }
  if (!changed || called.length !== numbers.length) return null;
  return { ...raw, items: numbers.map((it, i) => ({ ...it, name: called[i]! })) };
}
