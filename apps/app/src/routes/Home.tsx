import { formatMoney } from '@zeno/core';
import { Monkey } from '@zeno/ui';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { BillLine } from '../components/BillLine';
import { EarnScansRow } from '../components/EarnScans';
import { Icon } from '../components/Icon';
import { InstallHint } from '../components/InstallHint';
import { PhotoInput } from '../components/PhotoInput';
import { HomeScene } from '../components/Scenes';
import { TabBar } from '../components/TabBar';
import { colourVar } from '../components/people';
import { Avatar, ErrorNote, MeLink, Sheet } from '../components/ui';
import { AdSlot, ConsentBanner } from '../lib/ads';
import {
  currencyOrder,
  headline,
  moneyList,
  nets,
  settleLines,
  type Friend,
  type FriendLine,
} from '../lib/balances';
import { useBook, type Book } from '../lib/book';
import { unfinished, useDraft } from '../lib/draft';
import { monthKey, todaySg } from '../lib/format';
import { useWaiting } from '../lib/inbox';
import { useJobs } from '../lib/reader';
import { loadQuota, useManualEntry } from '../lib/quota';
import { useSession } from '../lib/session';
import { addMonth, loadSpending, monthName, sumOf, currenciesIn } from '../lib/spending';
import type { MyBill, Quota } from '../lib/types';
import { useUpload } from '../lib/upload';

/** The first thing you see: what's owed, what needs you, and the latest bills. */
export function Home() {
  const { ready, session, isGuest } = useSession();
  const { draft } = useDraft();
  const book = useBook();
  const quota = useQuota();
  const { list: waiting } = useWaiting();
  const jobs = useJobs();
  if (ready && !session) return <Navigate to="/" replace />;

  const empty =
    !book.loading &&
    !book.error &&
    !book.owedError &&
    book.rows.length + book.links.length + (book.balances?.friends.length ?? 0) === 0 &&
    !unfinished(draft) &&
    waiting.length + jobs.length === 0;
  const head = (
    <header className="page-header z-between">
      <span className="z-logo">
        <Monkey width={32} height={32} className="only-day" />
        <Monkey width={32} height={32} night className="only-night" />
        <span className="z-logo-word">zeno</span>
      </span>
      <MeLink />
    </header>
  );
  if (empty) return <FirstTime head={head} guest={isGuest} quota={quota} />;

  return (
    <div className="screen with-tabbar">
      {head}
      {book.loading ? (
        <LoadingTop />
      ) : (
        <Owed friends={book.balances?.friends ?? []} failed={book.owedError} />
      )}
      <main className="screen-main">
        <ErrorNote message={book.error} />
        <NeedsYou book={book} />
        <InstallHint />
        <div className="z-stack">
          <ScansLeft quota={quota.quota} onEarned={quota.set} />
          <SpentRow />
        </div>
        <section>
          <div className="h2-row">
            <h2 className="h2">Latest bills</h2>
            <Link to="/bills">All bills</Link>
          </div>
          {book.loading ? (
            <LinesLoading rows={3} />
          ) : (
            <ul className="plain-list">
              {book.rows
                .filter((r) => !book.asked.some((b) => b.bill_id === r.id))
                .slice(0, 4)
                .map((r) => (
                  <li key={r.id} className="bill-item">
                    <BillLine row={r} month />
                  </li>
                ))}
            </ul>
          )}
        </section>
        <AdSlot placement="history" />
        <ConsentBanner />
      </main>
      <TabBar />
    </div>
  );
}

function useQuota() {
  const { session } = useSession();
  const [quota, set] = useState<Quota | null>(null);
  useEffect(() => {
    if (session) void loadQuota().then((q) => q && set(q));
  }, [session]);
  return { quota, set };
}

function LoadingTop() {
  return (
    <section className="home-top" role="status" aria-label="Adding up what’s owed">
      <span className="skel" style={{ width: 210, height: 58, borderRadius: 16 }} />
      <span className="skel" style={{ width: 150, height: 20, marginTop: 12 }} />
      <span className="skel" style={{ height: 80, marginTop: 18, borderRadius: 22 }} />
    </section>
  );
}

/** Rows the shape of a bill, while they load. */
export function LinesLoading({ rows, label = 'Loading bills' }: { rows: number; label?: string }) {
  return (
    <ul className="plain-list" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="bill-item">
          <span className="bill-line" style={{ flex: 1 }}>
            <span className="skel" style={{ width: 30, height: 30, borderRadius: 10 }} />
            <span className="bill-mid">
              <span className="skel" style={{ width: `${46 + ((i * 17) % 30)}%`, height: 14 }} />
              <span className="skel" style={{ height: 8 }} />
            </span>
            <span className="skel" style={{ width: 72, height: 16 }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const MOST = 3;

/** Both sides of what's owed: the total, who it's with, and the other way round. */
export function owedSides(friends: readonly Friend[]) {
  const order = currencyOrder(friends);
  const { back, owe } = headline(friends);
  const top = back[0] ?? owe[0];
  if (!top) return null;
  const incoming = back.length > 0;
  const inBar = friends
    .map((f) => ({ f, cents: nets(f.lines, order).find((n) => n.currency === top.currency)?.cents ?? 0 }))
    .filter((x) => (incoming ? x.cents > 0 : x.cents < 0))
    .map((x) => ({ ...x, cents: Math.abs(x.cents) }))
    .sort((a, b) => b.cents - a.cents);
  return {
    top,
    incoming,
    inBar,
    owe,
    also: (incoming ? back : owe).slice(1),
    oweTo: friends.filter((f) => nets(f.lines, order).some((n) => n.cents < 0)),
  };
}

/** Everyone who owes, side by side, each as wide as what they owe. */
export function OwedBar({
  inBar,
  currency,
  most = MOST,
}: {
  inBar: readonly { f: Friend; cents: number }[];
  currency: string;
  most?: number;
}) {
  const shown = inBar.length > most ? inBar.slice(0, most - 1) : inBar;
  const rest = inBar.slice(shown.length).reduce((n, x) => n + x.cents, 0);
  return (
    <div className="home-segs">
      {shown.map(({ f, cents }) => (
        <Link
          key={f.ref}
          to={`/friends/${f.ref}`}
          className="seg"
          style={{ flex: `${cents} 1 0`, background: colourVar(f.colourIndex) }}
        >
          <span>{f.name}</span>
          <strong>{formatMoney(cents, currency)}</strong>
        </Link>
      ))}
      {rest > 0 && (
        <Link
          to="/friends"
          className="seg"
          style={{ flex: `${rest} 1 0`, background: 'var(--z-surface-2)', color: 'var(--z-ink)' }}
        >
          <span>{inBar.length - shown.length} more</span>
          <strong>{formatMoney(rest, currency)}</strong>
        </Link>
      )}
    </div>
  );
}

/** What's coming back to you, as one bar with a stretch for each friend. */
function Owed({ friends, failed }: { friends: readonly Friend[]; failed: boolean }) {
  const sides = useMemo(() => owedSides(friends), [friends]);
  if (failed)
    return (
      <section className="home-top">
        <p className="z-muted">We couldn’t add up what’s owed. Check your connection.</p>
      </section>
    );
  if (!sides)
    return (
      <section className="home-even">
        <h1>You’re all settled</h1>
        <p>Nothing owed either way.</p>
        <span className="peek" aria-hidden="true">
          <Monkey width={168} height={168} />
        </span>
      </section>
    );
  const { top, incoming, inBar, owe, also, oweTo } = sides;
  const amount = formatMoney(top.cents, top.currency);
  return (
    <section className="home-top" aria-label="What is owed">
      <div className="home-sum">
        <h1>
          <span className={`big-money${amount.length > 9 ? ' is-long' : ''}`}>{amount}</span>
          <span>
            {incoming ? 'coming back to you' : 'to pay back'}
            {also.length > 0 && `, and ${moneyList(also)}`}
          </span>
        </h1>
        <span className="home-peek" aria-hidden="true">
          <Monkey eyes="open" width={92} height={92} />
        </span>
      </div>
      <div className="home-bar">
        <OwedBar inBar={inBar} currency={top.currency} />
        <span className="home-hand" style={{ right: 81 }} aria-hidden="true" />
        <span className="home-hand" style={{ right: 31 }} aria-hidden="true" />
      </div>
      {incoming && owe.length > 0 && (
        <Link to={oweTo.length === 1 ? `/friends/${oweTo[0]!.ref}` : '/friends'} className="owe-line">
          <span>
            You owe <strong>{moneyList(owe)}</strong>
            {oweTo.length === 1 ? ` to ${oweTo[0]!.name}` : ` to ${oweTo.length} friends`}
          </span>
          <span className="chev-r">
            <Icon name="back" size={17} stroke={2} />
          </span>
        </Link>
      )}
    </section>
  );
}

type Said = { friend: Friend; line: FriendLine };

/** Things waiting for an answer: a payment to confirm, a bill to accept, friends still choosing, a bill not saved. */
export function NeedsYou({ book, none = null }: { book: Book; none?: ReactNode }) {
  const { draft, clear } = useDraft();
  const navigate = useNavigate();
  const [said, setSaid] = useState<Said | null>(null);
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paid = (book.balances?.friends ?? []).flatMap((friend) =>
    friend.lines.filter((l) => l.saidPaid && l.youPaid && l.canMark).map((line): Said => ({ friend, line })),
  );
  const left = unfinished(draft) ? draft : null;
  const { list: waiting, open } = useWaiting();
  const toRead = useJobs().filter((j) => j.state === 'waiting' || j.state === 'reading').length;
  if (paid.length + book.asked.length + book.links.length + waiting.length + toRead === 0 && !left)
    return none;
  const count = left?.receipt.items.length ?? 0;
  return (
    <section aria-labelledby="needs-you">
      <h2 id="needs-you" className="h2">
        Needs you
      </h2>
      {left && (
        <div className="need">
          <span className="need-icon" aria-hidden="true">
            <Icon name="receipt" size={21} />
          </span>
          <Link to="/check" className="need-text">
            <strong>{left.receipt.merchant?.trim() || 'A bill'} isn’t saved yet</strong>
            <span>
              {count} {count === 1 ? 'item' : 'items'},{' '}
              {formatMoney(left.receipt.totalCents, left.receipt.currency)}
            </span>
          </Link>
          <button
            type="button"
            className="z-icon-btn"
            aria-label="Discard this bill"
            onClick={() => setDropping(true)}
          >
            <Icon name="trash" size={18} />
          </button>
          <Link to="/check" className="pill-btn">
            Carry on
          </Link>
        </div>
      )}
      {toRead > 0 && (
        <div className="need">
          <span className="need-icon" aria-hidden="true">
            <Icon name="gallery" size={20} />
          </span>
          <Link to="/upload" className="need-text">
            <strong>Reading {toRead === 1 ? 'your picture' : `${toRead} pictures`}</strong>
            <span>They’ll wait for you here</span>
          </Link>
          <Link to="/upload" className="pill-btn">
            View
          </Link>
        </div>
      )}
      {waiting.map((w) => (
        <div key={w.id} className="need">
          <span className="need-icon" aria-hidden="true">
            <Icon name="receipt" size={21} />
          </span>
          <span className="need-text">
            <strong>{w.draft.receipt.merchant?.trim() || 'A bill'} is ready to check</strong>
            <span>
              {formatMoney(w.draft.receipt.totalCents, w.draft.receipt.currency)},{' '}
              {w.draft.receipt.items.length} {w.draft.receipt.items.length === 1 ? 'item' : 'items'}
            </span>
          </span>
          <button
            type="button"
            className="pill-btn"
            onClick={async () => {
              await open(w);
              navigate('/check');
            }}
          >
            Check
          </button>
        </div>
      ))}
      {paid.map((s) => (
        <div key={s.line.id} className="need">
          <Avatar
            name={s.friend.name}
            colourIndex={s.friend.colourIndex}
            size={42}
            src={s.friend.avatarUrl}
          />
          <Link to={`/bills/${s.line.billId}`} className="need-text">
            <strong>{s.friend.name} says it’s paid</strong>
            <span>
              {formatMoney(s.line.cents, s.line.currency)}, {s.line.merchant ?? 'Receipt'}
            </span>
          </Link>
          <button type="button" className="pill-btn" onClick={() => setSaid(s)}>
            Confirm
          </button>
        </div>
      ))}
      {book.asked.map((b) => (
        <AskedRow key={b.bill_id} bill={b} respond={book.respond} />
      ))}
      {book.links.map((l) => (
        <div key={l.id} className="need">
          <span className="need-icon" aria-hidden="true">
            <Icon name="people" size={21} />
          </span>
          <Link to={`/tap/${l.id}`} className="need-text">
            <strong>
              {l.friends === 0
                ? 'No one has joined yet'
                : l.done === l.friends
                  ? 'Everyone has picked'
                  : `${l.done} of ${l.friends} ${l.friends === 1 ? 'friend' : 'friends'} ${l.done === 1 ? 'has' : 'have'} picked`}
            </strong>
            <span>
              {formatMoney(Number(l.totalCents), l.currency)}, {l.merchant ?? 'Receipt'}
            </span>
          </Link>
          <Link to={`/tap/${l.id}`} className="pill-btn">
            View
          </Link>
        </div>
      ))}

      <Sheet open={!!said} onClose={() => setSaid(null)} title={`${said?.friend.name ?? ''} says it’s paid`}>
        {said && (
          <>
            <p className="z-muted">
              Check your bank for {formatMoney(said.line.cents, said.line.currency)} first.
            </p>
            <ErrorNote message={error} />
            <div className="btn-pair">
              <button type="button" className="z-btn z-btn--block z-btn--soft" onClick={() => setSaid(null)}>
                Not yet
              </button>
              <button
                type="button"
                className="z-btn z-btn--block"
                disabled={busy}
                aria-busy={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await settleLines([said.line]);
                    setSaid(null);
                    await book.load();
                  } catch {
                    setError('That didn’t save. Please try again.');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? 'Saving…' : 'Yes, got it'}
              </button>
            </div>
          </>
        )}
      </Sheet>
      <Sheet open={dropping} onClose={() => setDropping(false)} title="Discard this bill?">
        <p className="z-muted">
          {left?.scannedAt
            ? 'It hasn’t been saved. Reading the receipt again uses another scan.'
            : 'It hasn’t been saved yet.'}
        </p>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--soft"
            onClick={() => {
              setDropping(false);
              clear();
            }}
          >
            Discard it
          </button>
          <button
            type="button"
            className="z-btn z-btn--block"
            onClick={() => {
              setDropping(false);
              navigate('/check');
            }}
          >
            Carry on
          </button>
        </div>
      </Sheet>
    </section>
  );
}

function AskedRow({ bill, respond }: { bill: MyBill; respond: Book['respond'] }) {
  const [busy, setBusy] = useState(false);
  const fx = bill.fx_currency && bill.my_fx_share_cents != null;
  const share = fx
    ? formatMoney(Number(bill.my_fx_share_cents), bill.fx_currency!)
    : formatMoney(Number(bill.my_share_cents ?? 0), bill.currency);
  return (
    <div className="need">
      <Avatar name={bill.owner_name ?? '?'} colourIndex={4} size={42} />
      <Link to={`/bills/${bill.bill_id}`} className="need-text">
        <strong>{bill.owner_name ?? 'Someone'} added you to a bill</strong>
        <span>
          {share}, {bill.merchant ?? 'Receipt'}
        </span>
      </Link>
      <button
        type="button"
        className="pill-btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await respond(bill.my_participant_id!, 'accept');
          setBusy(false);
        }}
      >
        Accept
      </button>
    </div>
  );
}

/** Only when it matters: the last few scans, with a way to get more. */
function ScansLeft({ quota, onEarned }: { quota: Quota | null; onEarned: (q: Quota) => void }) {
  if (!quota || quota.max == null || (quota.remaining ?? 0) > 2) return null;
  const n = quota.remaining ?? 0;
  const per = quota.period === 'day' ? 'today' : quota.period === 'week' ? 'this week' : 'this month';
  return (
    <EarnScansRow
      quota={quota}
      onEarned={onEarned}
      title={`${n === 0 ? 'No' : n} ${n === 1 ? 'scan' : 'scans'} left ${per}`}
    />
  );
}

/** What was yours this month, and the way to Spending. */
function SpentRow() {
  const { session, signedIn } = useSession();
  const [spent, setSpent] = useState<{ month: string; text: string } | null>(null);
  useEffect(() => {
    if (!session) return;
    let on = true;
    const now = monthKey(todaySg());
    loadSpending(now, 2, signedIn)
      .then(({ totals }) => {
        // The month has only just begun: show the one that has something in it.
        const month = [now, addMonth(now, -1)].find((m) => totals.some((t) => t.month === m));
        const currency = month && currenciesIn(totals, [month])[0];
        if (on && month && currency)
          setSpent({ month, text: formatMoney(sumOf(totals, [month], currency).mine, currency) });
      })
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [session, signedIn]);
  if (!spent) return null;
  return (
    <Link to={`/spending?month=${spent.month}`} className="tile">
      <Icon name="trend" size={22} />
      <span className="tile-text">
        <strong>Spent in {monthName(spent.month, spent.month)}</strong>
      </span>
      <strong className="amt">{spent.text}</strong>
      <span className="chev-r">
        <Icon name="back" size={16} stroke={2} />
      </span>
    </Link>
  );
}

/** Nothing here yet: three ways to add the first bill. */
function FirstTime({
  head,
  guest,
  quota,
}: {
  head: ReactNode;
  guest: boolean;
  quota: ReturnType<typeof useQuota>;
}) {
  const typeIn = useManualEntry();
  const upload = useUpload();
  const photos = useRef<HTMLInputElement>(null);
  return (
    <div className="screen with-tabbar">
      {head}
      <section className="home-new">
        <h1>Scan your first bill</h1>
        <p>Zeno reads it. You tap who had what.</p>
      </section>
      <div className="home-scene" aria-hidden="true">
        <HomeScene />
      </div>
      <main className="screen-main">
        <ScansLeft quota={quota.quota} onEarned={quota.set} />
        <Link to="/scan" className="z-btn z-btn--block">
          <Icon name="frame" size={21} /> Scan a receipt
        </Link>
        <div className="pill-pair">
          <button type="button" className="pill-btn" onClick={() => photos.current?.click()}>
            <Icon name="gallery" size={19} /> Upload a picture
          </button>
          <button type="button" className="pill-btn" onClick={() => typeIn(null)}>
            <Icon name="pencil" size={18} /> Type it in
          </button>
        </div>
        {guest && (
          <p className="home-keep">
            Your bills stay on this phone. <Link to="/signup?next=/home">Create an account</Link> to keep
            them.
          </p>
        )}
        <PhotoInput ref={photos} onPick={upload} />
        <ConsentBanner />
      </main>
      <TabBar />
    </div>
  );
}
