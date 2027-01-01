import { clear, createStore, del, entries, set } from 'idb-keyval';
import { useCallback, useEffect, useState } from 'react';
import { unfinished, useDraft, type Draft } from './draft';
import { loadReceiptPhoto, saveReceiptPhoto } from './receipt-photo';

/**
 * Bills that have been read but not looked at yet: several pictures uploaded
 * together are read one after the other and wait here, on this phone only.
 * The picture goes with its bill, and anyway after a day.
 */
export interface WaitingBill {
  id: string;
  at: number;
  draft: Draft;
  photo?: Blob;
}
const PHOTO_AGE = 24 * 60 * 60 * 1000;
const EVENT = 'zeno:inbox';
const store = typeof indexedDB === 'undefined' ? undefined : createStore('zeno-inbox', 'bills');

const changed = () => window.dispatchEvent(new Event(EVENT));

export async function addWaiting(draft: Draft, photo?: Blob): Promise<WaitingBill> {
  const bill: WaitingBill = { id: crypto.randomUUID(), at: Date.now(), draft, ...(photo ? { photo } : {}) };
  await set(bill.id, bill, store).catch(() => undefined);
  changed();
  return bill;
}

async function listWaiting(): Promise<WaitingBill[]> {
  try {
    const all = (await entries<string, WaitingBill>(store)).map(([, b]) => b);
    for (const b of all)
      if (b.photo && Date.now() - b.at > PHOTO_AGE) {
        delete b.photo;
        await set(b.id, b, store);
      }
    return all.sort((a, b) => a.at - b.at);
  } catch {
    return [];
  }
}

export async function dropWaiting(id: string): Promise<void> {
  await del(id, store).catch(() => undefined);
  window.dispatchEvent(new CustomEvent('zeno:inbox-gone', { detail: id }));
  changed();
}

/** Another person may use this phone next: nothing of theirs is left waiting. */
if (typeof window !== 'undefined')
  window.addEventListener('zeno:signed-out', () => {
    void clear(store)
      .catch(() => undefined)
      .then(changed);
  });

/** The bills waiting to be checked, and the way to open or drop one. */
export function useWaiting() {
  const { draft, start } = useDraft();
  const [list, setList] = useState<WaitingBill[]>([]);
  useEffect(() => {
    let on = true;
    const load = () => void listWaiting().then((l) => on && setList(l));
    load();
    window.addEventListener(EVENT, load);
    return () => {
      on = false;
      window.removeEventListener(EVENT, load);
    };
  }, []);

  /** Make this the bill being worked on. One that's open and not saved takes its place in the list. */
  const open = useCallback(
    async (b: WaitingBill) => {
      if (unfinished(draft)) await addWaiting(draft, (await loadReceiptPhoto(draft.scannedAt)) ?? undefined);
      await dropWaiting(b.id);
      if (b.photo && b.draft.scannedAt) await saveReceiptPhoto(b.photo, b.draft.scannedAt);
      start(b.draft);
    },
    [draft, start],
  );
  return { list, open };
}
