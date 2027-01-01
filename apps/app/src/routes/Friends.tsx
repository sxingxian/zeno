import { formatAmount, formatMoney } from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { RemindSheet, type Reminder } from '../components/claim';
import { SectionError, SkeletonCard, toast } from '../components/desk';
import { Icon } from '../components/Icon';
import { PeekPage } from '../components/Peek';
import { colourVar, tintOf } from '../components/people';
import { TabBar } from '../components/TabBar';
import { ErrorNote, FlowHeader, PageHeader, SkeletonList, initialOf } from '../components/ui';
import {
  currencyOrder,
  headline,
  loadBalances,
  loadSettled,
  moneyList,
  nets,
  pairTotals,
  reminderFor,
  settleLines,
  type Balances,
  type Friend,
  type FriendFace,
  type FriendLine,
} from '../lib/balances';
import { useGoBack } from '../lib/back';
import { billName } from '../lib/draft';
import { shortDay } from '../lib/format';
import { useSession } from '../lib/session';
import { ShareTotals } from './Combine';

const failed = (e: unknown) => errorMessage(e instanceof ApiRequestError ? e.code : 'network');

function useBalances() {
  const { session, signedIn } = useSession();
  const [data, setData] = useState<Balances | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await loadBalances(signedIn));
    } catch (e) {
      setError(failed(e));
    }
  }, [signedIn]);
  useEffect(() => {
    if (session) void load();
  }, [session, load]);
  return { data, error, load };
}

const biggestFirst = (order: string[]) => (a: Friend, b: Friend) => {
  const top = (f: Friend) => nets(f.lines, order)[0]?.cents ?? 0;
  return top(b) - top(a);
};

/** Their picture or initial, on their own colour. */
function Face({ f }: { f: FriendFace }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="pal-face" aria-hidden="true">
      {f.avatarUrl && !broken ? (
        <img src={f.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        initialOf(f.name)
      )}
    </span>
  );
}

function PalRow({ f, order, current }: { f: Friend; order: string[]; current?: boolean }) {
  const list = nets(f.lines, order);
  const n = f.lines.length;
  return (
    <Link
      to={`/friends/${f.ref}`}
      replace={current !== undefined}
      className={`pal${current ? ' is-on' : ''}`}
      aria-current={current ? 'true' : undefined}
      style={{ background: colourVar(f.colourIndex) }}
    >
      <Face f={f} />
      <span className="pal-text">
        <strong>{f.name}</strong>
        <span>{n === 1 ? '1 bill' : `${n} bills`}</span>
      </span>
      <span className="pal-amt">
        {list.length === 0 && 'Even'}
        {list.map((x, i) =>
          i === 0 ? (
            <span key={x.currency}>{formatMoney(Math.abs(x.cents), x.currency)}</span>
          ) : (
            <small key={x.currency}>
              {Math.sign(x.cents) === Math.sign(list[0]!.cents)
                ? 'and '
                : x.cents > 0
                  ? 'owes you '
                  : 'you owe '}
              {formatMoney(Math.abs(x.cents), x.currency)}
            </small>
          ),
        )}
      </span>
    </Link>
  );
}

/** Everyone with something open, in two groups, then everyone who's even. */
function PalGroups({ data, order, current }: { data: Balances; order: string[]; current?: Friend | null }) {
  const sorted = [...data.friends].sort(biggestFirst(order));
  const way = (f: Friend) => Math.sign(nets(f.lines, order)[0]?.cents ?? 0);
  const groups = [
    { name: 'Owe you', list: sorted.filter((f) => way(f) > 0) },
    { name: 'You owe', list: sorted.filter((f) => way(f) < 0).reverse() },
    { name: 'Even, with open bills', list: sorted.filter((f) => way(f) === 0) },
  ].filter((g) => g.list.length > 0);
  const on = (f: Friend) => (current === undefined ? undefined : f === current);
  return (
    <>
      {groups.map((g) => (
        <section key={g.name} className="pals" aria-label={g.name}>
          <h2 className="h2">{g.name}</h2>
          {g.list.map((f) => (
            <PalRow key={f.ref} f={f} order={order} current={on(f)} />
          ))}
        </section>
      ))}
      {data.settled.length > 0 && (
        <section>
          <h2 className="h2">All settled</h2>
          <ul className="plain-list">
            {data.settled.map((f) => (
              <li key={f.ref}>
                <Link to={`/friends/${f.ref}`} className="even-row" replace={current !== undefined}>
                  <span
                    className="pal-face"
                    style={{ width: 40, height: 40, fontSize: 22, background: tintOf(f.colourIndex) }}
                    aria-hidden="true"
                  >
                    {initialOf(f.name)}
                  </span>
                  <strong>{f.name}</strong>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** "S$81.93 owed to you, you owe S$21.30." */
function inAll(data: Balances): string {
  const { back, owe } = headline(data.friends);
  if (back.length + owe.length === 0) return 'Nothing owed either way.';
  const parts = [
    back.length && `${moneyList(back)} owed to you`,
    owe.length && `${back.length ? 'you' : 'You'} owe ${moneyList(owe)}`,
  ].filter(Boolean);
  return `${parts.join(', ')}.`;
}

/** What each friend owes you, and what you owe them, across every bill. */
export function Friends() {
  const { ready, session } = useSession();
  const { data, error, load } = useBalances();
  const order = useMemo(() => currencyOrder(data?.friends ?? []), [data]);
  if (ready && !session) return <Navigate to="/" replace />;
  const still = error ? (
    <>
      <h2>That didn’t load</h2>
      <p>{error}</p>
      <button type="button" className="z-btn z-btn--block" onClick={() => void load()}>
        Try again
      </button>
    </>
  ) : data && data.friends.length + data.settled.length === 0 ? (
    <>
      <h2>No one owes you yet</h2>
      <p>Split a bill and what each friend owes adds up here.</p>
      <Link to="/scan" className="z-btn z-btn--block">
        <Icon name="frame" size={21} /> Split a bill
      </Link>
    </>
  ) : null;
  return (
    <div className="screen with-tabbar">
      <PageHeader title="Friends" />
      {still ? <PeekPage /> : <p className="page-sub">{data ? inAll(data) : 'Adding up what’s owed…'}</p>}
      <main className="screen-main" style={still ? undefined : { gap: 26 }}>
        {still ??
          (data ? (
            <PalGroups data={data} order={order} />
          ) : (
            <SkeletonList rows={4} label="Adding up what’s owed" />
          ))}
      </main>
      <TabBar />
    </div>
  );
}

// ---------------------------------------------------------------- one friend

function findFriend(data: Balances, ref: string | undefined): Friend | null {
  if (!ref) return null;
  const open = data.friends.find((f) => f.refs.includes(ref));
  if (open) return open;
  const square = data.settled.find((f) => f.refs.includes(ref));
  return square ? { ...square, lines: [] } : null;
}

/** Settled bills, by year. Loaded for Plus only. */
function useSettled(f: Friend | null, plus: boolean) {
  const [got, setGot] = useState<{ key: string; lines?: FriendLine[]; error?: string } | null>(null);
  // What's open changes when something is ticked off, and then so does this list.
  const key = f ? `${f.ref}|${f.lines.map((l) => l.id).join()}` : '';
  useEffect(() => {
    if (!f || !plus) return;
    let on = true;
    loadSettled(f)
      .then((lines) => on && setGot({ key, lines }))
      .catch((e) => on && setGot({ key, error: failed(e) }));
    return () => {
      on = false;
    };
    // `key` says everything about `f` that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, plus]);
  const years = useMemo(() => {
    const m = new Map<string, FriendLine[]>();
    for (const l of (got?.key === key ? got.lines : null) ?? [])
      m.set(l.date.slice(0, 4), [...(m.get(l.date.slice(0, 4)) ?? []), l]);
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [got, key]);
  const here = got?.key === key ? got : null;
  return { years, loading: plus && !!f && !here, error: here?.error ?? null };
}

/**
 * Just the figure while everything is in one currency, as the title says which.
 * Counted towards the title: when you owe them, your shares add and theirs are taken off.
 */
const lineAmount = (l: FriendLine, one: boolean, sign = 1) => {
  const n = Math.abs(l.cents);
  return `${l.cents * sign < 0 ? '−' : ''}${one ? formatAmount(n, l.currency) : formatMoney(n, l.currency)}`;
};
/** Which way the title goes: 1 when they owe you, -1 when you owe them. */
const direction = (lines: readonly FriendLine[]) =>
  lines.every((l) => l.cents < 0) || (oneCurrency(lines) && lines.reduce((n, l) => n + l.cents, 0) < 0)
    ? -1
    : 1;
const oneCurrency = (lines: readonly FriendLine[]) => new Set(lines.map((l) => l.currency)).size <= 1;
const paidBy = (l: FriendLine, name: string) => (l.youPaid ? 'you paid' : `${name} paid`);

/** Who owes whom, and how much, as the top of their page. */
function lead(f: Friend, total: readonly { currency: string; cents: number }[]) {
  const n = total[0];
  if (!n)
    return {
      words: f.lines.length ? `You and ${f.name} are` : `You and ${f.name} are all`,
      amount: f.lines.length ? 'Even' : 'Settled',
    };
  return {
    words: n.cents > 0 ? `${f.name} owes you` : `You owe ${f.name}`,
    amount: formatMoney(Math.abs(n.cents), n.currency),
  };
}

function alsoText(name: string, total: readonly { currency: string; cents: number }[]): string | null {
  const more = total.slice(1);
  if (more.length === 0) return null;
  const a = moneyList(more.filter((n) => n.cents > 0));
  const b = moneyList(more.filter((n) => n.cents < 0));
  return [a && `${name} also owes you ${a}.`, b && `You also owe ${name} ${b}.`].filter(Boolean).join(' ');
}

/** The open bills between you, each ticked to be part of this payment, and the one button that settles them. */
function SettleBills({
  friend,
  order,
  onDone,
  pinned = false,
}: {
  friend: Friend;
  order: string[];
  onDone: (n: number) => Promise<void>;
  /** The button stays at the foot of the phone's screen. */
  pinned?: boolean;
}) {
  const [left, setLeft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { name, lines } = friend;
  const ticked = lines.filter((l) => l.canMark && !left.includes(l.id));
  const list = nets(ticked, order);
  const theyPay = list.filter((n) => n.cents > 0);
  const iPay = list.filter((n) => n.cents < 0);
  const label = busy
    ? 'Saving…'
    : ticked.length === 0
      ? 'Choose a bill'
      : theyPay.length && iPay.length
        ? 'Mark both as paid'
        : theyPay.length
          ? `${name} paid me ${moneyList(theyPay)}`
          : iPay.length
            ? `I paid ${name} ${moneyList(iPay)}`
            : 'Mark as settled';
  const one = oneCurrency(lines);
  const sign = direction(lines);
  const button = (
    <button
      type="button"
      className="z-btn z-btn--block"
      disabled={busy || ticked.length === 0}
      aria-busy={busy}
      onClick={() => {
        setBusy(true);
        setError(null);
        settleLines(ticked)
          .then(() => onDone(ticked.length))
          .catch((e) => setError(failed(e)))
          .finally(() => setBusy(false));
      }}
    >
      {label}
    </button>
  );
  return (
    <section aria-label="Open bills">
      <h2 className="h2">{lines.length === 1 ? 'One bill' : 'Which bills?'}</h2>
      <p className="hint-line">
        {lines.length === 1 ? 'Tick it off once it’s paid.' : 'Untick any that this payment doesn’t cover.'}
      </p>
      <ul className="plain-list">
        {lines.map((l) => {
          const on = ticked.includes(l);
          const to = l.local ? `/local/${l.billId}` : `/bills/${l.billId}`;
          return (
            <li key={l.id}>
              <label className="tick-row">
                <input
                  type="checkbox"
                  className="z-sr"
                  aria-label={`${l.merchant ?? 'Receipt'}, ${formatMoney(Math.abs(l.cents), l.currency)}`}
                  checked={on}
                  disabled={busy || !l.canMark}
                  onChange={() => setLeft(on ? [...left, l.id] : left.filter((x) => x !== l.id))}
                />
                <span className="tick" aria-hidden="true">
                  <Icon name="check" size={17} stroke={2.8} />
                </span>
                <span className="tick-text">
                  <Link to={to}>{l.merchant ?? 'Receipt'}</Link>
                  <span>
                    {shortDay(l.date)}, {paidBy(l, name)}
                    {!l.canMark
                      ? '. Only whoever added it can tick it off'
                      : l.youPaid
                        ? l.cents > 0
                          ? ''
                          : `. Back to ${name}`
                        : l.cents < 0
                          ? '. This is your share'
                          : '. Back to you'}
                  </span>
                </span>
                <span className="amt">{lineAmount(l, one, sign)}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <ErrorNote message={error} />
      {pinned ? <div className="footer-cta">{button}</div> : button}
      <p className="hint-line center" style={{ marginTop: 14 }}>
        {theyPay.length > 0 && 'Check your bank first. '}Zeno doesn’t move money. You can undo this on each
        bill.
      </p>
    </section>
  );
}

/** What you've settled before, by year. Part of Plus. */
function SettledBefore({ friend, plus }: { friend: Friend; plus: boolean }) {
  const past = useSettled(friend, plus);
  if (!plus)
    return (
      <div className="tile">
        <span className="tile-text">
          <strong>Settled before</strong>
          <span>Every past bill with {friend.name}</span>
        </span>
        <Link to="/settings/plan" className="pill-btn">
          See Plus
        </Link>
      </div>
    );
  return (
    <section>
      <h2 className="h2">Settled before</h2>
      {past.loading && <SkeletonCard lines={3} />}
      <ErrorNote message={past.error} />
      {!past.loading && !past.error && past.years.length === 0 && (
        <p className="hint-line">Nothing settled with {friend.name} yet.</p>
      )}
      {past.years.map(([year, lines]) => (
        <div key={year}>
          <p className="section-label" style={{ marginTop: 12 }}>
            {year}
          </p>
          <ul className="plain-list">
            {lines.map((l) => (
              <li key={l.id}>
                <Link
                  to={l.local ? `/local/${l.billId}` : `/bills/${l.billId}`}
                  className="tick-row"
                  style={{ textDecoration: 'none', minHeight: 60 }}
                >
                  <span className="tick-text">
                    <strong>{l.merchant ?? 'Receipt'}</strong>
                    <span>
                      {shortDay(l.date)}, {paidBy(l, friend.name)}
                    </span>
                  </span>
                  <span className="amt z-muted">{lineAmount(l, false)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** You and one friend: what's owed, which bills, one button to settle. */
export function FriendPage() {
  const { ready, session, me } = useSession();
  const { ref } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, load } = useBalances();
  const [remind, setRemind] = useState<Reminder | null>(null);
  const plus = me?.tier === 'paid';
  const friend = useMemo(() => (data ? findFriend(data, ref) : null), [data, ref]);
  const order = useMemo(() => (data ? currencyOrder(data.friends) : []), [data]);
  const myName = billName(me?.profile?.display_name ?? '');
  const pair = useMemo(() => (friend ? pairTotals(friend, myName) : null), [friend, myName]);

  if (ready && !session) return <Navigate to="/" replace />;
  if (!data || !friend || !pair)
    return (
      <div className="screen">
        <FlowHeader title="Friend" backTo="/friends" />
        <main className="screen-main">
          {error || data ? (
            <ErrorNote message={error ?? 'That friend isn’t on any of your bills now.'} />
          ) : (
            <SkeletonList rows={4} label="Loading" />
          )}
        </main>
      </div>
    );
  const open = friend.lines.length > 0;
  if (open && new URLSearchParams(location.search).get('step') === 'share')
    return <ShareTotals {...pair} doneTo={`/friends/${friend.ref}`} />;
  const total = nets(friend.lines, order);
  return (
    <div className="screen is-friend">
      <FriendTop friend={friend} total={total} onBack="/friends">
        {total.some((n) => n.cents > 0) && (
          <button type="button" className="pill-btn" onClick={() => setRemind(reminderFor(friend, total))}>
            <Icon name="chat" size={18} /> Remind
          </button>
        )}
        {open && (
          <button
            type="button"
            className="z-icon-btn"
            aria-label="Share what’s owed"
            onClick={() => navigate(`/friends/${friend.ref}?step=share`)}
          >
            <Icon name="share" size={19} />
          </button>
        )}
      </FriendTop>
      <main className={`screen-main${open ? ' with-footer' : ''}`}>
        <ErrorNote message={error} />
        {open ? (
          <SettleBills key={friend.ref} friend={friend} order={order} pinned onDone={load} />
        ) : (
          <p className="z-muted">Nothing is waiting between you.</p>
        )}
        <SettledBefore friend={friend} plus={plus} />
      </main>
      <RemindSheet to={remind} onClose={() => setRemind(null)} />
    </div>
  );
}

function FriendTop({
  friend,
  total,
  onBack,
  children,
}: {
  friend: Friend;
  total: readonly { currency: string; cents: number }[];
  onBack?: string;
  children?: ReactNode;
}) {
  const t = lead(friend, total);
  const also = alsoText(friend.name, total);
  const even = total.length === 0;
  return (
    <div
      className="friend-top"
      style={{
        background: even ? tintOf(friend.colourIndex) : colourVar(friend.colourIndex),
        ...(even ? { color: 'var(--z-ink)' } : {}),
      }}
    >
      <div className="head-row">
        {onBack ? <BackTo to={onBack} /> : <span />}
        <span className="head-side">{children}</span>
      </div>
      <p className="friend-lead">{t.words}</p>
      <h1 className={`big-money${t.amount.length > 9 ? ' is-long' : ''}`} style={{ margin: 0 }}>
        {t.amount}
      </h1>
      {also && <p className="friend-also">{also}</p>}
    </div>
  );
}

function BackTo({ to }: { to: string }) {
  const back = useGoBack();
  return (
    <button type="button" className="z-icon-btn" aria-label="Back to friends" onClick={() => back(to)}>
      <Icon name="back" size={21} />
    </button>
  );
}

// ---------------------------------------------------------------- desktop

/** Friends on the computer (Plus): the list, with the chosen friend beside it. */
export function FriendsDesk() {
  const { me } = useSession();
  const { ref } = useParams();
  const location = useLocation();
  const { data, error, load } = useBalances();
  const [remind, setRemind] = useState<Reminder | null>(null);
  const order = useMemo(() => (data ? currencyOrder(data.friends) : []), [data]);
  const friends = useMemo(() => [...(data?.friends ?? [])].sort(biggestFirst(order)), [data, order]);
  const friend = useMemo(
    () => (data ? (findFriend(data, ref) ?? (ref ? null : (friends[0] ?? null))) : null),
    [data, ref, friends],
  );
  const myName = billName(me?.profile?.display_name ?? '');
  const sharing = new URLSearchParams(location.search).get('step') === 'share';
  const pair = useMemo(
    () => (friend && sharing ? pairTotals(friend, myName) : null),
    [friend, sharing, myName],
  );
  if (friend?.lines.length && pair) return <ShareTotals {...pair} doneTo={`/friends/${friend.ref}`} />;
  const total = friend ? nets(friend.lines, order) : [];
  const none = !!data && data.friends.length + data.settled.length === 0;
  return (
    <div className="desk-two">
      <div className="desk-list">
        <h1 className="desk-h1">Friends</h1>
        <p className="z-muted">{data ? inAll(data) : ' '}</p>
        {error ? (
          <SectionError message={error} onRetry={() => void load()} />
        ) : !data ? (
          <SkeletonCard lines={5} />
        ) : none ? (
          <p className="z-muted">Split a bill and what each friend owes adds up here.</p>
        ) : (
          <PalGroups data={data} order={order} current={friend} />
        )}
      </div>
      <section className="desk-pane" aria-label={friend?.name ?? 'Friend'}>
        {friend ? (
          <>
            <FriendTop friend={friend} total={total}>
              {friend.lines.length > 0 && (
                <Link to={`/friends/${friend.ref}?step=share`} className="pill-btn">
                  <Icon name="share" size={18} /> Share
                </Link>
              )}
              {total.some((n) => n.cents > 0) && (
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setRemind(reminderFor(friend, total))}
                >
                  <Icon name="chat" size={18} /> Remind
                </button>
              )}
            </FriendTop>
            <div className="desk-pane-body desk-cols">
              {friend.lines.length > 0 ? (
                <SettleBills
                  key={friend.ref}
                  friend={friend}
                  order={order}
                  onDone={async (n) => {
                    await load();
                    toast(`${n} ${n === 1 ? 'share' : 'shares'} ticked off`);
                  }}
                />
              ) : (
                <p className="z-muted">Nothing is waiting between you.</p>
              )}
              <SettledBefore friend={friend} plus />
            </div>
          </>
        ) : data && !none ? (
          <div className="none">
            <Monkey width={90} height={90} />
            <p>
              {ref
                ? 'That friend isn’t on any of your bills now'
                : 'Choose a friend to see your bills together'}
            </p>
          </div>
        ) : null}
      </section>
      <RemindSheet to={remind} onClose={() => setRemind(null)} />
    </div>
  );
}
