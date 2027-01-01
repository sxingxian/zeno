import {
  checkArithmetic,
  checkCount,
  formatMoney,
  pairColumns,
  parseModelReceipt,
  readColumn,
  readPart,
  RECEIPT_JSON_SCHEMA,
  type ArithmeticResult,
  type ItemCount,
  type ModelReceipt,
  type ParseOutcome,
  type ParsedReceipt,
  type ReceiptColumns,
  type ReceiptPart,
} from '@zeno/core';
import type { Env } from '../env';

/**
 * Receipt OCR with Cloudflare Workers AI.
 *
 * Privacy: the image is held in memory for this request only. It is never
 * written to storage or logs, and Workers AI does not keep inputs or use them
 * for training (https://developers.cloudflare.com/workers-ai/platform/privacy/).
 */

export type OcrOutcome =
  | {
      ok: true;
      receipt: ParsedReceipt;
      /** The sums, and the printed item count against the items read (readIssues). */
      check: ArithmeticResult;
      /** The count printed under the items and what was read, when printed (for the Check screen). */
      count?: ItemCount | null;
      model: string;
      latencyMs: number;
    }
  /** Part of a long receipt: lines with prices, and no total in the photo (or one of several photos). */
  | { ok: 'part'; part: ReceiptPart; model: string; latencyMs: number }
  | {
      ok: false;
      reason: 'unreadable' | 'timeout' | 'error';
      /** Why Workers AI failed, when it did (never contains image data). */
      detail?: AiFailure;
      model: string;
      latencyMs: number;
    };

export type AiFailure = 'timeout' | 'ai_daily_limit' | 'ai_busy' | 'ai_unavailable';

/**
 * Sort a Workers AI error into something actionable. Codes: 3036 daily free
 * allocation used up; 3040 / 3043 out of capacity; 5007 / 5016 / 5018 model not
 * available to this account (or needs a licence agreement); anything else is
 * treated as unavailable.
 */
export function classifyAiError(e: unknown): AiFailure {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === 'timeout') return 'timeout';
  if (/\b3036\b|daily free allocation|neurons/i.test(msg)) return 'ai_daily_limit';
  if (/\b(3040|3043)\b|capacity|overloaded|too many requests|rate limit/i.test(msg)) return 'ai_busy';
  return 'ai_unavailable';
}

/** What the reader is doing, for progress shown while a scan streams. */
export type OcrPhase = 'reading' | 'backup' | 'second_pass' | 'recheck';

export interface OcrHooks {
  onPhase?: (phase: OcrPhase) => void;
  /** Overrides the time budget for this scan (streamed scans can wait longer). */
  budgetMs?: number;
  /** The app can take the rest in more photos: a receipt that is cut off comes back as a part. */
  long?: boolean;
  /** One of the later photos of a long receipt. Always comes back as a part. */
  part?: boolean;
}

export interface OcrProvider {
  extract(image: Uint8Array, mime: SupportedMime, hooks?: OcrHooks): Promise<OcrOutcome>;
}

export type SupportedMime = 'image/jpeg' | 'image/png' | 'image/webp';

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

/** Identify the image by its magic bytes; the client-supplied type is not trusted. */
export function sniffImage(bytes: Uint8Array): SupportedMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  const riff = String.fromCharCode(...bytes.slice(0, 4));
  const webp = String.fromCharCode(...bytes.slice(8, 12));
  if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp';
  return null;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

const RULES = `Rules:
- Copy every purchased line: name, quantity and the line total exactly as printed. Do not invent lines.
- Copy each name character by character in its own script (Chinese, Japanese, Thai…): never swap in a similar-looking
  character or a different dish. Leave out line numbers like "(3)". A name may wrap onto the next line; the price on
  that line is still its price, and each numbered line has exactly one price.
- A line like "2 @ $8.00", "@ 8.00" or "2 x 8.00" under an item is that item's quantity and price each, not
  an item: give the item that quantity and its line total, and don't list the "@" line on its own.
- A promo or discount printed under one item ("Unit Promo 1.60-", "Disc -0.50", "Promo 1.00-") belongs to that
  item: keep the item's total as printed and give the amount off as the item's promo, without a minus. Never
  list it as an item or an adjustment of its own.
- Lines under an item that say how it is made or served (sweetness, ice, hot or cold, size, spice, add-ons) or what
  it includes (e.g. the soups of a hotpot base), in any language, e.g. "Less Sugar", "Cold", "No Ice", "Siu Dai", "少糖", "走冰", "甜度微糖", "Kurang Manis", "Sin hielo",
  "Moins sucré", "얼음 적게", are part of that item: add them to its name. They are never an item, discount or
  adjustment of their own. Words like "less", "no", "without", "少", "减", "走", "kurang" there describe the item,
  not money off: the item keeps its full printed price.
- A price may print a line below or above its item's name, beside a modifier line or the next item's name. Match
  each item to its own price: every item gets one price, and the prices add up to the printed subtotal. If the
  receipt prints an item count ("Item Qty: 5"), list that many by quantity.
- Many supermarket receipts print a barcode or product code on the line under an item's name, with that item's
  amount at the right of the barcode line (e.g. "4. CAM HUANG JING BAI 400G" then "8885014425887   2.45"). That
  amount belongs to the item above it. An item with no barcode line has its amount on its own line. Never move an
  amount up or down to a neighbouring item, and never give two items the same amount unless it is printed twice.
- The columns of numbers (price, quantity, amount) can sit half a line or a whole line above or below the names
  (the first row of numbers can even be level with the "品名" or "Description" heading). Pair them by order: the
  first row of numbers with the first name, the second with the second. There are exactly as many items as names
  printed: never repeat a name or leave one out to make the rows fit.
- A quantity can be a weight or a decimal ("0.65" kg of coriander at 1.00): give the quantity as printed (0.65,
  never 1), and the line total from the amount column, never the price column. Copy the count or total quantity
  printed under the items ("项:(9.650)", "Items: 10", "Qty 9.65") into "q": it must match the items listed (their
  quantities added up, or how many there are), so a row you skipped or moved shows up there.
- The photo can be tilted or taken at an angle, and the paper curled: follow each printed row across the slope
  to its numbers at the right, and keep the rows in the order printed. Every row of numbers is one item: never
  skip a row that repeats the one above (three rows of 0.40 are three items), and never make up a row.
- An item's promo is listed once, with the item: never repeat it in the adjustments. "Total Savings", "You saved",
  "共节省" only add up promos already listed, and payment lines (card, cash, NETS, PayNow, "Non-DBS/POSB Credit",
  信用卡, change) say how the bill was paid: leave both out.
- Chinese discounts give the share paid: "8折" / "八折" is 20% off, "85折" 15% off. That is a rate, never an amount:
  give the discount the money amount the receipt prints for the saving ("优惠金额 24.86", "Discount amount") and the
  rate as its percent (20). In Japanese "2割引" is 20% off.
- Amounts are decimal strings as printed, e.g. "13.50". Never calculate or round.
- Something is a discount only when the receipt shows money taken off: a minus sign, or a line that is just a
  discount word and an amount ("Discount", "Promo", "Voucher", "Less 2.00", "折扣", "優惠", "割引", "할인", "Diskon").
- Put discounts on the whole bill, service charge (e.g. "SVC CHG", "S/C"), tax, tips and rounding lines in the adjustments, never
  in the items. Discounts have a negative amount. Kinds: discount, service, tax, rounding or other (use other
  for a tip, with "Tip" in its label). Give the percentage when the line prints one (e.g. "SVC CHG 10%" → 10).
- Every tax line is kind "tax", whatever it is called: GST, SST, VAT, HST, tax, sales tax, service tax, PPN, IVA,
  consumption tax. Give its percentage when printed.
- If the receipt says its prices already include tax or service charge (e.g. "GST 9% incl.", "Total INCL. GST",
  "Prices are inclusive of GST and service charge", "nett prices"), still list any such line with its amount, and name
  what is included: tax, service, or both.
- A table under the total like "GST % · Exclude GST · GST Amt · Amount" shows the tax already inside the total:
  give its tax amount as a tax line and list "tax" as included. The amount before tax ("Exclude GST") is never the
  subtotal. When the amount before tax is the same as the total ("总额 $30.35", "税额 $2.51", "应收 $30.35"),
  the tax is inside the prices too: list it as included.
- The subtotal is the printed subtotal before adjustments, or null if none is printed.
- The total is the final amount paid.
- The date exactly as printed (e.g. "08/11/2026", "8 Nov 26", "2026-11-08"): never reorder or convert it. If it prints
  more than once, use the one with a four-digit year. Times as HH:MM (24-hour). Use null when unreadable.
- Country is the shop's country as a two-letter ISO code (SG, MY, US…), from its address, phone number, tax name or
  currency; null when the receipt doesn't show it.
- Currency is the ISO code; use SGD when no currency is printed.
- Ignore payment card numbers, cashier names, loyalty numbers and any personal details.`;

/**
 * Vision models answer in a compact shape: short keys and rows as arrays.
 * Writing the answer is most of a scan's time, and this is about half the
 * text of named fields, so scans finish sooner and time out less.
 */
const SYSTEM = `You read photos of shop and restaurant receipts and return their contents as compact JSON.
${RULES}
Answer with ONE line of minified JSON (no spaces, no line breaks) and nothing else, in this shape:
{"m":merchant,"d":"date as printed","t":"HH:MM","k":"SG","c":"SGD","i":[[name,qty,"total","promo"]],"s":"subtotal","a":[[kind,label,"amount",percent]],"x":[included],"T":"total","q":"count or total quantity printed under the items, as printed, or null"}
"promo" is the amount off printed under that item, or null when there is none.
"x" lists what the prices already include ("tax", "service"), or is [] when the receipt doesn't say.
Example: {"m":"Kopi Corner","d":"21/10/2026","t":"13:05","k":"SG","c":"SGD","i":[["Kopi C Siu Dai",2,"3.40",null],["Kaya toast",1,"2.80",null]],"s":"6.20","a":[["discount","Member 5%","-0.31",5],["service","SVC CHG 10%","0.59",10],["tax","GST 9%","0.58",9]],"x":[],"T":"7.06","q":null}
Example with prices that include GST: {"m":"Toast Box","d":"22-10-26","t":"08:10","k":"SG","c":"SGD","i":[["Kopi",1,"1.90",null]],"s":null,"a":[["tax","GST 9% incl.","0.16",9]],"x":["tax"],"T":"1.90","q":"1"}
Example with item promos: {"m":"7-Eleven","d":"26 Oct 2026","t":"10:55","k":"SG","c":"SGD","i":[["Iced coffee can",1,"2.60","1.60"],["Sour candy",1,"1.30","0.30"]],"s":null,"a":[["tax","GST AMT","0.16",null]],"x":["tax"],"T":"2.00","q":null}`;

/**
 * Sent only when the app can take a long receipt in parts, so an ordinary scan
 * asks exactly what it always has.
 */
const SYSTEM_LONG = `${SYSTEM}
A long receipt can run past the edge of the photo. When the final total isn't in the photo, give "T":null and add "z":1.
Never add the prices up yourself. Leave out a line that is cut through so its price can't be read.`;
const ASK_PART = `This photo is one part of a long receipt, continued from another photo. Return the JSON for what this photo shows,
every line from top to bottom. It may have no shop name, date or total: give null for what isn't there, and never guess it.`;

/**
 * One column at a time (see core columns.ts): readers that mix up rows on a tilted photo read a single
 * column right, because there is nothing to line up. Short answers, so they finish before the whole read.
 */
const NAMES_COLUMN = `You copy the item names from a receipt photo. Look only at the names, from the first item down to the line that ends the items, and ignore every price. Give one entry per item bought, exactly as printed, top to bottom. A name printed several times is listed exactly that many times. Leave out column headings (品名, Description), line numbers, barcodes, promo lines and options under an item, and everything from the totals down. Answer with one minified JSON array of strings and nothing else.`;
const AMOUNTS_COLUMN = `You copy the line amounts from a receipt photo. Look only at the amount column (Amount, 金额, 금액: usually the rightmost), from the first row of numbers down to the line that ends the items, and ignore the names. Give one entry per row, exactly as printed, top to bottom. An amount printed several times in a row is listed exactly that many times. Leave out the price and quantity columns, amounts with a minus, and everything from the totals down. Answer with one minified JSON array of strings and nothing else.`;

/** The named-field shape, for the text model's JSON mode (second pass). */
const SYSTEM_FULL = `You read receipt text and return its contents as JSON.
${RULES}
Return only the JSON object.`;

/**
 * Turn the compact answer back into the named-field shape parseModelReceipt
 * reads. An answer already in the named shape passes through unchanged.
 */
export function expandCompact(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const o = raw as Record<string, unknown>;
  if (!('i' in o) && !('T' in o) && !('m' in o)) return raw;
  const rows = (v: unknown) => (Array.isArray(v) ? v.filter((r): r is unknown[] => Array.isArray(r)) : []);
  return {
    merchant: o.m ?? null,
    date: o.d ?? null,
    time: o.t ?? null,
    country: o.k ?? null,
    currency: o.c ?? null,
    items: rows(o.i).map(([name, qty, total, promo]) => ({ name, qty, total, promo: promo ?? null })),
    subtotal: o.s ?? null,
    adjustments: rows(o.a).map(([kind, label, amount, ratePercent]) => ({
      kind,
      label,
      amount,
      ratePercent: ratePercent ?? null,
    })),
    total: o.T ?? null,
    included: Array.isArray(o.x) ? o.x : null,
    // Told to, the reader leaves out a total that isn't in the photo, but it can forget to add "z". No total and
    // nothing else from the foot of a receipt (subtotal, charges, tax, item count) says the same.
    ...(o.z || (o.T === null && o.s == null && o.q == null && rows(o.a).length === 0) ? { cut: true } : {}),
    printedCount: typeof o.q === 'string' || typeof o.q === 'number' ? o.q : null,
  };
}

/**
 * What's wrong with a read: sums that don't add up, and the item count printed under the items that
 * doesn't match (an amount moved to another name keeps the sums right; the count still shows it).
 */
export function readIssues(p: Extract<ParseOutcome, { ok: true }>) {
  const c = checkArithmetic(p.receipt);
  const count = checkCount(p.count);
  return count ? [...c.issues, count] : c.issues;
}

type AiResult = { response?: unknown; answer?: unknown } | string | null | undefined;

/**
 * Moondream on Workers AI takes a single question about one image
 * ({ task, image, question }) and answers in `answer`, not chat messages.
 */
export function isQueryModel(model: string): boolean {
  return /moondream/i.test(model);
}

type ChatMessage = {
  role: string;
  content: string | { type: string; text?: string; image_url?: { url: string } }[];
};

/** The model's input: chat messages for chat models, one question for query models. */
export function inputFor(model: string, messages: ChatMessage[]): Record<string, unknown> {
  if (!isQueryModel(model)) return { messages, max_tokens: 2048, temperature: 0 };
  const text: string[] = [];
  let image: string | undefined;
  for (const m of messages) {
    if (typeof m.content === 'string') text.push(m.content);
    else
      for (const part of m.content) {
        if (part.type === 'text' && part.text) text.push(part.text);
        if (part.type === 'image_url' && part.image_url) image = part.image_url.url;
      }
  }
  return {
    task: 'query',
    image,
    question: text.join('\n\n'),
    reasoning: false,
    max_tokens: 2048,
    temperature: 0,
  };
}

/** Pull a JSON object out of a model response that may be an object, a string, or prose around JSON. */
export function extractJson(result: AiResult): unknown {
  const resp =
    typeof result === 'object' && result !== null && 'response' in result
      ? result.response
      : typeof result === 'object' && result !== null && 'answer' in result
        ? result.answer
        : result;
  if (resp && typeof resp === 'object') return resp;
  if (typeof resp !== 'string') return null;
  const text = resp.trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (ms <= 0) {
      reject(new Error('timeout'));
      return;
    }
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function responseText(result: AiResult): string {
  if (typeof result === 'object' && result && 'response' in result) return String(result.response ?? '');
  if (typeof result === 'object' && result && 'answer' in result) return String(result.answer ?? '');
  return String(result ?? '');
}

type Parsed = ReturnType<typeof parseModelReceipt>;
interface Attempt {
  model: string;
  parsed: Parsed | null;
  /** What the photo shows, when it may be one of several. */
  part: ReceiptPart | null;
  /** The reader says the receipt runs past the photo. */
  cut: boolean;
  error: unknown;
}

export interface OcrTiming {
  /** Longest a whole scan may take, all attempts included. */
  budgetMs: number;
  /** Start the fallback model when the main one hasn't answered by then. */
  hedgeAfterMs: number;
  /** Only try the slower transcribe-then-structure pass with at least this much time left. */
  secondPassMinMs: number;
  /** Least time left to read a receipt that doesn't add up again. */
  recheckMinMs: number;
  /** How long a finished read waits for the columns read next to it (usually done first). 0 turns them off. */
  columnsWaitMs: number;
}

const DEFAULT_TIMING: OcrTiming = {
  budgetMs: 50_000,
  hedgeAfterMs: 8_000,
  secondPassMinMs: 15_000,
  recheckMinMs: 10_000,
  columnsWaitMs: 4_000,
};

/**
 * Reads a receipt within a fixed time budget:
 * 1. The main vision model (OCR_MODEL) reads the photo straight to JSON.
 * 2. If it hasn't answered after a few seconds, or fails, a second vision
 *    model (OCR_FALLBACK_MODEL) reads the same photo in parallel; the first
 *    valid receipt wins. Slow scans cost a little extra; normal ones don't.
 * 3. If neither returns usable JSON and time is left, the text is transcribed
 *    and structured by a text model in JSON mode.
 * JSON mode is not used for the vision calls: constrained decoding with an
 * image attached is markedly slower on Workers AI, and the reply is validated
 * by parseModelReceipt either way.
 */
export class WorkersAiOcr implements OcrProvider {
  private readonly timing: OcrTiming;

  constructor(
    private readonly env: Env,
    timing: Partial<OcrTiming> = {},
  ) {
    this.timing = { ...DEFAULT_TIMING, ...timing };
  }

  private run(model: string, input: Record<string, unknown>, ms: number): Promise<AiResult> {
    // The Ai binding's types are model-specific; inputs are validated by the platform.
    const ai = this.env.AI as unknown as { run(m: string, i: Record<string, unknown>): Promise<AiResult> };
    return withTimeout(
      Promise.resolve().then(() => ai.run(model, input)),
      ms,
    );
  }

  private read(model: string, messages: unknown[], deadline: number): Promise<Attempt> {
    return this.run(model, inputFor(model, messages as ChatMessage[]), deadline - Date.now()).then(
      async (r) => {
        const raw = expandCompact(extractJson(r));
        const part = readPart(raw);
        return {
          model,
          parsed: await this.paired(raw),
          part,
          cut: !!part && part.total == null && !!(raw as { cut?: boolean }).cut,
          error: null,
        };
      },
      (error: unknown) => ({ model, parsed: null, part: null, cut: false, error }),
    );
  }

  /** The names and the amounts of this photo, each read on its own, started with the first read. */
  private columns: Promise<ReceiptColumns> | null = null;

  private readColumns(url: string, ms: number): Promise<ReceiptColumns> {
    const one = (system: string) =>
      this.run(
        this.env.OCR_MODEL,
        {
          messages: [
            { role: 'system', content: system },
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Read this receipt.' },
                { type: 'image_url', image_url: { url } },
              ],
            },
          ],
          max_tokens: 1024,
          temperature: 0,
        },
        ms,
      ).then(
        (r) => readColumn(typeof r === 'object' && r !== null && 'response' in r ? r.response : r),
        // Only a second look: without it the read stands as it is.
        () => null,
      );
    return Promise.all([one(NAMES_COLUMN), one(AMOUNTS_COLUMN)]).then(([names, amounts]) => ({
      names,
      amounts,
    }));
  }

  /**
   * A reader's answer as a receipt, each name on its own row of numbers. Readers asked for whole rows mix
   * them up when the photo is tilted or the columns are printed a line apart, and the sums still fit; the
   * columns read on their own say which name goes with which amount. Kept only when the result adds
   * up, and never with more or fewer items than a read that had nothing wrong either.
   */
  private async paired(raw: unknown): Promise<Parsed> {
    const parsed = parseModelReceipt(raw);
    if (!parsed.ok || !this.columns) return parsed;
    const columns = await withTimeout(this.columns, this.timing.columnsWaitMs).catch(() => null);
    const better = columns && pairColumns(raw as ModelReceipt, columns);
    if (!better) return parsed;
    const redone = parseModelReceipt(better);
    if (!redone.ok || !checkArithmetic(redone.receipt).ok) return parsed;
    if (readIssues(redone).length > readIssues(parsed).length) return parsed;
    if (!readIssues(parsed).length && redone.receipt.items.length !== parsed.receipt.items.length)
      return parsed;
    return redone;
  }

  /** Main model, hedged by the fallback model; resolves with the first valid read, else the most useful failure. */
  private race(
    messages: unknown[],
    deadline: number,
    onPhase?: (p: OcrPhase) => void,
    enough: (a: Attempt) => boolean = (a) => !!a.parsed?.ok,
  ): Promise<Attempt> {
    const primary = this.env.OCR_MODEL;
    const fallback = (this.env.OCR_FALLBACK_MODEL ?? '').trim();
    const hedge = fallback && fallback !== primary ? fallback : null;
    return new Promise<Attempt>((resolve) => {
      const outcomes: Attempt[] = [];
      let pending = 0;
      let done = false;
      let hedged = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (a: Attempt) => {
        done = true;
        if (timer) clearTimeout(timer);
        resolve(a);
      };
      const launch = (model: string) => {
        pending += 1;
        void this.read(model, messages, deadline).then((a) => {
          pending -= 1;
          outcomes.push(a);
          if (done) return;
          if (enough(a)) return finish(a);
          // The daily allowance is per account: another model would fail the same way.
          if (a.error && a.model === hedge) {
            // For Cloudflare logs: a backup model that can't take this input shows up here.
            console.error(
              'ocr_backup_failed',
              a.model,
              String((a.error as Error)?.message ?? a.error).slice(0, 200),
            );
          }
          if (hedge && !hedged && !(a.error && classifyAiError(a.error) === 'ai_daily_limit')) {
            hedged = true;
            if (timer) clearTimeout(timer);
            onPhase?.('backup');
            launch(hedge);
            return;
          }
          if (pending === 0) {
            // Prefer a model that answered (unreadable) over one that errored; else the main model's error.
            finish(outcomes.find((o) => o.parsed) ?? outcomes.find((o) => o.model === primary) ?? a);
          }
        });
      };
      launch(primary);
      if (hedge) {
        timer = setTimeout(() => {
          if (!done && !hedged) {
            hedged = true;
            onPhase?.('backup');
            launch(hedge);
          }
        }, this.timing.hedgeAfterMs);
      }
    });
  }

  /** Transcribe the photo line by line, then structure the text with the text model. */
  private async transcribeAndStructure(
    model: string,
    photo: ChatMessage,
    deadline: number,
  ): Promise<Parsed | null> {
    const transcript = responseText(
      await this.run(
        model,
        inputFor(model, [
          {
            role: 'system',
            content: 'Transcribe the receipt text line by line, exactly as printed. No commentary.',
          },
          photo,
        ]),
        deadline - Date.now(),
      ),
    );
    if (transcript.trim().length === 0) return null;
    return parseModelReceipt(
      extractJson(
        await this.run(
          this.env.OCR_STRUCTURE_MODEL,
          {
            messages: [
              { role: 'system', content: SYSTEM_FULL },
              { role: 'user', content: `Receipt text:\n${transcript.slice(0, 8000)}` },
            ],
            response_format: { type: 'json_schema', json_schema: RECEIPT_JSON_SCHEMA },
            max_tokens: 2048,
            temperature: 0,
          },
          deadline - Date.now(),
        ),
      ),
    );
  }

  /**
   * A read that doesn't add up (the items and charges don't come to the printed total) is read again
   * before anyone sees it: the same model told what doesn't add up, then the other model, then the text
   * line by line. The first read that adds up wins; if none does, the one closest to adding up. Reads
   * that add up first time take no extra time. (A misread is usually one price moved to the next item
   * on a long receipt; reading again, with the sums in hand, fixes it.)
   */
  private async recheck(
    first: { model: string; parsed: Extract<Parsed, { ok: true }> },
    messages: ChatMessage[],
    photo: ChatMessage,
    deadline: number,
    onPhase?: (p: OcrPhase) => void,
  ): Promise<{ model: string; parsed: Extract<Parsed, { ok: true }> }> {
    const reads = [first];
    const score = (p: Extract<Parsed, { ok: true }>) => {
      const issues = readIssues(p);
      return {
        ok: issues.length === 0,
        issues: issues.length,
        off: issues.reduce((n, i) => n + Math.abs(i.expectedCents - i.actualCents), 0),
      };
    };
    const left = () => deadline - Date.now();
    const keep = (model: string, parsed: Parsed | null) => {
      if (!parsed?.ok) return false;
      reads.push({ model, parsed });
      return score(parsed).ok;
    };
    const primary = this.env.OCR_MODEL;
    const backup = (this.env.OCR_FALLBACK_MODEL ?? '').trim();
    const other = first.model === primary ? backup : primary;
    try {
      // 1. The same model, shown its answer and what doesn't add up.
      if (left() >= this.timing.recheckMinMs && !isQueryModel(first.model)) {
        onPhase?.('recheck');
        const issues = readIssues(first.parsed);
        const cur = first.parsed.receipt.currency;
        const feedback = [
          'That reading does not match the receipt:',
          ...issues.slice(0, 4).map((i) => `- ${i.message}`),
          `The receipt's total is ${formatMoney(first.parsed.receipt.totalCents, cur)}.`,
          'Read every item again from the photo, one printed row at a time, following each row across even if the photo is tilted: an amount printed on the barcode line under a name belongs to that item, no amount moves to the next item, rows that repeat (0.40, 0.40, 0.40) are separate items, and a weight stays a decimal quantity.',
          'Item promos stay with their items; a "Total Saving" line only repeats them. Return the whole JSON again.',
        ].join('\n');
        const again = await this.read(
          first.model,
          [
            ...messages,
            { role: 'assistant', content: JSON.stringify(first.parsed.receipt) },
            { role: 'user', content: feedback },
          ],
          deadline,
        );
        if (keep(first.model, again.parsed)) return reads[reads.length - 1]!;
      }
      // 2. The other model, fresh.
      if (other && other !== first.model && left() >= this.timing.recheckMinMs) {
        onPhase?.('recheck');
        const a = await this.read(other, messages, deadline);
        if (keep(other, a.parsed)) return reads[reads.length - 1]!;
      }
      // 3. Line by line, then structured.
      if (left() >= this.timing.secondPassMinMs) {
        onPhase?.('second_pass');
        const p = await this.transcribeAndStructure(first.model, photo, deadline);
        if (keep(first.model, p)) return reads[reads.length - 1]!;
      }
    } catch (e) {
      console.error('ocr_recheck_failed', String((e as Error)?.message ?? e).slice(0, 200));
    }
    // None adds up: the one closest to it (fewest issues, then the smallest gap), the first on a tie.
    return reads
      .map((r, i) => ({ r, i, s: score(r.parsed) }))
      .sort((a, b) => a.s.issues - b.s.issues || a.s.off - b.s.off || a.i - b.i)[0]!.r;
  }

  async extract(image: Uint8Array, mime: SupportedMime, hooks: OcrHooks = {}): Promise<OcrOutcome> {
    const started = Date.now();
    const deadline = started + (hooks.budgetMs ?? this.timing.budgetMs);
    hooks.onPhase?.('reading');
    const dataUrl = `data:${mime};base64,${toBase64(image)}`;
    const photo = {
      role: 'user',
      content: [
        { type: 'text', text: 'Read this receipt and return the JSON.' },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    };
    const long = !!(hooks.long || hooks.part);
    if (hooks.part) photo.content[0]!.text = ASK_PART;
    const messages = [{ role: 'system', content: long ? SYSTEM_LONG : SYSTEM }, photo];
    // Not for a later part of a long receipt: it has no total to check the pairing against.
    this.columns =
      this.timing.columnsWaitMs > 0 && !hooks.part && !isQueryModel(this.env.OCR_MODEL)
        ? this.readColumns(dataUrl, deadline - Date.now())
        : null;

    let model = this.env.OCR_MODEL;
    try {
      if (hooks.part) {
        // One reading: whether it all adds up is only known once the parts are joined.
        const a = await this.race(messages, deadline, hooks.onPhase, (x) => x.part != null);
        model = a.model;
        if (a.error != null && !a.part) throw a.error;
        const latencyMs = Date.now() - started;
        return a.part
          ? { ok: 'part', part: a.part, model, latencyMs }
          : { ok: false, reason: 'unreadable', model, latencyMs };
      }
      const first = await this.race(
        messages,
        deadline,
        hooks.onPhase,
        (x) => !!x.parsed?.ok || (long && x.cut),
      );
      model = first.model;
      // Cut off: nothing to read again until the rest is photographed.
      if (long && !first.parsed?.ok && first.cut && first.part)
        return { ok: 'part', part: first.part, model, latencyMs: Date.now() - started };
      let parsed = first.parsed;
      // Both readers saw lines and no total: another pass over the same photo won't find one.
      const noTotal = long && !!first.part && first.part.total == null;
      if (
        !parsed?.ok &&
        !noTotal &&
        first.error == null &&
        deadline - Date.now() >= this.timing.secondPassMinMs
      ) {
        // A model answered but not with a usable receipt: transcribe, then structure with a text model.
        hooks.onPhase?.('second_pass');
        parsed = (await this.transcribeAndStructure(model, photo as ChatMessage, deadline)) ?? parsed;
      }
      // A usable read that doesn't add up, or whose items don't match the count printed under them:
      // read again before showing it.
      if (parsed?.ok && readIssues(parsed).length) {
        const best = await this.recheck(
          { model, parsed },
          messages as ChatMessage[],
          photo as ChatMessage,
          deadline,
          hooks.onPhase,
        );
        model = best.model;
        parsed = best.parsed;
      }
      const latencyMs = Date.now() - started;
      if (parsed?.ok) {
        const issues = readIssues(parsed);
        return {
          ok: true,
          receipt: parsed.receipt,
          check: { ...checkArithmetic(parsed.receipt), ok: issues.length === 0, issues },
          count: parsed.count ?? null,
          model,
          latencyMs,
        };
      }
      // Every line was read but never a total: the person can add the rest, or carry on without it.
      if (noTotal) return { ok: 'part', part: first.part!, model, latencyMs };
      if (first.error != null && !parsed) throw first.error;
      return { ok: false, reason: 'unreadable', model, latencyMs };
    } catch (e) {
      const latencyMs = Date.now() - started;
      const detail = classifyAiError(e);
      // For Cloudflare logs: the model and the platform's error text only, never the image.
      console.error('ocr_failed', model, detail, latencyMs, String((e as Error)?.message ?? e).slice(0, 300));
      return { ok: false, reason: detail === 'timeout' ? 'timeout' : 'error', detail, model, latencyMs };
    }
  }
}
