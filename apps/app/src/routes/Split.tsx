import { PEOPLE_COLOUR_COUNT } from '@zeno/tokens';
import {
  creditWithout,
  formatMoney,
  formatRate,
  isCounted,
  openPortion,
  portionLabel,
  treatWithout,
  type Portion,
} from '@zeno/core';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { Faces, colourVar, tintOf } from '../components/people';
import {
  countedDiscounts,
  creditText,
  ExtraRow,
  needsAsking,
  TreatSheet,
  treatText,
  WhoseCard,
  WhoseSheet,
} from '../components/extras';
import { useInDesk } from '../components/desk';
import { Avatar, ErrorNote, FlowHeader, Sheet } from '../components/ui';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useGoBack } from '../lib/back';
import { api } from '../lib/clients';
import { titleCase, titleCaseInput } from '../lib/format';
import { listLocalBills } from '../lib/guest-store';
import {
  billName,
  computeShares,
  isEqual,
  NAME_MAX,
  portionsOf,
  setCredit,
  setItemPeople,
  splitByItem,
  splitEqually,
  toBillInput,
  useDraft,
  type Draft,
} from '../lib/draft';
import { extraPeople, tryShares } from '../lib/extras';
import { rememberLink } from '../lib/links';
import { owed as owedOn } from '../lib/share-image';
import { useMyAvatar, useSession } from '../lib/session';
import type { Friend, Person } from '../lib/types';
import { useReceiptTax } from '../lib/tax';

const MAX_PEOPLE = 30;
const cutName = billName;

export function Split() {
  const { draft, update, clear } = useDraft();
  const { signedIn, me } = useSession();
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const goBack = useGoBack();
  /** Whose dishes are being tapped. */
  const [active, setActive] = useState(0);
  const [paying, setPaying] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [sizing, setSizing] = useState<number | null>(null);
  const [treating, setTreating] = useState(false);
  const [asking, setAsking] = useState<{ index: number; rest: boolean } | null>(null);
  const [gate, setGate] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const leaving = useRef(false);
  const result = useMemo(() => (draft ? computeShares(draft) : null), [draft]);
  // An item added on the page before is shared by the same people.
  const late = !!draft?.evenOut?.length && !!result?.unassigned.length;
  useEffect(() => {
    if (late) update((d) => splitEqually(d, d.evenOut));
  }, [late, update]);
  const tax = useReceiptTax(draft?.receipt.currency).name;
  const desk = useInDesk();
  if (!draft || !result) return leaving.current ? null : <Navigate to={'/home'} replace />;

  const cur = draft.receipt.currency;
  const { shares, unassigned, fx } = result;
  // Each person's share in the currency the group settles in.
  const owed = (sh: (typeof shares)[number]) => owedOn({ fx, currency: cur }, sh);
  const unassignedCents = unassigned.reduce((s, i) => s + (draft.receipt.items[i]?.totalCents ?? 0), 0);
  const ready = isEqual(draft) || unassigned.length === 0;

  const everyoneHere = extraPeople(draft, myAvatar);
  const discounts = countedDiscounts(draft.receipt.adjustments, (a) => isCounted(draft.receipt, a));
  const group = draft.people.length > 1;
  const toAsk = group ? discounts.filter(({ a }) => needsAsking(a, draft.whose?.[a.label])) : [];

  /** One more question first, when a voucher's owner or what's left of it isn't settled. */
  function review() {
    if (!draft) return;
    const open = discounts.find(({ a }) => group && !a.credit && draft.whose?.[a.label] === 'one');
    const over = discounts.find(
      ({ a }) =>
        a.credit && !a.credit.rest && (shares[a.credit.to]?.extras.length ?? 0) > 0 && overflows(a.credit.to),
    );
    if (open) setAsking({ index: open.index, rest: false });
    else if (over) setAsking({ index: over.index, rest: true });
    else navigate('/share');
  }
  const overflows = (i: number) => (shares[i]?.shareCents ?? 0) < 0 && i !== draft.payerIndex;

  function toggle(item: number, person: number) {
    update((d) => {
      const who = d.allocations[item] ?? [];
      if (!who.includes(person)) return setItemPeople(d, item, [...who, person]);
      // Someone leaves an uneven item: the others go back to sharing it equally.
      const rest = who.filter((p) => p !== person);
      const parts = portionsOf(d, item);
      const stillWhole = openPortion(rest.map((p) => parts[p] ?? null)) === null;
      return setItemPeople(d, item, rest, stillWhole ? parts : {});
    });
  }

  /** Put the bill online and hand over to the link's own screens. */
  async function letFriendsTap() {
    if (!draft) return;
    if (!signedIn) {
      setGate(true);
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      // Friends see who paid by name, so "You" becomes your own.
      const name = billName(me?.profile?.display_name ?? '') || billName(me?.profile?.username ?? '') || 'Me';
      const body = toBillInput(splitByItem(draft));
      const bill = {
        ...body,
        participants: body.participants.map((p) => (p.isOwner ? { ...p, name } : p)),
      };
      const requests = draft.people.flatMap((p, participant) => {
        const to = p.friendId
          ? { friendId: p.friendId }
          : p.username
            ? { username: p.username }
            : p.email
              ? { email: p.email }
              : null;
        return to ? [{ participant, to }] : [];
      });
      const r = await api.post<{ id: string; token: string }>('/v1/links', { bill, requests });
      rememberLink(r.id, r.token);
      leaving.current = true;
      clear();
      goBack(`/send/${r.id}`);
    } catch (e) {
      setSendError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    } finally {
      setSending(false);
    }
  }

  const equal = isEqual(draft);
  const me0 = Math.max(
    0,
    draft.people.findIndex((p) => p.isOwner),
  );
  const at = active < draft.people.length ? active : me0;
  const person = draft.people[at]!;
  const nameOf = (i: number) => (draft.people[i]?.isOwner ? 'You' : (draft.people[i]?.name ?? ''));
  const payer = nameOf(draft.payerIndex);
  const colour = {
    '--who': colourVar(person.colourIndex),
    '--who-pale': tintOf(person.colourIndex),
  } as CSSProperties;
  const inIt = draft.people.map((_, i) => i).filter((i) => !draft.evenOut?.includes(i));
  const eachShares = inIt.map((i) => shares[i]!);
  const least = eachShares.length ? eachShares.reduce((a, s) => (s.shareCents < a.shareCents ? s : a)) : null;
  const more = least ? eachShares.filter((s) => s.shareCents !== least.shareCents).length : 0;

  /** Nobody else was there: everything is yours. */
  function justMe() {
    update((d) => ({
      ...d,
      mode: 'items',
      evenOut: undefined,
      allocations: d.receipt.items.map(() => [me0]),
      portions: d.receipt.items.map(() => null),
    }));
    navigate('/share');
  }

  const title = !group
    ? 'Who was there?'
    : equal
      ? 'Split equally'
      : person.isOwner
        ? 'Tap what you had'
        : `Tap what ${person.name} had`;
  const sub = !group ? (
    'Add everyone who shared the bill.'
  ) : (
    <>
      <button type="button" className="link-btn" onClick={() => setPaying(true)}>
        {payer} paid
      </button>
      {equal ? '.' : '. Tap a shared dish for each person.'}
    </>
  );
  const treatButton = group ? (
    <button
      type="button"
      className={`pill-btn on-top${draft.treat ? ' is-on' : ''}`}
      onClick={() => setTreating(true)}
    >
      <Icon name="gift" size={18} /> Treat
    </button>
  ) : undefined;

  const modes = (
    <div className="split-modes">
      <button
        type="button"
        className={`pill-btn${equal ? '' : ' is-on'}`}
        aria-pressed={!equal}
        onClick={() => update(splitByItem)}
      >
        By item
      </button>
      <button
        type="button"
        className={`pill-btn${equal ? ' is-on' : ''}`}
        aria-pressed={equal}
        onClick={() => !equal && update((d) => splitEqually(d))}
      >
        Equally
      </button>
      {/* A new bill only: one that's already saved has its shares. */}
      {!draft.savedId && (
        <button
          type="button"
          className="pill-btn"
          onClick={() => void letFriendsTap()}
          disabled={sending}
          aria-busy={sending}
        >
          <Icon name="send" size={16} /> {sending ? 'Getting your link…' : 'Let friends tap'}
        </button>
      )}
    </div>
  );

  const asks = (
    <>
      <ErrorNote message={sendError} />
      {toAsk.map(({ a, index }) => (
        <WhoseCard
          key={index}
          adj={a}
          currency={cur}
          onEveryone={() => update((d) => setCredit(d, index, null))}
          onOne={() => setAsking({ index, rest: false })}
        />
      ))}
      {group &&
        discounts
          .filter(({ a }) => a.credit)
          .map(({ a, index }) => (
            <ExtraRow
              key={index}
              icon="tag"
              title={creditText(a, everyoneHere)}
              sub={`${formatMoney(Math.abs(a.amountCents), cur)} off their share`}
              onClick={() => setAsking({ index, rest: false })}
            />
          ))}
      {group && draft.treat && (
        <ExtraRow icon="gift" {...treatText(draft.treat, everyoneHere)} onClick={() => setTreating(true)} />
      )}
    </>
  );

  const dishes = equal ? (
    <section className="even-card" aria-label="Split equally">
      <p className="big-money is-long" aria-live="polite">
        {least ? owed(least) : ''} each
      </p>
      <p className="z-muted">
        {more > 0
          ? `${more} ${more === 1 ? 'person pays' : 'people pay'} 1 cent more, so it adds up to ${formatMoney(draft.receipt.totalCents, cur)}.`
          : `It adds up to ${formatMoney(draft.receipt.totalCents, cur)}.`}
      </p>
      <h2 className="section-label">Who’s in?</h2>
      <div className="chips">
        {draft.people.map((p, i) => {
          const on = inIt.includes(i);
          return (
            <PersonPill
              key={i}
              name={nameOf(i)}
              face={p.name}
              colourIndex={p.colourIndex}
              src={p.isOwner ? myAvatar : p.avatarUrl}
              on={on}
              onClick={() => {
                const out = on ? [...(draft.evenOut ?? []), i] : (draft.evenOut ?? []).filter((x) => x !== i);
                if (out.length < draft.people.length) update((d) => splitEqually(d, out));
              }}
            />
          );
        })}
      </div>
    </section>
  ) : (
    <ul className="plain-list claim-list" style={colour}>
      {draft.receipt.items.map((it, i) => {
        const who = draft.allocations[i] ?? [];
        const on = who.includes(at);
        const parts = portionsOf(draft, i);
        const uneven = Object.keys(parts).length > 0;
        const note = uneven
          ? who.map((p) => `${nameOf(p)} had ${partText(parts[p], it.qty)}`).join(', ')
          : who.length > 1
            ? `${formatMoney(Math.round(it.totalCents / who.length), cur)} each`
            : '';
        const row = (
          <>
            {group && (
              <span
                className={`claim-tick${on ? ' is-on' : who.length === 0 ? ' is-open' : ''}`}
                aria-hidden="true"
              >
                {on && <Icon name="check" size={17} stroke={2.6} />}
              </span>
            )}
            <span className="claim-text">
              <span className="claim-name">
                {it.qty > 1 ? `${it.qty} ` : ''}
                {it.name}
              </span>
              {note && <span className="claim-note">{note}</span>}
              {it.printed && <span className="claim-note">{it.printed}</span>}
            </span>
          </>
        );
        return (
          <li key={i} className={`claim-row${on && group ? ' is-mine' : ''}`}>
            {group ? (
              <button
                type="button"
                className="claim-tap"
                aria-pressed={on}
                aria-label={`${it.name}, ${formatMoney(it.totalCents, cur)}. ${
                  who.length === 0 ? 'No one yet' : who.map(nameOf).join(', ')
                }`}
                onClick={() => toggle(i, at)}
              >
                {row}
              </button>
            ) : (
              <div className="claim-tap">{row}</div>
            )}
            {on && who.length > 1 && (
              <button
                type="button"
                className="claim-chip"
                aria-label={`Change who had how much of the ${it.name}`}
                onClick={() => setSizing(i)}
              >
                {uneven ? 'Parts' : 'Equal'}
              </button>
            )}
            {group && (
              <Faces
                people={who.map((p) => ({
                  name: draft.people[p]!.name,
                  colourIndex: draft.people[p]!.colourIndex,
                }))}
              />
            )}
            <span className="claim-price amt">{formatMoney(it.totalCents, cur, { symbol: false })}</span>
          </li>
        );
      })}
    </ul>
  );

  const totalLine = (
    <p className="split-total z-muted small">
      Total {formatMoney(draft.receipt.totalCents, cur)}
      {fx && `, ${formatMoney(fx.totalCents, fx.to)} at ${formatRate(cur, fx.to, fx.rate)}`}
      {!equal &&
        draft.receipt.adjustments.length > 0 &&
        `. ${discounts.some(({ a }) => !a.credit) ? 'Discount, service charge' : 'Service charge'} and ${tax} follow what each person had`}
      .
    </p>
  );
  const nextButton = !group ? (
    <>
      <button type="button" className="z-btn z-btn--block" onClick={() => setAdding(true)}>
        <Icon name="plus" size={20} stroke={2.2} /> Add someone
      </button>
      <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={justMe}>
        It was just me
      </button>
    </>
  ) : (
    <button
      type="button"
      className={`z-btn z-btn--block${ready ? '' : ' is-waiting'}`}
      disabled={!ready}
      onClick={review}
    >
      {ready
        ? 'See who owes what'
        : `${unassigned.length} ${unassigned.length === 1 ? 'item' : 'items'} left, ${formatMoney(unassignedCents, cur)}`}
    </button>
  );
  const room = draft.people.length < MAX_PEOPLE;

  if (desk)
    return (
      <div className="screen split-screen">
        <FlowHeader title={title} sub={sub} step={2} backTo="/check" />
        <div className="split-desk">
          <section className="split-sheet" aria-label="Dishes">
            {dishes}
          </section>
          <section className="split-side" aria-label="People">
            {asks}
            {shares.map((s) => (
              <PersonRow
                key={s.index}
                person={s.person}
                name={nameOf(s.index)}
                amount={owed(s)}
                src={s.person.isOwner ? myAvatar : s.person.avatarUrl}
                on={!equal && group && s.index === at}
                paid={s.index === draft.payerIndex}
                onClick={() => (equal || !group || s.index === at ? setEditing(s.index) : setActive(s.index))}
              />
            ))}
            <div className="pill-pair">
              {room && group && (
                <button type="button" className="pill-btn" onClick={() => setAdding(true)}>
                  <Icon name="plus" size={18} stroke={2.2} /> Add someone
                </button>
              )}
              {group && (
                <button
                  type="button"
                  className={`pill-btn${draft.treat ? ' is-on' : ''}`}
                  onClick={() => setTreating(true)}
                >
                  <Icon name="gift" size={18} /> Treat
                </button>
              )}
            </div>
            {group && modes}
            {totalLine}
            {nextButton}
          </section>
        </div>
        {sheets()}
      </div>
    );

  return (
    <div className="screen split-screen">
      <FlowHeader title={title} sub={sub} step={2} backTo="/check" action={treatButton} />
      <main className="claim-main with-people">
        {group && modes}
        {asks}
        {dishes}
        {group && (!equal || fx) && totalLine}
      </main>
      <section className="split-foot" aria-label="Everyone’s share">
        {group && (
          <ul className="plain-list split-people">
            {shares.map((s) => {
              const on = !equal && s.index === at;
              return (
                <li key={s.index}>
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={`${nameOf(s.index)}, ${owed(s)}${s.index === draft.payerIndex ? ', paid the bill' : ''}${on || equal ? '. Change' : ''}`}
                    style={on ? { background: tintOf(s.person.colourIndex) } : undefined}
                    onClick={() => (on || equal ? setEditing(s.index) : setActive(s.index))}
                  >
                    <Avatar
                      name={s.person.name}
                      colourIndex={s.person.colourIndex}
                      size={44}
                      src={s.person.isOwner ? myAvatar : s.person.avatarUrl}
                    />
                    <strong>
                      {nameOf(s.index)}
                      {on && <Icon name="pencil" size={12} stroke={2.2} />}
                    </strong>
                    <span>{owed(s).replace(/^[^\d+T]+/, '')}</span>
                  </button>
                </li>
              );
            })}
            {room && (
              <li>
                <button type="button" onClick={() => setAdding(true)}>
                  <span className="add-face" aria-hidden="true">
                    <Icon name="plus" size={20} stroke={2} />
                  </span>
                  <strong>Add</strong>
                </button>
              </li>
            )}
          </ul>
        )}
        {nextButton}
      </section>
      {sheets()}
    </div>
  );

  function sheets() {
    if (!draft) return null;
    return (
      <>
        <TreatSheet
          open={treating}
          onClose={() => setTreating(false)}
          people={everyoneHere}
          value={draft.treat ?? null}
          currency={cur}
          shares={(treat) => tryShares({ ...draft, treat })}
          onSave={(treat) => {
            update((d) => ({ ...d, treat }));
            setTreating(false);
          }}
        />
        <WhoseSheet
          adj={asking ? (draft.receipt.adjustments[asking.index] ?? null) : null}
          atRest={asking?.rest}
          onClose={() => setAsking(null)}
          people={everyoneHere}
          currency={cur}
          complete={ready}
          shares={(credit) => tryShares({ ...setCredit(draft, asking!.index, credit), treat: null })}
          onSave={(credit) => {
            const { index, rest } = asking!;
            update((d) => setCredit(d, index, credit));
            setAsking(null);
            if (rest) navigate('/share');
          }}
        />
        <PartsSheet
          item={sizing}
          draft={draft}
          onClose={() => setSizing(null)}
          onSave={(i, parts) => {
            update((d) => setItemPeople(d, i, d.allocations[i] ?? [], parts));
            setSizing(null);
          }}
        />
        <Sheet open={gate} onClose={() => setGate(false)} title="This needs a free account">
          <p className="z-muted">
            The bill goes online while your friends tap, so it needs an owner. Your friends won’t need an
            account.
          </p>
          <Link to="/signup?next=/split" className="z-btn z-btn--block">
            Create a free account
          </Link>
          <Link to="/signin?next=/split" className="z-btn z-btn--block z-btn--ghost">
            I already have one
          </Link>
        </Sheet>
        <AddPersonSheet
          open={adding}
          draft={draft}
          onClose={() => setAdding(false)}
          onAdd={(p) => {
            update((d) => {
              const next = { ...d, people: [...d.people, p] };
              return isEqual(d) ? splitEqually(next, d.evenOut) : next;
            });
          }}
          onRemove={(i) => update((d) => removePerson(d, i))}
        />
        <PersonSheet
          index={editing}
          draft={draft}
          onClose={() => setEditing(null)}
          onChange={(fn) => update(fn)}
        />
        <Sheet open={paying} onClose={() => setPaying(false)} title="Who paid the bill?">
          <div className="opts" role="radiogroup" aria-label="Who paid the bill">
            {draft.people.map((p, i) => (
              <button
                key={i}
                type="button"
                role="radio"
                className="opt"
                aria-checked={i === draft.payerIndex}
                onClick={() => {
                  update((d) => ({ ...d, payerIndex: i }));
                  setPaying(false);
                }}
              >
                <span>
                  <strong>{p.isOwner ? 'You' : p.name}</strong>
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      </>
    );
  }
}

/** "2 of 3", "a third", or an equal part of what's left. */
function partText(p: Portion | undefined, qty: number): string {
  if (!p) return 'the rest';
  if (qty > 1 && qty % p.den === 0) return String((p.num * qty) / p.den);
  return portionLabel(p, qty);
}

function PersonPill({
  name,
  face,
  colourIndex,
  src,
  on,
  onClick,
}: {
  name: string;
  face: string;
  colourIndex: number;
  src?: string | null;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="pick-pill"
      aria-pressed={on}
      style={{ '--who': colourVar(colourIndex) } as CSSProperties}
      onClick={onClick}
    >
      <Avatar name={face} colourIndex={colourIndex} size={34} src={src} />
      {name}
    </button>
  );
}

/** One person on a computer: their colour, strong while you're tapping for them. */
function PersonRow({
  person,
  name,
  amount,
  src,
  on,
  paid,
  onClick,
}: {
  person: Person;
  name: string;
  amount: string;
  src?: string | null;
  on: boolean;
  paid: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="pal"
      aria-pressed={on}
      style={{
        background: on ? colourVar(person.colourIndex) : tintOf(person.colourIndex),
        color: on ? 'var(--on-colour)' : 'var(--z-ink)',
      }}
      onClick={onClick}
    >
      <Avatar name={person.name} colourIndex={person.colourIndex} size={44} src={src} />
      <span className="pal-text">
        <strong>{name}</strong>
        {paid && <span>Paid the bill</span>}
      </span>
      <span className="pal-amt">{amount}</span>
      {on && <Icon name="pencil" size={15} />}
    </button>
  );
}

/**
 * Uneven parts: one stepper per person. "2 and 1" of three beers, or one part
 * and two parts of a dish. All ones is an equal share.
 */
function PartsSheet({
  item,
  draft,
  onClose,
  onSave,
}: {
  item: number | null;
  draft: Draft;
  onClose: () => void;
  onSave: (item: number, parts: Record<number, Portion>) => void;
}) {
  const it = item != null ? draft.receipt.items[item] : undefined;
  const who = item != null ? (draft.allocations[item] ?? []) : [];
  const [counts, setCounts] = useState<Record<number, number>>({});
  useEffect(() => {
    if (item == null) return;
    const parts = portionsOf(draft, item);
    const on = draft.allocations[item] ?? [];
    // Only whole, fixed parts can be shown as counts; anything else starts equal.
    const den = Math.max(1, ...Object.values(parts).map((p) => p.den));
    const fixed = on.every((p) => parts[p] && den % parts[p]!.den === 0);
    setCounts(Object.fromEntries(on.map((p) => [p, fixed ? (parts[p]!.num * den) / parts[p]!.den : 1])));
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);
  if (!it || item == null)
    return (
      <Sheet open={false} onClose={onClose} title="How much each?">
        <span />
      </Sheet>
    );
  const cur = draft.receipt.currency;
  const total = who.reduce((s, p) => s + (counts[p] ?? 1), 0);
  const equal = who.every((p) => (counts[p] ?? 1) === (counts[who[0]!] ?? 1));
  const set = (p: number, n: number) => setCounts((c) => ({ ...c, [p]: Math.min(20, Math.max(1, n)) }));
  return (
    <Sheet open onClose={onClose} title={`How much ${it.name} each?`}>
      <ul className="plain-list parts-list">
        {who.map((p) => {
          const person = draft.people[p]!;
          const n = counts[p] ?? 1;
          return (
            <li key={p}>
              <Avatar name={person.name} colourIndex={person.colourIndex} size={34} src={person.avatarUrl} />
              <span className="owe-text">
                <strong className="owe-name">{person.isOwner ? 'You' : person.name}</strong>
                <span className="z-muted small">
                  {formatMoney(Math.round((it.totalCents * n) / total), cur)}
                </span>
              </span>
              <span className="claim-count">
                <button
                  type="button"
                  aria-label={`Less for ${person.name}`}
                  disabled={n <= 1}
                  onClick={() => set(p, n - 1)}
                >
                  −
                </button>
                <span aria-live="polite">{n}</span>
                <button
                  type="button"
                  aria-label={`More for ${person.name}`}
                  disabled={n >= 20}
                  onClick={() => set(p, n + 1)}
                >
                  +
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="z-muted small" aria-live="polite">
        {equal
          ? 'Everyone pays the same.'
          : it.qty > 1 && total === it.qty
            ? `That’s all ${it.qty}.`
            : `Split into ${total} parts.`}
      </p>
      <button
        type="button"
        className="z-btn z-btn--block z-btn--lg"
        onClick={() =>
          onSave(
            item,
            equal ? {} : Object.fromEntries(who.map((p) => [p, { num: counts[p] ?? 1, den: total }])),
          )
        }
      >
        Save
      </button>
    </Sheet>
  );
}

function nextColour(d: Draft): number {
  const used = new Set(d.people.map((p) => p.colourIndex));
  for (let i = 0; i < PEOPLE_COLOUR_COUNT; i++) if (!used.has(i)) return i;
  return d.people.length % PEOPLE_COLOUR_COUNT;
}

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/**
 * Who else was there. One box takes a name, a Zeno username or an email;
 * friends and people from earlier bills are one tap each.
 */
function AddPersonSheet({
  open,
  draft,
  onClose,
  onAdd,
  onRemove,
}: {
  open: boolean;
  draft: Draft;
  onClose: () => void;
  onAdd: (p: Person) => void;
  onRemove: (index: number) => void;
}) {
  const { signedIn } = useSession();
  const [text, setText] = useState('');
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [removing, setRemoving] = useState<Friend | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { list: recent, hide: hideRecent, clearAll: clearRecent } = useRecentPeople(open);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setText('');
    setError(null);
    setConfirmClear(false);
    if (!signedIn) return setFriends([]);
    // Fresh every time: a friend who changed their username or photo shows the new one.
    setFriends(null);
    let live = true;
    api
      .get<{ friends: Friend[] }>('/v1/friends')
      .then((r) => live && setFriends(r.friends))
      .catch(() => live && setFriends([]));
    return () => {
      live = false;
    };
  }, [open, signedIn]);

  async function removeFriend(f: Friend) {
    setRemoving(null);
    setFriends((list) => (list ? list.filter((x) => x.id !== f.id) : list));
    try {
      await api.del(`/v1/friends/${f.id}`);
    } catch {
      setError(`Couldn’t remove ${f.name}. Please try again.`);
    }
  }

  const typed = text.trim();
  const needle = typed.toLowerCase().replace(/^@/, '');
  const full = draft.people.length >= MAX_PEOPLE;
  const onBill = new Set(draft.people.map((p) => p.friendId).filter(Boolean));
  const takenNames = new Set(draft.people.map((p) => p.name.toLowerCase()));
  const takenUsers = new Set(draft.people.map((p) => p.username).filter(Boolean));
  const shownFriends = (friends ?? []).filter(
    (f) =>
      !onBill.has(f.id) &&
      !(f.username && takenUsers.has(f.username)) &&
      (f.name.toLowerCase().includes(needle) || (f.username ?? '').includes(needle)),
  );
  const friendUsers = new Set((friends ?? []).map((f) => f.username).filter(Boolean));
  const shownRecent = (recent ?? [])
    .filter((p) =>
      p.username
        ? !takenUsers.has(p.username) && !friendUsers.has(p.username)
        : !takenNames.has(cutName(p.name).toLowerCase()),
    )
    .filter((p) => p.name.toLowerCase().includes(needle) || (p.username ?? '').includes(needle))
    .slice(0, 12);

  function add(p: Omit<Person, 'colourIndex' | 'isOwner' | 'paid'>) {
    if (full) return setError(`A bill can have up to ${MAX_PEOPLE} people.`);
    setError(null);
    onAdd({ ...p, name: cutName(p.name), colourIndex: nextColour(draft), isOwner: false, paid: false });
    setText('');
    box.current?.focus();
  }

  const email = signedIn && isEmail(typed) ? typed.toLowerCase() : null;
  const asUser = signedIn && !email && /^@?[a-z0-9]{5,20}$/i.test(typed) ? needle : null;
  const found = useUsername(open ? asUser : null);
  const plainName = !email && !typed.startsWith('@') ? cutName(titleCase(typed)) : '';
  const others = draft.people.map((p, i) => ({ p, i })).filter(({ p }) => !p.isOwner);

  return (
    <Sheet open={open} onClose={onClose} title="Who else was there?">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (email) add({ name: nameFromEmail(email), email });
          else if (typed.startsWith('@')) {
            if (found.kind === 'found') add({ name: found.name, username: found.username });
          } else if (plainName) add({ name: plainName });
        }}
      >
        <label className="find">
          <Icon name="search" size={19} />
          <input
            ref={box}
            type="text"
            aria-label={signedIn ? 'Name, username or email' : 'Name'}
            placeholder={signedIn ? 'Name, @username or email' : 'Type a name'}
            value={text}
            maxLength={254}
            autoCapitalize="words"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            onChange={(e) => setText(e.target.value)}
          />
        </label>
      </form>
      {others.length > 0 && !typed && (
        <ul className="plain-list chips" aria-label="On this bill">
          {others.map(({ p, i }) => (
            <li key={i} className="name-chip">
              <Avatar name={p.name} colourIndex={p.colourIndex} size={30} src={p.avatarUrl} />
              <span>{p.name}</span>
              <button
                type="button"
                className="name-chip-x"
                aria-label={`Take ${p.name} off`}
                onClick={() => onRemove(i)}
              >
                <Icon name="close" size={14} stroke={2.2} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote message={error} />
      <ul className="plain-list add-list">
        {plainName && !takenNames.has(plainName.toLowerCase()) && (
          <AddRow
            name={plainName}
            sub="Name only. They get the picture you send"
            colour={nextColour(draft)}
            onAdd={() => add({ name: plainName })}
          />
        )}
        {email && (
          <AddRow
            name={nameFromEmail(email)}
            sub={`Invite ${email}`}
            colour={nextColour(draft)}
            onAdd={() => add({ name: nameFromEmail(email), email })}
          />
        )}
        {found.kind === 'found' && !takenUsers.has(found.username) && !friendUsers.has(found.username) && (
          <AddRow
            name={found.name}
            sub={`On Zeno, @${found.username}`}
            colour={nextColour(draft)}
            onAdd={() => add({ name: found.name, username: found.username })}
          />
        )}
        {typed.startsWith('@') && found.kind !== 'found' && (
          <li className="z-muted small" role="status">
            {found.kind === 'looking'
              ? 'Looking…'
              : found.kind === 'missing'
                ? `No one has the username @${needle}.`
                : found.kind === 'self'
                  ? 'That’s you. You’re already on this bill.'
                  : found.kind === 'error'
                    ? 'Couldn’t look that up just now. Try again.'
                    : 'Type the whole username.'}
          </li>
        )}
        {shownFriends.map((f) => (
          <AddRow
            key={f.id}
            name={f.name}
            src={f.avatarUrl}
            sub={f.username ? `On Zeno, @${f.username}` : 'On Zeno'}
            colour={nextColour(draft)}
            onAdd={() => add({ name: f.name, friendId: f.id, avatarUrl: f.avatarUrl ?? null })}
            drop={{ label: `Remove ${f.name} from your friends`, go: () => setRemoving(f) }}
          />
        ))}
        {shownRecent.map((p) => (
          <AddRow
            key={p.key ?? p.username ?? p.name}
            name={cutName(p.name)}
            src={p.avatarUrl}
            sub={p.username ? `On Zeno, @${p.username}` : 'From an earlier bill'}
            colour={nextColour(draft)}
            onAdd={() =>
              add({
                name: p.name,
                ...(p.username ? { username: p.username, avatarUrl: p.avatarUrl ?? null } : {}),
              })
            }
            drop={p.key ? { label: `Clear ${p.name} from this list`, go: () => hideRecent(p) } : undefined}
          />
        ))}
      </ul>
      {!typed && (recent?.length ?? 0) > 1 && (
        <p className="z-muted small" style={{ margin: 0 }}>
          {confirmClear ? (
            <>
              Clear everyone from earlier bills?{' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  clearRecent();
                  setConfirmClear(false);
                }}
              >
                Clear
              </button>{' '}
              or{' '}
              <button type="button" className="link-btn" onClick={() => setConfirmClear(false)}>
                keep them
              </button>
            </>
          ) : (
            <button type="button" className="link-btn" onClick={() => setConfirmClear(true)}>
              Clear people from earlier bills
            </button>
          )}
        </p>
      )}
      <p className="z-muted small" style={{ margin: 0 }}>
        {signedIn
          ? 'Friends on Zeno get a request when you save, and choose whether to accept. They see this bill, never your others. We don’t say whether an email has an account.'
          : 'Names stay on this bill. Send the picture so everyone knows their part.'}
      </p>
      <button type="button" className="z-btn z-btn--block" onClick={onClose}>
        Done
      </button>
      <Sheet
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? ''} from your friends?`}
      >
        <p className="z-muted">
          Bills you already share stay as they are, and you can still add them by username.
        </p>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--soft z-btn--block"
            onClick={() => removing && void removeFriend(removing)}
          >
            Remove
          </button>
          <button type="button" className="z-btn z-btn--block" onClick={() => setRemoving(null)}>
            Keep
          </button>
        </div>
      </Sheet>
    </Sheet>
  );
}

function AddRow({
  name,
  sub,
  src,
  colour,
  onAdd,
  drop,
}: {
  name: string;
  sub: string;
  src?: string | null;
  colour: number;
  onAdd: () => void;
  drop?: { label: string; go: () => void };
}) {
  return (
    <li className="add-row">
      <Avatar name={name} colourIndex={colour} size={40} src={src} />
      <span className="tick-text">
        <strong>{name}</strong>
        <span>{sub}</span>
      </span>
      {drop && (
        <button type="button" className="add-drop" aria-label={drop.label} onClick={drop.go}>
          <Icon name="close" size={15} stroke={2} />
        </button>
      )}
      <button type="button" className="z-icon-btn" aria-label={`Add ${name}`} onClick={onAdd}>
        <Icon name="plus" size={19} stroke={2.2} />
      </button>
    </li>
  );
}

type Found =
  | { kind: 'idle' | 'looking' | 'missing' | 'self' | 'error' }
  | { kind: 'found'; name: string; username: string };

/** Find someone by their exact username; only their display name comes back to confirm. */
function useUsername(u: string | null): Found {
  const [state, setState] = useState<Found>({ kind: 'idle' });
  useEffect(() => {
    if (!u) return setState({ kind: 'idle' });
    setState({ kind: 'looking' });
    let live = true;
    const t = setTimeout(() => {
      api
        .get<{ name: string; username: string }>(`/v1/people/${encodeURIComponent(u)}`)
        .then((r) => live && setState({ kind: 'found', name: r.name, username: r.username }))
        .catch((e) => {
          if (!live) return;
          const code = e instanceof ApiRequestError ? e.code : '';
          setState({
            kind: code === 'cannot_link_self' ? 'self' : code === 'username_not_found' ? 'missing' : 'error',
          });
        });
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [u]);
  return state;
}

/** "daniel.lim@x.com" → "Daniel". They can be renamed from their chip. */
function nameFromEmail(email: string): string {
  const first = (email.split('@')[0] ?? '').split(/[._+-]/)[0] ?? '';
  const n = first.replace(/\d+/g, '');
  return n ? cutName(n[0]!.toUpperCase() + n.slice(1)) : 'Guest';
}

function PersonSheet({
  index,
  draft,
  onClose,
  onChange,
}: {
  index: number | null;
  draft: Draft;
  onClose: () => void;
  onChange: (fn: (d: Draft) => Draft) => void;
}) {
  const person = index != null ? draft.people[index] : undefined;
  const [name, setName] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => setName(person?.name ?? ''), [person?.name, index]);
  useEffect(() => setConfirmRemove(false), [index]);
  if (index == null || !person)
    return (
      <Sheet open={false} onClose={onClose} title="Person">
        <span />
      </Sheet>
    );
  const i = index;
  const unassignedCount = draft.receipt.items.filter(
    (_, k) => (draft.allocations[k] ?? []).length === 0,
  ).length;

  return (
    <Sheet open onClose={onClose} title={person.isOwner ? 'You' : person.name}>
      <form
        className="z-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const n = cutName(name);
          if (n)
            onChange((d) => ({ ...d, people: d.people.map((p, k) => (k === i ? { ...p, name: n } : p)) }));
          onClose();
        }}
      >
        <label className="z-field" htmlFor="pname">
          Name on the bill
          <input
            id="pname"
            className="z-input"
            maxLength={NAME_MAX}
            value={name}
            onChange={(e) => titleCaseInput(e, setName)}
            disabled={person.linked}
          />
        </label>
        <fieldset className="colour-pick">
          <legend className="z-field">Colour</legend>
          {Array.from({ length: PEOPLE_COLOUR_COUNT }, (_, c) => (
            <label key={c} className="swatch" style={{ background: colourVar(c) }}>
              <input
                type="radio"
                name="person-colour"
                className="z-sr"
                checked={person.colourIndex === c}
                onChange={() =>
                  onChange((d) => ({
                    ...d,
                    people: d.people.map((p, k) => (k === i ? { ...p, colourIndex: c } : p)),
                  }))
                }
              />
              <span className="z-sr">Colour {c + 1}</span>
              {person.colourIndex === c && <Icon name="check" size={20} stroke={2.6} />}
            </label>
          ))}
        </fieldset>
        {person.email && <p className="z-muted small">Invite goes to {person.email} when you save.</p>}
        {person.friendId && <p className="z-muted small">On Zeno. They get a request when you save.</p>}
        {person.username && (
          <p className="z-muted small">@{person.username}. They get a request when you save.</p>
        )}
        <button
          type="button"
          className="z-btn z-btn--block z-btn--quiet"
          aria-pressed={draft.payerIndex === i}
          onClick={() => {
            onChange((d) => ({ ...d, payerIndex: i }));
            onClose();
          }}
        >
          <Icon name="card" size={18} stroke={2} />
          {draft.payerIndex === i ? 'Paid the bill' : `${person.isOwner ? 'I' : person.name} paid the bill`}
        </button>
        {draft.mode === 'items' && unassignedCount > 0 && (
          <button
            type="button"
            className="z-btn z-btn--block z-btn--quiet"
            onClick={() => {
              onChange((d) => ({
                ...d,
                allocations: d.receipt.items.map((_, k) =>
                  (d.allocations[k] ?? []).length === 0 ? [i] : d.allocations[k]!,
                ),
              }));
              onClose();
            }}
          >
            Give the {unassignedCount} unassigned {unassignedCount === 1 ? 'item' : 'items'} to{' '}
            {person.isOwner ? 'me' : person.name}
          </button>
        )}
        <button className="z-btn z-btn--block">Done</button>
        {!person.isOwner &&
          (confirmRemove ? (
            <div className="z-note remove-confirm" role="alert">
              <p>
                Remove {person.name} from this bill? Their items go back to unassigned
                {person.linked ? ', and the bill leaves their bills when you save' : ''}.
              </p>
              <div className="btn-pair">
                <button type="button" className="z-btn z-btn--soft" onClick={() => setConfirmRemove(false)}>
                  Keep
                </button>
                <button
                  type="button"
                  className="z-btn z-btn--danger"
                  onClick={() => {
                    onChange((d) => removePerson(d, i));
                    onClose();
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="z-btn z-btn--block z-btn--ghost"
              onClick={() => setConfirmRemove(true)}
            >
              <Icon name="trash" size={18} /> Remove from bill
            </button>
          ))}
      </form>
    </Sheet>
  );
}

function removePerson(from: Draft, i: number): Draft {
  // Left out of an equal split or not, the others start from who had what again.
  const d = from.evenOut?.length
    ? { ...splitByItem(from), mode: 'even' as const }
    : { ...from, before: null };
  const fix = (p: number) => (p > i ? p - 1 : p);
  const owner = d.people.findIndex((p) => p.isOwner);
  return {
    ...d,
    people: d.people.filter((_, k) => k !== i),
    allocations: d.allocations.map((who) => who.filter((p) => p !== i).map(fix)),
    // Items they had a fixed part of go back to an equal share; other parts follow their person.
    portions: d.portions?.map((parts) =>
      !parts || parts[i]
        ? null
        : Object.fromEntries(Object.entries(parts).map(([p, v]) => [fix(Number(p)), v])),
    ),
    payerIndex: d.payerIndex === i ? fix(Math.max(0, owner)) : fix(d.payerIndex),
    treat: treatWithout(d.treat, i),
    receipt: {
      ...d.receipt,
      adjustments: d.receipt.adjustments.map((a) =>
        a.credit ? { ...a, credit: creditWithout(a.credit, i) } : a,
      ),
    },
  };
}

interface Recent {
  /** "u:<account>" or "n:<name>", to clear this person from the list. */
  key?: string;
  name: string;
  username?: string | null;
  avatarUrl?: string | null;
}

// Guests: what was cleared lives on this phone, like their bills.
const HIDDEN_KEY = 'zeno-recent-hidden';
type Hidden = Record<string, string>; // key ("*" = all) → when it was cleared
function readHidden(): Hidden {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Hidden) : {};
  } catch {
    return {};
  }
}
function writeHidden(h: Hidden) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(h));
  } catch {
    /* storage off: applies to this visit only */
  }
}

/**
 * People from your recent bills (account) or the bills on this phone (guest),
 * newest first. Anyone can be cleared from the list, one by one or all at
 * once; they come back only when added to a newer bill.
 */
function useRecentPeople(open: boolean): {
  list: Recent[] | null;
  hide: (p: Recent) => void;
  clearAll: () => void;
} {
  const { signedIn } = useSession();
  const [list, setList] = useState<Recent[] | null>(null);
  useEffect(() => {
    if (!open || list) return;
    let live = true;
    const fromPhone = async () => {
      const hidden = readHidden();
      const bills = await listLocalBills();
      const seen = new Set<string>();
      const out: Recent[] = [];
      for (const b of bills)
        for (const p of b.draft.people) {
          const name = p.name.trim();
          const key = `n:${name.toLowerCase().slice(0, 60)}`;
          if (p.isOwner || !name || seen.has(key)) continue;
          const cut = [hidden['*'], hidden[key]].filter(Boolean).map((t) => Date.parse(t!));
          if (cut.some((t) => Date.parse(b.createdAt) <= t)) continue;
          seen.add(key);
          out.push({ key, name });
        }
      return out.slice(0, 20);
    };
    (signedIn ? api.get<{ people: Recent[] }>('/v1/recent-people').then((r) => r.people) : fromPhone())
      .then((p) => live && setList(p))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [open, signedIn, list]);

  const hide = (p: Recent) => {
    if (!p.key) return;
    const key = p.key;
    setList((l) => (l ? l.filter((x) => x.key !== key) : l));
    if (signedIn) void api.del(`/v1/recent-people/${encodeURIComponent(key)}`).catch(() => undefined);
    else writeHidden({ ...readHidden(), [key]: new Date().toISOString() });
  };
  const clearAll = () => {
    setList([]);
    if (signedIn) void api.del('/v1/recent-people').catch(() => undefined);
    else writeHidden({ '*': new Date().toISOString() });
  };
  return { list, hide, clearAll };
}
