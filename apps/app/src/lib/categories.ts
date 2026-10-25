import type { IconName } from '../components/Icon';

/** Bill categories: icon and tint, shared by Check (picker) and History (row tiles). */
export const CATEGORY_STYLE: Record<string, { icon: IconName; tint: string }> = {
  Dining: { icon: 'fork', tint: 'var(--z-p1-tint)' },
  Groceries: { icon: 'basket', tint: 'var(--z-p3-tint)' },
  Retail: { icon: 'bag', tint: 'var(--z-p5-tint)' },
  Transport: { icon: 'car', tint: 'var(--z-p2-tint)' },
  Travel: { icon: 'send', tint: 'var(--z-p7-tint)' },
  Entertainment: { icon: 'tag', tint: 'var(--z-p4-tint)' },
  Other: { icon: 'receipt', tint: 'var(--z-p6-tint)' },
};
export const OTHER_STYLE = CATEGORY_STYLE.Other!;
export function categoryStyle(c: string | null | undefined) {
  return (c && CATEGORY_STYLE[c]) || OTHER_STYLE;
}

/** What a category is called on screen: stored as "Entertainment", shown as "Fun". */
const CATEGORY_LABEL: Record<string, string> = { Entertainment: 'Fun' };
export function categoryLabel(c: string | null | undefined): string {
  return c ? (CATEGORY_LABEL[c] ?? c) : '';
}

/** Search text for a category: both what's shown and what's stored, so "fun" and "entertainment" both match. */
export function categorySearchText(c: string | null | undefined): string {
  return c ? `${categoryLabel(c)} ${c}`.toLowerCase() : '';
}
