import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { avatarsFor } from '../lib/avatars';
import { ApiError, notFound } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { resolveTier } from '../lib/tier';

/**
 * One balance per friend. A friend is a Zeno account, or a name for people
 * without one. Nothing is added up here: the app gets a line per bill and
 * keeps currencies apart. Account ids never leave the API; a friend is
 * pointed at by their line on a bill the caller can already open.
 */
interface Row {
  participant_id: string;
  bill_id: string;
  merchant: string | null;
  category: string | null;
  day: string;
  currency: string;
  total_cents: number | string;
  cents: number | string;
  settled_at: string | null;
  you_paid: boolean;
  can_mark: boolean;
  friend_ref: string;
  friend_user: string | null;
  friend_name: string;
  friend_colour: number;
}

const OPEN_MAX = 1000;
const SETTLED_MAX = 1000;

const plain = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');

async function lines(env: Env, user: string, settled: boolean, limit: number): Promise<Row[]> {
  const { data, error } = await serviceClient(env).rpc('friend_lines', {
    p_user: user,
    p_settled: settled,
    p_limit: limit,
  });
  if (error) throw new ApiError(500, 'database_error');
  return (data ?? []) as Row[];
}

/**
 * Who each line is about. A typed name joins the one account that goes by it;
 * when two accounts share the name it stays on its own, as it could be either.
 */
export function friendKeys(rows: readonly Pick<Row, 'friend_user' | 'friend_name'>[]) {
  const named = new Map<string, Set<string>>();
  for (const r of rows)
    if (r.friend_user) {
      const k = plain(r.friend_name);
      named.set(k, (named.get(k) ?? new Set()).add(r.friend_user));
    }
  return (r: Pick<Row, 'friend_user' | 'friend_name'>): string => {
    if (r.friend_user) return `u:${r.friend_user}`;
    const k = plain(r.friend_name);
    const accounts = named.get(k);
    return accounts?.size === 1 ? `u:${[...accounts][0]}` : `n:${k}`;
  };
}

const line = (r: Row) => ({
  id: r.participant_id,
  billId: r.bill_id,
  merchant: r.merchant,
  category: r.category,
  date: r.day,
  currency: r.currency,
  totalCents: Number(r.total_cents),
  cents: Number(r.cents),
  youPaid: r.you_paid,
  canMark: r.can_mark,
});

async function friendsOf(env: Env, rows: Row[], keyOf: (r: Row) => string) {
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
  const ids = [...new Set(rows.flatMap((r) => (r.friend_user ? [r.friend_user] : [])))];
  const avatars = ids.length ? await avatarsFor(env, ids) : new Map<string, string>();
  return [...groups.entries()].map(([key, list]) => {
    // The newest line has the name they go by now; an account's own name beats a typed one.
    const face = list.find((r) => r.friend_user) ?? list[0]!;
    return {
      key,
      ref: list[0]!.friend_ref,
      refs: [...new Set(list.map((r) => r.friend_ref))],
      name: face.friend_name,
      colourIndex: face.friend_colour,
      onZeno: face.friend_user != null,
      avatarUrl: face.friend_user ? (avatars.get(face.friend_user) ?? null) : null,
      lines: list.map(line),
    };
  });
}

/** Lines on your bills where the friend tapped "I've paid" on the link and you haven't confirmed it yet. */
async function saidPaid(env: Env, user: string): Promise<Set<string>> {
  const { data, error } = await serviceClient(env)
    .from('bill_link_people')
    .select('participant_id, bill_links!inner (owner_id)')
    .eq('bill_links.owner_id', user)
    .not('said_paid_at', 'is', null)
    .not('participant_id', 'is', null)
    .limit(OPEN_MAX);
  if (error) throw new ApiError(500, 'database_error');
  return new Set((data ?? []).map((r) => r.participant_id as string));
}

export function balanceRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(), burst('API_BURST'));
  app.use('*', async (c, next) => {
    await assertMfa(c.env, c.get('user'));
    await next();
  });

  /** Everyone with something open, and everyone who is square (names only). */
  app.get('/', async (c) => {
    const user = c.get('user').id;
    const [open, settled] = await Promise.all([
      lines(c.env, user, false, OPEN_MAX),
      lines(c.env, user, true, SETTLED_MAX),
    ]);
    const keyOf = friendKeys([...open, ...settled]);
    const [friends, said] = await Promise.all([
      friendsOf(c.env, open, keyOf),
      saidPaid(c.env, user).catch(() => new Set<string>()),
    ]);
    const busy = new Set(friends.map((f) => f.key));
    const square = new Map<string, Row[]>();
    for (const r of settled) {
      const k = keyOf(r);
      if (!busy.has(k)) square.set(k, [...(square.get(k) ?? []), r]);
    }
    return c.json({
      // The key holds an account id, so it stays here.
      friends: friends.map(({ key: _key, ...f }) => ({
        ...f,
        lines: f.lines.map((l) => (l.youPaid && said.has(l.id) ? { ...l, saidPaid: true } : l)),
      })),
      settled: [...square.values()].map((list) => {
        const face = list.find((r) => r.friend_user) ?? list[0]!;
        return {
          ref: list[0]!.friend_ref,
          refs: [...new Set(list.map((r) => r.friend_ref))],
          name: face.friend_name,
          colourIndex: face.friend_colour,
          onZeno: face.friend_user != null,
        };
      }),
    });
  });

  /** What you've settled with one friend before. Part of Plus. */
  app.get('/:ref/settled', async (c) => {
    const ref = z.string().uuid().safeParse(c.req.param('ref'));
    if (!ref.success) throw notFound();
    if ((await resolveTier(c.env, c.get('user'))) !== 'paid') throw new ApiError(403, 'plus_required');
    const user = c.get('user').id;
    const [open, settled] = await Promise.all([
      lines(c.env, user, false, OPEN_MAX),
      lines(c.env, user, true, 2000),
    ]);
    const all = [...open, ...settled];
    const keyOf = friendKeys(all);
    const face = all.find((r) => r.friend_ref === ref.data);
    if (!face) throw notFound();
    const key = keyOf(face);
    return c.json({
      lines: settled.filter((r) => keyOf(r) === key).map((r) => ({ ...line(r), settledAt: r.settled_at })),
    });
  });

  return app;
}
