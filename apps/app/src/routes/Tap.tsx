import { formatMoney, portionLabel, type Credit, type Treat } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useCallback, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ClaimList, RemindSheet, SaidPaidCard, type Reminder } from '../components/claim';
import {
  countedDiscounts,
  creditText,
  ExtraRow,
  needsAsking,
  TreatSheet,
  treatText,
  WhoseCard,
  WhoseSheet,
  type ExtraPerson,
} from '../components/extras';
import { Icon } from '../components/Icon';
import { Faces, PeopleBar, colourVar, tintOf } from '../components/people';
import { Way } from '../components/Way';
import { Avatar, ErrorNote, FlowHeader, PaidTick, Sheet, Spinner, initialOf } from '../components/ui';
import { api } from '../lib/clients';
import { formatDate } from '../lib/format';
import {
  isTreated,
  joinUrl,
  linkTotals,
  linkToken,
  nameList,
  owedText,
  rememberLink,
  useLinkView,
  withPick,
  type LinkPerson,
  type LinkView,
  type PickMode,
} from '../lib/links';

interface Locked {
  billId: string;
  requests: { participantId: string; name: string; to: Record<string, string> }[];
}

/** The payer's side of a claim link: A3 while friends tap, A4 once it's locked. */
export function Tap() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const path = `/v1/links/${encodeURIComponent(id)}`;
  const fetchView = useCallback(
    (rev?: number) => api.get<LinkView | { unchanged: true }>(rev == null ? path : `${path}?rev=${rev}`),
    [path],
  );
  const { view, error, closed, change, setError } = useLinkView(fetchView);
  /** Tapping items for this person (yourself, or someone without a phone to hand). */
  const [picking, setPicking] = useState<string | null>(null);
  const [person, setPerson] = useState<LinkPerson | null>(null);
  const [giving, setGiving] = useState<number | null>(null);
  const [remind, setRemind] = useState<Reminder | null>(null);
  const [managing, setManaging] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [treating, setTreating] = useState(false);
  const [asking, setAsking] = useState<{ index: number; rest: boolean } | null>(null);
  /** Vouchers the payer said were everyone's, for this visit. */
  const [answered, setAnswered] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);

  if (closed)
    return (
      <div className="screen">
        <FlowHeader title="Bill" backTo="/home" />
        <main className="screen-main">
          <p className="z-note">This bill isn’t available. It may have been deleted.</p>
        </main>
      </div>
    );
  if (!view) return error ? <ErrorNote message={error} /> : <Spinner label="Opening the bill" />;

  const title = view.receipt.merchant ?? 'Receipt';
  const when = view.receipt.date
    ? `${formatDate(view.receipt.date, { weekday: 'short', day: 'numeric', month: 'short' })}. `
    : '';
  const totals = linkTotals(view);
  const payer = view.people.find((p) => p.isPayer);
  const me = totals.shares.find((s) => s.person.isOwner);

  const pick = (who: string, item: number, p: PickMode) =>
    change(
      (v) => withPick(v, who, item, p),
      () => api.post<LinkView>(`${path}/pick`, { person: who, item, ...p }),
    );

  /** Everyone without a part of this dish takes an equal one. */
  async function shareOut(item: number): Promise<boolean> {
    if (!view) return false;
    const free = view.people.filter((p) => !view.picks.some((k) => k.item === item && k.person === p.id));
    for (const p of free) if (!(await pick(p.id, item, { mode: 'equal' }))) return false;
    return true;
  }

  const extraPeople: ExtraPerson[] = view.people.map((p) => ({
    name: p.isOwner ? 'You' : p.name,
    colourIndex: p.colourIndex,
    isPayer: p.isPayer,
  }));
  /** Everyone's share if the receipt said this, for the treat and voucher sheets. */
  const tryOut = (receipt: Partial<LinkView['receipt']>) => {
    const v = { ...view, receipt: { ...view.receipt, ...receipt } };
    return linkTotals(v).shares.map((s) => ({
      cents: s.cents,
      extras: s.extras,
      text: (s.cents < 0 ? '+' : '') + owedText(v, s),
    }));
  };
  const withCredit = (index: number, credit: Credit | null) =>
    view.receipt.adjustments.map((a, i) => (i === index ? { ...a, credit } : a));
  const saveExtras = (body: { treat: Treat | null } | { discount: number; credit: Credit | null }) =>
    change(null, () => api.post<LinkView>(`${path}/extras`, body));
  const discounts = countedDiscounts(view.receipt.adjustments, () => true);

  async function lock() {
    if (!view) return;
    // A voucher worth more than its owner's share: what happens to the rest comes first.
    const over = discounts.find(
      ({ a }) =>
        a.credit &&
        !a.credit.rest &&
        (totals.shares[a.credit.to]?.cents ?? 0) < 0 &&
        !view.people[a.credit.to]?.isPayer,
    );
    if (over) {
      setAsking({ index: over.index, rest: true });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Locked>(`${path}/lock`, { rev: view.rev });
      const warnings: string[] = [];
      for (const q of r.requests) {
        try {
          await api.post(`/v1/bills/${r.billId}/participants/${q.participantId}/link`, q.to);
        } catch (e) {
          warnings.push(`${q.name}: ${errorMessage(e instanceof ApiRequestError ? e.code : 'network')}`);
        }
      }
      setNotes(warnings);
      await change(null, () => api.get<LinkView>(path));
      window.scrollTo({ top: 0 });
    } catch (e) {
      // Fetch the change first: a refresh clears the message that says why it didn't lock.
      if (e instanceof ApiRequestError && e.status === 409) await change(null, () => api.get<LinkView>(path));
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
      window.scrollTo({ top: 0 });
    } finally {
      setBusy(false);
    }
  }

  // ---- Tapping for one person
  const who = totals.shares.find((s) => s.person.id === picking);
  if (who && view.state === 'open')
    return (
      <div className="screen claim-screen">
        <FlowHeader
          title={who.person.isOwner ? 'Tap what you had' : `Tap what ${who.person.name} had`}
          sub={title}
          onBack={() => setPicking(null)}
        />
        <main className="claim-main with-claim">
          <ErrorNote message={error} />
          <ClaimList
            view={view}
            personId={who.person.id}
            onPick={(item, p) => void pick(who.person.id, item, p)}
          />
        </main>
        <section className="claim-total" aria-label="Share">
          <div className="z-between">
            <span className="strong">{who.person.isOwner ? 'Your share' : `${who.person.name}’s share`}</span>
            <span className="claim-sum amt" aria-live="polite">
              {owedText(view, who)}
            </span>
          </div>
          <button type="button" className="z-btn z-btn--block z-btn--lg" onClick={() => setPicking(null)}>
            Done
          </button>
        </section>
      </div>
    );

  // ---- A4: locked
  if (view.state === 'locked') {
    const youPaid = payer?.isOwner;
    const owing = totals.shares.filter((s) => !s.person.isPayer && s.cents > 0);
    const add = (list: typeof owing) =>
      owedText(view, {
        cents: list.reduce((n, s) => n + s.cents, 0),
        fxCents: view.receipt.fx ? list.reduce((n, s) => n + (s.fxCents ?? 0), 0) : null,
      });
    const due = owing.filter((s) => !s.person.paid);
    const token = linkToken(id);
    const setPaid = (p: LinkPerson, paid: boolean) =>
      change(
        (v) => ({ ...v, people: v.people.map((x) => (x.id === p.id ? { ...x, paid, saidPaid: false } : x)) }),
        async () => {
          await api.post(`/v1/participants/${p.participantId}/paid`, { paid });
          return api.get<LinkView>(path);
        },
      );
    const order = [...totals.shares].sort(
      (a, b) =>
        Number(a.person.isPayer) - Number(b.person.isPayer) || Number(a.person.paid) - Number(b.person.paid),
    );
    return (
      <div className="screen">
        <FlowHeader
          title={title}
          sub={
            <>
              {when}
              {youPaid ? 'You' : (payer?.name ?? 'Someone')} paid{' '}
              {formatMoney(view.receipt.totalCents, view.receipt.currency)}.
            </>
          }
          backTo="/home"
        >
          <PeopleBar
            people={totals.shares.map((s) => ({
              name: s.person.isOwner ? 'You' : s.person.name,
              colourIndex: s.person.colourIndex,
              cents: s.cents,
              text: owedText(view, s),
              owing: !s.person.isPayer && !s.person.paid && s.cents > 0,
            }))}
          />
          <p className="bar-says" aria-live="polite">
            {due.length === 0
              ? 'All settled up'
              : youPaid
                ? `${add(due)} still to come`
                : `${add(due)} still to pay`}
          </p>
        </FlowHeader>
        <main className="screen-main with-two">
          {notes.map((n) => (
            <p key={n} className="z-note z-note--warn small">
              {n}
            </p>
          ))}
          <ErrorNote message={error} />
          {youPaid &&
            owing
              .filter((s) => s.person.saidPaid && !s.person.paid)
              .map((s) => (
                <SaidPaidCard
                  key={s.person.id}
                  name={s.person.name}
                  colourIndex={s.person.colourIndex}
                  amount={owedText(view, s)}
                  onYes={() => void setPaid(s.person, true)}
                  onNo={() =>
                    void change(null, () =>
                      api.post<LinkView>(`${path}/lines/${s.person.participantId}/not-paid`),
                    )
                  }
                />
              ))}
          <section className="z-card owes" aria-label="Who owes what">
            <ul className="plain-list">
              {order
                .filter((s) => !(youPaid && s.person.saidPaid && !s.person.paid))
                .map((s) => {
                  const p = s.person;
                  return (
                    <li key={p.id} className="owe-row">
                      <Avatar name={p.name} colourIndex={p.colourIndex} size={34} paid={p.isPayer} />
                      <span className="owe-text">
                        <strong className="owe-name">
                          {p.name}
                          {p.isOwner ? ' (you)' : ''}
                        </strong>
                        <span className={p.paid ? 'good-ink small' : 'z-muted small'}>
                          {p.isPayer
                            ? 'Paid the bill'
                            : s.cents === 0
                              ? isTreated(s)
                                ? 'Treated'
                                : 'Nothing to pay'
                              : s.cents < 0
                                ? p.paid
                                  ? 'Paid back'
                                  : 'You pay this back'
                                : p.paid
                                  ? 'Paid'
                                  : 'To pay'}
                        </span>
                      </span>
                      <span className={`owe-amt amt${p.paid ? ' is-settled' : ''}`}>{owedText(view, s)}</span>
                      {youPaid && !p.paid && s.cents > 0 && (
                        <button
                          type="button"
                          className="claim-chip"
                          onClick={() =>
                            setRemind({
                              name: p.name,
                              merchant: view.receipt.merchant,
                              amount: owedText(view, s),
                              url: token ? joinUrl(token) : null,
                            })
                          }
                        >
                          Remind
                        </button>
                      )}
                      {s.cents === 0 && !p.isPayer ? (
                        <span className="paid-tick-space" aria-hidden="true" />
                      ) : (
                        <PaidTick
                          paid={p.paid}
                          payer={p.isPayer}
                          name={p.name}
                          onToggle={p.isPayer ? undefined : () => void setPaid(p, !p.paid)}
                        />
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
          <p className="hint-line">
            Shares are final. Friends can still open the link to see what they owe, but can’t change anything.
          </p>
        </main>
        <div className="footer-cta z-stack">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--lg z-btn--ghost"
            onClick={() => void change(null, () => api.post<LinkView>(`${path}/unlock`))}
          >
            Unlock to make changes
          </button>
          <button
            type="button"
            className="z-btn z-btn--block z-btn--lg"
            onClick={() => navigate(`/bills/${view.billId}`)}
          >
            Done
          </button>
        </div>
        <RemindSheet to={remind} onClose={() => setRemind(null)} />
      </div>
    );
  }

  // ---- A3: watching it fill
  const friends = view.people.filter((p) => !p.isOwner);
  const waiting = friends.filter((p) => !p.done);
  const has = (p: LinkPerson) => view.picks.some((k) => k.person === p.id);
  const mineEmpty = me && !has(me.person);
  const ready = totals.open.length === 0;
  const picked = friends.filter((p) => p.done).length;
  const lead = ready
    ? waiting.length === 0
      ? 'Everyone has picked'
      : 'Everything is taken'
    : friends.length === 0
      ? 'Waiting for your friends'
      : `${picked} of ${friends.length} ${picked === 1 || friends.length === 1 ? 'has' : 'have'} picked`;
  const openSum = totals.open.reduce((n, o) => n + o.cents, 0);
  const cur = view.receipt.currency;
  const status = (p: LinkPerson) =>
    p.done
      ? 'Done'
      : p.taken
        ? has(p)
          ? 'Picking now'
          : 'Just opened'
        : has(p)
          ? 'Set by you'
          : 'Not opened';

  return (
    <div className="screen">
      <FlowHeader
        title={lead}
        sub={
          <>
            {title}. {when}
            {payer?.isOwner ? 'You' : (payer?.name ?? 'Someone')} paid{' '}
            {formatMoney(view.receipt.totalCents, cur)}.
          </>
        }
        backTo="/home"
        action={
          <button
            type="button"
            className="z-icon-btn"
            aria-label="Change this link"
            onClick={() => setManaging(true)}
          >
            <Icon name="cog" size={20} />
          </button>
        }
      >
        {friends.length > 0 && (
          <div className="link-pals">
            {friends.map((p) => (
              <button
                key={p.id}
                type="button"
                className={p.done ? 'is-done' : undefined}
                style={{ background: p.done ? colourVar(p.colourIndex) : tintOf(p.colourIndex) }}
                onClick={() => setPerson(p)}
              >
                <span
                  className="pal-face"
                  aria-hidden="true"
                  style={
                    p.done ? undefined : { background: colourVar(p.colourIndex), color: 'var(--on-colour)' }
                  }
                >
                  {initialOf(p.name)}
                </span>
                <strong>{p.name}</strong>
                <span>{status(p)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="pill-pair">
          <button type="button" className="pill-btn" onClick={() => navigate(`/send/${id}`)}>
            <Icon name="grid" size={18} /> QR code and link
          </button>
          {me && !mineEmpty && !ready && (
            <button type="button" className="pill-btn" onClick={() => setPicking(me.person.id)}>
              <Icon name="pencil" size={17} /> What you had
            </button>
          )}
        </div>
      </FlowHeader>
      <main className="screen-main with-two">
        <ErrorNote message={error} />
        {mineEmpty && (
          <button type="button" className="tile" onClick={() => setPicking(me.person.id)}>
            <Icon name="receipt" size={22} />
            <span className="tile-text">
              <strong>Tap what you had</strong>
              <span>Yours counts too</span>
            </span>
            <span className="chev-r">
              <Icon name="back" size={16} stroke={2} />
            </span>
          </button>
        )}
        {ready ? (
          <section aria-label="Everyone’s share">
            <ul className="plain-list">
              {totals.shares.map((s) => (
                <li key={s.person.id}>
                  <button type="button" className="owe-row owe-row--tap" onClick={() => setPerson(s.person)}>
                    <Avatar name={s.person.name} colourIndex={s.person.colourIndex} size={42} />
                    <span className="owe-text">
                      <strong className="owe-name">{s.person.isOwner ? 'You' : s.person.name}</strong>
                      <span className="z-muted small">
                        {s.person.isPayer ? 'Paid the bill' : s.person.isOwner ? '' : status(s.person)}
                      </span>
                    </span>
                    <span className="owe-amt amt">
                      {isTreated(s) ? 'Treated' : `${s.cents < 0 ? '+' : ''}${owedText(view, s)}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <section aria-labelledby="not-taken">
            <h2 id="not-taken" className="h2">
              {formatMoney(openSum, cur)} not taken yet
            </h2>
            <ul className="plain-list">
              {view.receipt.items
                .map((it, item) => ({ it, item, o: totals.open.find((x) => x.item === item) }))
                .sort((a, b) => Number(!a.o) - Number(!b.o))
                .map(({ it, item, o }) => {
                  const on = view.people.filter((p) =>
                    view.picks.some((k) => k.item === item && k.person === p.id),
                  );
                  const whole = !o || o.left.num === o.left.den;
                  const names = nameList(on.map((p) => (p.isOwner ? 'You' : p.name)));
                  const inner = (
                    <>
                      <span className="tick-text">
                        <strong>
                          {it.qty > 1 ? `${it.qty} ` : ''}
                          {it.name}
                        </strong>
                        <span className={o && on.length === 0 ? 'warn-ink' : undefined}>
                          {on.length === 0
                            ? 'No one yet'
                            : o && !whole
                              ? `${names}, ${portionLabel(o.left, it.qty)} left`
                              : names}
                        </span>
                      </span>
                      <Faces people={on} />
                      <span className="amt">{formatMoney(it.totalCents, cur, { symbol: false })}</span>
                    </>
                  );
                  return (
                    <li key={item}>
                      {o ? (
                        <button
                          type="button"
                          className="tick-row as-btn"
                          aria-label={`${it.name}: give it to someone`}
                          onClick={() => setGiving(item)}
                        >
                          {inner}
                        </button>
                      ) : (
                        <div className="tick-row">{inner}</div>
                      )}
                    </li>
                  );
                })}
            </ul>
            <p className="hint-line">Tap a dish to give it to someone.</p>
          </section>
        )}
        {view.people.length > 1 && (
          <>
            {discounts.map(({ a, index }) =>
              needsAsking(a, answered.includes(index) ? 'everyone' : undefined) ? (
                <WhoseCard
                  key={index}
                  adj={a}
                  currency={view.receipt.currency}
                  onEveryone={() => setAnswered((l) => [...l, index])}
                  onOne={() => setAsking({ index, rest: false })}
                />
              ) : (
                <ExtraRow
                  key={index}
                  icon="tag"
                  title={creditText(a, extraPeople)}
                  sub={`${formatMoney(Math.abs(a.amountCents), view.receipt.currency)} on the receipt`}
                  onClick={() => setAsking({ index, rest: false })}
                />
              ),
            )}
            <ExtraRow
              icon="gift"
              {...(view.receipt.treat
                ? treatText(view.receipt.treat, extraPeople)
                : { title: 'Is it someone’s treat?' })}
              onClick={() => setTreating(true)}
            />
          </>
        )}
      </main>
      <div className="footer-cta">
        {ready ? (
          <button
            type="button"
            className="z-btn z-btn--block"
            disabled={busy}
            aria-busy={busy}
            onClick={lock}
          >
            {busy ? 'Locking…' : 'Lock the bill'}
          </button>
        ) : (
          <button
            type="button"
            className="z-btn z-btn--block"
            disabled={busy}
            onClick={() => setSharing(true)}
          >
            Share out what’s left
          </button>
        )}
        <p className="z-muted small center">
          {ready
            ? waiting.length > 0
              ? `${nameList(waiting.map((p) => p.name))} ${waiting.length === 1 ? 'hasn’t' : 'haven’t'} said they’re done.`
              : 'Lock it to make these shares final.'
            : 'You can lock the bill once everything is taken.'}
        </p>
      </div>

      <Sheet
        open={sharing}
        onClose={() => setSharing(false)}
        title={`Share ${formatMoney(openSum, cur)} between everyone?`}
      >
        <p className="z-muted">
          Everyone pays an equal part of {totals.open.length === 1 ? 'the dish' : 'the dishes'} nobody took.
          Friends can still change what they had until you lock the bill.
        </p>
        <div className="btn-pair">
          <button type="button" className="z-btn z-btn--block z-btn--soft" onClick={() => setSharing(false)}>
            Wait for them
          </button>
          <button
            type="button"
            className="z-btn z-btn--block"
            onClick={async () => {
              setSharing(false);
              setBusy(true);
              for (const o of totals.open) if (!(await shareOut(o.item))) break;
              setBusy(false);
            }}
          >
            Share it out
          </button>
        </div>
      </Sheet>

      <Sheet open={managing} onClose={() => setManaging(false)} title="This link">
        <ul className="ways">
          <Way
            icon="grid"
            title="Replace the link"
            sub="The old one stops working"
            onClick={() => {
              setManaging(false);
              setConfirmReplace(true);
            }}
          />
          <Way
            icon="gift"
            title={view.receipt.treat ? 'Change the treat' : 'Is it someone’s treat?'}
            sub="Choose who shares the cost"
            onClick={() => {
              setManaging(false);
              setTreating(true);
            }}
          />
          <Way
            icon="trash"
            danger
            title="Delete this bill"
            sub="The link closes for everyone"
            onClick={() => {
              setManaging(false);
              setConfirmDelete(true);
            }}
          />
        </ul>
      </Sheet>

      <Sheet
        open={!!person}
        onClose={() => setPerson(null)}
        title={person?.isOwner ? 'You' : (person?.name ?? 'Person')}
      >
        {person && (
          <div className="z-stack">
            {(totals.shares.find((s) => s.person.id === person.id)?.lines.length ?? 0) > 0 && (
              <ul className="plain-list picked-list">
                {totals.shares
                  .find((s) => s.person.id === person.id)!
                  .lines.map((l, i) => (
                    <li key={i}>
                      <span>{l.name}</span>
                      <span className="amt">{formatMoney(l.cents, cur)}</span>
                    </li>
                  ))}
              </ul>
            )}
            <button
              type="button"
              className="z-btn z-btn--block"
              onClick={() => {
                setPicking(person.id);
                setPerson(null);
              }}
            >
              {person.isOwner ? 'Tap what you had' : `Tap for ${person.name}`}
            </button>
            {(has(person) || (person.taken && !person.isOwner)) && (
              <>
                <button
                  type="button"
                  className="z-btn z-btn--block z-btn--quiet"
                  onClick={() => {
                    void change(null, () => api.post<LinkView>(`${path}/people/${person.id}/clear`));
                    setPerson(null);
                  }}
                >
                  {person.isOwner ? 'Clear my picks' : 'Clear picks and free the name'}
                </button>
                {!person.isOwner && (
                  <p className="z-muted small">
                    Use this if the wrong person took this name. They can pick again from the same link.
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </Sheet>

      <Sheet
        open={giving != null}
        onClose={() => setGiving(null)}
        title={`Who had the ${giving != null ? (view.receipt.items[giving]?.name ?? 'item') : 'item'}?`}
      >
        {giving != null && (
          <ul className="plain-list give-list">
            {view.people
              // Someone with a fixed part keeps it; what's left goes to somebody else.
              .filter((p) => !view.picks.some((k) => k.item === giving && k.person === p.id))
              .map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="friend-row"
                    onClick={() => {
                      void pick(p.id, giving, { mode: 'equal' });
                      setGiving(null);
                    }}
                  >
                    <Avatar name={p.name} colourIndex={p.colourIndex} size={34} />
                    <span>{p.isOwner ? `${p.name} (you)` : p.name}</span>
                  </button>
                </li>
              ))}
            <li>
              <button
                type="button"
                className="friend-row"
                onClick={() => {
                  const item = giving;
                  setGiving(null);
                  void shareOut(item);
                }}
              >
                <span className="give-all" aria-hidden="true">
                  <Icon name="people" size={20} />
                </span>
                <span>Everyone else, equally</span>
              </button>
            </li>
          </ul>
        )}
      </Sheet>

      <TreatSheet
        open={treating}
        onClose={() => setTreating(false)}
        people={extraPeople}
        value={view.receipt.treat ?? null}
        currency={view.receipt.currency}
        shares={(treat) => tryOut({ treat })}
        onSave={(treat) => {
          setTreating(false);
          void saveExtras({ treat });
        }}
      />
      <WhoseSheet
        adj={asking ? (view.receipt.adjustments[asking.index] ?? null) : null}
        atRest={asking?.rest}
        onClose={() => setAsking(null)}
        people={extraPeople}
        currency={view.receipt.currency}
        complete={ready}
        shares={(credit) => tryOut({ treat: null, adjustments: withCredit(asking!.index, credit) })}
        onSave={(credit) => {
          const { index } = asking!;
          setAsking(null);
          setAnswered((l) => [...l, index]);
          void saveExtras({ discount: index, credit });
        }}
      />

      <Sheet open={confirmReplace} onClose={() => setConfirmReplace(false)} title="Replace the link?">
        <div className="z-stack">
          <p>
            The old link and QR code stop working straight away. Everyone’s picks stay, and you send the new
            one.
          </p>
          <div className="btn-pair">
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => setConfirmReplace(false)}
            >
              Keep it
            </button>
            <button
              type="button"
              className="z-btn z-btn--block"
              onClick={async () => {
                setConfirmReplace(false);
                try {
                  const r = await api.post<{ token: string }>(`${path}/replace`);
                  rememberLink(id, r.token);
                  navigate(`/send/${id}`);
                } catch (e) {
                  setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
                }
              }}
            >
              Replace
            </button>
          </div>
        </div>
      </Sheet>

      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this bill?">
        <div className="z-stack">
          <p>
            {view.billId
              ? 'The link closes for everyone. The bill you locked before stays in your bills as it was.'
              : 'The link closes for everyone and their picks are lost. This can’t be undone.'}
          </p>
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
                setConfirmDelete(false);
                try {
                  await api.del(path);
                  navigate('/home', { replace: true });
                } catch (e) {
                  setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
                }
              }}
            >
              Delete bill
            </button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}
