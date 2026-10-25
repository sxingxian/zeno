/**
 * The receipt photo, kept on this phone only while its bill is being made, so
 * it can be looked at while checking the items. It's never uploaded again
 * (the scan already sent it once to be read, and the server doesn't keep it).
 *
 * One photo at a time, tied to the draft it was scanned for (its scannedAt).
 * Deleted when that bill is finished or discarded, when another bill is
 * started, and anyway after a day.
 */

const DB = 'zeno-receipt-photo';
const STORE = 'photo';
const KEY = 'current';
const MAX_AGE = 24 * 60 * 60 * 1000;

interface Stored {
  scannedAt: string;
  savedAt: number;
  blob: Blob;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Keep the photo for the bill scanned at `scannedAt` (replaces any other). */
export async function saveReceiptPhoto(blob: Blob, scannedAt: string): Promise<void> {
  try {
    await run('readwrite', (s) => s.put({ scannedAt, savedAt: Date.now(), blob } satisfies Stored, KEY));
  } catch {
    /* private mode or storage full: the bill works the same, just without the photo */
  }
}

/** The photo for this bill, if it's still here. */
export async function loadReceiptPhoto(scannedAt: string | undefined): Promise<Blob | null> {
  if (!scannedAt) return null;
  try {
    const got = (await run('readonly', (s) => s.get(KEY))) as Stored | undefined;
    if (!got) return null;
    if (got.scannedAt !== scannedAt || Date.now() - got.savedAt > MAX_AGE) {
      await deleteReceiptPhoto();
      return null;
    }
    return got.blob;
  } catch {
    return null;
  }
}

export async function deleteReceiptPhoto(): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(KEY));
  } catch {
    /* nothing stored */
  }
}

/** Keep the photo only if it belongs to this bill; otherwise delete it. */
export async function keepReceiptPhotoFor(scannedAt: string | undefined): Promise<void> {
  if (!scannedAt) return deleteReceiptPhoto();
  await loadReceiptPhoto(scannedAt);
}
