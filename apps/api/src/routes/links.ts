import { Hono } from 'hono';
import { z } from 'zod';
import { CreditSchema, TreatSchema, type Portion } from '@zeno/core';
import type { AppEnv, AuthUser, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { randomToken, sha256Hex } from '../lib/crypto';
import { ApiError, badRequest, notFound, parseJson } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient } from '../lib/supabase';
import { assertFxAllowed, BillInput, buildBillPayload } from './bills';

/**
 * Claim links. The payer (an account holder) sends a link; friends open it,
 * pick their name and tap what they had, as guests or signed in.
 *
 * The token is 256 random bits, kept in the part of the address after '#' so
 * it never reaches a server log, and stored only as a hash. It always travels
 * in the request body. Holding it lets you see one bill's first names, items
 * and amounts and act as one person on it; nothing else.
 */

const Request = z.union([
  z.object({ friendId: z.string().uuid() }),
  z.object({ username: z.string().trim().min(1).max(40) }),
  z.object({ email: z.string().trim().email().max(254) }),
]);

const StartLink = z.object({
  bill: BillInput,
  /** People to send a Zeno request to once the bill is locked. */
  requests: z
    .array(z.object({ participant: z.number().int().min(0).max(29), to: Request }))
    .max(30)
    .default([]),
});

const PickInput = z.object({
  item: z.number().int().min(0).max(199),
  mode: z.enum(['none', 'equal', 'part']),
  num: z.number().int().min(1).max(999).optional(),
  den: z.number().int().min(1).max(999).optional(),
});
const Token = z.string().regex(/^[A-Za-z0-9_-]{40,60}$/);

interface LinkRow {
  id: string;
  owner_id: string;
  bill_id: string | null;
  state: 'open' | 'locked';
  receipt: LinkReceipt;
  rev: number;
  expires_at: string;
}
type LinkReceipt = Pick<
  BillInput,
  | 'merchant'
  | 'date'
  | 'time'
  | 'currency'
  | 'category'
  | 'items'
  | 'subtotalCents'
  | 'adjustments'
  | 'totalCents'
  | 'fx'
  | 'treat'
  | 'translation'
>;
type Pick<T, K extends keyof T> = { [P in K]: T[P] };

interface PersonRow {
  id: string;
  position: number;
  name: string;
  colour_index: number;
  is_owner: boolean;
  is_payer: boolean;
  joined_by: string | null;
  self_added: boolean;
  done_at: string | null;
  said_paid_at: string | null;
  request: z.infer<typeof Request> | null;
  participant_id: string | null;
}
interface PickRow {
  item_index: number;
  person_id: string;
  portion_num: number | null;
  portion_den: number | null;
}

const LINK_COLUMNS = 'id, owner_id, bill_id, state, receipt, rev, expires_at';

const receiptOf = (b: BillInput): LinkReceipt => ({
  merchant: b.merchant,
  date: b.date,
  time: b.time,
  currency: b.currency,
  category: b.category,
  items: b.items,
  subtotalCents: b.subtotalCents,
  adjustments: b.adjustments,
  totalCents: b.totalCents,
  fx: b.fx,
  treat: b.treat,
  translation: b.translation,
});

/** Things that changed under someone's finger are 409 with a code the app explains. */
const CONFLICTS = new Set([
  'name_taken',
  'nothing_left',
  'link_changed',
  'bill_locked',
  'bill_not_locked',
  'too_many_links',
  'too_many_people',
  'own_bill',
]);
function linkError(error: { code?: string; message?: string }): never {
  if (error.code === 'P0002') throw notFound('link_closed');
  const code = error.message ?? '';
  if (error.code === '22023') throw new ApiError(CONFLICTS.has(code) ? 409 : 400, code || 'bad_request');
  throw new ApiError(500, 'database_error');
}

async function rpc<T>(env: Env, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await serviceClient(env).rpc(fn, args);
  if (error) linkError(error);
  return data as T;
}

async function peopleAndPicks(env: Env, linkId: string) {
  const svc = serviceClient(env);
  const [people, picks] = await Promise.all([
    svc.from('bill_link_people').select('*').eq('link_id', linkId).order('position'),
    svc.from('bill_link_picks').select('*').eq('link_id', linkId).order('item_index'),
  ]);
  if (people.error || picks.error) throw new ApiError(500, 'database_error');
  return { people: (people.data ?? []) as PersonRow[], picks: (picks.data ?? []) as PickRow[] };
}

/** The saved bill behind a locked link, as it is now (it may have been edited since). */
async function loadBill(env: Env, billId: string) {
  const svc = serviceClient(env);
  const [bill, items, participants] = await Promise.all([
    svc.from('bills').select('*').eq('id', billId).maybeSingle(),
    svc.from('bill_items').select('*').eq('bill_id', billId).order('position'),
    svc.from('bill_participants').select('*').eq('bill_id', billId).order('position'),
  ]);
  if (!bill.data || items.error || participants.error) throw notFound('link_closed');
  const ids = (items.data ?? []).map((i) => i.id as string);
  const allocations = ids.length
    ? await svc.from('bill_allocations').select('*').in('bill_item_id', ids)
    : { data: [], error: null };
  if (allocations.error) throw new ApiError(500, 'database_error');
  const b = bill.data;
  const itemIndex = new Map(ids.map((id, i) => [id, i]));
  const receipt: LinkReceipt = {
    merchant: b.merchant,
    date: b.receipt_date,
    time: b.receipt_time ? String(b.receipt_time).slice(0, 5) : null,
    currency: b.currency,
    category: b.category,
    items: (items.data ?? []).map((i) => ({
      name: i.name,
      qty: i.qty,
      totalCents: Number(i.total_cents),
      unitPriceCents: i.unit_price_cents == null ? null : Number(i.unit_price_cents),
      discountCents: Number(i.discount_cents ?? 0),
      ...(i.printed_name ? { printed: i.printed_name as string } : {}),
    })),
    subtotalCents: b.subtotal_cents == null ? null : Number(b.subtotal_cents),
    adjustments: b.adjustments ?? [],
    treat: b.treat ?? null,
    translation: b.translation ?? null,
    totalCents: Number(b.total_cents),
    fx:
      b.fx_currency && b.fx_rate != null && b.fx_source
        ? { currency: b.fx_currency, rate: Number(b.fx_rate), date: b.fx_date ?? null, source: b.fx_source }
        : null,
  };
  return {
    receipt,
    splitMode: b.split_mode as 'items' | 'even',
    payerId: b.payer_participant_id as string | null,
    fxTotalCents: b.fx_total_cents == null ? null : Number(b.fx_total_cents),
    participants: participants.data ?? [],
    allocations: (allocations.data ?? []).map((a) => ({
      item: itemIndex.get(a.bill_item_id as string)!,
      participantId: a.participant_id as string,
      num: (a.portion_num ?? null) as number | null,
      den: (a.portion_den ?? null) as number | null,
    })),
  };
}

const partOf = (num: number | null, den: number | null): Portion | null =>
  num != null && den != null ? { num, den } : null;

/**
 * What a screen shows. Friends get first names, items and amounts only: never
 * account ids, emails, usernames, who is a guest, or the bill's own id.
 */
async function view(env: Env, link: LinkRow, user: AuthUser) {
  const owner = link.owner_id === user.id;
  const { people, picks } = await peopleAndPicks(env, link.id);
  const common = {
    state: link.state,
    rev: link.rev,
    expiresAt: link.expires_at,
    isOwner: owner,
    ...(owner ? { id: link.id, billId: link.bill_id } : {}),
  };
  const shape = (r: LinkReceipt) => ({
    merchant: r.merchant,
    date: r.date,
    currency: r.currency,
    totalCents: r.totalCents,
    items: r.items.map((i) => ({
      name: i.name,
      qty: i.qty,
      totalCents: i.totalCents,
      ...(i.printed ? { printed: i.printed } : {}),
    })),
    translated: !!r.translation,
    adjustments: r.adjustments
      .filter((a) => a.counted !== false)
      // Enough to work out every share on the phone, exactly as the server does.
      .map((a) => ({
        kind: a.kind,
        label: a.label,
        amountCents: a.amountCents,
        ratePercent: a.ratePercent ?? null,
        ...(a.afterCharges ? { afterCharges: true } : {}),
        ...(a.credit ? { credit: a.credit } : {}),
      })),
    treat: r.treat ?? null,
    fx: r.fx ? { currency: r.fx.currency, rate: r.fx.rate } : null,
  });

  if (link.state === 'open')
    return {
      ...common,
      splitMode: 'items' as const,
      receipt: shape(link.receipt),
      people: people.map((p) => ({
        id: p.id,
        name: p.name,
        colourIndex: p.colour_index,
        isOwner: p.is_owner,
        isPayer: p.is_payer,
        isYou: p.joined_by === user.id,
        taken: p.joined_by != null,
        done: p.done_at != null,
        saidPaid: false,
        paid: false,
        shareCents: null,
        fxShareCents: null,
      })),
      picks: picks.map((k) => ({
        item: k.item_index,
        person: k.person_id,
        portion: partOf(k.portion_num, k.portion_den),
      })),
    };

  const bill = await loadBill(env, link.bill_id!);
  const seat = new Map(people.filter((p) => p.participant_id).map((p) => [p.participant_id!, p]));
  return {
    ...common,
    splitMode: bill.splitMode,
    receipt: shape(bill.receipt),
    people: bill.participants.map((b) => {
      const p = seat.get(b.id);
      return {
        id: p?.id ?? (b.id as string),
        // Only the owner needs the line on the bill, to tick it off.
        ...(owner ? { participantId: b.id as string } : {}),
        name: b.display_name as string,
        colourIndex: b.colour_index as number,
        isOwner: p?.is_owner ?? b.user_id === link.owner_id,
        isPayer: b.id === bill.payerId,
        isYou: p?.joined_by === user.id,
        // Someone added to the bill after it was locked has no name to take here.
        taken: !p || p.joined_by != null,
        done: true,
        saidPaid: !b.paid_at && p?.said_paid_at != null,
        paid: b.paid_at != null || b.id === bill.payerId,
        shareCents: Number(b.share_cents),
        fxShareCents: b.fx_share_cents == null ? null : Number(b.fx_share_cents),
      };
    }),
    picks: bill.allocations.map((a) => ({
      item: a.item,
      person: seat.get(a.participantId)?.id ?? a.participantId,
      portion: partOf(a.num, a.den),
    })),
  };
}

const uuid = (v: string | undefined) => {
  const r = z.string().uuid().safeParse(v);
  if (!r.success) throw notFound('link_closed');
  return r.data;
};

async function ownLink(env: Env, user: AuthUser, id: string | undefined): Promise<LinkRow> {
  const { data } = await serviceClient(env)
    .from('bill_links')
    .select(LINK_COLUMNS)
    .eq('id', uuid(id))
    .eq('owner_id', user.id)
    .maybeSingle();
  if (!data) throw notFound('link_closed');
  return data as unknown as LinkRow;
}

/** For the payer. Needs an account: the bill has to have an owner while it's online. */
export function linkRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(), burst('API_BURST'));
  app.use('*', async (c, next) => {
    await assertMfa(c.env, c.get('user'));
    await next();
  });

  /** Bills still being claimed, for the top of History. */
  app.get('/', async (c) => {
    const { data, error } = await serviceClient(c.env)
      .from('bill_links')
      .select('id, receipt, created_at, bill_id, bill_link_people (is_owner, done_at)')
      .eq('owner_id', c.get('user').id)
      .eq('state', 'open')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) throw new ApiError(500, 'database_error');
    return c.json({
      links: (data ?? []).map((l) => {
        const r = l.receipt as LinkReceipt;
        const friends = (
          (l.bill_link_people ?? []) as { is_owner: boolean; done_at: string | null }[]
        ).filter((p) => !p.is_owner);
        return {
          id: l.id as string,
          billId: (l.bill_id as string | null) ?? null,
          merchant: r.merchant,
          currency: r.currency,
          totalCents: r.totalCents,
          createdAt: l.created_at as string,
          friends: friends.length,
          done: friends.filter((p) => p.done_at).length,
        };
      }),
    });
  });

  app.post('/', burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    const { bill, requests } = await parseJson(c, StartLink);
    await assertFxAllowed(c.env, user, bill.fx, null);
    const token = randomToken(32);
    const payer = bill.participants.findIndex((p) => p.isPayer);
    const ask = new Map(requests.map((r) => [r.participant, r.to]));
    const part = new Map(bill.portions.map((p) => [`${p.item}:${p.participant}`, p]));
    const id = await rpc<string>(c.env, 'create_bill_link', {
      p_owner: user.id,
      p_token_hash: await sha256Hex(token),
      p_receipt: receiptOf(bill),
      p_people: bill.participants.map((p, i) => ({
        name: p.name,
        colourIndex: p.colourIndex,
        isOwner: p.isOwner,
        isPayer: payer >= 0 ? i === payer : p.isOwner,
        request: p.isOwner ? null : (ask.get(i) ?? null),
      })),
      p_picks: bill.allocations.flatMap((who, item) =>
        [...new Set(who)].map((person) => {
          const k = part.get(`${item}:${person}`);
          return { item, person, ...(k ? { num: k.num, den: k.den } : {}) };
        }),
      ),
    });
    return c.json({ id, token }, 201);
  });

  app.get('/:id', async (c) => {
    const link = await ownLink(c.env, c.get('user'), c.req.param('id'));
    if (link.state === 'open' && Number(c.req.query('rev')) === link.rev) return c.json({ unchanged: true });
    return c.json(await view(c.env, link, c.get('user')));
  });

  app.delete('/:id', async (c) => {
    const link = await ownLink(c.env, c.get('user'), c.req.param('id'));
    const { error } = await serviceClient(c.env).from('bill_links').delete().eq('id', link.id);
    if (error) throw new ApiError(500, 'database_error');
    return c.body(null, 204);
  });

  /** A new link; the old one stops working at once. Also how another phone of yours gets one. */
  app.post('/:id/replace', burst('SENSITIVE_BURST'), async (c) => {
    const link = await ownLink(c.env, c.get('user'), c.req.param('id'));
    const token = randomToken(32);
    const { error } = await serviceClient(c.env)
      .from('bill_links')
      .update({
        token_hash: await sha256Hex(token),
        expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      })
      .eq('id', link.id)
      .eq('owner_id', c.get('user').id);
    if (error) throw new ApiError(500, 'database_error');
    return c.json({ token });
  });

  app.post('/:id/pick', async (c) => {
    const user = c.get('user');
    const link = await ownLink(c.env, user, c.req.param('id'));
    const b = await parseJson(c, PickInput.extend({ person: z.string().uuid() }));
    await rpc(c.env, 'pick_bill_link_item', {
      p_link: link.id,
      p_actor: user.id,
      p_person: b.person,
      p_item: b.item,
      p_mode: b.mode,
      p_num: b.num ?? null,
      p_den: b.den ?? null,
    });
    return c.json(await view(c.env, await ownLink(c.env, user, link.id), user));
  });

  /**
   * While friends are tapping: who is being treated, or whose discount it was.
   * `discount` counts the charges friends see, in the order they're shown.
   */
  app.post('/:id/extras', async (c) => {
    const user = c.get('user');
    const link = await ownLink(c.env, user, c.req.param('id'));
    const b = await parseJson(
      c,
      z.union([
        z.object({ treat: TreatSchema.nullable() }),
        z.object({ discount: z.number().int().min(0).max(19), credit: CreditSchema.nullable() }),
      ]),
    );
    if (link.state !== 'open') throw new ApiError(409, 'bill_locked');
    const shown = link.receipt.adjustments.filter((a) => a.counted !== false);
    const target = 'discount' in b ? shown[b.discount] : null;
    const receipt: LinkReceipt =
      'treat' in b
        ? { ...link.receipt, treat: b.treat }
        : {
            ...link.receipt,
            adjustments: link.receipt.adjustments.map((a) => (a === target ? { ...a, credit: b.credit } : a)),
          };
    // The same rules as a saved bill: real people, a real discount, nobody both treated and paying.
    const { people } = await peopleAndPicks(c.env, link.id);
    const ok = BillInput.safeParse({
      ...receipt,
      participants: people.map((p) => ({ name: p.name, isOwner: p.is_owner, isPayer: p.is_payer })),
      allocations: receipt.items.map(() => []),
    });
    if (!ok.success || ('discount' in b && !target)) throw badRequest('invalid_extras');
    await rpc(c.env, 'set_bill_link_receipt', { p_owner: user.id, p_link: link.id, p_receipt: receipt });
    return c.json(await view(c.env, await ownLink(c.env, user, link.id), user));
  });

  app.post('/:id/people/:pid/clear', async (c) => {
    const user = c.get('user');
    const link = await ownLink(c.env, user, c.req.param('id'));
    await rpc(c.env, 'clear_bill_link_person', {
      p_owner: user.id,
      p_link: link.id,
      p_person: uuid(c.req.param('pid')),
    });
    return c.json(await view(c.env, await ownLink(c.env, user, link.id), user));
  });

  /** "Not yet": the money hasn't arrived, so they can say it again. By their line on the bill. */
  app.post('/:id/lines/:pid/not-paid', async (c) => {
    const user = c.get('user');
    const link = await ownLink(c.env, user, c.req.param('id'));
    const { error } = await serviceClient(c.env)
      .from('bill_link_people')
      .update({ said_paid_at: null })
      .eq('participant_id', uuid(c.req.param('pid')))
      .eq('link_id', link.id);
    if (error) throw new ApiError(500, 'database_error');
    return c.json(await view(c.env, link, user));
  });

  /** Everything is taken: save it as a bill. `rev` is the version the payer was looking at. */
  app.post('/:id/lock', async (c) => {
    const user = c.get('user');
    const link = await ownLink(c.env, user, c.req.param('id'));
    const { rev } = await parseJson(c, z.object({ rev: z.number().int() }));
    if (link.state !== 'open') throw new ApiError(409, 'bill_locked');
    if (link.rev !== rev) throw new ApiError(409, 'link_changed');
    const { people, picks } = await peopleAndPicks(c.env, link.id);
    const at = new Map(people.map((p, i) => [p.id, i]));
    // Locked before, then reopened: people who had paid stay paid.
    const paid = new Set<string>();
    if (link.bill_id) {
      const { data } = await serviceClient(c.env)
        .from('bill_participants')
        .select('id, paid_at')
        .eq('bill_id', link.bill_id);
      for (const p of data ?? []) if (p.paid_at) paid.add(p.id as string);
    }
    const parsed = BillInput.safeParse({
      ...link.receipt,
      participants: people.map((p) => ({
        ...(p.participant_id ? { id: p.participant_id } : {}),
        name: p.name,
        colourIndex: p.colour_index,
        isOwner: p.is_owner,
        isPayer: p.is_payer,
        paid: !!p.participant_id && paid.has(p.participant_id),
      })),
      allocations: link.receipt.items.map((_, i) =>
        picks.filter((k) => k.item_index === i).map((k) => at.get(k.person_id)!),
      ),
      portions: picks.flatMap((k) =>
        k.portion_num != null && k.portion_den != null
          ? [
              {
                item: k.item_index,
                participant: at.get(k.person_id)!,
                num: k.portion_num,
                den: k.portion_den,
              },
            ]
          : [],
      ),
      splitMode: 'items',
    });
    if (!parsed.success) throw new ApiError(409, 'link_changed');
    // Refuses (items_unassigned) while anything, or any part of it, is still open.
    const payload = buildBillPayload(parsed.data);
    const billId = await rpc<string>(c.env, 'lock_bill_link', {
      p_owner: user.id,
      p_link: link.id,
      p_rev: rev,
      p_bill: payload,
    });
    const asks = people.filter((p) => p.request);
    const ids = asks.length ? (await peopleAndPicks(c.env, link.id)).people : [];
    return c.json({
      billId,
      requests: asks.flatMap((p) => {
        const participantId = ids.find((x) => x.id === p.id)?.participant_id;
        return participantId ? [{ participantId, name: p.name, to: p.request }] : [];
      }),
    });
  });

  app.post('/:id/unlock', async (c) => {
    const user = c.get('user');
    const link = await ownLink(c.env, user, c.req.param('id'));
    if (link.state !== 'locked' || !link.bill_id) throw new ApiError(409, 'bill_not_locked');
    const [bill, { people }] = await Promise.all([
      loadBill(c.env, link.bill_id),
      peopleAndPicks(c.env, link.id),
    ]);
    const seat = new Map(people.filter((p) => p.participant_id).map((p) => [p.participant_id!, p]));
    const at = new Map(bill.participants.map((p, i) => [p.id as string, i]));
    await rpc(c.env, 'reopen_bill_link', {
      p_owner: user.id,
      p_link: link.id,
      p_receipt: bill.receipt,
      p_people: bill.participants.map((b) => {
        const p = seat.get(b.id);
        const isOwner = p?.is_owner ?? b.user_id === link.owner_id;
        return {
          id: p?.id ?? null,
          name: b.display_name,
          colourIndex: b.colour_index,
          isOwner,
          isPayer: b.id === bill.payerId,
          joinedBy: isOwner ? null : (p?.joined_by ?? null),
          selfAdded: p?.self_added ?? false,
          participantId: b.id,
        };
      }),
      p_picks: bill.allocations.map((a) => ({
        item: a.item,
        person: at.get(a.participantId)!,
        ...(a.num != null ? { num: a.num, den: a.den } : {}),
      })),
    });
    return c.json(await view(c.env, await ownLink(c.env, user, link.id), user));
  });

  return app;
}

/** For friends. A guest session is enough; Supabase checks it's a person (Turnstile) when it starts. */
export function joinRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser({ allowGuest: true }), burst('API_BURST'));
  app.use('*', async (c, next) => {
    await assertMfa(c.env, c.get('user'));
    await next();
  });

  async function open(env: Env, token: string): Promise<LinkRow> {
    const { data } = await serviceClient(env)
      .from('bill_links')
      .select(LINK_COLUMNS)
      .eq('token_hash', await sha256Hex(token))
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    // The same answer for a wrong, replaced, expired or deleted link.
    if (!data) throw notFound('link_closed');
    return data as unknown as LinkRow;
  }

  app.post('/view', async (c) => {
    const { token, rev } = await parseJson(c, z.object({ token: Token, rev: z.number().int().optional() }));
    const link = await open(c.env, token);
    if (link.state === 'open' && rev === link.rev) return c.json({ unchanged: true });
    return c.json(await view(c.env, link, c.get('user')));
  });

  app.post('/name', burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    const b = await parseJson(
      c,
      z
        .object({
          token: Token,
          person: z.string().uuid().optional(),
          name: z
            .string()
            .trim()
            .min(1)
            .max(40)
            // eslint-disable-next-line no-control-regex
            .regex(/^[^\u0000-\u001f\u007f]+$/)
            .optional(),
        })
        .refine((v) => (v.person == null) !== (v.name == null), 'person or name'),
    );
    const link = await open(c.env, b.token);
    await rpc(c.env, 'join_bill_link', {
      p_link: link.id,
      p_user: user.id,
      p_person: b.person ?? null,
      p_name: b.name ?? null,
    });
    return c.json(await view(c.env, await open(c.env, b.token), user));
  });

  app.post('/pick', async (c) => {
    const user = c.get('user');
    const b = await parseJson(c, PickInput.extend({ token: Token, person: z.string().uuid() }));
    const link = await open(c.env, b.token);
    await rpc(c.env, 'pick_bill_link_item', {
      p_link: link.id,
      p_actor: user.id,
      p_person: b.person,
      p_item: b.item,
      p_mode: b.mode,
      p_num: b.num ?? null,
      p_den: b.den ?? null,
    });
    return c.json(await view(c.env, await open(c.env, b.token), user));
  });

  app.post('/mark', async (c) => {
    const user = c.get('user');
    const b = await parseJson(c, z.object({ token: Token, what: z.enum(['done', 'paid']), on: z.boolean() }));
    const link = await open(c.env, b.token);
    await rpc(c.env, 'mark_bill_link_person', {
      p_link: link.id,
      p_user: user.id,
      p_what: b.what,
      p_on: b.on,
    });
    return c.json(await view(c.env, await open(c.env, b.token), user));
  });

  return app;
}
