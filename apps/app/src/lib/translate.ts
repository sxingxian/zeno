import { receiptLanguage, type ParsedReceipt, type ReceiptLanguage, type TranslateTo } from '@zeno/core';
import { api } from './clients';

/** The names as the receipt prints them, whether or not they're translated now. */
const printedNames = (items: readonly { name: string; printed?: string }[]) =>
  items.map((i) => i.printed ?? i.name);

/** The receipt's language, when it's one worth offering to translate. */
export function languageOf(r: {
  items: readonly { name: string; printed?: string }[];
  currency: string;
}): ReceiptLanguage | null {
  return receiptLanguage(printedNames(r.items), r.currency);
}

/** Put the printed names back. */
export function asPrinted(r: ParsedReceipt): ParsedReceipt {
  if (!r.translation) return r;
  return {
    ...r,
    merchant: r.translation.merchant ?? r.merchant,
    items: r.items.map(({ printed, ...i }) => (printed ? { ...i, name: printed } : i)),
    translation: null,
  };
}

/** Every item name (and the shop's) in another language. Only the names are sent; prices stay as they are. */
export async function translateReceipt(shown: ParsedReceipt, to: TranslateTo): Promise<ParsedReceipt> {
  const r = asPrinted(shown);
  // An item still being typed has no name to translate.
  const at = r.items.flatMap((i, n) => (i.name.trim() ? [n] : []));
  const got = await api.post<{ merchant: string | null; names: string[] }>('/v1/translate', {
    to,
    merchant: r.merchant,
    names: at.map((n) => r.items[n]!.name.trim()),
  });
  return {
    ...r,
    merchant: got.merchant ?? r.merchant,
    items: r.items.map((i, n) => {
      const name = got.names[at.indexOf(n)];
      return name && name !== i.name ? { ...i, name, printed: i.name } : i;
    }),
    translation: { to, merchant: r.merchant },
  };
}
