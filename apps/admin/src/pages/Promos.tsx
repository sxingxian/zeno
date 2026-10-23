import { useEffect, useState, type FormEvent } from 'react';
import { Notice, PageTitle, ReasonDialog, fmtDate } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

interface Promo {
  id: string;
  code_hint: string;
  label: string;
  kind: 'months_free' | 'tier_upgrade' | 'bonus_scans';
  value: number;
  max_redemptions: number | null;
  redeemed_count: number;
  expires_at: string | null;
  active: boolean;
  created_at: string;
}

const KIND: Record<Promo['kind'], (v: number) => string> = {
  months_free: (v) => `${v} month${v === 1 ? '' : 's'} of Plus free`,
  tier_upgrade: (v) => `Plus for ${v} month${v === 1 ? '' : 's'}`,
  bonus_scans: (v) => `${v} bonus scans`,
};

export function PromosPage() {
  const { role } = useAdmin();
  const owner = can(role, 'owner');
  const [promos, setPromos] = useState<Promo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [form, setForm] = useState({
    label: '',
    kind: 'months_free' as Promo['kind'],
    value: 1,
    maxRedemptions: '',
    expires: '',
  });
  const [pending, setPending] = useState<null | { type: 'create' } | { type: 'toggle'; promo: Promo }>(null);

  const load = () =>
    api
      .get<{ promos: Promo[] }>('/v1/admin/promos')
      .then((r) => setPromos(r.promos))
      .catch((e) => setError(apiError(e)));
  useEffect(() => {
    load();
  }, []);

  async function confirm(reason: string) {
    if (!pending) return;
    setError(null);
    try {
      if (pending.type === 'create') {
        const r = await api.post<{ code: string }>('/v1/admin/promos', {
          label: form.label.trim(),
          kind: form.kind,
          value: form.value,
          maxRedemptions: form.maxRedemptions ? Number(form.maxRedemptions) : null,
          expiresAt: form.expires ? new Date(`${form.expires}T23:59:59+08:00`).toISOString() : null,
          reason,
        });
        setCreated(r.code);
        setForm({ label: '', kind: 'months_free', value: 1, maxRedemptions: '', expires: '' });
      } else {
        await api.patch(`/v1/admin/promos/${pending.promo.id}`, { active: !pending.promo.active, reason });
      }
      setPending(null);
      await load();
    } catch (e) {
      setPending(null);
      setError(apiError(e));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (form.label.trim().length < 2) return;
    setPending({ type: 'create' });
  }

  return (
    <div className="page">
      <PageTitle
        title="Promo codes"
        sub="Codes are shown once when created. Only a hash is stored, so a lost code can’t be recovered — make a new one."
      />
      <Notice error={error} />
      {created && (
        <section className="z-card created" role="status">
          <p className="small z-muted">New code · copy it now, it won’t be shown again</p>
          <p className="z-mono big-code">{created}</p>
          <div className="z-row">
            <button
              type="button"
              className="z-btn z-btn--sm"
              onClick={() => navigator.clipboard?.writeText(created).catch(() => undefined)}
            >
              Copy
            </button>
            <button type="button" className="z-btn z-btn--sm z-btn--quiet" onClick={() => setCreated(null)}>
              Done
            </button>
          </div>
        </section>
      )}
      <div className="grid2">
        <section className="z-card">
          <h2 className="card-title">Codes</h2>
          {promos === null ? (
            <span className="z-spinner" role="status" aria-label="Loading" />
          ) : promos.length === 0 ? (
            <p className="z-muted">No codes yet.</p>
          ) : (
            <div className="z-scroll-x">
              <table className="z-table">
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">What it gives</th>
                    <th scope="col" className="num">
                      Used
                    </th>
                    <th scope="col">Expires</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {promos.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <span className="z-mono">{p.code_hint}</span>
                        <span className="block tiny z-muted">{p.label}</span>
                      </td>
                      <td className="small">{KIND[p.kind](p.value)}</td>
                      <td className="num z-mono">
                        {p.redeemed_count}
                        {p.max_redemptions ? ` / ${p.max_redemptions}` : ''}
                      </td>
                      <td>{p.expires_at ? fmtDate(p.expires_at) : 'Never'}</td>
                      <td>
                        {owner ? (
                          <button
                            type="button"
                            role="switch"
                            className="z-switch"
                            aria-checked={p.active}
                            aria-label={`${p.label} active`}
                            onClick={() => setPending({ type: 'toggle', promo: p })}
                          />
                        ) : (
                          <span className={`z-chip ${p.active ? 'z-chip--good' : ''}`}>
                            {p.active ? 'Active' : 'Off'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {owner && (
          <form className="z-card z-stack" onSubmit={submit}>
            <h2 className="card-title">New code</h2>
            <label className="z-field" htmlFor="p-label">
              Name (staff only)
              <input
                id="p-label"
                className="z-input"
                maxLength={80}
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                required
              />
            </label>
            <label className="z-field" htmlFor="p-kind">
              Gives
              <select
                id="p-kind"
                className="z-select"
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as Promo['kind'] })}
              >
                <option value="months_free">Months of Plus free</option>
                <option value="tier_upgrade">Plus for a fixed time</option>
              </select>
            </label>
            <label className="z-field" htmlFor="p-value">
              Months
              <input
                id="p-value"
                className="z-input"
                type="number"
                min={1}
                max={36}
                value={form.value}
                onChange={(e) =>
                  setForm({ ...form, value: Math.min(36, Math.max(1, Number(e.target.value) || 1)) })
                }
              />
            </label>
            <div className="two">
              <label className="z-field" htmlFor="p-max">
                Max uses
                <input
                  id="p-max"
                  className="z-input"
                  inputMode="numeric"
                  placeholder="No limit"
                  value={form.maxRedemptions}
                  onChange={(e) =>
                    setForm({ ...form, maxRedemptions: e.target.value.replace(/\D/g, '').slice(0, 6) })
                  }
                />
              </label>
              <label className="z-field" htmlFor="p-exp">
                Expires
                <input
                  id="p-exp"
                  className="z-input"
                  type="date"
                  value={form.expires}
                  onChange={(e) => setForm({ ...form, expires: e.target.value })}
                />
              </label>
            </div>
            <button className="z-btn z-btn--block" disabled={form.label.trim().length < 2}>
              Create code
            </button>
          </form>
        )}
      </div>
      <ReasonDialog
        open={!!pending}
        title={
          pending?.type === 'create'
            ? 'Create promo code'
            : pending?.type === 'toggle'
              ? pending.promo.active
                ? 'Turn off code'
                : 'Turn on code'
              : ''
        }
        onCancel={() => setPending(null)}
        onConfirm={confirm}
      />
    </div>
  );
}
