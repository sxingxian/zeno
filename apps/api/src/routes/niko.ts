import { formatAmount } from '@zeno/core';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { hmacHex, randomToken, secretOr, sha256Hex } from '../lib/crypto';
import { ApiError, badRequest, parseJson, tooMany, unauthorized } from '../lib/http';
import { assertTermsAccepted } from '../lib/legal-gate';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';

/**
 * Superior Niko's questions about someone's bills, for a person who linked it (20261226000100_superior_niko.sql). Look
 * only, as the bill's own page shows: which bills are open, who hasn't paid, and, for a link made with a code that said
 * so (`everything`), what was ordered. Superior Niko keeps that last apart from its AI unless the person says otherwise
 * there. Never payment details, usernames or emails.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const CODE = /^[2-9A-HJKMNP-Z]{8}$/;
const HOURLY = 120;

function makeCode(): string {
  let out = '';
  while (out.length < 8)
    for (const b of crypto.getRandomValues(new Uint8Array(16)))
      if (b < 248 && out.length < 8) out += ALPHABET[b % 31]; // 248 = 8 × 31, so every character is equally likely
  return out;
}
const codeHash = async (env: Env, code: string) => hmacHex(await secretOr(undefined, env, 'niko-code'), code);

/** The rows of a service-role call; a failure is a server problem, not "nothing there". */
async function rpc<T>(env: Env, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await serviceClient(env).rpc(fn, args);
  if (error) {
    console.error(fn, 'failed', error.code);
    throw new ApiError(500, 'database_error');
  }
  return data as T;
}
async function end(env: Env, userId: string) {
  const { error } = await serviceClient(env).from('niko_links').delete().eq('user_id', userId);
  if (error) throw new ApiError(500, 'database_error');
}

/** From the person's own account: make a code, see whether it is linked, end it. No guests. */
export function meNikoRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(), burst('SENSITIVE_BURST'), async (c, next) => {
    await assertMfa(c.env, c.get('user'));
    await next();
  });
  app.get('/', async (c) => {
    const { data, error } = await serviceClient(c.env)
      .from('niko_links')
      .select('linked_at')
      .eq('user_id', c.get('user').id)
      .not('token_hash', 'is', null)
      .maybeSingle();
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ linkedAt: data?.linked_at ?? null });
  });
  app.post('/', async (c) => {
    const code = makeCode();
    await rpc(c.env, 'niko_code', { p_user: c.get('user').id, p_code_hash: await codeHash(c.env, code) });
    return c.json({ code }, 201); // shown once; only its hash is kept
  });
  app.delete('/', async (c) => {
    await end(c.env, c.get('user').id);
    return c.body(null, 204);
  });
  return app;
}

/** Superior Niko's server, with its own token: not a session, and no other route takes it. */
export function nikoRoutes() {
  const app = new Hono<AppEnv>();
  app.post('/exchange', async (c) => {
    const { code: raw } = await parseJson(c, z.object({ code: z.string().max(40) }));
    const code = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
    const token = randomToken();
    const ok =
      CODE.test(code) &&
      (await rpc<boolean>(c.env, 'niko_exchange', {
        p_code_hash: await codeHash(c.env, code),
        p_token_hash: await sha256Hex(token),
      }));
    if (ok !== true) throw badRequest('wrong_code');
    return c.json({ token }, 201);
  });
  app.post('/ask', async (c) => {
    const { userId, everything } = await holder(c);
    const { ask, name } = await parseJson(
      c,
      z.object({ ask: z.enum(['open', 'unpaid', 'items']), name: z.string().max(80).default('') }),
    );
    if (ask === 'items')
      return c.json(
        everything
          ? ordered(await rpc<Bill | null>(c.env, 'niko_bill', { p_user: userId, p_name: name.trim() }), name)
          : OLDER,
      );
    const shares = await rpc<Share[]>(c.env, 'niko_unpaid', { p_user: userId });
    return c.json(ask === 'open' ? openBills(shares) : unpaid(shares, name));
  });
  app.delete('/', async (c) => {
    await end(c.env, (await holder(c)).userId);
    return c.json({ ok: true });
  });
  return app;
}

async function holder(c: Context<AppEnv>): Promise<{ userId: string; everything: boolean }> {
  const token = /^Bearer ([\w-]{43})$/.exec(c.req.header('Authorization') ?? '')?.[1];
  if (!token) throw unauthorized('ended');
  const [row] =
    (await rpc<{ user_id: string; asked: number; everything?: boolean }[] | null>(c.env, 'niko_user', {
      p_token_hash: await sha256Hex(token),
    })) ?? [];
  if (!row) throw unauthorized('ended');
  if (row.asked > HOURLY) throw tooMany();
  await assertTermsAccepted(c.env, row.user_id);
  return { userId: row.user_id, everything: row.everything === true };
}

// ---------------------------------------------------------------- the answers
export interface Share {
  bill_id: string;
  merchant: string | null;
  bill_date: string;
  currency: string;
  cents: number;
  person: string;
  person_me: boolean;
  payer: string;
  payer_me: boolean;
}
interface Answer {
  say: string;
  rows: [string, string][];
}
const OLDER: Answer = {
  say: 'This link only covers what is open and who hasn’t paid. To let me see what was ordered too, end it on Zeno’s page here, then link again with a new code from Zeno.',
  rows: [],
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const titleOf = (s: Pick<Share, 'merchant' | 'bill_date'>) =>
  `${s.merchant ?? 'Bill'}, ${Number(s.bill_date.slice(8, 10))} ${MONTHS[Number(s.bill_date.slice(5, 7)) - 1]}${s.bill_date.slice(0, 4) === String(new Date().getUTCFullYear()) ? '' : ` ${s.bill_date.slice(0, 4)}`}`;
const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const listed = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');

/** "SGD 12.00 and USD 3.00": different currencies are never added together. */
function total(shares: Share[]): string {
  const by = new Map<string, number>();
  for (const s of shares) by.set(s.currency, (by.get(s.currency) ?? 0) + Number(s.cents));
  return listed([...by].map(([cur, cents]) => `${cur} ${formatAmount(cents, cur)}`));
}
function grouped(shares: Share[], key: (s: Share) => string): Share[][] {
  const by = new Map<string, Share[]>();
  for (const s of shares) by.set(key(s), [...(by.get(key(s)) ?? []), s]);
  return [...by.values()];
}

export function openBills(shares: Share[]): Answer {
  const bills = grouped(shares, (s) => s.bill_id);
  if (!bills.length) return { say: 'No bills are waiting to be paid back.', rows: [] };
  const toMe = shares.filter((s) => s.payer_me);
  const mine = shares.filter((s) => s.person_me);
  const say = [
    `${bills.length} ${bills.length === 1 ? 'bill is' : 'bills are'} still open.`,
    toMe.length ? `You’re owed ${total(toMe)}.` : '',
    mine.length ? `You owe ${total(mine)}.` : '',
  ];
  return {
    say: say.filter(Boolean).join(' '),
    rows: bills.slice(0, 20).map((b) => {
      const others = b.filter((s) => !s.person_me);
      const me = b.filter((s) => s.person_me);
      return [
        titleOf(b[0]!),
        [
          others.length ? `${total(others)} to come from ${listed(others.map((s) => s.person))}` : '',
          me.length ? `you owe ${b[0]!.payer} ${total(me)}` : '',
        ]
          .filter(Boolean)
          .join('; '),
      ];
    }),
  };
}

/** Everyone still to pay, or one person's shares, or one bill's. */
export function unpaid(shares: Share[], name: string): Answer {
  const others = shares.filter((s) => !s.person_me);
  if (!others.length) return { say: 'Nobody has anything left to pay you.', rows: [] };
  const want = plain(name);
  const by = (test: (s: string) => boolean) => {
    const people = others.filter((s) => test(plain(s.person)));
    return people.length ? people : others.filter((s) => test(plain(s.merchant ?? '')));
  };
  let found = others;
  if (want) {
    found = by((s) => s === want);
    if (!found.length) found = by((s) => s.includes(want));
  }
  if (!found.length) return { say: `I can’t find anything still to pay for “${name.trim()}”.`, rows: [] };
  const people = grouped(found, (s) => `${plain(s.person)}|${s.payer_me ? '' : s.payer}`);
  const names = [...new Set(found.map((s) => s.person))];
  const who = names.length > 4 ? `${names.length} people` : listed(names);
  return {
    say: `${who} ${names.length === 1 ? 'hasn’t' : 'haven’t'} paid yet: ${total(found)}${people.length > 1 ? ' in all' : ''}.`,
    rows: people
      .slice(0, 20)
      .map((p) => [
        p[0]!.payer_me ? p[0]!.person : `${p[0]!.person} to ${p[0]!.payer}`,
        `${total(p)}, for ${listed([...new Set(p.map(titleOf))].slice(0, 5))}`,
      ]),
  };
}

export interface Bill {
  merchant: string | null;
  date: string;
  currency: string;
  cents: number;
  people: { name: string; me: boolean; cents: number; paid: boolean }[];
  items: { name: string; qty: number; cents: number; who: string[] }[];
}
/** What was ordered and who had it; for a bill split without items, everyone's share. */
export function ordered(bill: Bill | null, name: string): Answer {
  if (!bill)
    return {
      say: name.trim() ? `I can’t find a bill from “${name.trim()}”.` : 'You have no bills in Zeno yet.',
      rows: [],
    };
  const money = (cents: number) => `${bill.currency} ${formatAmount(cents, bill.currency)}`;
  const names = bill.people.map((p) => (p.me ? 'you' : p.name));
  const mine = bill.people.find((p) => p.me);
  return {
    say: `${titleOf({ merchant: bill.merchant, bill_date: bill.date })}: ${money(bill.cents)}${names.length > 1 ? `, split between ${listed(names)}` : ''}.${mine ? ` Your share is ${money(mine.cents)}.` : ''}`,
    rows: bill.items.length
      ? bill.items
          .slice(0, 30)
          .map((i) => [
            i.qty > 1 ? `${i.qty} × ${i.name}` : i.name,
            `${money(i.cents)}${i.who.length ? `, ${listed(i.who)}` : ''}`,
          ])
      : bill.people.map((p) => [p.me ? 'You' : p.name, `${money(p.cents)}${p.paid ? ', paid' : ''}`]),
  };
}
