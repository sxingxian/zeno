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
import { Icon, type IconName } from '../components/Icon';
import { CodeBoxes, rememberAuthenticator } from '@zeno/ui';
import { Avatar, ErrorNote, PageHeader, Sheet, SubHeader, TabBar } from '../components/ui';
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
import { useSession } from '../lib/session';
import { nikoAsked, showNiko } from '../lib/superior-niko';
import { useShowCurrency } from '../lib/prefs';
import { prepareAvatar } from '../lib/image';
import { AdChoices } from '../lib/ads';
import { PlusBadge } from '../components/PlusBadge';
import { cleanUsernameInput, UsernameHelp, useUsernameCheck } from './ChooseUsername';
import { clearLocalBills, listLocalBills } from '../lib/guest-store';
import { useInstall } from '../components/InstallHint';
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

function SettingsLink({ to, icon, title, sub }: { to: string; icon: IconName; title: string; sub?: string }) {
  return (
    <li>
      <Link to={to} className="settings-row">
        <span className="settings-icon">
          <Icon name={icon} />
        </span>
        <span className="settings-text">
          <strong>{title}</strong>
          {sub && <span className="z-muted small">{sub}</span>}
        </span>
        <span className="chev" aria-hidden="true">
          ›
        </span>
      </Link>
    </li>
  );
}

export function SettingsHome() {
  const { ready, session, signedIn, me, signOut } = useSession();
  const { clear: clearDraft } = useDraft();
  const [endGuestCount, setEndGuest] = useState<number | null>(null);
  const install = useInstall();
  const [ending, setEnding] = useState(false);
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
  // "End guest session" from the History menu lands here: same warning as the button below.
  useEffect(() => {
    if (params.get('end') !== '1' || signedIn || !session) return;
    setParams({}, { replace: true });
    listLocalBills()
      .then((b) => (b.length > 0 ? setEndGuest(b.length) : endGuest()))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, signedIn, session]);
  if (ready && !session) return <Navigate to="/" replace />;

  const plan =
    me?.tier === 'paid'
      ? me.entitlement?.lifetime
        ? 'Lifetime Plus'
        : 'Plus'
      : me?.tier === 'free'
        ? 'Free'
        : 'Guest';
  return (
    <div className="screen with-tabbar">
      <PageHeader title="Account" />
      <main className="screen-main">
        <section className="z-card account-card z-row">
          {signedIn ? (
            <>
              <Avatar
                name={me?.profile?.display_name ?? me?.email ?? 'Z'}
                colourIndex={0}
                size={48}
                src={me?.profile?.avatar_url}
              />
              <span className="settings-text">
                <strong>{me?.profile?.display_name ?? 'Your account'}</strong>
                <span className="z-muted small">
                  {maskEmail(me?.email)} · {plan}
                </span>
              </span>
              {me?.tier === 'paid' && (
                <Link to="/settings/plan" className="account-badge" aria-label="Your plan">
                  <PlusBadge size={48} lifetime={!!me.entitlement?.lifetime} />
                </Link>
              )}
            </>
          ) : (
            <>
              <Monkey width={48} height={48} />
              <span className="settings-text">
                <strong>You’re using Zeno as a guest</strong>
                <span className="z-muted small">Bills stay on this phone.</span>
              </span>
            </>
          )}
        </section>
        {!signedIn && (
          <Link to="/signup?next=/settings" className="z-btn z-btn--block">
            Create a free account
          </Link>
        )}
        <ul className="plain-list settings-list">
          {signedIn && (
            <SettingsLink
              to="/settings/profile"
              icon="user"
              title="Profile"
              sub={
                me?.profile?.username
                  ? `${me.profile.display_name ?? ''} · @${me.profile.username}`
                  : (me?.profile?.display_name ?? 'Name, username and photo')
              }
            />
          )}
          <SettingsLink
            to="/settings/appearance"
            icon="sun"
            title="Appearance"
            sub="Light or dark, and app icon"
          />
          {signedIn && (
            <SettingsLink
              to="/settings/security"
              icon="shield"
              title="Security"
              sub="Sign-in codes and authenticator app"
            />
          )}
          {signedIn && (
            <SettingsLink
              to="/settings/plan"
              icon="receipt"
              title="Plan"
              sub={
                me?.tier === 'paid'
                  ? me.entitlement?.lifetime
                    ? 'Lifetime Plus · yours for good'
                    : me.entitlement?.status === 'past_due'
                      ? 'Plus · payment due'
                      : 'Plus · active'
                  : 'Free · upgrade to Plus'
              }
            />
          )}
          {signedIn && (
            <SettingsLink
              to="/settings/data"
              icon="key"
              title="Your data and privacy"
              sub="Download, ad choices, delete account"
            />
          )}
        </ul>
        {me?.tier === 'paid' && <BillPrefs />}
        {install.mode !== 'none' && (
          <ul className="plain-list settings-list">
            <li>
              {install.mode === 'prompt' ? (
                <button type="button" className="settings-row" onClick={install.install}>
                  <span className="settings-icon" aria-hidden="true">
                    <Icon name="download" size={18} />
                  </span>
                  <span className="settings-text">
                    <strong>Install Zeno</strong>
                    <span className="z-muted small">Open it from your home screen, full-screen</span>
                  </span>
                </button>
              ) : (
                <div className="settings-row">
                  <span className="settings-icon" aria-hidden="true">
                    <Icon name="download" size={18} />
                  </span>
                  <span className="settings-text">
                    <strong>Install Zeno</strong>
                    <span className="z-muted small">In Safari: Share, then Add to Home Screen</span>
                  </span>
                </div>
              )}
            </li>
          </ul>
        )}
        {!signedIn && <AdChoices />}
        <ul className="plain-list settings-list">
          <li>
            <a href={`${config.siteUrl}/privacy`} className="settings-row" rel="noopener">
              <span className="settings-text">
                <strong>Privacy policy</strong>
              </span>
            </a>
          </li>
          <li>
            <a href={`${config.siteUrl}/terms`} className="settings-row" rel="noopener">
              <span className="settings-text">
                <strong>Terms</strong>
              </span>
            </a>
          </li>
        </ul>
        {session && (
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            disabled={ending}
            onClick={async () => {
              if (signedIn) {
                await signOut();
                navigate('/', { replace: true });
                return;
              }
              // Guests: warn first when there are bills on this phone, because they'll be deleted.
              const n = (await listLocalBills()).length;
              if (n > 0) setEndGuest(n);
              else await endGuest();
            }}
          >
            <Icon name="logout" /> {signedIn ? 'Sign out' : ending ? 'Ending…' : 'End guest session'}
          </button>
        )}
        <Sheet open={endGuestCount != null} onClose={() => setEndGuest(null)} title="End guest session?">
          <div className="z-stack">
            <p>
              The <strong>{endGuestCount === 1 ? 'bill' : `${endGuestCount} bills`}</strong> saved on this
              phone will be deleted for good, along with anything you haven’t saved yet.
            </p>
            <p className="z-muted small">
              To keep them, create a free account first: your bills move into it.
            </p>
            <div className="btn-pair">
              <button
                type="button"
                className="z-btn z-btn--block z-btn--lg z-btn--danger"
                disabled={ending}
                onClick={endGuest}
              >
                {ending ? 'Deleting…' : 'Delete and end'}
              </button>
              <Link to="/signup?next=/history" className="z-btn z-btn--block z-btn--lg">
                Create account
              </Link>
            </div>
          </div>
        </Sheet>
        <p className="z-muted tiny center">Zeno · made in Singapore</p>
      </main>
      <TabBar />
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
      <main className="screen-main narrow">
        <ProfilePhoto />
        <form
          className="z-stack"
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
            <span className="z-help">People you split with see this name on bills you add them to.</span>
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
              <span className="z-help">Friends add you to bills with @{current}.</span>
            )}
          </label>
          <ErrorNote message={error} />
          {saved && <p className="z-note z-note--good">Saved.</p>}
          <button className="z-btn z-btn--block" disabled={!canSave || busy} aria-busy={busy}>
            {busy ? 'Saving…' : 'Save'}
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
    <section className="z-card profile-photo" aria-labelledby="photo-h">
      <div className="profile-photo-pic" aria-busy={busy != null}>
        <Avatar name={name} colourIndex={0} size={88} src={url} />
        {busy && (
          <span className="profile-photo-busy" aria-hidden="true">
            <span className="z-spinner z-spinner--sm" />
          </span>
        )}
      </div>
      <div className="profile-photo-text">
        <h2 id="photo-h" className="card-title">
          Profile photo
        </h2>
        <p className="z-muted small">
          Seen only by your Zeno friends and people on bills you share. We crop it to a small square and
          remove location and camera details.
        </p>
        <div className="z-row profile-photo-actions">
          <button
            type="button"
            className="z-btn z-btn--sm"
            disabled={busy != null}
            onClick={() => input.current?.click()}
          >
            {busy === 'upload' ? 'Uploading…' : url ? 'Change photo' : 'Add a photo'}
          </button>
          {me?.profile?.avatar_url && (
            <button
              type="button"
              className="z-btn z-btn--sm z-btn--quiet"
              disabled={busy != null}
              onClick={() => setConfirmRemove(true)}
            >
              {busy === 'remove' ? 'Removing…' : 'Remove'}
            </button>
          )}
        </div>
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
        <div className="z-stack">
          <p>People will see your initial instead.</p>
          <div className="btn-pair">
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => setConfirmRemove(false)}
            >
              Keep it
            </button>
            <button type="button" className="z-btn z-btn--block z-btn--danger" onClick={remove}>
              Remove photo
            </button>
          </div>
        </div>
      </Sheet>
    </section>
  );
}

const ICON_GROUPS: { title: string; ids: AppIconId[] }[] = [
  { title: 'Light', ids: ['peek', 'onsen', 'receipt', 'nap', 'coin', 'halves'] },
  { title: 'Dark', ids: ['nightPeek', 'nightReceipt', 'moon', 'dusk'] },
];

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
    { id: 'system', label: 'System' },
  ];
  const nightOfCurrent = nightVersion(icon);

  return (
    <div className="screen">
      <SubHeader title="Appearance" />
      <main className="screen-main settings-main">
        <section className="z-stack" aria-labelledby="mode-h">
          <h2 id="mode-h" className="section-label">
            Mode
          </h2>
          <div className="z-seg seg-ink" role="group" aria-labelledby="mode-h">
            {modes.map((m) => (
              <button key={m.id} type="button" aria-pressed={theme === m.id} onClick={() => setTheme(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
        </section>

        <section className="z-stack" aria-labelledby="icon-h">
          <h2 id="icon-h" className="section-label">
            App icon
          </h2>
          <div className="icon-current">
            <img src={`/icons/app-${icon}.png`} alt="" width={72} height={72} />
            <span>
              <strong>{APP_ICONS[icon]}</strong>
              <span className="z-muted small block">{icon === 'peek' ? 'Default' : 'Your icon'}</span>
            </span>
          </div>
          <div className="switch-row">
            <span id="night-l">
              Switch to the dark icon in dark mode
              {!nightOfCurrent && (
                <span className="z-muted tiny block">{APP_ICONS[icon]} has no dark version.</span>
              )}
            </span>
            <button
              type="button"
              role="switch"
              className="z-switch"
              aria-checked={night}
              aria-labelledby="night-l"
              onClick={toggleNight}
            />
          </div>
          {ICON_GROUPS.map((g) => (
            <div key={g.title} className="icon-group">
              <h3 className="icon-group-title" id={`g-${g.title}`}>
                {g.title}
              </h3>
              <ul className="plain-list icon-row" role="radiogroup" aria-labelledby={`g-${g.title}`}>
                {g.ids.map((id) => (
                  <li key={id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={icon === id}
                      className="icon-choice"
                      onClick={() => chooseIcon(id)}
                    >
                      <img src={`/icons/app-${id}.png`} alt="" width={56} height={56} loading="lazy" />
                      <span>{APP_ICONS[id]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <ErrorNote message={error} />
          <p className="info-box">
            Your phone sets the Home Screen icon when you add Zeno. To use a new icon there, remove Zeno and
            add it again. Bills in your account are kept; guest bills on this phone are removed with it, so
            sign in first.
          </p>
        </section>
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

  return (
    <div className="screen">
      <SubHeader title="Security" />
      <main className="screen-main narrow">
        <section className="z-stack" aria-labelledby="confirm-h">
          <h2 id="confirm-h" className="section-label">
            Confirm new sign-ins with
          </h2>
          <div className="method-list" role="radiogroup" aria-labelledby="confirm-h">
            <button
              type="button"
              role="radio"
              aria-checked={!!state && !state.enrolled && !enroll}
              className="method"
              onClick={() => {
                if (state?.enrolled) setConfirmOff(true);
                else setEnroll(null);
              }}
            >
              <span className="radio-dot" aria-hidden="true" />
              <span className="method-text">
                <strong>Email code</strong>
                <span>
                  {state?.enrolled ? 'Backup' : 'Current'} · a code to {maskEmail(me?.email)}
                </span>
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!!state?.enrolled || !!enroll}
              className="method"
              onClick={() => {
                if (!state?.enrolled && !enroll) void start();
              }}
              disabled={busy}
            >
              <span className="radio-dot" aria-hidden="true" />
              <span className="method-text">
                <strong>Authenticator app</strong>
                <span>
                  {state?.enrolled
                    ? 'On · sign in with its code instead of an email code'
                    : 'Works offline, no waiting for email'}
                </span>
              </span>
              <span className="z-chip z-chip--good">More secure</span>
            </button>
          </div>
          <p className="z-muted small">
            {state?.enrolled
              ? 'Your password is the last backup. It asks for your authenticator code too.'
              : 'Your password stays as the backup when an email code doesn’t arrive.'}
          </p>
        </section>

        {done && <p className="z-note z-note--good">{done}</p>}
        <ErrorNote message={error} />

        {state === null ? (
          <span className="z-spinner" role="status" aria-label="Loading" />
        ) : enroll ? (
          <form className="z-card z-stack enroll-card" onSubmit={verify}>
            <div className="enroll-top">
              <img
                className="qr"
                src={enroll.qr}
                alt="QR code to add Zeno to your authenticator app"
                width={112}
                height={112}
              />
              <div className="z-stack enroll-key">
                <p className="strong">1 · Scan with your authenticator</p>
                <p className="z-muted small">
                  Or enter the key:{' '}
                  <code className="z-mono secret">{enroll.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
                </p>
                <button
                  type="button"
                  className="z-btn z-btn--sm z-btn--soft"
                  onClick={() => navigator.clipboard?.writeText(enroll.secret).catch(() => undefined)}
                >
                  Copy key
                </button>
              </div>
            </div>
            <CodeBoxes
              id="enroll-code"
              label="2 · Enter the 6-digit code it shows"
              value={code}
              onChange={setCode}
              autoFocus={false}
            />
            <p className="z-muted small">
              Tip: add Zeno to a second device too, in case you lose your phone. If you do, Zeno support can
              reset it after checking it’s you.
            </p>
            <button className="z-btn z-btn--block z-btn--lg" disabled={busy || code.length !== 6}>
              Turn on authenticator
            </button>
            <button type="button" className="link-btn center" onClick={() => setEnroll(null)}>
              Not now
            </button>
          </form>
        ) : null}

        <ChangePassword />

        <section className="z-card z-stack">
          <h2 className="card-title">Sessions</h2>
          <p className="z-muted small">
            Signed in somewhere you don’t recognise? Sign out on every device, including this one.
          </p>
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
        </section>
      </main>
      <Sheet open={confirmOff} onClose={() => setConfirmOff(false)} title="Turn off the authenticator?">
        <div className="z-stack">
          <p>Sign-in will use an email code only. You can turn it back on any time.</p>
          <div className="btn-pair">
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => setConfirmOff(false)}
            >
              Keep it on
            </button>
            <button
              type="button"
              className="z-btn z-btn--block z-btn--danger"
              onClick={turnOff}
              disabled={busy}
            >
              Turn off
            </button>
          </div>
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
  const checkout = params.get('checkout');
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

  const lifetimeOffer = lifetime && !isLifetime && (
    <section className="z-card z-stack lifetime-card" aria-labelledby="lifetime-h">
      <div className="z-between">
        <p className="z-eyebrow">Lifetime Plus</p>
        <span className="z-chip z-chip--warn">Limited time</span>
      </div>
      <h2 id="lifetime-h" className="z-display big-title">
        Pay once, <em>keep Plus for good.</em>
      </h2>
      <p className="z-muted small">
        {lifetime} once, {taxNote}. {saleNote}
        {paid &&
          source === 'stripe' &&
          ' Your subscription stops renewing at the end of the period you’ve paid for.'}
      </p>
      <button
        type="button"
        className="z-btn z-btn--block"
        onClick={() => go('/v1/billing/checkout', { interval: 'lifetime' })}
        disabled={busy}
      >
        Get lifetime for {lifetime}
      </button>
    </section>
  );

  return (
    <div className="screen">
      <SubHeader title="Plan" />
      <main className="screen-main narrow">
        {note && <p className="z-note z-note--good">{note}</p>}
        {checkout === 'cancelled' && (
          <p className="z-note">Checkout was cancelled. You haven’t been charged.</p>
        )}
        {(me?.billingMode === 'test' || me?.entitlement?.stripeMode === 'test') && (
          <p className="z-note z-note--warn small" role="status">
            <strong>Test mode.</strong> Payments here use Stripe test cards (for example 4242 4242 4242 4242).
            No real money is taken.
          </p>
        )}
        <ErrorNote message={error} />

        {isLifetime ? (
          <section className="z-card z-stack">
            <div className="z-between">
              <h2 className="z-display big-title">Plus</h2>
              <span className="z-chip z-chip--good">Lifetime</span>
            </div>
            <p className="z-muted">Yours for good. Nothing renews and nothing to manage.</p>
            {source === 'stripe' && (
              <button
                type="button"
                className="z-btn z-btn--block z-btn--quiet"
                onClick={() => go('/v1/billing/portal', {})}
                disabled={busy}
              >
                Receipts and billing details
              </button>
            )}
          </section>
        ) : paid ? (
          <section className="z-card z-stack">
            <div className="z-between">
              <h2 className="z-display big-title">Plus</h2>
              <span className="z-chip z-chip--good">
                {ent?.status === 'past_due' ? 'Payment due' : 'Active'}
              </span>
            </div>
            {ent?.currentPeriodEnd && (
              <p className="z-muted">Renews or ends on {formatDate(ent.currentPeriodEnd)}.</p>
            )}
            {source === 'stripe' ? (
              <button
                type="button"
                className="z-btn z-btn--block"
                onClick={() => go('/v1/billing/portal', {})}
                disabled={busy}
              >
                Manage billing
              </button>
            ) : source === 'app_store' ? (
              <p className="z-note small">
                Your Plus is billed through the App Store. Manage it in your iPhone’s Settings ›
                Subscriptions.
              </p>
            ) : source === 'play' ? (
              <p className="z-note small">
                Your Plus is billed through Google Play. Manage it in the Play Store › Subscriptions.
              </p>
            ) : (
              <p className="z-note small">Your Plus came from a promo code. Nothing to manage.</p>
            )}
          </section>
        ) : (
          <section className="z-card z-stack plus-card">
            <p className="z-eyebrow">Zeno Plus</p>
            <h2 className="z-display big-title">More scans, the desktop app and reports</h2>
            <ul className="tick-list">
              <li>More scans every month</li>
              <li>Desktop dashboard and spending insights</li>
              <li>PDF and CSV reports, emailed monthly</li>
              <li>History kept for longer</li>
              <li>No ads</li>
            </ul>
            <div className="two-col">
              <button
                type="button"
                className="z-btn z-btn--ghost"
                onClick={() => go('/v1/billing/checkout', { interval: 'monthly' })}
                disabled={busy || !monthly}
              >
                {monthly ? `${monthly} a month` : 'Monthly'}
              </button>
              <button
                type="button"
                className="z-btn"
                onClick={() => go('/v1/billing/checkout', { interval: 'yearly' })}
                disabled={busy || !yearly}
              >
                {yearly ? `${yearly} a year` : 'Yearly'}
              </button>
            </div>
            <p className="z-muted tiny">
              {plans && !monthly && !yearly
                ? 'Plus isn’t on sale just yet. Please check back soon.'
                : `Prices are in S$, ${taxNote}. You pay on Stripe’s secure checkout page. Cancel any time.`}
            </p>
          </section>
        )}

        {lifetimeOffer}

        <form
          className="z-card z-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await api.post('/v1/me/promo', { code: promo.trim() });
              setPromo('');
              setNote('Promo code applied.');
              await refreshMe();
            } catch (err) {
              setError(apiError(err));
            }
          }}
        >
          <label className="z-field" htmlFor="promo">
            Have a promo code?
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
          <button className="z-btn z-btn--block z-btn--quiet" disabled={promo.trim().length < 4}>
            Redeem
          </button>
        </form>
      </main>
    </div>
  );
}

export function DataSettings() {
  const { me, signedIn, refreshMe, signOut } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState('');
  if (!signedIn) return <Navigate to={nikoAsked() ? '/signin' : '/settings'} replace />;

  return (
    <div className="screen">
      <SubHeader title="Your data" />
      <main className="screen-main narrow">
        <ErrorNote message={error} />

        {me?.tier === 'paid' && (
          <section className="z-card z-row">
            <span className="settings-text">
              <strong>Monthly summary email</strong>
              <span className="z-muted small">
                A PDF of last month’s spending on the 1st, to your account email.
              </span>
            </span>
            <button
              type="button"
              role="switch"
              className="z-switch"
              aria-checked={!!me.profile?.report_opt_in}
              aria-label="Monthly summary email"
              onClick={async () => {
                try {
                  await api.patch('/v1/me', { reportOptIn: !me.profile?.report_opt_in });
                  await refreshMe();
                } catch (e) {
                  setError(apiError(e));
                }
              }}
            />
          </section>
        )}

        <section className="z-card z-stack">
          <h2 className="card-title">Download my data</h2>
          <p className="z-muted small">
            A copy of everything Zeno holds about you, as a JSON file. Receipt photos are never stored, so
            none are included.
          </p>
          <button
            type="button"
            className="z-btn z-btn--block z-btn--quiet"
            onClick={async () => {
              setError(null);
              try {
                downloadBlob(await api.download('/v1/me/export'), 'zeno-export.json');
              } catch (e) {
                setError(apiError(e));
              }
            }}
          >
            <Icon name="download" /> Download
          </button>
        </section>

        <SuperiorNiko />

        <AdChoices />

        <p className="z-muted small">
          Questions about your data, or want something corrected? Email{' '}
          <a href="mailto:zeno-support@app.midnightpoetry.studio">zeno-support@app.midnightpoetry.studio</a>.
        </p>

        <section className="z-card z-stack">
          <h2 className="card-title">Delete my account</h2>
          <p className="z-muted small">
            Deletes your account and the bills you own. Bills other people added you to stay with them, with
            you shown by name only. Any Plus subscription is cancelled at the same time, so you won’t be
            charged again.
          </p>
          <button
            type="button"
            className="z-btn z-btn--block z-btn--danger"
            onClick={() => setDeleting(true)}
          >
            Delete my account
          </button>
        </section>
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
          <p>This can’t be undone. Type DELETE to confirm.</p>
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
          <input
            className="z-input z-mono"
            aria-label="Type DELETE to confirm"
            autoCapitalize="characters"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          <div className="btn-pair">
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => setDeleting(false)}
            >
              Keep my account
            </button>
            <button className="z-btn z-btn--block z-btn--danger" disabled={confirm !== 'DELETE'}>
              Delete forever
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
    <form className="z-card z-stack" onSubmit={save} noValidate>
      <h2 className="card-title">Change password</h2>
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
        className="z-btn z-btn--block z-btn--quiet"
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
    <section className="z-card z-stack" ref={showNiko}>
      <h2 className="card-title">Superior Niko</h2>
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
    <section className="z-stack" aria-labelledby="bills-h">
      <h2 id="bills-h" className="section-label">
        Bills
      </h2>
      <div className="z-card z-row">
        <span className="settings-text" id="show-currency-l">
          <strong>Currency and conversion</strong>
          <span className="z-muted small">
            Show it on Check for every bill. It shows by itself when a receipt isn’t in your currency.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          className="z-switch"
          aria-checked={showCurrency}
          aria-labelledby="show-currency-l"
          onClick={() => setShowCurrency(!showCurrency)}
        />
      </div>
    </section>
  );
}
