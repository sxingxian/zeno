import { expect, it, vi } from 'vitest';

vi.mock('./clients', () => ({ api: {}, supabase: {}, scanReceipt: () => new Promise(() => undefined) }));
vi.mock('./receipt-detect', () => ({ prepareReceiptPhoto: (blob: Blob) => Promise.resolve({ blob }) }));

vi.mock('react', async (real) => ({
  ...(await real<object>()),
  useSyncExternalStore: (_sub: unknown, get: () => { alone: boolean }[]) => {
    return get();
  },
}));

it('only opens a picture by itself when it was chosen by itself', async () => {
  const { dropJob, readAll, useJobs } = await import('./reader');
  const file = (n: string) => new File(['x'], n, { type: 'image/png' });
  readAll([file('a'), file('b')], 'Me');
  const two = useJobs();
  expect(two.map((j) => j.alone)).toEqual([false, false]);
  // The first is opened and leaves the list: the one left must not follow it.
  dropJob(two[0]!.id);
  expect(useJobs().map((j) => j.alone)).toEqual([false]);
  dropJob(two[1]!.id);
  readAll([file('c')], 'Me');
  expect(useJobs().map((j) => j.alone)).toEqual([true]);
});
