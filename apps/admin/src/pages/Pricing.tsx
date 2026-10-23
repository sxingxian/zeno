import { formatMoney, toCents } from '@zeno/core';
import { DateTimeField, isoToSgt, sgtToIso } from '@zeno/ui';
import { useEffect, useMemo, useState } from 'react';
import { Notice, PageTitle, ReasonDialog, SkeletonKpis, fmtDateTime } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

type Period = 'monthly' | 'yearly' | 'lifetime';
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
interface Sale {
  startsAt: string;
  endsAt: string | null;
}
interface State {
  prices: Row[];
  lifetimeSale: Sale | null;
  stripe: { setting: { mode: Mode; audience: Audience }; modes: Record<Mode, ModeStatus> };
}
interface SaveResult {
  ok: boolean;
  stripe: 'synced' | 'failed' | 'not_configured';
  failed?: string[];
}

const PERIODS: { id: Period; label: string; per: string; help: string }[] = [
  { id: 'monthly', label: 'Monthly', per: 'a month', help: 'Renews every month' },
  { id: 'yearly', label: 'Yearly', per: 'a year', help: 'Renews every year' },
  { id: 'lifetime', label: 'Lifetime', per: 'once', help: 'Paid once, only during the sale window' },
];
const MODES: { id: Mode; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'test', label: 'Test' },
];

type Pending =
  | { kind: 'save' }
  | { kind: 'sync' }
  | { kind: 'mode'; mode: Mode; audience: Audience }
  | { kind: 'sale'; window: Sale | null };

/** Where the lifetime sale stands right now. */
function saleState(sale: Sale | null, now = Date.now()) {
  if (!sale) return { label: 'Not on sale', tone: 'z-chip--soft', open: false };
  if (Date.parse(sale.startsAt) > now)
    return { label: `Starts ${fmtDateTime(sale.startsAt)}`, tone: 'z-chip--warn', open: false };
  if (sale.endsAt && Date.parse(sale.endsAt) <= now)
    return { label: 'Ended', tone: 'z-chip--soft', open: false };
  if (!sale.endsAt) return { label: 'On sale now · no end date', tone: 'z-chip--good', open: true };
  const days = Math.ceil((Date.parse(sale.endsAt) - now) / 864e5);
  return {
    label: `On sale now · ends in ${days} day${days === 1 ? '' : 's'}`,
    tone: 'z-chip--good',
    open: true,
  };
}

export function PricingPage() {
  const { role } = useAdmin();
  const owner = can(role, 'owner');
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Record<Period, string>>({ monthly: '', yearly: '', lifetime: '' });
  const [saleDraft, setSaleDraft] = useState<{ start: string | null; end: string | null }>({
    start: null,
    end: null,
  });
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
    const show = (p: Period) => (find(p) ? (find(p)!.amount_cents / 100).toFixed(2) : '');
    setDraft({ monthly: show('monthly'), yearly: show('yearly'), lifetime: show('lifetime') });
    setSaleDraft({ start: isoToSgt(s.lifetimeSale?.startsAt), end: isoToSgt(s.lifetimeSale?.endsAt) });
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

  const sale = state?.lifetimeSale ?? null;
  const ss = saleState(sale);
  const lifetimeSet = !!state?.prices.some((r) => r.period === 'lifetime');
  const saleChanged =
    saleDraft.start !== isoToSgt(sale?.startsAt) || saleDraft.end !== isoToSgt(sale?.endsAt);
  const saleInvalid = !!saleDraft.end && !!saleDraft.start && saleDraft.end <= saleDraft.start;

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
        sub="Set prices here and Zeno creates them in Stripe, in live and test mode. The landing page and the app show them within five minutes. Prices include GST."
      >
        {modeChip}
      </PageTitle>
      <Notice error={error} ok={ok} />
      {!state && !error && <SkeletonKpis count={3} />}
      {state && (
        <div className="grid3">
          {PERIODS.map((p) => {
            const row = state?.prices.find((r) => r.period === p.id);
            return (
              <section key={p.id} className="z-card price-card" aria-labelledby={`h-${p.id}`}>
                <div className="z-between">
                  <h2 id={`h-${p.id}`} className="card-title">
                    {p.label}
                  </h2>
                  {p.id === 'lifetime' && (
                    <span className={`z-chip ${ss.tone}`}>
                      {ss.open
                        ? 'On sale'
                        : sale && Date.parse(sale.startsAt) > Date.now()
                          ? 'Scheduled'
                          : 'Not on sale'}
                    </span>
                  )}
                </div>
                <p className="price-now">
                  {row ? formatMoney(row.amount_cents, row.currency) : '—'}{' '}
                  <small>{row ? p.per : 'not set'}</small>
                </p>
                {owner && (
                  <label className="z-field" htmlFor={`price-${p.id}`}>
                    New price
                    <span className="money-input">
                      <span className="cur">S$</span>
                      <input
                        id={`price-${p.id}`}
                        className="z-input"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={draft[p.id]}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            [p.id]: e.target.value.replace(/[^\d.]/g, '').slice(0, 9),
                          }))
                        }
                      />
                      <span className="per">{p.per}</span>
                    </span>
                  </label>
                )}
                <ul className="price-meta">
                  <li>{p.help}</li>
                  {row ? (
                    <>
                      <li>Changed {fmtDateTime(row.updated_at)}</li>
                      {MODES.map((m) => {
                        const id = m.id === 'test' ? row.stripe_price_id_test : row.stripe_price_id;
                        return (
                          <li key={m.id}>
                            {m.label}:{' '}
                            {!modes?.[m.id].key ? (
                              'no key'
                            ) : id ? (
                              <code>{id}</code>
                            ) : (
                              <span className="warn">not in Stripe yet</span>
                            )}
                          </li>
                        );
                      })}
                    </>
                  ) : (
                    <li>People can’t buy this until it’s set.</li>
                  )}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {saving != null && saving > 0 && (
        <p className="small z-muted">Yearly works out {saving}% cheaper than 12 months.</p>
      )}
      <p className="small z-muted">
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

      <section className="z-card z-stack" aria-labelledby="h-sale">
        <div className="z-between">
          <h2 id="h-sale" className="card-title">
            Lifetime sale window
          </h2>
          <span className={`z-chip ${ss.tone}`}>{ss.label}</span>
        </div>
        <p className="small z-muted">
          Lifetime Plus can only be bought between these times (Singapore time). Outside the window it’s
          hidden in the app and on the landing page, and checkout refuses it. Leave the end empty to keep it
          open until you close it.
        </p>
        {owner ? (
          <>
            <div className="sale">
              <div className="z-field">
                <label htmlFor="sale-start">Starts</label>
                <DateTimeField
                  id="sale-start"
                  label="Sale starts"
                  value={saleDraft.start}
                  timeZone="Asia/Singapore"
                  zoneLabel="SGT"
                  onChange={(v) => setSaleDraft((d) => ({ ...d, start: v }))}
                />
              </div>
              <div className="z-field">
                <label htmlFor="sale-end">Ends</label>
                <DateTimeField
                  id="sale-end"
                  label="Sale ends"
                  placeholder="No end date"
                  value={saleDraft.end}
                  min={saleDraft.start}
                  timeZone="Asia/Singapore"
                  zoneLabel="SGT"
                  clearable
                  onChange={(v) => setSaleDraft((d) => ({ ...d, end: v }))}
                />
              </div>
              <div className="z-row">
                <button
                  type="button"
                  className="z-btn z-btn--sm"
                  disabled={!saleChanged || !saleDraft.start || saleInvalid || !lifetimeSet}
                  onClick={() =>
                    setPending({
                      kind: 'sale',
                      window: { startsAt: sgtToIso(saleDraft.start)!, endsAt: sgtToIso(saleDraft.end) },
                    })
                  }
                >
                  Save window
                </button>
                {sale && (
                  <button
                    type="button"
                    className="z-btn z-btn--sm z-btn--quiet"
                    onClick={() => setPending({ kind: 'sale', window: null })}
                  >
                    Close sale
                  </button>
                )}
              </div>
            </div>
            {!lifetimeSet && <p className="small warn">Set and save the lifetime price first.</p>}
            {saleInvalid && <p className="small warn">The sale must end after it starts.</p>}
          </>
        ) : (
          <p className="small">
            {sale
              ? `${fmtDateTime(sale.startsAt)} to ${sale.endsAt ? fmtDateTime(sale.endsAt) : 'no end date'}`
              : 'No sale window set.'}
          </p>
        )}
        <p className="z-note small">
          Lifetime buyers keep Plus for good. If they also have a subscription it stops renewing at the end of
          the paid period. A full refund in Stripe takes lifetime away again. Lifetime can also be given with
          a promo code or from Users.
        </p>
      </section>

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
              : pending?.kind === 'sale'
                ? pending.window
                  ? 'Set the lifetime sale'
                  : 'Close the lifetime sale'
                : 'Change Stripe mode'
        }
        confirmLabel={
          pending?.kind === 'save'
            ? 'Save and update Stripe'
            : pending?.kind === 'sync'
              ? 'Sync'
              : pending?.kind === 'sale'
                ? pending.window
                  ? 'Save window'
                  : 'Close sale'
                : 'Change mode'
        }
        summary={
          pending?.kind === 'save' ? (
            <ul className="small">
              {changes.map((c) => (
                <li key={c.period}>
                  {PERIODS.find((p) => p.id === c.period)?.label}: {formatMoney(c.amountCents, 'SGD')}
                </li>
              ))}
            </ul>
          ) : pending?.kind === 'sync' ? (
            <p className="small">Creates anything missing in Stripe, in every mode that has a key.</p>
          ) : pending?.kind === 'sale' ? (
            <p className="small">
              {pending.window
                ? `Lifetime Plus on sale from ${fmtDateTime(pending.window.startsAt)} to ${pending.window.endsAt ? fmtDateTime(pending.window.endsAt) : 'no end date'} (SGT).`
                : 'Lifetime Plus stops being sold straight away. People who bought it keep it.'}
            </p>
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
            else if (pending.kind === 'sale') {
              await api.put('/v1/admin/lifetime-sale', { window: pending.window, reason });
              setOk(pending.window ? 'Lifetime sale window saved.' : 'Lifetime sale closed.');
            } else {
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
