import { ApiRequestError } from '@zeno/ui';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { consentCurrent, useAdConfig, useConsent } from '../lib/ads';
import { inFlow } from '../lib/back';
import { api } from '../lib/clients';
import { formatDate } from '../lib/format';
import { rememberQuota, useManualEntry } from '../lib/quota';
import { showRewardedAd } from '../lib/rewarded';
import { useSession } from '../lib/session';
import type { Quota } from '../lib/types';
import { Icon } from './Icon';
import { Sheet } from './ui';

/**
 * Scans for watching an ad (Google rewarded ads). Guests and free accounts
 * choose to watch one; once Google says it was watched to the end, the API
 * adds the scans to this period's allowance. Numbers come from the admin
 * portal. Plus never sees this.
 */
export interface RewardOffer {
  available: boolean;
  reason: string | null;
  scans: number;
  leftToday: number;
  leftThisMonth: number;
}

const EVENT = 'zeno:reward-offer';
let cached: { offer: RewardOffer; at: number } | null = null;

/** The current offer, or null when ads for scans are off or don't apply (Plus). */
export function useRewardOffer(): [RewardOffer | null, () => void] {
  const cfg = useAdConfig();
  const { session, me, isGuest } = useSession();
  const eligible = !!cfg?.rewarded && !!session && (isGuest || (!!me && me.tier !== 'paid'));
  const [offer, setOffer] = useState<RewardOffer | null>(cached?.offer ?? null);

  const refresh = useCallback(() => {
    cached = null;
    window.dispatchEvent(new Event(EVENT));
  }, []);

  useEffect(() => {
    if (!eligible) {
      setOffer(null);
      return;
    }
    let alive = true;
    const load = () => {
      if (cached && Date.now() - cached.at < 60_000) {
        setOffer(cached.offer);
        return;
      }
      api
        .get<RewardOffer>('/v1/ads/reward')
        .then((o) => {
          cached = { offer: o, at: Date.now() };
          if (alive) setOffer(o);
        })
        .catch(() => alive && setOffer(null));
    };
    load();
    window.addEventListener(EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(EVENT, load);
    };
  }, [eligible]);

  return [eligible ? offer : null, refresh];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why there's no ad to watch right now, in plain words. */
function unavailableText(reason: string | null): string {
  if (reason === 'day') return 'You’ve used today’s ads for scans. More tomorrow.';
  if (reason === 'month') return 'You’ve used this month’s ads for scans.';
  if (reason === 'network') return 'Ads for scans are used up on this network today. Try again tomorrow.';
  return 'Ads for scans aren’t available right now.';
}

type Step = 'explain' | 'playing' | 'claiming' | 'earned' | 'closed' | 'unavailable' | 'error';

/** "Watch a short ad": the explanation, the ad itself (full screen, from Google), then the result. */
export function EarnScansSheet({
  open,
  onClose,
  offer,
  onEarned,
}: {
  open: boolean;
  onClose: () => void;
  offer: RewardOffer;
  onEarned?: (quota: Quota, scans: number) => void;
}) {
  const cfg = useAdConfig();
  const { session } = useSession();
  const [consent] = useConsent();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>('explain');
  const [earned, setEarned] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [, refresh] = useRewardOffer();

  useEffect(() => {
    if (open) {
      setStep('explain');
      setMessage(null);
    }
  }, [open]);

  async function watch() {
    setMessage(null);
    let start: { id: string; scans: number; adUnit: string; minSeconds: number };
    try {
      start = await api.post('/v1/ads/reward/start', {});
    } catch (e) {
      const reason = e instanceof ApiRequestError ? e.code.replace(/^reward_/, '') : null;
      setMessage(unavailableText(reason));
      setStep('unavailable');
      refresh();
      return;
    }
    const startedAt = Date.now();
    // The sheet steps aside: Google's ad is drawn over the whole page.
    setStep('playing');
    const personalised =
      !!cfg && consentCurrent(consent, session?.user.id, cfg.consentVersion) && !!consent?.personalised;
    const outcome = await showRewardedAd(start.adUnit, personalised);
    if (outcome === 'closed') {
      setStep('closed');
      return;
    }
    if (outcome === 'unavailable') {
      setMessage('There’s no ad to show right now. Please try again in a little while.');
      setStep('unavailable');
      return;
    }
    setStep('claiming');
    // The server only accepts a claim once the ad has been running a few seconds.
    const wait = start.minSeconds * 1000 - (Date.now() - startedAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await api.post<{ scans: number; quota: Quota }>('/v1/ads/reward/claim', { id: start.id });
      rememberQuota(res.quota);
      setEarned(res.scans);
      setStep('earned');
      refresh();
      onEarned?.(res.quota, res.scans);
    } catch (e) {
      const reason = e instanceof ApiRequestError ? e.code.replace(/^reward_/, '') : null;
      setMessage(
        reason === 'day' || reason === 'month' || reason === 'network'
          ? unavailableText(reason)
          : 'We couldn’t add the scans. Please try again.',
      );
      setStep('error');
      refresh();
    }
  }

  const title =
    step === 'earned'
      ? `${plural(earned, 'scan')} added`
      : step === 'closed'
        ? 'No scans this time'
        : step === 'unavailable' || step === 'error'
          ? 'No ad right now'
          : `${plural(offer.scans, 'scan')} for one short ad`;

  return (
    <Sheet open={open && step !== 'playing'} onClose={onClose} title={title}>
      {step === 'explain' && (
        <>
          <ul className="earn-points">
            <li>An ad from Google plays full screen, usually 15 to 30 seconds.</li>
            <li>Keep it on screen until it ends. Close it early and no scans are added.</li>
            <li>
              You can do this {plural(offer.leftThisMonth, 'more time')} this month
              {offer.leftToday < offer.leftThisMonth ? ` (${offer.leftToday} today)` : ''}. Plus has no ads.
            </li>
          </ul>
          <div className="btn-pair">
            <button type="button" className="z-btn z-btn--soft z-btn--lg z-btn--block" onClick={onClose}>
              Not now
            </button>
            <button type="button" className="z-btn z-btn--lg z-btn--block" onClick={() => void watch()}>
              Watch the ad
            </button>
          </div>
          <p className="z-muted tiny z-center">Ads follow your choices in Account › Ad choices.</p>
        </>
      )}
      {step === 'claiming' && (
        <p className="z-muted" role="status">
          Adding your scans…
        </p>
      )}
      {step === 'earned' && (
        <>
          <p className="z-note z-note--good" role="status">
            <Icon name="check" size={18} /> They’re yours until your allowance resets.
          </p>
          <div className="btn-pair">
            <button type="button" className="z-btn z-btn--soft z-btn--lg z-btn--block" onClick={onClose}>
              Done
            </button>
            <button
              type="button"
              className="z-btn z-btn--lg z-btn--block"
              onClick={() => {
                onClose();
                // From Check (out of scans) the scanner takes its place; from History it opens on top.
                navigate('/scan', { replace: inFlow(window.location.pathname) });
              }}
            >
              Scan a receipt
            </button>
          </div>
        </>
      )}
      {step === 'closed' && (
        <>
          <p>The ad was closed before the end, so no scans were added.</p>
          <div className="btn-pair">
            <button type="button" className="z-btn z-btn--soft z-btn--lg z-btn--block" onClick={onClose}>
              Not now
            </button>
            <button type="button" className="z-btn z-btn--lg z-btn--block" onClick={() => void watch()}>
              Try again
            </button>
          </div>
        </>
      )}
      {(step === 'unavailable' || step === 'error') && (
        <>
          <p>{message}</p>
          <button type="button" className="z-btn z-btn--soft z-btn--lg z-btn--block" onClick={onClose}>
            OK
          </button>
        </>
      )}
    </Sheet>
  );
}

/** The row under the allowance on History: "Need more scans? Watch a short ad". */
export function EarnScansRow({
  quota,
  onEarned,
  title,
}: {
  quota: Quota | null;
  onEarned: (q: Quota) => void;
  /** What the row says, when it stands on its own. Without it, only the button shows. */
  title?: string;
}) {
  const [offer] = useRewardOffer();
  const [open, setOpen] = useState(false);
  const can = !!offer && !!quota && quota.max != null && offer.available;
  const sheet = offer && (
    <EarnScansSheet open={open} onClose={() => setOpen(false)} offer={offer} onEarned={(q) => onEarned(q)} />
  );
  if (title == null)
    return can ? (
      <>
        <button type="button" className="pill-btn" onClick={() => setOpen(true)}>
          <Icon name="play" size={18} /> Watch an ad
        </button>
        {sheet}
      </>
    ) : null;
  return (
    <div className="tile">
      <span className="tile-text">
        <strong>{title}</strong>
        <span>
          {can
            ? `Watch a short ad for ${offer.scans} more`
            : offer && !offer.available && offer.reason === 'day'
              ? unavailableText(offer.reason)
              : 'You can always type a bill in'}
        </span>
      </span>
      {can && (
        <button type="button" className="pill-btn" onClick={() => setOpen(true)}>
          <Icon name="play" size={18} /> Watch
        </button>
      )}
      {sheet}
    </div>
  );
}

/** Tapping Scan with no scans left: watch an ad, get Plus (or an account), or type it in. */
export function OutOfScansSheet({
  open,
  onClose,
  quota,
}: {
  open: boolean;
  onClose: () => void;
  quota: Quota | null;
}) {
  const { isGuest, me } = useSession();
  // Plus already has the most scans there are: don't offer it again.
  const isPlus = !isGuest && me?.tier === 'paid';
  const [offer] = useRewardOffer();
  const manualEntry = useManualEntry();
  const [earning, setEarning] = useState(false);
  const per = quota?.period === 'day' ? 'today' : quota?.period === 'week' ? 'this week' : 'this month';

  if (earning && offer) {
    return (
      <EarnScansSheet
        open={open}
        onClose={() => {
          setEarning(false);
          onClose();
        }}
        offer={offer}
      />
    );
  }
  return (
    <Sheet open={open} onClose={onClose} title={`No scans left ${per}`}>
      <p className="z-muted">
        {quota?.resetsOn
          ? `Your scans come back on ${formatDate(quota.resetsOn, { day: 'numeric', month: 'short' })}. Until then:`
          : 'Until your scans come back:'}
      </p>
      <ul className="oos-options">
        {offer?.available && (
          <li>
            <button type="button" className="oos-option oos-option--main" onClick={() => setEarning(true)}>
              <span className="oos-icon" aria-hidden="true">
                <Icon name="play" size={22} />
              </span>
              <span className="oos-text">
                <strong>Watch a short ad</strong>
                <span>
                  {plural(offer.scans, 'more scan')} now · {plural(offer.leftThisMonth, 'ad')} left this month
                </span>
              </span>
            </button>
          </li>
        )}
        {!isPlus && (
          <li>
            <Link
              to={isGuest ? '/signup?next=/scan' : '/settings/plan'}
              className="oos-option"
              onClick={onClose}
            >
              <span className="oos-icon oos-icon--gold" aria-hidden="true">
                <Icon name={isGuest ? 'user' : 'star'} size={22} />
              </span>
              <span className="oos-text">
                <strong>{isGuest ? 'Create a free account' : 'Get Plus'}</strong>
                <span>
                  {isGuest ? 'More scans, and your bills on every device' : 'More scans and no ads'}
                </span>
              </span>
            </Link>
          </li>
        )}
        <li>
          <button
            type="button"
            className="oos-option"
            onClick={() => {
              onClose();
              manualEntry(quota);
            }}
          >
            <span className="oos-icon" aria-hidden="true">
              <Icon name="pencil" size={22} />
            </span>
            <span className="oos-text">
              <strong>Type it in</strong>
              <span>Split it the same way, no scan needed</span>
            </span>
          </button>
        </li>
      </ul>
      {offer &&
        !offer.available &&
        offer.reason &&
        offer.reason !== 'off' &&
        offer.reason !== 'unlimited' && <p className="z-muted tiny">{unavailableText(offer.reason)}</p>}
    </Sheet>
  );
}
