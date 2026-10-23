import { useEffect, useState, type FormEvent } from 'react';
import { Notice, PageTitle, ReasonDialog, SkeletonRows, fmtDate } from '../components';
import { api, ROLE_LABEL, type Role } from '../lib/clients';
import { useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including limits, promos, staff and granting Plus.',
  support: 'Look up accounts (emails masked) and view promo codes.',
  compliance: 'PDPA requests, audit log and account lookups.',
  viewer: 'Read-only overview, limits and promo codes.',
};

export function StaffPage() {
  const { session } = useAdmin();
  const [staff, setStaff] = useState<
    { user_id: string; role: Role; created_at: string; email: string | null }[] | null
  >(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('support');
  const [pending, setPending] = useState<null | { type: 'invite' } | { type: 'remove'; id: string }>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = () =>
    api
      .get<{ staff: { user_id: string; role: Role; created_at: string; email: string | null }[] }>(
        '/v1/admin/staff',
      )
      .then((r) => setStaff(r.staff))
      .catch((e) => setError(apiError(e)));
  useEffect(() => {
    load();
  }, []);

  function invite(e: FormEvent) {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return;
    setPending({ type: 'invite' });
  }

  return (
    <div className="page">
      <PageTitle
        title="Staff"
        sub="Staff sign in with their email and authenticator app (an email code the first time, to set it up). Invites work once and expire after 24 hours."
      />
      <Notice error={error} ok={ok} />
      <div className="grid2 wide-left">
        <section className="z-card">
          <h2 className="card-title">People with access</h2>
          {staff === null ? (
            <SkeletonRows rows={3} cols={3} />
          ) : (
            <table className="z-table">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Role</th>
                  <th scope="col">Since</th>
                  <th scope="col">
                    <span className="z-sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {staff.map((s) => (
                  <tr key={s.user_id}>
                    <td>
                      <span className="ident">{s.email ?? `${s.user_id.slice(0, 8)}…`}</span>
                      {s.user_id === session?.user.id && <span className="sub">You</span>}
                    </td>
                    <td>{ROLE_LABEL[s.role]}</td>
                    <td>{fmtDate(s.created_at)}</td>
                    <td>
                      {s.user_id !== session?.user.id && (
                        <button
                          type="button"
                          className="z-btn z-btn--xs z-btn--quiet"
                          onClick={() => setPending({ type: 'remove', id: s.user_id })}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <form className="z-card z-stack" onSubmit={invite}>
          <h2 className="card-title">Invite someone</h2>
          <label className="z-field" htmlFor="s-email">
            Their email
            <input
              id="s-email"
              className="z-input"
              type="email"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          <fieldset className="roles">
            <legend className="strong small">Role</legend>
            {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
              <label key={r} className="role-opt">
                <input type="radio" name="role" checked={role === r} onChange={() => setRole(r)} />
                <span>
                  <strong>{ROLE_LABEL[r]}</strong>
                  <span className="block tiny z-muted">{ROLE_HELP[r]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <button className="z-btn z-btn--block">Send invite</button>
        </form>
      </div>
      <ReasonDialog
        open={!!pending}
        danger={pending?.type === 'remove'}
        title={pending?.type === 'invite' ? `Invite ${email} as ${ROLE_LABEL[role]}` : 'Remove admin access'}
        confirmLabel={pending?.type === 'invite' ? 'Send invite' : 'Remove'}
        onCancel={() => setPending(null)}
        onConfirm={async (reason) => {
          if (!pending) return;
          try {
            if (pending.type === 'invite') {
              await api.post('/v1/admin/invites', { email: email.trim(), role, reason });
              setOk(`Invite sent to ${email.trim()}.`);
              setEmail('');
            } else {
              await api.del(`/v1/admin/staff/${pending.id}`, { reason });
              setOk('Access removed.');
            }
            setPending(null);
            await load();
          } catch (e) {
            setPending(null);
            setError(apiError(e));
          }
        }}
      />
    </div>
  );
}
