import { useEffect, useState, type FormEvent } from 'react';
import { Icon, Notice, PageTitle, ReasonDialog, SkeletonRows, fmtDate } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

interface Entitlement {
  tier: string;
  source: string;
  status: string;
  current_period_end: string | null;
  stripe_mode?: string | null;
  lifetime?: boolean;
}
interface User {
  id: string;
  email: string | null;
  createdAt: string;
  lastSignInAt: string | null;
  entitlement: Entitlement | null;
}

const SOURCE: Record<string, string> = {
  stripe: 'Stripe',
  app_store: 'App Store',
  play: 'Google Play',
  promo: 'Promo code',
  admin: 'Granted by staff',
};
const STATUS: Record<string, string> = {
  active: 'active',
  trialing: 'trial',
  past_due: 'payment due',
  canceled: 'cancelled',
  expired: 'expired',
};

type Action = { kind: 'grant' | 'lifetime' | 'revoke' | 'mfa'; user: User };

function plan(e: Entitlement | null) {
  const live = !!e && e.tier === 'paid' && ['active', 'trialing', 'past_due'].includes(e.status);
  const expired =
    live && !e!.lifetime && !!e!.current_period_end && Date.parse(e!.current_period_end) < Date.now();
  const paid = live && !expired;
  return {
    paid,
    lifetime: paid && !!e!.lifetime,
    pastDue: paid && e!.status === 'past_due',
    staffMade: !!e && (e.source === 'admin' || e.source === 'promo'),
  };
}

export function UsersPage() {
  const { role } = useAdmin();
  const owner = can(role, 'owner');
  const [users, setUsers] = useState<User[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [email, setEmail] = useState('');
  const [searched, setSearched] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [months, setMonths] = useState(1);

  async function load(p = page, q = searched) {
    setError(null);
    try {
      const qs = q ? `email=${encodeURIComponent(q)}` : `page=${p}`;
      const res = await api.get<{ users: User[]; hasMore?: boolean }>(`/v1/admin/users?${qs}`);
      const list = res.users;
      setUsers(list);
      setHasMore(!!res.hasMore);
      setSelected((s) => (s && list.some((u) => u.id === s) ? s : (list[0]?.id ?? null)));
    } catch (e) {
      setError(apiError(e));
    }
  }
  useEffect(() => {
    load(1, '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function search(e: FormEvent) {
    e.preventDefault();
    const q = email.trim();
    setSearched(q);
    setPage(1);
    load(1, q);
  }

  async function confirm(reason: string) {
    if (!action) return;
    try {
      if (action.kind === 'mfa') {
        await api.post(`/v1/admin/users/${action.user.id}/reset-mfa`, { reason });
        setOk('Authenticator removed. They sign in with an email code and can set up a new one.');
      } else {
        await api.post(
          `/v1/admin/users/${action.user.id}/entitlement`,
          action.kind === 'grant'
            ? { tier: 'paid', months, reason }
            : action.kind === 'lifetime'
              ? { tier: 'paid', lifetime: true, reason }
              : { tier: 'free', reason },
        );
        setOk(
          action.kind === 'grant'
            ? `Plus granted for ${months} month${months === 1 ? '' : 's'}.`
            : action.kind === 'lifetime'
              ? 'Lifetime Plus granted. Any subscription stops renewing at the end of its period.'
              : 'Moved to Free.',
        );
      }
      setAction(null);
      await load();
    } catch (e) {
      setAction(null);
      setError(apiError(e));
    }
  }

  const current = users?.find((u) => u.id === selected) ?? null;
  const cp = plan(current?.entitlement ?? null);

  return (
    <div className="page">
      <PageTitle
        title="Users and subscriptions"
        sub={
          role === 'support'
            ? 'Emails are masked for the Support role. Every lookup is written to the audit log.'
            : 'Every lookup is written to the audit log. Receipt contents are never shown here.'
        }
      />
      <form className="filters" onSubmit={search} role="search">
        <div className="searchbox">
          <Icon name="search" />
          <label className="z-sr" htmlFor="q">
            Find by exact email
          </label>
          <input
            id="q"
            className="z-input"
            type="email"
            placeholder="Find an account by its exact email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <button className="z-btn z-btn--sm">Find</button>
        {searched && (
          <button
            type="button"
            className="z-btn z-btn--sm z-btn--quiet"
            onClick={() => {
              setEmail('');
              setSearched('');
              load(1, '');
            }}
          >
            Show everyone
          </button>
        )}
      </form>
      <Notice error={error} ok={ok} />
      <div className="grid2 wide-left">
        <section className="z-card">
          {users === null ? (
            <SkeletonRows rows={6} cols={4} />
          ) : users.length === 0 ? (
            <p className="z-muted">{searched ? `No account uses ${searched}.` : 'No accounts yet.'}</p>
          ) : (
            <div className="z-scroll-x">
              <table className="z-table">
                <thead>
                  <tr>
                    <th scope="col">Account</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Joined</th>
                    <th scope="col">Last active</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const p = plan(u.entitlement);
                    const on = u.id === selected;
                    return (
                      <tr
                        key={u.id}
                        className={`clickable${on ? ' is-selected' : ''}`}
                        onClick={() => setSelected(u.id)}
                      >
                        <td>
                          <button
                            type="button"
                            className="link-btn ident"
                            aria-pressed={on}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelected(u.id);
                            }}
                          >
                            {u.email ?? 'No email'}
                          </button>
                          <span className="sub">
                            {u.id.slice(0, 6)}…{u.id.slice(-4)}
                          </span>
                        </td>
                        <td>
                          <span className="chips">
                            {p.lifetime ? (
                              <span className="z-chip z-chip--life">Lifetime</span>
                            ) : p.paid ? (
                              <span className={`z-chip ${p.pastDue ? 'z-chip--warn' : 'z-chip--plus'}`}>
                                {p.pastDue ? 'Plus · payment due' : 'Plus'}
                              </span>
                            ) : (
                              <span className="z-chip z-chip--soft">Free</span>
                            )}
                            {u.entitlement?.stripe_mode === 'test' && (
                              <span className="z-chip z-chip--warn">Test</span>
                            )}
                          </span>
                        </td>
                        <td className="nowrap">{fmtDate(u.createdAt)}</td>
                        <td className="nowrap">{fmtDate(u.lastSignInAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {/* Paging only when there's more than one page. */}
          {!searched && users && (page > 1 || hasMore) && (
            <div className="table-foot">
              <span>Page {page}</span>
              <span className="z-row">
                <button
                  type="button"
                  className="z-btn z-btn--xs z-btn--quiet"
                  disabled={page <= 1}
                  onClick={() => {
                    setPage(page - 1);
                    load(page - 1, '');
                  }}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="z-btn z-btn--xs z-btn--quiet"
                  disabled={!hasMore}
                  onClick={() => {
                    setPage(page + 1);
                    load(page + 1, '');
                  }}
                >
                  Next
                </button>
              </span>
            </div>
          )}
        </section>

        <section className="z-card detail" aria-live="polite">
          {!current ? (
            <p className="detail-empty">Choose an account to see its plan and actions.</p>
          ) : (
            <>
              <div>
                <h2 className="detail-title">{current.email ?? 'No email'}</h2>
                <p className="tiny z-muted">
                  {current.id} · joined {fmtDate(current.createdAt)}
                </p>
              </div>
              <dl className="kv">
                <dt>Plan</dt>
                <dd>{cp.lifetime ? 'Plus, lifetime' : cp.paid ? 'Plus' : 'Free'}</dd>
                <dt>Billing</dt>
                <dd>
                  {current.entitlement?.source
                    ? `${SOURCE[current.entitlement.source] ?? current.entitlement.source} · ${STATUS[current.entitlement.status] ?? current.entitlement.status}`
                    : '—'}
                  {current.entitlement?.stripe_mode === 'test' && ' · test mode'}
                </dd>
                <dt>{cp.lifetime ? 'Ends' : 'Renews or ends'}</dt>
                <dd>
                  {cp.lifetime
                    ? 'Never'
                    : current.entitlement?.current_period_end
                      ? fmtDate(current.entitlement.current_period_end)
                      : '—'}
                </dd>
                <dt>Last active</dt>
                <dd>{fmtDate(current.lastSignInAt)}</dd>
              </dl>
              <p className="z-note small">
                Receipt contents are hidden for every role. Stripe, App Store and Google Play subscriptions
                are changed by the person in their store; staff can only remove Plus that was granted here or
                by a code.
              </p>
              {owner && (
                <div className="detail-actions">
                  {!cp.paid && (
                    <button
                      type="button"
                      className="z-btn z-btn--sm z-btn--quiet"
                      onClick={() => setAction({ kind: 'grant', user: current })}
                    >
                      Grant Plus for a few months…
                    </button>
                  )}
                  {!cp.lifetime && (
                    <button
                      type="button"
                      className="z-btn z-btn--sm z-btn--quiet"
                      onClick={() => setAction({ kind: 'lifetime', user: current })}
                    >
                      Grant lifetime Plus…
                    </button>
                  )}
                  {cp.paid && cp.staffMade && (
                    <button
                      type="button"
                      className="z-btn z-btn--sm z-btn--quiet"
                      onClick={() => setAction({ kind: 'revoke', user: current })}
                    >
                      Move to Free…
                    </button>
                  )}
                  <button
                    type="button"
                    className="z-btn z-btn--sm z-btn--soft-danger"
                    onClick={() => setAction({ kind: 'mfa', user: current })}
                  >
                    Reset two-factor…
                  </button>
                  <p className="tiny z-muted">
                    Each action asks for a reason and is written to the audit log.
                  </p>
                </div>
              )}
            </>
          )}
        </section>
      </div>
      <ReasonDialog
        open={!!action}
        title={
          action?.kind === 'grant'
            ? 'Grant Plus'
            : action?.kind === 'lifetime'
              ? 'Grant lifetime Plus'
              : action?.kind === 'revoke'
                ? 'Move to Free'
                : 'Reset two-factor'
        }
        danger={action?.kind === 'mfa'}
        confirmLabel={action?.kind === 'mfa' ? 'Remove authenticator' : 'Save'}
        summary={
          action?.kind === 'grant' ? (
            <label className="z-field" htmlFor="months">
              Months of Plus
              <input
                id="months"
                className="z-input"
                type="number"
                min={1}
                max={36}
                value={months}
                onChange={(e) => setMonths(Math.min(36, Math.max(1, Number(e.target.value) || 1)))}
              />
            </label>
          ) : action?.kind === 'lifetime' ? (
            <p className="small">
              {action.user.email ?? 'This account'} keeps Plus for good. If they pay for a subscription, it
              stops renewing at the end of the period they’ve paid for.
            </p>
          ) : action?.kind === 'mfa' ? (
            <p className="small">
              Only do this after checking who they are. They’ll sign in with an email code alone until they
              set up a new authenticator.
            </p>
          ) : null
        }
        onCancel={() => setAction(null)}
        onConfirm={confirm}
      />
    </div>
  );
}
