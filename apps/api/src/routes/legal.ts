import {
  FaqItemsSchema,
  LEGAL_DOCS,
  LegalBodySchema,
  MIN_NOTICE_DAYS,
  noticeDays,
  SummarySchema,
  type FaqItem,
  type LegalDoc,
} from '@zeno/core';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { assertMfa, assertRecentTotp, requireAdmin, requireUser } from '../lib/auth';
import { ApiError, badRequest, notFound, parseJson } from '../lib/http';
import {
  publicVersion,
  sendLegalEmails,
  splitVersions,
  VERSION_COLUMNS,
  verifyResendSignature,
  type VersionRow,
} from '../lib/legal';
import { markTermsAccepted } from '../lib/legal-gate';
import { burst } from '../lib/limits';
import { rebuildSite } from '../lib/site-rebuild';
import { serviceClient } from '../lib/supabase';
import { audit, emailsFor } from './admin';

const Doc = z.enum(LEGAL_DOCS);
const Id = z.string().uuid();
const EDIT_LEGAL = ['owner', 'compliance'] as const;
const EDIT_FAQ = ['owner', 'compliance', 'support'] as const;
const READ = ['owner', 'support', 'compliance', 'viewer'] as const;
const SEES_STAFF: string[] = ['owner', 'compliance'];

function dbError(where: string, error: { code?: string; message?: string }): never {
  console.error(where, error.code, error.message);
  const m = error.message ?? '';
  if (error.code === '40001' || m.includes('draft_changed')) throw new ApiError(409, 'draft_changed');
  if (error.code === 'P0002') throw notFound(m.includes('no_draft') ? 'no_draft' : 'not_found');
  if (error.code === '22023') {
    const code = m.match(/^[a-z_]+/)?.[0] ?? 'invalid';
    throw badRequest(code);
  }
  if (error.code === '23505') throw new ApiError(409, 'draft_exists');
  throw new ApiError(500, 'database_error');
}

/** Run work after the response where the platform allows (Workers), else inline. */
function later(c: Context<AppEnv>, p: Promise<unknown>) {
  const safe = p.catch((e) => console.error('background_failed', (e as Error).message));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // No execution context (tests): let it run.
  }
}

async function loadVersions(c: Context<AppEnv>, doc?: LegalDoc): Promise<VersionRow[]> {
  let q = serviceClient(c.env).from('legal_versions').select(VERSION_COLUMNS);
  if (doc) q = q.eq('doc', doc);
  const { data, error } = await q.order('seq', { ascending: false, nullsFirst: true }).limit(400);
  if (error) dbError('legal_load_failed', error);
  return (data ?? []) as VersionRow[];
}

const publicFaq = (items: FaqItem[]) =>
  items.filter((i) => i.visible).map((i) => ({ id: i.id, q: i.q, a: i.a, privacyLink: i.privacyLink }));

// ---------------------------------------------------------------------------
// Public: the landing site's build and the app (guests)
// ---------------------------------------------------------------------------
export function publicLegalRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', burst('API_BURST'));

  /** Every published version of both pages, for the landing site build. */
  app.get('/legal', async (c) => {
    const rows = await loadVersions(c);
    const docs = Object.fromEntries(
      LEGAL_DOCS.map((doc) => {
        const { current, upcoming, published } = splitVersions(rows.filter((r) => r.doc === doc));
        return [
          doc,
          {
            current: current ? publicVersion(current) : null,
            upcoming: upcoming ? publicVersion(upcoming) : null,
            versions: published.map((v) => publicVersion(v)),
          },
        ];
      }),
    );
    c.header('Cache-Control', 'public, max-age=60');
    return c.json({ docs });
  });

  /** Recent important changes with an in-app notice, for guests (who have no account to remember them). */
  app.get('/legal/notices', async (c) => {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data, error } = await serviceClient(c.env)
      .from('legal_versions')
      .select(VERSION_COLUMNS)
      .eq('status', 'published')
      .eq('kind', 'material')
      .eq('notice_app', true)
      .gt('effective_at', since)
      .order('seq', { ascending: false })
      .limit(10);
    if (error) dbError('legal_notices_failed', error);
    const latest = LEGAL_DOCS.flatMap((doc) => {
      const v = ((data ?? []) as VersionRow[]).find((r) => r.doc === doc);
      return v ? [{ ...publicVersion(v, false), doc }] : [];
    });
    c.header('Cache-Control', 'public, max-age=300');
    return c.json({ notices: latest });
  });

  app.get('/faq', async (c) => {
    const { data, error } = await serviceClient(c.env)
      .from('faq_revisions')
      .select('items, published_at')
      .eq('status', 'published')
      .order('published_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) dbError('faq_load_failed', error);
    const items = FaqItemsSchema.safeParse(data?.items ?? []);
    if (!items.success) {
      console.error('faq_invalid_in_db');
      throw new ApiError(500, 'faq_invalid');
    }
    c.header('Cache-Control', 'public, max-age=60');
    return c.json({ items: publicFaq(items.data), publishedAt: data?.published_at ?? null });
  });

  return app;
}

// ---------------------------------------------------------------------------
// Signed-in: notices and acceptance
// ---------------------------------------------------------------------------
export function meLegalRoutes() {
  const app = new Hono<AppEnv>();

  app.get('/', requireUser(), async (c) => {
    await assertMfa(c.env, c.get('user'));
    const { data, error } = await serviceClient(c.env).rpc('legal_pending', { p_user: c.get('user').id });
    if (error) dbError('legal_pending_failed', error);
    return c.json(data);
  });

  app.post('/:id', requireUser(), burst('API_BURST'), async (c) => {
    const id = Id.parse(c.req.param('id'));
    const body = await parseJson(
      c,
      z.object({
        action: z.enum(['seen', 'accepted']),
        platform: z.enum(['pwa', 'desktop', 'ios', 'android']).default('pwa'),
      }),
    );
    const user = c.get('user');
    // Recording acceptance speaks for the person: the same sign-in strength as the rest of their account.
    await assertMfa(c.env, user);
    const { error } = await serviceClient(c.env).rpc('legal_acknowledge', {
      p_user: user.id,
      p_version: id,
      p_action: body.action,
      p_platform: body.platform,
    });
    if (error) dbError('legal_ack_failed', error);
    const { data } = await serviceClient(c.env).rpc('legal_pending', { p_user: user.id });
    const pending = (data as { notices: unknown[]; acceptRequired: unknown[] } | null) ?? {
      notices: [],
      acceptRequired: [],
    };
    // Let them straight through only when nothing is left to accept (accepting an old version doesn't count).
    if (body.action === 'accepted' && data && pending.acceptRequired.length === 0) markTermsAccepted(user.id);
    return c.json(pending);
  });

  return app;
}

// ---------------------------------------------------------------------------
// Admin portal
// ---------------------------------------------------------------------------
const Notice = z.object({
  app: z.boolean(),
  email: z.boolean(),
  requireAcceptance: z.boolean(),
});

export function adminLegalRoutes() {
  const app = new Hono<AppEnv>();

  app.get('/legal', requireAdmin([...READ]), async (c) => {
    const svc = serviceClient(c.env);
    const rows = await loadVersions(c);
    const [cap, holders] = await Promise.all([
      svc.from('app_settings').select('value').eq('key', 'legal_email_daily_cap').maybeSingle(),
      svc.rpc('legal_notice_stats', {
        p_version: rows.find((r) => r.status === 'published')?.id ?? '00000000-0000-0000-0000-000000000000',
      }),
    ]);
    // Notice numbers for the latest few important changes.
    const material = rows.filter((r) => r.status === 'published' && r.kind === 'material').slice(0, 6);
    const stats = new Map<string, unknown>();
    await Promise.all(
      material.map(async (v) => {
        const { data } = await svc.rpc('legal_notice_stats', { p_version: v.id });
        stats.set(v.id, data);
      }),
    );
    // Staff emails only for owners and compliance (as in the audit log and staff list).
    const emails = SEES_STAFF.includes(c.get('adminRole'))
      ? await emailsFor(
          c.env,
          rows.flatMap((r) => [r.published_by, r.updated_by]),
        )
      : new Map<string, string>();
    const view = (r: VersionRow) => ({
      id: r.id,
      status: r.status,
      version: r.version,
      kind: r.kind,
      summary: r.summary ?? [],
      effectiveAt: r.effective_at,
      noticeApp: r.notice_app,
      noticeEmail: r.notice_email,
      requireAcceptance: r.require_acceptance,
      earlyReason: r.early_reason,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by ? (emails.get(r.updated_by) ?? null) : null,
      publishedAt: r.published_at,
      publishedBy: r.published_by ? (emails.get(r.published_by) ?? null) : null,
      stats: stats.get(r.id) ?? null,
    });
    const docs = Object.fromEntries(
      LEGAL_DOCS.map((doc) => {
        const mine = rows.filter((r) => r.doc === doc);
        const { current, upcoming, published } = splitVersions(mine);
        const draft = mine.find((r) => r.status === 'draft') ?? null;
        const latest = published[0] ?? null;
        return [
          doc,
          {
            draft: draft ? { ...view(draft), bodyMd: draft.body_md } : null,
            // What a new draft starts from, and what "show changes" compares against.
            latest: latest ? { ...view(latest), bodyMd: latest.body_md } : null,
            currentId: current?.id ?? null,
            upcomingId: upcoming?.id ?? null,
            versions: published.map(view),
          },
        ];
      }),
    );
    const capValue = Number(cap.data?.value);
    return c.json({
      docs,
      emailDailyCap: Number.isInteger(capValue) && capValue > 0 ? capValue : 50,
      accountHolders: (holders.data as { accountHolders?: number } | null)?.accountHolders ?? null,
      minNoticeDays: MIN_NOTICE_DAYS,
    });
  });

  app.get('/legal/versions/:id', requireAdmin([...READ]), async (c) => {
    const id = Id.parse(c.req.param('id'));
    const { data, error } = await serviceClient(c.env)
      .from('legal_versions')
      .select(VERSION_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) dbError('legal_version_failed', error);
    if (!data) throw notFound();
    const v = data as VersionRow;
    return c.json({ id: v.id, doc: v.doc, version: v.version, status: v.status, bodyMd: v.body_md });
  });

  /** Save the draft (autosave). Creates it from the latest version on first save. */
  app.put('/legal/:doc/draft', requireAdmin([...EDIT_LEGAL]), async (c) => {
    const doc = Doc.parse(c.req.param('doc'));
    const body = await parseJson(
      c,
      z.object({
        bodyMd: LegalBodySchema,
        summary: SummarySchema.default([]),
        /** The draft's updatedAt this editor last saw; null when starting a new draft. */
        expected: z.string().datetime({ offset: true }).nullable(),
      }),
    );
    const user = c.get('user');
    const svc = serviceClient(c.env);
    const { data: existing, error: findErr } = await svc
      .from('legal_versions')
      .select('id, updated_at')
      .eq('doc', doc)
      .eq('status', 'draft')
      .maybeSingle();
    if (findErr) dbError('legal_draft_find_failed', findErr);
    if (!existing) {
      if (body.expected) throw new ApiError(409, 'draft_changed');
      await audit(c.env, {
        actor_id: user.id,
        actor_role: c.get('adminRole'),
        action: 'legal.draft_started',
        target_type: 'legal',
        target_id: doc,
        ip_hash: c.get('ipHash'),
      });
      const { data, error } = await svc
        .from('legal_versions')
        .insert({
          doc,
          body_md: body.bodyMd,
          summary: body.summary,
          created_by: user.id,
          updated_by: user.id,
        })
        .select('id, updated_at')
        .single();
      if (error) dbError('legal_draft_create_failed', error);
      return c.json({ id: data.id, updatedAt: data.updated_at });
    }
    if (!body.expected || Date.parse(body.expected) !== Date.parse(existing.updated_at))
      throw new ApiError(409, 'draft_changed');
    const { data, error } = await svc
      .from('legal_versions')
      .update({ body_md: body.bodyMd, summary: body.summary, updated_by: user.id })
      .eq('id', existing.id)
      .eq('status', 'draft')
      .eq('updated_at', existing.updated_at)
      .select('id, updated_at')
      .maybeSingle();
    if (error) dbError('legal_draft_save_failed', error);
    if (!data) throw new ApiError(409, 'draft_changed');
    return c.json({ id: data.id, updatedAt: data.updated_at });
  });

  app.delete('/legal/:doc/draft', requireAdmin([...EDIT_LEGAL]), async (c) => {
    const doc = Doc.parse(c.req.param('doc'));
    const user = c.get('user');
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'legal.draft_discarded',
      target_type: 'legal',
      target_id: doc,
      ip_hash: c.get('ipHash'),
    });
    const { error } = await serviceClient(c.env)
      .from('legal_versions')
      .delete()
      .eq('doc', doc)
      .eq('status', 'draft');
    if (error) dbError('legal_draft_delete_failed', error);
    return c.json({ ok: true });
  });

  app.post('/legal/:doc/publish', requireAdmin([...EDIT_LEGAL]), burst('SENSITIVE_BURST'), async (c) => {
    const doc = Doc.parse(c.req.param('doc'));
    const user = c.get('user');
    assertRecentTotp(user);
    const body = await parseJson(
      c,
      z.object({
        kind: z.enum(['minor', 'material']),
        summary: SummarySchema.default([]),
        effectiveAt: z.string().datetime({ offset: true }).nullable().default(null),
        notice: Notice.default({ app: false, email: false, requireAcceptance: false }),
        earlyReason: z.string().trim().max(500).nullable().default(null),
        expected: z.string().datetime({ offset: true }),
      }),
    );
    const material = body.kind === 'material';
    if (material) {
      if (!body.effectiveAt) throw badRequest('effective_required');
      if (!body.summary.length) throw badRequest('summary_required');
      if (body.notice.requireAcceptance && doc !== 'terms') throw badRequest('accept_terms_only');
      if (noticeDays(body.effectiveAt) < MIN_NOTICE_DAYS && (body.earlyReason ?? '').length < 3)
        throw badRequest('early_reason_required');
    }
    const notice = material ? body.notice : { app: false, email: false, requireAcceptance: false };
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'legal.publish',
      target_type: 'legal',
      target_id: `${doc}:${body.kind}${material ? `@${body.effectiveAt!.slice(0, 10)}` : ''}`.slice(0, 80),
      reason: [
        material
          ? `notice: ${[notice.app && 'app', notice.email && 'email', notice.requireAcceptance && 'accept'].filter(Boolean).join('+') || 'none'}`
          : 'small fix',
        ...(body.earlyReason ? [`short notice: ${body.earlyReason}`] : []),
        ...body.summary,
      ]
        .join(' · ')
        .slice(0, 500),
      ip_hash: c.get('ipHash'),
    });
    const { data, error } = await serviceClient(c.env).rpc('legal_publish', {
      p_doc: doc,
      p_kind: body.kind,
      p_summary: material ? body.summary : [],
      p_effective_at: material ? body.effectiveAt : null,
      p_notice_app: notice.app,
      p_notice_email: notice.email,
      p_require_acceptance: notice.requireAcceptance,
      p_early_reason: material ? body.earlyReason : null,
      p_actor: user.id,
      p_expected: body.expected,
    });
    if (error) dbError('legal_publish_failed', error);
    const result = data as { id: string; version: string; effectiveAt: string; emailsQueued: number };
    const site = await rebuildSite(c.env);
    if (result.emailsQueued > 0) later(c, sendLegalEmails(c.env));
    return c.json({ ...result, site });
  });

  app.get('/legal/notices/:id', requireAdmin([...READ]), async (c) => {
    const id = Id.parse(c.req.param('id'));
    const { data, error } = await serviceClient(c.env).rpc('legal_notice_stats', { p_version: id });
    if (error) dbError('legal_stats_failed', error);
    if (!data) throw notFound();
    return c.json(data);
  });

  for (const action of ['pause', 'resume'] as const) {
    app.post(`/legal/notices/:id/${action}`, requireAdmin([...EDIT_LEGAL]), async (c) => {
      const id = Id.parse(c.req.param('id'));
      const user = c.get('user');
      await audit(c.env, {
        actor_id: user.id,
        actor_role: c.get('adminRole'),
        action: `legal.emails_${action}`,
        target_type: 'legal_version',
        target_id: id,
        ip_hash: c.get('ipHash'),
      });
      const { data, error } = await serviceClient(c.env)
        .from('legal_notice_jobs')
        .update({ paused: action === 'pause', updated_by: user.id, updated_at: new Date().toISOString() })
        .eq('version_id', id)
        .select('version_id')
        .maybeSingle();
      if (error) dbError('legal_job_update_failed', error);
      if (!data) throw notFound();
      if (action === 'resume') later(c, sendLegalEmails(c.env));
      return c.json({ ok: true });
    });
  }

  /**
   * Addresses that bounced or failed, for follow-up. A bulk export of personal data: owners and
   * compliance, with a fresh authenticator code, and logged.
   */
  app.get('/legal/notices/:id/undelivered.csv', requireAdmin([...EDIT_LEGAL]), async (c) => {
    const id = Id.parse(c.req.param('id'));
    const user = c.get('user');
    assertRecentTotp(user);
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'legal.undelivered_export',
      target_type: 'legal_version',
      target_id: id,
      ip_hash: c.get('ipHash'),
    });
    const { data, error } = await serviceClient(c.env).rpc('legal_undelivered', { p_version: id });
    if (error) dbError('legal_undelivered_failed', error);
    const rows = (data ?? []) as { email: string; status: string; attempts: number; updated_at: string }[];
    // Spreadsheet apps run cells starting with = + - @ as formulas.
    const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const csv = [
      'email,status,attempts,updated_at',
      ...rows.map((r) => [r.email, r.status, String(r.attempts), r.updated_at].map(cell).join(',')),
    ].join('\n');
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="zeno-undelivered-notices.csv"');
    return c.body(csv);
  });

  // ---- FAQ
  app.get('/faq', requireAdmin([...READ]), async (c) => {
    const svc = serviceClient(c.env);
    const [pub, draft] = await Promise.all([
      svc
        .from('faq_revisions')
        .select('items, published_at, published_by')
        .eq('status', 'published')
        .order('published_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      svc.from('faq_revisions').select('items, updated_at, updated_by').eq('status', 'draft').maybeSingle(),
    ]);
    if (pub.error) dbError('faq_admin_load_failed', pub.error);
    const emails = SEES_STAFF.includes(c.get('adminRole'))
      ? await emailsFor(c.env, [pub.data?.published_by ?? null, draft.data?.updated_by ?? null])
      : new Map<string, string>();
    return c.json({
      published: pub.data
        ? {
            items: pub.data.items,
            publishedAt: pub.data.published_at,
            publishedBy: pub.data.published_by ? (emails.get(pub.data.published_by) ?? null) : null,
          }
        : null,
      draft: draft.data
        ? {
            items: draft.data.items,
            updatedAt: draft.data.updated_at,
            updatedBy: draft.data.updated_by ? (emails.get(draft.data.updated_by) ?? null) : null,
          }
        : null,
    });
  });

  app.put('/faq/draft', requireAdmin([...EDIT_FAQ]), async (c) => {
    const body = await parseJson(
      c,
      z.object({ items: FaqItemsSchema, expected: z.string().datetime({ offset: true }).nullable() }),
    );
    const user = c.get('user');
    const svc = serviceClient(c.env);
    const { data: existing, error: findErr } = await svc
      .from('faq_revisions')
      .select('id, updated_at')
      .eq('status', 'draft')
      .maybeSingle();
    if (findErr) dbError('faq_draft_find_failed', findErr);
    if (!existing) {
      if (body.expected) throw new ApiError(409, 'draft_changed');
      const { data, error } = await svc
        .from('faq_revisions')
        .insert({ items: body.items, created_by: user.id, updated_by: user.id })
        .select('updated_at')
        .single();
      if (error) dbError('faq_draft_create_failed', error);
      return c.json({ updatedAt: data.updated_at });
    }
    if (!body.expected || Date.parse(body.expected) !== Date.parse(existing.updated_at))
      throw new ApiError(409, 'draft_changed');
    const { data, error } = await svc
      .from('faq_revisions')
      .update({ items: body.items, updated_by: user.id })
      .eq('id', existing.id)
      .eq('status', 'draft')
      .eq('updated_at', existing.updated_at)
      .select('updated_at')
      .maybeSingle();
    if (error) dbError('faq_draft_save_failed', error);
    if (!data) throw new ApiError(409, 'draft_changed');
    return c.json({ updatedAt: data.updated_at });
  });

  app.delete('/faq/draft', requireAdmin([...EDIT_FAQ]), async (c) => {
    const user = c.get('user');
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'faq.draft_discarded',
      target_type: 'faq',
      ip_hash: c.get('ipHash'),
    });
    const { error } = await serviceClient(c.env).from('faq_revisions').delete().eq('status', 'draft');
    if (error) dbError('faq_draft_delete_failed', error);
    return c.json({ ok: true });
  });

  app.post('/faq/publish', requireAdmin([...EDIT_FAQ]), burst('SENSITIVE_BURST'), async (c) => {
    const body = await parseJson(c, z.object({ expected: z.string().datetime({ offset: true }) }));
    const user = c.get('user');
    const svc = serviceClient(c.env);
    // Check the draft is still valid before it reaches the site and search results.
    const { data: draft } = await svc
      .from('faq_revisions')
      .select('items')
      .eq('status', 'draft')
      .maybeSingle();
    if (!draft) throw notFound('no_draft');
    const items = FaqItemsSchema.safeParse(draft.items);
    if (!items.success) throw badRequest('faq_invalid');
    const shown = items.data.filter((i) => i.visible).length;
    await audit(c.env, {
      actor_id: user.id,
      actor_role: c.get('adminRole'),
      action: 'faq.publish',
      target_type: 'faq',
      target_id: `${shown} shown of ${items.data.length}`,
      ip_hash: c.get('ipHash'),
    });
    const { data, error } = await svc.rpc('faq_publish', { p_actor: user.id, p_expected: body.expected });
    if (error) dbError('faq_publish_failed', error);
    const site = await rebuildSite(c.env);
    return c.json({ ...(data as object), site });
  });

  return app;
}

/** Resend → bounces of legal notice emails. Signed (Svix); ignored unless RESEND_WEBHOOK_SECRET is set. */
export function resendWebhook() {
  const app = new Hono<AppEnv>();
  app.post('/', async (c) => {
    const secret = c.env.RESEND_WEBHOOK_SECRET?.trim();
    if (!secret) throw notFound();
    const raw = await c.req.text();
    if (raw.length > 64 * 1024) throw new ApiError(413, 'too_large');
    const ok = await verifyResendSignature(
      secret,
      {
        id: c.req.header('svix-id') ?? null,
        timestamp: c.req.header('svix-timestamp') ?? null,
        signature: c.req.header('svix-signature') ?? null,
      },
      raw,
    );
    if (!ok) throw new ApiError(401, 'bad_signature');
    let event: { type?: string; data?: { email_id?: string } };
    try {
      event = JSON.parse(raw);
    } catch {
      throw badRequest('invalid_json');
    }
    const id = event.data?.email_id;
    if (
      (event.type === 'email.bounced' || event.type === 'email.complained') &&
      id &&
      /^[\w-]{1,100}$/.test(id)
    ) {
      const { error } = await serviceClient(c.env).rpc('legal_email_bounced', { p_provider_id: id });
      if (error) console.error('legal_bounce_failed', error.code);
    }
    return c.json({ ok: true });
  });
  return app;
}
