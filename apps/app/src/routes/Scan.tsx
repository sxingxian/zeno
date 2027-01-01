import { joinParts, type JoinAnswers } from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router';
import { Icon } from '../components/Icon';
import { KeepsGoing, PartGhost, ReceiptParts } from '../components/LongReceipt';
import { ErrorNote, Sheet, Steps } from '../components/ui';
import { inFlow, useGoBack, useOpenCheck } from '../lib/back';
import { scanReceipt } from '../lib/clients';
import { billName, emptyReceipt, newDraft, unfinished, useDraft, type Draft } from '../lib/draft';
import {
  clearHandedPhoto,
  detectReceipt,
  encodeReceipt,
  peekHandedPhoto,
  prepareCameraFrame,
  prepareReceiptPhoto,
  type PreparedPhoto,
  type Rect,
} from '../lib/receipt-detect';
import { useSession } from '../lib/session';
import { CropEditor } from '../components/CropEditor';
import { photosLeft, readWaiting, stackPhotos, takeHandedLong, type LongReceipt } from '../lib/long-receipt';
import { saveReceiptPhoto } from '../lib/receipt-photo';
import { knownQuota, loadQuota, rememberQuota, useManualEntry } from '../lib/quota';
import { useUpload } from '../lib/upload';
import type { PartResponse, Quota, ScanResponse } from '../lib/types';

export function quotaText(q: Quota | null, tier: string | undefined): string {
  if (!q) return '';
  if (q.max == null) return 'Unlimited scans';
  const per = q.period === 'day' ? 'today' : q.period === 'week' ? 'this week' : 'this month';
  const who = tier === 'guest' ? 'guest scans' : 'scans';
  const n = q.remaining ?? 0;
  return `${n} ${n === 1 ? who.slice(0, -1) : who} left ${per}`;
}

/** Chrome on Android: hears the Back button. Not in TypeScript's own list yet. */
declare const CloseWatcher: new () => { onclose: (() => void) | null; destroy(): void };

type Cam = 'starting' | 'live' | 'off';

/**
 * The receipt as found, kept right up to the top or bottom of the photo where
 * it comes near one: a part runs off the edge, so its first or last line may
 * be there.
 */
function partRect(found: Rect | null, v: HTMLVideoElement): Rect | null {
  if (!found) return null;
  const h = v.videoHeight;
  const top = found.y < h * 0.12 ? 0 : Math.max(0, found.y - h * 0.02);
  const end = found.y + found.h;
  const bottom = end > h * 0.88 ? h : Math.min(h, end + h * 0.02);
  return { x: found.x, y: top, w: found.w, h: bottom - top };
}

/** Torch is only offered where the browser exposes it (mostly Android Chrome). */
function torchCapable(track: MediaStreamTrack | undefined): boolean {
  const caps = track?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
  return !!caps?.torch;
}

/**
 * 3 · Scan. A live camera view with a scan frame. Pictures are taken from the
 * video in memory, re-encoded without metadata, read by the API and discarded.
 * If the camera can't be used, the shutter opens the phone's own camera.
 */
export function Scan() {
  const { ready, session, me, isGuest } = useSession();
  const { draft, start } = useDraft();
  const goBack = useGoBack();
  const openCheck = useOpenCheck();
  const manualEntry = useManualEntry();
  const uploadMany = useUpload();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const nativeCamera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [cam, setCam] = useState<Cam>('starting');
  const [camReady, setCamReady] = useState(false);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [quota, setQuota] = useState<Quota | null>(() => knownQuota());
  // The camera only starts once the allowance is known, so an empty one never flashes the camera.
  const [quotaChecked, setQuotaChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [still, setStill] = useState<{ url: string; fromCamera: boolean } | null>(null);
  const [stage, setStage] = useState<'sending' | 'reading' | 'long' | 'backup' | 'second_pass' | 'recheck'>(
    'sending',
  );
  const frameRef = useRef<HTMLDivElement>(null);
  // Where a picked photo sits (cropping, then reading), so it doesn't move between the two.
  const areaRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Auto-framing: where the receipt is on screen (the frame moves to it) and in the video (what's sent).
  // A picked photo being cropped before it's read.
  const [cropping, setCropping] = useState<{
    bitmap: ImageBitmap;
    preview: Blob;
    url: string;
    width: number;
    height: number;
    rect: Rect;
  } | null>(null);
  const [found, setFound] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );
  const lastRect = useRef<Rect | null>(null);
  // While reading: where the frame sits on the frozen photo (exactly what's sent), or the whole photo.
  const [reading, setReading] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    whole: boolean;
  } | null>(null);
  // A photo picked from the Add button: read it straight away, no camera.
  const [handed] = useState(() => peekHandedPhoto());
  const handedSent = useRef(false);

  // A receipt too long for one photo, being put together.
  const [given] = useState(takeHandedLong);
  const [long, setLong] = useState<LongReceipt | null>(given);
  const [leaving, setLeaving] = useState(false);
  const partId = useRef(given?.parts.length ?? 0);
  const longRef = useRef(long);
  longRef.current = long;
  useEffect(() => () => longRef.current?.parts.forEach((p) => URL.revokeObjectURL(p.url)), []);
  const partCamera = long?.view === 'camera';

  // Android's Back button mid-way through a long receipt asks first, like Close: that scan is used.
  const askOnBack = !!long && long.view !== 'ask' && !long.question && !leaving;
  useEffect(() => {
    if (!askOnBack || !('CloseWatcher' in window)) return;
    const watcher = new CloseWatcher();
    watcher.onclose = () => setLeaving(true);
    return () => watcher.destroy();
  }, [askOnBack]);

  useEffect(() => {
    if (!session) return;
    loadQuota().then((q) => {
      if (q) setQuota(q);
      setQuotaChecked(true);
    });
  }, [session]);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCam('off');
      return;
    }
    setCam('starting');
    setCamReady(false);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
      });
      stream.current = s;
      const v = video.current;
      if (v) {
        v.srcObject = s;
        await v.play().catch(() => undefined);
      }
      setTorch(torchCapable(s.getVideoTracks()[0]) ? false : null);
      setCam('live');
    } catch {
      setCam('off');
    }
  }, []);

  // The camera runs only while this screen is visible, and only once there are scans left.
  const mayScan = long ? partCamera : quotaChecked && quota?.remaining !== 0 && !handed;
  useEffect(() => {
    if (!session || !mayScan) return;
    void startCamera();
    const onVisibility = () => {
      if (document.hidden) stopCamera();
      else if (!stream.current) void startCamera();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopCamera();
    };
  }, [session, mayScan, startCamera, stopCamera]);

  // Free the in-memory photo once it's no longer shown.
  useEffect(() => {
    if (!still) return;
    return () => URL.revokeObjectURL(still.url);
  }, [still]);

  // Nothing left to scan with: skip the camera and go straight to typing the items in.
  // Not after a scan that just used the last one: that receipt is already on its way to Check.
  const justScanned = useRef(false);
  useEffect(() => {
    if (quota?.remaining !== 0 || busy || justScanned.current || given) return;
    stopCamera();
    // A receipt that's been read but not saved isn't swapped for an empty bill.
    if (unfinished(draft)) openCheck();
    else manualEntry(quota, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quota]);

  // Auto-framing: a few times a second, find the receipt in the camera view and move the frame to it.
  useEffect(() => {
    if (cam !== 'live' || busy || !camReady || cropping) {
      setFound(null);
      return;
    }
    let misses = 0;
    let hits = 0;
    const timer = window.setInterval(() => {
      const v = video.current;
      const root = rootRef.current;
      if (!v || !root || !v.videoWidth || document.hidden) return;
      const r = detectReceipt(v, v.videoWidth, v.videoHeight);
      if (!r) {
        hits = 0;
        if (++misses >= 3) {
          lastRect.current = null;
          setFound(null);
        }
        return;
      }
      misses = 0;
      lastRect.current = r;
      // Only say "found" once it's seen in a couple of frames running.
      if (++hits < 2) return;
      // The video fills the screen (object-fit: cover): map video pixels to screen pixels.
      const cw = root.clientWidth;
      const ch = root.clientHeight;
      const k = Math.max(cw / v.videoWidth, ch / v.videoHeight);
      const ox = (cw - v.videoWidth * k) / 2;
      const oy = (ch - v.videoHeight * k) / 2;
      const left = Math.max(6, r.x * k + ox);
      const top = Math.max(6, r.y * k + oy);
      const next = {
        left,
        top,
        width: Math.min(cw - 6, r.x * k + ox + r.w * k) - left,
        height: Math.min(ch - 6, r.y * k + oy + r.h * k) - top,
      };
      // Ease towards the new spot so the frame glides rather than jumps.
      setFound((p) =>
        p
          ? {
              left: p.left + (next.left - p.left) * 0.6,
              top: p.top + (next.top - p.top) * 0.6,
              width: p.width + (next.width - p.width) * 0.6,
              height: p.height + (next.height - p.height) * 0.6,
            }
          : next,
      );
    }, 300);
    return () => window.clearInterval(timer);
  }, [cam, busy, camReady, cropping]);

  // A photo picked from the Add button: read it as soon as the allowance is known.
  useEffect(() => {
    if (!handed || handedSent.current || !quotaChecked) return;
    handedSent.current = true;
    clearHandedPhoto();
    void onFile(handed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed, quotaChecked]);

  // Parts chosen on the upload page: the rest are read at once.
  const givenRead = useRef(false);
  useEffect(() => {
    if (!given || givenRead.current || !session) return;
    givenRead.current = true;
    void readLong();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [given, session]);

  if (ready && !session) return <Navigate to="/" replace />;

  const ownerName = billName(me?.profile?.display_name ?? '') || 'You';
  const outOfScans = quota?.remaining === 0;

  /**
   * Where the part being read sits on screen. The frozen photo is shown as it
   * was seen (camera: filling the screen; picked photo: whole, fitted), so the
   * frame lands on the same spot. Kept between the header and the controls.
   */
  function placeReading(pr: PreparedPhoto, fill: 'cover' | 'contain') {
    const root = rootRef.current;
    if (!root) return null;
    const cw = root.clientWidth;
    const ch = root.clientHeight;
    // Camera: the photo fills the screen. Picked photo: fitted whole in the photo area.
    const area = fill === 'contain' ? areaRef.current : null;
    const ax = area?.offsetLeft ?? 0;
    const ay = area?.offsetTop ?? 0;
    const aw = area?.clientWidth || cw;
    const ah = area?.clientHeight || ch;
    const k =
      fill === 'cover' ? Math.max(aw / pr.width, ah / pr.height) : Math.min(aw / pr.width, ah / pr.height);
    const ox = ax + (aw - pr.width * k) / 2;
    const oy = ay + (ah - pr.height * k) / 2;
    const r = pr.rect ?? { x: 0, y: 0, w: pr.width, h: pr.height };
    const topLimit = (root.querySelector<HTMLElement>('.scan-top')?.offsetHeight ?? 90) + 8;
    // Down to the controls: the frame shows all of what's sent (the status pill may sit over its edge).
    const controlsTop = root.querySelector<HTMLElement>('.cam-controls')?.getBoundingClientRect().top;
    const bottomLimit =
      (controlsTop != null ? controlsTop - root.getBoundingClientRect().top : ch - 190) - 10;
    const left = Math.max(12, r.x * k + ox);
    const top = Math.max(topLimit, r.y * k + oy);
    const right = Math.min(cw - 12, (r.x + r.w) * k + ox);
    const bottom = Math.min(bottomLimit, (r.y + r.h) * k + oy);
    if (right - left < 40 || bottom - top < 40) return null;
    return { left, top, width: right - left, height: bottom - top, whole: !pr.rect };
  }

  /** Left with the Back button while the photo was being read. */
  const left = () => window.location.pathname !== '/scan';

  /** Open what was read. If the scanner was left meanwhile, it waits on Home instead of jumping in. */
  function openRead(d: Draft) {
    // Another bill is open now: don't swap it for this one.
    if (left() && inFlow(window.location.pathname)) return;
    start(d);
    if (!left()) openCheck();
  }

  async function upload(prepare: () => Promise<PreparedPhoto>, fromCamera: boolean) {
    setError(null);
    setErrorCode(null);
    if (outOfScans) {
      manual(quota);
      return;
    }
    setBusy(true);
    setStage('sending');
    const timers: number[] = [];
    try {
      const pr = await prepare();
      const image = pr.blob;
      // Keep the photo on screen while it's read, as it was seen (in memory only;
      // never saved), with the frame on exactly the part that's sent.
      setStill({ url: URL.createObjectURL(pr.preview), fromCamera });
      setReading(placeReading(pr, fromCamera ? 'cover' : 'contain'));
      video.current?.pause();
      timers.push(window.setTimeout(() => setStage((s) => (s === 'sending' ? 'reading' : s)), 900));
      timers.push(window.setTimeout(() => setStage((s) => (s === 'reading' ? 'long' : s)), 12_000));
      const form = new FormData();
      form.append('image', image, 'receipt.jpg');
      // This app can take the rest of a receipt that runs past the photo.
      form.append('long', '1');
      // Progress comes from the API while it reads: a second reader, then a closer look.
      const res = await scanReceipt<ScanResponse | PartResponse>(form, (p) => {
        if (p === 'backup' || p === 'second_pass' || p === 'recheck') setStage(p);
        else setStage((s) => (s === 'sending' ? 'reading' : s));
      });
      // Remember the new allowance for next time, but don't feed it back into this
      // screen: hitting 0 here would swap the scanned receipt for an empty bill.
      justScanned.current = true;
      rememberQuota(res.quota);
      stopCamera();
      if (res.part) {
        const first: LongReceipt = {
          scanId: res.scanId,
          reads: res.scanId ? res.photosLeft : 0,
          parts: [{ id: partId.current++, blob: image, url: URL.createObjectURL(image), part: res.part }],
          view: 'ask',
          retake: null,
          answers: {},
          question: null,
        };
        setLong(first);
        // No more photos to be had, or nobody here to take them: carry on with what this one shows.
        if (first.reads === 0 || left()) await finishLong(first);
        return;
      }
      const d = newDraft(res.receipt, res.check, ownerName);
      // Kept on this phone so it can be looked at while checking; deleted with the bill.
      if (d.scannedAt) await saveReceiptPhoto(image, d.scannedAt);
      openRead(d);
    } catch (e) {
      if (left()) return;
      setStill(null);
      setReading(null);
      void video.current?.play().catch(() => undefined);
      if (e instanceof ApiRequestError) {
        if (e.code === 'scan_limit_reached')
          manual({ used: 0, max: 0, period: 'month', resetsOn: '', ...quota, remaining: 0 });
        else {
          // ocr_failed carries why the reader failed (AI limit, busy, timeout…).
          const detail = typeof e.body.detail === 'string' ? e.body.detail : null;
          const missing = Array.isArray(e.body.missing) ? ` missing ${e.body.missing.join(', ')}` : '';
          const ref = typeof e.body.requestId === 'string' ? ` ref ${e.body.requestId.slice(0, 8)}` : '';
          const code = `${detail ? `${e.code}:${detail}` : e.code}${missing}${ref}`;
          setError(errorMessage(detail === 'timeout' ? 'ocr_timeout' : (detail ?? e.code)));
          setErrorCode(`${code} (${e.status})`);
        }
      } else if (e instanceof Error && e.message === 'not_an_image') {
        setError(errorMessage('unsupported_image'));
      } else if (
        e instanceof Error &&
        /image_too_large|camera_not_ready|encode_failed|canvas_unavailable/.test(e.message)
      ) {
        setError(errorMessage(e.message === 'image_too_large' ? 'image_too_large' : 'request_failed'));
        setErrorCode(e.message);
      } else {
        setError(errorMessage('network'));
        setErrorCode('network');
      }
    } finally {
      timers.forEach((t) => window.clearTimeout(t));
      setBusy(false);
      if (nativeCamera.current) nativeCamera.current.value = '';
      if (library.current) library.current.value = '';
    }
  }

  // ------------------------------------------------ a receipt in several photos

  function addPart(blob: Blob) {
    if (!long) return;
    const made = { id: partId.current++, blob, url: URL.createObjectURL(blob), part: null };
    const parts = [...long.parts];
    if (long.retake != null) {
      const old = parts[long.retake];
      if (old) URL.revokeObjectURL(old.url);
      parts[long.retake] = made;
    } else parts.push(made);
    const next: LongReceipt = { ...long, parts, retake: null, answers: {} };
    // A retake goes back to the list; so does the last photo there can be.
    const more = long.retake == null && photosLeft(next) > 0;
    setLong({ ...next, view: more ? 'camera' : 'parts' });
    if (more && !stream.current) void startCamera();
  }

  async function partShutter(v: HTMLVideoElement) {
    setBusy(true);
    setError(null);
    try {
      addPart(await encodeReceipt(v, v.videoWidth, v.videoHeight, partRect(lastRect.current, v)));
    } catch {
      setError(errorMessage('request_failed'));
    } finally {
      setBusy(false);
    }
  }

  /** Join what's been read. Stops to ask only when nothing printed can settle it. */
  async function finishLong(l: LongReceipt, answers: JoinAnswers = l.answers) {
    const joined = joinParts(
      l.parts.flatMap((p) => (p.part ? [p.part] : [])),
      answers,
    );
    if (!joined) {
      setLong({ ...l, view: 'parts' });
      setError(errorMessage('receipt_unreadable'));
      return;
    }
    if (joined.question) {
      setLong({ ...l, view: 'parts', answers, question: joined.question });
      return;
    }
    const d = {
      ...newDraft(joined.receipt, joined.check, ownerName),
      joined: { photos: l.parts.length, repeated: joined.repeated },
    };
    if (d.scannedAt) {
      const blobs = joined.order.map((i) => l.parts[i]!.blob);
      await saveReceiptPhoto(await stackPhotos(blobs).catch(() => blobs[0]!), d.scannedAt);
    }
    openRead(d);
  }

  async function readLong() {
    if (!long) return;
    setBusy(true);
    setError(null);
    try {
      const next = { ...long, ...(await readWaiting(long)) };
      setLong(next);
      if (next.parts.every((p) => p.part)) await finishLong(next);
    } finally {
      setBusy(false);
    }
  }

  function shutter() {
    if (busy) return;
    const v = video.current;
    if (partCamera && cam === 'live' && v?.videoWidth) {
      void partShutter(v);
      return;
    }
    if (cam === 'live' && v && v.videoWidth) {
      // Framed automatically: the receipt as found now, else as last seen, else the whole frame.
      void upload(() => prepareCameraFrame(v, lastRect.current), true);
    } else nativeCamera.current?.click();
  }

  async function onFile(file: File | undefined) {
    if (nativeCamera.current) nativeCamera.current.value = '';
    if (library.current) library.current.value = '';
    if (!file) return;
    setError(null);
    setErrorCode(null);
    if (outOfScans && !long) return manual(quota);
    if (!file.type.startsWith('image/')) return setError(errorMessage('unsupported_image'));
    if (file.size > 25 * 1024 * 1024) return setError(errorMessage('image_too_large'));
    stopCamera();
    // Crop first: the box starts on the receipt Zeno found, or the whole photo.
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const { width, height } = bitmap;
      const rect = detectReceipt(bitmap, width, height) ?? { x: 0, y: 0, w: width, h: height };
      const preview = await encodeReceipt(bitmap, width, height, null, 1600);
      setCropping({ bitmap, preview, url: URL.createObjectURL(preview), width, height, rect });
    } catch {
      if (long) {
        setError(errorMessage('unsupported_image'));
        void startCamera();
        return;
      }
      // A format this browser can't open: read it as it is, no crop.
      void upload(() => prepareReceiptPhoto(file), false);
    }
  }

  function endCrop(): NonNullable<typeof cropping> | null {
    const c = cropping;
    if (c) URL.revokeObjectURL(c.url);
    setCropping(null);
    return c;
  }

  function cancelCrop() {
    endCrop()?.bitmap.close();
    if (handed && !long) goBack('/home');
    else void startCamera();
  }

  function confirmCrop() {
    const c = endCrop();
    if (!c) return;
    if (long) {
      setBusy(true);
      encodeReceipt(c.bitmap, c.width, c.height, c.rect)
        .then(addPart)
        .catch(() => setError(errorMessage('request_failed')))
        .finally(() => {
          c.bitmap.close();
          setBusy(false);
        });
      return;
    }
    const whole = c.rect.x <= 1 && c.rect.y <= 1 && c.rect.w >= c.width - 2 && c.rect.h >= c.height - 2;
    void upload(async () => {
      try {
        const blob = await encodeReceipt(c.bitmap, c.width, c.height, whole ? null : c.rect);
        return { blob, preview: c.preview, rect: whole ? null : c.rect, width: c.width, height: c.height };
      } finally {
        c.bitmap.close();
      }
    }, false);
  }

  async function toggleTorch() {
    const track = stream.current?.getVideoTracks()[0];
    if (!track || torch == null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  }

  function manual(outOf?: Quota | null) {
    stopCamera();
    if (outOf && unfinished(draft)) return openCheck();
    // Typed in, not scanned.
    const d = { ...newDraft(emptyReceipt(), undefined, ownerName), scannedAt: undefined };
    // Out of scans: open straight on typing the bill in, with a note saying why.
    start(outOf ? { ...d, outOfScans: { resetsOn: outOf.resetsOn ?? null, guest: isGuest } } : d);
    openCheck();
  }

  // The part the next photo carries on from, and how far along it is.
  const at = long ? (long.retake ?? long.parts.length) : 0;
  const ghost = partCamera && at > 0 ? long?.parts[at - 1] : undefined;
  const taken = long?.parts.length ?? 0;

  const leaveSheet = (
    <Sheet open={leaving} onClose={() => setLeaving(false)} title="Leave this receipt?">
      <p className="z-muted sheet-text">The photos are deleted, and the scan has already been used.</p>
      <div className="btn-pair">
        <button
          type="button"
          className="z-btn z-btn--block z-btn--soft z-btn--lg"
          onClick={() => {
            stopCamera();
            goBack('/home');
          }}
        >
          Leave
        </button>
        <button type="button" className="z-btn z-btn--block z-btn--lg" onClick={() => setLeaving(false)}>
          Keep going
        </button>
      </div>
    </Sheet>
  );

  if (long?.view === 'parts')
    return (
      <>
        <ReceiptParts
          long={long}
          busy={busy}
          error={error}
          onRetake={(i) => {
            setError(null);
            setStill(null);
            setLong({ ...long, view: 'camera', retake: i });
          }}
          onRemove={(i) => {
            URL.revokeObjectURL(long.parts[i]!.url);
            setLong({ ...long, parts: long.parts.filter((_, n) => n !== i), answers: {} });
          }}
          onAdd={() => {
            setError(null);
            setStill(null);
            setLong({ ...long, view: 'camera', retake: null });
          }}
          onRead={() => void readLong()}
          onLeave={() => setLeaving(true)}
          onAnswer={(key, a) => void finishLong({ ...long, question: null }, { ...long.answers, [key]: a })}
          onCloseQuestion={() => setLong({ ...long, question: null })}
        />
        {leaveSheet}
      </>
    );

  const status = cropping
    ? 'Drag the corners to fit the receipt'
    : partCamera
      ? cam === 'live'
        ? ghost
          ? 'Line up the last few items, so nothing is missed'
          : 'Start from the top of the receipt'
        : cam === 'starting'
          ? 'Starting the camera…'
          : 'The camera is off. Upload a picture instead'
      : busy
        ? reading?.whole && (stage === 'sending' || stage === 'reading')
          ? 'Reading the whole picture…'
          : stage === 'sending'
            ? 'Sending the picture…'
            : stage === 'reading'
              ? 'Zeno is reading the receipt…'
              : stage === 'backup'
                ? 'Taking a little longer than usual…'
                : stage === 'recheck'
                  ? 'Checking the sums, reading it again'
                  : stage === 'second_pass'
                    ? 'Almost there, taking a closer look'
                    : 'Still reading. Long receipts take longer'
        : cam === 'live'
          ? found
            ? 'Found it. Hold steady and tap'
            : 'Point at the receipt'
          : cam === 'starting'
            ? 'Starting the camera…'
            : 'The camera is off. Upload a picture instead';

  // The frame: on the part being read while reading, else on the receipt the camera found, else centred.
  const frameBox = partCamera ? null : busy ? reading : found;
  const frameClass = partCamera
    ? ' is-part'
    : busy
      ? reading
        ? reading.whole
          ? ' is-reading is-whole'
          : ' is-reading is-found'
        : ''
      : found
        ? ' is-found'
        : '';

  return (
    <div ref={rootRef} className={`scan-cam${busy ? ' is-busy' : ''}${busy && reading ? ' is-reading' : ''}`}>
      <video
        ref={video}
        className={`scan-video${camReady ? ' is-ready' : ''}`}
        playsInline
        muted
        aria-hidden="true"
        hidden={!!cropping}
        onPlaying={(e) => {
          // Show the camera only once a full-size frame is painted, so it never
          // flashes zoomed out before filling the screen.
          const v = e.currentTarget as HTMLVideoElement & {
            requestVideoFrameCallback?: (cb: () => void) => number;
          };
          if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => setCamReady(true));
          else setTimeout(() => setCamReady(true), 150);
        }}
      />
      <div ref={areaRef} className="photo-area" aria-hidden="true" />
      {cropping && (
        <CropEditor
          url={cropping.url}
          width={cropping.width}
          height={cropping.height}
          rect={cropping.rect}
          onChange={(rect) => setCropping((c) => (c ? { ...c, rect } : c))}
        />
      )}
      {still && (
        <img
          className={`scan-still${still.fromCamera ? '' : ' is-file'}`}
          src={still.url}
          alt="The receipt being read"
        />
      )}

      <header className="scan-top">
        <div className="scan-bar">
          {long ? (
            <button type="button" className="cam-btn" aria-label="Close" onClick={() => setLeaving(true)}>
              <Icon name="close" />
            </button>
          ) : (
            <button
              type="button"
              className="cam-btn"
              aria-label="Close"
              onClick={() => {
                stopCamera();
                goBack('/home');
              }}
            >
              <Icon name="close" />
            </button>
          )}
          {long ? (
            <p className="cam-pill">{long.view === 'ask' ? 'Long receipt' : `Part ${at + 1}`}</p>
          ) : quota ? (
            <p className={`cam-pill${outOfScans ? ' is-out' : ''}`}>{quotaText(quota, me?.tier)}</p>
          ) : (
            <span />
          )}
          {torch != null && long?.view !== 'ask' ? (
            <button
              type="button"
              className="cam-btn"
              aria-label={torch ? 'Flash on' : 'Flash off'}
              aria-pressed={torch}
              onClick={toggleTorch}
            >
              <Icon name="flash" />
            </button>
          ) : (
            <span className="cam-spacer" />
          )}
        </div>
        <Steps step={0} onDark />
      </header>

      <div
        ref={frameRef}
        className={`scan-frame-cam${frameClass}`}
        hidden={!!cropping || long?.view === 'ask'}
        aria-hidden="true"
        style={
          frameBox
            ? {
                left: frameBox.left,
                top: frameBox.top,
                width: frameBox.width,
                height: frameBox.height,
                transform: 'none',
                minHeight: 0,
              }
            : undefined
        }
      >
        <svg className="scan-corners" viewBox="0 0 290 460" preserveAspectRatio="none">
          <path
            d="M2 40 V12 a10 10 0 0 1 10 -10 H40 M250 2 H278 a10 10 0 0 1 10 10 V40 M288 420 V448 a10 10 0 0 1 -10 10 H250 M40 458 H12 a10 10 0 0 1 -10 -10 V420"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {ghost && !cropping && <PartGhost url={ghost.url} n={at} />}
        {(cam === 'live' || busy) && !partCamera && <span className="scan-line" />}
        {cam === 'off' && !busy && (
          <div className="scan-off">
            <Monkey eyes="open" width={72} height={72} />
            <p>Lay the receipt flat, in good light.</p>
          </div>
        )}
      </div>

      <p
        className={`cam-status${partCamera && !cropping ? ' is-part' : ''}`}
        role="status"
        aria-live="polite"
        hidden={long?.view === 'ask'}
      >
        <Monkey eyes="open" width={24} height={24} />
        {status}
      </p>

      <div className="scan-bottom" hidden={long?.view === 'ask'}>
        <ErrorNote message={error} />
        {error && errorCode && <p className="cam-code">Error code: {errorCode}</p>}
        {partCamera && !cropping && (
          <p className="part-tray" role="status">
            <span>
              {long.parts.map((p) => (
                <img key={p.id} src={p.url} alt="" />
              ))}
            </span>
            {taken} {taken === 1 ? 'picture' : 'pictures'} taken, {photosLeft(long)} left
          </p>
        )}
        {cropping ? (
          <div className="cam-controls">
            <button
              type="button"
              className="cam-side"
              onClick={() => {
                endCrop()?.bitmap.close();
                library.current?.click();
              }}
            >
              <span>
                <Icon name="gallery" size={22} />
              </span>
              Another
            </button>
            <button
              type="button"
              className="shutter shutter--use"
              aria-label={long ? 'Use this part' : 'Read this part'}
              onClick={confirmCrop}
            >
              <Icon name="check" size={28} stroke={2.4} />
            </button>
            <button type="button" className="cam-side" onClick={cancelCrop}>
              <span>
                <Icon name="close" size={22} />
              </span>
              Cancel
            </button>
          </div>
        ) : (
          <div className="cam-controls">
            <button
              type="button"
              className="cam-side"
              onClick={() => library.current?.click()}
              disabled={busy}
            >
              <span>
                <Icon name="gallery" size={22} />
              </span>
              Upload
            </button>
            <button
              type="button"
              className="shutter"
              aria-label="Take the picture"
              onClick={shutter}
              disabled={busy || cam === 'starting'}
            >
              <span />
            </button>
            {partCamera ? (
              <button
                type="button"
                className="cam-side is-done"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setLong({ ...long, view: 'parts', retake: null });
                }}
              >
                <span>
                  <Icon name="check" size={22} stroke={2.4} />
                </span>
                Done
              </button>
            ) : (
              <button type="button" className="cam-side" onClick={() => manual()} disabled={busy}>
                <span>
                  <Icon name="pencil" size={22} />
                </span>
                Type it in
              </button>
            )}
          </div>
        )}
        {!partCamera && (
          <p className="cam-note">The picture is read, then deleted. Location data is removed first.</p>
        )}
      </div>
      {long && (
        <KeepsGoing
          open={long.view === 'ask' && !leaving && !busy}
          left={photosLeft(long)}
          onAdd={() => {
            setStill(null);
            setReading(null);
            setLong({ ...long, view: 'camera' });
          }}
          onDone={() => void finishLong(long)}
          onClose={() => setLong((l) => (l?.view === 'ask' ? { ...l, view: 'parts' } : l))}
        />
      )}
      {leaveSheet}

      <input
        ref={nativeCamera}
        type="file"
        accept="image/*"
        capture="environment"
        className="z-sr"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => onFile(e.target.files?.[0])}
      />
      <input
        ref={library}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        className="z-sr"
        tabIndex={-1}
        aria-hidden="true"
        multiple={!long}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length > 1 && !long) {
            e.target.value = '';
            stopCamera();
            uploadMany(files, true);
          } else void onFile(files[0]);
        }}
      />
    </div>
  );
}
