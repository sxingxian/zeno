import type { TranslateTo } from './receipt';

export const TRANSLATE_LABEL: Record<TranslateTo, { own: string; english: string }> = {
  en: { own: 'English', english: '' },
  zh: { own: '中文', english: 'Chinese' },
  ms: { own: 'Bahasa Melayu', english: 'Malay' },
};

/** Currencies of places whose receipts are mostly in another language written in our letters. */
const ELSEWHERE = new Set(
  'IDR VND EUR TRY PLN CZK HUF RON BGN SEK NOK DKK ISK CHF BRL MXN ARS CLP COP PEN UYU MAD TND'.split(' '),
);
const SCRIPTS: { name: string; code?: TranslateTo; test: RegExp }[] = [
  { name: 'Japanese', test: /[\p{Script=Hiragana}\p{Script=Katakana}]/u },
  { name: 'Korean', test: /\p{Script=Hangul}/u },
  { name: 'Thai', test: /\p{Script=Thai}/u },
  { name: 'Chinese', code: 'zh', test: /\p{Script=Han}/u },
  { name: 'Arabic', test: /\p{Script=Arabic}/u },
  { name: 'Hindi', test: /\p{Script=Devanagari}/u },
  { name: 'Tamil', test: /\p{Script=Tamil}/u },
  { name: 'Khmer', test: /\p{Script=Khmer}/u },
  { name: 'Lao', test: /\p{Script=Lao}/u },
  { name: 'Burmese', test: /\p{Script=Myanmar}/u },
  { name: 'Greek', test: /\p{Script=Greek}/u },
  { name: 'Hebrew', test: /\p{Script=Hebrew}/u },
  { name: 'Russian', test: /\p{Script=Cyrillic}/u },
];

export interface ReceiptLanguage {
  /** "Japanese", or null when it's only known that it isn't likely to be English. */
  name: string | null;
  /** When it's one of the languages names can be translated to. */
  code?: TranslateTo;
}

/**
 * What language the items are in, when it isn't one most people here read.
 * A line that also has an English name ("鸡饭 Chicken rice") counts as readable.
 */
export function receiptLanguage(names: readonly string[], currency: string): ReceiptLanguage | null {
  const list = names.map((n) => n.trim()).filter(Boolean);
  if (list.length === 0) return null;
  const foreign = list.filter(
    (n) => /\p{L}/u.test(n.replace(/\p{Script=Latin}/gu, '')) && !/\p{Script=Latin}{3}/u.test(n),
  );
  if (foreign.length * 2 >= list.length) {
    const all = foreign.join(' ');
    const found = SCRIPTS.find((x) => x.test.test(all));
    // A Japanese menu can be all kanji ("枝豆", "刺身"), which reads as Chinese on its own.
    const s = found?.code === 'zh' && currency === 'JPY' ? SCRIPTS[0] : found;
    return s ? { name: s.name, ...(s.code ? { code: s.code } : {}) } : { name: null };
  }
  return ELSEWHERE.has(currency) ? { name: null } : null;
}
