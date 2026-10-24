import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { ErrorNote, Steps } from '../components/ui';
import { scanReceipt } from '../lib/clients';
import { emptyReceipt, newDraft, useDraft } from '../lib/draft';
import { frameToReceiptImage, prepareReceiptImage } from '../lib/image';
import { FrameEditor, cropToFrame, fitPlacement, type Placement } from '../components/FrameEditor';
import { useSession } from '../lib/session';
import { knownQuota, loadQuota, rememberQuota, useManualEntry } from '../lib/quota';
import type { Quota, ScanResponse } from '../lib/types';

export function quotaText(q: Quota | null, tier: string | undefined): string {
  if (!q) return '';
  if (q.max == null) return 'Unlimited scans';
  const per = q.period === 'day' ? 'today' : q.period === 'week' ? 'this week' : 'this month';
  const who = tier === 'guest' ? 'guest scans' : 'scans';
  const fromAds = q.bonus ? ` · ${q.bonus} from ads` : '';
  return `${q.remaining ?? 0} of ${q.max} ${who} left ${per}${fromAds}`;
}

type Cam = 'starting' | 'live' | 'off';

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
  const { start } = useDraft();
  const navigate = useNavigate();
  const manualEntry = useManualEntry();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const nativeCamera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [cam, setCam] = useState<Cam>('starting');
  const [camReady, setCamReady] = useState(false);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [longBill, setLongBill] = useState(false);
  const [quota, setQuota] = useState<Quota | null>(() => knownQuota());
  // The camera only starts once the allowance is known, so an empty one never flashes the camera.
  const [quotaChecked, setQuotaChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [still, setStill] = useState<{ url: string; fromCamera: boolean } | null>(null);
  const [stage, setStage] = useState<'sending' | 'reading' | 'long' | 'backup' | 'second_pass'>('sending');
  // A picked photo being framed: moved and pinched until the receipt fills the frame.
  const [framing, setFraming] = useState<{ bitmap: ImageBitmap; url: string } | null>(null);
  const [placement, setPlacement] = useState<Placement>({ x: 0, y: 0, s: 1 });
  const frameRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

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
  const mayScan = quotaChecked && quota?.remaining !== 0;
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

  // Free a picked photo when leaving the screen.
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(
    () => () => {
      const f = framingRef.current;
      if (f) {
        f.bitmap.close();
        URL.revokeObjectURL(f.url);
      }
    },
    [],
  );

  // Free the in-memory photo once it's no longer shown.
  useEffect(() => {
    if (!still) return;
    return () => URL.revokeObjectURL(still.url);
  }, [still]);

  // Nothing left to scan with: skip the camera and go straight to typing the items in.
  // Not after a scan that just used the last one: that receipt is already on its way to Check.
  const justScanned = useRef(false);
  useEffect(() => {
    if (quota?.remaining !== 0 || busy || justScanned.current) return;
    stopCamera();
    manualEntry(quota, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quota]);

  if (ready && !session) return <Navigate to="/" replace />;

  const ownerName = me?.profile?.display_name?.split(' ')[0] || 'You';
  const outOfScans = quota?.remaining === 0;
  // Smaller photos upload and read faster; 1280 px (2000 for long bills) keeps receipt text sharp.
  const maxEdge = longBill ? 2000 : 1280;

  async function upload(getImage: () => Promise<Blob>, showStill = true) {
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
      const image = await getImage();
      // Keep the photo on screen while it's read (in memory only; never saved).
      if (showStill) setStill({ url: URL.createObjectURL(image), fromCamera: cam === 'live' });
      video.current?.pause();
      timers.push(window.setTimeout(() => setStage((s) => (s === 'sending' ? 'reading' : s)), 900));
      timers.push(window.setTimeout(() => setStage((s) => (s === 'reading' ? 'long' : s)), 12_000));
      const form = new FormData();
      form.append('image', image, 'receipt.jpg');
      // Progress comes from the API while it reads: a second reader, then a closer look.
      const res = await scanReceipt<ScanResponse>(form, (p) => {
        if (p === 'backup' || p === 'second_pass') setStage(p);
        else setStage((s) => (s === 'sending' ? 'reading' : s));
      });
      // Remember the new allowance for next time, but don't feed it back into this
      // screen: hitting 0 here would swap the scanned receipt for an empty bill.
      justScanned.current = true;
      rememberQuota(res.quota);
      stopCamera();
      start(newDraft(res.receipt, res.check, ownerName));
      navigate('/check');
    } catch (e) {
      setStill(null);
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

  function shutter() {
    if (busy) return;
    if (framing) return void sendFramed();
    if (cam === 'live' && video.current) void upload(() => frameToReceiptImage(video.current!, maxEdge));
    else nativeCamera.current?.click();
  }

  async function onFile(file: File | undefined) {
    if (nativeCamera.current) nativeCamera.current.value = '';
    if (library.current) library.current.value = '';
    if (!file) return;
    setError(null);
    setErrorCode(null);
    if (outOfScans) return manual(quota);
    if (!file.type.startsWith('image/')) return setError(errorMessage('unsupported_image'));
    if (file.size > 25 * 1024 * 1024) return setError(errorMessage('image_too_large'));
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const f = frameRef.current?.getBoundingClientRect();
      stopCamera();
      setPlacement(f ? fitPlacement(bitmap, f) : { x: 0, y: 0, s: 1 });
      setFraming({ bitmap, url: URL.createObjectURL(file) });
    } catch {
      // Formats the browser can't open here (e.g. some HEIC): send it as it is.
      void upload(() => prepareReceiptImage(file, maxEdge));
    }
  }

  function endFraming(restart: boolean) {
    if (framing) {
      framing.bitmap.close();
      URL.revokeObjectURL(framing.url);
    }
    setFraming(null);
    if (restart) void startCamera();
  }

  async function sendFramed() {
    const f = frameRef.current?.getBoundingClientRect();
    if (!framing || !f) return;
    const { bitmap } = framing;
    await upload(async () => cropToFrame(bitmap, f, placement, maxEdge), false);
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
    // Typed in, not scanned.
    const d = { ...newDraft(emptyReceipt(), undefined, ownerName), scannedAt: undefined };
    // Out of scans: open straight on typing the bill in, with a note saying why.
    start(outOf ? { ...d, outOfScans: { resetsOn: outOf.resetsOn ?? null, guest: isGuest } } : d);
    navigate('/check', { replace: !!outOf });
  }

  const status = busy
    ? stage === 'sending'
      ? 'Sending the photo…'
      : stage === 'reading'
        ? 'Zeno is reading the receipt…'
        : stage === 'backup'
          ? 'Taking longer than usual · a second reader is helping'
          : stage === 'second_pass'
            ? 'Almost there · taking a closer look'
            : 'Still reading · long receipts take a little longer'
    : framing
      ? 'Drag and pinch so the receipt fills the frame'
      : cam === 'live'
        ? 'Fit the receipt in the frame · hold steady'
        : cam === 'starting'
          ? 'Starting the camera…'
          : 'Camera is off · tap the button to take a photo';

  return (
    <div
      ref={rootRef}
      className={`scan-cam${longBill ? ' is-long' : ''}${busy ? ' is-busy' : ''}${framing ? ' is-framing' : ''}`}
    >
      <video
        ref={video}
        className={`scan-video${camReady ? ' is-ready' : ''}`}
        playsInline
        muted
        aria-hidden="true"
        hidden={!!framing}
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
      {framing && (
        <FrameEditor
          bitmap={framing.bitmap}
          url={framing.url}
          frame={() => frameRef.current?.getBoundingClientRect() ?? null}
          container={() => rootRef.current?.getBoundingClientRect() ?? null}
          placement={placement}
          onPlacement={busy ? () => undefined : setPlacement}
        />
      )}
      {still && (
        <img
          className={`scan-still${still.fromCamera ? '' : ' is-file'}`}
          src={still.url}
          alt="The receipt photo being read"
        />
      )}

      <header className="scan-top">
        <div className="scan-bar">
          <Link to="/history" className="cam-btn" aria-label="Close" onClick={stopCamera}>
            <Icon name="close" />
          </Link>
          {quota ? (
            <p className={`cam-pill${outOfScans ? ' is-out' : ''}`}>{quotaText(quota, me?.tier)}</p>
          ) : (
            <span />
          )}
          {torch != null ? (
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

      <div ref={frameRef} className="scan-frame-cam" aria-hidden="true">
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
        {((cam === 'live' && !framing) || busy) && <span className="scan-line" />}
        {cam === 'off' && !busy && !framing && (
          <div className="scan-off">
            <Monkey eyes="open" width={72} height={72} />
            <p>Lay the receipt flat, in good light.</p>
          </div>
        )}
      </div>

      <p className="cam-status" role="status" aria-live="polite">
        <Monkey eyes="open" width={24} height={24} />
        {status}
      </p>

      <div className="scan-bottom">
        <ErrorNote message={error} />
        {error && errorCode && <p className="cam-code">Error code: {errorCode}</p>}
        {framing ? (
          <div className="cam-controls">
            <button
              type="button"
              className="cam-side"
              onClick={() => {
                endFraming(false);
                library.current?.click();
              }}
              disabled={busy}
            >
              <span>
                <Icon name="gallery" size={22} />
              </span>
              Another
            </button>
            <button
              type="button"
              className="shutter shutter--use"
              aria-label="Use this part of the photo"
              onClick={() => void sendFramed()}
              disabled={busy}
            >
              <Icon name="check" size={28} stroke={2.4} />
            </button>
            <button type="button" className="cam-side" onClick={() => endFraming(true)} disabled={busy}>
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
              Photos
            </button>
            <button
              type="button"
              className="shutter"
              aria-label="Take photo"
              onClick={shutter}
              disabled={busy || cam === 'starting'}
            >
              <span />
            </button>
            <button
              type="button"
              className="cam-side"
              aria-pressed={longBill}
              onClick={() => setLongBill((l) => !l)}
              disabled={busy}
            >
              <span>
                <Icon name="longbill" size={22} />
              </span>
              Long bill
            </button>
          </div>
        )}
        <p className="cam-note">
          {longBill
            ? 'Long bill: step back until the whole receipt fits, top to bottom.'
            : 'The photo is read, then deleted. Location data is removed first.'}{' '}
          <button type="button" className="link-btn" onClick={() => manual()}>
            Type it in
          </button>
        </p>
      </div>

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
        onChange={(e) => onFile(e.target.files?.[0])}
      />
    </div>
  );
}
