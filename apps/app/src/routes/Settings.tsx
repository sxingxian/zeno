import {
  ApiRequestError,
  MIN_PASSWORD,
  Monkey,
  errorMessage,
  mfaState,
  type ThemePreference,
} from '@zeno/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { EarnScansRow } from '../components/EarnScans';
import { Icon } from '../components/Icon';
import { Way } from '../components/Way';
import { CodeBoxes, rememberAuthenticator } from '@zeno/ui';
import { Avatar, ErrorNote, Sheet, SubHeader, SwitchRow } from '../components/ui';
import {
  APP_ICONS,
  applyAppIcon,
  isAppIcon,
  nightVersion,
  readLocalIcon,
  readNightIcon,
  saveLocalIcon,
  saveNightIcon,
  type AppIconId,
} from '../lib/icon';
import { api, supabase } from '../lib/clients';
import { config } from '../lib/config';
import { downloadBlob, formatDate, formatDateTime, maskEmail, titleCaseInput } from '../lib/format';
import { priceLabel, usePublicPlans } from '../lib/plans';
import { knownQuota, loadQuota } from '../lib/quota';
import { useSession } from '../lib/session';
import type { Quota } from '../lib/types';
import { nikoAsked, showNiko } from '../lib/superior-niko';
import { useShowCurrency } from '../lib/prefs';
import { prepareAvatar } from '../lib/image';
import { AdChoices } from '../lib/ads';
import { PlusBadge } from '../components/PlusBadge';
import { cleanUsernameInput, UsernameHelp, useUsernameCheck } from './ChooseUsername';
import { clearLocalBills, listLocalBills } from '../lib/guest-store';
import { IphoneSteps, useInstall } from '../components/InstallHint';
import { useDraft } from '../lib/draft';
import { priceTaxNote, useCountry, useTaxName } from '../lib/tax';

function apiError(e: unknown): string {
  return errorMessage(e instanceof ApiRequestError ? e.code : 'network');
}

/** Only ever send people to Stripe's own pages. */
function safeStripeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' &&
      (u.hostname === 'checkout.stripe.com' || u.hostname === 'billing.stripe.com')
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

/** What's left of this month's scans, and the two ways to more. */
function ScansLeft() {
  const [quota, setQuota] = useState<Quota | null>(knownQuota);
  useEffect(() => {
    void loadQuota().then((q) => q && setQuota(q));
  }, []);
  const { remaining, max } = quota ?? {};
  // No limit set means nothing to count.
  if (!quota || max == null || remaining == null) return null;
  return (
    <section className="boxed scans-card" aria-label="Scans left">
      <div className="h2-row">
        <h2 className="h2">
          {remaining === 0 ? 'No' : remaining} {remaining === 1 ? 'scan' : 'scans'} left
        </h2>
        <span className="z-muted small">
          {max} a {quota.period === 'day' ? 'day' : 'month'}
        </span>
      </div>
      {max <= 20 && (
        <span className="scan-dots" aria-hidden="true">
          {Array.from({ length: max }, (_, i) => (
            <span key={i} className={i < remaining ? 'is-left' : undefined} />
          ))}
        </span>
      )}
      <div className="pill-pair">
        <EarnScansRow quota={quota} onEarned={setQuota} />
        <Link to="/settings/plan" className="pill-btn is-on">
          See Plus
        </Link>
      </div>
    </section>
  );
}

export function SettingsHome() {
  const { ready, session, signedIn, me, signOut } = useSession();
  const { clear: clearDraft } = useDraft();
  const [endGuestCount, setEndGuest] = useState<number | null>(null);
  const install = useInstall();
  const [ending, setEnding] = useState(false);
  const [howTo, setHowTo] = useState(false);
  async function endGuest() {
    setEnding(true);
    try {
      await clearLocalBills();
    } catch {
      /* storage blocked: nothing kept anyway */
    }
    clearDraft();
    await signOut();
    setEndGuest(null);
    navigate('/', { replace: true });
  }
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  // "End guest session" elsewhere lands here: same warning as the button below.
  useEffect(() => {
    if (params.get('end') !== '1' || signedIn || !session) return;
    setParams({}, { replace: true });
    listLocalBills()
      .then((b) => (b.length > 0 ? setEndGuest(b.length) : endGuest()))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, signedIn, session]);
  if (ready && !session) return <Navigate to="/" replace />;

  const plan = me?.tier === 'paid' ? (me.entitlement?.lifetime ? 'Lifetime Plus' : 'Plus') : 'Free plan';
  const name = me?.profile?.display_name ?? 'Your account';
  const leave = async () => {
    if (signedIn) {
      await signOut();
      navigate('/', { replace: true });
      return;
    }
    // Guests: warn first when there are bills on this phone, because they'll be deleted.
    const n = (await listLocalBills()).length;
    if (n > 0) setEndGuest(n);
    else await endGuest();
  };
  return (
    <div className="screen">
      <header className="flow-header">
        <div className="head-row">
          <Link to="/home" className="z-icon-btn" aria-label="Back">
            <Icon name="back" size={21} />
          </Link>
          {session && (
            <button type="button" className="pill-btn on-top" disabled={ending} onClick={() => void leave()}>
              {signedIn ? 'Sign out' : ending ? 'Ending…' : 'End guest session'}
            </button>
          )}
        </div>
        <div className="who">
          {signedIn ? (
            <Avatar name={name} colourIndex={0} size={76} src={me?.profile?.avatar_url} />
          ) : (
            <Monkey width={76} height={76} />
          )}
          <div>
            <h1>{signedIn ? name : 'Guest'}</h1>
            <p>
              {signedIn
                ? `${me?.profile?.username ? `@${me.profile.username}` : maskEmail(me?.email)}, ${plan}`
                : 'Your bills stay on this phone.'}
            </p>
          </div>
          {me?.tier === 'paid' && (
            <Link to="/settings/plan" className="account-badge" aria-label="Your plan">
              <PlusBadge size={56} lifetime={!!me.entitlement?.lifetime} />
            </Link>
          )}
        </div>
      </header>
      <main className="screen-main">
        {session && me?.tier !== 'paid' && <ScansLeft />}
        {!signedIn && (
          <Link to="/signup?next=/settings" className="z-btn z-btn--block">
            Create a free account
          </Link>
        )}
        <ul className="ways">
          {signedIn && (
            <Way to="/settings/profile" icon="user" title="Profile" sub="Name, username and photo" />
          )}
          <Way to="/settings/appearance" icon="sun" title="Appearance" sub="Light or dark, and app icon" />
          {signedIn && (
            <Way
              to="/settings/security"
              icon="shield"
              title="Security"
              sub="Sign-in codes and authenticator"
            />
          )}
          {signedIn && me?.tier === 'paid' && (
            <Way
              to="/settings/plan"
              icon="star"
              title={plan}
              sub={
                me.entitlement?.lifetime
                  ? 'Yours for good'
                  : me.entitlement?.status === 'past_due'
                    ? 'Payment due'
                    : 'Billing and promo code'
              }
            />
          )}
          {signedIn && (
            <Way
              to="/settings/data"
              icon="key"
              title="Your data and privacy"
              sub="Download, ad choices, delete"
            />
          )}
          {!signedIn && <AdChoices />}
          {install.mode !== 'none' && (
            <Way
              icon="download"
              title="Install Zeno"
              sub="Open it from your home screen"
              onClick={() => (install.mode === 'prompt' ? void install.install() : setHowTo(true))}
            />
          )}
        </ul>
        <p className="two-links">
          <a href={`${config.siteUrl}/privacy`} rel="noopener">
            Privacy policy
          </a>
          <a href={`${config.siteUrl}/terms`} rel="noopener">
            Terms
          </a>
        </p>
      </main>
      <IphoneSteps open={howTo} onClose={() => setHowTo(false)} />
      <Sheet
        open={endGuestCount != null}
        onClose={() => setEndGuest(null)}
        title={endGuestCount === 1 ? 'Delete your bill?' : `Delete your ${endGuestCount} bills?`}
      >
        <p className="z-muted">
          {endGuestCount === 1 ? 'It’s' : 'They’re'} only on this phone. Create a free account first and{' '}
          {endGuestCount === 1 ? 'it moves' : 'they move'} into it.
        </p>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            disabled={ending}
            onClick={() => void endGuest()}
          >
            {ending ? 'Deleting…' : 'Delete and end'}
          </button>
          <Link to="/signup?next=/home" className="z-btn z-btn--block">
            Create an account
          </Link>
        </div>
      </Sheet>
    </div>
  );
}

export function ProfileSettings() {
  const { me, refreshMe, signedIn } = useSession();
  const current = me?.profile?.username ?? null;
  const [name, setName] = useState(me?.profile?.display_name ?? '');
  const [username, setUsername] = useState(current ?? '');
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useUsernameCheck(username, current);
  // Opened before the profile finished loading: fill the fields once it arrives.
  useEffect(() => {
    if (touched) return;
    setName(me?.profile?.display_name ?? '');
    setUsername(me?.profile?.username ?? '');
  }, [me?.profile?.display_name, me?.profile?.username, touched]);
  if (!signedIn) return <Navigate to="/settings" replace />;
  const usernameChanged = check.username !== (current ?? '');
  const canSave = !!name.trim() && check.valid && (!usernameChanged || check.state === 'available');
  return (
    <div className="screen">
      <SubHeader title="Profile" />
      <main className="screen-main">
        <ProfilePhoto />
        <form
          className="z-stack fill-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!canSave) return;
            setError(null);
            setBusy(true);
            try {
              await api.patch('/v1/me', {
                displayName: name.trim(),
                ...(usernameChanged ? { username: check.username } : {}),
              });
              await refreshMe();
              setSaved(true);
              setTouched(false);
            } catch (err) {
              setError(apiError(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="z-field" htmlFor="display-name">
            Name
            <input
              id="display-name"
              className="z-input"
              maxLength={60}
              value={name}
              autoCapitalize="words"
              onChange={(e) => {
                setTouched(true);
                setSaved(false);
                titleCaseInput(e, setName);
              }}
              autoComplete="name"
            />
            <span className="z-help">Shown on bills you share.</span>
          </label>
          <label className="z-field" htmlFor="profile-username">
            Username
            <span className="at-input">
              <span aria-hidden="true">@</span>
              <input
                id="profile-username"
                className="z-input"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="username"
                maxLength={20}
                value={username}
                onChange={(e) => {
                  setTouched(true);
                  setSaved(false);
                  setUsername(cleanUsernameInput(e.target.value));
                }}
              />
            </span>
            {usernameChanged ? (
              <UsernameHelp valid={check.valid} state={check.state} username={check.username} />
            ) : (
              <span className="z-help">Friends add you with @{current}.</span>
            )}
          </label>
          <ErrorNote message={error} />
          <span className="grow" />
          <button className="z-btn z-btn--block" disabled={!canSave || busy} aria-busy={busy}>
            {busy ? 'Saving…' : saved ? 'Saved' : 'Save'}
          </button>
        </form>
      </main>
    </div>
  );
}

/** Profile picture: chosen from the library or camera, cropped and shrunk on the phone. */
function ProfilePhoto() {
  const { me, refreshMe } = useSession();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const url = preview ?? me?.profile?.avatar_url ?? null;
  const name = me?.profile?.display_name ?? me?.email ?? 'Z';

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  async function choose(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy('upload');
    try {
      const blob = await prepareAvatar(file);
      setPreview(URL.createObjectURL(blob));
      await api.putFile('/v1/me/avatar', blob);
      await refreshMe();
    } catch (err) {
      setPreview(null);
      setError(
        err instanceof ApiRequestError
          ? apiError(err)
          : 'That photo couldn’t be used. Try a different JPEG or PNG photo.',
      );
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  }

  async function remove() {
    setConfirmRemove(false);
    setError(null);
    setBusy('remove');
    try {
      await api.del('/v1/me/avatar');
      setPreview(null);
      await refreshMe();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="photo-row" aria-label="Your photo">
      <div className="profile-photo-pic" aria-busy={busy != null}>
        <Avatar name={name} colourIndex={0} size={96} src={url} />
        {busy && (
          <span className="profile-photo-busy" aria-hidden="true">
            <span className="z-spinner z-spinner--sm" />
          </span>
        )}
      </div>
      <div className="photo-text">
        <div className="head-side">
          <button
            type="button"
            className="pill-btn"
            disabled={busy != null}
            onClick={() => input.current?.click()}
          >
            <Icon name="camera" size={18} /> {busy === 'upload' ? 'Adding…' : url ? 'Change' : 'Add a photo'}
          </button>
          {me?.profile?.avatar_url && (
            <button
              type="button"
              className="pill-btn"
              disabled={busy != null}
              onClick={() => setConfirmRemove(true)}
            >
              {busy === 'remove' ? 'Removing…' : 'Remove'}
            </button>
          )}
        </div>
        <p className="z-muted small">Seen only by people you split with.</p>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          className="z-sr"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => choose(e.target.files?.[0])}
        />
        <ErrorNote message={error} />
      </div>
      <Sheet open={confirmRemove} onClose={() => setConfirmRemove(false)} title="Remove your photo?">
        <p className="z-muted">People will see your initial instead.</p>
        <div className="btn-pair">
          <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={remove}>
            Remove it
          </button>
          <button type="button" className="z-btn z-btn--block" onClick={() => setConfirmRemove(false)}>
            Keep it
          </button>
        </div>
      </Sheet>
    </section>
  );
}

const LIGHT_ICONS: AppIconId[] = ['peek', 'onsen', 'receipt', 'nap', 'coin', 'halves'];
const DARK_ICONS: AppIconId[] = ['nightPeek', 'nightReceipt', 'moon', 'dusk'];

export function AppearanceSettings() {
  const { theme, setTheme, me, signedIn, refreshMe } = useSession();
  const saved = me?.profile?.app_icon;
  const [icon, setIcon] = useState<AppIconId>(isAppIcon(saved) ? saved : readLocalIcon());
  const [night, setNight] = useState(readNightIcon());
  const [error, setError] = useState<string | null>(null);

  async function chooseIcon(id: AppIconId) {
    setIcon(id);
    saveLocalIcon(id);
    applyAppIcon(id, theme);
    if (signedIn) {
      try {
        await api.patch('/v1/me', { appIcon: id });
        await refreshMe();
      } catch (e) {
        setError(apiError(e));
      }
    }
  }

  function toggleNight() {
    const next = !night;
    setNight(next);
    saveNightIcon(next);
    applyAppIcon(icon, theme);
  }

  const modes: { id: ThemePreference; label: string }[] = [
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
    { id: 'system', label: 'Automatic' },
  ];
  const icons = (ids: AppIconId[], label: string) => (
    <ul className="plain-list icon-grid" role="radiogroup" aria-label={label}>
      {ids.map((id) => (
        <li key={id}>
          <button
            type="button"
            role="radio"
            aria-checked={icon === id}
            className="icon-pick"
            onClick={() => void chooseIcon(id)}
          >
            <img src={`/icons/app-${id}.png`} alt="" width={58} height={58} loading="lazy" />
            <span>{APP_ICONS[id]}</span>
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="screen">
      <SubHeader title="Appearance" />
      <main className="screen-main">
        <div className="z-seg seg-ink" role="group" aria-label="Light or dark">
          {modes.map((m) => (
            <button key={m.id} type="button" aria-pressed={theme === m.id} onClick={() => setTheme(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        <h2 className="h2">App icon</h2>
        {icons(LIGHT_ICONS, 'App icon')}
        <SwitchRow
          label="Night icon in dark mode"
          sub={nightVersion(icon) ? undefined : `${APP_ICONS[icon]} has no night version.`}
          on={night}
          onChange={toggleNight}
        />
        {icons(DARK_ICONS, 'Night icon')}
        <ErrorNote message={error} />
        <p className="z-muted small">
          To change the icon on your home screen, remove Zeno and add it again. Sign in first, so your bills
          are kept.
        </p>
      </main>
    </div>
  );
}

export function SecuritySettings() {
  const { me, signedIn } = useSession();
  const [state, setState] = useState<{ enrolled: boolean; factorId: string | null } | null>(null);
  const [enroll, setEnroll] = useState<{ factorId: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [pw, setPw] = useState(false);
  const [outAll, setOutAll] = useState(false);
  const [copied, setCopied] = useState(false);

  async function refresh() {
    const s = await mfaState(supabase);
    setState({ enrolled: s.enrolled, factorId: s.factorId });
  }
  useEffect(() => {
    refresh().catch(() => setState({ enrolled: false, factorId: null }));
  }, []);

  if (!signedIn) return <Navigate to="/settings" replace />;

  async function start() {
    setError(null);
    setBusy(true);
    try {
      // Clear any half-finished setup first (unverified factors).
      const { data: list } = await supabase.auth.mfa.listFactors();
      for (const f of list?.all ?? []) {
        if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error: err } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `Zeno ${new Date().toISOString().slice(0, 10)}`,
        issuer: 'Zeno',
      });
      if (err || !data) throw err ?? new Error('enroll_failed');
      setEnroll({ factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
      setCode('');
      setCopied(false);
      setDone(null);
    } catch {
      setError('Could not start setup. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!enroll || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId: enroll.factorId, code });
      if (err) throw err;
      setEnroll(null);
      await rememberAuthenticator(me?.email, true);
      setDone(
        'Authenticator app is on. Next time, sign in with its code instead of an email code. Password sign-in asks for it too.',
      );
      await refresh();
    } catch {
      setError('That code didn’t work. Use the newest code in your app.');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    if (!state?.factorId) return;
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.mfa.unenroll({ factorId: state.factorId });
      if (err) throw err;
      await supabase.auth.refreshSession();
      setConfirmOff(false);
      await rememberAuthenticator(me?.email, false);
      setDone('Authenticator app is off. Sign-in uses an email code again.');
      await refresh();
    } catch {
      setError('Could not turn it off. Sign in again with your authenticator code, then try again.');
    } finally {
      setBusy(false);
    }
  }

  if (enroll)
    return (
      <div className="screen">
        <SubHeader title="Add Zeno to your authenticator" onBack={() => setEnroll(null)} />
        <main className="screen-main">
          <form className="z-stack fill-form" onSubmit={verify}>
            <div className="enroll-top">
              <img
                className="qr"
                src={enroll.qr}
                alt="QR code to add Zeno to your authenticator app"
                width={148}
                height={148}
              />
              <div className="z-stack">
                <p className="strong">1. Scan this with the app</p>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() =>
                    navigator.clipboard?.writeText(enroll.secret).then(
                      () => setCopied(true),
                      () => undefined,
                    )
                  }
                >
                  {copied ? 'Copied' : 'Copy the key'}
                </button>
              </div>
            </div>
            <p className="z-muted small">
              Or type this key:{' '}
              <code className="z-mono secret">{enroll.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            </p>
            <CodeBoxes
              id="enroll-code"
              label="2. Type the 6-digit code it shows"
              value={code}
              onChange={setCode}
              autoFocus={false}
            />
            <p className="z-muted small">
              Add Zeno on a second device too, in case you lose this phone. If you do, Zeno support can reset
              it after checking it’s you.
            </p>
            <ErrorNote message={error} />
            <span className="grow" />
            <button className="z-btn z-btn--block" disabled={busy || code.length !== 6}>
              Turn it on
            </button>
            <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={() => setEnroll(null)}>
              Not now
            </button>
          </form>
        </main>
      </div>
    );

  return (
    <div className="screen">
      <SubHeader title="Security" />
      <main className="screen-main">
        <h2 className="h2" id="confirm-h">
          When you sign in, use
        </h2>
        <div className="opts" role="radiogroup" aria-labelledby="confirm-h">
          <button
            type="button"
            role="radio"
            aria-checked={!!state && !state.enrolled}
            className="opt"
            onClick={() => state?.enrolled && setConfirmOff(true)}
          >
            <span>
              <strong>A code by email</strong>
              <small>{maskEmail(me?.email)}</small>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!!state?.enrolled}
            className="opt"
            onClick={() => !state?.enrolled && void start()}
            disabled={busy || state === null}
          >
            <span>
              <strong>An authenticator app</strong>
              <small>More secure, and works offline</small>
            </span>
          </button>
        </div>
        <p className="z-muted small">
          {state?.enrolled
            ? 'Your password is the last backup. It asks for your authenticator code too.'
            : 'Your password is the backup if a code doesn’t arrive.'}
        </p>
        {done && <p className="z-note z-note--good">{done}</p>}
        <ErrorNote message={error} />
        <ul className="ways">
          <Way
            icon="key"
            title="Change password"
            sub="We may email you a code first"
            onClick={() => setPw(true)}
          />
          <Way
            icon="logout"
            title="Sign out everywhere"
            sub="Every device, including this one"
            onClick={() => setOutAll(true)}
          />
        </ul>
      </main>
      <Sheet open={pw} onClose={() => setPw(false)} title="Change password">
        <ChangePassword />
      </Sheet>
      <Sheet open={outAll} onClose={() => setOutAll(false)} title="Sign out everywhere?">
        <p className="z-muted">You’ll need to sign in again on every device, including this one.</p>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            onClick={async () => {
              await supabase.auth.signOut({ scope: 'global' });
              window.location.assign('/');
            }}
          >
            Sign out everywhere
          </button>
          <button type="button" className="z-btn z-btn--block" onClick={() => setOutAll(false)}>
            Stay signed in
          </button>
        </div>
      </Sheet>
      <Sheet open={confirmOff} onClose={() => setConfirmOff(false)} title="Turn off the authenticator?">
        <p className="z-muted">Signing in will use a code by email only. You can turn it back on any time.</p>
        <div className="btn-pair">
          <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={turnOff} disabled={busy}>
            Turn it off
          </button>
          <button type="button" className="z-btn z-btn--block" onClick={() => setConfirmOff(false)}>
            Keep it on
          </button>
        </div>
      </Sheet>
    </div>
  );
}

export function PlanSettings() {
  const { me, signedIn, refreshMe } = useSession();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promo, setPromo] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [interval, setInterval] = useState<'yearly' | 'monthly'>('yearly');
  const checkout = params.get('checkout');
  const [cancelled, setCancelled] = useState(checkout === 'cancelled');
  const plans = usePublicPlans();
  // Whether Plus was already on before checkout (so a lifetime upgrade waits for lifetime).
  const wasPaid = useRef(me?.tier === 'paid');
  const monthly = priceLabel(plans, 'monthly');
  const yearly = priceLabel(plans, 'yearly');
  const lifetime = priceLabel(plans, 'lifetime');
  const country = useCountry();
  const taxNote = priceTaxNote(useTaxName(), country);
  const saleEnds = plans?.prices?.lifetime?.saleEndsAt ?? null;

  useEffect(() => {
    if (checkout !== 'success') return;
    setNote('Thanks! Your payment went through. Plus turns on in a moment.');
    let n = 0;
    const t = window.setInterval(async () => {
      n += 1;
      const m = await refreshMe();
      const done = m?.tier === 'paid' && (!wasPaid.current || !!m.entitlement?.lifetime);
      if (done || n >= 8) {
        window.clearInterval(t);
        if (done)
          setNote(m?.entitlement?.lifetime ? 'Lifetime Plus is yours. Thank you!' : 'Welcome to Plus.');
      }
    }, 2500);
    return () => window.clearInterval(t);
  }, [checkout, refreshMe]);

  if (!signedIn) return <Navigate to="/signin?next=/settings/plan" replace />;

  async function go(path: string, body: unknown) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api.post<{ url: string }>(path, body);
      const safe = safeStripeUrl(url);
      if (!safe) throw new Error('bad_url');
      window.location.assign(safe);
    } catch (e) {
      setError(apiError(e));
      setBusy(false);
    }
  }

  const paid = me?.tier === 'paid';
  const ent = me?.entitlement;
  const source = ent?.source;
  const isLifetime = paid && !!ent?.lifetime;
  const saleNote = saleEnds ? `On sale until ${formatDateTime(saleEnds)}.` : 'On sale for a limited time.';

  const test = me?.billingMode === 'test' || me?.entitlement?.stripeMode === 'test';
  const portal = () => void go('/v1/billing/portal', {});

  const notes = (
    <>
      {note && <p className="z-note z-note--good">{note}</p>}
      {test && (
        <p className="z-note z-note--warn small" role="status">
          <strong>Test mode.</strong> Payments here use Stripe test cards (for example 4242 4242 4242 4242).
          No real money is taken.
        </p>
      )}
      <ErrorNote message={error} />
    </>
  );
  const lifetimeOffer = lifetime && !isLifetime && (
    <section className="life-card" aria-labelledby="lifetime-h">
      <div className="h2-row">
        <h2 id="lifetime-h" className="h2">
          Lifetime
        </h2>
        <strong className="amt">{lifetime}</strong>
      </div>
      <p>
        One payment, {taxNote}. Nothing renews. {saleNote}
        {paid &&
          source === 'stripe' &&
          ' Your subscription stops renewing at the end of the period you’ve paid for.'}
      </p>
      <button
        type="button"
        className="z-btn z-btn--block"
        onClick={() => void go('/v1/billing/checkout', { interval: 'lifetime' })}
        disabled={busy}
      >
        Get lifetime Plus
      </button>
    </section>
  );
  const promoSheet = (
    <Sheet open={promoOpen} onClose={() => setPromoOpen(false)} title="Got a promo code?">
      <form
        className="z-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setPromoError(null);
          try {
            await api.post('/v1/me/promo', { code: promo.trim() });
            setPromo('');
            setPromoOpen(false);
            setNote('Your code worked.');
            await refreshMe();
          } catch (err) {
            setPromoError(apiError(err));
          }
        }}
      >
        <label className="z-field" htmlFor="promo">
          Code
          <input
            id="promo"
            className="z-input z-mono"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={40}
            value={promo}
            onChange={(e) => setPromo(e.target.value.toUpperCase())}
          />
        </label>
        <ErrorNote message={promoError} />
        <button className="z-btn z-btn--block" disabled={promo.trim().length < 4}>
          Use it
        </button>
      </form>
    </Sheet>
  );

  if (paid)
    return (
      <div className="screen">
        <SubHeader
          title={isLifetime ? 'Plus is yours' : 'You have Plus'}
          sub={
            isLifetime
              ? 'For good. Nothing renews.'
              : ent?.status === 'past_due'
                ? 'Your last payment didn’t go through.'
                : ent?.currentPeriodEnd
                  ? `Renews or ends on ${formatDate(ent.currentPeriodEnd)}.`
                  : undefined
          }
          side={<PlusBadge size={84} lifetime={isLifetime} />}
        />
        <main className="screen-main">
          {notes}
          <ul className="ways">
            {source === 'stripe' && (
              <Way
                icon="card"
                title={isLifetime ? 'Receipts and billing details' : 'Manage billing'}
                sub={isLifetime ? 'On Stripe' : 'Card, invoices or cancel, on Stripe'}
                onClick={portal}
              />
            )}
            {!isLifetime && (
              <Way
                icon="tag"
                title="Promo code"
                sub="Add a code to your plan"
                onClick={() => setPromoOpen(true)}
              />
            )}
          </ul>
          {source === 'app_store' ? (
            <p className="z-muted small">
              Your Plus is billed by the App Store. Manage it in your iPhone’s Settings, under Subscriptions.
            </p>
          ) : source === 'play' ? (
            <p className="z-muted small">
              Your Plus is billed by Google Play. Manage it in the Play Store, under Subscriptions.
            </p>
          ) : (
            source !== 'stripe' &&
            !isLifetime && (
              <p className="z-muted small">Your Plus came from a promo code. Nothing to manage.</p>
            )
          )}
          <BillPrefs />
          <MonthlyEmail onError={setError} />
          {lifetimeOffer}
        </main>
        {promoSheet}
      </div>
    );

  const price = interval === 'yearly' ? yearly : monthly;
  return (
    <div className="screen">
      <SubHeader title="Zeno Plus" sub="For people who split a lot." side={<PlusBadge size={84} />} />
      <main className="screen-main">
        {notes}
        {lifetimeOffer || (
          <ul className="plain-list plus-list">
            {PLUS.map((x) => (
              <li key={x}>
                <Icon name="check" size={18} stroke={2.2} /> {x}
              </li>
            ))}
          </ul>
        )}
        {(monthly || yearly) && (
          <div
            className="opts"
            role="radiogroup"
            aria-label={lifetimeOffer ? 'Or pay as you go' : 'How to pay'}
          >
            {(
              [
                ['yearly', 'Yearly', yearly],
                ['monthly', 'Monthly', monthly],
              ] as const
            ).map(
              ([id, label, amount]) =>
                amount && (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={interval === id}
                    className="opt"
                    onClick={() => setInterval(id)}
                  >
                    <span>
                      <strong>{label}</strong>
                    </span>
                    <strong className="amt">{amount}</strong>
                  </button>
                ),
            )}
          </div>
        )}
        {lifetimeOffer && (
          <ul className="plain-list plus-list">
            {PLUS.map((x) => (
              <li key={x}>
                <Icon name="check" size={18} stroke={2.2} /> {x}
              </li>
            ))}
          </ul>
        )}
        <span className="grow" />
        {plans && !monthly && !yearly ? (
          <p className="z-muted center">Plus isn’t on sale just yet. Please check back soon.</p>
        ) : (
          <button
            type="button"
            className={`z-btn z-btn--block${lifetimeOffer ? ' z-btn--ghost' : ''}`}
            onClick={() => void go('/v1/billing/checkout', { interval })}
            disabled={busy || !price}
            aria-busy={busy}
          >
            {busy
              ? 'Opening Stripe…'
              : interval === 'yearly'
                ? 'Get Plus for a year'
                : 'Get Plus for a month'}
          </button>
        )}
        <p className="plan-foot">
          <span>Prices are in S$, {taxNote}. You pay on Stripe’s secure page. Cancel any time.</span>
          <button type="button" className="link-btn" onClick={() => setPromoOpen(true)}>
            Promo code
          </button>
        </p>
      </main>
      {promoSheet}
      <Sheet open={cancelled} onClose={() => setCancelled(false)} title="You haven’t been charged">
        <p className="z-muted">The payment wasn’t finished. You can try again whenever you like.</p>
        <button type="button" className="z-btn z-btn--block" onClick={() => setCancelled(false)}>
          OK
        </button>
      </Sheet>
    </div>
  );
}

const PLUS = [
  'More scans every month',
  'See what your money went on',
  'Item names translated',
  'Bills kept for longer',
  'Zeno on your computer',
  'PDF and CSV reports',
  'No ads',
];

/** Plus: last month's spending, by email. */
function MonthlyEmail({ onError }: { onError: (m: string | null) => void }) {
  const { me, refreshMe } = useSession();
  return (
    <SwitchRow
      label="Monthly summary email"
      sub="On the 1st, as a PDF"
      on={!!me?.profile?.report_opt_in}
      onChange={async (on) => {
        try {
          await api.patch('/v1/me', { reportOptIn: on });
          await refreshMe();
        } catch (e) {
          onError(apiError(e));
        }
      }}
    />
  );
}

export function DataSettings() {
  const { me, signedIn, signOut } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState('');
  if (!signedIn) return <Navigate to={nikoAsked() ? '/signin' : '/settings'} replace />;

  return (
    <div className="screen">
      <SubHeader title="Your data" />
      <main className="screen-main">
        <ErrorNote message={error} />

        <ul className="ways">
          <Way
            icon="download"
            title="Download my data"
            sub="Everything Zeno holds about you, in one file"
            onClick={async () => {
              setError(null);
              try {
                downloadBlob(await api.download('/v1/me/export'), 'zeno-export.json');
              } catch (e) {
                setError(apiError(e));
              }
            }}
          />
          <AdChoices />
          <Way
            icon="chat"
            title="Ask for a correction"
            sub="zeno-support@app.midnightpoetry.studio"
            onClick={() => window.location.assign('mailto:zeno-support@app.midnightpoetry.studio')}
          />
          <Way
            icon="trash"
            title="Delete my account"
            sub="Your account and the bills you added"
            danger
            onClick={() => setDeleting(true)}
          />
        </ul>
        <SuperiorNiko />
        <span className="grow" />
        <p className="z-muted small">Receipt pictures are never kept, so there are none to download.</p>
      </main>

      <Sheet open={deleting} onClose={() => setDeleting(false)} title="Delete your account?">
        <form
          className="z-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await api.del('/v1/me', { confirm: 'DELETE' });
              await signOut();
              navigate('/', { replace: true });
            } catch (err) {
              setDeleting(false);
              setError(apiError(err));
            }
          }}
        >
          <p className="z-muted">
            Your account and the bills you added are removed for good. Bills other people added you to stay
            with them, showing only your name. Any Plus subscription is cancelled, so you won’t be charged
            again.
          </p>
          {me?.entitlement &&
            !me.entitlement.lifetime &&
            me.entitlement.source === 'stripe' &&
            ['active', 'trialing', 'past_due'].includes(me.entitlement.status) && (
              <p className="z-note z-note--warn small">
                Your Plus subscription ends now, with no further charges. Time left in this period isn’t
                refunded.
              </p>
            )}
          {me?.entitlement &&
            !me.entitlement.lifetime &&
            (me.entitlement.source === 'app_store' || me.entitlement.source === 'play') &&
            ['active', 'trialing', 'past_due'].includes(me.entitlement.status) && (
              <p className="z-note z-note--warn small">
                Your Plus is billed by the {me.entitlement.source === 'play' ? 'Google Play' : 'App Store'}.
                Cancel it there first; we can’t cancel store subscriptions for you.
              </p>
            )}
          <label className="z-field" htmlFor="delete-word">
            Type DELETE to confirm
            <input
              id="delete-word"
              className="z-input z-mono"
              autoCapitalize="characters"
              autoComplete="off"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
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

/** Change password. Supabase asks for a fresh email code if the last sign-in wasn't recent. */
function ChangePassword() {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [nonce, setNonce] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`);
    if (password !== confirm) return setError('The two passwords don’t match.');
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.updateUser(
        nonce !== null ? { password, nonce: code } : { password },
      );
      if (err) {
        if (err.code === 'reauthentication_needed' || err.code === 'reauthentication_not_valid') {
          if (nonce === null) {
            await supabase.auth.reauthenticate();
            setNonce('sent');
            setError(null);
            setDone('For your safety we’ve emailed you a code. Enter it below to save the new password.');
          } else setError('That code didn’t work. Use the newest email.');
          return;
        }
        if (err.code === 'same_password') return setError('That’s your current password. Choose a new one.');
        if (err.code === 'weak_password') return setError('Choose a stronger password.');
        throw err;
      }
      setPassword('');
      setConfirm('');
      setNonce(null);
      setCode('');
      setDone('Password changed.');
    } catch {
      setError('Couldn’t change the password. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="z-stack" onSubmit={save} noValidate>
      <label className="z-field" htmlFor="new-pw">
        New password
        <input
          id="new-pw"
          className="z-input"
          type="password"
          autoComplete="new-password"
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <span className="z-help">At least {MIN_PASSWORD} characters.</span>
      </label>
      <label className="z-field" htmlFor="new-pw2">
        New password again
        <input
          id="new-pw2"
          className="z-input"
          type="password"
          autoComplete="new-password"
          maxLength={128}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      {nonce !== null && (
        <CodeBoxes id="pw-code" label="Code from the email" value={code} onChange={setCode} />
      )}
      {done && <p className="z-note z-note--good">{done}</p>}
      <ErrorNote message={error} />
      <button
        className="z-btn z-btn--block"
        disabled={busy || !password || !confirm || (nonce !== null && code.length !== 6)}
      >
        {busy ? 'Saving…' : 'Save new password'}
      </button>
    </form>
  );
}

/** Plus: choices for how bills are shown. */
/** A code to link Superior Niko, or end the link (apps/api/src/routes/niko.ts). Only for someone who came from there, or is linked. */
function SuperiorNiko() {
  const [linked, setLinked] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<{ linkedAt: string | null }>('/v1/me/niko').then(
      (r) => setLinked(!!r.linkedAt),
      () => {},
    );
  }, []);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }
  if (!linked && !nikoAsked()) return null;
  return (
    <section className="boxed z-stack" ref={showNiko}>
      <h2 className="h2">Superior Niko</h2>
      <p className="z-muted small">
        {linked ? 'Linked. ' : ''}Superior Niko can see what you see here: which bills are open, who hasn’t
        paid, and what was ordered. Its AI reads what was ordered only if you say yes there. It can’t change
        or send anything, and never sees payment details or emails.
      </p>
      {code && (
        <div role="status" className="z-stack">
          <strong className="niko-code" aria-label={[...code].join(' ')}>
            {code.slice(0, 4)}-{code.slice(4)}
          </strong>
          <p className="z-muted small">
            Type this code into Superior Niko, on Zeno’s page. It works once, for ten minutes. Only type it
            into your own Superior Niko.
          </p>
        </div>
      )}
      <ErrorNote message={error} />
      <button
        type="button"
        className="z-btn z-btn--block z-btn--quiet"
        disabled={busy}
        onClick={() =>
          void run(async () => setCode((await api.post<{ code: string }>('/v1/me/niko', {})).code))
        }
      >
        {code ? 'Make another code' : 'Make a code'}
      </button>
      {linked && (
        <button
          type="button"
          className="z-btn z-btn--block z-btn--danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api.del('/v1/me/niko');
              setLinked(false);
              setCode(null);
            })
          }
        >
          End the link
        </button>
      )}
    </section>
  );
}

function BillPrefs() {
  const [showCurrency, setShowCurrency] = useShowCurrency();
  return (
    <SwitchRow
      label="Currency and conversion"
      sub="Show it on every bill you check"
      on={showCurrency}
      onChange={setShowCurrency}
    />
  );
}
