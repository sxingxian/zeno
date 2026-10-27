/**
 * Terms of use, privacy policy and FAQ, as edited in the admin portal.
 *
 * Legal pages are written in a small, strict Markdown subset and turned into
 * HTML here, by one renderer shared by the landing site (build time), the
 * admin preview and the app. Nothing the editor types is ever passed through
 * as HTML: every character is escaped, and only the constructs below become
 * markup.
 *
 *   ## Section heading          ### Sub-heading
 *   ## Heading {#anchor}        (an id other pages can link to, e.g. /privacy#ads)
 *   Paragraph text, joined across lines until a blank line.
 *   - bullet item               1. numbered item
 *   **bold**                    [link text](https://… | mailto:… | /path | #anchor)
 */
import { z } from 'zod';

export const LEGAL_DOCS = ['terms', 'privacy'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
export const LEGAL_TITLE: Record<LegalDoc, string> = { terms: 'Terms of use', privacy: 'Privacy policy' };
export const LEGAL_PATH: Record<LegalDoc, string> = { terms: '/terms', privacy: '/privacy' };

/** Important changes need this much notice; less needs a written reason. */
export const MIN_NOTICE_DAYS = 14;
export const LEGAL_MAX_CHARS = 60_000;
export const SUMMARY_MAX_POINTS = 3;
export const SUMMARY_MAX_CHARS = 120;
export const FAQ_MAX_ITEMS = 20;
export const FAQ_Q_MAX = 120;
export const FAQ_A_MAX = 600;

/** small fix = typo or wording, no notice; material = an important change people are told about. */
export type LegalKind = 'initial' | 'minor' | 'material';

// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
const noControl = (s: string) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029]/.test(s);

export const LegalBodySchema = z
  .string()
  .max(LEGAL_MAX_CHARS)
  .refine((s) => s.trim().length > 0, 'empty')
  .refine(noControl, 'control_characters');

export const SummarySchema = z
  .array(
    z
      .string()
      .trim()
      .min(3)
      .max(SUMMARY_MAX_CHARS)
      .refine(noControl, 'control_characters')
      .refine((s) => !/[\r\n]/.test(s), 'one_line'),
  )
  .max(SUMMARY_MAX_POINTS);

export const FaqItemSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{6,24}$/),
  q: z.string().trim().min(3).max(FAQ_Q_MAX).refine(noControl, 'control_characters'),
  a: z.string().trim().min(3).max(FAQ_A_MAX).refine(noControl, 'control_characters'),
  /** Show "Read the privacy policy" under the answer. */
  privacyLink: z.boolean().default(false),
  visible: z.boolean().default(true),
});
export type FaqItem = z.infer<typeof FaqItemSchema>;

export const FaqItemsSchema = z
  .array(FaqItemSchema)
  .max(FAQ_MAX_ITEMS)
  .refine((items) => new Set(items.map((i) => i.id)).size === items.length, 'duplicate_id');

/**
 * The next version number. A small fix bumps the minor part (2 → 2.1 → 2.2);
 * an important change starts a new major version (2.1 → 3).
 */
export function nextVersion(latest: string | null, kind: 'minor' | 'material'): string {
  if (!latest) return '1';
  const [maj = 0, min = 0] = latest.split('.').map((n) => Number.parseInt(n, 10) || 0);
  return kind === 'material' ? String(maj + 1) : `${maj}.${min + 1}`;
}

/** Whole days from `from` until `to` (Singapore calendar days). */
export function noticeDays(effectiveAt: string | Date, from: Date = new Date()): number {
  const day = (d: Date) => {
    const [y, m, dd] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' })
      .format(d)
      .split('-')
      .map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, dd);
  };
  const to = typeof effectiveAt === 'string' ? new Date(effectiveAt) : effectiveAt;
  return Math.round((day(to) - day(from)) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Markdown subset
// ---------------------------------------------------------------------------

export type MdBlock =
  | { type: 'h2' | 'h3'; text: string; id: string | null }
  | { type: 'p'; text: string }
  | { type: 'ul' | 'ol'; items: string[] };

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);

const HEADING_ID = /\s*\{#([a-z0-9][a-z0-9-]{0,39})\}\s*$/;

/** Split Markdown into blocks. Never throws; anything unrecognised is a paragraph. */
export function parseMarkdown(md: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let para: string[] | null = null;
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null;
  const flush = () => {
    if (para) blocks.push({ type: 'p', text: para.join(' ') });
    if (list) blocks.push(list);
    para = null;
    list = null;
  };
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flush();
      const idm = h[2]!.match(HEADING_ID);
      const text = (idm ? h[2]!.slice(0, idm.index) : h[2]!).trim();
      // The page already has the h1; deeper levels are folded into h3.
      blocks.push({ type: h[1]!.length <= 2 ? 'h2' : 'h3', text, id: idm ? idm[1]! : null });
      continue;
    }
    const ul = line.match(/^[-*+]\s+(.*)$/);
    const ol = ul ? null : line.match(/^\d{1,3}[.)]\s+(.*)$/);
    if (ul || ol) {
      const type = ul ? 'ul' : 'ol';
      if (para || (list && list.type !== type)) flush();
      list ??= { type, items: [] };
      list.items.push((ul ?? ol)![1]!);
      continue;
    }
    if (list) {
      // A plain line straight after an item continues that item.
      list.items[list.items.length - 1] += ` ${line}`;
      continue;
    }
    (para ??= []).push(line);
  }
  flush();
  return blocks;
}

/** Links Zeno will render: https, mailto, a path on the same site, or an anchor. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^https:\/\/[^\s/?#]+\.[^\s/?#]+([/?#][^\s]*)?$/i.test(h)) return h;
  if (/^mailto:[^\s@/?#]+@[^\s@/?#]+\.[a-z]{2,}$/i.test(h)) return h;
  if (/^\/(?!\/)[A-Za-z0-9/_.~%-]*(#[A-Za-z0-9_-]+)?$/.test(h)) return h;
  if (/^#[A-Za-z0-9_-]{1,40}$/.test(h)) return h;
  return null;
}

const LINK = /\[([^\]\n]{1,200})\]\(([^()\s]{1,500})\)/g;

function emphasis(escaped: string): string {
  return escaped.replace(/\*\*(\S(?:[^*\n]*?\S)?)\*\*/g, '<strong>$1</strong>');
}

/** Inline text → HTML: escaped, with **bold** and safe links. */
export function renderInline(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    out += emphasis(escapeHtml(text.slice(last, m.index)));
    const href = safeHref(m[2]!);
    const label = emphasis(escapeHtml(m[1]!));
    if (href) {
      const external = href.startsWith('https://');
      out += `<a href="${escapeHtml(href)}"${external ? ' rel="noopener noreferrer"' : ''}>${label}</a>`;
    } else {
      out += escapeHtml(m[0]);
    }
    last = m.index! + m[0].length;
  }
  return out + emphasis(escapeHtml(text.slice(last)));
}

/** Inline Markdown → plain text (for emails, summaries and diffs). */
export function plainInline(text: string): string {
  return text.replace(LINK, '$1').replace(/\*\*(\S(?:[^*\n]*?\S)?)\*\*/g, '$1');
}

function renderBlock(b: MdBlock): string {
  switch (b.type) {
    case 'h2':
    case 'h3':
      return `<${b.type}${b.id ? ` id="${b.id}"` : ''}>${renderInline(b.text)}</${b.type}>`;
    case 'p':
      return `<p>${renderInline(b.text)}</p>`;
    default:
      return `<${b.type}>${b.items.map((i) => `<li>${renderInline(i)}</li>`).join('')}</${b.type}>`;
  }
}

/** Markdown → HTML. Safe to insert as-is: no input is ever passed through as markup. */
export function renderMarkdown(md: string): string {
  return parseMarkdown(md).map(renderBlock).join('\n');
}

/**
 * Problems an editor should fix before publishing. Rendering never fails, so
 * these are warnings about things that would otherwise show up as plain text.
 */
export function markdownProblems(md: string): string[] {
  const out: string[] = [];
  if (/<\/?[a-z][^>]*>/i.test(md)) out.push('HTML tags are shown as text. Use Markdown instead.');
  for (const m of md.matchAll(LINK)) {
    if (!safeHref(m[2]!)) out.push(`This link isn't allowed: ${m[2]}. Use https://, mailto:, or a /path.`);
  }
  if (/^#\s/m.test(md)) out.push('Use ## for headings. The page title is added for you.');
  const ids = [...md.matchAll(/\{#([a-z0-9-]+)\}/g)].map((m) => m[1]);
  if (new Set(ids).size !== ids.length) out.push('Two headings have the same {#anchor}.');
  return [...new Set(out)].slice(0, 10);
}

// ---------------------------------------------------------------------------
// Changes between two versions
// ---------------------------------------------------------------------------

type Flat = { kind: 'h2' | 'h3' | 'p' | 'ul' | 'ol'; text: string; id?: string | null };

function flatten(md: string): Flat[] {
  return parseMarkdown(md).flatMap((b): Flat[] => {
    if ('items' in b) return b.items.map((text) => ({ kind: b.type, text }));
    return [{ kind: b.type, text: b.text, id: 'id' in b ? b.id : null }];
  });
}

/** Longest common subsequence as a list of edit operations. */
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): ('=' | '-' | '+')[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = eq(a[i]!, b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const ops: ('=' | '-' | '+')[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!)) {
      ops.push('=');
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push('-');
      i++;
    } else {
      ops.push('+');
      j++;
    }
  }
  while (i++ < n) ops.push('-');
  while (j++ < m) ops.push('+');
  return ops;
}

function wordDiff(before: string, after: string): string {
  const words = (t: string) =>
    plainInline(t)
      .split(/(\s+|[.,;:!?()"])/)
      .filter(Boolean);
  const a = words(before);
  const b = words(after);
  // Very long paragraphs: show old and new whole rather than a slow word diff.
  if (a.length * b.length > 250_000)
    return `<del>${escapeHtml(plainInline(before))}</del> <ins>${escapeHtml(plainInline(after))}</ins>`;
  const ops = lcs(a, b, (x, y) => x === y);
  let i = 0;
  let j = 0;
  let out = '';
  const run: { op: '-' | '+' | null; text: string } = { op: null, text: '' };
  const close = () => {
    if (run.op === '-') out += `<del>${escapeHtml(run.text)}</del>`;
    else if (run.op === '+') out += `<ins>${escapeHtml(run.text)}</ins>`;
    run.op = null;
    run.text = '';
  };
  for (const op of ops) {
    if (op === '=') {
      close();
      out += escapeHtml(a[i++]!);
      j++;
      continue;
    }
    const word = op === '-' ? a[i++]! : b[j++]!;
    if (run.op !== op) close();
    run.op = op;
    run.text += word;
  }
  close();
  return out;
}

export interface ChangeStats {
  added: number;
  removed: number;
  changed: number;
}

/**
 * The new version as HTML, marked up against the old: added blocks in
 * <div class="md-added">, removed ones in <div class="md-removed">, and edited
 * paragraphs with <ins>/<del> words. Same escaping rules as renderMarkdown.
 */
export function diffMarkdown(oldMd: string, newMd: string): { html: string; stats: ChangeStats } {
  const a = flatten(oldMd);
  const b = flatten(newMd);
  const ops = lcs(a, b, (x, y) => x.kind === y.kind && x.text === y.text);
  const stats: ChangeStats = { added: 0, removed: 0, changed: 0 };
  const parts: { cls: '' | 'md-added' | 'md-removed' | 'md-changed'; block: Flat; html?: string }[] = [];
  let i = 0;
  let j = 0;
  let k = 0;
  while (k < ops.length) {
    if (ops[k] === '=') {
      parts.push({ cls: '', block: b[j]! });
      i++;
      j++;
      k++;
      continue;
    }
    // A run of edits: pair removed and added blocks of the same kind, in order,
    // so an edited paragraph shows once with its word changes.
    const removed: Flat[] = [];
    const added: Flat[] = [];
    for (; k < ops.length && ops[k] !== '='; k++) {
      if (ops[k] === '-') removed.push(a[i++]!);
      else added.push(b[j++]!);
    }
    const used = new Set<number>();
    const pairOf = added.map((blk) => {
      const r = removed.findIndex((x, idx) => !used.has(idx) && x.kind === blk.kind);
      if (r >= 0) used.add(r);
      return r;
    });
    removed.forEach((blk, idx) => {
      if (used.has(idx)) return;
      stats.removed++;
      parts.push({ cls: 'md-removed', block: blk });
    });
    added.forEach((blk, idx) => {
      const r = pairOf[idx]!;
      if (r >= 0) {
        stats.changed++;
        parts.push({ cls: 'md-changed', block: blk, html: wordDiff(removed[r]!.text, blk.text) });
      } else {
        stats.added++;
        parts.push({ cls: 'md-added', block: blk });
      }
    });
  }
  let html = '';
  let openList: 'ul' | 'ol' | null = null;
  for (const p of parts) {
    const { kind } = p.block;
    const isItem = kind === 'ul' || kind === 'ol';
    if (openList && openList !== kind) {
      html += `</${openList}>`;
      openList = null;
    }
    if (isItem && !openList) {
      html += `<${kind}>`;
      openList = kind;
    }
    const inner = p.html ?? renderInline(p.block.text);
    const cls = p.cls ? ` class="${p.cls}"` : '';
    if (isItem) html += `<li${cls}>${inner}</li>`;
    else if (kind === 'p') html += `<p${cls}>${inner}</p>`;
    else {
      const id = p.block.id && p.cls !== 'md-removed' ? ` id="${p.block.id}"` : '';
      html += `<${kind}${id}${cls}>${inner}</${kind}>`;
    }
  }
  if (openList) html += `</${openList}>`;
  return { html, stats };
}
