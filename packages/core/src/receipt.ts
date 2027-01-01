import { z } from 'zod';

/** Upper bounds keep a malicious or garbled OCR result from creating absurd rows. */
export const LIMITS = {
  maxItems: 200,
  maxAdjustments: 20,
  maxNameLength: 120,
  maxAmountCents: 100_000_000, // S$1,000,000
  maxQty: 999,
} as const;

const amount = z.number().int().min(-LIMITS.maxAmountCents).max(LIMITS.maxAmountCents);

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    // strip control characters that could break exports or logs
    // eslint-disable-next-line no-control-regex
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ''));

export const ReceiptItemSchema = z.object({
  name: text(LIMITS.maxNameLength).pipe(z.string().min(1)),
  qty: z.number().int().min(1).max(LIMITS.maxQty).default(1),
  /** Line total in cents (qty × unit price, after any line-level discount). */
  totalCents: amount,
  unitPriceCents: amount.nullable().optional(),
  /**
   * A promo or discount printed under this item ("Unit Promo 1.60-"), in
   * cents off. Already taken out of totalCents, so it only goes to whoever
   * had the item. Absent or 0 when there's none.
   */
  discountCents: z.number().int().min(0).max(LIMITS.maxAmountCents).optional(),
  /** The name as printed, when `name` is a translation of it. */
  printed: text(LIMITS.maxNameLength).optional(),
  /** OCR confidence 0–1 for this line, when the extractor provides one. */
  confidence: z.number().min(0).max(1).optional(),
});
export type ReceiptItem = z.infer<typeof ReceiptItemSchema>;

export const AdjustmentKind = z.enum(['discount', 'service', 'tax', 'rounding', 'other']);
export type AdjustmentKind = z.infer<typeof AdjustmentKind>;

/**
 * A voucher or card discount that belongs to one person rather than everyone.
 * People are counted from 0, in the order they're on the bill.
 */
export const CreditSchema = z.object({
  to: z.number().int().min(0).max(29),
  /**
   * When it's worth more than their share: 'back' pays them the rest, a list
   * shares it among those people. Absent = not asked yet (treated as 'back').
   */
  rest: z.union([z.literal('back'), z.array(z.number().int().min(0).max(29)).min(1).max(29)]).optional(),
});
export type Credit = z.infer<typeof CreditSchema>;

/** Someone's treat: `who` pays nothing, `by` share their cost equally (absent = everyone else). */
export const TreatSchema = z.object({
  who: z.array(z.number().int().min(0).max(29)).min(1).max(29),
  by: z.array(z.number().int().min(0).max(29)).min(1).max(29).optional(),
});
export type Treat = z.infer<typeof TreatSchema>;

export const AdjustmentSchema = z.object({
  kind: AdjustmentKind,
  label: text(60),
  /** Percentage as printed (10 for 10%), when known. */
  ratePercent: z.number().min(0).max(100).nullable().optional(),
  /** Signed amount in cents; discounts are negative. */
  amountCents: amount,
  /**
   * False when shown but not added to the bill (already in the prices, or
   * switched off on the Check screen). Absent = counted.
   */
  counted: z.boolean().optional(),
  /**
   * Not counted because it's already in the prices ("incl. GST"), as opposed
   * to switched off. Set on saved bills only; absent on older ones.
   */
  inPrices: z.boolean().optional(),
  /** A voucher taken off at the very end, so service charge and tax were on the full price. */
  afterCharges: z.boolean().optional(),
  /** Whose discount it was. Absent = everyone's. */
  credit: CreditSchema.nullable().optional(),
});
export type Adjustment = z.infer<typeof AdjustmentSchema>;

/** Languages item names can be translated to. */
export const TRANSLATE_TO = ['en', 'zh', 'ms'] as const;
export type TranslateTo = (typeof TRANSLATE_TO)[number];
/** Set while the names on a bill are translations (each item keeps its own printed name). */
export const TranslationSchema = z.object({
  to: z.enum(TRANSLATE_TO),
  /** The shop's name as printed. */
  merchant: text(120).nullable().optional(),
});
export type Translation = z.infer<typeof TranslationSchema>;

export const ParsedReceiptSchema = z.object({
  merchant: text(120).nullable(),
  /** ISO date (YYYY-MM-DD) printed on the receipt, if readable. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  time: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('SGD'),
  items: z.array(ReceiptItemSchema).min(1).max(LIMITS.maxItems),
  subtotalCents: amount.nullable(),
  adjustments: z.array(AdjustmentSchema).max(LIMITS.maxAdjustments).default([]),
  /** The amount being split: items plus the charges that are counted. */
  totalCents: amount,
  /** The total printed on the receipt, kept to check the reading against. */
  printedTotalCents: amount.nullable().optional(),
  translation: TranslationSchema.nullable().optional(),
  /** Charges the receipt says are already in the prices ("incl. GST"). */
  inclusive: z
    .array(z.enum(['service', 'tax']))
    .max(2)
    .optional(),
  /** Charges switched off: shown, not added (starts as `inclusive`). */
  notCounted: z
    .array(z.enum(['discount', 'service', 'tax', 'tip']))
    .max(4)
    .optional(),
});
export type ParsedReceipt = z.infer<typeof ParsedReceiptSchema>;

/**
 * JSON Schema handed to the vision model. Amounts are requested as decimal
 * strings because models are more reliable with printed text than with cents.
 */
export const RECEIPT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    merchant: { type: ['string', 'null'] },
    date: { type: ['string', 'null'], description: 'The date exactly as printed, not reordered' },
    country: { type: ['string', 'null'], description: "The shop's country, ISO 3166-1 alpha-2" },
    time: { type: ['string', 'null'], description: 'HH:MM, 24-hour' },
    currency: { type: 'string', description: 'ISO 4217 code, SGD if not printed' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: {
            type: 'string',
            description:
              'item name with the lines under it that say how it is made, in any language (e.g. "Teh Less Sugar Cold", "奶茶 少糖"); these never make it a discount',
          },
          qty: { type: 'number', description: 'as printed; a weight stays a decimal, e.g. 0.65' },
          total: { type: 'string', description: 'line total as printed, e.g. "13.50"' },
          unitPrice: { type: ['string', 'null'] },
          promo: {
            type: ['string', 'null'],
            description: 'promo or discount printed under this item, amount off, e.g. "1.60"',
          },
        },
        required: ['name', 'qty', 'total'],
      },
    },
    printedCount: {
      type: ['string', 'null'],
      description: 'count or total quantity printed under the items, as printed, e.g. "9.650" or "10"',
    },
    subtotal: { type: ['string', 'null'] },
    included: {
      type: 'array',
      description: 'what the prices already include, when the receipt says so',
      items: { type: 'string', enum: ['tax', 'service'] },
    },
    adjustments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['discount', 'service', 'tax', 'rounding', 'other'] },
          label: { type: 'string' },
          ratePercent: { type: ['number', 'null'] },
          amount: { type: 'string', description: 'signed; discounts negative' },
        },
        required: ['kind', 'label', 'amount'],
      },
    },
    total: { type: 'string' },
  },
  required: ['merchant', 'items', 'total'],
} as const;

/** What an item cost before its own promo, as printed on the receipt. */
export function itemPriceBeforePromo(it: Pick<ReceiptItem, 'totalCents' | 'discountCents'>): number {
  return it.totalCents + (it.discountCents ?? 0);
}

/** All the promos taken off single items (not the bill-wide discount). */
export function itemPromosCents(items: readonly Pick<ReceiptItem, 'discountCents'>[]): number {
  return items.reduce((n, it) => n + (it.discountCents ?? 0), 0);
}
