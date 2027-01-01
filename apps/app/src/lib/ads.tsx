import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { Sheet } from '../components/ui';
import { Way } from '../components/Way';
import { api } from './clients';
import { config } from './config';
import { useSession } from './session';

/**
 * Ads for free and guest users (Zyra's model). Settings come from the admin
 * portal: on/off, ads per app session, where they appear, and the ad network.
 * Google ads load only when the network is on AND the person allowed
 * personalised ads; otherwise the slot shows Zeno's own promotion. Plus and
 * Lifetime never see ads, and nothing is shown on sign-in or account pages.
 */
export type Placement = 'history' | 'share';

export interface AdConfig {
  enabled: boolean;
  perSession: number;
  placements: Placement[];
  network: boolean;
  client: string | null;
  slots: Partial<Record<Placement, string>>;
  consentVersion: number;
  /** Scans for watching a Google rewarded ad (Ad Manager). */
  rewarded?: boolean;
  rewardedAdUnit?: string | null;
}

let cached: AdConfig | null = null;
let pending: Promise<AdConfig | null> | null = null;
function loadConfig(): Promise<AdConfig | null> {
  pending ??= fetch(`${config.apiUrl}/v1/ads/config`, { credentials: 'omit', referrerPolicy: 'no-referrer' })
    .then((r) => (r.ok ? (r.json() as Promise<AdConfig>) : null))
    .then((c) => (cached = c))
    .catch(() => {
      pending = null;
      return null;
    });
  return pending;
}

export function useAdConfig(): AdConfig | null {
  const [cfg, setCfg] = useState<AdConfig | null>(cached);
  useEffect(() => {
    let alive = true;
    loadConfig().then((c) => alive && c && setCfg(c));
    return () => {
      alive = false;
    };
  }, []);
  return cfg;
}

// ---- The person's answer about ad cookies (per account, per browser; asked again after 60 days or a new version)

export interface ConsentChoice {
  userId: string;
  version: number;
  personalised: boolean;
  at: string;
}
const KEY = 'zeno-ad-consent';
const EVENT = 'zeno:ad-consent';
const CONSENT_DAYS = 60;

function readConsent(): ConsentChoice | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ConsentChoice) : null;
  } catch {
    return null;
  }
}
function writeConsent(c: ConsentChoice | null) {
  try {
    if (c) localStorage.setItem(KEY, JSON.stringify(c));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: applies to this visit only */
  }
  window.dispatchEvent(new Event(EVENT));
}
export function consentCurrent(
  c: ConsentChoice | null,
  userId: string | undefined,
  version: number,
): boolean {
  if (!c || !userId || c.userId !== userId || c.version < version) return false;
  const age = Date.now() - Date.parse(c.at);
  return Number.isFinite(age) && age < CONSENT_DAYS * 86_400_000;
}
export function useConsent(): [ConsentChoice | null, (c: ConsentChoice | null) => void] {
  const [choice, setChoice] = useState<ConsentChoice | null>(readConsent);
  useEffect(() => {
    const on = () => setChoice(readConsent());
    window.addEventListener(EVENT, on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener('storage', on);
    };
  }, []);
  return [choice, useCallback((c: ConsentChoice | null) => writeConsent(c), [])];
}

/** Free or guest: the people who see ads. */
export function useSeesAds(): boolean {
  const { me, session } = useSession();
  return !!session && !!me && me.tier !== 'paid';
}

// ---- Google AdSense (loaded once, only after consent to personalised ads)

declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}
let adsenseLoading: Promise<void> | null = null;
function loadAdSense(client: string): Promise<void> {
  if (adsenseLoading) return adsenseLoading;
  adsenseLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
    s.onload = () => resolve();
    s.onerror = () => {
      adsenseLoading = null;
      reject(new Error('ad_script_blocked'));
    };
    document.head.appendChild(s);
  });
  return adsenseLoading;
}

function AdSenseUnit({ client, slot, onFail }: { client: string; slot: string; onFail: () => void }) {
  const ins = useRef<HTMLModElement>(null);
  useEffect(() => {
    let cancelled = false;
    loadAdSense(client)
      .then(() => {
        if (cancelled || !ins.current || ins.current.dataset.adsbygoogleStatus) return;
        (window.adsbygoogle = window.adsbygoogle ?? []).push({});
      })
      .catch(onFail);
    return () => {
      cancelled = true;
    };
  }, [client, slot, onFail]);
  return (
    <ins
      ref={ins}
      className="adsbygoogle ad-unit"
      data-ad-client={client}
      data-ad-slot={slot}
      data-ad-format="auto"
      data-full-width-responsive="true"
    />
  );
}

function HouseAd() {
  const { signedIn } = useSession();
  return (
    <div className="house-ad">
      <span className="house-ad-icon" aria-hidden="true">
        <Icon name={signedIn ? 'receipt' : 'user'} size={20} />
      </span>
      <span className="house-ad-text">
        <strong>{signedIn ? 'Zeno Plus' : 'Keep your bills'}</strong>
        <span>
          {signedIn
            ? 'More scans, history kept longer, the desktop app. No ads.'
            : 'Create a free account so your bills follow you to any phone.'}
        </span>
      </span>
      <Link
        to={signedIn ? '/settings/plan' : '/signup?next=/home'}
        className="z-btn z-btn--sm house-ad-cta"
      >
        {signedIn ? 'See plans' : 'Sign up'}
      </Link>
    </div>
  );
}

const SESSION_KEY = 'zeno-ads-shown';
function shownSoFar(): number {
  try {
    return Number(sessionStorage.getItem(SESSION_KEY) ?? '0') || 0;
  } catch {
    return 0;
  }
}

/** One sponsored card. Counts towards the per-session cap once it has been shown. */
export function AdSlot({ placement }: { placement: Placement }) {
  const cfg = useAdConfig();
  const sees = useSeesAds();
  const { session } = useSession();
  const [consent] = useConsent();
  const [failed, setFailed] = useState(false);
  const recorded = useRef(false);
  const [allowed] = useState(() => shownSoFar());
  const visible =
    !!cfg &&
    sees &&
    cfg.enabled &&
    cfg.placements.includes(placement) &&
    (recorded.current || allowed < cfg.perSession);

  useEffect(() => {
    if (!visible || recorded.current) return;
    recorded.current = true;
    try {
      sessionStorage.setItem(SESSION_KEY, String(shownSoFar() + 1));
    } catch {
      /* ignore */
    }
    void api.post('/v1/ads/impression', { placement }).catch(() => undefined);
  }, [visible, placement]);

  const onFail = useCallback(() => setFailed(true), []);
  if (!visible || !cfg) return null;
  const slot = cfg.slots[placement];
  const network =
    !failed &&
    cfg.network &&
    !!cfg.client &&
    !!slot &&
    consentCurrent(consent, session?.user.id, cfg.consentVersion) &&
    !!consent?.personalised;

  return (
    <aside className="ad-card" aria-label="Sponsored">
      <p className="ad-label">Sponsored</p>
      {network ? <AdSenseUnit client={cfg.client!} slot={slot!} onFail={onFail} /> : <HouseAd />}
    </aside>
  );
}

/**
 * Asks free and guest users about ad cookies before any ad network code loads
 * (PDPA notice and consent; GDPR-style opt-in). Only while the ad network is
 * on. "Only necessary" means no Google code at all: Zeno's own promotion shows.
 */
export function ConsentBanner() {
  const cfg = useAdConfig();
  const sees = useSeesAds();
  const { session } = useSession();
  const [choice, setChoice] = useConsent();
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const userId = session?.user.id;
  if (!cfg?.enabled || !cfg.network || !sees || !userId || consentCurrent(choice, userId, cfg.consentVersion))
    return null;

  async function decide(personalised: boolean) {
    if (!cfg || !userId) return;
    setBusy(true);
    await api.post('/v1/ads/consent', { version: cfg.consentVersion, personalised }).catch(() => undefined);
    setChoice({ userId, version: cfg.consentVersion, personalised, at: new Date().toISOString() });
    setBusy(false);
  }

  return (
    <div className="consent-banner" role="dialog" aria-modal="false" aria-labelledby="consent-title">
      <h2 id="consent-title" className="h2">
        Your choice about ads
      </h2>
      <p className="z-muted small">
        The free plan shows a small ad. If you allow it, Google uses cookies to pick ads that suit you. Your
        receipts and bills are never shared with advertisers.{' '}
        <a href={`${config.siteUrl}/privacy#ads`} target="_blank" rel="noopener noreferrer">
          Privacy policy
        </a>
      </p>
      <label className="consent-adult">
        <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} />
        I’m 18 or older
      </label>
      <div className="two-col">
        <button
          type="button"
          className="z-btn z-btn--soft"
          disabled={busy}
          onClick={() => void decide(false)}
        >
          Only necessary
        </button>
        <button
          type="button"
          className="z-btn z-btn--soft"
          disabled={busy || !adult}
          onClick={() => void decide(true)}
        >
          Allow
        </button>
      </div>
      <p className="z-muted tiny">Change it any time in Account. Plus has no ads.</p>
    </div>
  );
}

/** Review or withdraw the choice (withdrawing is as easy as giving it). */
export function AdChoices() {
  const cfg = useAdConfig();
  const sees = useSeesAds();
  const { session } = useSession();
  const [choice, setChoice] = useConsent();
  const [open, setOpen] = useState(false);
  if (!cfg?.enabled || !cfg.network || !sees) return null;
  const current = consentCurrent(choice, session?.user.id, cfg.consentVersion) ? choice : null;
  const now = current
    ? current.personalised
      ? 'Ads chosen for you, on this device'
      : 'Only necessary cookies on this device'
    : 'Not chosen on this device yet';
  return (
    <>
      <Way icon="shield" title="Ad choices" sub={now} onClick={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)} title="Ad choices">
        <p className="z-muted">{now}. Your receipts and bills are never shared with advertisers.</p>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            onClick={() => {
              setChoice(null);
              setOpen(false);
            }}
          >
            Choose again
          </button>
          {current?.personalised && (
            <button
              type="button"
              className="z-btn z-btn--block"
              onClick={async () => {
                await api
                  .post('/v1/ads/consent', { version: current.version, personalised: false })
                  .catch(() => undefined);
                setChoice({ ...current, personalised: false, at: new Date().toISOString() });
                setOpen(false);
                // Ad code already loaded on this page can't be unloaded; a reload makes sure it's gone.
                if (window.adsbygoogle) window.location.reload();
              }}
            >
              Only necessary
            </button>
          )}
        </div>
      </Sheet>
    </>
  );
}
