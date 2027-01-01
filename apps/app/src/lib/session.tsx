import type { Session } from '@supabase/supabase-js';
import { applyTheme, mfaState, readTheme, type ThemePreference } from '@zeno/ui';
import { applyAppIcon } from './icon';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, supabase } from './clients';
import { forgetLinks } from './links';
import type { Me } from './types';

interface SessionState {
  ready: boolean;
  session: Session | null;
  me: Me | null;
  /** True when signed in with a real account (not a guest). */
  signedIn: boolean;
  isGuest: boolean;
  needsMfa: boolean;
  theme: ThemePreference;
  setTheme(t: ThemePreference): void;
  refreshMe(): Promise<Me | null>;
  /** Start an anonymous guest session (Turnstile token required by Supabase when captcha is on). */
  startGuest(captchaToken?: string): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [needsMfa, setNeedsMfa] = useState(false);
  const [theme, setThemeState] = useState<ThemePreference>(readTheme());

  const refreshMe = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      setMe(null);
      return null;
    }
    const mfa = await mfaState(supabase);
    setNeedsMfa(mfa.required);
    if (mfa.required) return null;
    try {
      const next = await api.get<Me>('/v1/me');
      setMe(next);
      if (next.profile?.theme) {
        setThemeState(next.profile.theme);
        applyTheme(next.profile.theme);
      }
      return next;
    } catch {
      setMe(null);
      return null;
    }
  }, []);

  // Home Screen and tab icon follow the chosen app icon (and its night version in dark mode).
  const appIcon = me?.profile?.app_icon;
  useEffect(() => {
    applyAppIcon(appIcon, theme);
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyAppIcon(appIcon, theme);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [appIcon, theme]);

  // An API call refused because the terms must be accepted first: reload, so the accept screen shows.
  useEffect(() => {
    const on = () => void refreshMe();
    window.addEventListener('zeno:terms-required', on);
    return () => window.removeEventListener('zeno:terms-required', on);
  }, [refreshMe]);

  useEffect(() => {
    applyTheme(theme);
    let alive = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!alive) return;
      setSession(data.session);
      if (data.session) await refreshMe();
      setReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_OUT') {
        setMe(null);
        setNeedsMfa(false);
      }
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<SessionState>(
    () => ({
      ready,
      session,
      me,
      signedIn: !!session && !session.user.is_anonymous && !needsMfa,
      isGuest: !session || !!session.user.is_anonymous,
      needsMfa,
      theme,
      setTheme(t) {
        setThemeState(t);
        applyTheme(t);
        if (session && !session.user.is_anonymous) {
          api.patch('/v1/me', { theme: t }).catch(() => undefined);
        }
      },
      refreshMe,
      async startGuest(captchaToken) {
        const { data } = await supabase.auth.getSession();
        if (data.session) return;
        const { error } = await supabase.auth.signInAnonymously({
          options: captchaToken ? { captchaToken } : undefined,
        });
        if (error) throw error;
        await refreshMe();
      },
      async signOut() {
        await supabase.auth.signOut();
        forgetLinks();
        // An unsaved bill is this person's: it isn't shown to whoever uses the phone next.
        window.dispatchEvent(new Event('zeno:signed-out'));
        setMe(null);
      },
    }),
    [ready, session, me, needsMfa, theme, refreshMe],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

/** The signed-in person's own profile picture link, if they set one. */
export function useMyAvatar(): string | null {
  return useSession().me?.profile?.avatar_url ?? null;
}
