import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { WorkersAiOcr } from '../src/ocr/workers-ai';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);

/** A fake Workers AI binding: answers per model, records what was asked. */
function envWith(answers: Record<string, unknown | (() => Promise<unknown>)>) {
  const calls: string[] = [];
  const asked: unknown[] = [];
  const env = {
    OCR_MODEL: 'main',
    OCR_FALLBACK_MODEL: 'backup',
    OCR_STRUCTURE_MODEL: 'text',
    AI: {
      run: async (model: string, input: unknown) => {
        calls.push(model);
        asked.push(input);
        const a = answers[model];
        if (typeof a === 'function') return (a as () => Promise<unknown>)();
        if (a === undefined) throw new Error('no answer');
        return a;
      },
    },
  } as unknown as Env;
  return { env, calls, asked };
}

/** The owner's Lee He receipt (1 Jan 2027): numbers printed a line above their names, a weighed item. */
const leeHe = (rows: [string, string][]) =>
  JSON.stringify({
    m: 'LEE HE TRADING PTE LTD',
    d: '31/12/2026',
    t: '19:52',
    k: 'SG',
    c: 'SGD',
    i: rows.map(([name, total]) => [name, 1, total, null]),
    s: '30.35',
    a: [['tax', 'GST 9%', '2.51', 9]],
    x: [],
    T: '30.35',
  });
const START: [string, string][] = [
  ['上等酱青', '4.20'],
  ['小磨芝麻香油', '3.50'],
];
const RIGHT = leeHe([
  ...START,
  ['金针菇', '0.40'],
  ['金针菇', '0.40'],
  ['金针菇', '0.40'],
  ['白玉菇', '0.60'],
  ['平菇', '1.30'],
  ['美国肥牛羊卷', '15.00'],
  ['水饺', '3.90'],
  ['泰国香菜', '0.65'],
]);
const WRONG = leeHe([
  ...START,
  ['金针菇', '0.40'],
  ['金针菇', '0.40'],
  ['金针菇', '0.40'],
  ['金针菇', '0.60'],
  ['白玉菇', '1.30'],
  ['平菇', '15.00'],
  ['美国肥牛羊卷', '3.90'],
  ['水饺', '0.65'],
  ['泰国香菜', '1.00'],
]);
const FAST = { hedgeAfterMs: 60_000, recheckMinMs: 0, secondPassMinMs: 0, columnsWaitMs: 0 };

describe('a scan that does not add up is read again before anyone sees it', () => {
  it('the same model, told what does not add up, reads it right', async () => {
    let n = 0;
    const { env, calls, asked } = envWith({ main: async () => ({ response: n++ === 0 ? WRONG : RIGHT }) });
    const phases: string[] = [];
    const out = await new WorkersAiOcr(env, FAST).extract(JPEG, 'image/jpeg', {
      onPhase: (p) => phases.push(p),
    });
    expect(out.ok).toBe(true);
    if (out.ok !== true) return;
    expect(calls).toEqual(['main', 'main']);
    expect(phases).toEqual(['reading', 'recheck']);
    expect(out.check.ok).toBe(true);
    expect(out.receipt.items.reduce((a, i) => a + i.totalCents, 0)).toBe(3035);
    expect(out.receipt.inclusive).toEqual(['tax']);
    expect(JSON.stringify(asked[1])).toContain('does not match the receipt');
  });

  it('then the other model, when the first still gets it wrong', async () => {
    const { env, calls } = envWith({ main: { response: WRONG }, backup: { response: RIGHT } });
    const out = await new WorkersAiOcr(env, FAST).extract(JPEG, 'image/jpeg');
    expect(out.ok === true && out.check.ok).toBe(true);
    expect(calls).toEqual(['main', 'main', 'backup']);
  });

  it('keeps the closest read when none adds up, GST still inside', async () => {
    const { env, calls } = envWith({
      main: { response: WRONG },
      backup: { response: 'sorry' },
      text: { response: 'sorry' },
    });
    const out = await new WorkersAiOcr(env, FAST).extract(JPEG, 'image/jpeg');
    expect(out.ok).toBe(true);
    if (out.ok !== true) return;
    expect(out.check.ok).toBe(false);
    expect(out.receipt.inclusive).toEqual(['tax']);
    expect(calls).toEqual(['main', 'main', 'backup', 'main', 'text']);
  });

  it('takes no second read when the first adds up', async () => {
    const { env, calls } = envWith({ main: { response: RIGHT } });
    const out = await new WorkersAiOcr(env, FAST).extract(JPEG, 'image/jpeg');
    expect(out.ok === true && out.check.ok).toBe(true);
    expect(calls).toEqual(['main']);
  });
});

// The owner's tilted scan (1 Jan, 16:25): every amount read, one 0.40 moved to the end. It adds up to
// 30.35 all the same; only the count printed under the items (项:(9.650)) gives it away.
const leeHeQ = (rows: [string, number, string][]) =>
  JSON.stringify({
    ...JSON.parse(leeHe([])),
    i: rows.map(([name, qty, total]) => [name, qty, total, null]),
    x: ['tax'],
    s: null,
    q: '(9.650)',
  });
const HEAD: [string, number, string][] = [
  ['上等酱青', 1, '4.20'],
  ['小磨芝麻香油', 1, '3.50'],
  ['金针菇', 1, '0.40'],
  ['金针菇', 1, '0.40'],
];
const MOVED = leeHeQ([
  ...HEAD,
  ['金针菇', 1, '0.60'],
  ['白玉菇', 1, '1.30'],
  ['平菇', 1, '15.00'],
  ['美国肥牛羊卷', 1, '3.90'],
  ['水芹', 1, '0.65'],
  ['泰国香菜', 1, '0.40'],
]);
const COUNTED = leeHeQ([
  ...HEAD,
  ['金针菇', 1, '0.40'],
  ['白玉菇', 1, '0.60'],
  ['平菇', 1, '1.30'],
  ['美国肥牛羊卷', 1, '15.00'],
  ['水饺', 1, '3.90'],
  ['泰国香菜', 0.65, '0.65'],
]);

describe('a scan that adds up but not to the count printed under the items is read again', () => {
  it('the same model, told the count, reads every row in its place', async () => {
    let n = 0;
    const { env, calls, asked } = envWith({ main: async () => ({ response: n++ === 0 ? MOVED : COUNTED }) });
    const out = await new WorkersAiOcr(env, FAST).extract(JPEG, 'image/jpeg');
    expect(out.ok).toBe(true);
    if (out.ok !== true) return;
    expect(calls).toEqual(['main', 'main']);
    expect(out.check.ok).toBe(true);
    expect(out.receipt.items.map((i) => [i.name, i.totalCents]).slice(4)).toEqual([
      ['金针菇', 40],
      ['白玉菇', 60],
      ['平菇', 130],
      ['美国肥牛羊卷', 1500],
      ['水饺', 390],
      ['泰国香菜', 65],
    ]);
    expect(out.count).toEqual({ printed: 9.65, read: 9.65, lines: 10 });
    const second = JSON.stringify(asked[1]);
    expect(second).toContain('counts 9.65 under the items');
    expect(second).toContain('tilted');
  });

  it('when no read matches the count, the Check screen is told', async () => {
    const { env } = envWith({
      main: { response: MOVED },
      backup: { response: 'sorry' },
      text: { response: 'sorry' },
    });
    const out = await new WorkersAiOcr(env, FAST).extract(JPEG, 'image/jpeg');
    expect(out.ok).toBe(true);
    if (out.ok !== true) return;
    expect(out.check.ok).toBe(false);
    expect(out.check.issues.map((i) => i.code)).toEqual(['count_vs_items']);
    expect(out.count).toEqual({ printed: 9.65, read: 10, lines: 10 });
  });
});

// The owner's scan of 1 Jan, 17:37: 金针菇 written four times for three, 泰国香菜 left out, and every name in
// between one row down. Total right, count right (9.650): nothing else shows it. The columns are what the
// live main reader answered for the same photo.
const REPEATED = leeHeQ([
  ...HEAD,
  ['金针菇', 1, '0.40'],
  ['金针菇', 1, '0.60'],
  ['白玉菇', 1, '1.30'],
  ['平菇', 1, '15.00'],
  ['美国肥牛羊卷', 1, '3.90'],
  ['水饺', 0.65, '0.65'],
]);
const LIVE_NAMES = [
  '上等茉莉茶',
  '小磨芝麻香油',
  '金针菇',
  '金针菇',
  '金针菇',
  '白玉菇',
  '平菇',
  '美国肥牛羊卷',
  '水饺',
  '泰国香菜',
];
const LIVE_AMOUNTS = ['4.20', '3.50', '0.40', '0.40', '0.40', '0.60', '1.30', '15.00', '3.90', '0.65'];
const PRINTED = [
  ['上等酱青', 420],
  ['小磨芝麻香油', 350],
  ['金针菇', 40],
  ['金针菇', 40],
  ['金针菇', 40],
  ['白玉菇', 60],
  ['平菇', 130],
  ['美国肥牛羊卷', 1500],
  ['水饺', 390],
  ['泰国香菜', 65],
];

/** Answers by what is asked: the whole receipt, the names or the amounts. */
function withColumns(rows: unknown, names: unknown, amounts: unknown) {
  const calls: string[] = [];
  const answer = async (v: unknown) => {
    if (v instanceof Error) throw v;
    return v instanceof Promise ? v : { response: v };
  };
  const env = {
    OCR_MODEL: 'main',
    OCR_FALLBACK_MODEL: '',
    OCR_STRUCTURE_MODEL: 'text',
    AI: {
      run: async (model: string, input: { messages: { content: unknown }[] }) => {
        const system = String(input.messages[0]!.content);
        const what = system.includes('copy the item names')
          ? 'names'
          : system.includes('copy the line amounts')
            ? 'amounts'
            : model === 'text'
              ? 'text'
              : 'rows';
        calls.push(what);
        return answer(what === 'names' ? names : what === 'amounts' ? amounts : rows);
      },
    },
  } as unknown as Env;
  return { env, calls };
}
const pairs = (out: Awaited<ReturnType<WorkersAiOcr['extract']>>) =>
  out.ok === true ? out.receipt.items.map((i) => [i.name, i.totalCents]) : out;

describe('names and amounts are read on their own and paired in code', () => {
  const T = { hedgeAfterMs: 60_000, recheckMinMs: 0, secondPassMinMs: 0, columnsWaitMs: 50 };

  it('puts the 17:37 scan right, with no second read', async () => {
    const { env, calls } = withColumns(REPEATED, LIVE_NAMES, JSON.stringify(LIVE_AMOUNTS));
    const out = await new WorkersAiOcr(env, T).extract(JPEG, 'image/jpeg');
    expect(pairs(out)).toEqual(PRINTED);
    expect(out.ok === true && out.check.ok).toBe(true);
    expect(calls.sort()).toEqual(['amounts', 'names', 'rows']);
  });

  it('puts the 16:25 scan right too (an amount moved, not a name)', async () => {
    const { env } = withColumns(MOVED, LIVE_NAMES, LIVE_AMOUNTS);
    expect(pairs(await new WorkersAiOcr(env, T).extract(JPEG, 'image/jpeg'))).toEqual(
      PRINTED.map(([n, a]) => [n === '水饺' ? '水芹' : n, a]),
    );
  });

  it('leaves the read as it is when the columns fail, are late, or make no sense', async () => {
    const late = new Promise((r) => setTimeout(() => r({ response: LIVE_NAMES }), 500));
    for (const names of [new Error('3040'), late, 'sorry', { a: 1 }]) {
      const { env } = withColumns(COUNTED, names, new Error('3040'));
      const out = await new WorkersAiOcr(env, T).extract(JPEG, 'image/jpeg');
      expect(pairs(out)).toEqual(PRINTED);
    }
  });
});
