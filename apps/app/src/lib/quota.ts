import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { useOpenCheck } from './back';
import { api } from './clients';
import { billName, emptyReceipt, newDraft, useDraft } from './draft';
import { useSession } from './session';
import type { Quota } from './types';

/**
 * The last known scan allowance, shared by Home, the Add button and the
 * Scan screen, so an empty allowance goes straight to typing the items in
 * without ever opening the camera.
 */
let last: { quota: Quota; at: number } | null = null;
const KEY = 'zeno-quota';

export function rememberQuota(q: Quota | null) {
  if (!q) return;
  // Scan responses leave the ad bonus out: keep the one we know for the same period.
  const prev = last?.quota;
  const bonus = q.bonus ?? (prev && prev.resetsOn === q.resetsOn ? prev.bonus : undefined);
  const uploadMax = q.uploadMax ?? prev?.uploadMax;
  last = {
    quota: { ...q, ...(bonus === undefined ? {} : { bonus }), ...(uploadMax ? { uploadMax } : {}) },
    at: Date.now(),
  };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(last));
  } catch {
    /* ignore */
  }
}

export function knownQuota(): Quota | null {
  if (!last) {
    try {
      const raw = sessionStorage.getItem(KEY);
      if (raw) last = JSON.parse(raw) as { quota: Quota; at: number };
    } catch {
      /* ignore */
    }
  }
  // A month rolling over resets the allowance: trust it for 10 minutes only.
  return last && Date.now() - last.at < 10 * 60_000 ? last.quota : null;
}

export async function loadQuota(): Promise<Quota | null> {
  try {
    const q = await api.get<Quota>('/v1/scans/quota?platform=pwa');
    rememberQuota(q);
    return q;
  } catch {
    return null;
  }
}

/** Open the manual-entry Check screen, marked as "out of scans". */
export function useManualEntry() {
  const { me, isGuest } = useSession();
  const { start } = useDraft();
  const navigate = useNavigate();
  const openCheck = useOpenCheck();
  return useCallback(
    (q: Quota | null, fromScanner = false) => {
      const d = newDraft(emptyReceipt(), undefined, billName(me?.profile?.display_name ?? '') || 'You');
      start({
        ...d,
        scannedAt: undefined,
        ...(q ? { outOfScans: { resetsOn: q.resetsOn ?? null, guest: isGuest } } : {}),
      });
      if (fromScanner) openCheck();
      else navigate('/check');
    },
    [me, isGuest, start, navigate, openCheck],
  );
}
