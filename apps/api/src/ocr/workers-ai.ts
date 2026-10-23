import {
  checkArithmetic,
  parseModelReceipt,
  RECEIPT_JSON_SCHEMA,
  type ArithmeticResult,
  type ParsedReceipt,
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
  | { ok: true; receipt: ParsedReceipt; check: ArithmeticResult; model: string; latencyMs: number }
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

export interface OcrProvider {
  extract(image: Uint8Array, mime: SupportedMime): Promise<OcrOutcome>;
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

const SYSTEM = `You read photos of shop and restaurant receipts and return their contents as JSON.
Rules:
- Copy every purchased line: name, quantity and the line total exactly as printed. Do not invent lines.
- Amounts are decimal strings as printed, e.g. "13.50". Never calculate or round.
- Put discounts, service charge (e.g. "SVC CHG"), tax and rounding lines in "adjustments", not in "items".
  Discounts have a negative amount. Use kind: discount, service, tax, rounding or other.
- Every tax line is kind "tax", whatever it is called: GST, SST, VAT, HST, tax, sales tax, service tax, PPN, IVA,
  consumption tax. Put its percentage in ratePercent when printed. If the receipt only says how much tax is already
  included in the prices (e.g. "GST 9% incl."), leave that line out.
- "subtotal" is the printed subtotal before adjustments, or null if none is printed.
- "total" is the final amount paid.
- Dates as YYYY-MM-DD (receipts here are usually day-first), times as HH:MM (24-hour). Use null when unreadable.
- currency is the ISO code; use SGD when no currency is printed.
- Ignore payment card numbers, cashier names, loyalty numbers and any personal details.
Return only the JSON object.`;

type AiResult = { response?: unknown } | string | null | undefined;

/** Pull a JSON object out of a model response that may be an object, a string, or prose around JSON. */
export function extractJson(result: AiResult): unknown {
  const resp =
    typeof result === 'object' && result !== null && 'response' in result ? result.response : result;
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

/**
 * Some vision models reject JSON mode when an image is attached. Once that
 * happens, this Worker instance stops asking, which saves a full round trip
 * (often several seconds) on every later scan.
 */
const jsonModeRejected = new Set<string>();

export class WorkersAiOcr implements OcrProvider {
  constructor(
    private readonly env: Env,
    private readonly timeoutMs = 45_000,
  ) {}

  private run(model: string, input: Record<string, unknown>): Promise<AiResult> {
    // The Ai binding's types are model-specific; inputs are validated by the platform.
    const ai = this.env.AI as unknown as { run(m: string, i: Record<string, unknown>): Promise<AiResult> };
    return withTimeout(ai.run(model, input), this.timeoutMs);
  }

  async extract(image: Uint8Array, mime: SupportedMime): Promise<OcrOutcome> {
    const model = this.env.OCR_MODEL;
    const started = Date.now();
    const dataUrl = `data:${mime};base64,${toBase64(image)}`;
    const messages = [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Read this receipt and return the JSON.' },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ];

    let raw: unknown = null;
    try {
      if (jsonModeRejected.has(model)) {
        raw = extractJson(await this.run(model, { messages, max_tokens: 2048, temperature: 0 }));
      } else {
        try {
          raw = extractJson(
            await this.run(model, {
              messages,
              response_format: { type: 'json_schema', json_schema: RECEIPT_JSON_SCHEMA },
              max_tokens: 2048,
              temperature: 0,
            }),
          );
        } catch (e) {
          const kind = classifyAiError(e);
          // Only a refusal of JSON mode is worth retrying here; limits and timeouts are not.
          if (kind !== 'ai_unavailable') throw e;
          jsonModeRejected.add(model);
          raw = extractJson(await this.run(model, { messages, max_tokens: 2048, temperature: 0 }));
        }
      }

      let parsed = parseModelReceipt(raw);
      if (!parsed.ok) {
        // Second pass: transcribe as text with the vision model, structure with a text model in JSON mode.
        const transcript = await this.run(model, {
          messages: [
            {
              role: 'system',
              content: 'Transcribe the receipt text line by line, exactly as printed. No commentary.',
            },
            messages[1],
          ],
          max_tokens: 2048,
          temperature: 0,
        });
        const text =
          typeof transcript === 'object' && transcript && 'response' in transcript
            ? String(transcript.response ?? '')
            : String(transcript ?? '');
        if (text.trim().length > 0) {
          raw = extractJson(
            await this.run(this.env.OCR_STRUCTURE_MODEL, {
              messages: [
                { role: 'system', content: SYSTEM },
                { role: 'user', content: `Receipt text:\n${text.slice(0, 8000)}` },
              ],
              response_format: { type: 'json_schema', json_schema: RECEIPT_JSON_SCHEMA },
              max_tokens: 2048,
              temperature: 0,
            }),
          );
          parsed = parseModelReceipt(raw);
        }
      }
      const latencyMs = Date.now() - started;
      if (!parsed.ok) return { ok: false, reason: 'unreadable', model, latencyMs };
      return { ok: true, receipt: parsed.receipt, check: checkArithmetic(parsed.receipt), model, latencyMs };
    } catch (e) {
      const latencyMs = Date.now() - started;
      const detail = classifyAiError(e);
      // For Cloudflare logs: the model and the platform's error text only, never the image.
      console.error('ocr_failed', model, detail, String((e as Error)?.message ?? e).slice(0, 300));
      return { ok: false, reason: detail === 'timeout' ? 'timeout' : 'error', detail, model, latencyMs };
    }
  }
}
