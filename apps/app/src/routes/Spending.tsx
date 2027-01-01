import {
  KINDS_OF_ITEM,
  KIND_LABEL,
  currencySymbol,
  formatAmount,
  formatMoney,
  priceRises,
  type ItemKind,
  type PriceRise,
  type SpendKind,
} from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { colourVar, tintOf } from '../components/people';
import { SectionError, SkeletonCard } from '../components/desk';
import { Icon } from '../components/Icon';
import { ErrorNote, FlowHeader, Sheet, SkeletonList } from '../components/ui';
import { monthKey, todaySg } from '../lib/format';
import { useSession } from '../lib/session';
import {
  KIND_STYLE,
  addMonth,
  against,
  byItem,
  byKind,
  counted,
  currenciesIn,
  isKind,
  loadSpending,
  monthName,
  monthShort,
  monthsTo,
  moveItem,
  saveMove,
  sumOf,
  type ItemSum,
  type KindSum,
  type Spending as Data,
} from '../lib/spending';

const failed = (e: unknown) => errorMessage(e instanceof ApiRequestError ? e.code : 'network');
const THIS_MONTH = () => monthKey(todaySg());
const isMonth = (m: string | null): m is string => !!m && /^20\d{2}-(0[1-9]|1[0-2])$/.test(m);

/** The month being looked at (kept in the address), and everything that was yours in it. */
function useSpending(months: number) {
  const { session, signedIn } = useSession();
  const [params, setParams] = useSearchParams();
  const now = THIS_MONTH();
  const asked = params.get('month');
  const month = isMonth(asked) && asked <= now ? asked : now;
  const [data, setData] = useState<(Data & { month: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = useCallback(
    (next: Record<string, string | null>) =>
      setParams(
        (p) => {
          for (const [k, v] of Object.entries(next)) {
            if (v == null) p.delete(k);
            else p.set(k, v);
          }
          return p;
        },
        { replace: true, preventScrollReset: true },
      ),
    [setParams],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const got = await loadSpending(month, months, signedIn);
      setData({ ...got, month });
    } catch (e) {
      setError(failed(e));
    }
  }, [month, months, signedIn]);
  useEffect(() => {
    if (!session) return;
    let current = true;
    setError(null);
    loadSpending(month, months, signedIn)
      .then((got) => {
        if (!current) return;
        // The month has only just begun: open on the one that has something in it.
        const before = addMonth(month, -1);
        if (
          !isMonth(asked) &&
          !got.totals.some((t) => t.month === month) &&
          got.totals.some((t) => t.month === before)
        )
          set({ month: before });
        else setData({ ...got, month });
      })
      .catch((e) => current && setError(failed(e)));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, month, months, signedIn]);

  const range = useMemo(() => monthsTo(month, months), [month, months]);
  const fresh = data?.month === month ? data : null;
  const inView = (looking: readonly string[]) => {
    const list = fresh ? currenciesIn(fresh.totals, looking) : [];
    const cur = params.get('cur');
    return { currencies: list, currency: cur && list.includes(cur) ? cur : (list[0] ?? 'SGD') };
  };
  return { now, month, range, data: fresh, setData, error, load, set, inView, params };
}

function MonthPicker({ month, now, onPick }: { month: string; now: string; onPick: (m: string) => void }) {
  return (
    <span className="month-pick" role="group" aria-label="Month">
      <button
        type="button"
        className="z-icon-btn"
        aria-label={monthName(addMonth(month, -1), now)}
        onClick={() => onPick(addMonth(month, -1))}
      >
        <Icon name="back" size={19} />
      </button>
      <button
        type="button"
        className="z-icon-btn is-next"
        aria-label={month >= now ? 'No later month yet' : monthName(addMonth(month, 1), now)}
        disabled={month >= now}
        onClick={() => onPick(addMonth(month, 1))}
      >
        <Icon name="back" size={19} />
      </button>
    </span>
  );
}

/** One currency at a time: amounts in different ones are never added together. */
function Currencies({
  list,
  current,
  onPick,
}: {
  list: string[];
  current: string;
  onPick: (c: string) => void;
}) {
  if (list.length < 2) return null;
  return (
    <div className="kind-chips" role="group" aria-label="Currency">
      {list.map((c) => (
        <button key={c} type="button" aria-pressed={c === current} onClick={() => onPick(c)}>
          {currencySymbol(c)}
        </button>
      ))}
    </div>
  );
}

function KindTile({ kind }: { kind: SpendKind }) {
  const s = KIND_STYLE[kind];
  return (
    <span
      className="bill-icon"
      style={{ background: tintOf(Number(s.colour.slice(1)) - 1) }}
      aria-hidden="true"
    >
      <Icon name={s.icon} />
    </span>
  );
}

// ------------------------------------------------------------- phone

/** What was really yours, month by month. Opens from Home. */
export function Spending() {
  const { ready, session, isGuest } = useSession();
  const { now, month, range, data, error, load, set, inView } = useSpending(6);
  const { currencies, currency } = inView([month]);
  if (ready && !session) return <Navigate to="/" replace />;
  const name = monthName(month, now);
  const before = addMonth(month, -1);
  const { mine, bills, count } = data
    ? sumOf(data.totals, [month], currency)
    : { mine: 0, bills: 0, count: 0 };
  const compare =
    data && against(mine, sumOf(data.totals, [before], currency).mine, currency, monthName(before, now));
  const kinds = data
    ? byKind(data.lines.filter((l) => l.currency === currency && monthKey(l.date) === month))
    : [];
  const byMonth = data ? range.map((m) => sumOf(data.totals, [m], currency).mine) : [];
  const nothing = !!data && currencies.length === 0;
  return (
    <div className="screen">
      <FlowHeader title="Spending" backTo="/home" />
      <section className="spend-top" aria-label={name}>
        <div className="spend-row">
          <p aria-live="polite">
            <span>Yours in {name}</span>
            {data ? (
              <strong>{formatMoney(mine, currency)}</strong>
            ) : (
              <span className="skel" style={{ width: 190, height: 50, marginTop: 8, borderRadius: 14 }} />
            )}
          </p>
          <MonthPicker month={month} now={now} onPick={(m) => set({ month: m })} />
        </div>
        {data && !nothing && (
          <p className="spend-note">
            Out of {formatMoney(bills, currency)} on {count === 1 ? '1 bill' : `${count} bills`}.
            {compare && ` ${compare}`}
          </p>
        )}
        {data?.plus && !nothing && (
          <Bars months={range} on={[month]} cents={byMonth} currency={currency} label="Last six months" />
        )}
      </section>
      <main className="screen-main">
        <Currencies list={currencies} current={currency} onPick={(c) => set({ cur: c })} />
        {error ? (
          <>
            <ErrorNote message={error} />
            <button type="button" className="z-btn z-btn--soft z-btn--block" onClick={() => void load()}>
              Try again
            </button>
          </>
        ) : !data ? (
          <SkeletonList rows={6} label="Adding up your month" />
        ) : nothing ? (
          <>
            <h2 className="h2" style={{ fontSize: 30 }}>
              {month === now ? 'Nothing yet this month' : `Nothing in ${name}`}
            </h2>
            <p className="z-muted" style={{ margin: '-8px 0 0' }}>
              Your share of each bill is counted once you save it.
            </p>
            <button
              type="button"
              className="z-btn z-btn--soft z-btn--block"
              onClick={() => set({ month: before })}
            >
              See {monthName(before, now)}
            </button>
          </>
        ) : data.plus ? (
          kinds.length > 0 && (
            <section aria-labelledby="went-on">
              <h2 id="went-on" className="h2">
                What it went on
              </h2>
              <KindRows
                kinds={kinds}
                currency={currency}
                to={(k) => `/spending/${k}?month=${month}&cur=${currency}`}
              />
            </section>
          )
        ) : (
          <WithoutPlus guest={isGuest} />
        )}
      </main>
    </div>
  );
}

function KindRows({
  kinds,
  currency,
  to,
  current,
  bars = true,
}: {
  kinds: KindSum[];
  currency: string;
  to: (k: SpendKind) => string;
  current?: SpendKind | null;
  bars?: boolean;
}) {
  const most = Math.max(1, ...kinds.map((k) => k.cents));
  return (
    <ul className="plain-list">
      {kinds.map((k) => (
        <li key={k.kind}>
          <Link
            to={to(k.kind)}
            replace={!bars}
            preventScrollReset={!bars}
            className={`kind-row${k.kind === current ? ' is-on' : ''}`}
            aria-current={k.kind === current ? 'true' : undefined}
          >
            <KindTile kind={k.kind} />
            <span className="kind-main">
              <strong>{KIND_LABEL[k.kind]}</strong>
              {bars ? (
                <span className="kind-bar" aria-hidden="true">
                  <span
                    style={{
                      width: `${Math.max(2, (k.cents / most) * 100)}%`,
                      background: `var(--z-${KIND_STYLE[k.kind].colour})`,
                    }}
                  />
                </span>
              ) : (
                <span className="z-muted small">{counted(k.kind, k.times)}</span>
              )}
            </span>
            <span className="kind-side">
              <span className="amt">{formatAmount(k.cents, currency)}</span>
              {bars && <span className="z-muted small">{counted(k.kind, k.times)}</span>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function WithoutPlus({ guest }: { guest: boolean }) {
  const points = [
    { icon: 'cup', tint: tintOf(3), text: 'A total for coffee, meals, groceries and more' },
    { icon: 'trend', tint: tintOf(2), text: 'Price rises at the places you go to' },
    { icon: 'chart', tint: tintOf(1), text: 'Six months side by side' },
  ] as const;
  return (
    <section aria-labelledby="what-it-went-on" className="z-stack">
      <div>
        <h2 id="what-it-went-on" className="h2" style={{ fontSize: 30 }}>
          See what it went on
        </h2>
        <p className="z-muted" style={{ margin: '6px 0 4px' }}>
          Zeno knows which dishes were yours, so it can count them.
        </p>
      </div>
      <ul className="plain-list point-list">
        {points.map((p) => (
          <li key={p.icon}>
            <span className="bill-icon" style={{ background: p.tint }} aria-hidden="true">
              <Icon name={p.icon} />
            </span>
            {p.text}
          </li>
        ))}
      </ul>
      <Link to={guest ? '/signup?next=/spending' : '/settings/plan'} className="z-btn z-btn--block">
        {guest ? 'Create an account' : 'See Plus'}
      </Link>
      <p className="z-muted small center">
        {guest ? 'The breakdown is part of Plus. ' : ''}Your monthly total stays free.
      </p>
    </section>
  );
}

/** Whole units over a bar: "46", "1,240". */
const whole = (cents: number, currency: string) => {
  const unit = formatAmount(0, currency).includes('.') ? 100 : 1;
  return Math.round(cents / unit).toLocaleString('en-SG');
};

export function Bars({
  months,
  on,
  cents,
  currency,
  colour,
  label,
}: {
  months: string[];
  /** The months being looked at, in full colour. */
  on: readonly string[];
  cents: number[];
  currency: string;
  /** A kind's own colour; ink without one. */
  colour?: string;
  label: string;
}) {
  const most = Math.max(1, ...cents);
  const n = colour ? Number(colour.slice(1)) - 1 : null;
  return (
    <ol
      className={`spend-bars${months.length > 6 ? ' is-many' : ''}`}
      aria-label={`${label}, in ${currencySymbol(currency)}`}
    >
      {months.map((m, i) => {
        const now = on.includes(m);
        return (
          <li key={m} className={now ? 'is-on' : undefined}>
            <span className="sb-col">
              <span className="sb-value">{whole(cents[i]!, currency)}</span>
              <span
                className="sb-bar"
                style={{
                  height: `calc((100% - 24px) * ${cents[i]! / most})`,
                  background:
                    n == null
                      ? now
                        ? 'var(--z-primary)'
                        : 'var(--z-line-strong)'
                      : now
                        ? colourVar(n)
                        : tintOf(n),
                  ...(n != null && !now ? { boxShadow: `inset 0 0 0 1.5px ${colourVar(n)}` } : {}),
                }}
              />
            </span>
            <span className="sb-month">{monthShort(m)}</span>
          </li>
        );
      })}
    </ol>
  );
}

function riseText(r: PriceRise, now: string): string {
  const [a, b] = [monthKey(r.fromDate), monthKey(r.toDate)];
  const when = (m: string, d: string) =>
    a === b ? `on ${Number(d.slice(8))} ${monthShort(m)}` : `in ${monthName(m, now)}`;
  return `${formatMoney(r.fromCents, r.currency)} ${when(a, r.fromDate)}, ${formatMoney(r.toCents, r.currency)} ${when(b, r.toDate)}, at ${r.merchant}.`;
}

function where(i: ItemSum): string {
  const n = `${i.times}`;
  if (i.places.length === 0) return n;
  return `${n}, at ${i.places.length === 1 ? i.places[0] : `${i.places.length} places`}`;
}

/** One kind, over six months: what you had, and what costs more now. */
export function KindPage() {
  const { ready, session } = useSession();
  const { kind } = useParams();
  const { now, month, range, data, setData, error, load, inView } = useSpending(6);
  const { currency } = inView(range);
  const [moving, setMoving] = useState<ItemSum | null>(null);
  if (ready && !session) return <Navigate to="/" replace />;
  if (!isKind(kind) || (data && !data.plus)) return <Navigate to="/spending" replace />;
  const back = `/spending?month=${month}&cur=${currency}`;
  const view = data && kindView(data, kind, currency, range, [month]);
  return (
    <div className="screen">
      <FlowHeader backTo={back} />
      <section className="spend-top" style={{ paddingTop: 10 }}>
        <div className="spend-row">
          <p>
            <span>
              {KIND_LABEL[kind]} in {monthName(month, now)}
            </span>
            {view ? (
              <strong>{formatMoney(view.cents, currency)}</strong>
            ) : (
              <span className="skel" style={{ width: 190, height: 50, marginTop: 8, borderRadius: 14 }} />
            )}
          </p>
        </div>
        {view && (
          <>
            <p className="spend-note">
              {kind === 'treats'
                ? `What you paid for friends, on ${counted(kind, view.times)}.`
                : 'With your part of service charge and tax.'}
            </p>
            <Bars
              months={range}
              on={[month]}
              cents={view.byMonth}
              currency={currency}
              colour={KIND_STYLE[kind].colour}
              label="Last six months"
            />
          </>
        )}
      </section>
      <main className="screen-main">
        {error ? (
          <>
            <ErrorNote message={error} />
            <button type="button" className="z-btn z-btn--soft z-btn--block" onClick={() => void load()}>
              Try again
            </button>
          </>
        ) : !data || !view ? (
          <SkeletonList rows={6} label="Loading" />
        ) : (
          <>
            {view.rise && (
              <section className="tile" aria-label="Price change">
                <Icon name="trend" size={22} />
                <span className="tile-text">
                  <strong>{view.rise.name} costs more now</strong>
                  <span>{riseText(view.rise, now)}</span>
                </span>
              </section>
            )}
            {view.items.length > 0 && (
              <section aria-labelledby="had-head">
                <h2 id="had-head" className="h2">
                  {kind === 'treats' ? 'Bills you treated on' : 'What you had'}
                </h2>
                <ul className="plain-list had-list">
                  {view.items.map((i) => (
                    <li key={i.key}>
                      <button
                        type="button"
                        className="had-row"
                        disabled={kind === 'treats'}
                        aria-label={kind === 'treats' ? undefined : `Move ${i.name}`}
                        onClick={() => setMoving(i)}
                      >
                        <span>
                          <strong>{i.name}</strong>
                          <span className="z-muted small">{where(i)}</span>
                        </span>
                        <span className="amt">{formatAmount(i.cents, currency)}</span>
                        {kind !== 'treats' && <Icon name="back" size={16} stroke={2} />}
                      </button>
                    </li>
                  ))}
                </ul>
                {kind !== 'treats' && (
                  <p className="hint-line">Something in the wrong place? Tap it to move it.</p>
                )}
              </section>
            )}
          </>
        )}
      </main>
      {moving && data && view && (
        <MoveSheet
          item={moving}
          from={kind as ItemKind}
          data={data}
          cents={view.cents}
          currency={currency}
          period={monthName(month, now)}
          onClose={() => setMoving(null)}
          onMoved={(lines) => {
            setData({ ...data, lines });
            setMoving(null);
          }}
        />
      )}
    </div>
  );
}

function kindView(
  data: Data,
  kind: SpendKind,
  currency: string,
  range: readonly string[],
  looking: readonly string[],
) {
  const lines = data.lines.filter((l) => l.kind === kind && l.currency === currency);
  const mine = lines.filter((l) => looking.includes(monthKey(l.date)));
  const sum = (list: typeof lines) => list.reduce((n, l) => n + l.cents, 0);
  return {
    cents: sum(mine),
    times: mine.reduce((n, l) => n + l.times, 0),
    byMonth: range.map((m) => sum(lines.filter((l) => monthKey(l.date) === m))),
    items:
      kind === 'treats'
        ? mine.map((l): ItemSum => ({
            key: l.billId,
            name: l.merchant ?? 'Bill',
            times: 1,
            cents: l.cents,
            places: [],
            eachCents: l.eachCents,
            eachCurrency: l.eachCurrency,
            bills: [l.billId],
          }))
        : byItem(mine),
    // Only what was bought in the months being looked at.
    rise: priceRises(lines).find((r) => looking.includes(monthKey(r.toDate))) ?? null,
  };
}

/** Put an item where it belongs, every time or only for these bills. */
function MoveSheet({
  item,
  from,
  data,
  cents,
  currency,
  period,
  onClose,
  onMoved,
}: {
  item: ItemSum;
  from: ItemKind;
  data: Data;
  cents: number;
  currency: string;
  period: string;
  onClose: () => void;
  onMoved: (lines: Data['lines']) => void;
}) {
  const [kind, setKind] = useState<ItemKind>(from);
  const [every, setEvery] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open onClose={() => (busy ? undefined : onClose())} title={`Where does ${item.name} belong?`}>
      <div className="kind-chips" role="radiogroup" aria-label="Kind">
        {KINDS_OF_ITEM.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={k === kind} onClick={() => setKind(k)}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <label className="check-row every-row">
        <input type="checkbox" checked={every} onChange={(e) => setEvery(e.target.checked)} />
        <span>
          <strong>Every {item.name}</strong>
          <span className="z-muted small">{every ? 'Past bills and new ones' : `Only in ${period}`}</span>
        </span>
      </label>
      <p className="z-muted sheet-text" aria-live="polite">
        {kind === from
          ? `It’s in ${KIND_LABEL[from]} now.`
          : `${KIND_LABEL[from]} goes from ${formatMoney(cents, currency)} to ${formatMoney(cents - item.cents, currency)}.`}
      </p>
      <ErrorNote message={error} />
      <button
        type="button"
        className="z-btn z-btn--block z-btn--lg"
        disabled={busy || kind === from}
        aria-busy={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          const bills = every ? null : item.bills;
          saveMove(item.name, kind, bills)
            .then(() => onMoved(moveItem(data.lines, item.key, kind, bills)))
            .catch((e) => {
              setError(failed(e));
              setBusy(false);
            });
        }}
      >
        {busy ? 'Saving…' : 'Save'}
      </button>
    </Sheet>
  );
}

// ------------------------------------------------------------- desktop

const PERIODS = [
  { months: 1, label: 'Month' },
  { months: 6, label: '6 months' },
  { months: 12, label: 'Year' },
] as const;

export function SpendingDesk() {
  const [params] = useSearchParams();
  const { kind: asked } = useParams();
  const period = PERIODS.find((p) => String(p.months) === params.get('for'))?.months ?? 1;
  const { now, month, range, data, setData, error, load, set, inView } = useSpending(period === 12 ? 12 : 6);
  const looking = useMemo(() => monthsTo(month, period), [month, period]);
  const { currencies, currency } = inView(looking);
  const [moving, setMoving] = useState<ItemSum | null>(null);
  const months = useMemo(() => new Set(looking), [looking]);

  const kinds = useMemo(
    () => byKind((data?.lines ?? []).filter((l) => l.currency === currency && months.has(monthKey(l.date)))),
    [data, currency, months],
  );
  const kind = isKind(asked) ? asked : (kinds[0]?.kind ?? null);
  const view = data && kind ? kindView(data, kind, currency, range, looking) : null;
  const span =
    period === 1 ? monthName(month, now) : `${monthName(looking[0]!, now)} to ${monthName(month, now)}`;
  const total = data ? sumOf(data.totals, looking, currency) : null;
  const query = params.toString();
  return (
    <div className="desk-two">
      <div className="desk-list">
        <h1 className="desk-h1">Spending</h1>
        <div className="z-seg" role="group" aria-label="How long">
          {PERIODS.map((p) => (
            <button
              key={p.months}
              type="button"
              aria-pressed={p.months === period}
              onClick={() => set({ for: p.months === 1 ? null : String(p.months) })}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div>
          <div className="spend-row">
            <p>
              <span>{period === 1 ? `Yours in ${span}` : `Yours, ${span}`}</span>
              {total ? (
                <strong className="desk-sum">{formatMoney(total.mine, currency)}</strong>
              ) : (
                <span className="skel" style={{ width: 170, height: 40, marginTop: 8 }} />
              )}
            </p>
            <MonthPicker month={month} now={now} onPick={(m) => set({ month: m })} />
          </div>
          {total && currencies.length > 0 && (
            <p className="spend-note">
              Out of {formatMoney(total.bills, currency)} on{' '}
              {total.count === 1 ? '1 bill' : `${total.count} bills`}.
            </p>
          )}
        </div>
        <Currencies list={currencies} current={currency} onPick={(c) => set({ cur: c })} />
        {error ? (
          <SectionError message={error} onRetry={() => void load()} />
        ) : !data ? (
          <SkeletonCard lines={6} />
        ) : kind && view ? (
          <KindRows
            kinds={kinds}
            currency={currency}
            current={kind}
            bars={false}
            to={(k) => `/spending/${k}${query ? `?${query}` : ''}`}
          />
        ) : (
          <p className="z-muted">Nothing in {span} yet.</p>
        )}
      </div>
      <section className="desk-pane" aria-label={kind ? KIND_LABEL[kind] : 'Spending'}>
        {view && kind ? (
          <div className="desk-pane-body">
            <div>
              <h2 className="desk-h2">
                {KIND_LABEL[kind]}, {formatMoney(view.cents, currency)}
              </h2>
              <p className="z-muted">
                {view.rise
                  ? `${view.rise.name} costs more now: ${riseText(view.rise, now)}`
                  : 'Your part of service charge and tax is in these figures.'}
              </p>
            </div>
            <Bars
              months={range}
              on={looking}
              cents={view.byMonth}
              currency={currency}
              colour={KIND_STYLE[kind].colour}
              label={`Last ${range.length} months`}
            />
            {view.items.length > 0 && (
              <div>
                <h3 className="h2">{kind === 'treats' ? 'Bills you treated on' : 'What you had'}</h3>
                <table className="z-table desk-table spend-table">
                  <thead>
                    <tr>
                      <th>{kind === 'treats' ? 'Bill' : 'Item'}</th>
                      <th className="num">Times</th>
                      <th>Where</th>
                      <th className="num">Each</th>
                      <th className="num">Yours</th>
                      {kind !== 'treats' && (
                        <th>
                          <span className="z-sr">Move</span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {view.items.map((i) => (
                      <tr key={i.key}>
                        <td className="strong">{i.name}</td>
                        <td className="num">{i.times}</td>
                        <td>{i.places.join(', ')}</td>
                        <td className="num">
                          {formatMoney(i.eachCents, i.eachCurrency, { symbol: i.eachCurrency !== currency })}
                        </td>
                        <td className="num amt">{formatAmount(i.cents, currency)}</td>
                        {kind !== 'treats' && (
                          <td className="num">
                            <button
                              type="button"
                              className="link-btn"
                              aria-label={`Move ${i.name}`}
                              onClick={() => setMoving(i)}
                            >
                              Move
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : data && !error ? (
          <div className="none">
            <Monkey width={90} height={90} />
            <p>Your part of every bill adds up here</p>
          </div>
        ) : null}
      </section>
      {moving && data && view && kind && kind !== 'treats' && (
        <MoveSheet
          item={moving}
          from={kind}
          data={data}
          cents={view.cents}
          currency={currency}
          period={span}
          onClose={() => setMoving(null)}
          onMoved={(lines) => {
            setData({ ...data, month, lines });
            setMoving(null);
          }}
        />
      )}
    </div>
  );
}
