import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { buildBillPayload, BillInput } from '../src/routes/bills';
import { scanRoutes } from '../src/routes/scans';
import { extractJson, sniffImage, type OcrProvider } from '../src/ocr/workers-ai';
import { toCsv } from '../src/reports';

const SECRET = 'test-secret-test-secret-test-secret-123';
const SUPABASE_URL = 'https://proj.supabase.co';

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
    EMAIL_FROM: 'Zeno <hello@example.com>',
    OCR_MODEL: '@cf/test/vision',
    OCR_STRUCTURE_MODEL: '@cf/test/text',
    STRIPE_SECRET_KEY: 'sk_test',
    STRIPE_WEBHOOK_SECRET: 'whsec',
    STRIPE_PRICE_MONTHLY: 'price_m',
    STRIPE_PRICE_YEARLY: 'price_y',
    RESEND_API_KEY: 're',
    TURNSTILE_SECRET_KEY: 'ts',
    IP_HASH_SECRET: 'salt',
    ...over,
  };
}

async function token(claims: Record<string, unknown> = {}) {
  return new SignJWT({ role: 'authenticated', aal: 'aal1', is_anonymous: false, email: 'a@example.com', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject((claims.sub as string) ?? '00000000-0000-0000-0000-00000000000a')
    .setIssuer(`${SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(SECRET));
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;

// Minimal fake of the Supabase REST endpoints the routes call.
type Handler = (url: URL, init: RequestInit) => unknown;
let routes: Record<string, Handler> = {};
const calls: string[] = [];
beforeEach(() => {
  routes = {};
  calls.length = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const key = `${(init.method ?? 'GET').toUpperCase()} ${url.pathname}`;
    calls.push(key);
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ message: `unmocked ${key}` }), { status: 500 });
    const body = h(url, init);
    return new Response(JSON.stringify(body ?? null), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const KOPI: BillInput = BillInput.parse({
  merchant: 'Kopi & Co.',
  date: '2026-10-23',
  totalCents: 12949,
  subtotalCents: 12000,
  items: [
    { name: 'Laksa', totalCents: 1800 },
    { name: 'Chicken rice', totalCents: 1400 },
    { name: 'Satay platter', totalCents: 2800 },
    { name: 'Nasi lemak', totalCents: 1600 },
    { name: 'Teh tarik', qty: 3, totalCents: 1350 },
    { name: 'Chendol', qty: 2, totalCents: 1200 },
    { name: 'Kopi C', totalCents: 450 },
    { name: 'Grilled fish', totalCents: 1400 },
  ],
  participants: [
    { name: 'Alicia', isOwner: true, isPayer: true },
    { name: 'Ben', colourIndex: 1 },
    { name: 'Chen', colourIndex: 2 },
  ],
  allocations: [[0], [1], [0, 1, 2], [2], [0, 1, 2], [0, 1], [2], [0]],
});

describe('bill payload', () => {
  it('computes shares on the server', () => {
    const p = buildBillPayload(KOPI);
    expect(p.participants.map((x) => x.shareCents)).toEqual([5593, 3651, 3705]);
    expect(p.participants[0]!.paid).toBe(true);
    expect(p.allocations).toHaveLength(13);
  });

  it('rejects unassigned items', () => {
    const bad = { ...KOPI, allocations: KOPI.allocations.map((a, i) => (i === 0 ? [] : a)) };
    expect(() => buildBillPayload(bad)).toThrow();
  });

  it('requires exactly one owner', () => {
    const r = BillInput.safeParse({ ...KOPI, participants: KOPI.participants.map((p) => ({ ...p, isOwner: false })) });
    expect(r.success).toBe(false);
  });
});

describe('ocr helpers', () => {
  it('sniffs image types by magic bytes', () => {
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('image/jpeg');
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="..."></svg>'))).toBeNull();
  });
  it('extracts JSON from model responses', () => {
    expect(extractJson({ response: { total: '1.00' } })).toEqual({ total: '1.00' });
    expect(extractJson({ response: 'Sure! {"total":"2.00"} hope that helps' })).toEqual({ total: '2.00' });
    expect(extractJson({ response: 'nope' })).toBeNull();
  });
});

describe('reports', () => {
  it('neutralises spreadsheet formulas in CSV', () => {
    const csv = toCsv([
      { date: '2026-10-23', place: '=HYPERLINK("x")', category: '', currency: 'SGD', billTotalCents: 100, myShareCents: 50, paidByMe: false, status: 'open' },
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe('http layer', () => {
  it('serves health with security headers', async () => {
    const res = await createApp().request('/v1/health', {}, env(), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('only allows the app and admin origins', async () => {
    const app = createApp();
    const ok = await app.request('/v1/health', { headers: { Origin: 'https://zenoapp.midnightpoetry.studio' } }, env(), ctx);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://zenoapp.midnightpoetry.studio');
    const bad = await app.request('/v1/health', { headers: { Origin: 'https://evil.example' } }, env(), ctx);
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('rejects missing and forged tokens', async () => {
    const app = createApp();
    expect((await app.request('/v1/bills', {}, env(), ctx)).status).toBe(401);
    const forged = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('x')
      .setIssuer(`${SUPABASE_URL}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('wrong-secret-wrong-secret-wrong-secret'));
    const res = await app.request('/v1/bills', { headers: { Authorization: `Bearer ${forged}` } }, env(), ctx);
    expect(res.status).toBe(401);
  });

  it('keeps guests out of account-only routes', async () => {
    const t = await token({ is_anonymous: true });
    const res = await createApp().request('/v1/bills', { headers: { Authorization: `Bearer ${t}` } }, env(), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'account_required' });
  });

  it('admin routes require AAL2', async () => {
    const t = await token({ aal: 'aal1' });
    const res = await createApp().request('/v1/admin/overview', { headers: { Authorization: `Bearer ${t}` } }, env(), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'mfa_required' });
  });
});

describe('scans', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const okOcr: OcrProvider = {
    extract: async () => ({
      ok: true,
      model: 'm',
      latencyMs: 5,
      receipt: { merchant: 'X', date: null, time: null, currency: 'SGD', items: [{ name: 'Tea', qty: 1, totalCents: 250 }], subtotalCents: null, adjustments: [], totalCents: 250 },
      check: { ok: true, issues: [], itemsTotalCents: 250, adjustmentsTotalCents: 0 },
    }),
  };

  function mockDb(quota: { allowed: boolean; used: number }) {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => ({ tier: 'free', status: 'active', source: null, current_period_end: null, stripe_customer_id: null });
    routes['POST /rest/v1/rpc/consume_scan'] = () => [{ ...quota, max_scans: 10, period: 'month', resets_on: '2026-11-01' }];
    routes['POST /rest/v1/rpc/refund_scan'] = () => null;
    routes['POST /rest/v1/scan_events'] = () => null;
  }

  function form(img: Uint8Array) {
    const f = new FormData();
    f.append('image', new File([img], 'r.jpg', { type: 'image/jpeg' }));
    return f;
  }

  it('reads a receipt and returns the quota', async () => {
    mockDb({ allowed: true, used: 3 });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request('/v1/scans', { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } }, env(), ctx);
    expect(res.status).toBe(200);
    const out = (await res.json()) as { receipt: { totalCents: number }; quota: { remaining: number } };
    expect(out.receipt.totalCents).toBe(250);
    expect(out.quota.remaining).toBe(7);
  });

  it('refuses when the plan limit is reached', async () => {
    mockDb({ allowed: false, used: 10 });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request('/v1/scans', { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } }, env(), ctx);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'scan_limit_reached' });
  });

  it('rejects files that are not images', async () => {
    mockDb({ allowed: true, used: 1 });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request('/v1/scans', { method: 'POST', body: form(new TextEncoder().encode('<script>alert(1)</script>')), headers: { Authorization: `Bearer ${await token()}` } }, env(), ctx);
    expect(res.status).toBe(415);
    expect(calls).not.toContain('POST /rest/v1/rpc/consume_scan');
  });

  it('gives the scan back when OCR fails', async () => {
    mockDb({ allowed: true, used: 4 });
    const bad: OcrProvider = { extract: async () => ({ ok: false, reason: 'unreadable', model: 'm', latencyMs: 1 }) };
    const waits: Promise<unknown>[] = [];
    const c2 = { ...ctx, waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext;
    const app = createApp({ scans: scanRoutes(() => bad) });
    const res = await app.request('/v1/scans', { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } }, env(), c2);
    await Promise.all(waits);
    expect(res.status).toBe(422);
    expect(calls).toContain('POST /rest/v1/rpc/refund_scan');
  });

  it('guests must pass Turnstile', async () => {
    mockDb({ allowed: true, used: 1 });
    routes['POST /turnstile/v0/siteverify'] = () => ({ success: false });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request('/v1/scans', { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token({ is_anonymous: true })}` } }, env(), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'challenge_failed' });
  });

  it('counts native scans against the native platform', async () => {
    mockDb({ allowed: true, used: 2 });
    let body: Record<string, unknown> = {};
    routes['POST /rest/v1/rpc/consume_scan'] = (_u, init) => {
      body = JSON.parse(String(init.body));
      return [{ allowed: true, used: 2, max_scans: 30, period: 'month', resets_on: '2026-11-01' }];
    };
    const app = createApp();
    const res = await app.request(
      '/v1/scans/native',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'ios', receipt: { merchant: null, date: null, currency: 'SGD', items: [{ name: 'A', qty: 1, totalCents: 100 }], subtotalCents: null, adjustments: [], totalCents: 100 } }),
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(body.p_platform).toBe('ios');
  });
});
