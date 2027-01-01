import { useSyncExternalStore } from 'react';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { scanReceipt } from './clients';
import { newDraft } from './draft';
import { addWaiting, type WaitingBill } from './inbox';
import { rememberQuota } from './quota';
import { prepareReceiptPhoto } from './receipt-detect';
import type { PartResponse, ScanResponse } from './types';

/** One uploaded picture on its way to becoming a bill. */
export interface Job {
  id: string;
  file: File;
  url: string;
  state: 'waiting' | 'reading' | 'ready' | 'failed';
  /** Chosen by itself, so it opens as soon as it's read. */
  alone: boolean;
  bill?: WaitingBill;
  error?: string;
  /** The scan allowance ran out: trying again won't help. */
  out?: boolean;
}

/*
 * The pictures being read. They live outside the page, so leaving it doesn't
 * stop them: what's been read waits on Home (see inbox.ts). One at a time, as
 * everybody shares the same reader.
 */
let jobs: Job[] = [];
let running = false;
const listeners = new Set<() => void>();
function put(next: Job[]) {
  jobs = next;
  listeners.forEach((l) => l());
}
const change = (id: string, c: Partial<Job>) => put(jobs.map((j) => (j.id === id ? { ...j, ...c } : j)));

export function useJobs(): Job[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => jobs,
  );
}

export const failedText = (e: unknown): string => {
  if (e instanceof ApiRequestError) {
    const detail = typeof e.body.detail === 'string' ? e.body.detail : null;
    return errorMessage(detail === 'timeout' ? 'ocr_timeout' : (detail ?? e.code));
  }
  if (e instanceof Error && e.message === 'not_an_image') return errorMessage('unsupported_image');
  if (e instanceof Error && e.message === 'image_too_large') return errorMessage('image_too_large');
  if (e instanceof Error && /encode_failed|canvas_unavailable|decod/i.test(e.message))
    return errorMessage('unsupported_image');
  return errorMessage('network');
};

/** Send one picture to be read. `parts`: it's the first of several of one long receipt. */
export async function readPicture(
  image: Blob,
  { parts = false }: { parts?: boolean } = {},
): Promise<ScanResponse | PartResponse> {
  const form = new FormData();
  form.append('image', image, 'receipt.jpg');
  if (parts) {
    form.append('long', '1');
    form.append('parts', '1');
  }
  const res = await scanReceipt<ScanResponse | PartResponse>(form, () => undefined);
  rememberQuota(res.quota);
  return res;
}

async function work(ownerName: string) {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = jobs.find((j) => j.state === 'waiting');
      if (!job) break;
      change(job.id, { state: 'reading' });
      try {
        const { blob } = await prepareReceiptPhoto(job.file);
        const res = await readPicture(blob);
        if (!res.receipt) throw new Error('network');
        const bill = await addWaiting(newDraft(res.receipt, res.check, ownerName), blob);
        // Removed from the page meanwhile: it still waits on Home, as it used a scan.
        change(job.id, { state: 'ready', bill });
      } catch (e) {
        const out = e instanceof ApiRequestError && e.code === 'scan_limit_reached';
        change(job.id, { state: 'failed', error: failedText(e), out });
        if (out)
          put(
            jobs.map((j) =>
              j.state === 'waiting' ? { ...j, state: 'failed', out, error: failedText(e) } : j,
            ),
          );
      }
    }
  } finally {
    running = false;
  }
}

const makeJob = (file: File, alone: boolean): Job => ({
  id: crypto.randomUUID(),
  file,
  url: URL.createObjectURL(file),
  state: 'waiting',
  alone,
});

export function readAll(files: File[], ownerName: string) {
  // Pictures from an earlier upload that are done with make way.
  jobs.filter((j) => j.state === 'ready' || j.state === 'failed').forEach((j) => URL.revokeObjectURL(j.url));
  put([
    ...jobs.filter((j) => j.state === 'waiting' || j.state === 'reading'),
    ...files.map((f) => makeJob(f, files.length === 1)),
  ]);
  void work(ownerName);
}

/** Read another picture in place of one that failed. */
export function retryJob(id: string, file: File, ownerName: string) {
  const old = jobs.find((j) => j.id === id);
  if (old) URL.revokeObjectURL(old.url);
  put(jobs.map((j) => (j.id === id ? { ...makeJob(file, j.alone), id } : j)));
  void work(ownerName);
}

export function dropJob(id: string) {
  const j = jobs.find((x) => x.id === id);
  if (j) URL.revokeObjectURL(j.url);
  put(jobs.filter((x) => x.id !== id));
}

if (typeof window !== 'undefined') {
  // Opened from Home, or dropped there: it's done with here too.
  window.addEventListener('zeno:inbox-gone', (e) => {
    const gone = (e as CustomEvent<string>).detail;
    jobs.filter((j) => j.bill?.id === gone).forEach((j) => dropJob(j.id));
  });
  window.addEventListener('zeno:signed-out', () => jobs.forEach((j) => dropJob(j.id)));
}
