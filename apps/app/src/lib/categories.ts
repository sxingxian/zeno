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
