import { Hono } from 'hono';
import { z } from 'zod';
import {
  AdjustmentSchema,
  convertShares,
  formatMoney,
  validRate,
  Platform,
  ReceiptItemSchema,
  splitBill,
  TranslationSchema,
  TreatSchema,
  validPortion,
  validTreat,
} from '@zeno/core';
import type { AppEnv, AuthUser, Env } from '../env';
import { assertMfa, requireUser } from '../lib/auth';
import { randomToken, sha256Hex } from '../lib/crypto';
import { esc, layout, sendEmail } from '../lib/email';
import { ApiError, badRequest, notFound, parseJson, parseQuery } from '../lib/http';
import { burst } from '../lib/limits';
import { serviceClient, userClient } from '../lib/supabase';
import { avatarsFor } from '../lib/avatars';
import { findByUsername, normaliseUsername, usernamesFor } from '../lib/usernames';
import { resolveTier } from '../lib/tier';

const ParticipantInput = z.object({
  /** Existing participant id when editing a saved bill (keeps links and invites). */
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(40),
  colourIndex: z.number().int().min(0).max(11).default(0),
  isOwner: z.boolean().default(false),
  isPayer: z.boolean().default(false),
  paid: z.boolean().default(false),
});

/**
 * Converting into another currency is part of Plus. A bill saved with a
 * conversion before (or by someone who has since left Plus) can still be
 * edited with the same conversion currency.
 */
export async function assertFxAllowed(
  env: Env,
  user: AuthUser,
  fx: { currency: string } | null,
  billId: string | null,
): Promise<void> {
  if (!fx) return;
  if ((await resolveTier(env, user)) === 'paid') return;
  if (billId) {
    const { data } = await serviceClient(env)
      .from('bills')
      .select('fx_currency, owner_id')
      .eq('id', billId)
      .maybeSingle();
    if (data && data.owner_id === user.id && data.fx_currency === fx.currency) return;
  }
  throw new ApiError(403, 'plus_required');
}

export const BillInput = z
  .object({
    merchant: z.string().trim().max(120).nullable().default(null),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .default(null),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullable()
      .default(null),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .default('SGD'),
    category: z.string().trim().max(40).nullable().default(null),
    items: z.array(ReceiptItemSchema).min(1).max(200),
    subtotalCents: z.number().int().nullable().default(null),
    adjustments: z.array(AdjustmentSchema).max(20).default([]),
    totalCents: z.number().int().min(-100_000_000).max(100_000_000),
    participants: z.array(ParticipantInput).min(1).max(30),
    /** For each item index, the participant indexes who shared it. */
    allocations: z.array(z.array(z.number().int().min(0).max(29)).max(30)).max(200),
    /** Fixed parts of an item ("2 of 3 beers"). People on an item without one share the rest equally. */
    portions: z
      .array(
        z.object({
          item: z.number().int().min(0).max(199),
          participant: z.number().int().min(0).max(29),
          num: z.number().int(),
          den: z.number().int(),
        }),
      )
      .max(6000)
      .default([]),
    splitMode: z.enum(['items', 'even']).default('items'),
    /** Someone's treat: who pays nothing, and who shares their cost. */
    treat: TreatSchema.nullable().default(null),
    /** Set while the names are translations; each item has its own printed name. */
    translation: TranslationSchema.nullable().default(null),
    status: z.enum(['open', 'settled']).default('open'),
    platform: Platform.default('pwa'),
    /** Settle in another currency: shares are converted at this rate (to per one unit of `currency`). */
    fx: z
      .object({
        currency: z.string().regex(/^[A-Z]{3}$/),
        rate: z.number().refine(validRate, 'rate out of range'),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .default(null),
        source: z.enum(['reference', 'market', 'manual']),
      })
      .nullable()
      .default(null),
  })
  .superRefine((b, ctx) => {
    if (b.fx && b.fx.currency === b.currency) {
      ctx.addIssue({ code: 'custom', message: 'convert to a different currency', path: ['fx'] });
    }
    if (b.participants.filter((p) => p.isOwner).length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one participant must be the owner',
        path: ['participants'],
      });
    }
    const ids = b.participants.flatMap((p) => (p.id ? [p.id] : []));
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', message: 'duplicate participant id', path: ['participants'] });
    }
    if (b.participants.filter((p) => p.isPayer).length > 1) {
      ctx.addIssue({ code: 'custom', message: 'at most one payer', path: ['participants'] });
    }
    if (b.splitMode === 'items' && b.allocations.length !== b.items.length) {
      ctx.addIssue({ code: 'custom', message: 'one allocation entry per item', path: ['allocations'] });
    }
    b.allocations.forEach((who, i) =>
      who.forEach((p) => {
        if (p >= b.participants.length)
          ctx.addIssue({ code: 'custom', message: 'unknown participant', path: ['allocations', i] });
      }),
    );
    const n = b.participants.length;
    b.adjustments.forEach((a, i) => {
      if (!a.credit) return;
      const rest = Array.isArray(a.credit.rest) ? a.credit.rest : [];
      if (a.kind !== 'discount' || a.credit.to >= n || rest.some((p) => p >= n || p === a.credit!.to))
        ctx.addIssue({ code: 'custom', message: 'invalid credit', path: ['adjustments', i] });
    });
    if (b.treat) {
      const everyone = [...b.treat.who, ...(b.treat.by ?? [])];
      if (
        everyone.some((p) => p >= n) ||
        new Set(everyone).size !== everyone.length ||
        !validTreat(b.treat, n)
      )
        ctx.addIssue({ code: 'custom', message: 'invalid treat', path: ['treat'] });
    }
    const seen = new Set<string>();
    b.portions.forEach((p, i) => {
      const key = `${p.item}:${p.participant}`;
      if (!validPortion(p) || seen.has(key) || !b.allocations[p.item]?.includes(p.participant))
        ctx.addIssue({ code: 'custom', message: 'invalid portion', path: ['portions', i] });
      seen.add(key);
    });
  });
export type BillInput = z.infer<typeof BillInput>;

/** Compute shares server-side so stored amounts always match the items. */
export function buildBillPayload(b: BillInput) {
  const ids = b.participants.map((_, i) => `p${i}`);
  const payer = b.participants.findIndex((p) => p.isPayer);
  const payerId = payer >= 0 ? ids[payer] : ids[b.participants.findIndex((p) => p.isOwner)];
  const part = new Map(b.portions.map((p) => [`${p.item}:${p.participant}`, { num: p.num, den: p.den }]));
  const result = splitBill({
    items: b.items.map((it, i) => ({
      name: it.name,
      totalCents: it.totalCents,
      assignees: [...new Set(b.allocations[i] ?? [])].map((p) => ids[p]!),
      portions: Object.fromEntries((b.allocations[i] ?? []).map((p) => [ids[p]!, part.get(`${i}:${p}`)])),
    })),
    adjustments: b.adjustments,
    totalCents: b.totalCents,
    even: b.splitMode === 'even',
    participants: ids,
    payerId,
    treat: b.treat,
  });
  if (!result.complete) {
    throw new ApiError(400, 'items_unassigned', undefined, { items: result.unassignedItemIndexes });
  }
  const shares = result.shares.map((s) => ({
    shareCents: s.shareCents,
    itemsCents: s.itemsCents,
    adjustmentsCents: b.splitMode === 'even' ? 0 : s.shareCents - s.itemsCents,
  }));

  // Converted shares add up exactly to the converted total (largest remainder).
  const fx = b.fx
    ? convertShares(
        shares.map((s) => s.shareCents),
        b.totalCents,
        b.currency,
        b.fx.currency,
        b.fx.rate,
      )
    : null;

  return {
    merchant: b.merchant,
    receiptDate: b.date,
    fx:
      b.fx && fx
        ? {
            currency: b.fx.currency,
            rate: b.fx.rate,
            date: b.fx.date,
            source: b.fx.source,
            totalCents: fx.totalCents,
          }
        : null,
    receiptTime: b.time,
    currency: b.currency,
    category: b.category,
    subtotalCents: b.subtotalCents,
    totalCents: b.totalCents,
    adjustments: b.adjustments,
    treat: validTreat(b.treat, b.participants.length),
    translation: b.translation,
    splitMode: b.splitMode,
    status: b.status,
    platform: b.platform,
    items: b.items.map((it, position) => ({
      position,
      name: it.name,
      qty: it.qty,
      totalCents: it.totalCents,
      unitPriceCents: it.unitPriceCents ?? null,
      discountCents: it.discountCents ?? 0,
      printed: it.printed && it.printed !== it.name ? it.printed : null,
    })),
    participants: b.participants.map((p, position) => ({
      position,
      id: p.id ?? null,
      name: p.name,
      colourIndex: p.colourIndex,
      isOwner: p.isOwner,
      isPayer: payer >= 0 ? position === payer : p.isOwner,
      paid: p.paid || (payer >= 0 ? position === payer : p.isOwner),
      ...shares[position]!,
      fxShareCents: fx ? fx.shares[position]! : null,
    })),
    allocations:
      b.splitMode === 'items'
        ? b.allocations.flatMap((who, item) =>
            [...new Set(who)].map((participant) => ({
              item,
              participant,
              ...part.get(`${item}:${participant}`),
            })),
          )
        : [],
  };
}

async function requireOwnerBill(env: Env, user: AuthUser, billId: string) {
  const { data } = await serviceClient(env)
    .from('bills')
    .select('id, owner_id, merchant, currency, receipt_date, fx_currency')
    .eq('id', billId)
    .maybeSingle();
  if (!data || data.owner_id !== user.id) throw notFound();
  return data as {
    id: string;
    owner_id: string;
    fx_currency: string | null;
    merchant: string | null;
    currency: string;
    receipt_date: string | null;
  };
}

/** The bill's claim link, with the lines of people who said they've paid. Null when there isn't one. */
async function linkForBill(env: Env, billId: string) {
  const { data } = await serviceClient(env)
    .from('bill_links')
    .select('id, state, expires_at, bill_link_people (participant_id, said_paid_at)')
    .eq('bill_id', billId)
    .maybeSingle();
  if (!data) return null;
  const people = (data.bill_link_people ?? []) as {
    participant_id: string | null;
    said_paid_at: string | null;
  }[];
  return {
    id: data.id as string,
    state: data.state as 'open' | 'locked',
    expiresAt: data.expires_at as string,
    saidPaid: people.filter((p) => p.said_paid_at && p.participant_id).map((p) => p.participant_id!),
  };
}

function rpcError(error: { code?: string; message?: string } | null): never {
  if (error?.message?.includes('mfa_required')) throw new ApiError(403, 'mfa_required');
  if (error?.code === 'P0002') throw notFound();
  if (error?.code === '22023') throw badRequest(error.message);
  throw new ApiError(500, 'database_error');
}

export function billRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(), burst('API_BURST'));
  app.use('*', async (c, next) => {
    await assertMfa(c.env, c.get('user'));
    await next();
  });

  app.get('/', async (c) => {
    const q = parseQuery(
      c,
      z.object({
        scope: z.enum(['all', 'mine', 'shared']).default('all'),
        limit: z.coerce.number().int().min(1).max(100).default(30),
        before: z.string().datetime().optional(),
      }),
    );
    let query = userClient(c.env, c.get('user').token)
      .from('my_bills')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(q.limit);
    if (q.scope === 'mine') query = query.eq('is_owner', true);
    if (q.scope === 'shared') query = query.eq('is_owner', false);
    if (q.before) query = query.lt('created_at', q.before);
    const { data, error } = await query;
    if (error) rpcError(error);
    // Requests show who sent them by username too.
    const others = (data ?? []).filter((b) => !b.is_owner).map((b) => b.owner_id as string);
    const names = await usernamesFor(c.env, others);
    return c.json({
      bills: (data ?? []).map((b) =>
        b.is_owner ? b : { ...b, owner_username: names.get(b.owner_id) ?? null },
      ),
    });
  });

  app.post('/', async (c) => {
    const body = await parseJson(c, BillInput);
    await assertFxAllowed(c.env, c.get('user'), body.fx, null);
    const payload = buildBillPayload(body);
    const { data, error } = await serviceClient(c.env).rpc('save_bill', {
      p_owner: c.get('user').id,
      p_bill: payload,
    });
    if (error) rpcError(error);
    return c.json({ id: data }, 201);
  });

  /**
   * Several bills at once, for one total per person. Only bills you can already
   * open. People with a Zeno account get a label that matches across these
   * bills (so "Ben" and "Benjamin" can be the same person) but isn't their id.
   */
  app.post('/combine', async (c) => {
    const { ids } = await parseJson(c, z.object({ ids: z.array(z.string().uuid()).min(1).max(20) }));
    const me = c.get('user').id;
    const db = userClient(c.env, c.get('user').token);
    const [bills, people] = await Promise.all([
      db.from('bills').select('*').in('id', ids),
      db
        .from('bill_participants')
        .select(
          'id, bill_id, position, display_name, colour_index, user_id, invite_status, share_cents, paid_at, fx_share_cents',
        )
        .in('bill_id', ids)
        .order('position'),
    ]);
    if (bills.error) rpcError(bills.error);
    if (people.error) rpcError(people.error);
    const labels = new Map<string, string>();
    const label = (userId: string | null) => {
      if (!userId) return null;
      if (!labels.has(userId)) labels.set(userId, `account-${labels.size + 1}`);
      return labels.get(userId)!;
    };
    const out = (bills.data ?? []).flatMap((b) => {
      const own = b.owner_id === me;
      const on = (people.data ?? []).filter((p) => p.bill_id === b.id);
      // A bill you haven't accepted yet isn't yours to add up.
      if (!own && !on.some((p) => p.user_id === me && p.invite_status === 'accepted')) return [];
      const fx = !!b.fx_currency && b.fx_total_cents != null && on.every((p) => p.fx_share_cents != null);
      const payer = b.payer_participant_id ?? on.find((p) => p.user_id === b.owner_id)?.id ?? null;
      return [
        {
          id: b.id as string,
          merchant: b.merchant as string | null,
          date: (b.receipt_date ?? String(b.created_at).slice(0, 10)) as string,
          currency: (fx ? b.fx_currency : b.currency) as string,
          totalCents: Number(fx ? b.fx_total_cents : b.total_cents),
          people: on.map((p) => ({
            id: p.id as string,
            account: label(p.user_id as string | null),
            name: p.display_name as string,
            colourIndex: p.colour_index as number,
            isMe: p.user_id === me,
            isPayer: p.id === payer,
            cents: Number(fx ? p.fx_share_cents : p.share_cents),
            paid: p.paid_at != null || p.id === payer,
            canMark: own || (p.user_id === me && p.invite_status === 'accepted'),
          })),
        },
      ];
    });
    return c.json({ bills: ids.flatMap((id) => out.filter((b) => b.id === id)) });
  });

  /** Tick off shares across several bills in one go. Lines you can't change are left alone. */
  app.post('/mark-paid', async (c) => {
    const { participants } = await parseJson(
      c,
      z.object({ participants: z.array(z.string().uuid()).min(1).max(600) }),
    );
    const { data, error } = await userClient(c.env, c.get('user').token).rpc('set_participants_paid', {
      p_ids: participants,
    });
    if (error) rpcError(error);
    return c.json({ marked: Number(data) });
  });

  app.get('/:id', async (c) => {
    const id = z.string().uuid().safeParse(c.req.param('id'));
    if (!id.success) throw notFound();
    const db = userClient(c.env, c.get('user').token);
    const { data: bill } = await db.from('bills').select('*').eq('id', id.data).maybeSingle();
    if (!bill) throw notFound();
    const [items, participants] = await Promise.all([
      // Every item column (incl. discount_cents): reads the same before and after a column is added.
      db.from('bill_items').select('*').eq('bill_id', id.data).order('position'),
      db
        .from('bill_participants')
        .select(
          'id, position, display_name, colour_index, user_id, invite_status, share_cents, items_cents, adjustments_cents, paid_at, fx_share_cents',
        )
        .eq('bill_id', id.data)
        .order('position'),
    ]);
    const itemIds = (items.data ?? []).map((i) => i.id);
    const allocations = itemIds.length
      ? await db.from('bill_allocations').select('*').in('bill_item_id', itemIds)
      : { data: [] };
    const me = c.get('user').id;
    // Pictures of the Zeno accounts on this bill (everyone here can already see their names).
    const avatars = await avatarsFor(
      c.env,
      (participants.data ?? []).map((p) => p.user_id as string).filter(Boolean),
    );
    return c.json({
      bill,
      isOwner: bill.owner_id === me,
      // The claim link this bill came from: who says they've paid, for the owner only.
      link: bill.owner_id === me ? await linkForBill(c.env, id.data) : null,
      items: items.data ?? [],
      // Never expose other people's account ids to participants
      participants: (participants.data ?? []).map((p) => ({
        ...p,
        user_id: undefined,
        isMe: p.user_id === me,
        isLinked: p.user_id != null,
        avatarUrl: p.user_id ? (avatars.get(p.user_id) ?? null) : null,
      })),
      allocations: allocations.data ?? [],
    });
  });

  app.put('/:id', async (c) => {
    const id = z.string().uuid().safeParse(c.req.param('id'));
    if (!id.success) throw notFound();
    const body = await parseJson(c, BillInput);
    await assertFxAllowed(c.env, c.get('user'), body.fx, id.data);
    const { error } = await serviceClient(c.env).rpc('save_bill', {
      p_owner: c.get('user').id,
      p_bill: buildBillPayload(body),
      p_bill_id: id.data,
    });
    if (error) rpcError(error);
    return c.json({ id: id.data });
  });

  app.delete('/:id', async (c) => {
    const id = z.string().uuid().safeParse(c.req.param('id'));
    if (!id.success) throw notFound();
    const { error, count } = await userClient(c.env, c.get('user').token)
      .from('bills')
      .delete({ count: 'exact' })
      .eq('id', id.data);
    if (error) rpcError(error);
    if (!count) throw notFound();
    return c.body(null, 204);
  });

  /**
   * Link a participant to a Zeno account: a friend (by id) or anyone by email.
   * The response is the same whether or not the email has an account, so this
   * cannot be used to discover who uses Zeno.
   */
  app.post('/:id/participants/:pid/link', burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    const billId = z.string().uuid().parse(c.req.param('id'));
    const pid = z.string().uuid().parse(c.req.param('pid'));
    const body = await parseJson(
      c,
      z.union([
        z.object({ friendId: z.string().uuid() }),
        z.object({ username: z.string().trim().max(40) }),
        z.object({ email: z.string().trim().email().max(254) }),
      ]),
    );
    const bill = await requireOwnerBill(c.env, user, billId);
    const svc = serviceClient(c.env);
    const { data: participant } = await svc
      .from('bill_participants')
      .select('id, user_id, display_name, share_cents, fx_share_cents')
      .eq('id', pid)
      .eq('bill_id', billId)
      .maybeSingle();
    if (!participant) throw notFound();
    if (participant.user_id === user.id) throw badRequest('cannot_link_self');

    const { data: owner } = await svc.from('profiles').select('display_name').eq('id', user.id).maybeSingle();
    const ownerName = owner?.display_name || 'A friend';
    // In the currency the group settles in, with the receipt's amount alongside.
    const share =
      bill.fx_currency && participant.fx_share_cents != null
        ? `${formatMoney(Number(participant.fx_share_cents), bill.fx_currency)} (${formatMoney(Number(participant.share_cents), bill.currency)})`
        : formatMoney(Number(participant.share_cents), bill.currency);
    const place = bill.merchant || 'a bill';

    if ('friendId' in body || 'username' in body) {
      // Friends and usernames point at a known account, so link straight away (still pending their accept).
      let target: string;
      if ('friendId' in body) {
        target = body.friendId;
        if (target === user.id) throw badRequest('cannot_link_self');
        const [a, b] = [user.id, target].sort();
        const { data: f } = await svc
          .from('friendships')
          .select('user_a')
          .eq('user_a', a!)
          .eq('user_b', b!)
          .maybeSingle();
        if (!f) throw notFound('not_a_friend');
      } else {
        const username = normaliseUsername(body.username);
        const found = username ? await findByUsername(c.env, username) : null;
        if (!found) throw notFound('username_not_found');
        target = found.id;
        if (target === user.id) throw badRequest('cannot_link_self');
      }
      const { error } = await svc
        .from('bill_participants')
        .update({ user_id: target, invite_status: 'pending' })
        .eq('id', pid)
        .is('user_id', null);
      if (error) {
        // unique (bill_id, user_id): that person is already on this bill
        if (error.code === '23505') throw new ApiError(409, 'already_on_bill');
        throw new ApiError(500, 'database_error');
      }
      const { data: u } = await svc.auth.admin.getUserById(target);
      const email = u.user?.email ?? null;
      if (email) {
        c.executionCtx.waitUntil(
          sendEmail(c.env, {
            to: email,
            subject: `${ownerName} added you to ${place} on Zeno`,
            text: `${ownerName} added you to ${place}. Your share is ${share}. Open Zeno to accept it into your history: ${c.env.APP_ORIGIN}/shared`,
            html: layout(
              'A bill was shared with you',
              `<p style="font-size:16px;line-height:1.5">${esc(ownerName)} added you to <strong>${esc(place)}</strong>. Your share is <strong>${esc(share)}</strong>.</p>
               <p><a href="${c.env.APP_ORIGIN}/shared" style="display:inline-block;background:#1F1D1A;color:#FFFDF8;padding:12px 18px;border-radius:999px;text-decoration:none">Open Zeno</a></p>
               <p style="font-size:13px;color:#5A544A">Not you? Ignore this email or choose "Not me" in the app.</p>`,
            ),
          }).then(() => undefined),
        );
      }
      return c.json({ status: 'requested' });
    }

    // Email: always a one-time invite link, whether or not the address has an
    // account. Nothing about the participant changes until the link is claimed,
    // so neither the response nor the bill reveals who uses Zeno.
    if (participant.user_id) throw new ApiError(409, 'already_linked');
    const email = body.email.toLowerCase();
    const token = randomToken(32);
    await svc.from('bill_invites').delete().eq('participant_id', pid);
    const { error } = await svc.from('bill_invites').insert({
      participant_id: pid,
      email,
      token_hash: await sha256Hex(token),
      created_by: user.id,
    });
    if (error) throw new ApiError(500, 'database_error');
    const link = `${c.env.APP_ORIGIN}/invite#${token}`;
    c.executionCtx.waitUntil(
      sendEmail(c.env, {
        to: email,
        subject: `${ownerName} split ${place} with you on Zeno`,
        text: `${ownerName} split ${place} with you on Zeno. Your share is ${share}. Open it to keep it in your history: ${link} (link expires in 14 days)`,
        html: layout(
          'A bill was split with you',
          `<p style="font-size:16px;line-height:1.5">${esc(ownerName)} split <strong>${esc(place)}</strong> with you. Your share is <strong>${esc(share)}</strong>.</p>
           <p><a href="${link}" style="display:inline-block;background:#1F1D1A;color:#FFFDF8;padding:12px 18px;border-radius:999px;text-decoration:none">See the bill on Zeno</a></p>
           <p style="font-size:13px;color:#5A544A">This link expires in 14 days. If you weren't there, you can ignore this email.</p>`,
        ),
      }).then(() => undefined),
    );
    return c.json({ status: 'requested' });
  });

  return app;
}

/** Participant-side actions and invite links. */
export function participantRoutes() {
  const app = new Hono<AppEnv>();
  // Mounted at /v1, so scope the middleware to these paths only (a '*' here
  // would also run on /v1/webhooks, /v1/admin and everything else).
  for (const path of [
    '/participants/*',
    '/invites/*',
    '/friends',
    '/friends/*',
    '/people/*',
    '/recent-people',
    '/recent-people/*',
  ])
    app.use(path, requireUser(), burst('API_BURST'));

  /**
   * People you added to your recent bills, newest first and one entry per
   * name, so the next split can add them again in a tap. Only from bills you
   * own; Zeno accounts come with their username (and photo).
   */
  app.get('/recent-people', async (c) => {
    const user = c.get('user');
    if (user.isAnonymous) return c.json({ people: [] });
    await assertMfa(c.env, user);
    const svc = serviceClient(c.env);
    const { data: hiddenRows } = await svc
      .from('recent_people_hidden')
      .select('person_key, hidden_at')
      .eq('user_id', user.id);
    const hidden = new Map(
      (hiddenRows ?? []).map((h) => [h.person_key as string, Date.parse(h.hidden_at as string)]),
    );
    const clearedAt = hidden.get('*');
    let billsQuery = svc
      .from('bills')
      .select('id, created_at')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: false })
      .limit(40);
    if (clearedAt) billsQuery = billsQuery.gt('created_at', new Date(clearedAt).toISOString());
    const { data: bills } = await billsQuery;
    const ids = (bills ?? []).map((b) => b.id as string);
    if (ids.length === 0) return c.json({ people: [] });
    const order = new Map(ids.map((id, i) => [id, i]));
    const created = new Map((bills ?? []).map((b) => [b.id as string, Date.parse(b.created_at as string)]));
    const { data: rows } = await svc
      .from('bill_participants')
      .select('bill_id, display_name, user_id')
      .in('bill_id', ids)
      .limit(1000);
    const seen = new Map<string, { key: string; name: string; userId: string | null; rank: number }>();
    for (const r of rows ?? []) {
      if (r.user_id === user.id) continue;
      const name = String(r.display_name ?? '').trim();
      if (!name) continue;
      const key = r.user_id ? `u:${r.user_id}` : `n:${name.toLowerCase().slice(0, 60)}`;
      // Cleared: only a bill made after it was cleared brings them back.
      const hiddenAt = hidden.get(key);
      if (hiddenAt != null && (created.get(r.bill_id as string) ?? 0) <= hiddenAt) continue;
      const rank = order.get(r.bill_id as string) ?? 999;
      const prev = seen.get(key);
      if (!prev || rank < prev.rank)
        seen.set(key, { key, name, userId: (r.user_id as string) ?? null, rank });
    }
    const list = [...seen.values()].sort((a, b) => a.rank - b.rank).slice(0, 20);
    const userIds = list.map((p) => p.userId).filter(Boolean) as string[];
    const [names, avatars] = await Promise.all([usernamesFor(c.env, userIds), avatarsFor(c.env, userIds)]);
    return c.json({
      people: list.map((p) => ({
        key: p.key,
        name: p.name,
        username: p.userId ? (names.get(p.userId) ?? null) : null,
        avatarUrl: p.userId ? (avatars.get(p.userId) ?? null) : null,
      })),
    });
  });

  /** Clear everyone from "Previously added" (bills made later still suggest people). */
  app.delete('/recent-people', async (c) => {
    const user = c.get('user');
    if (user.isAnonymous) return c.body(null, 204);
    await assertMfa(c.env, user);
    const svc = serviceClient(c.env);
    const now = new Date().toISOString();
    const { error } = await svc
      .from('recent_people_hidden')
      .upsert({ user_id: user.id, person_key: '*', hidden_at: now }, { onConflict: 'user_id,person_key' });
    if (error) rpcError(error);
    await svc.from('recent_people_hidden').delete().eq('user_id', user.id).neq('person_key', '*');
    return c.body(null, 204);
  });

  /** Clear one person from "Previously added". */
  app.delete('/recent-people/:key', async (c) => {
    const user = c.get('user');
    if (user.isAnonymous) return c.body(null, 204);
    await assertMfa(c.env, user);
    const key = z
      .string()
      .regex(/^(u:[0-9a-f-]{36}|n:.{1,60})$/)
      .safeParse(c.req.param('key'));
    if (!key.success) throw badRequest('invalid_key');
    const { error } = await serviceClient(c.env)
      .from('recent_people_hidden')
      .upsert(
        { user_id: user.id, person_key: key.data, hidden_at: new Date().toISOString() },
        { onConflict: 'user_id,person_key' },
      );
    if (error) rpcError(error);
    return c.body(null, 204);
  });

  /**
   * Find someone by their exact username, to add them to a bill. Only the
   * display name comes back (no id, email or photo), so the person can be
   * confirmed without revealing more.
   */
  app.get('/people/:username', async (c) => {
    const user = c.get('user');
    if (user.isAnonymous) throw new ApiError(403, 'account_required');
    await assertMfa(c.env, user);
    const username = normaliseUsername(c.req.param('username'));
    const found = username ? await findByUsername(c.env, username) : null;
    if (!found || found.id === user.id) throw notFound(found ? 'cannot_link_self' : 'username_not_found');
    return c.json({ username: found.username, name: found.display_name ?? found.username });
  });

  app.post('/participants/:pid/respond', async (c) => {
    const pid = z.string().uuid().parse(c.req.param('pid'));
    const { action } = await parseJson(c, z.object({ action: z.enum(['accept', 'decline', 'leave']) }));
    const { data, error } = await userClient(c.env, c.get('user').token).rpc('respond_to_bill', {
      p_participant_id: pid,
      p_action: action,
    });
    if (error) rpcError(error);
    return c.json({ status: data });
  });

  app.post('/participants/:pid/paid', async (c) => {
    const pid = z.string().uuid().parse(c.req.param('pid'));
    const { paid } = await parseJson(c, z.object({ paid: z.boolean() }));
    const { data, error } = await userClient(c.env, c.get('user').token).rpc('set_participant_paid', {
      p_participant_id: pid,
      p_paid: paid,
    });
    if (error) rpcError(error);
    return c.json({ paidAt: data });
  });

  /** Claim an emailed invite after signing in; the bill then waits for the user to accept. */
  app.post('/invites/claim', burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { token } = await parseJson(c, z.object({ token: z.string().min(20).max(100) }));
    const svc = serviceClient(c.env);
    const { data: invite } = await svc
      .from('bill_invites')
      .select('id, participant_id, expires_at, resolved_at, created_by')
      .eq('token_hash', await sha256Hex(token))
      .maybeSingle();
    if (!invite || invite.resolved_at || Date.parse(invite.expires_at) < Date.now())
      throw notFound('invite_invalid');
    if (invite.created_by === user.id) throw badRequest('cannot_link_self');
    const { data: participant, error } = await svc
      .from('bill_participants')
      .update({ user_id: user.id, invite_status: 'pending' })
      .eq('id', invite.participant_id)
      .is('user_id', null)
      .select('id, bill_id')
      .maybeSingle();
    if (error?.code === '23505') throw new ApiError(409, 'already_on_bill');
    if (!participant) throw notFound('invite_invalid');
    await svc
      .from('bill_invites')
      .update({ resolved_at: new Date().toISOString(), email: null })
      .eq('id', invite.id);
    return c.json({ billId: participant.bill_id, participantId: participant.id });
  });

  /**
   * Remove someone from your Zeno friends. Bills you share stay as they are;
   * accepting another bill from each other makes you friends again.
   */
  app.delete('/friends/:id', async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const id = z.string().uuid().safeParse(c.req.param('id'));
    if (!id.success || id.data === user.id) throw notFound();
    const [a, b] = [user.id, id.data].sort();
    const { error, count } = await serviceClient(c.env)
      .from('friendships')
      .delete({ count: 'exact' })
      .eq('user_a', a!)
      .eq('user_b', b!);
    if (error) rpcError(error);
    if (!count) throw notFound('not_friends');
    return c.body(null, 204);
  });

  /** Friends (people who accepted a bill from you, or whose bill you accepted). */
  app.get('/friends', async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    const { data: rows, error } = await userClient(c.env, user.token)
      .from('friendships')
      .select('user_a, user_b');
    if (error) rpcError(error);
    const ids = (rows ?? []).map((r) => (r.user_a === user.id ? r.user_b : r.user_a));
    if (ids.length === 0) return c.json({ friends: [] });
    const [{ data: profiles }, avatars] = await Promise.all([
      serviceClient(c.env).from('profiles').select('id, display_name, username').in('id', ids),
      avatarsFor(c.env, ids),
    ]);
    return c.json({
      friends: (profiles ?? []).map((p) => ({
        id: p.id,
        name: p.display_name ?? 'Zeno friend',
        username: p.username ?? null,
        avatarUrl: avatars.get(p.id) ?? null,
      })),
    });
  });

  return app;
}
