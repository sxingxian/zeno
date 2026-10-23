import { formatMoney, toCents } from '@zeno/core';
import { useEffect, useMemo, useState } from 'react';
import { Notice, PageTitle, ReasonDialog, fmtDateTime } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

type Period = 'monthly' | 'yearly';
type Mode = 'live' | 'test';
type Audience = 'everyone' | 'staff';
interface Row {
  period: Period;
  amount_cents: number;
  currency: string;
  stripe_price_id: string | null;
  stripe_price_id_test: string | null;
  synced_at: string | null;
  updated_at: string;
}
interface ModeStatus {
  key: boolean;
  webhook: boolean;
  pricesSynced: number;
  pricesTotal: number;
}
interface State {
  prices: Row[];
  stripe: { setting: { mode: Mode; audience: Audience }; modes: Record<Mode, ModeStatus> };
}
interface SaveResult {
  ok: boolean;
  stripe: 'synced' | 'failed' | 'not_configured';
  failed?: string[];
}

const PERIODS: { id: Period; label: string; per: string }[] = [
  { id: 'monthly', label: 'Monthly', per: 'a month' },
  { id: 'yearly', label: 'Yearly', per: 'a year' },
];
const MODES: { id: Mode; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'test', label: 'Test' },
];

type Pending = { kind: 'save' } | { kind: 'sync' } | { kind: 'mode'; mode: Mode; audience: Audience };

export function PricingPage() {
  const { role } = useAdmin();
  const owner = can(role, 'owner');
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Record<Period, string>>({ monthly: '', yearly: '' });
  const [modeDraft, setModeDraft] = useState<{ mode: Mode; audience: Audience }>({
    mode: 'live',
    audience: 'everyone',
  });
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function load() {
    const s = await api.get<State>('/v1/admin/prices');
    setState(s);
    setModeDraft(s.stripe.setting);
    const find = (p: Period) => s.prices.find((r) => r.period === p);
    setDraft({
      monthly: find('monthly') ? (find('monthly')!.amount_cents / 100).toFixed(2) : '',
      yearly: find('yearly') ? (find('yearly')!.amount_cents / 100).toFixed(2) : '',
    });
  }
  useEffect(() => {
    load().catch((e) => setError(apiError(e)));
  }, []);

  const changes = useMemo(() => {
    if (!state) return [];
    return PERIODS.flatMap((p) => {
      const cents = draft[p.id] === '' ? null : toCents(draft[p.id], 'SGD');
      const cur = state.prices.find((r) => r.period === p.id)?.amount_cents ?? null;
      return cents != null && cents !== cur ? [{ period: p.id, amountCents: cents }] : [];
    });
  }, [draft, state]);
  const invalid = PERIODS.some((p) => {
    if (draft[p.id] === '') return false;
    const c = toCents(draft[p.id], 'SGD');
    return c == null || c < 100 || c > 10_000_000;
  });
  const monthly = toCents(draft.monthly || '0', 'SGD') ?? 0;
  const yearly = toCents(draft.yearly || '0', 'SGD') ?? 0;
  const saving = monthly > 0 && yearly > 0 ? Math.round((1 - yearly / (monthly * 12)) * 100) : null;

  const setting = state?.stripe.setting;
  const modes = state?.stripe.modes;
  const anyKey = !!modes && (modes.live.key || modes.test.key);
  const ready = (m: Mode) =>
    !!modes &&
    modes[m].key &&
    modes[m].webhook &&
    modes[m].pricesTotal > 0 &&
    modes[m].pricesSynced === modes[m].pricesTotal;
  const modeChanged =
    !!setting &&
    (modeDraft.mode !== setting.mode ||
      (modeDraft.mode === 'test' && modeDraft.audience !== setting.audience));

  function report(r: SaveResult, what: string) {
    if (r.stripe === 'synced') setOk(`${what} Stripe is up to date.`);
    else if (r.stripe === 'not_configured')
      setOk(
        `${what} No Stripe key is set yet, so nothing was sent. Add the keys to the API, then press Sync to Stripe.`,
      );
    else
      setError(
        `${what} Stripe couldn't be updated for: ${r.failed?.join(', ')}. Press Sync to Stripe to try again.`,
      );
  }

  const modeChip = !setting ? null : (
    <span className={`z-chip ${setting.mode === 'live' ? 'z-chip--good' : 'z-chip--warn'}`}>
      Checkout:{' '}
      {setting.mode === 'live'
        ? 'Live'
        : setting.audience === 'staff'
          ? 'Test for staff'
          : 'Test for everyone'}
    </span>
  );

  return (
    <div className="page">
      <PageTitle
        title="Plus pricing"
        sub="Set the price here and Zeno creates it in Stripe, in live and test mode. The landing page and the app show it within five minutes."
      >
        {modeChip}
      </PageTitle>
      <Notice error={error} ok={ok} />
      <div className="grid2">
        {PERIODS.map((p) => {
          const row = state?.prices.find((r) => r.period === p.id);
          return (
            <section key={p.id} className="z-card z-stack">
              <h2 className="card-title">{p.label}</h2>
              <label className="z-field" htmlFor={`price-${p.id}`}>
                Price (S$, GST included)
                <div className="z-row">
                  <span className="z-mono">S$</span>
                  <input
                    id={`price-${p.id}`}
                    className="z-input num-input"
                    inputMode="decimal"
                    placeholder="Not set"
                    disabled={!owner}
                    value={draft[p.id]}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [p.id]: e.target.value.replace(/[^\d.]/g, '').slice(0, 9) }))
                    }
                  />
                  <span className="small z-muted">{p.per}</span>
                </div>
              </label>
              {row ? (
                <div className="small z-muted">
                  <p>
                    Now {formatMoney(row.amount_cents, row.currency)} {p.per} · changed{' '}
                    {fmtDateTime(row.updated_at)}
                  </p>
                  <ul className="plain">
                    {MODES.map((m) => {
                      const id = m.id === 'test' ? row.stripe_price_id_test : row.stripe_price_id;
                      return (
                        <li key={m.id}>
                          {m.label}:{' '}
                          {!modes?.[m.id].key ? (
                            'no key'
                          ) : id ? (
                            <span className="z-mono">{id}</span>
                          ) : (
                            <span className="warn">not in Stripe yet</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : (
                <p className="small z-muted">Not set. People can’t buy this until it is.</p>
              )}
            </section>
          );
        })}
      </div>
      {saving != null && saving > 0 && (
        <p className="small z-muted">Yearly works out {saving}% cheaper than 12 months.</p>
      )}
      <p className="z-note small">
        Stripe prices can’t be edited, so a new price replaces the old one in each mode. People already on
        Plus keep the price they signed up with until they change plan.
      </p>
      {owner && (
        <div className="z-row wrap">
          <button
            type="button"
            className="z-btn"
            disabled={changes.length === 0 || invalid}
            onClick={() => setPending({ kind: 'save' })}
          >
            Review and save
          </button>
          <button
            type="button"
            className="z-btn z-btn--quiet"
            disabled={!anyKey || !state?.prices.length}
            onClick={() => setPending({ kind: 'sync' })}
          >
            Sync to Stripe
          </button>
          {invalid && <span className="z-error">Prices must be between S$1 and S$100,000.</span>}
        </div>
      )}

      <section className="z-card z-stack" aria-labelledby="stripe-mode">
        <h2 id="stripe-mode" className="card-title">
          Stripe mode
        </h2>
        <table className="z-table">
          <thead>
            <tr>
              <th scope="col">Mode</th>
              <th scope="col">Secret key</th>
              <th scope="col">Webhook secret</th>
              <th scope="col">Prices in Stripe</th>
            </tr>
          </thead>
          <tbody>
            {MODES.map((m) => {
              const st = modes?.[m.id];
              return (
                <tr key={m.id}>
                  <td className="strong">{m.label}</td>
                  <td>
                    {st?.key ? (
                      <span className="z-chip z-chip--good">Set</span>
                    ) : (
                      <span className="z-chip z-chip--warn">Missing</span>
                    )}
                  </td>
                  <td>
                    {st?.webhook ? (
                      <span className="z-chip z-chip--good">Set</span>
                    ) : (
                      <span className="z-chip z-chip--warn">Missing</span>
                    )}
                  </td>
                  <td>{st ? `${st.pricesSynced} of ${st.pricesTotal}` : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="small z-muted">
          Keys live in the API’s Cloudflare secrets (STRIPE_SECRET_KEY_LIVE / _TEST and
          STRIPE_WEBHOOK_SECRET_LIVE / _TEST). A key is only used for its own mode, so a test key can never
          take real money. Subscriptions stay in the mode they were bought in.
        </p>
        {owner && setting && (
          <div className="z-stack">
            <div className="z-row wrap">
              <label className="z-field" htmlFor="mode-select">
                New checkouts use
                <select
                  id="mode-select"
                  className="z-select period"
                  value={modeDraft.mode}
                  onChange={(e) =>
                    setModeDraft({
                      mode: e.target.value as Mode,
                      audience: e.target.value === 'live' ? 'everyone' : 'staff',
                    })
                  }
                >
                  <option value="live">Live (real payments)</option>
                  <option value="test">Test (fake cards)</option>
                </select>
              </label>
              {modeDraft.mode === 'test' && (
                <label className="z-field" htmlFor="audience-select">
                  For
                  <select
                    id="audience-select"
                    className="z-select period"
                    value={modeDraft.audience}
                    onChange={(e) => setModeDraft((d) => ({ ...d, audience: e.target.value as Audience }))}
                  >
                    <option value="staff">Staff only (rehearsal)</option>
                    <option value="everyone">Everyone</option>
                  </select>
                </label>
              )}
            </div>
            {modeDraft.mode === 'test' && modeDraft.audience === 'everyone' && (
              <p className="z-note z-note--warn small">
                Test for everyone lets any visitor get Plus with a fake card. Use Staff only to rehearse.
              </p>
            )}
            {!ready(modeDraft.mode) && (
              <p className="small warn">
                This mode needs its key, webhook secret and synced prices before it can be chosen.
              </p>
            )}
            <div>
              <button
                type="button"
                className="z-btn z-btn--sm"
                disabled={!modeChanged || !ready(modeDraft.mode)}
                onClick={() => setPending({ kind: 'mode', ...modeDraft })}
              >
                Change Stripe mode
              </button>
            </div>
          </div>
        )}
      </section>

      <ReasonDialog
        open={!!pending}
        danger={pending?.kind === 'mode'}
        title={
          pending?.kind === 'save'
            ? 'Save new prices'
            : pending?.kind === 'sync'
              ? 'Sync prices to Stripe'
              : 'Change Stripe mode'
        }
        confirmLabel={
          pending?.kind === 'save'
            ? 'Save and update Stripe'
            : pending?.kind === 'sync'
              ? 'Sync'
              : 'Change mode'
        }
        summary={
          pending?.kind === 'save' ? (
            <ul className="small">
              {changes.map((c) => (
                <li key={c.period}>
                  {c.period === 'monthly' ? 'Monthly' : 'Yearly'}: {formatMoney(c.amountCents, 'SGD')}
                </li>
              ))}
            </ul>
          ) : pending?.kind === 'sync' ? (
            <p className="small">Creates anything missing in Stripe, in every mode that has a key.</p>
          ) : pending?.kind === 'mode' ? (
            <p className="small">
              New checkouts will use <strong>{pending.mode === 'live' ? 'Live' : 'Test'}</strong>
              {pending.mode === 'test'
                ? pending.audience === 'staff'
                  ? ' for staff only'
                  : ' for everyone'
                : ''}
              . Existing subscriptions are not affected.
            </p>
          ) : null
        }
        onCancel={() => setPending(null)}
        onConfirm={async (reason) => {
          if (!pending) return;
          setError(null);
          setOk(null);
          try {
            if (pending.kind === 'save')
              report(
                await api.put<SaveResult>('/v1/admin/prices', { prices: changes, reason }),
                'Prices saved.',
              );
            else if (pending.kind === 'sync')
              report(await api.post<SaveResult>('/v1/admin/prices/sync', { reason }), 'Sync finished.');
            else {
              await api.put('/v1/admin/stripe-mode', {
                mode: pending.mode,
                audience: pending.audience,
                reason,
              });
              setOk('Stripe mode changed.');
            }
          } catch (e) {
            setError(apiError(e));
          } finally {
            setPending(null);
            await load().catch(() => undefined);
          }
        }}
      />
    </div>
  );
}
