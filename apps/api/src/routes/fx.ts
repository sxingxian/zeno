import { Hono } from 'hono';
import { z } from 'zod';
import { validRate, type Conversion } from '@zeno/core';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { resolveTier } from '../lib/tier';
import { ApiError, badRequest, parseQuery } from '../lib/http';
import { burst } from '../lib/limits';

/**
 * Exchange rates for converting a bill: the official reference rate for the
 * receipt's date from central banks (Frankfurter, 200+ currencies), or the
 * daily market rate from ExchangeRate-API when Frankfurter can't answer.
 * Responses are cached at the edge, so most requests never leave Cloudflare.
 * Nothing about the person or the bill is sent.
 */

const Query = z.object({
  from: z.string().regex(/^[A-Z]{3}$/),
  to: z.string().regex(/^[A-Z]{3}$/),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export type RateResult = Pick<Conversion, 'rate' | 'date' | 'source'>;
export type RateFetcher = (from: string, to: string, date: string | null) => Promise<RateResult | null>;

async function getJson(url: string, ttl: number): Promise<unknown> {
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const key = new Request(url);
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit.json();
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return null;
  const body = await res.text();
  await cache
    ?.put(
      key,
      new Response(body, {
        headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` },
      }),
    )
    .catch(() => undefined);
  return JSON.parse(body) as unknown;
}

const isoDay = (v: unknown): string | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;

/** Real rate sources. Swapped out in tests. */
export const fetchRate: RateFetcher = async (from, to, date) => {
  const today = new Date().toISOString().slice(0, 10);
  const day = date && date < today ? date : null;
  try {
    const url = `https://api.frankfurter.dev/v2/rate/${from}/${to}${day ? `?date=${day}` : ''}`;
    const data = (await getJson(url, day ? 30 * 86400 : 3600)) as { rate?: unknown; date?: unknown } | null;
    const rate = Number(data?.rate);
    if (validRate(rate)) return { rate, date: isoDay(data?.date) ?? day ?? today, source: 'reference' };
  } catch {
    /* fall back to the market rate */
  }
  const data = (await getJson(`https://open.er-api.com/v6/latest/${from}`, 3600)) as {
    result?: string;
    time_last_update_unix?: number;
    rates?: Record<string, number>;
  } | null;
  const rate = data?.result === 'success' ? data.rates?.[to] : undefined;
  if (!validRate(rate)) return null;
  const at = data?.time_last_update_unix ? new Date(data.time_last_update_unix * 1000) : new Date();
  return { rate, date: at.toISOString().slice(0, 10), source: 'market' };
};

export function fxRoutes(fetcher: RateFetcher = fetchRate) {
  const app = new Hono<AppEnv>();
  app.get('/', requireUser({ allowGuest: true }), burst('API_BURST'), async (c) => {
    // Converting a bill into another currency is part of Plus.
    if ((await resolveTier(c.env, c.get('user'))) !== 'paid') throw new ApiError(403, 'plus_required');
    const q = parseQuery(c, Query);
    if (q.from === q.to) throw badRequest('same_currency');
    let out: RateResult | null = null;
    try {
      out = await fetcher(q.from, q.to, q.date ?? null);
    } catch (e) {
      console.error('fx_failed', q.from, q.to, String((e as Error)?.message ?? e).slice(0, 200));
    }
    if (!out) throw new ApiError(503, 'rate_unavailable');
    c.header('Cache-Control', 'private, max-age=600');
    return c.json({ from: q.from, to: q.to, ...out });
  });
  return app;
}
