import { DateField, todayIso } from '@zeno/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { Icon, Notice, PageTitle, ReasonDialog, fmtDate } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

type Kind = 'months_free' | 'tier_upgrade' | 'lifetime' | 'bonus_scans';
interface Promo {
  id: string;
  code_hint: string;
  label: string;
  kind: Kind;
  value: number;
  max_redemptions: number | null;
  redeemed_count: number;
  expires_at: string | null;
  active: boolean;
  created_at: string;
}

const GIVES: Record<Kind, (v: number) => string> = {
  months_free: (v) => `${v} month${v === 1 ? '' : 's'} of Plus free`,
  tier_upgrade: (v) => `Plus for ${v} month${v === 1 ? '' : 's'}`,
  lifetime: () => 'Lifetime Plus',
  bonus_scans: (v) => `${v} bonus scans`,
};

const KINDS: { id: Exclude<Kind, 'bonus_scans'>; title: string; help: string }[] = [
  { id: 'months_free', title: 'Months of Plus free', help: 'Adds free months, on top of any time left' },
  { id: 'tier_upgrade', title: 'Plus for a set time', help: 'Plus for a fixed number of months' },
  { id: 'lifetime', title: 'Lifetime Plus', help: 'Plus for good. Any subscription stops renewing' },
];

function status(p: Promo): { label: string; tone: string } {
  if (p.max_redemptions != null && p.redeemed_count >= p.max_redemptions)
    return { label: 'Used up', tone: 'z-chip--soft' };
  if (p.expires_at && Date.parse(p.expires_at) < Date.now()) return { label: 'Ended', tone: 'z-chip--soft' };
  if (!p.active) return { label: 'Paused', tone: 'z-chip--soft' };
  if (p.expires_at) {
    const days = Math.ceil((Date.parse(p.expires_at) - Date.now()) / 864e5);
    if (days <= 14) return { label: `Ends in ${days} day${days === 1 ? '' : 's'}`, tone: 'z-chip--warn' };
  }
  return { label: 'Active', tone: 'z-chip--good' };
}

const EMPTY = {
  label: '',
  kind: 'months_free' as Exclude<Kind, 'bonus_scans'>,
  value: 1,
  maxRedemptions: '',
  expires: null as string | null,
};

export function PromosPage() {
  const { role } = useAdmin();
  const owner = can(role, 'owner');
  const [promos, setPromos] = useState<Promo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ code: string; label: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [form, setForm] = useState(EMPTY);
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
          value: form.kind === 'lifetime' ? 1 : form.value,
          maxRedemptions: form.maxRedemptions ? Number(form.maxRedemptions) : null,
          // A code works until the end of its last day, Singapore time.
          expiresAt: form.expires ? new Date(`${form.expires}T23:59:59+08:00`).toISOString() : null,
          reason,
        });
        setCreated({ code: r.code, label: form.label.trim() });
        setCopied(false);
        setForm(EMPTY);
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
        sub="A code is shown once, when it’s made. Only a hash is stored, so a lost code can’t be recovered: make a new one."
      />
      <Notice error={error} />
      {created && (
        <section className="z-card created" role="status">
          <div>
            <p className="small z-muted">{created.label} · copy it now, it won’t be shown again</p>
            <p className="big-code">{created.code}</p>
          </div>
          <div className="z-row">
            <button
              type="button"
              className="z-btn z-btn--sm"
              onClick={() =>
                navigator.clipboard
                  ?.writeText(created.code)
                  .then(() => setCopied(true))
                  .catch(() => undefined)
              }
            >
              <Icon name={copied ? 'check' : 'copy'} size={16} />
              {copied ? 'Copied' : 'Copy code'}
            </button>
            <button type="button" className="z-btn z-btn--sm z-btn--quiet" onClick={() => setCreated(null)}>
              Done
            </button>
          </div>
        </section>
      )}

      {owner && (
        <form className="z-card z-stack" onSubmit={submit} aria-labelledby="new-promo">
          <h2 id="new-promo" className="card-title">
            New promo
          </h2>
          <fieldset className="options">
            <legend>What it gives</legend>
            {KINDS.map((k) => (
              <label key={k.id} className="option">
                <input
                  type="radio"
                  name="kind"
                  value={k.id}
                  checked={form.kind === k.id}
                  onChange={() => setForm({ ...form, kind: k.id })}
                />
                <span>
                  <strong>{k.title}</strong>
                  <span>{k.help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="form-row">
            <label className="z-field" htmlFor="p-label">
              Name (staff only)
              <input
                id="p-label"
                className="z-input"
                maxLength={80}
                placeholder="e.g. Launch week"
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                required
              />
            </label>
            {form.kind !== 'lifetime' && (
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
            )}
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
            <div className="z-field">
              <label htmlFor="p-exp">Last day it works</label>
              <DateField
                id="p-exp"
                label="Last day the code works"
                placeholder="No end date"
                value={form.expires}
                min={todayIso('Asia/Singapore')}
                clearable
                presets={[]}
                onChange={(v) => setForm({ ...form, expires: v })}
              />
            </div>
          </div>
          <div className="form-foot">
            <p>
              One use per account. Redemptions are rate-limited per account and network, and creating or
              pausing a code is written to the audit log.
              {form.kind === 'lifetime' && ' Lifetime codes are best kept to a small number of uses.'}
            </p>
            <button className="z-btn z-btn--sm" disabled={form.label.trim().length < 2}>
              Create promo
            </button>
          </div>
        </form>
      )}

      <section className="z-card">
        <div className="card-head">
          <h2 className="card-title">All promos</h2>
        </div>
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
                  <th scope="col">Gives</th>
                  <th scope="col">Redeemed</th>
                  <th scope="col">Last day</th>
                  <th scope="col">Status</th>
                  {owner && (
                    <th scope="col">
                      <span className="z-sr">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {promos.map((p) => {
                  const st = status(p);
                  const share = p.max_redemptions
                    ? Math.min(100, (p.redeemed_count / p.max_redemptions) * 100)
                    : 0;
                  const ended = st.label === 'Ended' || st.label === 'Used up';
                  return (
                    <tr key={p.id}>
                      <td>
                        <span className="ident">{p.code_hint}</span>
                        <span className="sub">{p.label}</span>
                      </td>
                      <td>{GIVES[p.kind](p.value)}</td>
                      <td>
                        <span className="usage tnum">
                          {p.redeemed_count.toLocaleString('en-SG')}
                          {p.max_redemptions
                            ? ` / ${p.max_redemptions.toLocaleString('en-SG')}`
                            : ' · no cap'}
                          {p.max_redemptions != null && (
                            <span className="bar" aria-hidden="true">
                              <i style={{ width: `${share}%` }} />
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="nowrap">{p.expires_at ? fmtDate(p.expires_at) : 'No end date'}</td>
                      <td>
                        <span className={`z-chip ${st.tone}`}>{st.label}</span>
                      </td>
                      {owner && (
                        <td className="num">
                          {!ended && (
                            <button
                              type="button"
                              className="z-btn z-btn--xs z-btn--quiet"
                              onClick={() => setPending({ type: 'toggle', promo: p })}
                            >
                              {p.active ? 'Pause' : 'Resume'}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <ReasonDialog
        open={!!pending}
        title={
          pending?.type === 'create'
            ? 'Create promo code'
            : pending?.type === 'toggle'
              ? pending.promo.active
                ? 'Pause code'
                : 'Resume code'
              : ''
        }
        summary={
          pending?.type === 'create' ? (
            <p className="small">
              <strong>{form.label.trim()}</strong>: {GIVES[form.kind](form.value)}
              {form.maxRedemptions ? `, up to ${form.maxRedemptions} uses` : ', no use limit'}
              {form.expires ? `, until ${fmtDate(`${form.expires}T12:00:00+08:00`)}` : ''}.
            </p>
          ) : undefined
        }
        onCancel={() => setPending(null)}
        onConfirm={confirm}
      />
    </div>
  );
}
