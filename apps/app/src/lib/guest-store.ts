import { clear, createStore, del, entries, get, set } from 'idb-keyval';
import type { Draft } from './draft';

/**
 * Guest bills stay on this phone only (IndexedDB). When a guest creates an
 * account, the app offers to move them into the account.
 */
const store = createStore('zeno-guest', 'bills');

export interface LocalBill {
  id: string;
  createdAt: string;
  merchant: string | null;
  totalCents: number;
  currency: string;
  people: number;
  draft: Draft;
}

export async function saveLocalBill(draft: Draft): Promise<string> {
  const id = draft.savedId && draft.savedLocally ? draft.savedId : crypto.randomUUID();
  const existing = await get<LocalBill>(id, store);
  const bill: LocalBill = {
    id,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    merchant: draft.receipt.merchant,
    totalCents: draft.receipt.totalCents,
    currency: draft.receipt.currency,
    people: draft.people.length,
    draft: { ...draft, savedId: id, savedLocally: true, dirty: false },
  };
  await set(id, bill, store);
  return id;
}

export async function listLocalBills(): Promise<LocalBill[]> {
  try {
    const all = await entries<string, LocalBill>(store);
    return all.map(([, b]) => b).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function getLocalBill(id: string): Promise<LocalBill | undefined> {
  return get<LocalBill>(id, store);
}

export async function deleteLocalBill(id: string): Promise<void> {
  await del(id, store);
}

/** Ending a guest session deletes every bill kept on this phone. */
export async function clearLocalBills(): Promise<void> {
  await clear(store);
}
