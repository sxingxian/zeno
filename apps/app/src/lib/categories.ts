import type { IconName } from '../components/Icon';

/** Bill categories: icon and tint, shared by Check (picker) and the lists (row tiles). */
export const CATEGORY_STYLE: Record<string, { icon: IconName; tint: string }> = {
  Dining: { icon: 'fork', tint: 'var(--t1)' },
  Groceries: { icon: 'basket', tint: 'var(--t3)' },
  Retail: { icon: 'bag', tint: 'var(--t5)' },
  Transport: { icon: 'car', tint: 'var(--t2)' },
  Travel: { icon: 'send', tint: 'var(--t7)' },
  Entertainment: { icon: 'tag', tint: 'var(--t4)' },
  Other: { icon: 'receipt', tint: 'var(--t6)' },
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
