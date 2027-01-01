import { LEGAL_PATH, LEGAL_TITLE, type LegalDoc } from '@zeno/core';
import { ApiRequestError, AuthScreen, errorMessage, Monkey } from '@zeno/ui';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router';
import { ErrorNote, Sheet } from '../components/ui';
import { Way } from '../components/Way';
import { api } from './clients';
import { config } from './config';
import { downloadBlob } from './format';
import { useSession } from './session';

export interface LegalNotice {
  id: string;
  doc: LegalDoc;
  version: string;
  effectiveAt: string;
  summary: string[];
  requireAcceptance?: boolean;
}
export interface LegalPending {
  notices: LegalNotice[];
  acceptRequired: LegalNotice[];
}

const SEEN_KEY = 'zeno.legal.seen';
const apiError = (e: unknown) => errorMessage(e instanceof ApiRequestError ? e.code : 'network');
const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-SG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Singapore',
  });
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-SG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Singapore',
  });
const pageUrl = (n: LegalNotice, changes = false) =>
  `${config.siteUrl}${LEGAL_PATH[n.doc]}/v/${n.version}${changes ? '/changes' : ''}`;
const platform = () => (window.matchMedia('(min-width: 1024px)').matches ? 'desktop' : 'pwa');

function readSeen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-20) : [];
  } catch {
    return [];
  }
}
function markSeenLocally(ids: string[]) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...readSeen(), ...ids])].slice(-20)));
  } catch {
    /* private mode: shown again next time, which is fine */
  }
}

/** Screens where a notice would get in the way (camera, editing a bill, signing in). */
const BUSY = /^\/(scan|check|split|share|signin|signup|auth|invite)(\/|$)/;

/**
 * "Our terms are changing": shown once per important change, over whatever
 * screen is open (never in the middle of scanning or splitting). Account
 * holders' answers are recorded; guests' are remembered on this device.
 */
export function LegalNotices() {
  const { me, session, signedIn, refreshMe } = useSession();
  const { pathname } = useLocation();
  const [guestNotices, setGuestNotices] = useState<LegalNotice[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guest = !!session?.user.is_anonymous;

  useEffect(() => {
    if (!guest) return;
    let live = true;
    api
      .get<{ notices: LegalNotice[] }>('/v1/public/legal/notices')
      .then((r) => live && setGuestNotices(r.notices.filter((n) => !readSeen().includes(n.id))))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [guest]);

  const notices = useMemo(() => {
    const list = signedIn ? (me?.legal?.notices ?? []) : guest ? guestNotices : [];
    return list.filter((n) => !dismissed.includes(n.id));
  }, [signedIn, guest, me?.legal?.notices, guestNotices, dismissed]);
  const askAccept = signedIn && notices.some((n) => n.requireAcceptance && n.doc === 'terms');
  const open = notices.length > 0 && !BUSY.test(pathname);
  if (!open) return null;

  const both = notices.length > 1;
  const first = notices[0]!;
  const sameDay = notices.every((n) => shortDate(n.effectiveAt) === shortDate(first.effectiveAt));
  const title = both
    ? 'Our terms and privacy policy are changing'
    : first.doc === 'terms'
      ? 'Our terms are changing'
      : 'Our privacy policy is changing';
  const started = Date.parse(first.effectiveAt) <= Date.now();

  async function answer(action: 'seen' | 'accepted') {
    setBusy(true);
    setError(null);
    const ids = notices.map((n) => n.id);
    try {
      if (signedIn) {
        for (const n of notices) {
          await api.post(`/v1/me/legal/${n.id}`, {
            action: action === 'accepted' && n.doc === 'terms' ? 'accepted' : 'seen',
            platform: platform(),
          });
        }
        await refreshMe();
      } else {
        markSeenLocally(ids);
      }
      setDismissed((d) => [...d, ...ids]);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }

  const from = sameDay ? `${started ? 'Since' : 'From'} ${longDate(first.effectiveAt)}` : null;
  return (
    <Sheet open onClose={() => (busy ? undefined : answer('seen'))} title={title}>
      <p className="z-muted">{from ? `${from}. In short:` : 'In short:'}</p>
      {notices.map((n) => (
        <section key={n.id} className="legal-points" aria-label={LEGAL_TITLE[n.doc]}>
          {(both || !sameDay) && (
            <h3>
              {LEGAL_TITLE[n.doc]}
              {!sameDay && `, from ${shortDate(n.effectiveAt)}`}
            </h3>
          )}
          <ul>
            {n.summary.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <a href={pageUrl(n, true)} target="_blank" rel="noopener noreferrer">
            Read it all
          </a>
        </section>
      ))}
      <ErrorNote message={error} />
      {askAccept ? (
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            disabled={busy}
            onClick={() => answer('seen')}
          >
            Later
          </button>
          <button
            type="button"
            className="z-btn z-btn--block"
            disabled={busy}
            onClick={() => answer('accepted')}
          >
            Accept the new terms
          </button>
        </div>
      ) : (
        <button type="button" className="z-btn z-btn--block" disabled={busy} onClick={() => answer('seen')}>
          Got it
        </button>
      )}
      <p className="z-muted small">
        {askAccept
          ? `You’ll be asked to accept them from ${longDate(notices.find((n) => n.requireAcceptance)!.effectiveAt)}.`
          : `If you keep using Zeno ${started ? 'now' : `from ${longDate(first.effectiveAt)}`}, the new version applies.`}{' '}
        {signedIn
          ? 'If you’d rather not carry on, you can download your data or delete your account in Your data.'
          : 'Guests’ bills stay on this phone.'}
      </p>
    </Sheet>
  );
}

/**
 * The terms changed and the owner asked everyone to accept them: shown instead
 * of the app until they do. Anyone who doesn't agree can take their data or
 * delete their account from here.
 */
export function AcceptTerms({ pending }: { pending: LegalNotice[] }) {
  const { refreshMe, signOut, me } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState('');
  const terms = pending.find((n) => n.doc === 'terms') ?? pending[0]!;

  async function accept(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      for (const n of pending)
        await api.post(`/v1/me/legal/${n.id}`, { action: 'accepted', platform: platform() });
      await refreshMe();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen auth-page">
      <AuthScreen
        art={<Monkey width={200} height={200} />}
        onSubmit={accept}
        actions={
          <>
            <button className="z-btn z-btn--block" aria-busy={busy} disabled={busy}>
              {busy ? 'Saving…' : 'Accept and continue'}
            </button>
            <div className="two-col">
              <a
                className="z-btn z-btn--ghost"
                href={pageUrl(terms)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Read it all
              </a>
              <button type="button" className="z-btn z-btn--ghost" onClick={() => setLeaving(true)}>
                I don’t accept
              </button>
            </div>
          </>
        }
      >
        <h1 className="page-lead">Our terms have changed</h1>
        <p className="z-muted">
          In effect since {longDate(terms.effectiveAt)}. Your bills, friends and plan are all still here.
        </p>
        <section className="legal-points" aria-label="What’s changed">
          <h3>What’s changed</h3>
          <ul>
            {pending
              .flatMap((n) => n.summary)
              .map((s) => (
                <li key={s}>{s}</li>
              ))}
          </ul>
        </section>
        <ErrorNote message={error} />
      </AuthScreen>

      <Sheet open={leaving} onClose={() => setLeaving(false)} title="Before you go">
        <p className="z-muted">
          You can take your bills with you, or close your account. A Plus subscription paid on the web is
          cancelled when the account is deleted.
        </p>
        <ul className="ways">
          <Way
            icon="download"
            title="Download my data"
            onClick={async () => {
              setError(null);
              try {
                downloadBlob(await api.download('/v1/me/export'), 'zeno-export.json');
              } catch (err) {
                setLeaving(false);
                setError(apiError(err));
              }
            }}
          />
          <Way
            icon="logout"
            title="Sign out"
            sub={`Signed in as ${me?.profile?.display_name || me?.email || 'you'}`}
            onClick={() => void signOut()}
          />
          <Way
            icon="trash"
            title="Delete my account"
            danger
            onClick={() => {
              setLeaving(false);
              setDeleting(true);
            }}
          />
        </ul>
      </Sheet>

      <Sheet open={deleting} onClose={() => setDeleting(false)} title="Delete your account?">
        <form
          className="z-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await api.del('/v1/me', { confirm: 'DELETE' });
              await signOut();
            } catch (err) {
              setDeleting(false);
              setError(apiError(err));
            }
          }}
        >
          <p>
            This deletes your account and the bills you own, and can’t be undone. Bills other people added you
            to stay with them, with you by name only.
          </p>
          <label className="z-field">
            Type DELETE to confirm
            <input
              className="z-input"
              autoCapitalize="characters"
              autoComplete="off"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value.toUpperCase())}
            />
          </label>
          <div className="btn-pair">
            <button className="z-btn z-btn--block z-btn--ghost warn-ink" disabled={confirm !== 'DELETE'}>
              Delete it for good
            </button>
            <button type="button" className="z-btn z-btn--block" onClick={() => setDeleting(false)}>
              Keep my account
            </button>
          </div>
        </form>
      </Sheet>
    </div>
  );
}
