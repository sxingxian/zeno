import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { buildBillPayload, BillInput } from '../src/routes/bills';
import { scanRoutes } from '../src/routes/scans';
import { fetchRate, fxRoutes } from '../src/routes/fx';
import {
  classifyAiError,
  expandCompact,
  extractJson,
  sniffImage,
  WorkersAiOcr,
  type OcrProvider,
} from '../src/ocr/workers-ai';
import { toCsv } from '../src/reports';
import { publicPrices, saleOpen } from '../src/lib/pricing';
import { effectiveTier } from '../src/lib/tier';
import { codeHash, emailHash, MIN_REFUSAL_MS, sixDigits } from '../src/routes/auth';
import { secretOr } from '../src/lib/crypto';
import { rebuildSite } from '../src/lib/site-rebuild';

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
    RESEND_API_KEY: 're',
    IP_HASH_SECRET: 'salt',
    ...over,
  };
}

async function token(claims: Record<string, unknown> = {}) {
  return new SignJWT({
    role: 'authenticated',
    aal: 'aal1',
    is_anonymous: false,
    email: 'a@example.com',
    ...claims,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject((claims.sub as string) ?? '00000000-0000-0000-0000-00000000000a')
    .setIssuer(`${SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(SECRET));
}

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
  props: {},
} as unknown as ExecutionContext;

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
    return new Response(JSON.stringify(body ?? null), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

const CAFE: BillInput = BillInput.parse({
  merchant: 'Midnight Poetry Cafe',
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
    const p = buildBillPayload(CAFE);
    expect(p.participants.map((x) => x.shareCents)).toEqual([5593, 3651, 3705]);
    expect(p.participants[0]!.paid).toBe(true);
    expect(p.allocations).toHaveLength(13);
  });

  it('rejects unassigned items', () => {
    const bad = { ...CAFE, allocations: CAFE.allocations.map((a, i) => (i === 0 ? [] : a)) };
    expect(() => buildBillPayload(bad)).toThrow();
  });

  it('requires exactly one owner', () => {
    const r = BillInput.safeParse({
      ...CAFE,
      participants: CAFE.participants.map((p) => ({ ...p, isOwner: false })),
    });
    expect(r.success).toBe(false);
  });
});

describe('guest device allowance', () => {
  it('gives every browser on one device the same guest allowance', async () => {
    const { quotaSubject } = await import('../src/routes/scans');
    const make = (ua: string, device: string, ip = 'aaa') =>
      ({
        req: {
          header: (h: string) => (h === 'User-Agent' ? ua : h === 'X-Zeno-Device' ? device : undefined),
        },
        get: (k: string) => (k === 'ipHash' ? ip : undefined),
        env: env(),
      }) as never;
    const user = { id: 'u1', isAnonymous: true } as never;
    const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1';
    const chrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130.0 Mobile/15E148';
    const a = await quotaSubject(make(safari, '844x390@3|Asia/Singapore'), user, 'guest');
    const b = await quotaSubject(make(chrome, '844x390@3|Asia/Singapore'), { id: 'u2' } as never, 'guest');
    expect(a).toMatch(/^dev:[0-9a-f]{32}$/);
    expect(b).toBe(a);
    // Another phone on the same network, or the same phone elsewhere, is a different device.
    expect(await quotaSubject(make(safari, '932x430@3|Asia/Singapore'), user, 'guest')).not.toBe(a);
    expect(await quotaSubject(make(safari, '844x390@3|Asia/Singapore', 'bbb'), user, 'guest')).not.toBe(a);
    // Signed-in people keep their own allowance.
    expect(await quotaSubject(make(safari, ''), user, 'free')).toBe('u1');
  });
});

describe('currency conversion', () => {
  const base = {
    currency: 'JPY',
    items: [{ name: 'Ramen', qty: 3, totalCents: 10001 }],
    totalCents: 10001,
    participants: [{ name: 'Alicia', isOwner: true }, { name: 'Ben' }, { name: 'Chen' }],
    allocations: [[0, 1, 2]],
  };
  it('converts every share so they add up to the converted total', () => {
    const p = buildBillPayload(
      BillInput.parse({
        ...base,
        fx: { currency: 'SGD', rate: 0.0092, date: '2026-10-23', source: 'reference' },
      }),
    );
    expect(p.fx).toMatchObject({ currency: 'SGD', rate: 0.0092, totalCents: 9201, source: 'reference' });
    const conv = p.participants.map((x) => x.fxShareCents!);
    expect(conv.reduce((a, b) => a + b, 0)).toBe(9201);
    expect(p.participants.map((x) => x.shareCents).reduce((a, b) => a + b, 0)).toBe(10001);
  });
  it('refuses converting into the same currency or a silly rate', () => {
    expect(() =>
      BillInput.parse({ ...base, fx: { currency: 'JPY', rate: 1, date: null, source: 'manual' } }),
    ).toThrow();
    expect(() =>
      BillInput.parse({ ...base, fx: { currency: 'SGD', rate: 0, date: null, source: 'manual' } }),
    ).toThrow();
    expect(buildBillPayload(BillInput.parse(base)).fx).toBeNull();
  });
  it('reads the reference rate, and falls back to the market rate', async () => {
    const real = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (u: string) => {
      urls.push(u);
      if (u.includes('frankfurter') && u.includes('/VND/'))
        return new Response('{"status":422,"message":"invalid"}', { status: 422 });
      if (u.includes('frankfurter'))
        return Response.json({ date: '2026-10-22', base: 'JPY', quote: 'SGD', rate: 0.0092 });
      return Response.json({
        result: 'success',
        time_last_update_unix: 1792713600,
        rates: { SGD: 0.0000521 },
      });
    }) as typeof fetch;
    try {
      expect(await fetchRate('JPY', 'SGD', '2026-10-20')).toEqual({
        rate: 0.0092,
        date: '2026-10-22',
        source: 'reference',
      });
      expect(urls[0]).toBe('https://api.frankfurter.dev/v2/rate/JPY/SGD?date=2026-10-20');
      expect(await fetchRate('VND', 'SGD', null)).toMatchObject({ rate: 0.0000521, source: 'market' });
      expect(urls.at(-1)).toBe('https://open.er-api.com/v6/latest/VND');
    } finally {
      globalThis.fetch = real;
    }
  });
  it('saves a bill with a conversion only for Plus, or when the bill already had it', async () => {
    const OWNER = '00000000-0000-0000-0000-00000000000a';
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => null;
    routes['POST /rest/v1/rpc/save_bill'] = () => 'b1';
    const body = {
      merchant: 'Ichiran',
      currency: 'JPY',
      items: [{ name: 'Ramen', totalCents: 1200 }],
      totalCents: 1200,
      participants: [{ name: 'Alicia', isOwner: true, isPayer: true }],
      allocations: [[0]],
      fx: { currency: 'SGD', rate: 0.0092, date: '2026-10-23', source: 'reference' },
    };
    const send = async (method: string, path: string) =>
      createApp().request(
        path,
        {
          method,
          headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        env(),
        ctx,
      );
    const created = await send('POST', '/v1/bills');
    expect(created.status).toBe(403);
    expect(await created.json()).toMatchObject({ error: 'plus_required' });

    routes['GET /rest/v1/bills'] = () => ({ fx_currency: 'SGD', owner_id: OWNER });
    expect((await send('PUT', '/v1/bills/11111111-2222-4333-8444-555555555555')).status).toBe(200);
    expect((await send('POST', '/v1/bills')).status).toBe(403);
  });

  it("keeps each item's promo when saving a bill", async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => null;
    let sent: { p_bill?: { items?: unknown[] } } = {};
    routes['POST /rest/v1/rpc/save_bill'] = (_u, init) => {
      sent = JSON.parse(String(init.body));
      return 'b1';
    };
    const res = await createApp().request(
      '/v1/bills',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchant: '7-Eleven',
          items: [
            { name: 'Nescafe can', totalCents: 100, discountCents: 160 },
            { name: 'Deposit', totalCents: 10 },
          ],
          totalCents: 110,
          participants: [{ name: 'Alicia', isOwner: true, isPayer: true }],
          allocations: [[0], [0]],
        }),
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(201);
    expect(sent.p_bill?.items).toMatchObject([
      { name: 'Nescafe can', totalCents: 100, discountCents: 160 },
      { name: 'Deposit', totalCents: 10, discountCents: 0 },
    ]);
  });

  it('serves exchange rates and says when none can be found', async () => {
    const seen: string[] = [];
    const app = createApp({
      fx: fxRoutes(async (from, to, date) => {
        seen.push(`${from}-${to}-${date}`);
        return to === 'XXX' ? null : { rate: 0.0092, date: '2026-10-23', source: 'reference' };
      }),
    });
    const t = await token();
    const get = (q: string) =>
      app.request(`/v1/fx?${q}`, { headers: { Authorization: `Bearer ${t}` } }, env(), ctx);
    // Converting is part of Plus.
    routes['GET /rest/v1/entitlements'] = () => null;
    const free = await get('from=JPY&to=SGD&date=2026-10-23');
    expect(free.status).toBe(403);
    expect(await free.json()).toMatchObject({ error: 'plus_required' });
    routes['GET /rest/v1/entitlements'] = () => ({
      tier: 'paid',
      status: 'active',
      source: 'stripe',
      current_period_end: '2099-01-01T00:00:00Z',
    });
    const ok = await get('from=JPY&to=SGD&date=2026-10-23');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      from: 'JPY',
      to: 'SGD',
      rate: 0.0092,
      date: '2026-10-23',
      source: 'reference',
    });
    expect(seen).toEqual(['JPY-SGD-2026-10-23']);
    expect((await get('from=JPY&to=XXX')).status).toBe(503);
    expect((await get('from=SGD&to=SGD')).status).toBe(400);
    expect((await get('from=sgd&to=JPY')).status).toBe(400);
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
  it('sorts Workers AI failures into actionable reasons', async () => {
    expect(
      classifyAiError(
        new Error('3036: Account limited, you have used up your daily free allocation of 10,000 neurons'),
      ),
    ).toBe('ai_daily_limit');
    expect(classifyAiError(new Error('3040: Capacity temporarily exceeded'))).toBe('ai_busy');
    expect(classifyAiError(new Error('5007: No such model'))).toBe('ai_unavailable');
    expect(classifyAiError(new Error('timeout'))).toBe('timeout');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ocr = new WorkersAiOcr({
      ...({} as Env),
      OCR_MODEL: 'm',
      OCR_STRUCTURE_MODEL: 't',
      AI: { run: async () => Promise.reject(new Error('3036: daily free allocation used')) } as unknown as Ai,
    });
    const out = await ocr.extract(
      new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      'image/jpeg',
    );
    expect(out).toMatchObject({ ok: false, reason: 'error', detail: 'ai_daily_limit' });
    errors.mockRestore();
  });
});

describe('ocr speed', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const good = JSON.stringify({
    merchant: 'Cafe',
    items: [{ name: 'Kopi', qty: 1, total: '2.50' }],
    total: '2.50',
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('races the fallback model when the main one is slow, and takes the first good read', async () => {
    const seen: string[] = [];
    const ocr = new WorkersAiOcr(
      {
        ...({} as Env),
        OCR_MODEL: 'slow',
        OCR_FALLBACK_MODEL: 'fast',
        OCR_STRUCTURE_MODEL: 't',
        AI: {
          run: async (m: string, input: Record<string, unknown>) => {
            seen.push(m);
            expect(input.response_format).toBeUndefined(); // no JSON mode for vision calls
            if (m === 'slow') await wait(500);
            return { response: good };
          },
        } as unknown as Ai,
      },
      { columnsWaitMs: 0, hedgeAfterMs: 20, budgetMs: 2000 },
    );
    const t0 = Date.now();
    const out = await ocr.extract(jpeg, 'image/jpeg');
    expect(out).toMatchObject({ ok: true, model: 'fast' });
    expect(Date.now() - t0).toBeLessThan(400);
    expect(seen).toEqual(['slow', 'fast']);
  });

  it('reads the compact answer (short keys, rows as arrays) into a receipt', async () => {
    const compact = JSON.stringify({
      m: 'Kopi Corner',
      d: '2026-10-21',
      t: '13:05',
      c: 'SGD',
      i: [
        ['Kopi C', 2, '3.40'],
        ['Kaya toast', 1, '2.80'],
      ],
      s: '6.20',
      a: [
        ['service', 'SVC CHG 10%', '0.62', 10],
        ['tax', 'GST 9%', '0.61', 9],
      ],
      T: '7.43',
    });
    const phases: string[] = [];
    const ocr = new WorkersAiOcr({
      ...({} as Env),
      OCR_MODEL: 'main',
      OCR_STRUCTURE_MODEL: 't',
      AI: { run: async () => ({ response: compact }) } as unknown as Ai,
    });
    const out = await ocr.extract(jpeg, 'image/jpeg', { onPhase: (p) => phases.push(p) });
    expect(out.ok).toBe(true);
    if (out.ok !== true) return;
    expect(out.receipt.merchant).toBe('Kopi Corner');
    expect(out.receipt.items.map((i) => [i.name, i.qty, i.totalCents])).toEqual([
      ['Kopi C', 2, 340],
      ['Kaya toast', 1, 280],
    ]);
    expect(out.receipt.totalCents).toBe(743);
    expect(out.check.ok).toBe(true);
    expect(phases).toEqual(['reading']);
    // The named-field answer still works too.
    expect(expandCompact({ merchant: 'X', items: [] })).toEqual({ merchant: 'X', items: [] });
    expect(
      (
        expandCompact({
          m: '7-Eleven',
          i: [
            ['Can', 1, '2.60', '1.60'],
            ['Candy', 1, '1.30'],
          ],
          T: '2.90',
        }) as {
          items: unknown[];
        }
      ).items,
    ).toEqual([
      { name: 'Can', qty: 1, total: '2.60', promo: '1.60' },
      { name: 'Candy', qty: 1, total: '1.30', promo: null },
    ]);
    // The date as printed and the shop's country come through for the app to read.
    expect(expandCompact({ m: 'X', d: '8/11/2026', k: 'SG', T: '5.00' })).toMatchObject({
      date: '8/11/2026',
      country: 'SG',
    });
  });

  it('says when the backup reader starts, for the progress shown while streaming', async () => {
    const phases: string[] = [];
    const ocr = new WorkersAiOcr(
      {
        ...({} as Env),
        OCR_MODEL: 'slow',
        OCR_FALLBACK_MODEL: 'backup',
        OCR_STRUCTURE_MODEL: 't',
        AI: {
          run: async (m: string) => (m === 'slow' ? new Promise(() => {}) : { response: good }),
        } as unknown as Ai,
      },
      { columnsWaitMs: 0, hedgeAfterMs: 10, budgetMs: 1000 },
    );
    const out = await ocr.extract(jpeg, 'image/jpeg', { onPhase: (p) => phases.push(p) });
    expect(out).toMatchObject({ ok: true, model: 'backup' });
    expect(phases).toEqual(['reading', 'backup']);
  });

  it('asks Moondream one question about the image and reads its answer', async () => {
    const inputs: Record<string, unknown>[] = [];
    const ocr = new WorkersAiOcr(
      {
        ...({} as Env),
        OCR_MODEL: 'slow',
        OCR_FALLBACK_MODEL: '@cf/moondream/moondream3.1-9B-A2B',
        OCR_STRUCTURE_MODEL: 't',
        AI: {
          run: async (m: string, input: Record<string, unknown>) => {
            if (m === 'slow') return new Promise(() => {});
            inputs.push(input);
            return { answer: `Here it is: ${good}` };
          },
        } as unknown as Ai,
      },
      { columnsWaitMs: 0, hedgeAfterMs: 10, budgetMs: 1000 },
    );
    const out = await ocr.extract(jpeg, 'image/jpeg');
    expect(out).toMatchObject({ ok: true, model: '@cf/moondream/moondream3.1-9B-A2B' });
    expect(inputs[0]).toMatchObject({ task: 'query', reasoning: false });
    expect(String(inputs[0]!.image)).toMatch(/^data:image\/jpeg;base64,/);
    expect(String(inputs[0]!.question)).toContain('ONE line of minified JSON');
    expect(inputs[0]!.messages).toBeUndefined();
  });

  it('only uses the fallback when needed, and gives up within the time budget', async () => {
    const seen: string[] = [];
    const quick = new WorkersAiOcr(
      {
        ...({} as Env),
        OCR_MODEL: 'main',
        OCR_FALLBACK_MODEL: 'fast',
        OCR_STRUCTURE_MODEL: 't',
        AI: { run: async (m: string) => (seen.push(m), { response: good }) } as unknown as Ai,
      },
      { columnsWaitMs: 0, hedgeAfterMs: 200 },
    );
    expect(await quick.extract(jpeg, 'image/jpeg')).toMatchObject({ ok: true, model: 'main' });
    expect(seen).toEqual(['main']);

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stuck = new WorkersAiOcr(
      {
        ...({} as Env),
        OCR_MODEL: 'main',
        OCR_FALLBACK_MODEL: 'fast',
        OCR_STRUCTURE_MODEL: 't',
        AI: { run: () => new Promise(() => {}) } as unknown as Ai,
      },
      { columnsWaitMs: 0, hedgeAfterMs: 10, budgetMs: 80 },
    );
    const t0 = Date.now();
    expect(await stuck.extract(jpeg, 'image/jpeg')).toMatchObject({ ok: false, reason: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(300);
    errors.mockRestore();
  });
});

describe('account deletion', () => {
  const USER = '00000000-0000-0000-0000-00000000000a';
  async function del() {
    return createApp().request(
      '/v1/me',
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE' }),
      },
      env({ STRIPE_SECRET_KEY: 'sk_live_x' }),
      ctx,
    );
  }
  function base(ent: Record<string, unknown> | null) {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => ent;
    routes['POST /rest/v1/audit_log'] = () => null;
    routes[`POST /storage/v1/object/list/avatars`] = () => [{ name: '0123456789abcdef0123456789abcdef.jpg' }];
    routes['DELETE /storage/v1/object/avatars'] = () => [];
    routes[`DELETE /auth/v1/admin/users/${USER}`] = () => ({});
  }

  it('cancels a Stripe subscription straight away, then deletes the account and photo', async () => {
    base({
      source: 'stripe',
      status: 'active',
      lifetime: false,
      stripe_subscription_id: 'sub_1',
      stripe_mode: 'live',
    });
    routes['GET /v1/subscriptions/sub_1'] = () => ({
      id: 'sub_1',
      object: 'subscription',
      status: 'active',
      metadata: {},
    });
    routes['POST /v1/subscriptions/sub_1'] = () => ({
      id: 'sub_1',
      object: 'subscription',
      status: 'active',
    });
    routes['DELETE /v1/subscriptions/sub_1'] = () => ({
      id: 'sub_1',
      object: 'subscription',
      status: 'canceled',
    });
    const res = await del();
    expect(res.status).toBe(204);
    const order = calls.filter((c) => /subscriptions|admin\/users|storage/.test(c));
    expect(order).toEqual([
      'GET /v1/subscriptions/sub_1',
      'POST /v1/subscriptions/sub_1',
      'DELETE /v1/subscriptions/sub_1',
      'POST /storage/v1/object/list/avatars',
      'DELETE /storage/v1/object/avatars',
      `DELETE /auth/v1/admin/users/${USER}`,
    ]);
  });

  it('keeps the account when Stripe cannot confirm the cancellation', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    base({
      source: 'stripe',
      status: 'active',
      lifetime: false,
      stripe_subscription_id: 'sub_2',
      stripe_mode: 'live',
    });
    routes['GET /v1/subscriptions/sub_2'] = () => {
      throw new Error('network down');
    };
    const res = await del();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'subscription_cancel_failed' });
    expect(calls).not.toContain(`DELETE /auth/v1/admin/users/${USER}`);
    errors.mockRestore();
  });

  it('asks people billed by an app store to cancel there first', async () => {
    base({
      source: 'app_store',
      status: 'active',
      lifetime: false,
      stripe_subscription_id: null,
      stripe_mode: null,
    });
    const res = await del();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'cancel_store_subscription_first' });
  });
});

describe('profile photos', () => {
  async function put(bytes: Uint8Array, type = 'image/jpeg') {
    return createApp().request(
      '/v1/me/avatar',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': type },
        body: bytes,
      },
      env(),
      ctx,
    );
  }
  it('stores a small JPEG privately and returns a signed link', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    let uploaded = '';
    routes['PATCH /rest/v1/profiles'] = () => null;
    routes['POST /storage/v1/object/list/avatars'] = () => [];
    const img = new Uint8Array(2000);
    img.set([0xff, 0xd8, 0xff, 0xe0]);
    const res0 = await (async () => {
      // Upload path is random: accept any object under the user's folder.
      const realFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname.startsWith('/storage/v1/object/avatars/') && init.method === 'POST') {
          uploaded = url.pathname;
          return new Response(JSON.stringify({ Key: url.pathname }), { status: 200 });
        }
        if (url.pathname === '/storage/v1/object/sign/avatars') {
          const { paths } = JSON.parse(String(init.body)) as { paths: string[] };
          return new Response(
            JSON.stringify(paths.map((p) => ({ path: p, signedURL: `/object/sign/avatars/${p}?token=t` }))),
            { status: 200 },
          );
        }
        return realFetch(input, init);
      });
      return put(img);
    })();
    expect(res0.status).toBe(200);
    expect(uploaded).toMatch(
      /^\/storage\/v1\/object\/avatars\/0{8}-0{4}-0{4}-0{4}-0{11}a\/[0-9a-f]{32}\.jpg$/,
    );
    const body = (await res0.json()) as { avatarUrl: string };
    expect(body.avatarUrl).toContain('/storage/v1/object/sign/avatars/');
  });

  it('rejects files that are not small JPEG or WebP images', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const png = new Uint8Array(500);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    expect((await put(png, 'image/png')).status).toBe(415);
    const big = new Uint8Array(61 * 1024);
    big.set([0xff, 0xd8, 0xff]);
    expect((await put(big)).status).toBe(413);
  });

  it('is not available to guests', async () => {
    const res = await createApp().request(
      '/v1/me/avatar',
      { method: 'DELETE', headers: { Authorization: `Bearer ${await token({ is_anonymous: true })}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(403);
  });
});

describe('sign-in codes', () => {
  const USER = '00000000-0000-0000-0000-00000000000a';
  const post = (path: string, body: unknown, over: Partial<Env> = {}) =>
    createApp().request(
      path,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      env({ TURNSTILE_SECRET_KEY: 'ts', CODE_HMAC_SECRET: 'code-secret', ...over }),
      ctx,
    );
  const human = () => {
    routes['POST /turnstile/v0/siteverify'] = () => ({
      success: true,
      hostname: 'zenoapp.midnightpoetry.studio',
    });
  };

  it('makes uniform six-digit codes', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = sixDigits();
      expect(c).toMatch(/^\d{6}$/);
      seen.add(c);
    }
    expect(seen.size).toBeGreaterThan(1990);
  });

  it('emails its own code through Resend, never through Supabase', async () => {
    human();
    routes['POST /rest/v1/rpc/find_confirmed_user_id_by_email'] = () => USER;
    let issued: Record<string, unknown> = {};
    routes['POST /rest/v1/rpc/issue_sign_in_code'] = (_u, init) => {
      issued = JSON.parse(String(init.body));
      return { status: 'ok' };
    };
    let mail: { subject: string; text: string; to: string[] } | null = null;
    routes['POST /emails'] = (_u, init) => {
      mail = JSON.parse(String(init.body));
      return { id: 'm1' };
    };
    const res = await post('/v1/auth/code', { email: ' Alicia@Example.com ', captchaToken: 't' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, expiresIn: 600, resendIn: 30 });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.some((k) => k.includes('/auth/v1/otp'))).toBe(false);
    expect(mail).not.toBeNull();
    const code = mail!.subject.slice(0, 6);
    expect(mail!.subject).toBe(`${code} is your Zeno sign-in code`);
    expect(mail!.to).toEqual(['alicia@example.com']);
    // Only HMACs are stored: neither the code nor the address.
    expect(issued.p_email_hash).toBe(await emailHash('code-secret', 'alicia@example.com'));
    expect(issued.p_code_hash).toBe(await codeHash('code-secret', 'alicia@example.com', code));
    expect(JSON.stringify(issued)).not.toContain(code);
    expect(JSON.stringify(issued)).not.toContain('alicia');
  });

  it('works with no code or IP secret set, using a key derived from the service-role key', async () => {
    human();
    routes['POST /rest/v1/rpc/find_confirmed_user_id_by_email'] = () => USER;
    let issued: Record<string, unknown> = {};
    routes['POST /rest/v1/rpc/issue_sign_in_code'] = (_u, init) => {
      issued = JSON.parse(String(init.body));
      return { status: 'ok' };
    };
    routes['POST /emails'] = () => ({ id: 'm1' });
    const res = await post(
      '/v1/auth/code',
      { email: 'alicia@example.com', captchaToken: 't' },
      { CODE_HMAC_SECRET: '', IP_HASH_SECRET: '' },
    );
    expect(res.status).toBe(200);
    expect(issued.p_email_hash).toMatch(/^[0-9a-f]{64}$/);
    const derived = await secretOr(undefined, { SUPABASE_SERVICE_ROLE_KEY: 'sk' }, 'sign-in-codes');
    expect(issued.p_email_hash).toBe(await emailHash(derived, 'alicia@example.com'));
    expect(derived).not.toBe('sk');
  });

  it('answers the same for an address with no account, and sends nothing', async () => {
    human();
    routes['POST /rest/v1/rpc/find_confirmed_user_id_by_email'] = () => null;
    routes['POST /rest/v1/rpc/issue_sign_in_code'] = () => ({ status: 'ok' });
    const res = await post('/v1/auth/code', { email: 'nobody@example.com', captchaToken: 't' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).not.toContain('POST /emails');
  });

  it('checks Turnstile first, and needs its secret in production', async () => {
    routes['POST /turnstile/v0/siteverify'] = () => ({ success: false });
    const bot = await post('/v1/auth/code', { email: 'a@example.com', captchaToken: 'bad' });
    expect(bot.status).toBe(400);
    expect(await bot.json()).toMatchObject({ error: 'captcha_failed' });
    expect(calls.some((k) => k.includes('issue_sign_in_code'))).toBe(false);

    routes['POST /turnstile/v0/siteverify'] = () => ({ success: true, hostname: 'evil.example' });
    expect((await post('/v1/auth/code', { email: 'a@example.com', captchaToken: 't' })).status).toBe(400);

    const unset = await post('/v1/auth/code', { email: 'a@example.com' }, { TURNSTILE_SECRET_KEY: '' });
    expect(unset.status).toBe(503);
    expect(await unset.json()).toMatchObject({
      error: 'server_not_configured',
      missing: ['TURNSTILE_SECRET_KEY'],
    });
  });

  it('passes on the resend wait and the hourly limit', async () => {
    human();
    routes['POST /rest/v1/rpc/find_confirmed_user_id_by_email'] = () => USER;
    routes['POST /rest/v1/rpc/issue_sign_in_code'] = () => ({ status: 'wait', retry_after: 12 });
    const wait = await post('/v1/auth/code', { email: 'a@example.com', captchaToken: 't' });
    expect(wait.status).toBe(429);
    expect(await wait.json()).toMatchObject({ error: 'code_wait', retryAfter: 12 });
    routes['POST /rest/v1/rpc/issue_sign_in_code'] = () => ({ status: 'hourly' });
    const hourly = await post('/v1/auth/code', { email: 'a@example.com', captchaToken: 't' });
    expect(await hourly.json()).toMatchObject({ error: 'too_many_codes' });
  });

  it('swaps a right code for a one-time sign-in token, for confirmed accounts only', async () => {
    const hash = await codeHash('code-secret', 'alicia@example.com', '123456');
    routes['POST /rest/v1/rpc/claim_sign_in_attempt'] = () => [
      { id: 'c1', code_hash: hash, user_id: USER, attempts: 1, locked: false },
    ];
    routes['POST /rest/v1/rpc/consume_sign_in_code'] = () => USER;
    routes[`GET /auth/v1/admin/users/${USER}`] = () => ({
      id: USER,
      email: 'alicia@example.com',
      email_confirmed_at: '2026-10-20T00:00:00Z',
    });
    let linkBody: Record<string, unknown> = {};
    routes['POST /auth/v1/admin/generate_link'] = (_u, init) => {
      linkBody = JSON.parse(String(init.body));
      return { id: USER, email: 'alicia@example.com', hashed_token: 'th_1', verification_type: 'magiclink' };
    };
    const res = await post('/v1/auth/code/verify', { email: 'Alicia@example.com', code: '123456' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tokenHash: 'th_1', type: 'magiclink' });
    expect(linkBody).toMatchObject({ type: 'magiclink', email: 'alicia@example.com' });
    expect(calls).not.toContain(`PUT /auth/v1/admin/users/${USER}`);

    // An address that isn't confirmed (any more) never signs in with a code, and is never confirmed by one.
    calls.length = 0;
    routes[`GET /auth/v1/admin/users/${USER}`] = () => ({
      id: USER,
      email: 'alicia@example.com',
      email_confirmed_at: null,
    });
    const unconfirmed = await post('/v1/auth/code/verify', { email: 'alicia@example.com', code: '123456' });
    expect(unconfirmed.status).toBe(400);
    expect(calls.some((k) => k.startsWith('PUT') || k.includes('generate_link'))).toBe(false);
  });

  it('signs in with the authenticator alone, handing out a session only for a right code', async () => {
    human();
    const FACTOR = '11111111-1111-1111-1111-111111111111';
    routes['POST /rest/v1/rpc/claim_authenticator_attempt'] = () => 'ok';
    routes['POST /rest/v1/rpc/find_confirmed_user_id_by_email'] = () => USER;
    routes['POST /rest/v1/rpc/verified_totp_factor'] = () => FACTOR;
    routes['POST /auth/v1/admin/generate_link'] = () => ({
      id: USER,
      email: 'alicia@example.com',
      hashed_token: 'th_2',
      verification_type: 'magiclink',
    });
    let verifyBody: Record<string, unknown> = {};
    routes['POST /auth/v1/verify'] = (_u, init) => {
      verifyBody = JSON.parse(String(init.body));
      return { access_token: 'aal1', refresh_token: 'r1' };
    };
    routes[`POST /auth/v1/factors/${FACTOR}/challenge`] = () => ({ id: 'ch1' });
    let totpBody: Record<string, unknown> = {};
    routes[`POST /auth/v1/factors/${FACTOR}/verify`] = (_u, init) => {
      totpBody = JSON.parse(String(init.body));
      return { access_token: 'aal2', refresh_token: 'r2' };
    };
    const ok = await post('/v1/auth/authenticator', {
      email: 'Alicia@example.com',
      code: '424242',
      captchaToken: 't',
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ accessToken: 'aal2', refreshToken: 'r2' });
    expect(verifyBody).toEqual({ type: 'magiclink', token_hash: 'th_2' });
    expect(totpBody).toEqual({ challenge_id: 'ch1', code: '424242' });
    expect(calls).not.toContain('POST /emails');

    // A wrong code: no tokens, and the half-made session is signed out again.
    routes[`POST /auth/v1/factors/${FACTOR}/verify`] = () => {
      throw new Error('invalid');
    };
    routes['POST /auth/v1/logout'] = () => ({});
    const wrong = await post('/v1/auth/authenticator', {
      email: 'alicia@example.com',
      code: '000000',
      captchaToken: 't',
    });
    expect(wrong.status).toBe(400);
    const body = await wrong.json();
    expect(body).toMatchObject({ error: 'invalid_code' });
    expect(JSON.stringify(body)).not.toContain('aal1');
    expect(calls).toContain('POST /auth/v1/logout');
  });

  it('answers the same for no account or no authenticator, and stops after 5 tries', async () => {
    human();
    routes['POST /rest/v1/rpc/claim_authenticator_attempt'] = () => 'ok';
    routes['POST /rest/v1/rpc/find_confirmed_user_id_by_email'] = () => null;
    const start = Date.now();
    const none = await post('/v1/auth/authenticator', {
      email: 'nobody@example.com',
      code: '123456',
      captchaToken: 't',
    });
    expect(none.status).toBe(400);
    expect(await none.json()).toMatchObject({ error: 'invalid_code' });
    expect(Date.now() - start).toBeGreaterThanOrEqual(MIN_REFUSAL_MS - 50);
    expect(calls.some((k) => k.includes('generate_link'))).toBe(false);

    routes['POST /rest/v1/rpc/claim_authenticator_attempt'] = () => 'locked';
    const locked = await post('/v1/auth/authenticator', {
      email: 'alicia@example.com',
      code: '123456',
      captchaToken: 't',
    });
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ error: 'too_many_attempts' });
  });

  it('refuses a wrong, used-up or locked code', async () => {
    const hash = await codeHash('code-secret', 'alicia@example.com', '123456');
    routes['POST /rest/v1/rpc/claim_sign_in_attempt'] = () => [
      { id: 'c1', code_hash: hash, user_id: USER, attempts: 2, locked: false },
    ];
    const wrong = await post('/v1/auth/code/verify', { email: 'alicia@example.com', code: '654321' });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: 'invalid_code', attemptsLeft: 3 });

    routes['POST /rest/v1/rpc/consume_sign_in_code'] = () => null;
    const used = await post('/v1/auth/code/verify', { email: 'alicia@example.com', code: '123456' });
    expect(used.status).toBe(400);

    routes['POST /rest/v1/rpc/claim_sign_in_attempt'] = () => [
      { id: 'c1', code_hash: null, user_id: null, attempts: 5, locked: true },
    ];
    const locked = await post('/v1/auth/code/verify', { email: 'alicia@example.com', code: '123456' });
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ error: 'too_many_attempts' });

    routes['POST /rest/v1/rpc/claim_sign_in_attempt'] = () => [];
    expect((await post('/v1/auth/code/verify', { email: 'alicia@example.com', code: '123456' })).status).toBe(
      400,
    );
    expect(calls.some((k) => k.includes('generate_link'))).toBe(false);
  });
});

describe('admin: grant Plus', () => {
  const TARGET = '5e563566-f3c6-40b7-9efb-09c6f2c52894';
  const grant = async (body: Record<string, unknown>) =>
    createApp().request(
      `/v1/admin/users/${TARGET}/entitlement`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await token({ sub: '00000000-0000-0000-0000-0000000000ff', aal: 'aal2' })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      env(),
      ctx,
    );

  it('fills in a missing profile first, so older accounts can be granted Plus', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes[`GET /auth/v1/admin/users/${TARGET}`] = () => ({
      id: TARGET,
      email: 'x@example.com',
      is_anonymous: false,
    });
    const order: string[] = [];
    routes['POST /rest/v1/profiles'] = (u, init) => {
      order.push(
        `profile:${u.searchParams.get('on_conflict')}:${String((init.headers as Record<string, string>)?.Prefer ?? new Headers(init.headers).get('Prefer'))}`,
      );
      return null;
    };
    routes['POST /rest/v1/audit_log'] = () => {
      order.push('audit');
      return null;
    };
    let saved: Record<string, unknown> = {};
    routes['POST /rest/v1/entitlements'] = (_u, init) => {
      order.push('entitlement');
      saved = JSON.parse(String(init.body));
      return null;
    };
    const res = await grant({ tier: 'paid', months: 3, reason: 'Support case' });
    expect(res.status).toBe(200);
    expect(order[0]).toMatch(/^profile:id:.*ignore-duplicates/);
    expect(order.slice(1)).toEqual(['audit', 'entitlement']);
    expect(saved).toMatchObject({ user_id: TARGET, tier: 'paid', source: 'admin', lifetime: false });
  });

  it('says when the account does not exist, or is a guest', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes[`GET /auth/v1/admin/users/${TARGET}`] = () => ({ id: TARGET, is_anonymous: true });
    expect((await grant({ tier: 'paid', months: 1, reason: 'Support case' })).status).toBe(400);
    expect(calls.some((k) => k.includes('entitlements'))).toBe(false);
  });
});

describe('admin: promo codes', () => {
  const PROMO = '22222222-3333-4444-8555-666666666666';
  const call = async (method: string, body: Record<string, unknown>) =>
    createApp().request(
      `/v1/admin/promos/${PROMO}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${await token({ sub: '00000000-0000-0000-0000-0000000000ff', aal: 'aal2' })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      env(),
      ctx,
    );
  beforeEach(() => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes['POST /rest/v1/audit_log'] = () => null;
  });

  it('edits the name, months, uses and last day, never below the uses so far', async () => {
    routes['GET /rest/v1/promo_codes'] = () => ({
      id: PROMO,
      kind: 'months_free',
      redeemed_count: 3,
      deleted_at: null,
    });
    let patch: Record<string, unknown> = {};
    routes['PATCH /rest/v1/promo_codes'] = (_u, init) => {
      patch = JSON.parse(String(init.body));
      return null;
    };
    const low = await call('PATCH', { maxRedemptions: 2, reason: 'Fewer uses' });
    expect(low.status).toBe(400);
    expect(await low.json()).toMatchObject({ error: 'max_below_used', used: 3 });

    const ok = await call('PATCH', {
      label: 'Launch week',
      value: 2,
      maxRedemptions: 50,
      expiresAt: null,
      reason: 'Extend the launch',
    });
    expect(ok.status).toBe(200);
    expect(patch).toEqual({ label: 'Launch week', value: 2, max_redemptions: 50, expires_at: null });
  });

  it('has no months to edit on a lifetime code, and nothing to edit once deleted', async () => {
    routes['GET /rest/v1/promo_codes'] = () => ({
      id: PROMO,
      kind: 'lifetime',
      redeemed_count: 0,
      deleted_at: null,
    });
    expect((await call('PATCH', { value: 3, reason: 'More months' })).status).toBe(400);
    routes['GET /rest/v1/promo_codes'] = () => ({
      id: PROMO,
      kind: 'months_free',
      redeemed_count: 0,
      deleted_at: '2026-10-24T00:00:00Z',
    });
    expect((await call('PATCH', { label: 'Again', reason: 'Rename it' })).status).toBe(404);
  });

  it('deletes an unused code, and archives a used one so the record stays', async () => {
    routes['GET /rest/v1/promo_codes'] = () => ({ id: PROMO, redeemed_count: 0, deleted_at: null });
    routes['DELETE /rest/v1/promo_codes'] = () => null;
    const gone = await call('DELETE', { reason: 'Made by mistake' });
    expect(await gone.json()).toEqual({ ok: true, removed: 'deleted' });
    expect(calls).toContain('DELETE /rest/v1/promo_codes');

    calls.length = 0;
    routes['GET /rest/v1/promo_codes'] = () => ({ id: PROMO, redeemed_count: 4, deleted_at: null });
    let archived: Record<string, unknown> = {};
    routes['PATCH /rest/v1/promo_codes'] = (_u, init) => {
      archived = JSON.parse(String(init.body));
      return null;
    };
    const kept = await call('DELETE', { reason: 'Campaign over' });
    expect(await kept.json()).toEqual({ ok: true, removed: 'archived' });
    expect(archived).toMatchObject({ active: false });
    expect(typeof archived.deleted_at).toBe('string');
    expect(calls).not.toContain('DELETE /rest/v1/promo_codes');
  });
});

describe('friends', () => {
  it('removes a friend, either way round, and only a real friendship', async () => {
    const ME = '00000000-0000-0000-0000-00000000000a';
    const FRIEND = '11111111-2222-4333-8444-000000000001';
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    let query = '';
    routes['DELETE /rest/v1/friendships'] = (u) => {
      query = u.search;
      return null;
    };
    const del = async (id: string) =>
      createApp().request(
        `/v1/friends/${id}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${await token()}` } },
        env(),
        ctx,
      );
    // The mock can't send a row count, so the route answers "not friends"; the query is what matters.
    await del(FRIEND);
    expect(query).toContain(`user_a=eq.${ME}`);
    expect(query).toContain(`user_b=eq.${FRIEND}`);
    expect((await del(ME)).status).toBe(404);
    expect((await del('not-a-uuid')).status).toBe(404);
  });
});

describe('usernames', () => {
  const ME = '00000000-0000-0000-0000-00000000000a';
  async function req(path: string, init: RequestInit = {}, claims: Record<string, unknown> = {}) {
    return createApp().request(
      path,
      {
        ...init,
        headers: { Authorization: `Bearer ${await token(claims)}`, 'Content-Type': 'application/json' },
      },
      env(),
      ctx,
    );
  }
  it('checks and saves a username, refusing symbols, reserved and taken names', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/profiles'] = (url) =>
      url.searchParams.get('username') === 'eq.bentan88'
        ? { id: 'other', display_name: 'Ben', username: 'bentan88' }
        : null;
    expect(await (await req('/v1/me/username/bentan88')).json()).toMatchObject({ available: false });
    expect(await (await req('/v1/me/username/alicia88')).json()).toMatchObject({ available: true });
    expect(await (await req('/v1/me/username/zenoadmin')).json()).toMatchObject({ available: false });
    expect(await (await req('/v1/me/username/ab_cd!')).json()).toMatchObject({ available: false });

    let saved: unknown = null;
    routes['PATCH /rest/v1/profiles'] = (_u, init) => {
      saved = JSON.parse(String(init.body));
      return null;
    };
    const ok = await req('/v1/me', { method: 'PATCH', body: JSON.stringify({ username: '@Alicia88' }) });
    expect(ok.status).toBe(200);
    expect(saved).toEqual({ username: 'alicia88' });
    const bad = await req('/v1/me', { method: 'PATCH', body: JSON.stringify({ username: 'al' }) });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'username_invalid' });
    const reserved = await req('/v1/me', { method: 'PATCH', body: JSON.stringify({ username: 'support' }) });
    expect(reserved.status).toBe(409);
  });

  it('finds people by exact username, showing only their name', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/profiles'] = (url) =>
      url.searchParams.get('username') === 'eq.danlim88'
        ? { id: 'd', display_name: 'Daniel Lim', username: 'danlim88' }
        : url.searchParams.get('username') === 'eq.alicia88'
          ? { id: ME, display_name: 'Alicia', username: 'alicia88' }
          : null;
    const found = await req('/v1/people/DanLim88');
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ username: 'danlim88', name: 'Daniel Lim' });
    expect((await req('/v1/people/nobody99')).status).toBe(404);
    expect((await req('/v1/people/alicia88')).status).toBe(404);
    expect((await req('/v1/people/danlim88', {}, { is_anonymous: true })).status).toBe(403);
  });
});

describe('recent people', () => {
  it('lists people from your recent bills once each, newest first, without you', async () => {
    const ME = '00000000-0000-0000-0000-00000000000a';
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/bills'] = () => [
      { id: 'b2', created_at: '2026-10-20T00:00:00Z' },
      { id: 'b1', created_at: '2026-10-01T00:00:00Z' },
    ];
    routes['GET /rest/v1/bill_participants'] = () => [
      { bill_id: 'b1', display_name: 'Raj', user_id: null },
      { bill_id: 'b1', display_name: 'Alicia', user_id: ME },
      { bill_id: 'b2', display_name: 'raj', user_id: null },
      { bill_id: 'b2', display_name: 'Daniel', user_id: 'u-d' },
      { bill_id: 'b1', display_name: 'Dan L', user_id: 'u-d' },
    ];
    routes['GET /rest/v1/profiles'] = () => [{ id: 'u-d', username: 'danlim88', avatar_path: null }];
    routes['GET /rest/v1/recent_people_hidden'] = () => [];
    const res = await createApp().request(
      '/v1/recent-people',
      { headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      people: [
        { key: 'n:raj', name: 'raj', username: null, avatarUrl: null },
        { key: 'u:u-d', name: 'Daniel', username: 'danlim88', avatarUrl: null },
      ],
    });

    // Raj cleared after both bills: gone. Daniel cleared between them: back, from the newer bill.
    routes['GET /rest/v1/recent_people_hidden'] = () => [
      { person_key: 'n:raj', hidden_at: '2026-10-21T00:00:00Z' },
      { person_key: 'u:u-d', hidden_at: '2026-10-10T00:00:00Z' },
    ];
    const after = await createApp().request(
      '/v1/recent-people',
      { headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(((await after.json()) as { people: { key: string }[] }).people.map((p) => p.key)).toEqual([
      'u:u-d',
    ]);
  });

  it('clears one person, or everyone', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const saved: Record<string, unknown>[] = [];
    routes['POST /rest/v1/recent_people_hidden'] = (_u, init) => {
      saved.push(JSON.parse(String(init.body)));
      return null;
    };
    routes['DELETE /rest/v1/recent_people_hidden'] = () => null;
    const del = async (path: string) =>
      createApp().request(
        path,
        { method: 'DELETE', headers: { Authorization: `Bearer ${await token()}` } },
        env(),
        ctx,
      );
    expect((await del('/v1/recent-people/n%3Araj')).status).toBe(204);
    expect(saved[0]).toMatchObject({ person_key: 'n:raj' });
    expect((await del('/v1/recent-people')).status).toBe(204);
    expect(saved[1]).toMatchObject({ person_key: '*' });
    expect(calls).toContain('DELETE /rest/v1/recent_people_hidden');
    expect((await del('/v1/recent-people/bogus')).status).toBe(400);
  });
});

describe('ads', () => {
  const settings = {
    enabled: true,
    impressions_per_session: 2,
    placements: ['history', 'share'],
    network_enabled: false,
    adsense_client: 'ca-pub-1234567890123456',
    adsense_slots: { history: '1234567890' },
    consent_version: 3,
  };
  it('publishes the config without the publisher ID while the network is off', async () => {
    routes['GET /rest/v1/ad_settings'] = () => settings;
    const res = await createApp().request('/v1/ads/config', {}, env(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: true,
      perSession: 2,
      placements: ['history', 'share'],
      network: false,
      client: null,
      slots: {},
      consentVersion: 3,
      rewarded: false,
      rewardedAdUnit: null,
      rewardedPublisher: null,
    });
    routes['GET /rest/v1/ad_settings'] = () => ({ ...settings, network_enabled: true });
    const on = (await (await createApp().request('/v1/ads/config', {}, env(), ctx)).json()) as {
      client: string;
    };
    expect(on.client).toBe('ca-pub-1234567890123456');
  });

  it('rewarded ads: start, then claim once the ad has played, for the same person', async () => {
    const USER = '00000000-0000-0000-0000-00000000000a';
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => null;
    routes['GET /rest/v1/ad_settings'] = () => ({
      ...settings,
      rewarded_enabled: true,
      rewarded_ad_unit: '/1234567/zeno_rewarded',
    });
    const subjects: string[] = [];
    routes['POST /rest/v1/rpc/start_ad_reward'] = (_u, init) => {
      subjects.push(JSON.parse(String(init.body)).p_subject);
      return {
        status: 'ok',
        id: '11111111-2222-4333-8444-555555555555',
        scans: 2,
        leftToday: 2,
        leftThisMonth: 3,
      };
    };
    let grant: Record<string, unknown> = {};
    routes['POST /rest/v1/rpc/grant_ad_reward'] = (_u, init) => {
      grant = JSON.parse(String(init.body));
      return { status: 'ok', scans: 2 };
    };
    routes['POST /rest/v1/rpc/scan_quota'] = () => [
      { used: 10, max_scans: 12, period: 'month', resets_on: '2026-11-01' },
    ];
    let bonusQuery = '';
    routes['GET /rest/v1/scan_bonus'] = (u) => {
      bonusQuery = u.search;
      return { scans: 2 };
    };
    const call = async (path: string, body?: unknown) =>
      createApp().request(
        path,
        {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        },
        env(),
        ctx,
      );
    const start = await call('/v1/ads/reward/start', {});
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ scans: 2, adUnit: '/1234567/zeno_rewarded', minSeconds: 8 });
    expect(subjects).toEqual([USER]);

    const claim = await call('/v1/ads/reward/claim', { id: '11111111-2222-4333-8444-555555555555' });
    expect(claim.status).toBe(200);
    expect(await claim.json()).toEqual({
      scans: 2,
      quota: { used: 10, max: 12, remaining: 2, period: 'month', resetsOn: '2026-11-01', bonus: 2 },
    });
    expect(grant).toEqual({
      p_id: '11111111-2222-4333-8444-555555555555',
      p_subject: USER,
      p_min_seconds: 8,
    });
    expect(bonusQuery).toContain('period_start=eq.2026-10-01');

    routes['POST /rest/v1/rpc/grant_ad_reward'] = () => ({ status: 'too_soon' });
    const early = await call('/v1/ads/reward/claim', { id: '11111111-2222-4333-8444-555555555555' });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: 'reward_too_soon' });
  });

  it('rewarded ads: never for Plus, and refused while switched off', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/ad_settings'] = () => settings;
    routes['GET /rest/v1/entitlements'] = () => null;
    const off = await createApp().request(
      '/v1/ads/reward/start',
      { method: 'POST', headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({ error: 'reward_off' });
    expect(calls.some((k) => k.includes('start_ad_reward'))).toBe(false);

    routes['GET /rest/v1/entitlements'] = () => ({
      user_id: 'x',
      tier: 'paid',
      status: 'active',
      source: 'stripe',
      current_period_end: '2099-01-01T00:00:00Z',
    });
    const plus = await createApp().request(
      '/v1/ads/reward',
      { headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(await plus.json()).toMatchObject({ available: false, reason: 'off' });
  });

  it('counts impressions for free and guest users only', async () => {
    const counted: string[] = [];
    routes['POST /rest/v1/rpc/record_ad_impression'] = (_u, init) => {
      counted.push(String(init.body));
      return null;
    };
    routes['GET /rest/v1/entitlements'] = () => ({
      tier: 'free',
      status: 'active',
      source: null,
      current_period_end: null,
    });
    const post = async (claims: Record<string, unknown>) =>
      createApp().request(
        '/v1/ads/impression',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${await token(claims)}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ placement: 'history' }),
        },
        env(),
        ctx,
      );
    expect((await post({ is_anonymous: true })).status).toBe(204);
    expect((await post({})).status).toBe(204);
    routes['GET /rest/v1/entitlements'] = () => ({
      tier: 'paid',
      status: 'active',
      source: 'stripe',
      current_period_end: '2099-01-01T00:00:00Z',
    });
    expect((await post({})).status).toBe(204);
    expect(counted.map((b) => JSON.parse(b).p_tier)).toEqual(['guest', 'free']);
  });

  it('lets only owners change ad settings, with a reason, and needs a publisher ID for AdSense', async () => {
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes['POST /rest/v1/audit_log'] = () => null;
    routes['GET /rest/v1/ad_settings'] = () => settings;
    let saved: Record<string, unknown> | null = null;
    routes['PATCH /rest/v1/ad_settings'] = (_u, init) => {
      saved = JSON.parse(String(init.body));
      return null;
    };
    const put = async (body: Record<string, unknown>) =>
      createApp().request(
        '/v1/admin/ads',
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${await token({ sub: '00000000-0000-0000-0000-0000000000ff', aal: 'aal2' })}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
        env(),
        ctx,
      );
    const base = {
      enabled: true,
      perSession: 1,
      placements: ['history'],
      network: false,
      client: null,
      slots: {},
      reason: 'Launch ads',
    };
    expect((await put({ ...base, network: true })).status).toBe(400);
    const ok = await put({ ...base, askAgain: true });
    expect(ok.status).toBe(200);
    expect(saved).toMatchObject({ enabled: true, impressions_per_session: 1, consent_version: 4 });
    expect((await put({ ...base, reason: '' })).status).toBe(400);
  });
});

describe('reports', () => {
  it('names the foreign key when joining bills (two links exist), and sorts oldest first', async () => {
    let select = '';
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => ({
      tier: 'paid',
      status: 'active',
      source: 'stripe',
      current_period_end: '2099-01-01T00:00:00Z',
    });
    const bill = (id: string, created: string) => ({
      id: `p-${id}`,
      share_cents: 500,
      fx_share_cents: null,
      bills: {
        merchant: id,
        category: null,
        currency: 'SGD',
        total_cents: 1000,
        fx_currency: null,
        fx_total_cents: null,
        receipt_date: null,
        created_at: created,
        status: 'open',
        payer_participant_id: null,
      },
    });
    routes['GET /rest/v1/bill_participants'] = (url) => {
      select = url.searchParams.get('select') ?? '';
      return [bill('Later', '2026-10-20T10:00:00Z'), bill('Earlier', '2026-09-01T10:00:00Z')];
    };
    const res = await createApp().request(
      '/v1/reports?from=2026-05-01&to=2026-10-24&format=json',
      { headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(select).toContain('bills!bill_participants_bill_id_fkey!inner(');
    const body = (await res.json()) as { rows: { place: string }[] };
    expect(body.rows.map((r) => r.place)).toEqual(['Earlier', 'Later']);
  });

  it('neutralises spreadsheet formulas in CSV', () => {
    const csv = toCsv([
      {
        date: '2026-10-23',
        place: '=HYPERLINK("x")',
        category: '',
        currency: 'SGD',
        billTotalCents: 100,
        myShareCents: 50,
        paidByMe: false,
        status: 'open',
        receiptCurrency: 'SGD',
        receiptShareCents: 50,
      },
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
    const ok = await app.request(
      '/v1/health',
      { headers: { Origin: 'https://zenoapp.midnightpoetry.studio' } },
      env(),
      ctx,
    );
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
    const res = await app.request(
      '/v1/bills',
      { headers: { Authorization: `Bearer ${forged}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(401);
  });

  it('verifies signing-key (ES256) tokens with JWKS even when a legacy secret is set', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
    routes['GET /auth/v1/.well-known/jwks.json'] = () => ({ keys: [jwk] });
    routes['GET /rest/v1/admin_roles'] = () => null;
    const es = await new SignJWT({ role: 'authenticated', aal: 'aal1', email: 'owner@example.com' })
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setSubject('00000000-0000-0000-0000-0000000000aa')
      .setIssuer(`${SUPABASE_URL}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('5m')
      .sign(privateKey);
    const res = await createApp().request(
      '/v1/admin/status',
      { headers: { Authorization: `Bearer ${es}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ staff: false, email: 'owner@example.com' });
  });

  it('rejects HS256 tokens when no legacy secret is configured', async () => {
    const t = await token();
    const res = await createApp().request(
      '/v1/admin/status',
      { headers: { Authorization: `Bearer ${t}` } },
      env({ SUPABASE_JWT_SECRET: undefined }),
      ctx,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'jwt_secret_needed' });
  });

  it('names the setting when a token is refused, and tolerates a trailing slash in SUPABASE_URL', async () => {
    const t = await token();
    const ask = (over: Partial<Env>) =>
      createApp().request('/v1/admin/status', { headers: { Authorization: `Bearer ${t}` } }, env(over), ctx);
    routes['GET /rest/v1/admin_roles'] = () => null;
    expect((await ask({ SUPABASE_URL: `${SUPABASE_URL}/` })).status).toBe(200);
    expect((await ask({ SUPABASE_URL: `${SUPABASE_URL}/rest/v1/` })).status).toBe(200);
    const wrongProject = await ask({ SUPABASE_URL: 'https://otherproject.supabase.co' });
    expect(await wrongProject.json()).toMatchObject({ error: 'token_wrong_project' });
    const wrongSecret = await ask({ SUPABASE_JWT_SECRET: 'a-different-secret-a-different-secret!' });
    expect(await wrongSecret.json()).toMatchObject({ error: 'jwt_secret_mismatch' });
  });

  it('accepts Zyra-style setting names (SUPABASE_ANON_KEY, SUPABASE_SECRET_KEY)', async () => {
    const { withAliases } = await import('../src/index');
    const zyra = withAliases(
      env({
        SUPABASE_PUBLISHABLE_KEY: '',
        SUPABASE_SERVICE_ROLE_KEY: undefined as unknown as string,
        ...({ SUPABASE_ANON_KEY: 'anon', SUPABASE_SECRET_KEY: 'secret' } as object),
      }),
    );
    expect(zyra.SUPABASE_PUBLISHABLE_KEY).toBe('anon');
    expect(zyra.SUPABASE_SERVICE_ROLE_KEY).toBe('secret');
    expect(zyra.AI).toBeDefined();
    const plain = env();
    expect(withAliases(plain)).toBe(plain);
  });

  it('names a missing Worker setting instead of crashing', async () => {
    const t = await token();
    const res = await createApp().request(
      '/v1/admin/status',
      { headers: { Authorization: `Bearer ${t}` } },
      env({ SUPABASE_SERVICE_ROLE_KEY: '' }),
      ctx,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: 'server_not_configured',
      missing: ['SUPABASE_SERVICE_ROLE_KEY'],
    });
    const scan = await createApp().request(
      '/v1/scans',
      { method: 'POST' },
      env({ AI: undefined as unknown as Ai }),
      ctx,
    );
    expect(await scan.json()).toMatchObject({ missing: ['AI (Workers AI binding)'] });
    expect((await createApp().request('/v1/health', {}, env({ SUPABASE_URL: '' }), ctx)).status).toBe(200);
  });

  it('reports settings in the self-check without revealing them', async () => {
    routes['GET /auth/v1/.well-known/jwks.json'] = () => ({ keys: [] });
    routes['GET /auth/v1/settings'] = () => ({ external: { anonymous_users: false, email: true } });
    routes['GET /rest/v1/app_settings'] = () => [];
    const res = await createApp().request(
      '/v1/health/config',
      {},
      env({ SUPABASE_JWT_SECRET: undefined }),
      ctx,
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      publishableKeyWorks: true,
      serviceRoleKeyWorks: true,
      anonymousSignInsOn: false,
      legacyJwtSecretSet: false,
    });
    expect(String(body.tokenCheck)).toMatch(/NOT POSSIBLE/);
    expect(JSON.stringify(body)).not.toMatch(/sk|pk/);
  });

  it('staff check: staff, not staff, and a failed lookup (never reported as "not staff")', async () => {
    const t = await token();
    const ask = () =>
      createApp().request('/v1/admin/status', { headers: { Authorization: `Bearer ${t}` } }, env(), ctx);
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    expect(await (await ask()).json()).toMatchObject({ staff: true });
    routes['GET /rest/v1/admin_roles'] = () => null;
    expect(await (await ask()).json()).toMatchObject({ staff: false });
    delete routes['GET /rest/v1/admin_roles'];
    const failed = await ask();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ error: 'staff_check_failed' });
  });

  it('keeps guests out of account-only routes', async () => {
    const t = await token({ is_anonymous: true });
    const res = await createApp().request(
      '/v1/bills',
      { headers: { Authorization: `Bearer ${t}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'account_required' });
  });

  it('admin routes require AAL2', async () => {
    const t = await token({ aal: 'aal1' });
    const res = await createApp().request(
      '/v1/admin/overview',
      { headers: { Authorization: `Bearer ${t}` } },
      env(),
      ctx,
    );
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
      receipt: {
        merchant: 'X',
        date: null,
        time: null,
        currency: 'SGD',
        items: [{ name: 'Tea', qty: 1, totalCents: 250 }],
        subtotalCents: null,
        adjustments: [],
        totalCents: 250,
      },
      check: { ok: true, issues: [], itemsTotalCents: 250, adjustmentsTotalCents: 0 },
    }),
  };

  function mockDb(quota: { allowed: boolean; used: number }) {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => ({
      tier: 'free',
      status: 'active',
      source: null,
      current_period_end: null,
      stripe_customer_id: null,
    });
    routes['POST /rest/v1/rpc/scan_allowed'] = () => [
      {
        ...quota,
        used: quota.allowed ? quota.used - 1 : quota.used,
        max_scans: 10,
        period: 'month',
        resets_on: '2026-11-01',
      },
    ];
    routes['POST /rest/v1/rpc/consume_scan'] = () => [
      { ...quota, max_scans: 10, period: 'month', resets_on: '2026-11-01' },
    ];
    routes['POST /rest/v1/scan_events'] = () => null;
  }

  function form(img: Uint8Array) {
    const f = new FormData();
    f.append('image', new File([img], 'r.jpg', { type: 'image/jpeg' }));
    return f;
  }

  it('streams progress, then the receipt, and counts the scan only once it worked', async () => {
    mockDb({ allowed: true, used: 3 });
    let budget: number | undefined;
    const slowOcr: OcrProvider = {
      extract: async (img, mime, hooks) => {
        budget = hooks?.budgetMs;
        hooks?.onPhase?.('reading');
        hooks?.onPhase?.('backup');
        return okOcr.extract(img, mime);
      },
    };
    const app = createApp({ scans: scanRoutes(() => slowOcr) });
    const res = await app.request(
      '/v1/scans',
      {
        method: 'POST',
        body: form(jpeg),
        headers: { Authorization: `Bearer ${await token()}`, Accept: 'application/x-ndjson' },
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/x-ndjson');
    const lines = (await res.text())
      .trim()
      .split('\n')
      .map(
        (l) =>
          JSON.parse(l) as { type: string; phase?: string; status?: number; body?: Record<string, unknown> },
      );
    expect(lines[0]).toMatchObject({ type: 'wait', phase: 'reading' });
    expect(lines.some((l) => l.type === 'wait' && l.phase === 'backup')).toBe(true);
    const done = lines[lines.length - 1]!;
    expect(done).toMatchObject({ type: 'done', status: 200 });
    expect(done.body).toMatchObject({ receipt: { merchant: 'X' }, quota: { used: 3, max: 10 } });
    expect(budget).toBe(100_000);
    expect(calls).toContain('POST /rest/v1/rpc/consume_scan');
  });

  it('streams a failed read as the last line, without counting it', async () => {
    mockDb({ allowed: true, used: 3 });
    const failOcr: OcrProvider = {
      extract: async () => ({
        ok: false,
        reason: 'timeout',
        detail: 'timeout',
        model: 'm',
        latencyMs: 100_000,
      }),
    };
    const app = createApp({ scans: scanRoutes(() => failOcr) });
    const res = await app.request(
      '/v1/scans',
      {
        method: 'POST',
        body: form(jpeg),
        headers: { Authorization: `Bearer ${await token()}`, Accept: 'application/x-ndjson' },
      },
      env(),
      ctx,
    );
    const last = JSON.parse((await res.text()).trim().split('\n').pop()!);
    expect(last).toMatchObject({
      type: 'done',
      status: 422,
      body: { error: 'ocr_failed', detail: 'timeout' },
    });
    expect(calls).not.toContain('POST /rest/v1/rpc/consume_scan');
  });

  it('reads a receipt and returns the quota', async () => {
    mockDb({ allowed: true, used: 3 });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request(
      '/v1/scans',
      { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    const out = (await res.json()) as { receipt: { totalCents: number }; quota: { remaining: number } };
    expect(out.receipt.totalCents).toBe(250);
    expect(out.quota.remaining).toBe(7);
  });

  it('refuses when the plan limit is reached', async () => {
    mockDb({ allowed: false, used: 10 });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request(
      '/v1/scans',
      { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'scan_limit_reached' });
  });

  it('rejects files that are not images', async () => {
    mockDb({ allowed: true, used: 1 });
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request(
      '/v1/scans',
      {
        method: 'POST',
        body: form(new TextEncoder().encode('<script>alert(1)</script>')),
        headers: { Authorization: `Bearer ${await token()}` },
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(415);
    expect(calls).not.toContain('POST /rest/v1/rpc/consume_scan');
  });

  it('never counts a scan that failed', async () => {
    mockDb({ allowed: true, used: 4 });
    const bad: OcrProvider = {
      extract: async () => ({ ok: false, reason: 'unreadable', model: 'm', latencyMs: 1 }),
    };
    const waits: Promise<unknown>[] = [];
    const c2 = { ...ctx, waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext;
    const app = createApp({ scans: scanRoutes(() => bad) });
    const res = await app.request(
      '/v1/scans',
      { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      c2,
    );
    await Promise.all(waits);
    expect(res.status).toBe(422);
    expect(calls).toContain('POST /rest/v1/rpc/scan_allowed');
    expect(calls).not.toContain('POST /rest/v1/rpc/consume_scan');
  });

  it('says why the reader failed', async () => {
    mockDb({ allowed: true, used: 4 });
    const busy: OcrProvider = {
      extract: async () => ({
        ok: false,
        reason: 'error',
        detail: 'ai_daily_limit',
        model: 'm',
        latencyMs: 1,
      }),
    };
    const waits: Promise<unknown>[] = [];
    const c2 = { ...ctx, waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext;
    const res = await createApp({ scans: scanRoutes(() => busy) }).request(
      '/v1/scans',
      { method: 'POST', body: form(jpeg), headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      c2,
    );
    await Promise.all(waits);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'ocr_failed', detail: 'ai_daily_limit' });
  });

  it('guests are also capped per network', async () => {
    mockDb({ allowed: true, used: 1 });
    let body: Record<string, unknown> = {};
    const consume = routes['POST /rest/v1/rpc/consume_scan']!;
    routes['POST /rest/v1/rpc/consume_scan'] = (url, init) => {
      body = JSON.parse(String(init.body));
      return consume(url, init);
    };
    const app = createApp({ scans: scanRoutes(() => okOcr) });
    const res = await app.request(
      '/v1/scans',
      {
        method: 'POST',
        body: form(jpeg),
        headers: { Authorization: `Bearer ${await token({ is_anonymous: true })}` },
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(body.p_tier).toBe('guest');
    expect(String((body.p_extra_subjects as string[])[0])).toMatch(/^ip:/);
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
        body: JSON.stringify({
          platform: 'ios',
          receipt: {
            merchant: null,
            date: null,
            currency: 'SGD',
            items: [{ name: 'A', qty: 1, totalCents: 100 }],
            subtotalCents: null,
            adjustments: [],
            totalCents: 100,
          },
        }),
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(body.p_platform).toBe('ios');
  });
});

describe('plus pricing', () => {
  const OWNER = '00000000-0000-0000-0000-0000000000aa';
  type Row = {
    period: string;
    amount_cents: number;
    currency: string;
    stripe_price_id: string | null;
    stripe_price_id_test: string | null;
    synced_at: string | null;
    updated_at: string;
  };
  let rows: Row[] = [];
  const stripeCalls: { key: string; body: string }[] = [];

  function mockAdmin() {
    stripeCalls.length = 0;
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'owner' });
    routes['POST /rest/v1/audit_log'] = () => null;
    routes['GET /rest/v1/plan_prices'] = () => rows;
    routes['POST /rest/v1/plan_prices'] = (_u, init) => {
      const empty = { stripe_price_id: null, stripe_price_id_test: null, synced_at: null };
      for (const r of JSON.parse(String(init.body)) as Partial<Row>[]) {
        const at = rows.findIndex((x) => x.period === r.period);
        const next = { ...empty, ...(at >= 0 ? rows[at] : {}), ...r } as Row;
        if (at >= 0) rows[at] = next;
        else rows.push(next);
      }
      return null;
    };
    routes['PATCH /rest/v1/plan_prices'] = (url, init) => {
      const period = url.searchParams.get('period')?.replace('eq.', '');
      const patch = JSON.parse(String(init.body)) as Partial<Row>;
      rows = rows.map((r) => (r.period === period ? { ...r, ...patch } : r));
      return null;
    };
    routes['GET /rest/v1/stripe_products'] = () => null;
    routes['POST /rest/v1/stripe_products'] = () => null;
    const stripe = (key: string, out: (body: string) => unknown) => (_u: URL, init: RequestInit) => {
      const body = String(init.body ?? '');
      stripeCalls.push({ key, body });
      return out(body);
    };
    routes['POST /v1/products'] = stripe('product', () => ({
      id: 'prod_1',
      object: 'product',
      active: true,
    }));
    let n = 0;
    routes['POST /v1/prices'] = stripe('price', () => ({ id: `price_new_${++n}`, object: 'price' }));
    routes['GET /v1/prices/price_old'] = stripe('get_old', () => ({
      id: 'price_old',
      object: 'price',
      active: true,
      unit_amount: 498,
      currency: 'sgd',
      recurring: { interval: 'month' },
    }));
    routes['POST /v1/prices/price_old'] = stripe('archive_old', () => ({
      id: 'price_old',
      object: 'price',
      active: false,
    }));
  }

  async function put(
    prices: { period: string; amountCents: number }[],
    keys: Partial<Env> = { STRIPE_SECRET_KEY_TEST: 'sk_test_123' },
  ) {
    const t = await token({ sub: OWNER, aal: 'aal2' });
    return createApp().request(
      '/v1/admin/prices',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prices, reason: 'Launch pricing' }),
      },
      env(keys),
      ctx,
    );
  }

  it('creates the Stripe product and price when an owner sets a price', async () => {
    rows = [];
    mockAdmin();
    const res = await put([{ period: 'monthly', amountCents: 498 }]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, stripe: 'synced' });
    expect(stripeCalls.map((c) => c.key)).toEqual(['product', 'price']);
    expect(stripeCalls[1]!.body).toContain('unit_amount=498');
    expect(decodeURIComponent(stripeCalls[1]!.body)).toContain('recurring[interval]=month');
    expect(rows[0]).toMatchObject({
      amount_cents: 498,
      stripe_price_id_test: 'price_new_1',
      stripe_price_id: null,
    });
    expect(calls).toContain('POST /rest/v1/audit_log');
  });

  it('creates a new price and archives the old one when the amount changes', async () => {
    rows = [
      {
        period: 'monthly',
        amount_cents: 498,
        currency: 'SGD',
        stripe_price_id: null,
        stripe_price_id_test: 'price_old',
        synced_at: null,
        updated_at: '2026-10-01T00:00:00Z',
      },
    ];
    mockAdmin();
    routes['GET /rest/v1/stripe_products'] = () => ({ product_id: 'prod_1' });
    routes['GET /v1/products/prod_1'] = () => ({ id: 'prod_1', object: 'product', active: true });
    const res = await put([{ period: 'monthly', amountCents: 598 }]);
    expect(res.status).toBe(200);
    expect(stripeCalls.map((c) => c.key)).toEqual(['get_old', 'price', 'archive_old']);
    expect(stripeCalls.find((c) => c.key === 'archive_old')!.body).toContain('active=false');
    expect(rows[0]).toMatchObject({ amount_cents: 598, stripe_price_id_test: 'price_new_1' });
  });

  it('mirrors prices into both live and test mode when both keys are set', async () => {
    rows = [];
    mockAdmin();
    const res = await put([{ period: 'yearly', amountCents: 4800 }], {
      STRIPE_SECRET_KEY_LIVE: 'sk_live_1',
      STRIPE_SECRET_KEY_TEST: 'sk_test_1',
    });
    expect(res.status).toBe(200);
    expect(stripeCalls.filter((c) => c.key === 'price')).toHaveLength(2);
    expect(rows[0]).toMatchObject({ stripe_price_id: 'price_new_1', stripe_price_id_test: 'price_new_2' });
  });

  it('refuses a Stripe mode that is not ready', async () => {
    rows = [];
    mockAdmin();
    const t = await token({ sub: OWNER, aal: 'aal2' });
    const res = await createApp().request(
      '/v1/admin/stripe-mode',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'live', audience: 'everyone', reason: 'Launch day' }),
      },
      env({ STRIPE_SECRET_KEY_LIVE: 'sk_live_1' }),
      ctx,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'stripe_mode_not_ready' });
  });

  it('only owners can change prices', async () => {
    rows = [];
    mockAdmin();
    routes['GET /rest/v1/admin_roles'] = () => ({ role: 'support' });
    const res = await put([{ period: 'monthly', amountCents: 498 }]);
    expect(res.status).toBe(403);
    expect(stripeCalls).toHaveLength(0);
  });

  it('publishes prices and limits, and refuses checkout before a price is set', async () => {
    rows = [
      {
        period: 'yearly',
        amount_cents: 4800,
        currency: 'SGD',
        stripe_price_id: null,
        stripe_price_id_test: 'price_y',
        synced_at: null,
        updated_at: '2026-10-01T00:00:00Z',
      },
    ];
    mockAdmin();
    routes['GET /rest/v1/scan_limits'] = () => [{ tier: 'guest', max_scans: 3, period: 'month' }];
    routes['GET /rest/v1/app_settings'] = () => ({ value: 90 });
    const pub = await createApp().request('/v1/public/plans', {}, env(), ctx);
    expect(await pub.json()).toEqual({
      country: null,
      pwa: { guest: { max: 3, period: 'month' } },
      prices: { yearly: { amountCents: 4800, currency: 'SGD' } },
      historyDaysFree: 90,
    });

    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const t = await token();
    const res = await createApp().request(
      '/v1/billing/checkout',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ interval: 'monthly' }),
      },
      env({ STRIPE_SECRET_KEY_LIVE: 'sk_live_123' }),
      ctx,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'price_not_set' });
  });

  it('makes lifetime a one-time Stripe price', async () => {
    rows = [];
    mockAdmin();
    const res = await put([{ period: 'lifetime', amountCents: 9800 }]);
    expect(res.status).toBe(200);
    const body = decodeURIComponent(stripeCalls.find((c) => c.key === 'price')!.body);
    expect(body).toContain('unit_amount=9800');
    expect(body).not.toContain('recurring');
  });

  it('only sells lifetime inside the sale window', async () => {
    const row = {
      period: 'lifetime' as const,
      amount_cents: 9800,
      currency: 'SGD',
      stripe_price_id: null,
      stripe_price_id_test: null,
      synced_at: null,
      updated_at: '2026-10-01T00:00:00Z',
    };
    const now = Date.parse('2026-11-11T12:00:00+08:00');
    const sale = { startsAt: '2026-11-11T00:00:00+08:00', endsAt: '2026-11-12T00:00:00+08:00' };
    expect(saleOpen(sale, now)).toBe(true);
    expect(saleOpen(sale, Date.parse('2026-11-12T00:00:00+08:00'))).toBe(false);
    expect(saleOpen({ ...sale, endsAt: null }, now + 1e10)).toBe(true);
    expect(saleOpen(null, now)).toBe(false);
    expect(publicPrices([row], sale, now)).toEqual({
      lifetime: { amountCents: 9800, currency: 'SGD', saleEndsAt: sale.endsAt },
    });
    expect(publicPrices([row], sale, now - 864e5)).toEqual({});

    // Checkout refuses lifetime when no window is open, whatever the app shows.
    rows = [row];
    mockAdmin();
    routes['GET /rest/v1/app_settings'] = () => null;
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const t = await token();
    const res = await createApp().request(
      '/v1/billing/checkout',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ interval: 'lifetime' }),
      },
      env({ STRIPE_SECRET_KEY_LIVE: 'sk_live_123' }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'lifetime_not_on_sale' });
  });

  it('refuses a sale window that ends before it starts', async () => {
    rows = [];
    mockAdmin();
    const t = await token({ sub: OWNER, aal: 'aal2' });
    const res = await createApp().request(
      '/v1/admin/lifetime-sale',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          window: { startsAt: '2026-11-12T00:00:00+08:00', endsAt: '2026-11-11T00:00:00+08:00' },
          reason: '11.11 sale',
        }),
      },
      env(),
      ctx,
    );
    expect(res.status).toBe(400);
  });

  it('lifetime Plus never lapses', () => {
    const past = '2020-01-01T00:00:00Z';
    const base = {
      tier: 'paid' as const,
      source: 'stripe',
      status: 'active',
      current_period_end: past,
      stripe_customer_id: null,
    };
    expect(effectiveTier(base)).toBe('free');
    expect(effectiveTier({ ...base, lifetime: true })).toBe('paid');
    expect(effectiveTier({ ...base, lifetime: true, status: 'canceled' })).toBe('free');
  });
});

describe('body limits', () => {
  it('lets receipt photos larger than 512 KB through to the scan route', async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => ({
      tier: 'free',
      status: 'active',
      source: null,
      current_period_end: null,
    });
    routes['POST /rest/v1/rpc/scan_allowed'] = () => [
      { allowed: false, used: 10, max_scans: 10, period: 'month', resets_on: '2026-11-01' },
    ];
    routes['POST /rest/v1/scan_events'] = () => null;
    const big = new Uint8Array(900 * 1024);
    big.set([0xff, 0xd8, 0xff, 0xe0]);
    const f = new FormData();
    f.append('image', new File([big], 'r.jpg', { type: 'image/jpeg' }));
    const res = await createApp().request(
      '/v1/scans',
      { method: 'POST', body: f, headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    // Reaches the quota check (429) rather than being cut off by a body limit (413).
    expect(res.status).toBe(429);
  });
});

describe('stripe webhook modes', () => {
  async function send(secret: string, livemode: boolean) {
    const Stripe = (await import('stripe')).default;
    const payload = JSON.stringify({
      id: `evt_${livemode}_${secret}`,
      object: 'event',
      type: 'invoice.paid',
      livemode,
      data: { object: {} },
    });
    const header = await new Stripe('sk_test_x').webhooks.generateTestHeaderStringAsync({ payload, secret });
    routes['GET /rest/v1/stripe_events'] = () => null;
    routes['POST /rest/v1/stripe_events'] = () => null;
    return createApp().request(
      '/v1/webhooks/stripe',
      {
        method: 'POST',
        headers: { 'stripe-signature': header, 'Content-Type': 'application/json' },
        body: payload,
      },
      env({
        STRIPE_SECRET_KEY_LIVE: 'sk_live_1',
        STRIPE_SECRET_KEY_TEST: 'sk_test_1',
        STRIPE_WEBHOOK_SECRET_LIVE: 'whsec_live',
        STRIPE_WEBHOOK_SECRET_TEST: 'whsec_test',
      }),
      ctx,
    );
  }

  it('accepts events signed with either mode’s secret', async () => {
    expect((await send('whsec_test', false)).status).toBe(200);
    expect((await send('whsec_live', true)).status).toBe(200);
  });

  it('rejects a test-signed event that claims to be live, and unknown secrets', async () => {
    expect((await send('whsec_test', true)).status).toBe(400);
    expect((await send('whsec_other', false)).status).toBe(400);
  });
});

describe('search engines', () => {
  it('keeps the API out of search results', async () => {
    const robots = await createApp().request('/robots.txt', {}, env(), ctx);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toBe('User-agent: *\nDisallow: /\n');
    expect(robots.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const health = await createApp().request('/v1/health', {}, env(), ctx);
    expect(health.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });
});

describe('landing site rebuild', () => {
  const HOOK = 'https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz';

  it('does nothing without a deploy hook', async () => {
    expect(await rebuildSite(env())).toBe('not_configured');
    expect(calls).toEqual([]);
  });

  it('only ever calls a Cloudflare deploy hook URL', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of [
      'https://evil.example.com/client/v4/workers/builds/deploy_hooks/abc123DEF_456',
      'http://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/abc123DEF_456',
      `${HOOK}/../../accounts`,
      `${HOOK}?x=1`,
    ]) {
      expect(await rebuildSite(env({ SITE_DEPLOY_HOOK_URL: bad }))).toBe('failed');
    }
    expect(calls).toEqual([]);
  });

  it('posts to the hook and never logs its URL', async () => {
    routes['POST /client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz'] = () => ({
      success: true,
      result: { build_uuid: 'b' },
    });
    expect(await rebuildSite(env({ SITE_DEPLOY_HOOK_URL: HOOK }))).toBe('started');
    expect(calls).toEqual(['POST /client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz']);

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    routes['POST /client/v4/workers/builds/deploy_hooks/abc123DEF_456-xyz'] = () => {
      throw new Error(`boom ${HOOK}`);
    };
    expect(await rebuildSite(env({ SITE_DEPLOY_HOOK_URL: HOOK }))).toBe('failed');
    expect(JSON.stringify(logged.mock.calls)).not.toContain('deploy_hooks/');
  });
});

describe('claim links', () => {
  const OWNER = '00000000-0000-0000-0000-00000000000a';
  const GUEST = '00000000-0000-0000-0000-00000000000b';
  const LINK = '11111111-2222-4333-8444-555555555555';
  const [PA, PB] = ['aaaaaaaa-2222-4333-8444-555555555555', 'bbbbbbbb-2222-4333-8444-555555555555'];
  const bill = {
    merchant: 'Cafe',
    items: [{ name: 'Laksa', totalCents: 1800 }],
    totalCents: 1800,
    participants: [{ name: 'Alicia', isOwner: true, isPayer: true }, { name: 'Ben' }],
    allocations: [[]],
  };
  const link = {
    id: LINK,
    owner_id: OWNER,
    bill_id: null,
    state: 'open',
    rev: 3,
    expires_at: '2099-01-01T00:00:00Z',
    receipt: {
      ...bill,
      currency: 'SGD',
      adjustments: [],
      fx: null,
      items: [{ name: 'Laksa', qty: 1, totalCents: 1800 }],
    },
  };
  const person = (id: string, name: string, over = {}) => ({
    id,
    position: 0,
    name,
    colour_index: 0,
    is_owner: false,
    is_payer: false,
    joined_by: null,
    self_added: false,
    done_at: null,
    said_paid_at: null,
    request: null,
    participant_id: null,
    ...over,
  });
  const send = async (path: string, body: unknown, claims = {}) =>
    createApp().request(
      path,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token(claims)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env(),
      ctx,
    );
  const guest = { sub: GUEST, is_anonymous: true, email: undefined };

  beforeEach(() => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () => null;
    routes['GET /rest/v1/bill_links'] = () => link;
    routes['GET /rest/v1/bill_link_people'] = () => [
      person(PA, 'Alicia', { is_owner: true, is_payer: true }),
      person(PB, 'Ben', { joined_by: GUEST, request: { email: 'ben@example.com' } }),
    ];
    routes['GET /rest/v1/bill_link_picks'] = () => [];
  });

  it('needs an account to start one, and keeps only a hash of the link', async () => {
    let saved: Record<string, unknown> = {};
    routes['POST /rest/v1/rpc/create_bill_link'] = (_u, init) => {
      saved = JSON.parse(String(init.body));
      return LINK;
    };
    expect((await send('/v1/links', { bill }, guest)).status).toBe(403);
    const r = await send('/v1/links', { bill });
    expect(r.status).toBe(201);
    const made = (await r.json()) as { token: string };
    expect(made.token.length).toBeGreaterThanOrEqual(43);
    expect(JSON.stringify(saved)).not.toContain(made.token);
    expect(saved.p_token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('shows friends names, items and amounts, and nothing about accounts', async () => {
    const r = await send('/v1/join/view', { token: 'x'.repeat(43) }, guest);
    expect(r.status).toBe(200);
    const text = await r.text();
    for (const secret of [OWNER, GUEST, LINK, 'ben@example.com', 'request', 'joined_by'])
      expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toMatchObject({ isOwner: false, people: [{ isYou: false }, { isYou: true }] });
  });

  it('gives the same answer for a wrong, replaced, expired or deleted link', async () => {
    routes['GET /rest/v1/bill_links'] = (url) => {
      // Looked up by hash, and never once it has expired.
      expect(url.searchParams.get('token_hash')).toMatch(/^eq\.[0-9a-f]{64}$/);
      expect(url.searchParams.get('expires_at')).toMatch(/^gt\./);
      return null;
    };
    const r = await send('/v1/join/view', { token: 'y'.repeat(43) }, guest);
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([404, 'link_closed']);
    expect((await send('/v1/join/view', { token: 'short' }, guest)).status).toBe(400);
  });

  it("won't lock a version the payer hasn't seen, or a bill with something still open", async () => {
    const lock = async (rev: number) => {
      const r = await send(`/v1/links/${LINK}/lock`, { rev });
      return [r.status, ((await r.json()) as { error: string }).error];
    };
    expect(await lock(2)).toEqual([409, 'link_changed']);
    expect((await lock(3))[1]).toBe('items_unassigned');
    expect(calls).not.toContain('POST /rest/v1/rpc/lock_bill_link');
  });
});

describe('fixed parts of an item', () => {
  const beers = (portions: unknown[]) =>
    BillInput.safeParse({
      items: [{ name: 'Beer', qty: 3, totalCents: 2700 }],
      totalCents: 2700,
      participants: [{ name: 'Alicia', isOwner: true }, { name: 'Ben' }],
      allocations: [[0, 1]],
      portions,
    });
  it('splits by part, and refuses parts that leave some over', () => {
    const part = (participant: number, num: number, den = 3) => ({ item: 0, participant, num, den });
    const ok = beers([part(0, 1), part(1, 2)]);
    expect(buildBillPayload(ok.data!).participants.map((p) => p.shareCents)).toEqual([900, 1800]);
    const short = beers([part(0, 1), part(1, 1)]);
    expect(() => buildBillPayload(short.data!)).toThrow();
    const over = beers([part(0, 2), part(1, 2)]);
    // Too much: scaled to fit, so the line is never charged twice.
    expect(buildBillPayload(over.data!).participants.map((p) => p.shareCents)).toEqual([1350, 1350]);
  });
});

describe('combining bills', () => {
  const ME = '00000000-0000-0000-0000-00000000000a';
  const THEM = '00000000-0000-0000-0000-00000000000b';
  const [MINE, THEIRS, ASKED] = [1, 2, 3].map((n) => `${n}1111111-2222-4333-8444-555555555555`);
  const on = (id: string, bill_id: string, user_id: string | null, over = {}) => ({
    id,
    bill_id,
    position: 0,
    display_name: id,
    colour_index: 0,
    user_id,
    invite_status: 'accepted',
    share_cents: 500,
    paid_at: null,
    fx_share_cents: null,
    ...over,
  });
  const post = async (path: string, body: unknown) =>
    createApp().request(
      path,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env(),
      ctx,
    );

  it("hides account ids, leaves out requests you haven't accepted, and marks what you may tick", async () => {
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    const row = (id: string, owner_id: string) => ({
      id,
      owner_id,
      merchant: 'Cafe',
      receipt_date: '2026-12-31',
      created_at: '2026-12-31T00:00:00Z',
      currency: 'SGD',
      total_cents: 1000,
      fx_currency: null,
      fx_total_cents: null,
      payer_participant_id: null,
    });
    routes['GET /rest/v1/bills'] = () => [row(MINE!, ME), row(THEIRS!, THEM), row(ASKED!, THEM)];
    routes['GET /rest/v1/bill_participants'] = () => [
      on('m1', MINE!, ME),
      on('m2', MINE!, THEM),
      on('t1', THEIRS!, THEM),
      on('t2', THEIRS!, ME),
      on('t3', THEIRS!, null),
      on('a1', ASKED!, ME, { invite_status: 'pending' }),
    ];
    const r = await post('/v1/bills/combine', { ids: [THEIRS, MINE, ASKED] });
    const text = await r.text();
    expect(text).not.toContain(ME);
    expect(text).not.toContain(THEM);
    const { bills } = JSON.parse(text) as {
      bills: {
        id: string;
        people: { id: string; account: string | null; canMark: boolean; paid: boolean }[];
      }[];
    };
    expect(bills.map((b) => b.id)).toEqual([THEIRS, MINE]);
    expect(bills.map((b) => b.people.filter((p) => p.canMark).map((p) => p.id))).toEqual([
      ['t2'],
      ['m1', 'm2'],
    ]);
    // The same account carries the same label on both bills.
    expect(bills[0]!.people[0]!.account).toBe(bills[1]!.people[1]!.account);
    expect((await post('/v1/bills/combine', { ids: Array(21).fill(MINE) })).status).toBe(400);
  });
});

describe('whose discount, and treats', () => {
  const people = [{ name: 'Alicia', isOwner: true, isPayer: true }, { name: 'Ben' }, { name: 'Chen' }];
  const bill = (over: Record<string, unknown>, credit?: unknown) =>
    BillInput.safeParse({
      items: [
        { name: 'A', totalCents: 2000 },
        { name: 'B', totalCents: 2000 },
        { name: 'C', totalCents: 1000 },
      ],
      adjustments: [
        { kind: 'discount', label: 'Voucher', amountCents: -2000, ...(credit ? { credit } : {}) },
      ],
      totalCents: 3000,
      participants: people,
      allocations: [[0], [1], [2]],
      ...over,
    });
  const shares = (r: ReturnType<typeof bill>) =>
    buildBillPayload(r.data!).participants.map((p) => p.shareCents);

  it('gives the saving to one person, and the rest back or to others, always to the cent', () => {
    expect(shares(bill({}))).toEqual([1200, 1200, 600]);
    expect(shares(bill({}, { to: 2 }))).toEqual([2000, 2000, -1000]);
    expect(shares(bill({}, { to: 2, rest: [1] }))).toEqual([2000, 1000, 0]);
    expect(shares(bill({ treat: { who: [1], by: [0] } }))).toEqual([2400, 0, 600]);
  });

  it("refuses people who aren't on the bill, and a treat nobody pays for", () => {
    expect(bill({}, { to: 3 }).success).toBe(false);
    expect(bill({}, { to: 2, rest: [2] }).success).toBe(false);
    expect(bill({ treat: { who: [0, 1, 2] } }).success).toBe(false);
    expect(bill({ treat: { who: [1], by: [1] } }).success).toBe(false);
    expect(bill({ treat: { who: [9] } }).success).toBe(false);
  });
});

describe('balances', () => {
  const ME = '00000000-0000-0000-0000-00000000000a';
  const MEI = '00000000-0000-0000-0000-00000000000b';
  const OTHER_MEI = '00000000-0000-0000-0000-00000000000c';
  const ref = (n: number) => `${n}1111111-2222-4333-8444-555555555555`;
  const row = (n: number, friend_name: string, friend_user: string | null, cents: number) => ({
    participant_id: ref(n),
    bill_id: ref(n),
    merchant: 'Cafe',
    category: null,
    day: '2026-12-31',
    currency: 'SGD',
    total_cents: 1000,
    cents,
    settled_at: null,
    you_paid: cents > 0,
    can_mark: true,
    friend_ref: ref(n),
    friend_user,
    friend_name,
    friend_colour: 0,
  });
  let open: unknown[] = [];
  let settled: unknown[] = [];
  let paid = false;
  beforeEach(() => {
    paid = false;
    routes['POST /rest/v1/rpc/mfa_satisfied'] = () => true;
    routes['GET /rest/v1/entitlements'] = () =>
      paid ? { tier: 'paid', status: 'active', lifetime: true, current_period_end: null } : null;
    routes['GET /rest/v1/profiles'] = () => [];
    routes['POST /rest/v1/rpc/friend_lines'] = (_u, init) => {
      const b = JSON.parse(String(init.body)) as { p_user: string; p_settled: boolean };
      // Only ever the caller's own.
      expect(b.p_user).toBe(ME);
      return b.p_settled ? settled : open;
    };
  });
  const get = async (path: string) => {
    const r = await createApp().request(
      path,
      { headers: { Authorization: `Bearer ${await token()}` } },
      env(),
      ctx,
    );
    return { status: r.status, text: await r.text() };
  };

  it('joins a typed name to the account that goes by it, and never shows an account id', async () => {
    open = [row(1, 'Mei', MEI, 4000), row(2, ' mei ', null, 300), row(3, 'Arif', null, 100)];
    settled = [row(4, 'Priya', null, 500), row(5, 'Arif', null, 500)];
    const r = await get('/v1/balances');
    expect(r.status).toBe(200);
    expect(r.text).not.toContain(MEI);
    const b = JSON.parse(r.text) as { friends: { name: string; lines: unknown[] }[]; settled: unknown[] };
    expect(b.friends.map((f) => [f.name, f.lines.length])).toEqual([
      ['Mei', 2],
      ['Arif', 1],
    ]);
    expect(b.settled).toMatchObject([{ name: 'Priya' }]);
  });

  it('marks what a friend says is paid, on your own bills only', async () => {
    open = [row(1, 'Mei', MEI, 4000), row(2, 'Arif', null, -300)];
    settled = [];
    let asked = '';
    routes['GET /rest/v1/bill_link_people'] = (u) => {
      asked = u.search;
      return [{ participant_id: ref(1) }, { participant_id: ref(2) }];
    };
    const b = JSON.parse((await get('/v1/balances')).text) as {
      friends: { name: string; lines: { saidPaid?: boolean }[] }[];
    };
    expect(b.friends.map((f) => [f.name, f.lines[0]?.saidPaid])).toEqual([
      ['Mei', true],
      ['Arif', undefined],
    ]);
    expect(decodeURIComponent(asked)).toContain(`bill_links.owner_id=eq.${ME}`);
  });

  it('keeps a typed name apart when two accounts go by it', async () => {
    open = [row(1, 'Mei', MEI, 1), row(2, 'Mei', OTHER_MEI, 2), row(3, 'Mei', null, 3)];
    settled = [];
    const b = JSON.parse((await get('/v1/balances')).text) as { friends: unknown[] };
    expect(b.friends).toHaveLength(3);
  });

  it('keeps what was settled for Plus, and only for friends on your own bills', async () => {
    open = [];
    settled = [row(4, 'Priya', null, 500)];
    expect((await get(`/v1/balances/${ref(4)}/settled`)).status).toBe(403);
    paid = true;
    const r = await get(`/v1/balances/${ref(4)}/settled`);
    expect([r.status, (JSON.parse(r.text) as { lines: unknown[] }).lines.length]).toEqual([200, 1]);
    expect((await get(`/v1/balances/${ref(9)}/settled`)).status).toBe(404);
    expect((await get('/v1/balances/nope/settled')).status).toBe(404);
  });
});
