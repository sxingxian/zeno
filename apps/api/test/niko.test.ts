import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { createApp } from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { resetTermsGate } from '../src/lib/legal-gate';
import { openBills, ordered, unpaid, type Bill, type Share } from '../src/routes/niko';

const SECRET = 'test-secret-test-secret-test-secret-123';
const SUPABASE_URL = 'https://proj.supabase.co';
const ALICIA = '00000000-0000-0000-0000-00000000000a';
const TOKEN = 'A'.repeat(43);
const allow = { limit: async () => ({ success: true }) };
const env = {
  API_BURST: allow,
  SENSITIVE_BURST: allow,
  SCAN_BURST: allow,
  ENVIRONMENT: 'production',
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: 'pk',
  SUPABASE_SERVICE_ROLE_KEY: 'sk',
  SUPABASE_JWT_SECRET: SECRET,
  APP_ORIGIN: 'https://zenoapp.midnightpoetry.studio',
} as unknown as Env;
const session = (claims: Record<string, unknown> = {}) =>
  new SignJWT({ role: 'authenticated', aal: 'aal1', is_anonymous: false, email: 'a@example.com', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(ALICIA)
    .setIssuer(`${SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(SECRET));

let db: Record<string, (body: Record<string, string>, url: URL) => unknown> = {};
let calls: { key: string; url: URL; body: Record<string, string> }[] = [];
beforeEach(() => {
  resetTermsGate();
  db = {
    'POST /rest/v1/rpc/mfa_satisfied': () => true,
    'GET /rest/v1/legal_versions': () => [],
  };
  calls = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const key = `${(init.method ?? 'GET').toUpperCase()} ${url.pathname}`;
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
    calls.push({ key, url, body });
    if (!db[key]) return Response.json({ message: `unmocked ${key}` }, { status: 500 });
    return Response.json(db[key](body, url) ?? null);
  });
});
afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, auth: string | null, body?: unknown) {
  const res = await createApp().fetch(
    new Request(`https://zenoapi.midnightpoetry.studio${path}`, {
      method,
      headers: {
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext,
  );
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

describe('Superior Niko: linking', () => {
  it('makes a code for a real account, keeping only a keyed hash', async () => {
    db['POST /rest/v1/rpc/niko_code'] = () => null;
    const r = await call('POST', '/v1/me/niko', await session());
    expect(r.status).toBe(201);
    expect(r.json.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    const sent = calls.find((c) => c.key.endsWith('niko_code'))!.body;
    expect(sent.p_user).toBe(ALICIA);
    expect(sent.p_code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.p_code_hash).not.toBe(await sha256Hex(r.json.code as string));
  });

  it('refuses guests and people who haven’t done their second step', async () => {
    expect((await call('POST', '/v1/me/niko', await session({ is_anonymous: true }))).status).toBe(403);
    db['POST /rest/v1/rpc/mfa_satisfied'] = () => false;
    expect((await call('POST', '/v1/me/niko', await session())).status).toBe(403);
    expect(calls.some((c) => c.key.includes('niko'))).toBe(false);
  });

  it('swaps a code for a token, however it is typed', async () => {
    db['POST /rest/v1/rpc/niko_exchange'] = () => true;
    const r = await call('POST', '/v1/niko/exchange', null, { code: 'm4ht-9wkc' });
    expect(r.status).toBe(201);
    expect(calls.at(-1)!.body.p_token_hash).toBe(await sha256Hex(r.json.token as string));
    db['POST /rest/v1/rpc/niko_exchange'] = () => false;
    expect((await call('POST', '/v1/niko/exchange', null, { code: 'M4HT9WKC' })).status).toBe(400);
    calls = [];
    expect((await call('POST', '/v1/niko/exchange', null, { code: 'nope' })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('answers only a live token, only so often, and opens nothing else', async () => {
    db['POST /rest/v1/rpc/niko_user'] = () => [];
    db['POST /rest/v1/rpc/niko_unpaid'] = () => [];
    const ask = (token: string, q = 'open') =>
      call('POST', '/v1/niko/ask', token, { ask: q, name: '', tz: -480 });
    expect((await ask(TOKEN)).status).toBe(401);
    expect((await ask(await session())).status).toBe(401); // a session isn't one
    db['POST /rest/v1/rpc/niko_user'] = () => [{ user_id: ALICIA, asked: 121 }];
    expect((await ask(TOKEN)).status).toBe(429);
    db['POST /rest/v1/rpc/niko_user'] = () => [{ user_id: ALICIA, asked: 1 }];
    expect((await ask(TOKEN)).json).toEqual({ say: 'No bills are waiting to be paid back.', rows: [] });
    expect(calls.at(-1)!.body).toEqual({ p_user: ALICIA });
    expect((await ask(TOKEN, 'delete')).status).toBe(400);
    expect((await call('GET', '/v1/bills', TOKEN)).status).toBe(401);
    db['DELETE /rest/v1/niko_links'] = () => [];
    expect((await call('DELETE', '/v1/niko', TOKEN)).status).toBe(200);
    expect(calls.at(-1)!.url.searchParams.get('user_id')).toBe(`eq.${ALICIA}`);
  });
});

describe('Superior Niko: answers', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-26T00:00:00Z') }));
  afterEach(() => vi.useRealTimers());
  const share = (over: Partial<Share>): Share => ({
    bill_id: 'b1',
    merchant: 'Cafe',
    bill_date: '2026-10-23',
    currency: 'SGD',
    cents: 250,
    person: 'Ben',
    person_me: false,
    payer: 'Alicia',
    payer_me: true,
    ...over,
  });
  const shares = [
    share({}),
    share({ person: 'Chen', cents: 350 }),
    share({ bill_id: 'b2', merchant: null, bill_date: '2026-11-02', currency: 'USD', cents: 1200 }),
    share({
      bill_id: 'b3',
      merchant: 'Bar',
      person: 'Alicia',
      person_me: true,
      payer: 'Dee',
      payer_me: false,
    }),
    share({ bill_id: 'b4', merchant: 'Taxi', person: 'Eli', payer: 'Dee', payer_me: false }),
  ];

  it('says which bills are open, never adding currencies together', () => {
    expect(openBills(shares)).toEqual({
      say: '4 bills are still open. You’re owed SGD 6.00 and USD 12.00. You owe SGD 2.50.',
      rows: [
        ['Cafe, 23 Oct', 'SGD 6.00 to come from Ben and Chen'],
        ['Bill, 2 Nov', 'USD 12.00 to come from Ben'],
        ['Bar, 23 Oct', 'you owe Dee SGD 2.50'],
        ['Taxi, 23 Oct', 'SGD 2.50 to come from Eli'],
      ],
    });
  });

  it('says what was ordered and who had it, only to a link made with a new code', async () => {
    const bill: Bill = {
      merchant: 'Cafe',
      date: '2026-10-23',
      currency: 'SGD',
      cents: 900,
      people: [
        { name: 'Alicia', me: true, cents: 450, paid: true },
        { name: 'Ben', me: false, cents: 450, paid: false },
      ],
      items: [{ name: 'Laksa', qty: 2, cents: 900, who: ['you', 'Ben'] }],
    };
    const say = 'Cafe, 23 Oct: SGD 9.00, split between you and Ben. Your share is SGD 4.50.';
    expect(ordered(bill, '')).toEqual({ say, rows: [['2 × Laksa', 'SGD 9.00, you and Ben']] });
    expect(ordered({ ...bill, items: [] }, '').rows).toEqual([
      ['You', 'SGD 4.50, paid'],
      ['Ben', 'SGD 4.50'],
    ]);
    expect(ordered(null, ' Zed ').say).toBe('I can’t find a bill from “Zed”.');
    db['POST /rest/v1/rpc/niko_bill'] = () => bill;
    const ask = async (everything?: boolean) => {
      db['POST /rest/v1/rpc/niko_user'] = () => [{ user_id: ALICIA, asked: 1, everything }];
      return (await call('POST', '/v1/niko/ask', TOKEN, { ask: 'items', name: ' cafe ' })).json;
    };
    expect(await ask()).toMatchObject({ say: expect.stringContaining('new code'), rows: [] });
    expect(calls.some((c) => c.key.endsWith('niko_bill'))).toBe(false);
    expect((await ask(true)).say).toBe(say);
    expect(calls.at(-1)!.body).toEqual({ p_user: ALICIA, p_name: 'cafe' });
  });

  it('says who hasn’t paid, one person or one bill if named', () => {
    expect(unpaid(shares, '')).toEqual({
      say: 'Ben, Chen and Eli haven’t paid yet: SGD 8.50 and USD 12.00 in all.',
      rows: [
        ['Ben', 'SGD 2.50 and USD 12.00, for Cafe, 23 Oct and Bill, 2 Nov'],
        ['Chen', 'SGD 3.50, for Cafe, 23 Oct'],
        ['Eli to Dee', 'SGD 2.50, for Taxi, 23 Oct'],
      ],
    });
    expect(unpaid(shares, ' BEN ').say).toBe('Ben hasn’t paid yet: SGD 2.50 and USD 12.00.');
    expect(unpaid(shares, 'cafe').say).toBe('Ben and Chen haven’t paid yet: SGD 6.00 in all.');
    expect(unpaid(shares, 'Zed').say).toBe('I can’t find anything still to pay for “Zed”.');
    expect(unpaid([share({ bill_date: '2025-10-23' })], '').rows[0]![1]).toBe(
      'SGD 2.50, for Cafe, 23 Oct 2025',
    );
    expect(unpaid([shares[3]!], '').say).toBe('Nobody has anything left to pay you.');
  });
});
