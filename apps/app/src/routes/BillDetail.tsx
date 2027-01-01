import { formatMoney, sum } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { RemindSheet, SaidPaidCard, type Reminder } from '../components/claim';
import { Icon } from '../components/Icon';
import { PeopleBar } from '../components/people';
import { MySlip, ReceiptSlip } from '../components/ReceiptSlip';
import { Avatar, ErrorNote, FlowHeader, PaidTick, Sheet, Spinner } from '../components/ui';
import { Way } from '../components/Way';
import { SectionError, SkeletonCard } from '../components/desk';
import { changed } from '../lib/book';
import { api } from '../lib/clients';
import { computeShares, fromBillDetail, useDraft, type ComputedShare, type Draft } from '../lib/draft';
import { extraLabel, listNames } from '../lib/extras';
import { clock, formatDate } from '../lib/format';
import { deleteLocalBill, getLocalBill, saveLocalBill, type LocalBill } from '../lib/guest-store';
import { joinUrl, linkToken } from '../lib/links';
import { isTreatedShare, owed as owedOn } from '../lib/share-image';
import { useMyAvatar } from '../lib/session';
import type { BillDetail as Detail, Friend } from '../lib/types';

/** What happened to a request, when it isn't simply accepted. */
const STATUS: Record<string, string> = {
  pending: 'Request sent',
  declined: 'Said not me',
  left: 'Left the bill',
};

/** One person on the bill, ready to show. */
interface Line {
  share: ComputedShare;
  /** As written on the page: "You", or their name. */
  name: string;
  me: boolean;
  payer: boolean;
  paid: boolean;
  /** As sent to their phone: what they owe, in the currency the group settles in. */
  amount: string;
  cents: number;
  avatarUrl?: string | null;
  onZeno: boolean;
  note?: string;
  onToggle?: () => void;
  onLink?: () => void;
  onRemind?: () => void;
  /** Says it's paid: asked about above, so left out of the list. */
  claims?: boolean;
}

const say = (code: unknown) => errorMessage(code instanceof ApiRequestError ? code.code : 'network');

/** "S$84.53 still to come" */
function barSays(lines: Line[], total: (cents: number) => string): string {
  const due = lines.filter((l) => !l.payer && !l.paid && l.cents > 0);
  if (lines.length === 1) return 'Just you';
  if (due.length === 0) return 'All settled up';
  const sumDue = total(due.reduce((n, l) => n + l.cents, 0));
  const payer = lines.find((l) => l.payer);
  const mine = due.find((l) => l.me);
  if (payer?.me) return `${sumDue} still to come`;
  if (mine) return `You owe ${payer?.name ?? 'the payer'} ${mine.amount}`;
  return `${sumDue} still to pay`;
}

function statusOf(l: Line): string {
  const s = l.payer
    ? 'Paid the bill'
    : isTreatedShare(l.share)
      ? 'Treated'
      : l.cents === 0
        ? 'Nothing to pay'
        : l.cents < 0
          ? l.paid
            ? 'Paid back'
            : 'To get back'
          : l.paid
            ? 'Paid'
            : 'Not paid yet';
  return l.note ? `${s}. ${l.note}` : s;
}

/** The parts of a bill, the same for one in your account, one from a friend and one kept on this phone. */
function BillPage({
  draft,
  lines,
  desktop,
  backTo,
  top,
  change,
  send,
  children,
  notes,
  footer,
  tall = false,
  remove,
  mine,
}: {
  draft: Draft;
  lines: Line[];
  desktop?: boolean;
  backTo: string;
  /** Above the name of the place: "Ben added you to a bill". */
  top?: ReactNode;
  change?: () => void;
  send?: () => void;
  children?: ReactNode;
  notes?: ReactNode;
  footer?: ReactNode;
  /** Two buttons in the footer. */
  tall?: boolean;
  remove?: { label: string; go: () => void };
  /** Somebody else's bill: what I had, instead of everyone. */
  mine?: Line;
}) {
  const [open, setOpen] = useState(false);
  const r = draft.receipt;
  const { fx } = computeShares(draft);
  const payer = lines.find((l) => l.payer);
  const title = r.merchant ?? 'Receipt';
  const when = r.date
    ? `${formatDate(r.date, { weekday: 'short', day: 'numeric', month: 'short' })}${r.time ? `, ${clock(r.time)}` : ''}. `
    : '';
  const sub = `${when}${payer?.name ?? 'Someone'} paid ${formatMoney(r.totalCents, r.currency)}${
    fx ? `, ${formatMoney(fx.totalCents, fx.to)}` : ''
  }.`;
  const bar = lines.length > 1 && (
    <PeopleBar
      people={lines.map((l) => ({
        name: l.name,
        colourIndex: l.share.person.colourIndex,
        cents: l.cents,
        text: l.amount,
        owing: !l.payer && !l.paid && l.cents > 0,
      }))}
    />
  );
  const says = (
    <p className="bar-says" aria-live="polite">
      {barSays(lines, (c) => formatMoney(c, fx?.to ?? r.currency))}
    </p>
  );
  const order = [...lines].sort(
    (a, b) => Number(a.payer) - Number(b.payer) || Number(a.paid) - Number(b.paid),
  );
  const people = lines.length > 1 && !mine && (
    <ul className="plain-list owes" aria-label="Who owes what">
      {order
        .filter((l) => !(l.payer && l.me) && !l.claims)
        .map((l) => {
          const p = l.share.person;
          const extras = isTreatedShare(l.share) ? [] : l.share.extras.filter((e) => e.cents !== 0);
          return (
            <li key={l.share.index} className="owe-row">
              <Avatar
                name={p.name}
                colourIndex={p.colourIndex}
                size={42}
                src={l.avatarUrl}
                onZeno={l.onZeno}
              />
              <span className="owe-text">
                <strong className="owe-name">{l.name}</strong>
                <span className={l.paid || l.payer ? 'good-ink small' : 'z-muted small'}>{statusOf(l)}</span>
                {extras.map((e, i) => (
                  <span key={i} className="z-muted small">
                    {extraLabel(
                      e,
                      (k) => draft.people[k]?.name ?? '',
                      (k) => r.adjustments[k]?.label ?? 'Voucher',
                    )}{' '}
                    {formatMoney(e.cents, r.currency)}
                  </span>
                ))}
                {l.onLink && (
                  <button type="button" className="link-btn small" onClick={l.onLink}>
                    Is {l.name} on Zeno?
                  </button>
                )}
              </span>
              <span className={`owe-amt amt${l.paid || l.payer ? ' is-settled' : ''}`}>{l.amount}</span>
              {l.payer || l.cents === 0 ? (
                <span className="paid-tick-space" aria-hidden="true" />
              ) : (
                <PaidTick paid={l.paid} name={l.name} onToggle={l.onToggle} />
              )}
            </li>
          );
        })}
    </ul>
  );
  const names = (i: number) => lines[i]?.name ?? '';
  const slip = <ReceiptSlip draft={draft} names={names} />;
  const count = r.items.length;
  const fold = (
    <div className="fold">
      <button type="button" className="fold-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="receipt" size={20} />
        <strong>
          The receipt, {count} {count === 1 ? 'item' : 'items'}
        </strong>
        <span className="fold-chev">
          <Icon name="back" size={18} stroke={2} />
        </span>
      </button>
      {open && slip}
    </div>
  );
  const mineSlip = mine && (
    <>
      <h2 className="h2">What you had</h2>
      <MySlip draft={draft} share={mine.share} amount={mine.amount} label="Your share" />
    </>
  );
  const removeButton = remove && (
    <button type="button" className="pill-btn is-danger bill-remove" onClick={remove.go}>
      <Icon name="trash" size={18} /> {remove.label}
    </button>
  );

  if (desktop)
    return (
      <div className="desk-pane-body">
        <div className="pane-head">
          <div>
            {top}
            <h1 className="page-lead">{title}</h1>
            <p className="z-muted">{sub}</p>
          </div>
          <div className="head-side">
            {change && (
              <button type="button" className="pill-btn" onClick={change}>
                <Icon name="pencil" size={16} /> Change
              </button>
            )}
            {send && (
              <button type="button" className="pill-btn" onClick={send}>
                <Icon name="share" size={16} /> Send
              </button>
            )}
          </div>
        </div>
        {bar}
        <div className="desk-cols">
          <section>
            {says}
            {children}
            {mineSlip}
            {people}
            {notes}
            {footer}
            {removeButton}
          </section>
          <section>{slip}</section>
        </div>
      </div>
    );

  return (
    <div className="screen">
      <FlowHeader
        title={title}
        sub={sub}
        backTo={backTo}
        above={top}
        action={
          change || send ? (
            <span className="head-side">
              {change && (
                <button type="button" className="z-icon-btn" aria-label="Change this bill" onClick={change}>
                  <Icon name="pencil" size={19} />
                </button>
              )}
              {send && (
                <button type="button" className="z-icon-btn" aria-label="Send this bill" onClick={send}>
                  <Icon name="share" size={19} />
                </button>
              )}
            </span>
          ) : undefined
        }
      >
        {!top && bar}
        {!top && says}
      </FlowHeader>
      <main className={`screen-main${footer ? (tall ? ' with-two' : ' with-footer') : ''}`}>
        {children}
        {mineSlip}
        {people}
        {fold}
        {notes}
        {removeButton}
      </main>
      {footer && <div className="footer-cta">{footer}</div>}
    </div>
  );
}

export function BillDetail({ desktop = false, billId }: { desktop?: boolean; billId?: string }) {
  const { id: inUrl = '' } = useParams();
  const id = billId ?? inUrl;
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const location = useLocation();
  const { start } = useDraft();
  const [bill, setBill] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [linking, setLinking] = useState<{ id: string; name: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const [remind, setRemind] = useState<Reminder | null>(null);
  const state = location.state as { warnings?: string[] } | null;
  const warnings = state?.warnings ?? [];

  const load = useCallback(async () => {
    try {
      setBill(await api.get<Detail>(`/v1/bills/${encodeURIComponent(id)}`));
      setError(null);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) setMissing(true);
      else setError(say(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const back = desktop ? '/bills' : '/home';
  if (missing)
    return desktop ? (
      <div className="none">
        <p>This bill isn’t here any more</p>
        <span className="z-muted">It may have been deleted, or you left it.</span>
      </div>
    ) : (
      <div className="screen">
        <FlowHeader
          title="This bill isn’t here any more"
          sub="It may have been deleted, or you left it."
          backTo={back}
        />
      </div>
    );
  if (!bill) {
    if (desktop)
      return (
        <div className="desk-pane-body">
          {error ? <SectionError message={error} onRetry={load} /> : <SkeletonCard lines={9} />}
        </div>
      );
    return error ? (
      <div className="screen">
        <FlowHeader title="This bill didn’t open" sub={error} backTo={back} />
        <main className="screen-main">
          <button type="button" className="z-btn z-btn--block" onClick={() => void load()}>
            Try again
          </button>
        </main>
      </div>
    ) : (
      <Spinner label="Opening the bill" />
    );
  }

  const b = bill.bill;
  const draft = fromBillDetail(bill);
  const split = computeShares(draft);
  const fxCur = b.fx_currency && b.fx_total_cents != null ? b.fx_currency : null;
  const meLine = bill.participants.find((p) => p.isMe);
  const asked = !bill.isOwner && meLine?.invite_status === 'pending';
  const payerLine = bill.participants.find((p) => p.id === b.payer_participant_id);
  // Chasing money is for whoever paid: you, on your own bill.
  const youPaid = bill.isOwner && !!payerLine?.isMe;
  const token = linkToken(bill.link?.state === 'locked' ? bill.link.id : undefined);
  const saidPaid = new Set(bill.link?.saidPaid ?? []);

  async function act(fn: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    try {
      await fn();
      changed();
      await load();
      return true;
    } catch (e) {
      setError(say(e));
      return false;
    }
  }
  /** Gone from your bills: leave the page too. */
  async function leave(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      changed();
      navigate(back, { replace: true });
    } catch (e) {
      setConfirmDelete(false);
      setError(say(e));
    }
  }
  const respond = (action: 'accept' | 'decline' | 'leave') =>
    api.post(`/v1/participants/${meLine!.id}/respond`, { action });

  const lines: Line[] = bill.participants.map((p, i) => {
    // What was saved is what everyone was told, so it's what shows.
    const cents = fxCur && p.fx_share_cents != null ? Number(p.fx_share_cents) : Number(p.share_cents);
    const payer = p.id === b.payer_participant_id;
    const share = { ...split.shares[i]!, shareCents: Number(p.share_cents) };
    const amount = formatMoney(Math.abs(cents), fxCur ?? b.currency);
    const name = p.isMe ? 'You' : p.display_name;
    const canToggle = !payer && (bill.isOwner || (p.isMe && p.invite_status === 'accepted'));
    return {
      share,
      name,
      me: p.isMe,
      payer,
      paid: !!p.paid_at,
      amount,
      cents,
      avatarUrl: p.isMe ? (myAvatar ?? p.avatarUrl) : p.avatarUrl,
      onZeno: !p.isMe && p.isLinked,
      note: payer ? undefined : STATUS[p.invite_status],
      onToggle: canToggle
        ? () => void act(() => api.post(`/v1/participants/${p.id}/paid`, { paid: !p.paid_at }))
        : undefined,
      onLink:
        bill.isOwner && !p.isLinked && !p.isMe && p.invite_status === 'none'
          ? () => setLinking({ id: p.id, name: p.display_name })
          : undefined,
      claims: youPaid && saidPaid.has(p.id) && !p.paid_at && !payer,
      onRemind: () =>
        setRemind({
          name: p.display_name,
          merchant: b.merchant,
          amount,
          url: token ? joinUrl(token) : null,
        }),
    };
  });
  const claims = lines.filter((l) => l.claims).map((l) => bill.participants[l.share.index]!);
  const due = youPaid ? lines.filter((l) => !l.payer && !l.paid && !l.claims && l.cents > 0) : [];
  const mine = bill.isOwner ? undefined : lines.find((l) => l.me);
  const payerName = payerLine?.display_name ?? 'them';

  function edit(to: '/check' | '/share') {
    start({
      ...draft,
      editing: { returnTo: `/bills/${b.id}`, entry: to === '/share' ? 'share' : 'check' },
    });
    navigate(to);
  }

  const footer = asked ? (
    <div className="two-col">
      <button
        type="button"
        className="z-btn z-btn--ghost"
        onClick={() => void leave(() => respond('decline'))}
      >
        Not me
      </button>
      <button type="button" className="z-btn" onClick={() => void act(() => respond('accept'))}>
        Accept
      </button>
    </div>
  ) : bill.isOwner ? (
    due.length > 0 && (
      <button
        type="button"
        className="z-btn z-btn--block"
        onClick={() => (due.length === 1 ? due[0]!.onRemind!() : setAsking(true))}
      >
        <Icon name="chat" size={20} /> Remind{' '}
        {due.length > 2 ? `${due.length} people` : listNames(due.map((l) => l.name))}
      </button>
    )
  ) : (
    meLine?.invite_status === 'accepted' && (
      <div className="z-stack">
        {mine?.onToggle && mine.cents > 0 && (
          <button
            type="button"
            className={`z-btn z-btn--block${mine.paid ? ' z-btn--ghost' : ''}`}
            onClick={mine.onToggle}
          >
            {mine.paid ? 'I haven’t paid yet' : `I paid ${payerName}`}
          </button>
        )}
        <button
          type="button"
          className="z-btn z-btn--block z-btn--ghost"
          onClick={() => void leave(() => respond('leave'))}
        >
          Leave this bill
        </button>
      </div>
    )
  );

  return (
    <>
      <BillPage
        draft={draft}
        lines={lines}
        desktop={desktop}
        backTo={back}
        mine={mine}
        top={
          asked ? (
            <p className="asked-by">
              <Avatar
                name={payerName}
                colourIndex={payerLine?.colour_index ?? 0}
                size={48}
                src={payerLine?.avatarUrl}
              />
              You were added to a bill
            </p>
          ) : undefined
        }
        change={bill.isOwner ? () => edit('/check') : undefined}
        send={bill.isOwner ? () => edit('/share') : undefined}
        remove={bill.isOwner ? { label: 'Delete this bill', go: () => setConfirmDelete(true) } : undefined}
        footer={footer || undefined}
        tall={!asked && !bill.isOwner}
        notes={
          asked ? (
            <p className="hint-line">
              Accept to keep it in your bills. Only your share counts towards your spending.
            </p>
          ) : !bill.isOwner ? (
            <p className="hint-line">If whoever added this bill changes it, your share changes too.</p>
          ) : undefined
        }
      >
        {warnings.map((w) => (
          <p key={w} className="z-note z-note--warn small">
            {w}
          </p>
        ))}
        <ErrorNote message={error} />
        {claims.map((p) => (
          <SaidPaidCard
            key={p.id}
            name={p.display_name}
            colourIndex={p.colour_index}
            amount={lines.find((l) => l.share.index === bill.participants.indexOf(p))?.amount ?? ''}
            onYes={() => void act(() => api.post(`/v1/participants/${p.id}/paid`, { paid: true }))}
            onNo={() => void act(() => api.post(`/v1/links/${bill.link!.id}/lines/${p.id}/not-paid`))}
          />
        ))}
      </BillPage>

      <DeleteSheet
        open={confirmDelete}
        text="It’s removed for everyone on it, and can’t be undone."
        onClose={() => setConfirmDelete(false)}
        onDelete={() => void leave(() => api.del(`/v1/bills/${b.id}`))}
      />
      <Sheet open={asking} onClose={() => setAsking(false)} title="Remind who?">
        <ul className="ways">
          {due.map((l) => (
            <Way
              key={l.share.index}
              face={
                <Avatar name={l.name} colourIndex={l.share.person.colourIndex} size={46} src={l.avatarUrl} />
              }
              title={l.name}
              sub={l.amount}
              onClick={() => {
                setAsking(false);
                l.onRemind!();
              }}
            />
          ))}
        </ul>
      </Sheet>
      <RemindSheet to={remind} onClose={() => setRemind(null)} />
      <LinkSheet billId={b.id} person={linking} onClose={() => setLinking(null)} onDone={load} />
    </>
  );
}

function DeleteSheet({
  open,
  text,
  onClose,
  onDelete,
}: {
  open: boolean;
  text: string;
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Delete this bill?">
      <p className="z-muted">{text}</p>
      <div className="btn-pair">
        <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={onDelete}>
          Delete it
        </button>
        <button type="button" className="z-btn z-btn--block" onClick={onClose}>
          Keep it
        </button>
      </div>
    </Sheet>
  );
}

/** Puts a name on the bill together with their Zeno account. They choose whether to accept. */
function LinkSheet({
  billId,
  person,
  onClose,
  onDone,
}: {
  billId: string;
  person: { id: string; name: string } | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = person?.id;
  useEffect(() => {
    if (!id) return;
    setSent(false);
    setError(null);
    setText('');
    api
      .get<{ friends: Friend[] }>('/v1/friends')
      .then((r) => setFriends(r.friends))
      .catch(() => setFriends([]));
  }, [id]);

  async function link(body: { friendId: string } | { email: string } | { username: string }) {
    setError(null);
    try {
      await api.post(`/v1/bills/${billId}/participants/${id}/link`, body);
      setSent(true);
      onDone();
    } catch (e) {
      setError(say(e));
    }
  }
  const needle = text.trim().toLowerCase().replace(/^@/, '');
  const shown = (friends ?? []).filter(
    (f) => f.name.toLowerCase().includes(needle) || (f.username ?? '').includes(needle),
  );
  const name = person?.name ?? '';

  return (
    <Sheet open={!!person} onClose={onClose} title={sent ? 'Request sent' : `Is ${name} on Zeno?`}>
      {sent ? (
        <>
          <p className="z-muted">{name} sees this bill and chooses whether to accept it.</p>
          <button type="button" className="z-btn z-btn--block" onClick={onClose}>
            Done
          </button>
        </>
      ) : (
        <form
          className="z-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(needle)) void link({ email: needle });
            else if (/^[a-z0-9]{5,20}$/.test(needle)) void link({ username: needle });
            else setError('Enter a Zeno username or an email address.');
          }}
        >
          <label className="find">
            <Icon name="search" size={19} />
            <input
              type="text"
              inputMode="email"
              aria-label="Username or email"
              placeholder="@username or email"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              maxLength={254}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {shown.length > 0 && (
            <ul className="plain-list add-list" aria-label="Your friends">
              {shown.slice(0, 20).map((f) => (
                <li key={f.id} className="add-row">
                  <Avatar name={f.name} colourIndex={1} size={40} src={f.avatarUrl} />
                  <span className="tick-text">
                    <strong>{f.name}</strong>
                    {f.username && <span>@{f.username}</span>}
                  </span>
                  <button
                    type="button"
                    className="z-icon-btn"
                    aria-label={`Send ${f.name} the request`}
                    onClick={() => void link({ friendId: f.id })}
                  >
                    <Icon name="plus" size={19} stroke={2.2} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="z-muted small">
            {name} gets a request. Once it’s accepted, this bill shows there too. We don’t say whether an
            email has an account.
          </p>
          <ErrorNote message={error} />
          <button className="z-btn z-btn--block" disabled={!needle}>
            Send the request
          </button>
        </form>
      )}
    </Sheet>
  );
}

/** A guest bill stored on this phone. */
export function LocalBillDetail() {
  const { id = '' } = useParams();
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const { start } = useDraft();
  const [bill, setBill] = useState<LocalBill | null | undefined>(undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    getLocalBill(id)
      .then((b) => setBill(b ?? null))
      .catch(() => setBill(null));
  }, [id]);

  if (bill === undefined) return <Spinner label="Opening the bill" />;
  if (bill === null)
    return (
      <div className="screen">
        <FlowHeader title="This bill isn’t on this phone any more" backTo="/home" />
      </div>
    );

  const d: Draft = bill.draft;
  const { shares, fx } = computeShares(d);
  const open = (to: '/check' | '/share') => {
    start({
      ...d,
      dirty: false,
      editing: { returnTo: `/local/${bill.id}`, entry: to === '/share' ? 'share' : 'check' },
    });
    navigate(to);
  };
  async function setPaid(index: number) {
    const next = { ...d, people: d.people.map((p, i) => (i === index ? { ...p, paid: !p.paid } : p)) };
    await saveLocalBill(next);
    setBill({ ...bill!, draft: next });
    changed();
  }
  const lines: Line[] = shares.map((s) => ({
    share: s,
    name: s.person.isOwner ? 'You' : s.person.name,
    me: !!s.person.isOwner,
    payer: s.index === d.payerIndex,
    paid: !!s.person.paid,
    amount: owedOn({ fx, currency: d.receipt.currency }, s),
    cents: fx && s.convertedCents != null ? s.convertedCents : s.shareCents,
    avatarUrl: s.person.isOwner ? myAvatar : s.person.avatarUrl,
    onZeno: false,
    onToggle: () => void setPaid(s.index),
  }));
  const people = sum(lines.map((l) => (l.cents > 0 ? 1 : 0)));

  return (
    <>
      <BillPage
        draft={d}
        lines={lines}
        backTo="/home"
        change={() => open('/check')}
        send={() => open('/share')}
        remove={{ label: 'Delete from this phone', go: () => setConfirmDelete(true) }}
        footer={
          people > 1 ? (
            <button type="button" className="z-btn z-btn--block" onClick={() => open('/share')}>
              <Icon name="share" size={20} /> Send the picture
            </button>
          ) : undefined
        }
      >
        <div className="tile">
          <span className="tile-text">
            <strong>Only on this phone</strong>
            <span>A free account keeps your bills safe.</span>
          </span>
          <Link to="/signup" className="pill-btn">
            Create one
          </Link>
        </div>
      </BillPage>
      <DeleteSheet
        open={confirmDelete}
        text="It’s only on this phone, so it can’t be brought back."
        onClose={() => setConfirmDelete(false)}
        onDelete={async () => {
          await deleteLocalBill(bill.id);
          changed();
          navigate('/home', { replace: true });
        }}
      />
    </>
  );
}
