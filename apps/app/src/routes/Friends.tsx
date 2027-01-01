import { formatAmount, formatMoney } from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { RemindSheet, type Reminder } from '../components/claim';
import { DeskPage, SectionError, SkeletonCard, toast } from '../components/desk';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, FlowHeader, Sheet, SkeletonList } from '../components/ui';
import {
  balanceNote,
  balanceTitle,
  currencyOrder,
  headline,
  lineWhose,
  loadBalances,
  loadSettled,
  moneyList,
  nets,
  owner,
  pairTotals,
  reminderFor,
  settleLines,
  type Balances,
  type Friend,
  type FriendFace,
  type FriendLine,
  type Net,
} from '../lib/balances';
import { categoryStyle } from '../lib/categories';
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

/** "owes you S$32.10 and RM24.00", on the right of a friend's row. */
function Owes({ list }: { list: Net[] }) {
  if (list.length === 0) return <span className="friend-owes z-muted">even</span>;
  return (
    <span className="friend-owes">
      {list.map((n, i) => {
        const turn = i > 0 && Math.sign(n.cents) !== Math.sign(list[i - 1]!.cents);
        return (
          <span key={n.currency} className={i ? 'friend-also' : undefined}>
            {(i === 0 || turn) && (
              <span className={n.cents > 0 ? 'good-ink' : 'warn-ink'}>
                {n.cents > 0 ? 'owes you' : 'you owe'}{' '}
              </span>
            )}
            <strong className="amt">
              {i > 0 && !turn && 'and '}
              {formatMoney(Math.abs(n.cents), n.currency)}
            </strong>
          </span>
        );
      })}
    </span>
  );
}

function billCount(f: Friend, short = false): string {
  const n = f.lines.length;
  const theirs = f.lines.filter((l) => !l.youPaid).length;
  const bills = `${n} ${n === 1 ? 'bill' : 'bills'}`;
  if (short || theirs === 0 || theirs === n) return bills;
  return `${bills}, ${theirs === 1 ? 'one is' : `${theirs} are`} ${owner(f.name)}`;
}

function FriendRows({
  friends,
  order,
  current,
  short,
}: {
  friends: Friend[];
  order: string[];
  current?: Friend | null;
  short?: boolean;
}) {
  return (
    <ul className="plain-list">
      {friends.map((f) => (
        <li key={f.ref}>
          <Link
            to={`/friends/${f.ref}`}
            replace={!!short}
            className={`pal-row${f === current ? ' is-on' : ''}`}
            aria-current={f === current ? 'true' : undefined}
          >
            <Avatar
              name={f.name}
              colourIndex={f.colourIndex}
              size={short ? 36 : 42}
              src={f.avatarUrl}
              onZeno={f.onZeno}
            />
            <span className="owe-text">
              <strong className="owe-name">{f.name}</strong>
              <span className="z-muted small">{billCount(f, short)}</span>
            </span>
            <Owes list={nets(f.lines, order)} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Friends with nothing open, folded away. */
function SettledFriends({ list, start = false }: { list: FriendFace[]; start?: boolean }) {
  const [open, setOpen] = useState(start);
  if (list.length === 0) return null;
  return (
    <section className={`settled-friends${open ? ' is-open' : ''}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong>All settled</strong>
        <span className="z-muted">
          {list.length} {list.length === 1 ? 'friend' : 'friends'}
        </span>
        <Icon name="back" size={16} stroke={2} />
      </button>
      {open && (
        <ul className="plain-list">
          {list.map((f) => (
            <li key={f.ref}>
              <Link to={`/friends/${f.ref}`} className="pal-row">
                <Avatar name={f.name} colourIndex={f.colourIndex} size={32} onZeno={f.onZeno} />
                <span className="owe-text">
                  <strong className="owe-name">{f.name}</strong>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** E1: what each friend owes you, across every bill. Lives under History, next to Bills. */
export function FriendsPanel() {
  const { data, error, load } = useBalances();
  if (error)
    return (
      <>
        <ErrorNote message={error} />
        <button type="button" className="z-btn z-btn--soft" onClick={() => void load()}>
          Try again
        </button>
      </>
    );
  if (!data) return <SkeletonList rows={4} label="Adding up what’s owed" />;
  if (data.friends.length + data.settled.length === 0)
    return (
      <div className="empty">
        <Monkey width={96} height={96} />
        <p className="z-display empty-title">No one owes you yet</p>
        <p className="z-muted">Split a bill with friends and what each of them owes adds up here.</p>
      </div>
    );
  const order = currencyOrder(data.friends);
  const { back, owe, backBills } = headline(data.friends);
  const top = back[0] ?? owe[0];
  const others = (back.length ? back : owe).slice(1);
  const from =
    others.length === 1 && back.length ? backBills.filter((l) => l.currency === others[0]!.currency) : [];
  return (
    <>
      <section className="z-card friends-sum" aria-label="In total">
        {top ? (
          <>
            <span className="z-muted">{back.length ? 'Coming back to you' : 'You owe'}</span>
            <strong className="friends-total">{formatMoney(top.cents, top.currency)}</strong>
            {(others.length > 0 || (back.length > 0 && owe.length > 0)) && (
              <span className="z-muted small">
                {others.length > 0 &&
                  `plus ${moneyList(others)}${from.length === 1 ? ' from one bill' : ''}. `}
                {back.length > 0 && owe.length > 0 && `You owe ${moneyList(owe)}.`}
              </span>
            )}
          </>
        ) : (
          <strong className="z-display friends-even">You’re all settled up</strong>
        )}
      </section>
      {data.friends.length > 0 && (
        <section className="z-card owes" aria-label="Friends">
          <FriendRows friends={[...data.friends].sort(biggestFirst(order))} order={order} />
        </section>
      )}
      <SettledFriends list={data.settled} start={data.friends.length === 0} />
    </>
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

function FriendLines({ lines, name, done = false }: { lines: FriendLine[]; name: string; done?: boolean }) {
  const one = !done && oneCurrency(lines);
  const sign = done ? 1 : direction(lines);
  return (
    <ul className="plain-list">
      {lines.map((l) => {
        const st = categoryStyle(l.category);
        return (
          <li key={l.id}>
            <Link to={l.local ? `/local/${l.billId}` : `/bills/${l.billId}`} className="friend-line">
              <span className="bill-icon" style={{ background: st.tint }} aria-hidden="true">
                <Icon name={st.icon} size={19} />
              </span>
              <span className="owe-text">
                <strong className="owe-name">{l.merchant ?? 'Receipt'}</strong>
                <span className="z-muted small">
                  {shortDay(l.date)}, {paidBy(l, name)}
                </span>
              </span>
              <span className="friend-owes">
                <strong className={`amt${done ? ' z-muted' : l.cents * sign < 0 ? ' good-ink' : ''}`}>
                  {lineAmount(l, one, sign)}
                </strong>
                <span className="z-muted">{lineWhose(l, name)}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** E3: which bills this payment covers. */
function SettleSheet({
  friend,
  open,
  order,
  onClose,
  onDone,
}: {
  friend: Friend;
  open: boolean;
  order: string[];
  onClose: () => void;
  onDone: (n: number) => Promise<void>;
}) {
  const [left, setLeft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setLeft([]);
      setError(null);
    }
  }, [open]);
  const { name, lines } = friend;
  const ticked = lines.filter((l) => l.canMark && !left.includes(l.id));
  const list = nets(ticked, order);
  const theyPay = list.filter((n) => n.cents > 0);
  const iPay = list.filter((n) => n.cents < 0);
  const title =
    theyPay.length && iPay.length
      ? `${name} paid you ${moneyList(theyPay)}, and you paid ${moneyList(iPay)}?`
      : theyPay.length
        ? `${name} paid you ${moneyList(theyPay)}?`
        : iPay.length
          ? `You paid ${name} ${moneyList(iPay)}?`
          : ticked.length
            ? `You and ${name} are even?`
            : 'Which bills?';
  const one = oneCurrency(lines);
  const sign = direction(lines);
  const locked = lines.some((l) => !l.canMark);
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {lines.length > 1 && (
        <p className="sheet-text z-muted">Untick a bill if it isn’t part of this payment.</p>
      )}
      <ul className="plain-list settle-list">
        {lines.map((l) => {
          const on = ticked.includes(l);
          return (
            <li key={l.id}>
              <label className={`pick-row settle-row${on ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  className="z-sr"
                  checked={on}
                  disabled={busy || !l.canMark}
                  onChange={() => setLeft(on ? [...left, l.id] : left.filter((x) => x !== l.id))}
                />
                <span className="pick-box" aria-hidden="true">
                  {on && <Icon name="check" size={17} stroke={2.6} />}
                </span>
                <span className="bill-main">
                  <strong>{l.merchant ?? 'Receipt'}</strong>
                  <span>
                    {!l.canMark
                      ? 'Ticked by whoever added this bill'
                      : l.youPaid
                        ? l.cents > 0
                          ? `${owner(name)} share`
                          : `Back to ${name}`
                        : l.cents < 0
                          ? `Your share of ${owner(name)} bill`
                          : 'Back to you'}
                  </span>
                </span>
                <span className="amt">{lineAmount(l, one, sign)}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {locked && (
        <p className="z-note small">
          You paid a bill that someone else added to Zeno, so only they can tick it off.
        </p>
      )}
      <ErrorNote message={error} />
      <button
        type="button"
        className="z-btn z-btn--block z-btn--lg"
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
        {busy
          ? 'Saving…'
          : theyPay.length
            ? 'Yes, it arrived'
            : iPay.length
              ? 'Yes, I’ve paid'
              : 'Yes, settle them'}
      </button>
      <p className="z-muted small center">
        {theyPay.length > 0 && 'Check your bank first. '}Zeno ticks off these shares; it doesn’t move money.
        You can undo it on each bill.
      </p>
    </Sheet>
  );
}

/** E2: you and one friend. */
export function FriendPage() {
  const { ready, session, me } = useSession();
  const { ref } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, load } = useBalances();
  const [remind, setRemind] = useState<Reminder | null>(null);
  const [settling, setSettling] = useState(false);
  const plus = me?.tier === 'paid';
  const friend = useMemo(() => (data ? findFriend(data, ref) : null), [data, ref]);
  const order = useMemo(() => (data ? currencyOrder(data.friends) : []), [data]);
  const history = useSettled(friend, plus);
  const myName = billName(me?.profile?.display_name ?? '');
  const pair = useMemo(() => (friend ? pairTotals(friend, myName) : null), [friend, myName]);

  if (ready && !session) return <Navigate to="/" replace />;
  const list = '/history?show=friends';
  if (!data || !friend || !pair)
    return (
      <div className="screen">
        <FlowHeader title="Friend" backTo={list} />
        <main className="screen-main">
          {error ? (
            <ErrorNote message={error} />
          ) : data ? (
            <ErrorNote message="That friend isn’t on any of your bills now." />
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
    <div className="screen">
      <FlowHeader title={`You and ${friend.name}`} backTo={list} />
      <main className={`screen-main${open ? ' with-footer' : ''}`}>
        <div className="friend-head">
          <Avatar
            name={friend.name}
            colourIndex={friend.colourIndex}
            size={72}
            src={friend.avatarUrl}
            onZeno={friend.onZeno}
          />
          <h2 className="z-display page-lead">{balanceTitle(friend.name, total, open)}</h2>
          <p className="z-muted">
            {open ? balanceNote(friend.name, friend.lines, total) : 'Nothing is waiting between you.'}
          </p>
        </div>
        <ErrorNote message={error} />
        {open && (
          <>
            <section className="z-card owes" aria-label="Open bills">
              <FriendLines lines={friend.lines} name={friend.name} />
            </section>
            <div className={total.some((n) => n.cents > 0) ? 'two-col' : undefined}>
              {total.some((n) => n.cents > 0) && (
                <button
                  type="button"
                  className="z-btn z-btn--ghost"
                  onClick={() => setRemind(reminderFor(friend, total))}
                >
                  <Icon name="chat" size={18} /> Remind
                </button>
              )}
              <button
                type="button"
                className="z-btn z-btn--ghost z-btn--block"
                onClick={() => navigate(`/friends/${friend.ref}?step=share`)}
              >
                <Icon name="share" size={18} /> Share
              </button>
            </div>
          </>
        )}
        {plus ? (
          <>
            {history.loading && <SkeletonList rows={2} label="Loading what you’ve settled" />}
            <ErrorNote message={history.error} />
            {history.years.map(([year, lines]) => (
              <section key={year} className="settled-year" aria-label={`Settled in ${year}`}>
                <h3 className="section-label">Settled in {year}</h3>
                <div className="z-card owes">
                  <FriendLines lines={lines} name={friend.name} done />
                </div>
              </section>
            ))}
          </>
        ) : (
          <section className="one-currency">
            <span>
              <strong>What you’ve settled before</strong>
              <span className="z-muted small">Every bill with {friend.name}, by year. Part of Plus.</span>
            </span>
            <Link to="/settings/plan" className="z-btn z-btn--sm">
              See Plus
            </Link>
          </section>
        )}
      </main>
      {open && (
        <div className="footer-cta">
          <button type="button" className="z-btn z-btn--block z-btn--lg" onClick={() => setSettling(true)}>
            Settle up
          </button>
        </div>
      )}
      <SettleSheet
        friend={friend}
        open={settling}
        order={order}
        onClose={() => setSettling(false)}
        onDone={async () => {
          await load();
          setSettling(false);
        }}
      />
      <RemindSheet to={remind} onClose={() => setRemind(null)} />
    </div>
  );
}

// ---------------------------------------------------------------- desktop

function LineTable({ lines, name, done = false }: { lines: FriendLine[]; name: string; done?: boolean }) {
  const navigate = useNavigate();
  const one = oneCurrency(lines);
  const sign = done ? 1 : direction(lines);
  return (
    <div className="z-scroll-x">
      <table className={`z-table desk-table friend-table${done ? ' is-done' : ''}`}>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Bill</th>
            <th scope="col">Who paid</th>
            <th scope="col" className="num">
              Share{one && lines[0] ? ` (${lines[0].currency})` : ''}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const to = l.local ? null : `/receipts/${l.billId}`;
            return (
              <tr
                key={l.id}
                className={to ? 'is-link' : undefined}
                onClick={to ? () => navigate(to) : undefined}
              >
                <td className="nowrap">{shortDay(l.date)}</td>
                <td>
                  {to ? (
                    <Link to={to} onClick={(e) => e.stopPropagation()}>
                      {l.merchant ?? 'Receipt'}
                    </Link>
                  ) : (
                    (l.merchant ?? 'Receipt')
                  )}
                </td>
                <td>{l.youPaid ? 'You' : name}</td>
                <td className="num amt">{lineAmount(l, one, sign)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** E5: friends on the computer (Plus), list and details side by side. */
export function FriendsDesk() {
  const { me } = useSession();
  const { ref } = useParams();
  const location = useLocation();
  const { data, error, load } = useBalances();
  const [remind, setRemind] = useState<Reminder | null>(null);
  const [settling, setSettling] = useState(false);
  const order = useMemo(() => (data ? currencyOrder(data.friends) : []), [data]);
  const friends = useMemo(() => [...(data?.friends ?? [])].sort(biggestFirst(order)), [data, order]);
  const friend = useMemo(
    () => (data ? (findFriend(data, ref) ?? (ref ? null : (friends[0] ?? null))) : null),
    [data, ref, friends],
  );
  const history = useSettled(friend, true);
  const myName = billName(me?.profile?.display_name ?? '');
  const sharing = new URLSearchParams(location.search).get('step') === 'share';
  const pair = useMemo(
    () => (friend && sharing ? pairTotals(friend, myName) : null),
    [friend, sharing, myName],
  );
  if (friend?.lines.length && pair) return <ShareTotals {...pair} doneTo={`/friends/${friend.ref}`} />;

  const { back, owe } = headline(data?.friends ?? []);
  const sub = !data
    ? undefined
    : back.length + owe.length === 0
      ? 'You’re all settled up.'
      : [back.length && `${moneyList(back)} coming back to you.`, owe.length && `You owe ${moneyList(owe)}.`]
          .filter(Boolean)
          .join(' ');
  const total = friend ? nets(friend.lines, order) : [];
  return (
    <DeskPage crumbs={[{ label: 'Friends' }]} title="Friends" sub={sub}>
      {error ? (
        <section className="z-card">
          <SectionError message={error} onRetry={() => void load()} />
        </section>
      ) : !data ? (
        <div className="friends-desk">
          <section className="z-card">
            <SkeletonCard />
          </section>
          <section className="z-card">
            <SkeletonCard lines={6} />
          </section>
        </div>
      ) : data.friends.length + data.settled.length === 0 ? (
        <section className="z-card">
          <p className="desk-empty">Split a bill with friends and what each of them owes adds up here.</p>
        </section>
      ) : (
        <div className="friends-desk">
          <div className="friends-side">
            {friends.length > 0 && (
              <section className="z-card friends-list" aria-label="Friends">
                <FriendRows friends={friends} order={order} current={friend} short />
              </section>
            )}
            <SettledFriends list={data.settled} start={friends.length === 0} />
          </div>
          {friend ? (
            <section className="z-card friend-panel" aria-label={friend.name}>
              <header className="friend-panel-head">
                <Avatar
                  name={friend.name}
                  colourIndex={friend.colourIndex}
                  size={54}
                  src={friend.avatarUrl}
                  onZeno={friend.onZeno}
                />
                <div>
                  <h2 className="z-display">{balanceTitle(friend.name, total, friend.lines.length > 0)}</h2>
                  {total.length > 1 && (
                    <p className="z-muted small">{balanceNote(friend.name, friend.lines, total)}</p>
                  )}
                </div>
                {friend.lines.length > 0 && (
                  <span className="friend-actions">
                    {total.some((n) => n.cents > 0) && (
                      <button
                        type="button"
                        className="z-btn z-btn--ghost"
                        onClick={() => setRemind(reminderFor(friend, total))}
                      >
                        Remind
                      </button>
                    )}
                    <button type="button" className="z-btn" onClick={() => setSettling(true)}>
                      Settle up
                    </button>
                  </span>
                )}
              </header>
              {friend.lines.length > 0 && (
                <>
                  <h3 className="z-display">Open</h3>
                  <LineTable lines={friend.lines} name={friend.name} />
                </>
              )}
              {history.loading && <SkeletonCard lines={3} />}
              {history.error && <SectionError message={history.error} />}
              {history.years.map(([year, lines]) => (
                <div key={year}>
                  <h3 className="z-display">Settled in {year}</h3>
                  <LineTable lines={lines} name={friend.name} done />
                </div>
              ))}
            </section>
          ) : (
            <section className="z-card">
              <p className="desk-empty">
                {ref
                  ? 'That friend isn’t on any of your bills now.'
                  : 'Pick a friend to see your bills together.'}
              </p>
            </section>
          )}
          {friend && (
            <SettleSheet
              friend={friend}
              open={settling}
              order={order}
              onClose={() => setSettling(false)}
              onDone={async (n) => {
                await load();
                setSettling(false);
                toast(`${n} ${n === 1 ? 'share' : 'shares'} ticked off`);
              }}
            />
          )}
        </div>
      )}
      <RemindSheet to={remind} onClose={() => setRemind(null)} />
    </DeskPage>
  );
}
