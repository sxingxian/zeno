import {
  CURRENCIES,
  convertCents,
  currencyForCountry,
  formatMoney,
  formatRate,
  validRate,
  type Conversion,
} from '@zeno/core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../lib/clients';
import { activeFx, withCurrency, type Draft } from '../lib/draft';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import { useCountry } from '../lib/tax';
import { Link } from 'react-router';
import { Icon } from './Icon';
import { Sheet } from './ui';

type Fx = Conversion & { for?: string };

let names: Intl.DisplayNames | null = null;
function currencyName(code: string): string {
  try {
    names ??= new Intl.DisplayNames(['en'], { type: 'currency' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The currency this person settles in: their profile, else where they are. */
export function useHomeCurrency(): string {
  const { me } = useSession();
  const country = useCountry();
  return me?.profile?.currency || currencyForCountry(country) || 'SGD';
}

function CurrencyPicker({
  id,
  label,
  value,
  suggested,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  /** Shown first: the receipt's and your own currency. */
  suggested: string[];
  onChange: (c: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const all = useMemo(() => {
    const base = [...new Set([value, ...suggested, ...CURRENCIES])];
    return base.map((c) => ({ code: c, name: currencyName(c) }));
  }, [value, suggested]);
  const needle = q.trim().toLowerCase();
  const list = needle
    ? all.filter((c) => c.code.toLowerCase().includes(needle) || c.name.toLowerCase().includes(needle))
    : all;
  const top = needle ? [] : list.filter((c) => suggested.includes(c.code));
  const rest = needle ? list : list.filter((c) => !suggested.includes(c.code));
  const pick = (c: string) => {
    onChange(c);
    setOpen(false);
    setQ('');
  };
  const row = (c: { code: string; name: string }) => (
    <li key={c.code}>
      <button
        type="button"
        className={`cur-option${c.code === value ? ' is-selected' : ''}`}
        aria-pressed={c.code === value}
        onClick={() => pick(c.code)}
      >
        <strong>{c.code}</strong>
        <span>{c.name}</span>
      </button>
    </li>
  );
  return (
    <>
      <button
        id={id}
        type="button"
        className="z-input cur-trigger"
        aria-haspopup="dialog"
        aria-label={`${label}: ${value}, ${currencyName(value)}. Change`}
        onClick={() => setOpen(true)}
      >
        <strong>{value}</strong>
        <span>{currencyName(value)}</span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        <div className="z-stack">
          <input
            className="z-input"
            type="search"
            placeholder="Search, e.g. yen or EUR"
            aria-label="Search currencies"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {top.length > 0 && (
            <>
              <p className="z-eyebrow">Suggested</p>
              <ul className="plain-list cur-list">{top.map(row)}</ul>
              <p className="z-eyebrow">All currencies</p>
            </>
          )}
          <ul className="plain-list cur-list">{rest.map(row)}</ul>
          {list.length === 0 && <p className="z-muted small">No currency matches “{q}”.</p>}
        </div>
      </Sheet>
    </>
  );
}

/**
 * "Paid in" and "Split in" on the Check screen. When they differ, the rate for
 * the receipt's date is fetched from the API (reference rate, else market),
 * and can be overwritten with the rate from a card statement.
 */
export function CurrencyCard({
  draft,
  update,
  onHide,
}: {
  draft: Draft;
  update: (fn: (d: Draft) => Draft) => void;
  /** Plus, when the card is shown by choice: put it away again. */
  onHide?: () => void;
}) {
  const home = useHomeCurrency();
  const { me } = useSession();
  // Converting into another currency is part of Plus; choosing the receipt's currency is for everyone.
  // A saved bill that already converts keeps its conversion when edited.
  const plus = me?.tier === 'paid';
  const keepsOld = !!draft.editing && !!draft.fx;
  const canConvert = plus || keepsOld;
  const uid = useId();
  const r = draft.receipt;
  const from = r.currency;
  const fx = (draft.fx ?? null) as Fx | null;
  const to = fx?.to ?? from;
  const converting = to !== from;
  const key = `${from}>${to}@${r.date ?? ''}`;
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [editing, setEditing] = useState(false);
  const [rateText, setRateText] = useState('');
  const asked = useRef<string | null>(null);

  // Not on Plus: no conversion (one picked before, e.g. while on Plus, is dropped).
  useEffect(() => {
    if (!me || canConvert || !draft.fx) return;
    update((d) => ({ ...d, fx: null }));
  }, [me, canConvert, draft.fx, update]);

  // First visit: settle in the person's own currency when the receipt is in another.
  useEffect(() => {
    if (!plus || draft.fx !== undefined || draft.fxChosen) return;
    update((d) => ({
      ...d,
      fx:
        home !== d.receipt.currency
          ? { to: home, rate: NaN, date: null, source: 'reference', for: '' }
          : null,
    }));
  }, [plus, draft.fx, draft.fxChosen, home, update]);

  // Fetch a rate when the pair or receipt date changes (never over a rate typed in).
  useEffect(() => {
    if (
      !canConvert ||
      !converting ||
      !fx ||
      fx.source === 'manual' ||
      fx.for === key ||
      asked.current === key
    )
      return;
    asked.current = key;
    setStatus('loading');
    const q = new URLSearchParams({ from, to });
    if (r.date) q.set('date', r.date);
    api
      .get<{ rate: number; date: string | null; source: Conversion['source'] }>(`/v1/fx?${q}`)
      .then((res) => {
        if (!validRate(res.rate)) throw new Error('bad_rate');
        setStatus('idle');
        update((d) =>
          d.fx && d.fx.to === to && d.receipt.currency === from
            ? { ...d, fx: { to, rate: res.rate, date: res.date, source: res.source, for: key } as Fx }
            : d,
        );
      })
      .catch(() => {
        asked.current = null;
        setStatus('failed');
        setEditing(true);
      });
  }, [canConvert, converting, fx, key, from, to, r.date, update]);

  function setPaidIn(c: string) {
    update((d) => ({ ...d, receipt: withCurrency(d.receipt, c) }));
  }
  function setSplitIn(c: string) {
    setEditing(false);
    setStatus('idle');
    asked.current = null;
    update((d) => ({
      ...d,
      fxChosen: true,
      fx: c === d.receipt.currency ? null : { to: c, rate: NaN, date: null, source: 'reference', for: '' },
    }));
  }
  function saveRate() {
    const v = Number(rateText.replace(/,/g, ''));
    if (!validRate(v)) return;
    update((d) => ({
      ...d,
      fxChosen: true,
      fx: { to, rate: v, date: d.receipt.date, source: 'manual', for: key } as Fx,
    }));
    setEditing(false);
  }
  function resetToReference() {
    asked.current = null;
    setEditing(false);
    update((d) => ({ ...d, fx: { to, rate: NaN, date: null, source: 'reference', for: '' } as Fx }));
  }

  const active = activeFx(draft);
  const converted = active ? convertCents(r.totalCents, from, to, active.rate) : null;
  const sourceText =
    active?.source === 'manual'
      ? 'Your rate'
      : active?.source === 'market'
        ? `Market rate${active.date ? `, ${formatDate(active.date, { day: 'numeric', month: 'short' })}` : ''}`
        : `Reference rate${active?.date ? `, ${formatDate(active.date, { day: 'numeric', month: 'short' })}` : ''}`;

  return (
    <section className="z-card z-stack currency-card" aria-labelledby={`${uid}-h`}>
      <div className="z-between">
        <h2 id={`${uid}-h`} className="card-title">
          Currency
        </h2>
        {converting && converted != null ? (
          <span className="cur-total amt">
            {formatMoney(r.totalCents, from)} → <strong>{formatMoney(converted, to)}</strong>
          </span>
        ) : (
          onHide && (
            <button type="button" className="z-link small cur-hide" onClick={onHide}>
              Hide
            </button>
          )
        )}
      </div>
      <div className="cur-pair">
        <div className="z-field">
          <label htmlFor={`${uid}-from`}>Paid in</label>
          <CurrencyPicker
            id={`${uid}-from`}
            label="Paid in"
            value={from}
            suggested={[from, home]}
            onChange={setPaidIn}
          />
        </div>
        <span className="cur-arrow" aria-hidden="true">
          →
        </span>
        <div className="z-field">
          {canConvert ? (
            <>
              <label htmlFor={`${uid}-to`}>Split in</label>
              <CurrencyPicker
                id={`${uid}-to`}
                label="Split in"
                value={to}
                suggested={[home, from]}
                onChange={setSplitIn}
              />
            </>
          ) : (
            <>
              <span className="cur-label">
                Split in <span className="plus-chip">Plus</span>
              </span>
              {/* Not a link: the Zeno Plus link in the note below is the way in. */}
              <span className="cur-locked" aria-label={`Split in ${home}: part of Zeno Plus`}>
                <Icon name="key" size={16} />
                {home === from ? 'Other' : home}
              </span>
            </>
          )}
        </div>
      </div>

      {!canConvert ? (
        <p className="z-muted small">
          Everyone settles in {from}. Pick the currency the receipt is in under <em>Paid in</em>. Converting
          each share into another currency at the day’s rate is part of{' '}
          <Link to="/settings/plan">Zeno Plus</Link>.
        </p>
      ) : !converting ? (
        <p className="z-muted small">
          Everyone settles in {from}. Pick another currency under <em>Split in</em> to convert each share.
        </p>
      ) : editing ? (
        <form
          className="cur-rate-edit"
          onSubmit={(e) => {
            e.preventDefault();
            saveRate();
          }}
        >
          {status === 'failed' && (
            <p className="z-note z-note--warn small" role="alert">
              Couldn’t get a rate right now. Type the rate from your card statement or bank.
            </p>
          )}
          <label className="cur-rate-input" htmlFor={`${uid}-rate`}>
            <span>1 {from} =</span>
            <input
              id={`${uid}-rate`}
              className="z-input amt"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.0000"
              value={rateText}
              onChange={(e) => setRateText(e.target.value.replace(/[^\d.,]/g, '').slice(0, 14))}
            />
            <span>{to}</span>
          </label>
          <div className="z-row">
            <button className="z-btn z-btn--sm" disabled={!validRate(Number(rateText.replace(/,/g, '')))}>
              Use this rate
            </button>
            <button type="button" className="z-btn z-btn--sm z-btn--quiet" onClick={resetToReference}>
              {status === 'failed' ? 'Try again' : 'Use the reference rate'}
            </button>
          </div>
        </form>
      ) : (
        <div className="cur-rate">
          {status === 'loading' || !active ? (
            <p className="z-muted small" role="status">
              <span className="z-spinner z-spinner--sm" aria-hidden="true" /> Getting the rate for{' '}
              {r.date ? formatDate(r.date) : 'today'}…
            </p>
          ) : (
            <>
              <p>
                <strong className="amt">{formatRate(from, to, active.rate)}</strong>
                <span className="z-muted small"> · {sourceText}</span>
              </p>
              <button
                type="button"
                className="z-link small"
                onClick={() => {
                  setRateText(String(Number(active.rate.toPrecision(6))));
                  setEditing(true);
                }}
              >
                Edit rate
              </button>
            </>
          )}
          {active && active.source !== 'manual' && (
            <p className="z-muted tiny">
              Banks and cards add their own margin. Edit the rate to match what was actually charged.
              {active.source === 'market' && (
                <>
                  {' '}
                  <a href="https://www.exchangerate-api.com" rel="noopener noreferrer" target="_blank">
                    Rates by ExchangeRate-API
                  </a>
                </>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
