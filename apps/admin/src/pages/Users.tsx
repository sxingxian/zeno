import { useEffect, useState, type FormEvent } from 'react';
import { Notice, PageTitle, ReasonDialog, fmtDate } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

interface User {
  id: string;
  email: string | null;
  createdAt: string;
  lastSignInAt: string | null;
  entitlement: {
    tier: string;
    source: string;
    status: string;
    current_period_end: string | null;
    stripe_mode?: string | null;
  } | null;
}

const SOURCE: Record<string, string> = {
  stripe: 'Stripe',
  app_store: 'App Store',
  play: 'Google Play',
  promo: 'Promo',
  admin: 'Granted by staff',
};

export function UsersPage() {
  const { role } = useAdmin();
  const owner = can(role, 'owner');
  const [users, setUsers] = useState<User[] | null>(null);
  const [email, setEmail] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [action, setAction] = useState<{ kind: 'grant' | 'revoke' | 'mfa'; user: User } | null>(null);
  const [months, setMonths] = useState(1);

  async function load(p = page, q = '') {
    setError(null);
    try {
      const qs = q ? `email=${encodeURIComponent(q)}` : `page=${p}`;
      setUsers((await api.get<{ users: User[] }>(`/v1/admin/users?${qs}`)).users);
    } catch (e) {
      setError(apiError(e));
    }
  }
  useEffect(() => {
    load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function search(e: FormEvent) {
    e.preventDefault();
    load(1, email.trim());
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
          action.kind === 'grant' ? { tier: 'paid', months, reason } : { tier: 'free', reason },
        );
        setOk(
          action.kind === 'grant'
            ? `Plus granted for ${months} month${months === 1 ? '' : 's'}.`
            : 'Moved to Free.',
        );
      }
      setAction(null);
      await load(page, email.trim());
    } catch (e) {
      setAction(null);
      setError(apiError(e));
    }
  }

  return (
    <div className="page">
      <PageTitle
        title="Users and subscriptions"
        sub={
          role === 'support'
            ? 'Emails are masked for the Support role. Every lookup is logged.'
            : 'Every lookup is logged.'
        }
      />
      <form className="z-row search" onSubmit={search}>
        <label className="z-sr" htmlFor="q">
          Find by exact email
        </label>
        <input
          id="q"
          className="z-input"
          type="email"
          placeholder="Find by exact email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button className="z-btn">Find</button>
        {email && (
          <button
            type="button"
            className="z-btn z-btn--quiet"
            onClick={() => {
              setEmail('');
              load(1);
            }}
          >
            Clear
          </button>
        )}
      </form>
      <Notice error={error} ok={ok} />
      <section className="z-card">
        {users === null ? (
          <span className="z-spinner" role="status" aria-label="Loading" />
        ) : users.length === 0 ? (
          <p className="z-muted">No accounts found.</p>
        ) : (
          <div className="z-scroll-x">
            <table className="z-table">
              <thead>
                <tr>
                  <th scope="col">Email</th>
                  <th scope="col">Joined</th>
                  <th scope="col">Last sign-in</th>
                  <th scope="col">Plan</th>
                  <th scope="col">Billing</th>
                  {owner && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const paid =
                    u.entitlement?.tier === 'paid' &&
                    ['active', 'trialing', 'past_due'].includes(u.entitlement.status);
                  return (
                    <tr key={u.id}>
                      <td>
                        <span className="z-mono small">{u.email ?? '—'}</span>
                      </td>
                      <td>{fmtDate(u.createdAt)}</td>
                      <td>{fmtDate(u.lastSignInAt)}</td>
                      <td>
                        {paid ? (
                          <span className="z-chip z-chip--good">Plus</span>
                        ) : (
                          <span className="z-chip">Free</span>
                        )}
                        {u.entitlement?.stripe_mode === 'test' && (
                          <span className="z-chip z-chip--warn">Test</span>
                        )}
                      </td>
                      <td className="small">
                        {u.entitlement
                          ? `${SOURCE[u.entitlement.source] ?? u.entitlement.source} · ${u.entitlement.status}`
                          : '—'}
                        {u.entitlement?.current_period_end && (
                          <span className="block z-muted tiny">
                            until {fmtDate(u.entitlement.current_period_end)}
                          </span>
                        )}
                      </td>
                      {owner && (
                        <td>
                          <div className="z-row wrap">
                            {paid ? (
                              u.entitlement?.source === 'admin' || u.entitlement?.source === 'promo' ? (
                                <button
                                  type="button"
                                  className="z-btn z-btn--sm z-btn--quiet"
                                  onClick={() => setAction({ kind: 'revoke', user: u })}
                                >
                                  Move to Free
                                </button>
                              ) : null
                            ) : (
                              <button
                                type="button"
                                className="z-btn z-btn--sm z-btn--quiet"
                                onClick={() => setAction({ kind: 'grant', user: u })}
                              >
                                Grant Plus
                              </button>
                            )}
                            <button
                              type="button"
                              className="z-btn z-btn--sm z-btn--quiet"
                              onClick={() => setAction({ kind: 'mfa', user: u })}
                            >
                              Reset authenticator
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!email && users && (
          <div className="z-row pager">
            <button
              type="button"
              className="z-btn z-btn--sm z-btn--quiet"
              disabled={page <= 1}
              onClick={() => {
                setPage(page - 1);
                load(page - 1);
              }}
            >
              Previous
            </button>
            <span className="small">Page {page}</span>
            <button
              type="button"
              className="z-btn z-btn--sm z-btn--quiet"
              disabled={users.length === 0}
              onClick={() => {
                setPage(page + 1);
                load(page + 1);
              }}
            >
              Next
            </button>
          </div>
        )}
      </section>
      <p className="z-muted small">
        Stripe, App Store and Google Play subscriptions are managed by their stores. Staff can only grant or
        remove Plus they granted.
      </p>
      <ReasonDialog
        open={!!action}
        title={
          action?.kind === 'grant'
            ? 'Grant Plus'
            : action?.kind === 'revoke'
              ? 'Move to Free'
              : 'Reset authenticator'
        }
        danger={action?.kind === 'mfa'}
        confirmLabel={action?.kind === 'mfa' ? 'Remove authenticator' : 'Save'}
        summary={
          action?.kind === 'grant' ? (
            <label className="z-field" htmlFor="months">
              Months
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
