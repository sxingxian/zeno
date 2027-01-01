import { formatMoney, portionLabel, type Credit, type Treat } from '@zeno/core';
import { personColourVar } from '@zeno/tokens';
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
import { Avatar, ErrorNote, FlowHeader, PaidTick, Sheet, Spinner } from '../components/ui';
import { api } from '../lib/clients';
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
        <FlowHeader title="Bill" backTo="/history" />
        <main className="screen-main">
          <p className="z-note">This bill isn’t available. It may have been deleted.</p>
        </main>
      </div>
    );
  if (!view) return error ? <ErrorNote message={error} /> : <Spinner label="Opening the bill" />;

  const title = view.receipt.merchant ?? 'Receipt';
  const totals = linkTotals(view);
  const payer = view.people.find((p) => p.isPayer);
  const me = totals.shares.find((s) => s.person.isOwner);

  const pick = (who: string, item: number, p: PickMode) =>
    change(
      (v) => withPick(v, who, item, p),
      () => api.post<LinkView>(`${path}/pick`, { person: who, item, ...p }),
    );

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
        <FlowHeader title={title} onBack={() => setPicking(null)} />
        <main className="screen-main with-claim">
          <h2 className="z-display page-lead">
            {who.person.isOwner ? 'Tap what you had' : `Tap what ${who.person.name} had`}
          </h2>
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
    const back = owing.filter((s) => s.person.paid);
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
        <FlowHeader title={title} backTo="/history" />
        <main className="screen-main with-footer with-two">
          <div className="lead-block">
            <h2 className="z-display page-lead">
              {due.length === 0
                ? 'All settled up'
                : youPaid
                  ? `${add(due)} to come`
                  : `Everyone pays ${payer?.name ?? 'the payer'}`}
            </h2>
            {owing.length > 0 && (
              <p className="z-muted">
                {youPaid
                  ? `${add(back)} of ${add(owing)} is back with you.`
                  : `${add(due)} still to pay, out of ${add(owing)}.`}
              </p>
            )}
          </div>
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
          <p className="fine-print">
            <Icon name="shieldcheck" size={20} />
            <span>
              Shares are final. Friends can still open the link to see what they owe, but can’t change
              anything.
            </span>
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
  const here = waiting.filter((p) => p.taken);
  const has = (p: LinkPerson) => view.picks.some((k) => k.person === p.id);
  const mineEmpty = me && !has(me.person);
  const ready = totals.open.length === 0;
  const lead = ready
    ? 'Everything is taken'
    : friends.length === 0 || (here.length === 0 && waiting.length === friends.length)
      ? 'Waiting for your friends'
      : here.length > 0
        ? `${nameList(here.map((p) => p.name))} ${here.length === 1 ? 'is' : 'are'} still picking`
        : waiting.length > 0
          ? `${nameList(waiting.map((p) => p.name))} ${waiting.length === 1 ? 'hasn’t' : 'haven’t'} opened it`
          : 'Almost there';
  const shownOpen = totals.open.slice(0, 4);

  return (
    <div className="screen">
      <FlowHeader title={title} backTo="/history" />
      <main className="screen-main with-footer with-two">
        <h2 className="z-display page-lead">{lead}</h2>
        <div className="taken">
          <p className="z-between">
            <span>
              <strong>{formatMoney(totals.takenCents, view.receipt.currency)}</strong> taken
            </span>
            <span className="z-muted">of {formatMoney(view.receipt.totalCents, view.receipt.currency)}</span>
          </p>
          <div
            className="taken-bar"
            role="progressbar"
            aria-label="Amount taken"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((100 * totals.takenCents) / Math.max(1, view.receipt.totalCents))}
          >
            {totals.shares
              .filter((s) => s.cents > 0)
              .map((s) => (
                <span
                  key={s.person.id}
                  style={{
                    width: `${(100 * s.cents) / Math.max(1, view.receipt.totalCents)}%`,
                    background: personColourVar(s.person.colourIndex),
                  }}
                />
              ))}
          </div>
        </div>
        <ErrorNote message={error} />
        {mineEmpty && (
          <button type="button" className="invite-row" onClick={() => setPicking(me.person.id)}>
            <Icon name="receipt" size={24} stroke={1.7} />
            <span>
              <strong>Tap what you had</strong>
              <span>Yours counts too.</span>
            </span>
            <Icon name="back" size={18} stroke={2} />
          </button>
        )}
        <section className="z-card owes" aria-label="Who has tapped">
          <ul className="plain-list">
            {totals.shares.map((s) => {
              const p = s.person;
              const status = p.isOwner
                ? p.isPayer
                  ? 'Paid the bill'
                  : 'You'
                : p.done
                  ? 'Done'
                  : p.taken
                    ? has(p)
                      ? 'Picking now'
                      : 'Just opened it'
                    : has(p)
                      ? 'Not opened yet, items set by you'
                      : 'Not opened yet';
              return (
                <li key={p.id}>
                  <button type="button" className="owe-row owe-row--tap" onClick={() => setPerson(p)}>
                    <Avatar name={p.name} colourIndex={p.colourIndex} size={34} paid={p.isPayer} />
                    <span className="owe-text">
                      <strong className="owe-name">
                        {p.name}
                        {p.isOwner ? ' (you)' : ''}
                      </strong>
                      <span
                        className={p.done || (p.isOwner && p.isPayer) ? 'good-ink small' : 'z-muted small'}
                      >
                        {status}
                      </span>
                    </span>
                    <span className="owe-amt amt">
                      {isTreated(s) ? 'Treated' : `${s.cents < 0 ? '+' : ''}${owedText(view, s)}`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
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
        {totals.open.length > 0 && (
          <section className="open-items" aria-label="Not taken yet">
            <h3>Not taken yet</h3>
            <ul className="plain-list">
              {shownOpen.map((o) => {
                const it = view.receipt.items[o.item]!;
                const whole = o.left.num === o.left.den;
                return (
                  <li key={o.item}>
                    <span>
                      {whole
                        ? `${it.qty > 1 ? `${it.qty}× ` : ''}${it.name}`
                        : `${it.name}, ${portionLabel(o.left, it.qty)}`}
                      <span className="z-muted small"> {formatMoney(o.cents, view.receipt.currency)}</span>
                    </span>
                    <button type="button" className="claim-chip" onClick={() => setGiving(o.item)}>
                      Give to…
                    </button>
                  </li>
                );
              })}
            </ul>
            {totals.open.length > shownOpen.length && (
              <p className="z-muted small">and {totals.open.length - shownOpen.length} more</p>
            )}
          </section>
        )}
        <div className="two-col">
          <button
            type="button"
            className="z-btn z-btn--ghost z-btn--sm"
            onClick={() => navigate(`/send/${id}`)}
          >
            Show QR
          </button>
          <button
            type="button"
            className="z-btn z-btn--ghost z-btn--sm"
            onClick={() => setConfirmReplace(true)}
          >
            Replace link
          </button>
        </div>
        <p className="z-muted small center">
          Someone tapped the wrong name? Tap them above to clear their picks.
          <br />
          <button type="button" className="link-btn" onClick={() => setConfirmDelete(true)}>
            Delete this bill
          </button>
        </p>
      </main>
      <div className="footer-cta">
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          disabled={!ready || busy}
          aria-busy={busy}
          onClick={lock}
        >
          {busy ? 'Locking…' : 'Lock the bill'}
        </button>
        <p className="z-muted small center">
          {ready
            ? waiting.length > 0
              ? `${nameList(waiting.map((p) => p.name))} ${waiting.length === 1 ? 'hasn’t' : 'haven’t'} said they’re done.`
              : 'Nobody can change their picks after this.'
            : 'You can lock it once everything is taken.'}
        </p>
      </div>

      <Sheet
        open={!!person}
        onClose={() => setPerson(null)}
        title={person?.isOwner ? 'You' : (person?.name ?? 'Person')}
      >
        {person && (
          <div className="z-stack">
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
                onClick={async () => {
                  const item = giving;
                  setGiving(null);
                  const free = view.people.filter(
                    (p) => !view.picks.some((k) => k.item === item && k.person === p.id),
                  );
                  for (const p of free) if (!(await pick(p.id, item, { mode: 'equal' }))) break;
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
              ? 'The link closes for everyone. The bill you locked before stays in your history as it was.'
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
                  navigate('/history', { replace: true });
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
