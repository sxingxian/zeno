import { Hono } from 'hono';
import { z } from 'zod';
import { itemKey, KINDS_OF_ITEM, type KindRule, type SpendBill } from '@zeno/core';
import type { AppEnv, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { ApiError, badRequest, notFound, parseJson, parseQuery } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { resolveTier } from '../lib/tier';

/**
 * What was really yours, by month. The total is free; what it went on is Plus,
 * checked here. Shares come from the saved bills, so they always agree with
 * them. Sorting items into kinds happens in the app, from the item's name:
 * no AI, and nothing about it leaves the account.
 */
interface Row {
  id: string;
  merchant: string | null;
  day: string;
  category: string | null;
  currency: string;
  total_cents: number | string;
  mine_cents: number | string;
  treating_cents: number | string;
  receipt_currency: string;
  lines: SpendBill['lines'] | null;
}

const MONTHS = 6;
const Month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

/** The first day of the month `n` months from this one. */
export function monthStart(month: string, n = 0): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

async function bills(env: Env, user: string, from: string, to: string, lines: boolean): Promise<Row[]> {
  const { data, error } = await serviceClient(env).rpc('spending_bills', {
    p_user: user,
    p_from: from,
    p_to: to,
    p_lines: lines,
  });
  if (error) throw new ApiError(500, 'database_error');
  return (data ?? []) as Row[];
}

export function spendingRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(), burst('API_BURST'));
  app.use('*', async (c, next) => {
    await assertMfa(c.env, c.get('user'));
    await next();
  });

  /** A month: totals for it and the one before; with Plus, everything you had in the six months up to it. */
  app.get('/', async (c) => {
    const { month } = parseQuery(c, z.object({ month: Month }));
    const user = c.get('user');
    const plus = (await resolveTier(c.env, user)) === 'paid';
    const rows = await bills(
      c.env,
      user.id,
      monthStart(month, plus ? 1 - MONTHS : -1),
      monthStart(month, 1),
      plus,
    );
    const totals = new Map<
      string,
      { month: string; currency: string; mineCents: number; billsCents: number; bills: number }
    >();
    for (const r of rows) {
      const m = r.day.slice(0, 7);
      const k = `${m}|${r.currency}`;
      const t = totals.get(k) ?? { month: m, currency: r.currency, mineCents: 0, billsCents: 0, bills: 0 };
      t.mineCents += Number(r.mine_cents);
      t.billsCents += Number(r.total_cents);
      t.bills += 1;
      totals.set(k, t);
    }
    if (!plus) return c.json({ month, plus, totals: [...totals.values()] });
    const { data: rules, error } = await serviceClient(c.env)
      .from('item_kinds')
      .select('bill_id, name, kind')
      .eq('user_id', user.id)
      .limit(2000);
    if (error) throw new ApiError(500, 'database_error');
    return c.json({
      month,
      plus,
      totals: [...totals.values()],
      bills: rows.map((r): SpendBill => ({
        id: r.id,
        merchant: r.merchant,
        date: r.day,
        category: r.category,
        currency: r.currency,
        totalCents: Number(r.total_cents),
        mineCents: Number(r.mine_cents),
        treatingCents: Number(r.treating_cents),
        receiptCurrency: r.receipt_currency,
        lines: r.lines ?? [],
      })),
      rules: (rules ?? []).map((r): KindRule => ({
        name: r.name as string,
        kind: r.kind as KindRule['kind'],
        billId: r.bill_id as string | null,
      })),
    });
  });

  /** Move an item to another kind: on one bill, or (no bill) every one of them. */
  app.put('/kind', async (c) => {
    const body = await parseJson(
      c,
      z.object({
        name: z.string().trim().min(1).max(200),
        kind: z.enum(KINDS_OF_ITEM),
        billId: z.string().uuid().nullable().default(null),
      }),
    );
    if ((await resolveTier(c.env, c.get('user'))) !== 'paid') throw new ApiError(403, 'plus_required');
    const name = itemKey(body.name);
    if (!name) throw badRequest('invalid_name');
    const { error } = await serviceClient(c.env).rpc('set_item_kind', {
      p_user: c.get('user').id,
      p_name: name,
      p_kind: body.kind,
      p_bill: body.billId,
    });
    if (error?.code === 'P0002') throw notFound();
    if (error?.code === '22023') throw new ApiError(409, 'too_many_kinds');
    if (error) throw new ApiError(500, 'database_error');
    return c.body(null, 204);
  });

  return app;
}
