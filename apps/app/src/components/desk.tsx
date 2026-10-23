import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon } from './Icon';

/**
 * Shared pieces of the desktop (Plus) shell. Screens that also run on the
 * phone (settings, the Check/Split/Share flow) ask `useInDesk()` and render
 * their desktop form inside the shell: no phone header, no bottom bar.
 */
export interface Crumb {
  label: string;
  to?: string;
}

interface DeskChrome {
  setCrumbs: (c: Crumb[]) => void;
  setTopExtra: (n: ReactNode) => void;
}

const DeskContext = createContext<DeskChrome | null>(null);
export const DeskProvider = DeskContext.Provider;

export function useInDesk(): boolean {
  return useContext(DeskContext) !== null;
}

/** Sets the breadcrumb (and anything extra, like the step indicator) in the top bar. */
export function useDeskTop(crumbs: Crumb[], extra?: ReactNode) {
  const ctx = useContext(DeskContext);
  const key = JSON.stringify(crumbs);
  useEffect(() => {
    if (!ctx) return;
    ctx.setCrumbs(JSON.parse(key) as Crumb[]);
    ctx.setTopExtra(extra ?? null);
    return () => ctx.setTopExtra(null);
  }, [ctx, key, extra]);
}

export function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="desk-crumbs">
      <ol>
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={`${c.label}-${i}`}>
              {c.to && !last ? (
                <Link to={c.to}>{c.label}</Link>
              ) : (
                <span aria-current={last ? 'page' : undefined}>{c.label}</span>
              )}
              {!last && (
                <span className="desk-crumb-sep" aria-hidden="true">
                  ›
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The one page header used on every desktop page: title on the left, actions on the right. */
export function DeskPage({
  crumbs,
  title,
  eyebrow,
  sub,
  actions,
  topExtra,
  children,
}: {
  crumbs?: Crumb[];
  title: ReactNode;
  eyebrow?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  topExtra?: ReactNode;
  children: ReactNode;
}) {
  useDeskTop(crumbs ?? [{ label: typeof title === 'string' ? title : '' }], topExtra);
  return (
    <div className="desk-page">
      <header className="desk-head">
        <div className="desk-head-text">
          {eyebrow && <p className="desk-eyebrow">{eyebrow}</p>}
          <h1 className="z-display desk-title">{title}</h1>
          {sub && <p className="desk-sub">{sub}</p>}
        </div>
        {actions && <div className="desk-actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

// ---- Standard loading and error states

export function Skel({ w = '100%', h = 12, r = 8 }: { w?: number | string; h?: number; r?: number }) {
  return <span className="skel" style={{ width: w, height: h, borderRadius: r }} aria-hidden="true" />;
}

export function SkeletonKpis({ count = 4 }: { count?: number }) {
  return (
    <div className="kpis" role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="z-card kpi">
          <Skel w="50%" />
          <Skel w={`${40 + ((i * 17) % 35)}%`} h={34} />
          <Skel w="40%" h={10} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonTable({ rows = 6, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="skel-table" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel-row">
          <Skel w={56} />
          <Skel w={30} h={30} r={9} />
          <Skel w={`${30 + ((i * 13) % 25)}%`} />
          <Skel w={70} />
          <Skel w={70} />
          <Skel w={60} h={22} r={99} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonCard({ lines = 4 }: { lines?: number }) {
  return (
    <div className="skel-card" role="status" aria-label="Loading">
      <Skel w="40%" h={14} />
      {Array.from({ length: lines }, (_, i) => (
        <Skel key={i} w={`${90 - ((i * 15) % 40)}%`} />
      ))}
    </div>
  );
}

/** An error that stays inside its card, with Try again, so the rest of the page keeps working. */
export function SectionError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="section-error" role="alert">
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="z-btn z-btn--sm z-btn--soft" onClick={onRetry}>
          <Icon name="history" size={16} /> Try again
        </button>
      )}
    </div>
  );
}

// ---- Toast ("Saved")

const TOAST = 'zeno:toast';
export function toast(message: string) {
  window.dispatchEvent(new CustomEvent(TOAST, { detail: message }));
}
export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const on = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      clearTimeout(t);
      t = setTimeout(() => setMsg(null), 3000);
    };
    window.addEventListener(TOAST, on);
    return () => {
      window.removeEventListener(TOAST, on);
      clearTimeout(t);
    };
  }, []);
  return (
    <div className="desk-toast-host" aria-live="polite">
      {msg && (
        <p className="desk-toast" key={msg}>
          <Icon name="check" size={16} /> {msg}
        </p>
      )}
    </div>
  );
}
