import {
  formatMoney,
  formatRate,
  includedLabel,
  isCounted,
  isIncludedCharge,
  itemPriceBeforePromo,
  itemPromosCents,
  portionLabel,
  sum,
} from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { RemindSheet, SaidPaidCard, type Reminder } from '../components/claim';
import { Icon } from '../components/Icon';
import { Printed } from '../components/translate';
import { Avatar, ErrorNote, FlowHeader, isOnZeno, PaidTick, Sheet, Spinner } from '../components/ui';
import { api } from '../lib/clients';
import { DeskPage, SectionError, SkeletonCard } from '../components/desk';
import { computeShares, fromBillDetail, useDraft, type Draft } from '../lib/draft';
import { extraLabel } from '../lib/extras';
import { formatDate } from '../lib/format';
import { isTreatedShare, owed as owedOn } from '../lib/share-image';
import { deleteLocalBill, getLocalBill, type LocalBill } from '../lib/guest-store';
import type { BillDetail as Detail, Friend } from '../lib/types';
import { joinUrl, linkToken } from '../lib/links';
import { useMyAvatar } from '../lib/session';
import { useReceiptTax } from '../lib/tax';
import { categoryLabel } from '../lib/categories';

// Accepted (on Zeno) shows as a tick next to the name instead of words.
const STATUS: Record<string, string> = {
  pending: 'Request sent',
  declined: 'Said not me',
  left: 'Left the bill',
};

export function BillDetail({ desktop = false }: { desktop?: boolean }) {
  const { id = '' } = useParams();
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const location = useLocation();
  const { start } = useDraft();
  const [bill, setBill] = useState<Detail | null>(null);
  const taxLabel = useReceiptTax(bill?.bill.currency).label;
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const [remind, setRemind] = useState<Reminder | null>(null);
  const warnings = (location.state as { warnings?: string[] } | null)?.warnings ?? [];

  const load = useCallback(async () => {
    try {
      setBill(await api.get<Detail>(`/v1/bills/${encodeURIComponent(id)}`));
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) setMissing(true);
      else setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const back = desktop ? '/receipts' : '/history';
  if (missing && desktop)
    return (
      <DeskPage
        crumbs={[{ label: 'Receipts', to: '/receipts' }, { label: 'Bill' }]}
        title="Bill not available"
      >
        <p className="z-card">This bill isn’t available. It may have been deleted, or you left it.</p>
      </DeskPage>
    );
  if (missing)
    return (
      <div className="screen">
        <FlowHeader title="Bill" backTo={back} />
        <main className="screen-main">
          <p className="z-note">This bill isn’t available. It may have been deleted, or you left it.</p>
        </main>
      </div>
    );
  if (!bill) {
    if (desktop)
      return (
        <DeskPage crumbs={[{ label: 'Receipts', to: '/receipts' }, { label: 'Bill' }]} title="Bill">
          {error ? (
            <SectionError message={error} onRetry={load} />
          ) : (
            <div className="bill-grid">
              <SkeletonCard lines={10} />
              <SkeletonCard lines={5} />
            </div>
          )}
        </DeskPage>
      );
    return error ? <ErrorNote message={error} /> : <Spinner label="Opening the bill" />;
  }

  const b = bill.bill;
  const cur = b.currency;
  const me = bill.participants.find((p) => p.isMe);
  // Settled in another currency: shares show converted, with the receipt's amount underneath.
  const fxCur = b.fx_currency && b.fx_total_cents != null ? b.fx_currency : null;
  const owed = (p: { share_cents: number; fx_share_cents?: number | null }) =>
    fxCur && p.fx_share_cents != null
      ? formatMoney(Math.abs(Number(p.fx_share_cents)), fxCur)
      : formatMoney(Math.abs(Number(p.share_cents)), cur);
  // Vouchers and treats, worked out the same way as when the bill was split.
  const split = computeShares(fromBillDetail(bill)).shares;
  const extrasOf = (i: number) => {
    const s = split[i];
    if (!s || isTreatedShare(s)) return null;
    return s.extras
      .filter((e) => e.cents !== 0)
      .map(
        (e) =>
          `${extraLabel(
            e,
            (k) => bill.participants[k]?.display_name ?? '',
            (k) => b.adjustments[k]?.label ?? 'Voucher',
          )} ${formatMoney(e.cents, cur)}`,
      )
      .join(' · ');
  };
  const itemsTotal = sum(bill.items.map((i) => Number(i.total_cents)));
  const savedOnItems = sum(bill.items.map((i) => Number(i.discount_cents ?? 0)));
  const whoHad = (itemId: string) =>
    bill.allocations
      .filter((a) => a.bill_item_id === itemId)
      .map((a) => {
        const name = bill.participants.find((p) => p.id === a.participant_id)?.display_name;
        if (!name || a.portion_num == null || a.portion_den == null || a.portion_num === a.portion_den)
          return name;
        const qty = bill.items.find((i) => i.id === itemId)?.qty ?? 1;
        return `${name} ${portionLabel({ num: a.portion_num, den: a.portion_den }, qty)}`;
      })
      .filter(Boolean)
      .join(', ');

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    }
  }

  function edit(to: '/check' | '/share') {
    start({
      ...fromBillDetail(bill!),
      editing: { returnTo: `/bills/${b.id}`, entry: to === '/share' ? 'share' : 'check' },
    });
    navigate(to);
  }

  const inviteCard = me && !bill.isOwner && me.invite_status === 'pending' && (
    <section className="z-card invite-card">
      <p>
        You were added to this bill. Your share is <strong>{owed(me)}</strong>
        {fxCur ? ` (${formatMoney(Number(me.share_cents), cur)} on the receipt)` : ''}.
      </p>
      <div className="two-col">
        <button
          type="button"
          className="z-btn z-btn--ghost"
          onClick={() =>
            act(() => api.post(`/v1/participants/${me.id}/respond`, { action: 'decline' })).then(() =>
              navigate('/history'),
            )
          }
        >
          Not me
        </button>
        <button
          type="button"
          className="z-btn"
          onClick={() => act(() => api.post(`/v1/participants/${me.id}/respond`, { action: 'accept' }))}
        >
          Accept
        </button>
      </div>
    </section>
  );
  const receiptCard = (
    <article className="z-paper receipt" aria-label="Receipt">
      <p className="receipt-merchant">{(b.merchant ?? 'Receipt').toUpperCase()}</p>
      <p className="receipt-date">
        {formatDate(b.receipt_date ?? b.created_at, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })}
        {b.receipt_time ? ` · ${b.receipt_time.slice(0, 5)}` : ''}
        {b.category ? ` · ${categoryLabel(b.category)}` : ''}
      </p>
      <ul className="plain-list receipt-lines">
        {bill.items.map((it) => {
          const off = Number(it.discount_cents ?? 0);
          return (
            <Fragment key={it.id}>
              <li>
                <span>
                  {it.qty > 1 ? `${it.qty} ` : ''}
                  {it.name}
                  <Printed name={it.printed_name} />
                  {b.split_mode === 'items' && <span className="receipt-who">{whoHad(it.id)}</span>}
                </span>
                <span>{formatMoney(Number(it.total_cents) + off, cur, { symbol: false })}</span>
              </li>
              {off > 0 && (
                <li className="receipt-promo">
                  <span>Promo</span>
                  <span>{formatMoney(-off, cur, { symbol: false })}</span>
                </li>
              )}
            </Fragment>
          );
        })}
      </ul>
      <ul className="plain-list receipt-lines receipt-sub">
        <li>
          <span>Subtotal</span>
          <span>{formatMoney(itemsTotal, cur, { symbol: false })}</span>
        </li>
        {b.adjustments
          .filter((a) => !isIncludedCharge(a, a.counted !== false))
          .map((a, i) => (
            <li key={i} className={a.counted === false ? 'is-off' : undefined}>
              <span>
                {a.label}
                {a.counted === false && <span className="z-muted"> · not counted</span>}
              </span>
              <span>
                {a.counted === false
                  ? `(${formatMoney(Math.abs(Number(a.amountCents)), cur, { symbol: false })})`
                  : formatMoney(Number(a.amountCents), cur, { symbol: false })}
              </span>
            </li>
          ))}
        <li className="receipt-total">
          <span>TOTAL</span>
          <span>{formatMoney(Number(b.total_cents), cur)}</span>
        </li>
        {/* Tax already in the prices: printed under the total, as on the receipt. */}
        {b.adjustments
          .filter((a) => isIncludedCharge(a, a.counted !== false))
          .map((a, i) => (
            <li key={`incl-${i}`} className="receipt-incl">
              <span>{includedLabel(a, { taxLabel, totalCents: Number(b.total_cents) })}</span>
              <span>{formatMoney(Math.abs(Number(a.amountCents)), cur, { symbol: false })}</span>
            </li>
          ))}
        {savedOnItems > 0 && (
          <li className="receipt-saved">
            <span>You saved</span>
            <span>{formatMoney(savedOnItems, cur, { symbol: false })}</span>
          </li>
        )}
        {fxCur && b.fx_rate != null && (
          <li className="receipt-conv">
            <span>
              In {fxCur} at {formatRate(cur, fxCur, Number(b.fx_rate))}
              {b.fx_source === 'manual' ? ' (rate entered by hand)' : ''}
            </span>
            <span>{formatMoney(Number(b.fx_total_cents), fxCur)}</span>
          </li>
        )}
      </ul>
    </article>
  );
  const payerLine = bill.participants.find((p) => p.id === b.payer_participant_id);
  // Chasing money is for whoever paid: you, on your own bill.
  const youPaid = bill.isOwner && !!payerLine?.isMe;
  const token = linkToken(bill.link?.state === 'locked' ? bill.link.id : undefined);
  const saidPaid = new Set(bill.link?.saidPaid ?? []);
  const saidPaidCards =
    youPaid &&
    bill.participants
      .filter((p) => saidPaid.has(p.id) && !p.paid_at && p.id !== b.payer_participant_id)
      .map((p) => (
        <SaidPaidCard
          key={p.id}
          name={p.display_name}
          colourIndex={p.colour_index}
          amount={owed(p)}
          onYes={() => void act(() => api.post(`/v1/participants/${p.id}/paid`, { paid: true }))}
          onNo={() => void act(() => api.post(`/v1/links/${bill.link!.id}/lines/${p.id}/not-paid`))}
        />
      ));
  const owesCard = (
    <section className="z-card owes" aria-label="People on this bill">
      <h2 className="card-title">{b.split_mode === 'even' ? 'Split evenly' : 'Who owes what'}</h2>
      <ul className="plain-list">
        {bill.participants.map((p, index) => {
          const payer = p.id === b.payer_participant_id;
          const cents = Number(p.share_cents);
          const nothing = cents === 0 && !payer;
          const treated = !!split[index] && isTreatedShare(split[index]);
          const extra = extrasOf(index);
          const canToggle = !payer && (bill.isOwner || (p.isMe && p.invite_status === 'accepted'));
          return (
            <li key={p.id} className={`owe-row${extra ? ' has-extra' : ''}`}>
              <Avatar
                name={p.display_name}
                colourIndex={p.colour_index}
                size={30}
                src={p.isMe ? (myAvatar ?? p.avatarUrl) : p.avatarUrl}
                onZeno={!p.isMe && p.isLinked}
              />
              <span className="owe-text">
                <strong className="owe-name">
                  {p.display_name}
                  {p.isMe ? ' (you)' : ''}
                </strong>
                <span className={payer || p.paid_at ? 'good-ink small' : 'z-muted small'}>
                  {payer
                    ? 'Paid the bill'
                    : treated
                      ? 'Treated'
                      : nothing
                        ? 'Nothing to pay'
                        : cents < 0
                          ? p.paid_at
                            ? 'Paid back'
                            : 'To get back'
                          : p.paid_at
                            ? 'Paid'
                            : 'To pay'}
                  {!payer && STATUS[p.invite_status] ? ` · ${STATUS[p.invite_status]!.toLowerCase()}` : ''}
                  {bill.isOwner && !p.isLinked && !payer && p.invite_status === 'none' && (
                    <>
                      {' · '}
                      <button type="button" className="link-btn" onClick={() => setLinking(p.id)}>
                        Link account
                      </button>
                    </>
                  )}
                </span>
              </span>
              <span className={`owe-amt amt${p.paid_at || payer ? ' is-settled' : ''}`}>{owed(p)}</span>
              {youPaid && !payer && !p.paid_at && Number(p.share_cents) > 0 && (
                <button
                  type="button"
                  className="claim-chip"
                  aria-label={`Remind ${p.display_name}`}
                  onClick={() =>
                    setRemind({
                      name: p.display_name,
                      merchant: b.merchant,
                      amount: owed(p),
                      url: token ? joinUrl(token) : null,
                    })
                  }
                >
                  Remind
                </button>
              )}
              {payer ? (
                <PaidTick paid payer name={p.display_name} />
              ) : nothing ? (
                <span className="paid-tick-space" aria-hidden="true" />
              ) : (
                <PaidTick
                  paid={!!p.paid_at}
                  name={p.display_name}
                  onToggle={
                    canToggle
                      ? () => act(() => api.post(`/v1/participants/${p.id}/paid`, { paid: !p.paid_at }))
                      : undefined
                  }
                />
              )}
              {extra && <span className="z-muted small owe-extra">{extra}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
  const sheets = (
    <>
      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this bill?">
        <div className="z-stack">
          <p>It’s removed for everyone on it, including people who accepted it. This can’t be undone.</p>
          <div className="btn-pair">
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => setConfirmDelete(false)}
            >
              Keep it
            </button>
            <button
              type="button"
              className="z-btn z-btn--block z-btn--danger"
              onClick={async () => {
                try {
                  await api.del(`/v1/bills/${b.id}`);
                  navigate(back, { replace: true });
                } catch (e) {
                  setConfirmDelete(false);
                  setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
                }
              }}
            >
              Delete bill
            </button>
          </div>
        </div>
      </Sheet>

      <RemindSheet to={remind} onClose={() => setRemind(null)} />
      <LinkSheet billId={b.id} participantId={linking} onClose={() => setLinking(null)} onDone={load} />
    </>
  );

  if (desktop)
    return (
      <DeskPage
        crumbs={[
          bill.isOwner ? { label: 'Receipts', to: '/receipts' } : { label: 'Splits', to: '/splits' },
          { label: b.merchant ?? 'Receipt' },
        ]}
        title={b.merchant ?? 'Receipt'}
        sub={[
          formatDate(b.receipt_date ?? b.created_at, {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          }),
          b.receipt_time ? b.receipt_time.slice(0, 5) : null,
          categoryLabel(b.category),
          `${bill.participants.length} ${bill.participants.length === 1 ? 'person' : 'people'}`,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          bill.isOwner ? (
            <>
              <button type="button" className="z-btn z-btn--ghost" onClick={() => setConfirmDelete(true)}>
                Delete
              </button>
              <button type="button" className="z-btn z-btn--soft" onClick={() => edit('/check')}>
                <Icon name="pencil" size={18} /> Edit
              </button>
              <button type="button" className="z-btn" onClick={() => edit('/share')}>
                <Icon name="share" size={18} /> Share again
              </button>
            </>
          ) : me?.invite_status === 'accepted' ? (
            <button
              type="button"
              className="z-btn z-btn--ghost"
              onClick={() =>
                act(() => api.post(`/v1/participants/${me.id}/respond`, { action: 'leave' })).then(() =>
                  navigate('/splits'),
                )
              }
            >
              Leave this bill
            </button>
          ) : undefined
        }
      >
        {warnings.map((w) => (
          <p key={w} className="z-note z-note--warn small">
            {w}
          </p>
        ))}
        {error && <SectionError message={error} onRetry={load} />}
        <div className="bill-grid">
          <div className="bill-paper">{receiptCard}</div>
          <div className="bill-side">
            {inviteCard}
            {saidPaidCards}
            {owesCard}
            <p className="z-card z-muted small">
              {b.split_mode === 'even'
                ? 'Everyone pays the same share. Any leftover cent goes to whoever paid.'
                : 'Discounts, service charge and tax are shared in proportion to each person’s items.'}
              {!bill.isOwner && ' The person who scanned it owns it; if they edit it, your share updates.'}
            </p>
          </div>
        </div>
        {sheets}
      </DeskPage>
    );

  return (
    <div className="screen">
      <FlowHeader
        title={b.merchant ?? 'Receipt'}
        backTo={back}
        action={
          bill.isOwner ? (
            <button
              type="button"
              className="z-icon-btn glass"
              aria-label="Edit bill"
              onClick={() => edit('/check')}
            >
              <Icon name="pencil" />
            </button>
          ) : undefined
        }
      />
      <main className="screen-main detail">
        {warnings.map((w) => (
          <p key={w} className="z-note z-note--warn small">
            {w}
          </p>
        ))}
        <ErrorNote message={error} />

        {inviteCard}
        {saidPaidCards}

        {receiptCard}

        {owesCard}

        {bill.isOwner ? (
          <div className="z-stack">
            <div className="btn-pair">
              <button
                type="button"
                className="z-btn z-btn--block z-btn--ghost"
                onClick={() => setConfirmDelete(true)}
              >
                Delete bill
              </button>
              <button type="button" className="z-btn z-btn--block" onClick={() => edit('/share')}>
                <Icon name="share" /> Share again
              </button>
            </div>
          </div>
        ) : (
          me?.invite_status === 'accepted' && (
            <div className="z-stack">
              <p className="z-muted small">
                You see this bill’s items, who had what and the totals. The person who scanned it owns it; if
                they edit it, your share updates.
              </p>
              <button
                type="button"
                className="z-btn z-btn--block z-btn--ghost"
                onClick={() =>
                  act(() => api.post(`/v1/participants/${me.id}/respond`, { action: 'leave' })).then(() =>
                    navigate('/history'),
                  )
                }
              >
                Leave this bill
              </button>
            </div>
          )
        )}
      </main>

      {sheets}
    </div>
  );
}

function LinkSheet({
  billId,
  participantId,
  onClose,
  onDone,
}: {
  billId: string;
  participantId: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!participantId) return;
    setMsg(null);
    setError(null);
    setEmail('');
    api
      .get<{ friends: Friend[] }>('/v1/friends')
      .then((r) => setFriends(r.friends))
      .catch(() => setFriends([]));
  }, [participantId]);

  async function link(body: { friendId: string } | { email: string } | { username: string }) {
    setError(null);
    try {
      await api.post(`/v1/bills/${billId}/participants/${participantId}/link`, body);
      setMsg('Request sent. They’ll see it in their history and choose to accept.');
      onDone();
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    }
  }

  return (
    <Sheet open={!!participantId} onClose={onClose} title="Link a Zeno account">
      <div className="z-stack">
        {msg ? (
          <>
            <p className="z-note z-note--good">{msg}</p>
            <button type="button" className="z-btn z-btn--block" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            {friends && friends.length > 0 && (
              <ul className="plain-list friend-list">
                {friends.map((f) => (
                  <li key={f.id}>
                    <button type="button" className="friend-row" onClick={() => link({ friendId: f.id })}>
                      <Avatar name={f.name} colourIndex={1} size={32} src={f.avatarUrl} />
                      <span>
                        {f.name}
                        {f.username && <span className="z-muted small"> @{f.username}</span>}
                      </span>
                      <span className="push z-muted small">Send request</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="z-stack"
              onSubmit={(e) => {
                e.preventDefault();
                const v = email.trim().toLowerCase();
                const handle = v.replace(/^@/, '');
                if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) link({ email: v });
                else if (/^[a-z0-9]{5,20}$/.test(handle)) link({ username: handle });
                else setError('Enter a Zeno username or an email address.');
              }}
            >
              <label className="z-field" htmlFor="link-email">
                Or add by username or email
                <input
                  id="link-email"
                  className="z-input"
                  type="text"
                  inputMode="email"
                  placeholder="@username or name@example.com"
                  autoCapitalize="none"
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <p className="z-muted small">
                A username sends them a request straight away. We don’t say whether an email has an account;
                if it doesn’t, they get an invite to join.
              </p>
              <ErrorNote message={error} />
              <button className="z-btn z-btn--block">Send request</button>
            </form>
          </>
        )}
      </div>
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
  const taxLabel = useReceiptTax(bill?.draft.receipt.currency).label;

  useEffect(() => {
    getLocalBill(id)
      .then((b) => setBill(b ?? null))
      .catch(() => setBill(null));
  }, [id]);

  if (bill === undefined) return <Spinner label="Opening the bill" />;
  if (bill === null)
    return (
      <div className="screen">
        <FlowHeader title="Bill" backTo="/history" />
        <main className="screen-main">
          <p className="z-note">This bill isn’t on this phone any more.</p>
        </main>
      </div>
    );

  const d: Draft = bill.draft;
  const { shares, fx } = computeShares(d);
  const cur = d.receipt.currency;
  const open = (to: '/check' | '/share') => {
    start({
      ...d,
      dirty: false,
      editing: { returnTo: `/local/${d.savedId}`, entry: to === '/share' ? 'share' : 'check' },
    });
    navigate(to);
  };

  return (
    <div className="screen">
      <FlowHeader
        title={d.receipt.merchant ?? 'Receipt'}
        backTo="/history"
        action={
          <button
            type="button"
            className="z-icon-btn glass"
            aria-label="Edit bill"
            onClick={() => open('/check')}
          >
            <Icon name="pencil" />
          </button>
        }
      />
      <main className="screen-main detail">
        <p className="z-note small">
          Saved on this phone only. <Link to="/signup">Create a free account</Link> to keep it safe.
        </p>
        <article className="z-paper receipt" aria-label="Receipt">
          <p className="receipt-merchant">{(d.receipt.merchant ?? 'Receipt').toUpperCase()}</p>
          <p className="receipt-date">
            {formatDate(d.receipt.date, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}
          </p>
          <ul className="plain-list receipt-lines">
            {d.receipt.items.map((it, i) => (
              <Fragment key={i}>
                <li>
                  <span>
                    {it.qty > 1 ? `${it.qty} ` : ''}
                    {it.name}
                    <Printed name={it.printed} />
                  </span>
                  <span>{formatMoney(itemPriceBeforePromo(it), cur, { symbol: false })}</span>
                </li>
                {!!it.discountCents && (
                  <li className="receipt-promo">
                    <span>Promo</span>
                    <span>{formatMoney(-it.discountCents, cur, { symbol: false })}</span>
                  </li>
                )}
              </Fragment>
            ))}
          </ul>
          <ul className="plain-list receipt-lines receipt-sub">
            {d.receipt.adjustments
              .filter((a) => !isIncludedCharge(a, isCounted(d.receipt, a)))
              .map((a, i) => {
                const counted = isCounted(d.receipt, a);
                return (
                  <li key={i} className={counted ? undefined : 'is-off'}>
                    <span>
                      {a.label}
                      {!counted && <span className="z-muted"> · not counted</span>}
                    </span>
                    <span>
                      {counted
                        ? formatMoney(a.amountCents, cur, { symbol: false })
                        : `(${formatMoney(Math.abs(a.amountCents), cur, { symbol: false })})`}
                    </span>
                  </li>
                );
              })}
            <li className="receipt-total">
              <span>TOTAL</span>
              <span>{formatMoney(d.receipt.totalCents, cur)}</span>
            </li>
            {d.receipt.adjustments
              .filter((a) => isIncludedCharge(a, isCounted(d.receipt, a)))
              .map((a, i) => (
                <li key={`incl-${i}`} className="receipt-incl">
                  <span>{includedLabel(a, { taxLabel, totalCents: d.receipt.totalCents })}</span>
                  <span>{formatMoney(Math.abs(a.amountCents), cur, { symbol: false })}</span>
                </li>
              ))}
            {itemPromosCents(d.receipt.items) > 0 && (
              <li className="receipt-saved">
                <span>You saved</span>
                <span>{formatMoney(itemPromosCents(d.receipt.items), cur, { symbol: false })}</span>
              </li>
            )}
            {fx && (
              <li className="receipt-conv">
                <span>
                  In {fx.to} at {formatRate(cur, fx.to, fx.rate)}
                </span>
                <span>{formatMoney(fx.totalCents, fx.to)}</span>
              </li>
            )}
          </ul>
        </article>
        <section className="z-card owes">
          <ul className="plain-list">
            {shares.map((s) => (
              <li key={s.index} className="owe-row">
                <Avatar
                  name={s.person.name}
                  colourIndex={s.person.colourIndex}
                  size={30}
                  src={s.person.isOwner ? myAvatar : s.person.avatarUrl}
                  onZeno={isOnZeno(s.person)}
                />
                <span className="owe-text">
                  <strong className="owe-name">{s.person.name}</strong>
                  <span className={s.index === d.payerIndex ? 'good-ink small' : 'z-muted small'}>
                    {s.index === d.payerIndex
                      ? 'Paid the bill'
                      : s.shareCents === 0
                        ? 'Nothing to pay'
                        : s.person.paid
                          ? 'Paid'
                          : s.shareCents < 0
                            ? 'To get back'
                            : 'To pay'}
                  </span>
                </span>
                <span className="owe-amt amt">{owedOn({ fx, currency: cur }, s)}</span>
              </li>
            ))}
          </ul>
        </section>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            onClick={async () => {
              await deleteLocalBill(bill.id);
              navigate('/history', { replace: true });
            }}
          >
            Delete from phone
          </button>
          <button type="button" className="z-btn z-btn--block" onClick={() => open('/share')}>
            <Icon name="share" /> Share
          </button>
        </div>
      </main>
    </div>
  );
}
