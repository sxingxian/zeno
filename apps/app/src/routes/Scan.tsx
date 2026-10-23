import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { ErrorNote, FlowHeader, Sheet } from '../components/ui';
import { api } from '../lib/clients';
import { emptyReceipt, newDraft, useDraft } from '../lib/draft';
import { formatDate } from '../lib/format';
import { prepareReceiptImage } from '../lib/image';
import { useSession } from '../lib/session';
import { useTurnstile } from '../lib/turnstile';
import type { Quota, ScanResponse } from '../lib/types';

export function quotaText(q: Quota | null, tier: string | undefined): string {
  if (!q) return '';
  if (q.max == null) return 'Unlimited scans';
  const per = q.period === 'day' ? 'today' : q.period === 'week' ? 'this week' : 'this month';
  const who = tier === 'guest' ? 'guest scans' : 'scans';
  return `${q.remaining ?? 0} of ${q.max} ${who} left ${per}`;
}

export function Scan() {
  const { ready, session, me, isGuest } = useSession();
  const { start } = useDraft();
  const navigate = useNavigate();
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const { element, getToken } = useTurnstile(isGuest);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);

  useEffect(() => {
    if (!session) return;
    api
      .get<Quota>('/v1/scans/quota?platform=pwa')
      .then(setQuota)
      .catch(() => setQuota(null));
  }, [session]);

  if (ready && !session) return <Navigate to="/" replace />;

  const ownerName = me?.profile?.display_name?.split(' ')[0] || 'You';
  const outOfScans = quota?.remaining === 0;

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (outOfScans) {
      setLimitOpen(true);
      return;
    }
    setBusy(true);
    try {
      const image = await prepareReceiptImage(file);
      const form = new FormData();
      form.append('image', image, 'receipt.jpg');
      if (isGuest) form.append('turnstile', await getToken());
      const res = await api.upload<ScanResponse>('/v1/scans', form);
      setQuota(res.quota);
      start(newDraft(res.receipt, res.check, ownerName));
      navigate('/check');
    } catch (e) {
      if (e instanceof ApiRequestError) {
        if (e.code === 'scan_limit_reached') {
          setLimitOpen(true);
        } else setError(errorMessage(e.code));
      } else if (e instanceof Error && e.message === 'not_an_image') {
        setError(errorMessage('unsupported_image'));
      } else if (e instanceof Error && e.message === 'challenge_failed') {
        setError(errorMessage('challenge_failed'));
      } else {
        setError(errorMessage('network'));
      }
    } finally {
      setBusy(false);
      if (camera.current) camera.current.value = '';
      if (library.current) library.current.value = '';
    }
  }

  function manual() {
    start(newDraft(emptyReceipt(), undefined, ownerName));
    navigate('/check');
  }

  return (
    <div className="screen">
      <FlowHeader title="Scan a receipt" step={0} backTo="/history" />
      <main className="screen-main">
        {busy ? (
          <div className="reading" role="status" aria-live="polite">
            <div className="reading-paper z-paper">
              <span className="reading-line" />
              <span className="reading-line" />
              <span className="reading-line short" />
              <span className="reading-line" />
              <span className="reading-scanbar" />
            </div>
            <Monkey eyes="open" width={72} height={72} />
            <p className="z-display reading-title">Reading your receipt…</p>
            <p className="z-muted small">
              This takes a few seconds. The photo is deleted as soon as it’s read.
            </p>
          </div>
        ) : (
          <div className="z-stack scan-stack">
            <div className="scan-frame">
              <span className="corner tl" />
              <span className="corner tr" />
              <span className="corner bl" />
              <span className="corner br" />
              <Monkey eyes="open" width={88} height={88} />
              <p className="z-display scan-hint">Lay the receipt flat, in good light.</p>
              <p className="z-muted small">Long bill? Take it in one photo from a little further away.</p>
            </div>

            {quota && (
              <p className={`quota-pill ${outOfScans ? 'is-out' : ''}`}>
                {quotaText(quota, me?.tier)}
                {quota.max != null && (
                  <span> · resets {formatDate(quota.resetsOn, { day: 'numeric', month: 'short' })}</span>
                )}
              </p>
            )}

            <input
              ref={camera}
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

            {element}
            <ErrorNote message={error} />

            <button
              type="button"
              className="z-btn z-btn--block z-btn--lg"
              onClick={() => camera.current?.click()}
            >
              <Icon name="camera" /> Take a photo
            </button>
            <div className="two-col">
              <button type="button" className="z-btn z-btn--quiet" onClick={() => library.current?.click()}>
                <Icon name="photo" /> Photos
              </button>
              <button type="button" className="z-btn z-btn--quiet" onClick={manual}>
                <Icon name="pencil" /> Type it in
              </button>
            </div>
            <p className="z-muted small center">
              The photo is read, then deleted. Location data is removed first.
            </p>
          </div>
        )}
      </main>

      <Sheet
        open={limitOpen}
        onClose={() => setLimitOpen(false)}
        title={isGuest ? 'That was your last guest scan' : 'No scans left for now'}
      >
        <div className="z-stack">
          {isGuest ? (
            <>
              <p>
                Create a free account for more scans each month, and keep your bills safe if you change
                phones.
              </p>
              <Link to="/signin?next=/scan" className="z-btn z-btn--block">
                Create a free account
              </Link>
              <p className="z-muted small">Your guest bills move into your account when you sign up.</p>
            </>
          ) : (
            <>
              <p>
                New scans arrive on {formatDate(quota?.resetsOn, { day: 'numeric', month: 'short' })}. You can
                still open, edit and share every bill you’ve saved, or type a receipt in by hand.
              </p>
              {me?.tier !== 'paid' && (
                <Link to="/settings/plan" className="z-btn z-btn--block">
                  Get Plus
                </Link>
              )}
            </>
          )}
          <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={manual}>
            Type it in instead
          </button>
        </div>
      </Sheet>
    </div>
  );
}
