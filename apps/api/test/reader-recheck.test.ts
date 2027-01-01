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
const FAST = { hedgeAfterMs: 60_000, recheckMinMs: 0, secondPassMinMs: 0 };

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
    expect(JSON.stringify(asked[1])).toContain('does not add up');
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
