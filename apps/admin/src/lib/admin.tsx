import { ApiRequestError, mfaState } from '@zeno/ui';
import type { Session } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, supabase, type Role } from './clients';

export type Stage = 'loading' | 'signed-out' | 'not-staff' | 'problem' | 'enrol' | 'challenge' | 'ready';

/** Why the staff check couldn't finish (shown instead of a misleading "no access"). */
export interface Problem {
  code: string;
  status: number | null;
}

function toProblem(e: unknown): Problem {
  if (e instanceof ApiRequestError) return { code: e.code, status: e.status };
  return { code: 'network', status: null };
}
const isNotStaff = (e: unknown) =>
  e instanceof ApiRequestError && e.status === 403 && e.code === 'admin_only';

interface AdminState {
  stage: Stage;
  session: Session | null;
  role: Role | null;
  email: string | null;
  problem: Problem | null;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<AdminState | null>(null);

/**
 * Works out where a staff member is in sign-in:
 * email code → (staff check) → authenticator set-up or code → AAL2 → portal.
 */
export function AdminProvider({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<Stage>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    setSession(data.session);
    if (!data.session || data.session.user.is_anonymous) {
      setStage('signed-out');
      setRole(null);
      return;
    }
    setEmail(data.session.user.email ?? null);
    setProblem(null);
    const mfa = await mfaState(supabase);
    if (mfa.required) {
      setStage('challenge');
      return;
    }
    if (!mfa.enrolled) {
      try {
        const s = await api.get<{ staff: boolean; email: string | null }>('/v1/admin/status');
        if (s.email) setEmail(s.email);
        setStage(s.staff ? 'enrol' : 'not-staff');
      } catch (e) {
        setProblem(toProblem(e));
        setStage('problem');
      }
      return;
    }
    try {
      const s = await api.get<{ role: Role; email: string }>('/v1/admin/session');
      setRole(s.role);
      setStage('ready');
    } catch (e) {
      if (isNotStaff(e)) setStage('not-staff');
      else {
        setProblem(toProblem(e));
        setStage('problem');
      }
    }
  }, []);

  useEffect(() => {
    refresh();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setSession(null);
        setRole(null);
        setStage('signed-out');
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [refresh]);

  // Admin sessions end after 30 minutes without activity.
  useEffect(() => {
    if (stage !== 'ready') return;
    let last = Date.now();
    const bump = () => (last = Date.now());
    const events = ['pointerdown', 'keydown'] as const;
    events.forEach((e) => window.addEventListener(e, bump));
    const t = window.setInterval(() => {
      if (Date.now() - last > 30 * 60 * 1000) supabase.auth.signOut();
    }, 60 * 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      window.clearInterval(t);
    };
  }, [stage]);

  const value = useMemo<AdminState>(
    () => ({
      stage,
      session,
      role,
      email,
      problem,
      refresh,
      async signOut() {
        await supabase.auth.signOut();
      },
    }),
    [stage, session, role, email, problem, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAdmin(): AdminState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAdmin outside AdminProvider');
  return v;
}

export function can(role: Role | null, ...allowed: Role[]): boolean {
  return !!role && allowed.includes(role);
}
