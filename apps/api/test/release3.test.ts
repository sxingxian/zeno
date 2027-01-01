import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { WorkersAiOcr, type OcrProvider } from '../src/ocr/workers-ai';
import { scanRoutes } from '../src/routes/scans';

/** Long receipts, translated names, and spending by item. */
const SECRET = 'test-secret-test-secret-test-secret-123';
const URL_ = 'https://proj.supabase.co';
const ME = '00000000-0000-0000-0000-00000000000a';
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

function env(over: Partial<Env> = {}): Env {
  const allow = { limit: async () => ({ success: true }) };
  return {
    AI: {} as Ai,
    SCAN_BURST: allow,
    API_BURST: allow,
    SENSITIVE_BURST: allow,
    ENVIRONMENT: 'production',
    SUPABASE_URL: URL_,
    SUPABASE_PUBLISHABLE_KEY: 'pk',
    SUPABASE_SERVICE_ROLE_KEY: 'sk',
    SUPABASE_JWT_SECRET: SECRET,
    APP_ORIGIN: 'https://app.example',
    SITE_ORIGIN: 'https://site.example',
    ADMIN_ORIGIN: 'https://site.example',
    EMAIL_FROM: 'Zeno <hello@example.com>',
    OCR_MODEL: 'main',
    OCR_STRUCTURE_MODEL: 'text',
    IP_HASH_SECRET: 'salt',
    ...over,
  } as Env;
}
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const token = () =>
  new SignJWT({ role: 'authenticated', aal: 'aal1', is_anonymous: false, email: 'a@example.com' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(ME)
    .setIssuer(`${URL_}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(SECRET));

type Args = Record<string, unknown>;
let routes: Record<string, (args: Args) => unknown> = {};
let calls: string[] = [];
let plus = false;
beforeEach(() => {
  plus = false;
  calls = [];
  routes = {
    'rpc/mfa_satisfied': () => true,
    entitlements: () =>
      plus ? { tier: 'paid', status: 'active', lifetime: true, current_period_end: null } : null,
  };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const key = new URL(input instanceof Request ? input.url : String(input)).pathname.replace(
      '/rest/v1/',
      '',
    );
    calls.push(key);
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ message: `unmocked ${key}` }), { status: 500 });
    const args = init.body ? (JSON.parse(String(init.body)) as Args) : {};
    return new Response(JSON.stringify(h(args) ?? null), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, body?: unknown, e = env(), app = createApp()) {
  const form = body instanceof FormData;
  const r = await app.request(
    path,
    {
      method,
      headers: {
        Authorization: `Bearer ${await token()}`,
        ...(form ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
    },
    e,
    ctx,
  );
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as Args };
}

describe('reading a receipt too long for one photo', () => {
  const ROWS = [
    ['Rice', 1, '14.90', null],
    ['Eggs', 1, '3.35', null],
  ];
  const cut = JSON.stringify({ m: 'Mart', c: 'SGD', i: ROWS, s: null, a: [], x: [], T: null, z: 1 });
  const noTotal = JSON.stringify({ m: 'Mart', c: 'SGD', i: ROWS, s: '18.25', a: [], T: null });
  function reader(answers: Record<string, string>) {
    const asked: string[] = [];
    const sent: string[] = [];
    const ocr = new WorkersAiOcr(
      env({
        OCR_FALLBACK_MODEL: 'backup',
        AI: {
          run: async (m: string, i: unknown) => {
            asked.push(m);
            sent.push(JSON.stringify(i));
            return { response: answers[m] };
          },
        } as unknown as Ai,
      }),
      { columnsWaitMs: 0, hedgeAfterMs: 60_000, recheckMinMs: 0, secondPassMinMs: 0 },
    );
    return { ocr, asked, sent };
  }

  it('comes back as a part after one reading, when the app can take more photos', async () => {
    const { ocr, asked, sent } = reader({ main: cut, backup: cut });
    const out = await ocr.extract(jpeg, 'image/jpeg', { long: true });
    expect(out).toMatchObject({
      ok: 'part',
      part: { merchant: 'Mart', total: null, items: [{ name: 'Rice' }, {}] },
    });
    expect(asked).toEqual(['main']);
    expect(sent[0]).toContain('A long receipt can run past');
  });
  it('takes a missing total and nothing else from the foot of the receipt as cut off, flag or not', async () => {
    // What Llama 4 Scout really answers for the top of a long receipt: no "z".
    const { ocr, asked } = reader({
      main: JSON.stringify({
        T: null,
        a: [],
        c: 'SGD',
        i: ROWS,
        k: 'SG',
        m: 'CORNER SUPERMART',
        s: null,
        x: [],
      }),
    });
    expect((await ocr.extract(jpeg, 'image/jpeg', { long: true })).ok).toBe('part');
    expect(asked).toEqual(['main']);
  });
  it('asks the other reader when only the total is missing, and no more than that', async () => {
    const { ocr, asked } = reader({ main: noTotal, backup: noTotal, text: cut });
    expect((await ocr.extract(jpeg, 'image/jpeg', { long: true })).ok).toBe('part');
    expect(asked).toEqual(['main', 'backup']);
  });
  it('is unreadable, and asked exactly as before, for apps that only take one photo', async () => {
    const { ocr, sent } = reader({ main: cut, backup: cut, text: cut });
    expect(await ocr.extract(jpeg, 'image/jpeg')).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(sent[0]).not.toContain('A long receipt can run past');
  });
  it('reads a later photo once, as a part, even when it has the total', async () => {
    const { ocr, asked, sent } = reader({ main: JSON.stringify({ i: ROWS, T: '99.00' }) });
    // It doesn't add up by itself, and isn't expected to.
    expect(await ocr.extract(jpeg, 'image/jpeg', { part: true })).toMatchObject({
      ok: 'part',
      part: { total: '99.00' },
    });
    expect(asked).toEqual(['main']);
    expect(sent[0]).toContain('one part of a long receipt');
  });
});

describe('long receipts', () => {
  const SCAN = '11111111-2222-4333-8444-555555555555';
  const part = {
    merchant: 'Mart',
    date: null,
    time: null,
    country: null,
    currency: 'SGD',
    items: [{ name: 'Rice', qty: 1, total: '14.90', promo: null }],
    subtotal: null,
    adjustments: [],
    total: null,
    included: [],
  };
  const asPart = { ok: 'part' as const, part, model: 'm', latencyMs: 1 };
  let hooks: Args | undefined;
  let outcome: Awaited<ReturnType<OcrProvider['extract']>> = asPart;
  let max: unknown = 4;
  const ocr: OcrProvider = {
    extract: async (_i, _m, h) => {
      hooks = h as Args;
      return outcome;
    },
  };
  const send = (path: string, long = false, img = jpeg) => {
    const f = new FormData();
    f.append('image', new File([img], 'r.jpg', { type: 'image/jpeg' }));
    if (long) f.append('long', '1');
    return call('POST', path, f, env(), createApp({ scans: scanRoutes(() => ocr) }));
  };
  beforeEach(() => {
    max = 4;
    hooks = undefined;
    outcome = asPart;
    const quota = [{ allowed: true, used: 3, max_scans: 10, period: 'month', resets_on: '2026-11-01' }];
    Object.assign(routes, {
      'rpc/scan_allowed': () => quota,
      'rpc/consume_scan': () => quota,
      scan_events: () => null,
      app_settings: () => ({ value: max }),
      'rpc/start_long_scan': () => SCAN,
    });
  });

  it('counts one scan for the first photo and says how many are left', async () => {
    const r = await send('/v1/scans', true);
    expect(r.body).toMatchObject({
      part: { merchant: 'Mart' },
      scanId: SCAN,
      photosLeft: 3,
      quota: { used: 3 },
    });
    expect(calls.filter((c) => c === 'rpc/consume_scan')).toHaveLength(1);
  });

  it('is off for apps that do not ask, and when the admin portal says one photo', async () => {
    outcome = { ok: false, reason: 'unreadable', model: 'm', latencyMs: 1 };
    await send('/v1/scans');
    expect(hooks).toMatchObject({ long: false });
    max = 1;
    await send('/v1/scans', true);
    expect(hooks).toMatchObject({ long: false });
    // A nonsense setting can't open it up.
    max = 500;
    outcome = asPart;
    expect((await send('/v1/scans', true)).body.photosLeft).toBe(3);
  });

  it('reads the first of several pictures as a part when asked, and only for a long receipt', async () => {
    const ask = (long: boolean) => {
      const f = new FormData();
      f.append('image', new File([jpeg], 'r.jpg', { type: 'image/jpeg' }));
      f.append('parts', '1');
      if (long) f.append('long', '1');
      return call('POST', '/v1/scans', f, env(), createApp({ scans: scanRoutes(() => ocr) }));
    };
    expect((await ask(true)).body).toMatchObject({ scanId: SCAN, photosLeft: 3 });
    expect(hooks).toMatchObject({ part: true });
    outcome = { ok: false, reason: 'unreadable', model: 'm', latencyMs: 1 };
    await ask(false);
    expect(hooks).not.toHaveProperty('part');
  });

  it('says how many pictures one upload may hold, whatever the setting holds', async () => {
    Object.assign(routes, {
      'rpc/scan_quota': () => [{ used: 3, max_scans: 10, period: 'month', resets_on: '2026-11-01' }],
      scan_bonus: () => null,
    });
    const most = async (v: unknown) => {
      max = v;
      return (await call('GET', '/v1/scans/quota?platform=pwa')).body.uploadMax;
    };
    expect(await most(6)).toBe(6);
    expect(await most(500)).toBe(10);
    expect(await most(0)).toBe(1);
    expect(await most('lots')).toBe(4);
  });

  it('reads a later photo without counting another scan, up to the limit', async () => {
    let args: Args = {};
    routes['rpc/take_scan_photo'] = (a) => {
      args = a;
      return 2;
    };
    const r = await send(`/v1/scans/${SCAN}/photos`);
    expect(r).toMatchObject({ status: 200, body: { part: { merchant: 'Mart' }, photosLeft: 2 } });
    expect(args).toEqual({ p_id: SCAN, p_user: ME });
    expect(hooks).toMatchObject({ part: true });
    expect(calls).not.toContain('rpc/consume_scan');

    hooks = undefined;
    routes['rpc/take_scan_photo'] = () => null;
    expect(await send(`/v1/scans/${SCAN}/photos`)).toMatchObject({
      status: 409,
      body: { error: 'photos_used_up' },
    });
    // Refused before the reader is asked.
    expect(hooks).toBeUndefined();
    expect((await send('/v1/scans/nope/photos')).status).toBe(404);
    expect((await send(`/v1/scans/${SCAN}/photos`, false, new Uint8Array(20))).status).toBe(415);
  });

  it('gives a photo back when the reader is down, not when the photo is no good', async () => {
    routes['rpc/take_scan_photo'] = () => 1;
    routes['rpc/return_scan_photo'] = () => null;
    outcome = { ok: false, reason: 'error', detail: 'ai_busy', model: 'm', latencyMs: 1 };
    expect(await send(`/v1/scans/${SCAN}/photos`)).toMatchObject({
      status: 422,
      body: { error: 'ocr_failed', detail: 'ai_busy', photosLeft: 2 },
    });
    expect(calls).toContain('rpc/return_scan_photo');
    calls = [];
    outcome = { ok: false, reason: 'unreadable', model: 'm', latencyMs: 1 };
    expect((await send(`/v1/scans/${SCAN}/photos`)).body).toMatchObject({
      error: 'receipt_unreadable',
      photosLeft: 1,
    });
    expect(calls).not.toContain('rpc/return_scan_photo');
  });
});

describe('translating item names', () => {
  let asked: Args[] = [];
  let reply: unknown;
  const post = (body: unknown) =>
    call(
      'POST',
      '/v1/translate',
      body,
      env({
        AI: {
          run: async (_m: string, i: Args) => {
            asked.push(i);
            if (reply instanceof Error) throw reply;
            return { response: reply };
          },
        } as unknown as Ai,
      }),
    );
  beforeEach(() => {
    plus = true;
    asked = [];
    reply = { merchant: 'Sakura', names: ['Edamame', 'Draft beer'] };
    routes['rpc/take_translation'] = () => true;
  });

  it('asks once about each name, and sends nothing but names', async () => {
    const r = await post({ to: 'en', merchant: 'さくら', names: ['枝豆', '生ビール', '枝豆'] });
    expect(r).toMatchObject({
      status: 200,
      body: { merchant: 'Sakura', names: ['Edamame', 'Draft beer', 'Edamame'] },
    });
    expect(asked).toHaveLength(1);
    const user = (asked[0]!.messages as { content: string }[])[1]!.content;
    expect(JSON.parse(user)).toEqual({ merchant: 'さくら', count: 2, names: ['枝豆', '生ビール'] });
  });

  it('is Plus only, and has a daily ceiling, both checked before any AI is used', async () => {
    plus = false;
    expect(await post({ to: 'en', names: ['枝豆'] })).toMatchObject({
      status: 403,
      body: { error: 'plus_required' },
    });
    plus = true;
    routes['rpc/take_translation'] = () => false;
    expect((await post({ to: 'en', names: ['枝豆'] })).body.error).toBe('translations_used_up');
    expect((await post({ to: 'fr', names: ['枝豆'] })).status).toBe(400);
    expect(asked).toHaveLength(0);
  });

  it('keeps the printed shop name when Chinese was asked for and pinyin came back', async () => {
    reply = { merchant: 'Fàng Pó Hóng Diàn', names: ['泰式炒河粉'] };
    const ask = { to: 'zh', merchant: 'ร้านป้าแดง', names: ['ผัดไทย'] };
    expect((await post(ask)).body).toMatchObject({ merchant: null, names: ['泰式炒河粉'] });
    reply = { merchant: '红姨小馆', names: ['泰式炒河粉'] };
    expect((await post(ask)).body.merchant).toBe('红姨小馆');
  });

  it('refuses an answer that does not line up, rather than put names on the wrong items', async () => {
    reply = { merchant: null, names: ['Edamame'] };
    expect(await post({ to: 'en', names: ['枝豆', '生ビール'] })).toMatchObject({
      status: 502,
      body: { error: 'translate_failed' },
    });
    reply = { merchant: 'x', names: ['  ', `Beer\u0000${'!'.repeat(300)}`] };
    const names = (await post({ to: 'en', names: ['枝豆', '生ビール'] })).body.names as string[];
    // A blank keeps the printed name; anything else is plain, bounded text.
    expect(names[0]).toBe('枝豆');
    expect(names[1]).toHaveLength(120);
    reply = new Error('3036: daily free allocation');
    expect((await post({ to: 'en', names: ['枝豆'] })).body.error).toBe('ai_daily_limit');
  });
});

describe('what you really spend', () => {
  let args: Args = {};
  beforeEach(() => {
    routes.item_kinds = () => [{ bill_id: null, name: 'yuzu soda', kind: 'soft' }];
    routes['rpc/spending_bills'] = (a) => {
      args = a;
      const row = (id: string, day: string, mine: number, currency = 'SGD') => ({
        id,
        merchant: 'Cafe',
        day,
        category: 'Dining',
        currency,
        total_cents: 1000,
        mine_cents: mine,
        treating_cents: 0,
        receipt_currency: currency,
        lines: a.p_lines
          ? [{ name: 'Latte', qty: 1, cents: 5, eachCents: 5, alone: true, count: null }]
          : null,
      });
      return [
        row('a', '2026-12-31', 300),
        row('b', '2026-12-01', 200),
        row('c', '2026-11-30', 100),
        row('d', '2026-12-02', 50, 'MYR'),
      ];
    };
  });

  it('gives everyone the total, and never the items', async () => {
    const r = await call('GET', '/v1/spending?month=2026-12');
    expect(args).toMatchObject({ p_user: ME, p_from: '2026-11-01', p_to: '2027-01-01', p_lines: false });
    expect(r.body).toEqual({
      month: '2026-12',
      plus: false,
      totals: [
        { month: '2026-12', currency: 'SGD', mineCents: 500, billsCents: 2000, bills: 2 },
        { month: '2026-11', currency: 'SGD', mineCents: 100, billsCents: 1000, bills: 1 },
        { month: '2026-12', currency: 'MYR', mineCents: 50, billsCents: 1000, bills: 1 },
      ],
    });
  });

  it('gives Plus six months of what you had, and where you moved things', async () => {
    plus = true;
    const r = await call('GET', '/v1/spending?month=2026-01');
    expect(args).toMatchObject({ p_from: '2025-08-01', p_to: '2026-02-01', p_lines: true });
    expect(r.body).toMatchObject({ plus: true, rules: [{ name: 'yuzu soda', kind: 'soft', billId: null }] });
    expect((r.body.bills as unknown[]).length).toBe(4);
    expect((await call('GET', '/v1/spending?month=2026-13')).status).toBe(400);
  });

  it('moves an item for Plus only', async () => {
    let moved: Args | undefined;
    routes['rpc/set_item_kind'] = (a) => {
      moved = a;
      return null;
    };
    const body = { name: '  Yuzu   SODA! ', kind: 'soft' };
    expect((await call('PUT', '/v1/spending/kind', body)).status).toBe(403);
    expect(moved).toBeUndefined();
    plus = true;
    expect((await call('PUT', '/v1/spending/kind', body)).status).toBe(204);
    expect(moved).toEqual({ p_user: ME, p_name: 'yuzu soda', p_kind: 'soft', p_bill: null });
    expect((await call('PUT', '/v1/spending/kind', { name: 'x', kind: 'treats' })).status).toBe(400);
  });
});
