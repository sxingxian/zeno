import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { ErrorNote, Sheet, Steps } from '../components/ui';
import { api } from '../lib/clients';
import { emptyReceipt, newDraft, useDraft } from '../lib/draft';
import { formatDate } from '../lib/format';
import { frameToReceiptImage, prepareReceiptImage } from '../lib/image';
import { priceLabel, usePublicPlans } from '../lib/plans';
import { useSession } from '../lib/session';
import type { Quota, ScanResponse } from '../lib/types';

export function quotaText(q: Quota | null, tier: string | undefined): string {
  if (!q) return '';
  if (q.max == null) return 'Unlimited scans';
  const per = q.period === 'day' ? 'today' : q.period === 'week' ? 'this week' : 'this month';
  const who = tier === 'guest' ? 'guest scans' : 'scans';
  return `${q.remaining ?? 0} of ${q.max} ${who} left ${per}`;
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
  const plans = usePublicPlans();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const nativeCamera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [cam, setCam] = useState<Cam>('starting');
  const [torch, setTorch] = useState<boolean | null>(null);
  const [longBill, setLongBill] = useState(false);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [still, setStill] = useState<{ url: string; fromCamera: boolean } | null>(null);
  const [stage, setStage] = useState<'sending' | 'reading' | 'long'>('sending');
  const [limitOpen, setLimitOpen] = useState(false);

  useEffect(() => {
    if (!session) return;
    api
      .get<Quota>('/v1/scans/quota?platform=pwa')
      .then(setQuota)
      .catch(() => setQuota(null));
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

  // The camera runs only while this screen is visible.
  useEffect(() => {
    if (!session) return;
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
  }, [session, startCamera, stopCamera]);

  // Free the in-memory photo once it's no longer shown.
  useEffect(() => {
    if (!still) return;
    return () => URL.revokeObjectURL(still.url);
  }, [still]);

  if (ready && !session) return <Navigate to="/" replace />;

  const ownerName = me?.profile?.display_name?.split(' ')[0] || 'You';
  const outOfScans = quota?.remaining === 0;
  // Smaller photos upload and read faster; 1600 px still keeps receipt text sharp.
  const maxEdge = longBill ? 2400 : 1600;

  async function upload(getImage: () => Promise<Blob>) {
    setError(null);
    setErrorCode(null);
    if (outOfScans) {
      setLimitOpen(true);
      return;
    }
    setBusy(true);
    setStage('sending');
    const timers: number[] = [];
    try {
      const image = await getImage();
      // Keep the photo on screen while it's read (in memory only; never saved).
      setStill({ url: URL.createObjectURL(image), fromCamera: cam === 'live' });
      video.current?.pause();
      timers.push(window.setTimeout(() => setStage('reading'), 900));
      timers.push(window.setTimeout(() => setStage('long'), 12_000));
      const form = new FormData();
      form.append('image', image, 'receipt.jpg');
      const res = await api.upload<ScanResponse>('/v1/scans', form);
      setQuota(res.quota);
      stopCamera();
      start(newDraft(res.receipt, res.check, ownerName));
      navigate('/check');
    } catch (e) {
      setStill(null);
      void video.current?.play().catch(() => undefined);
      if (e instanceof ApiRequestError) {
        if (e.code === 'scan_limit_reached') setLimitOpen(true);
        else {
          // ocr_failed carries why the reader failed (AI limit, busy, timeout…).
          const detail = typeof e.body.detail === 'string' ? e.body.detail : null;
          const missing = Array.isArray(e.body.missing) ? ` missing ${e.body.missing.join(', ')}` : '';
          const ref = typeof e.body.requestId === 'string' ? ` ref ${e.body.requestId.slice(0, 8)}` : '';
          const code = `${detail ? `${e.code}:${detail}` : e.code}${missing}${ref}`;
          setError(errorMessage(detail && detail !== 'timeout' ? detail : e.code));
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
    if (cam === 'live' && video.current) void upload(() => frameToReceiptImage(video.current!, maxEdge));
    else nativeCamera.current?.click();
  }

  function onFile(file: File | undefined) {
    if (file) void upload(() => prepareReceiptImage(file, maxEdge));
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

  function manual() {
    stopCamera();
    start(newDraft(emptyReceipt(), undefined, ownerName));
    navigate('/check');
  }

  const status = busy
    ? stage === 'sending'
      ? 'Sending the photo…'
      : stage === 'reading'
        ? 'Zeno is reading the receipt…'
        : 'Still reading · long receipts take a little longer'
    : cam === 'live'
      ? 'Fit the receipt in the frame · hold steady'
      : cam === 'starting'
        ? 'Starting the camera…'
        : 'Camera is off · tap the button to take a photo';

  return (
    <div className={`scan-cam${longBill ? ' is-long' : ''}${busy ? ' is-busy' : ''}`}>
      <video ref={video} className="scan-video" playsInline muted aria-hidden="true" />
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

      <div className="scan-frame-cam" aria-hidden="true">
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
        {(cam === 'live' || busy) && <span className="scan-line" />}
        {cam === 'off' && !busy && (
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
        <div className="cam-controls">
          <button type="button" className="cam-side" onClick={() => library.current?.click()} disabled={busy}>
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
        <p className="cam-note">
          {longBill
            ? 'Long bill: step back until the whole receipt fits, top to bottom.'
            : 'The photo is read, then deleted. Location data is removed first.'}{' '}
          <button type="button" className="link-btn" onClick={manual}>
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

      <Sheet open={limitOpen} onClose={() => setLimitOpen(false)} title="Scan limit reached" hideTitle>
        <div className="limit-art" aria-hidden="true">
          <svg width="200" height="100" viewBox="0 0 200 100">
            <g fill="#FFFFFF" fillOpacity="0.9">
              <rect x="20" y="70" width="160" height="26" rx="13" />
              <circle cx="56" cy="72" r="20" />
              <circle cx="92" cy="62" r="26" />
              <circle cx="136" cy="72" r="20" />
            </g>
            <path d="M80 18 h40 v52 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 z" fill="#FFFDF8" />
            <rect x="88" y="28" width="20" height="5" rx="2.5" fill="#1F1D1A" />
            <rect x="88" y="40" width="24" height="4" rx="2" fill="#DDD5C6" />
            <rect x="88" y="49" width="18" height="4" rx="2" fill="#DDD5C6" />
            <circle cx="132" cy="24" r="12" fill="#D88E68" />
            <path d="M132 18v7M132 29v.5" stroke="#FFFDF8" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </div>
        {isGuest ? (
          <>
            <h2 className="z-display sheet-display">That was your last guest scan</h2>
            <p className="z-muted">
              Create a free account for more scans each month, and keep your bills safe if you change phones.
              Your guest bills move in with you.
            </p>
            <Link to="/signup?next=/scan" className="z-btn z-btn--block z-btn--lg">
              Create a free account
            </Link>
          </>
        ) : (
          <>
            <h2 className="z-display sheet-display">
              You’ve used{' '}
              {quota?.period === 'day'
                ? 'today’s'
                : quota?.period === 'week'
                  ? 'this week’s'
                  : 'this month’s'}{' '}
              {quota?.max ?? ''} {me?.tier === 'paid' ? 'Plus' : 'free'} scans
            </h2>
            <p className="z-muted">
              New scans arrive on {formatDate(quota?.resetsOn, { day: 'numeric', month: 'short' })}. You can
              still open, edit and share every bill you’ve saved.
            </p>
            {me?.tier !== 'paid' && (
              <>
                <div className="plus-mini">
                  <div className="z-between">
                    <span className="z-display">Plus</span>
                    {priceLabel(plans, 'monthly') && (
                      <span>
                        <strong>{priceLabel(plans, 'monthly')}</strong> / month
                      </span>
                    )}
                  </div>
                  <p className="z-muted small">
                    Unlimited scans, the desktop dashboard, reports and longer history.
                  </p>
                </div>
                <Link to="/settings/plan" className="z-btn z-btn--block z-btn--lg">
                  Get Plus
                </Link>
                <Link to="/settings/plan#promo" className="z-btn z-btn--block z-btn--soft z-btn--lg">
                  Redeem a promo code
                </Link>
              </>
            )}
          </>
        )}
        <p className="center">
          <button type="button" className="link-btn" onClick={manual}>
            Type this one in instead
          </button>
          {' · '}
          <button type="button" className="link-btn" onClick={() => setLimitOpen(false)}>
            Not now
          </button>
        </p>
      </Sheet>
    </div>
  );
}
