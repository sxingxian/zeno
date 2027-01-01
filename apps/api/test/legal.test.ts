import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import worker, { createApp } from '../src/index';
import type { Env } from '../src/env';
import { legalTick, noticeEmail, sendLegalEmails, verifyResendSignature } from '../src/lib/legal';
import { resetTermsGate, termsExempt } from '../src/lib/legal-gate';

const SECRET = 'test-secret-test-secret-test-secret-123';
const SUPABASE_URL = 'https://proj.supabase.co';
const STAFF = '00000000-0000-0000-0000-0000000000ff';
const USER = '00000000-0000-0000-0000-00000000000a';
const V2 = '11111111-1111-4111-8111-111111111111';
const HOOK = 'https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz';

function env(over: Partial<Env> = {}): Env {
  const allow = { limit: async () => ({ success: true }) };
  return {
    AI: {} as Ai,
    SCAN_BURST: allow,
    API_BURST: allow,
    SENSITIVE_BURST: allow,
    ENVIRONMENT: 'production',
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: 'pk',
    SUPABASE_SERVICE_ROLE_KEY: 'sk',
    SUPABASE_JWT_SECRET: SECRET,
    APP_ORIGIN: 'https://zenoapp.midnightpoetry.studio',
    SITE_ORIGIN: 'https://zeno.midnightpoetry.studio',
    ADMIN_ORIGIN: 'https://zeno.midnightpoetry.studio',
    EMAIL_FROM: 'Zeno <zeno-noreply@app.midnightpoetry.studio>',
    OCR_MODEL: '@cf/test/vision',
    OCR_STRUCTURE_MODEL: '@cf/test/text',
    RESEND_API_KEY: 're',
    IP_HASH_SECRET: 'salt',
    SITE_DEPLOY_HOOK_URL: HOOK,
    ...over,
  };
}

const now = () => Math.floor(Date.now() / 1000);
async function token(claims: Record<string, unknown> = {}) {
  return new SignJWT({
    role: 'authenticated',
    aal: 'aal1',
    is_anonymous: false,
    email: 'a@example.com',
    ...claims,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject((claims.sub as string) ?? USER)
    .setIssuer(`${SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(SECRET));
}
const staffToken = (totpAgo: number | null = 30) =>
  token({
    sub: STAFF,
    aal: 'aal2',
    amr:
      totpAgo === null
        ? [{ method: 'otp', timestamp: now() - 3600 }]
        : [{ method: 'totp', timestamp: now() - totpAgo }],
  });

type Handler = (url: URL, init: RequestInit) => unknown;
let routes: Record<string, Handler> = {};
const calls: { key: string; url: URL; body: unknown; headers: Headers }[] = [];
beforeEach(() => {
  routes = {};
  calls.length = 0;
  resetTermsGate();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const key = `${(init.method ?? 'GET').toUpperCase()} ${url.pathname}`;
    let body: unknown = init.body;
    try {
      body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    } catch {
      /* not JSON */
    }
    calls.push({ key, url, body, headers: new Headers(init.headers) });
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ message: `unmocked ${key}` }), { status: 500 });
    const out = h(url, init);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out ?? null), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const call = async (method: string, path: string, opts: { auth?: string; body?: unknown; e?: Env } = {}) =>
  createApp().request(
    path,
    {
      method,
      headers: {
        ...(opts.auth ? { Authorization: `Bearer ${opts.auth}` } : {}),
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    },
    opts.e ?? env(),
  );

const row = (over: Record<string, unknown>) => ({
  id: V2,
  doc: 'terms',
  status: 'published',
  version: '2',
  seq: 2,
  kind: 'material',
  body_md: '## Terms\n\nText',
  summary: ['New ads rule'],
  effective_at: '2026-11-11T16:00:00Z',
  notice_app: true,
  notice_email: true,
  require_acceptance: false,
  early_reason: 'internal note',
  created_by: STAFF,
  updated_by: STAFF,
  updated_at: '2026-10-27T05:00:00Z',
  published_by: STAFF,
  published_at: '2026-10-27T05:00:00Z',
  ...over,
});

describe('public legal pages', () => {
  it('gives the site current, upcoming and every version, without staff details', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-28T00:00:00Z'));
    routes['GET /rest/v1/legal_versions'] = () => [
      row({}),
      row({
        id: 'v1',
        version: '1',
        seq: 1,
        kind: 'initial',
        effective_at: '2026-10-22T16:00:00Z',
        summary: [],
      }),
      row({
        id: 'p1',
        doc: 'privacy',
        version: '1',
        seq: 1,
        kind: 'initial',
        effective_at: '2026-10-22T16:00:00Z',
      }),
    ];
    const res = await call('GET', '/v1/public/legal');
    vi.useRealTimers();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    const body = (await res.json()) as {
      docs: Record<
        string,
        { current: { version: string }; upcoming: { version: string } | null; versions: unknown[] }
      >;
    };
    expect(body.docs.terms!.current.version).toBe('1');
    expect(body.docs.terms!.upcoming?.version).toBe('2');
    expect(body.docs.terms!.versions).toHaveLength(2);
    expect(body.docs.privacy!.upcoming).toBeNull();
    const text = JSON.stringify(body);
    expect(text).not.toContain(STAFF);
    expect(text).not.toContain('internal note');
  });

  it('publishes only the FAQ questions that are shown', async () => {
    routes['GET /rest/v1/faq_revisions'] = () => ({
      items: [
        { id: 'shown1', q: 'Shown?', a: 'Yes.', privacyLink: true, visible: true },
        { id: 'hidden1', q: 'Hidden?', a: 'Draft.', privacyLink: false, visible: false },
      ],
      published_at: '2026-10-27T00:00:00Z',
    });
    const body = (await (await call('GET', '/v1/public/faq')).json()) as { items: { id: string }[] };
    expect(body.items.map((i) => i.id)).toEqual(['shown1']);
  });
});

describe('admin: publishing legal pages', () => {
  const publish = (auth: string, body: Record<string, unknown>) =>
    call('POST', '/v1/admin/legal/terms/publish', { auth, body });
  const material = {
    kind: 'material',
    summary: ['New: extra scans for ads'],
    effectiveAt: new Date(Date.now() + 20 * 86_400_000).toISOString(),
    notice: { app: true, email: true, requireAcceptance: false },
    expected: '2026-10-27T05:00:00.000Z',
  };

  it('needs an authenticator code from the last few minutes', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    for (const t of [await staffToken(null), await staffToken(600)]) {
      const res = await publish(t, material);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('step_up_required');
    }
    expect(calls.some((c) => c.key.includes('legal_publish'))).toBe(false);
  });

  it('is for owners and compliance only', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'support' });
    expect((await publish(await staffToken(), material)).status).toBe(403);
  });

  it('asks for a reason when notice is under 14 days', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'compliance' });
    const res = await publish(await staffToken(), {
      ...material,
      effectiveAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('early_reason_required');
  });

  it('logs, publishes, rebuilds the site and starts the emails', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    const order: string[] = [];
    routes['POST /rest/v1/audit_log'] = () => void order.push('audit');
    routes['POST /rest/v1/rpc/legal_publish'] = () => {
      order.push('publish');
      return { id: V2, version: '2', effectiveAt: material.effectiveAt, emailsQueued: 3 };
    };
    routes['POST /client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz'] = () => {
      order.push('rebuild');
      return { success: true };
    };
    routes['POST /rest/v1/rpc/legal_email_claim'] = () => [];
    const res = await publish(await staffToken(), material);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ version: '2', emailsQueued: 3, site: 'started' });
    expect(order).toEqual(['audit', 'publish', 'rebuild']);
    const rpc = calls.find((c) => c.key === 'POST /rest/v1/rpc/legal_publish')!.body as Record<
      string,
      unknown
    >;
    expect(rpc).toMatchObject({
      p_doc: 'terms',
      p_kind: 'material',
      p_notice_app: true,
      p_notice_email: true,
      p_require_acceptance: false,
      p_actor: STAFF,
      p_expected: material.expected,
    });
  });

  it('never sends notices for a small fix, and can only ask to accept the terms', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes['POST /rest/v1/audit_log'] = () => null;
    routes['POST /rest/v1/rpc/legal_publish'] = () => ({ id: V2, version: '1.1', emailsQueued: 0 });
    routes['POST /client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz'] = () => ({ success: true });
    await publish(await staffToken(), { ...material, kind: 'minor' });
    const rpc = calls.find((c) => c.key === 'POST /rest/v1/rpc/legal_publish')!.body as Record<
      string,
      unknown
    >;
    expect(rpc).toMatchObject({ p_kind: 'minor', p_notice_app: false, p_notice_email: false, p_summary: [] });

    const res = await call('POST', '/v1/admin/legal/privacy/publish', {
      auth: await staffToken(),
      body: { ...material, notice: { app: true, email: false, requireAcceptance: true } },
    });
    expect(res.status).toBe(400);
  });

  it('turns a changed draft into a clear conflict', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes['POST /rest/v1/audit_log'] = () => null;
    routes['POST /rest/v1/rpc/legal_publish'] = () =>
      new Response(JSON.stringify({ code: '40001', message: 'draft_changed' }), { status: 400 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await publish(await staffToken(), material);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('draft_changed');
  });

  it('shows staff emails to owners and compliance only', async () => {
    routes['GET /rest/v1/legal_versions'] = () => [row({})];
    routes['GET /rest/v1/app_settings'] = () => ({ value: 50 });
    routes['POST /rest/v1/rpc/legal_notice_stats'] = () => null;
    routes[`GET /auth/v1/admin/users/${STAFF}`] = () => ({ id: STAFF, email: 'jamie@example.com' });
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'viewer' });
    expect(
      JSON.stringify(await (await call('GET', '/v1/admin/legal', { auth: await staffToken() })).json()),
    ).not.toContain('jamie@example.com');
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'compliance' });
    expect(
      JSON.stringify(await (await call('GET', '/v1/admin/legal', { auth: await staffToken() })).json()),
    ).toContain('jamie@example.com');
  });

  it('exports undelivered addresses only with a fresh code, safe for spreadsheets', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes['POST /rest/v1/audit_log'] = () => null;
    routes['POST /rest/v1/rpc/legal_undelivered'] = () => [
      { email: '=cmd@example.com', status: 'bounced', attempts: 1, updated_at: '2026-10-27T00:00:00Z' },
    ];
    const path = `/v1/admin/legal/notices/${V2}/undelivered.csv`;
    expect((await call('GET', path, { auth: await staffToken(600) })).status).toBe(403);
    const res = await call('GET', path, { auth: await staffToken() });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`"'=cmd@example.com","bounced"`);
  });

  it('rejects FAQ drafts that are too long or malformed', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'support' });
    const item = (i: number) => ({ id: `item${String(i).padStart(3, '0')}`, q: 'Question?', a: 'Answer.' });
    const tooMany = Array.from({ length: 21 }, (_, i) => item(i));
    expect(
      (
        await call('PUT', '/v1/admin/faq/draft', {
          auth: await staffToken(),
          body: { items: tooMany, expected: null },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('PUT', '/v1/admin/faq/draft', {
          auth: await staffToken(),
          body: { items: [{ ...item(1), q: '<script>' }, item(1)], expected: null },
        })
      ).status,
    ).toBe(400);
  });
});

describe('accept to continue', () => {
  it('blocks the app, but not reading, exporting or leaving', async () => {
    routes['GET /rest/v1/legal_versions'] = () => [{ id: V2 }];
    routes['POST /rest/v1/rpc/legal_pending'] = () => ({
      notices: [],
      acceptRequired: [{ id: V2, doc: 'terms', version: '2' }],
    });
    const auth = await token();
    const res = await call('GET', '/v1/bills', { auth });
    expect(res.status).toBe(428);
    expect(await res.json()).toMatchObject({ error: 'terms_acceptance_required' });
    expect(termsExempt('GET', '/v1/me/export')).toBe(true);
    expect(termsExempt('DELETE', '/v1/me')).toBe(true);
    expect(termsExempt('POST', '/v1/me/legal/x')).toBe(true);
    expect(termsExempt('PATCH', '/v1/me')).toBe(false);
    expect(termsExempt('POST', '/v1/scans')).toBe(false);
  });

  it('lets people through once they accept', async () => {
    routes['GET /rest/v1/legal_versions'] = () => [{ id: V2 }];
    let accepted = false;
    routes['POST /rest/v1/rpc/legal_pending'] = () => ({
      notices: [],
      acceptRequired: accepted ? [] : [{ id: V2 }],
    });
    routes['POST /rest/v1/rpc/legal_acknowledge'] = () => {
      accepted = true;
      return true;
    };
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const auth = await token();
    const res = await call('POST', `/v1/me/legal/${V2}`, { auth, body: { action: 'accepted' } });
    expect(res.status).toBe(200);
    expect(calls.find((c) => c.key === 'POST /rest/v1/rpc/legal_acknowledge')!.body).toMatchObject({
      p_user: USER,
      p_version: V2,
      p_action: 'accepted',
      p_platform: 'pwa',
    });
  });

  it('accepting an old version does not open the gate', async () => {
    routes['GET /rest/v1/legal_versions'] = () => [{ id: V2 }];
    routes['POST /rest/v1/rpc/legal_pending'] = () => ({ notices: [], acceptRequired: [{ id: V2 }] });
    routes['POST /rest/v1/rpc/legal_acknowledge'] = () => true;
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const auth = await token();
    await call('POST', '/v1/me/legal/00000000-0000-4000-8000-000000000001', {
      auth,
      body: { action: 'accepted' },
    });
    expect((await call('GET', '/v1/bills', { auth })).status).toBe(428);
  });

  it('needs the authenticator to record acceptance when one is set up', async () => {
    routes['GET /rest/v1/legal_versions'] = () => [];
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => false;
    const res = await call('POST', `/v1/me/legal/${V2}`, {
      auth: await token(),
      body: { action: 'accepted' },
    });
    expect(res.status).toBe(403);
    expect(calls.some((c) => c.key.includes('legal_acknowledge'))).toBe(false);
  });

  it('does nothing when no version asks for acceptance', async () => {
    routes['GET /rest/v1/legal_versions'] = () => [];
    routes['GET /rest/v1/bills'] = () => [];
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    await call('GET', '/v1/bills', { auth: await token() });
    expect(calls.some((c) => c.key.includes('legal_pending'))).toBe(false);
  });
});

describe('notice emails', () => {
  const v = {
    doc: 'terms' as const,
    version: '3',
    summary: ['<b>Extra scans</b> & more'],
    effective_at: '2026-11-11T16:00:00Z',
    require_acceptance: false,
  };

  it('escapes names and summaries and links to the version on the site', () => {
    const m = noticeEmail(env(), v, '<img src=x> Alicia');
    expect(m.subject).toBe("We're updating Zeno's terms of use on 12 Nov");
    expect(m.html).not.toContain('<img');
    expect(m.html).not.toContain('<b>');
    expect(m.html).toContain('&lt;b&gt;Extra scans&lt;/b&gt; &amp; more');
    expect(m.html).toContain('https://zeno.midnightpoetry.studio/terms/v/3');
    expect(m.text).toContain('Thursday, 12 November 2026');
  });

  it('sends in batches with an idempotency key and records each result', async () => {
    const rows = Array.from({ length: 101 }, (_, i) => ({
      version_id: V2,
      user_id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
      email: `u${i}@example.com`,
      display_name: i === 0 ? 'Alicia Tan' : null,
    }));
    routes['POST /rest/v1/rpc/legal_email_claim'] = () => rows;
    routes['GET /rest/v1/legal_versions'] = () => [{ id: V2, ...v }];
    let batch = 0;
    routes['POST /emails/batch'] = (_u, init) => {
      batch++;
      const list = JSON.parse(String(init.body)) as unknown[];
      if (batch === 2) return new Response('{}', { status: 500 });
      return { data: list.map((_, k) => ({ id: `re_${k}` })) };
    };
    const marks: { ok: boolean }[][] = [];
    routes['POST /rest/v1/rpc/legal_email_mark'] = (_u, init) => {
      marks.push(JSON.parse(String(init.body)).p_results);
      return 1;
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await sendLegalEmails(env());
    expect(r).toEqual({ sent: 100, failed: 1 });
    const batches = calls.filter((c) => c.key === 'POST /emails/batch');
    expect(batches).toHaveLength(2);
    expect(batches[0]!.headers.get('Idempotency-Key')).toMatch(/^legal-[0-9a-f]{48}$/);
    expect((batches[0]!.body as { to: string[]; html: string }[])[0]).toMatchObject({
      to: ['u0@example.com'],
    });
    expect((batches[0]!.body as { html: string }[])[0]!.html).toContain('Hi Alicia,');
    expect(marks[0]!.every((m) => m.ok)).toBe(true);
    expect(marks[1]).toEqual([{ versionId: V2, userId: rows[100]!.user_id, ok: false }]);
  });

  it('rebuilds the site when a version starts, not on the first check', async () => {
    let seen: string | null = null;
    routes['GET /rest/v1/legal_versions'] = () => ({ effective_at: '2026-11-11T16:00:00+00:00' });
    routes['GET /rest/v1/app_settings'] = () => (seen ? { value: seen } : null);
    routes['POST /rest/v1/app_settings'] = (_u, init) => {
      seen = JSON.parse(String(init.body)).value;
      return null;
    };
    routes['POST /rest/v1/rpc/legal_email_claim'] = () => [];
    routes['POST /client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz'] = () => ({ success: true });
    await legalTick(env());
    expect(calls.some((c) => c.key.includes('deploy_hooks'))).toBe(false);
    seen = '2026-10-22T16:00:00+00:00';
    await legalTick(env());
    expect(calls.filter((c) => c.key.includes('deploy_hooks'))).toHaveLength(1);
    await legalTick(env());
    expect(calls.filter((c) => c.key.includes('deploy_hooks'))).toHaveLength(1);
  });

  it('runs the daily purge only at 03:10 Singapore time', async () => {
    routes['GET /rest/v1/legal_versions'] = () => null;
    routes['GET /rest/v1/app_settings'] = () => null;
    routes['POST /rest/v1/rpc/legal_email_claim'] = () => [];
    routes['POST /rest/v1/rpc/purge_expired'] = () => ({});
    routes['POST /rest/v1/rpc/purge_authenticator_attempts'] = () => 0;
    routes['POST /rest/v1/rpc/purge_ad_rewards'] = () => 0;
    routes['POST /rest/v1/rpc/purge_bill_links'] = () => 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const run = async (iso: string) => {
      const waits: Promise<unknown>[] = [];
      await worker.scheduled(
        { cron: '*/10 * * * *', scheduledTime: Date.parse(iso), noRetry() {} } as ScheduledController,
        env(),
        {
          waitUntil: (p: Promise<unknown>) => waits.push(p),
          passThroughOnException() {},
        } as unknown as ExecutionContext,
      );
      await Promise.all(waits);
    };
    await run('2026-10-27T19:00:00Z');
    expect(calls.some((c) => c.key.includes('purge_expired'))).toBe(false);
    await run('2026-10-27T19:10:00Z');
    expect(calls.some((c) => c.key.includes('purge_expired'))).toBe(true);
  });
});

describe('resend bounces', () => {
  const secret = `whsec_${btoa('0123456789abcdef0123456789abcdef')}`;
  const sign = async (id: string, ts: string, body: string) => {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('0123456789abcdef0123456789abcdef'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)),
    );
    return `v1,${btoa(String.fromCharCode(...mac))}`;
  };

  it('checks the signature and its age', async () => {
    const ts = String(now());
    const body = '{"type":"email.bounced","data":{"email_id":"re_1"}}';
    const sig = await sign('msg_1', ts, body);
    expect(
      await verifyResendSignature(secret, { id: 'msg_1', timestamp: ts, signature: `v1,bad ${sig}` }, body),
    ).toBe(true);
    expect(
      await verifyResendSignature(secret, { id: 'msg_1', timestamp: ts, signature: sig }, `${body} `),
    ).toBe(false);
    expect(
      await verifyResendSignature(
        secret,
        { id: 'msg_1', timestamp: String(now() - 600), signature: sig },
        body,
      ),
    ).toBe(false);
  });

  it('records bounces only from signed requests, and is off without a secret', async () => {
    const ts = String(now());
    const body = '{"type":"email.bounced","data":{"email_id":"re_1"}}';
    const post = (e: Env, sig: string) =>
      createApp().request(
        '/v1/webhooks/resend',
        {
          method: 'POST',
          headers: { 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': sig },
          body,
        },
        e,
      );
    routes['POST /rest/v1/rpc/legal_email_bounced'] = () => true;
    expect((await post(env(), await sign('msg_1', ts, body))).status).toBe(404);
    expect((await post(env({ RESEND_WEBHOOK_SECRET: secret }), 'v1,wrong')).status).toBe(401);
    expect((await post(env({ RESEND_WEBHOOK_SECRET: secret }), await sign('msg_1', ts, body))).status).toBe(
      200,
    );
    expect(calls.filter((c) => c.key === 'POST /rest/v1/rpc/legal_email_bounced')).toHaveLength(1);
  });
});
