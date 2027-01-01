import { PEOPLE_COLOUR_COUNT, personColourVar } from '@zeno/tokens';
import { creditWithout, formatMoney, isCounted, openPortion, treatWithout, type Portion } from '@zeno/core';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { TotalsSheet } from '../components/TotalsSheet';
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
import {
  Avatar,
  ErrorNote,
  FlowHeader,
  Sheet,
  initialOf,
  isOnZeno,
  PaidBadge,
  tintVar,
} from '../components/ui';
import { ApiRequestError, errorMessage, Monkey } from '@zeno/ui';
import { useGoBack } from '../lib/back';
import { api } from '../lib/clients';
import { titleCaseInput } from '../lib/format';
import { listLocalBills } from '../lib/guest-store';
import {
  billName,
  computeShares,
  NAME_MAX,
  portionsOf,
  setCredit,
  setItemPeople,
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
import { formatRate } from '@zeno/core';

const MAX_PEOPLE = 30;
const cutName = billName;

export function Split() {
  const { draft, update, clear } = useDraft();
  const { signedIn, me } = useSession();
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const goBack = useGoBack();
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
  const tax = useReceiptTax(draft?.receipt.currency).name;
  const desk = useInDesk();
  if (!draft || !result)
    return leaving.current ? null : <Navigate to={desk ? '/receipts' : '/history'} replace />;

  const cur = draft.receipt.currency;
  const { shares, unassigned, fx } = result;
  // Each person's share in the currency the group settles in.
  const owed = (sh: (typeof shares)[number]) => owedOn({ fx, currency: cur }, sh);
  const unassignedCents = unassigned.reduce((s, i) => s + (draft.receipt.items[i]?.totalCents ?? 0), 0);
  const ready = draft.mode === 'even' || unassigned.length === 0;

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

  function everyone(item: number) {
    update((d) =>
      setItemPeople(
        d,
        item,
        d.people.map((_, i) => i),
        {},
      ),
    );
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
      const body = toBillInput({ ...draft, mode: 'items' });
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

  return (
    <div className="screen split-screen">
      <FlowHeader
        title={draft.mode === 'even' ? 'Split equally' : 'Who had what?'}
        step={2}
        backTo="/check"
      />
      <div className="split-top">
        <div className="z-seg mode-switch" role="radiogroup" aria-label="How to split">
          <button
            type="button"
            role="radio"
            aria-checked={draft.mode === 'items'}
            onClick={() => update((d) => ({ ...d, mode: 'items' }))}
          >
            <Icon name="receipt" size={18} /> By item
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={draft.mode === 'even'}
            onClick={() => update((d) => ({ ...d, mode: 'even' }))}
          >
            <Icon name="divide" size={18} stroke={2} /> Split equally
          </button>
        </div>
        {/* A new bill only: one that's already saved has its shares. */}
        {!draft.savedId && (
          <button
            type="button"
            className="invite-row"
            onClick={() => void letFriendsTap()}
            disabled={sending}
            aria-busy={sending}
          >
            <Icon name="people" size={26} stroke={1.7} />
            <span>
              <strong>{sending ? 'Getting your link…' : 'Let friends tap their own'}</strong>
              <span>Send a link. They don’t need the app.</span>
            </span>
            <Icon name="back" size={18} stroke={2} />
          </button>
        )}
        <ErrorNote message={sendError} />
        <ul className="people-row" aria-label="People">
          {shares.map((s) => (
            <li key={s.index}>
              <button
                type="button"
                className="person-chip"
                style={{ background: tintVar(s.person.colourIndex) }}
                onClick={() => setEditing(s.index)}
                aria-label={`${s.person.name}${s.index === draft.payerIndex ? ', paid the bill' : ''}. Edit`}
              >
                <Avatar
                  name={s.person.name}
                  colourIndex={s.person.colourIndex}
                  size={30}
                  src={s.person.isOwner ? myAvatar : s.person.avatarUrl}
                  onZeno={isOnZeno(s.person)}
                  paid={s.index === draft.payerIndex}
                />
                {/* Amounts are in the totals sheet below, once. */}
                <span className="person-chip-text">{s.person.isOwner ? 'You' : s.person.name}</span>
              </button>
            </li>
          ))}
          {draft.people.length < MAX_PEOPLE && (
            <li>
              <button type="button" className="add-chip" onClick={() => setAdding(true)}>
                + Add
              </button>
            </li>
          )}
        </ul>
        {draft.people.length > 1 && (
          <p className="paid-legend z-muted small">
            <PaidBadge size={16} inline />
            {draft.people[draft.payerIndex]?.isOwner
              ? 'You paid the bill'
              : `${draft.people[draft.payerIndex]?.name ?? 'Someone'} paid the bill`}{' '}
            · tap a name to change
          </p>
        )}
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
        {group && (
          <ExtraRow
            icon="gift"
            {...(draft.treat ? treatText(draft.treat, everyoneHere) : { title: 'Is it someone’s treat?' })}
            onClick={() => setTreating(true)}
          />
        )}
      </div>

      <main className="screen-main with-totals">
        {draft.mode === 'items' ? (
          <>
            <p className="z-muted small hint">
              {draft.people.length === 1
                ? 'Add the people you ate with, then tap who had each item.'
                : 'Tap a person to give them an item. Tap more than one to share it.'}
            </p>
            <ul className="plain-list assign-list">
              {draft.receipt.items.map((it, i) => {
                const who = draft.allocations[i] ?? [];
                const each = who.length > 1 ? Math.round(it.totalCents / who.length) : 0;
                const uneven = Object.keys(portionsOf(draft, i)).length > 0;
                return (
                  <li key={i} className={`assign-card ${who.length === 0 ? 'is-unassigned' : ''}`}>
                    <div className="z-between assign-head">
                      <span className="assign-name">
                        {it.qty > 1 ? `${it.qty}× ` : ''}
                        {it.name}
                        {!!it.discountCents && (
                          <span className="promo-note">
                            {formatMoney(it.totalCents + it.discountCents, cur)} −{' '}
                            {formatMoney(it.discountCents, cur)} promo
                          </span>
                        )}
                      </span>
                      <span className="amt strong">{formatMoney(it.totalCents, cur)}</span>
                    </div>
                    <div className="assign-toggles">
                      {draft.people.map((p, pi) => {
                        const on = who.includes(pi);
                        return (
                          <button
                            key={pi}
                            type="button"
                            className="toggle-dot"
                            aria-pressed={on}
                            aria-label={`${p.name} ${on ? 'has' : 'does not have'} ${it.name}`}
                            style={
                              {
                                '--dot': personColourVar(p.colourIndex),
                                ...(on ? { background: personColourVar(p.colourIndex) } : {}),
                              } as CSSProperties
                            }
                            onClick={() => toggle(i, pi)}
                          >
                            {initialOf(p.name)}
                          </button>
                        );
                      })}
                      {draft.people.length > 3 && who.length < draft.people.length && (
                        <button type="button" className="all-btn" onClick={() => everyone(i)}>
                          All
                        </button>
                      )}
                      <span className={`assign-note ${who.length === 0 ? 'warn-ink' : ''}`}>
                        {who.length === 0
                          ? 'Not assigned'
                          : who.length > 1 && (
                              <button type="button" className="link-btn" onClick={() => setSizing(i)}>
                                {uneven
                                  ? 'Uneven parts'
                                  : `Shared by ${who.length} · ${formatMoney(each, cur)} each`}
                              </button>
                            )}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <div className="z-card z-stack">
            <p>
              Everyone pays the same share of <strong>{formatMoney(draft.receipt.totalCents, cur)}</strong>.
              Any leftover cent goes to whoever paid.
            </p>
            <p className="z-muted small">Switch to By item above to give each person what they had.</p>
          </div>
        )}
      </main>

      <TotalsSheet count={shares.length}>
        <ul className="plain-list totals-list">
          {shares.map((s) => (
            <li key={s.index}>
              <span
                className="dot"
                style={{ background: personColourVar(s.person.colourIndex) }}
                aria-hidden="true"
              />
              <span>
                {s.person.name}
                {s.person.isOwner || s.index === draft.payerIndex
                  ? ` (${[s.person.isOwner ? 'you' : '', s.index === draft.payerIndex ? 'paid' : ''].filter(Boolean).join(', ')})`
                  : ''}
              </span>
              <span className="amt strong push">
                {owed(s)}
                {fx && <span className="orig">{formatMoney(s.shareCents, cur)}</span>}
              </span>
            </li>
          ))}
        </ul>
        {draft.mode === 'items' && unassigned.length > 0 && (
          <p className="z-note z-note--warn small" role="alert">
            {unassigned.length} {unassigned.length === 1 ? 'item' : 'items'} not assigned yet (
            {formatMoney(unassignedCents, cur)} before fees)
          </p>
        )}
        <p className="z-muted tiny">
          Total {formatMoney(draft.receipt.totalCents, cur)}
          {fx && (
            <>
              {' '}
              = {formatMoney(fx.totalCents, fx.to)} at {formatRate(cur, fx.to, fx.rate)}
            </>
          )}
          {draft.mode === 'items'
            ? ` · ${discounts.some(({ a }) => !a.credit) ? 'discount, service charge' : 'service charge'} and ${tax} shared in proportion to each person’s items.`
            : ''}
        </p>
        <button type="button" className="z-btn z-btn--block z-btn--lg" disabled={!ready} onClick={review}>
          {ready ? 'Review summary' : 'Assign every item to continue'}
        </button>
      </TotalsSheet>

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
      <Sheet open={gate} onClose={() => setGate(false)} title="A free account to send a link" hideTitle>
        <div className="z-stack gate-sheet">
          <Monkey width={84} height={84} />
          <h2 className="z-display sheet-title">One free account, just for you</h2>
          <p>
            The bill goes online while your friends tap, so it needs an owner. Your friends won’t need an
            account.
          </p>
          <Link to="/signup?next=/split" className="z-btn z-btn--block z-btn--lg">
            Create a free account
          </Link>
          <Link to="/signin?next=/split" className="z-btn z-btn--block z-btn--ghost">
            I already have one
          </Link>
          <button type="button" className="link-btn" onClick={() => setGate(false)}>
            I’ll assign items myself
          </button>
        </div>
      </Sheet>
      <AddPersonSheet
        open={adding}
        draft={draft}
        onClose={() => setAdding(false)}
        onAdd={(p) => update((d) => ({ ...d, people: [...d.people, p] }))}
      />
      <PersonSheet
        index={editing}
        draft={draft}
        onClose={() => setEditing(null)}
        onChange={(fn) => update(fn)}
      />
    </div>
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

/** The next unused colour after `from` (wrapping once all ten are taken). */
function nextFree(used: Set<number>, from: number): number {
  for (let k = 1; k <= PEOPLE_COLOUR_COUNT; k++) {
    const c = (from + k) % PEOPLE_COLOUR_COUNT;
    if (!used.has(c)) return c;
  }
  return (from + 1) % PEOPLE_COLOUR_COUNT;
}

function AddPersonSheet({
  open,
  draft,
  onClose,
  onAdd,
}: {
  open: boolean;
  draft: Draft;
  onClose: () => void;
  onAdd: (p: Person) => void;
}) {
  const { signedIn } = useSession();
  const [tab, setTab] = useState<'name' | 'username' | 'friend'>('name');
  const [name, setName] = useState('');
  const [names, setNames] = useState<Recent[]>([]);
  const { list: recent, hide: hideRecent, clearAll: clearRecent } = useRecentPeople(open);
  const [confirmClear, setConfirmClear] = useState(false);
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [query, setQuery] = useState('');
  const [email, setEmail] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  const [removing, setRemoving] = useState<Friend | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setNames([]);
      setEmail('');
      setPicked(new Set());
      setError(null);
      // Fresh every time: a friend who changed their username or photo shows the new one.
      setFriends(null);
    }
  }, [open]);

  async function removeFriend(f: Friend) {
    setRemoving(null);
    setFriends((list) => (list ? list.filter((x) => x.id !== f.id) : list));
    setPicked((cur) => {
      const next = new Set(cur);
      next.delete(f.id);
      return next;
    });
    try {
      await api.del(`/v1/friends/${f.id}`);
    } catch {
      setError(`Couldn’t remove ${f.name}. Please try again.`);
      setFriends(null);
    }
  }

  useEffect(() => {
    if (!open || !signedIn || tab !== 'friend' || friends) return;
    api
      .get<{ friends: Friend[] }>('/v1/friends')
      .then((r) => setFriends(r.friends))
      .catch(() => setFriends([]));
  }, [open, signedIn, tab, friends]);

  const room = MAX_PEOPLE - draft.people.length;
  const onBill = new Set(draft.people.map((p) => p.friendId).filter(Boolean));
  const shown = (friends ?? []).filter(
    (f) =>
      !onBill.has(f.id) &&
      (f.name.toLowerCase().includes(query.toLowerCase()) ||
        (f.username ?? '').includes(query.toLowerCase().replace(/^@/, ''))),
  );
  const close = () => onClose();

  /** Adds people one after another with the next free colours. */
  function addAll(people: Omit<Person, 'colourIndex' | 'isOwner' | 'paid'>[]) {
    let colour = nextColour(draft);
    const used = new Set(draft.people.map((p) => p.colourIndex));
    for (const p of people.slice(0, Math.max(0, room))) {
      onAdd({ ...p, name: cutName(p.name), colourIndex: colour, isOwner: false, paid: false });
      used.add(colour);
      colour = nextFree(used, colour);
    }
    close();
  }

  // Names tab: Enter (or +) turns the typed name into a chip, ready for the next one.
  const pending = cutName(name);
  const nameList: Recent[] = pending ? [...names, { name: pending }] : names;
  // Previously added people not already on this bill or in the list.
  const taken = new Set(
    [...draft.people.map((p) => p.name), ...names.map((n) => n.name)].map((n) => cutName(n).toLowerCase()),
  );
  const takenUsers = new Set(
    [...draft.people.map((p) => p.username), ...names.map((n) => n.username)].filter(Boolean),
  );
  const suggestions = (recent ?? []).filter((p) =>
    p.username ? !takenUsers.has(p.username) : !taken.has(cutName(p.name).toLowerCase()),
  );
  function pick(p: Recent) {
    if (names.length + draft.people.length >= MAX_PEOPLE) {
      setError(`A bill can have up to ${MAX_PEOPLE} people.`);
      return;
    }
    setNames((n) => [...n, { ...p, name: cutName(p.name) }]);
  }
  function pushName() {
    if (!pending) return;
    if (names.length + draft.people.length >= MAX_PEOPLE) {
      setError(`A bill can have up to ${MAX_PEOPLE} people.`);
      return;
    }
    setNames((n) => [...n, { name: pending }]);
    setName('');
    nameInput.current?.focus();
  }
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const count = picked.size + (emailOk ? 1 : 0);

  return (
    <Sheet open={open} onClose={close} title="Add people">
      <div className="z-stack">
        {signedIn && (
          <div className="z-seg add-tabs" role="tablist" aria-label="Add by">
            {(
              [
                ['name', 'Names'],
                ['username', 'Username'],
                ['friend', 'Friends'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => {
                  setTab(k);
                  setError(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {tab === 'name' || !signedIn ? (
          <form
            className="z-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (nameList.length === 0) return;
              addAll(
                nameList.map((n) => ({
                  name: n.name,
                  ...(n.username ? { username: n.username, avatarUrl: n.avatarUrl ?? null } : {}),
                })),
              );
            }}
          >
            <label className="z-field" htmlFor="person-name">
              Type a name (up to {NAME_MAX} characters) and press Enter. Add as many as you like.
              <span className="name-entry">
                <input
                  ref={nameInput}
                  id="person-name"
                  className="z-input"
                  maxLength={NAME_MAX}
                  value={name}
                  enterKeyHint="enter"
                  autoCapitalize="words"
                  onChange={(e) => titleCaseInput(e, setName)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && pending) {
                      e.preventDefault();
                      pushName();
                    }
                  }}
                  autoFocus
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="z-icon-btn name-plus"
                  aria-label={pending ? `Add ${pending} to the list` : 'Add to the list'}
                  disabled={!pending}
                  onClick={pushName}
                >
                  <Icon name="plus" size={18} />
                </button>
              </span>
            </label>
            {names.length > 0 && (
              <ul className="plain-list name-chips" aria-label="People to add">
                {names.map((n, k) => (
                  <li key={`${n.name}-${k}`} className="name-chip">
                    <Avatar name={n.name} colourIndex={nextColour(draft) + k} size={26} src={n.avatarUrl} />
                    <span>
                      {n.name}
                      {n.username && <span className="z-muted"> @{n.username}</span>}
                    </span>
                    <button
                      type="button"
                      className="name-chip-x"
                      aria-label={`Remove ${n.name}`}
                      onClick={() => setNames((cur) => cur.filter((_, i) => i !== k))}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {suggestions.length > 0 && (
              <div className="recent-people">
                <div className="recent-head">
                  <p className="z-eyebrow">Previously added</p>
                  {confirmClear ? (
                    <span className="recent-confirm">
                      Clear all?{' '}
                      <button type="button" className="z-link" onClick={() => setConfirmClear(false)}>
                        Cancel
                      </button>
                      {' · '}
                      <button
                        type="button"
                        className="z-link warn-ink"
                        onClick={() => {
                          clearRecent();
                          setConfirmClear(false);
                        }}
                      >
                        Clear
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="z-link recent-clear"
                      onClick={() => setConfirmClear(true)}
                    >
                      Clear all
                    </button>
                  )}
                </div>
                <ul className="plain-list recent-chips" aria-label="Previously added people">
                  {suggestions.slice(0, 12).map((p) => (
                    <li key={p.key ?? p.username ?? p.name} className="recent-chip">
                      <button
                        type="button"
                        className="recent-add"
                        onClick={() => pick(p)}
                        aria-label={`Add ${cutName(p.name)}${p.username ? ` (@${p.username})` : ''}`}
                      >
                        <Icon name="plus" size={15} />
                        {p.avatarUrl && <Avatar name={p.name} colourIndex={1} size={24} src={p.avatarUrl} />}
                        <span>{cutName(p.name)}</span>
                      </button>
                      {p.key && (
                        <button
                          type="button"
                          className="recent-x"
                          aria-label={`Clear ${p.name} from previously added`}
                          onClick={() => hideRecent(p)}
                        >
                          <Icon name="close" size={13} stroke={2.2} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ErrorNote message={error} />
            <p className="info-box">
              Names are saved on this bill only. Send the share image so they know their part.
              {signedIn ? ' If they join Zeno later, you can link them from the bill.' : ''}
            </p>
            <button className="z-btn z-btn--block z-btn--lg" disabled={nameList.length === 0}>
              {nameList.length === 0
                ? 'Add people'
                : nameList.length === 1
                  ? `Add ${nameList[0]!.name}`
                  : `Add ${nameList.length} people`}
            </button>
          </form>
        ) : tab === 'username' ? (
          <UsernameAdd draft={draft} onAdd={(p) => addAll([{ name: p.name, username: p.username }])} />
        ) : (
          <form
            className="z-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const em = email.trim().toLowerCase();
              if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
                setError('Enter a valid email address.');
                return;
              }
              if (em && draft.people.some((p) => p.email === em)) {
                setError('That email is already on this bill.');
                return;
              }
              addAll([
                ...(friends ?? [])
                  .filter((f) => picked.has(f.id))
                  .map((f) => ({
                    name: cutName(f.name),
                    friendId: f.id,
                    avatarUrl: f.avatarUrl ?? null,
                  })),
                ...(em ? [{ name: nameFromEmail(em), email: em }] : []),
              ]);
            }}
          >
            <label className="search-pill" htmlFor="friend-q">
              <Icon name="search" size={18} />
              <span className="z-sr">Search your Zeno friends</span>
              <input
                id="friend-q"
                type="search"
                placeholder="Search your Zeno friends"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {friends === null ? (
              <span className="z-spinner" role="status" aria-label="Loading friends" />
            ) : shown.length === 0 ? (
              <p className="z-muted small">
                {friends.length === 0
                  ? 'No Zeno friends yet. Friends appear here after they accept a bill from you.'
                  : 'No match.'}
              </p>
            ) : (
              <ul className="plain-list friend-list" aria-label="Zeno friends">
                {shown.map((f, k) => {
                  const on = picked.has(f.id);
                  return (
                    <li key={f.id} className="friend-item">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        className="friend-row"
                        onClick={() =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (next.has(f.id)) next.delete(f.id);
                            else next.add(f.id);
                            return next;
                          })
                        }
                      >
                        <Avatar
                          name={f.name}
                          colourIndex={nextColour(draft) + k}
                          size={38}
                          src={f.avatarUrl}
                        />
                        <span className="friend-text">
                          <strong>{f.name}</strong>
                          <span>{f.username ? `@${f.username} · ` : ''}gets a request when you save</span>
                        </span>
                        <span className="check-box" aria-hidden="true">
                          {on && <Icon name="check" size={16} stroke={2.4} />}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="z-icon-btn friend-remove"
                        aria-label={`Remove ${f.name} from your friends`}
                        onClick={() => setRemoving(f)}
                      >
                        <Icon name="trash" size={18} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <label className="z-field invite-field" htmlFor="invite-email">
              Not on Zeno yet? Invite by email
              <input
                id="invite-email"
                className="z-input"
                placeholder="name@example.com"
                type="email"
                inputMode="email"
                autoCapitalize="none"
                autoComplete="off"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <ErrorNote message={error} />
            <p className="info-box">
              They get a request and choose to accept. Then this bill shows in their history. They see this
              bill’s items, who had what and the totals, never your other bills. We don’t say whether an email
              has an account.
            </p>
            <button className="z-btn z-btn--block z-btn--lg" disabled={count === 0}>
              {count === 0 ? 'Choose who to add' : `Add ${count} ${count === 1 ? 'person' : 'people'}`}
            </button>
          </form>
        )}
      </div>
      <Sheet
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? ''} from your friends?`}
      >
        <p>
          They won’t show up under Friends any more. Bills you already share stay as they are, and you can
          still add them by username.
        </p>
        <div className="btn-pair">
          <button
            type="button"
            className="z-btn z-btn--soft z-btn--lg z-btn--block"
            onClick={() => setRemoving(null)}
          >
            Keep
          </button>
          <button
            type="button"
            className="z-btn z-btn--danger z-btn--lg z-btn--block"
            onClick={() => removing && void removeFriend(removing)}
          >
            Remove
          </button>
        </div>
      </Sheet>
    </Sheet>
  );
}

/** Find someone by their exact username; only their display name comes back to confirm. */
function UsernameAdd({
  draft,
  onAdd,
}: {
  draft: Draft;
  onAdd: (p: { name: string; username: string }) => void;
}) {
  const [value, setValue] = useState('');
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'looking' }
    | { kind: 'found'; name: string; username: string }
    | { kind: 'missing' | 'self' | 'error' }
  >({ kind: 'idle' });
  const u = value.trim().replace(/^@/, '').toLowerCase();
  const valid = /^[a-z0-9]{5,20}$/.test(u);
  const already = draft.people.some((p) => p.username === u);

  useEffect(() => {
    if (!valid) {
      setState({ kind: 'idle' });
      return;
    }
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
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [u, valid]);

  return (
    <form
      className="z-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (state.kind === 'found' && !already)
          onAdd({ name: cutName(state.name), username: state.username });
      }}
    >
      <label className="z-field" htmlFor="add-username">
        Their Zeno username
        <span className="at-input">
          <span aria-hidden="true">@</span>
          <input
            id="add-username"
            className="z-input"
            value={value}
            maxLength={21}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            placeholder="username"
            onChange={(e) => setValue(e.target.value.replace(/[^a-zA-Z0-9@]/g, ''))}
          />
        </span>
      </label>
      <div aria-live="polite">
        {state.kind === 'looking' && (
          <p className="z-muted small">
            <span className="z-spinner z-spinner--sm" aria-hidden="true" /> Looking…
          </p>
        )}
        {state.kind === 'found' && (
          <div className="found-card">
            <Avatar name={state.name} colourIndex={nextColour(draft)} size={44} />
            <span className="friend-text">
              <strong>{state.name}</strong>
              <span>
                @{state.username} · {already ? 'already on this bill' : 'gets a request to accept'}
              </span>
            </span>
          </div>
        )}
        {state.kind === 'missing' && <p className="z-note small">No one has the username @{u}.</p>}
        {state.kind === 'self' && <p className="z-note small">That’s you. You’re already on this bill.</p>}
        {state.kind === 'error' && (
          <p className="z-note z-note--warn small">Couldn’t look that up just now. Try again.</p>
        )}
      </div>
      <p className="info-box">
        When they accept, the bill appears in their history with their share. Until then they only see the
        request.
      </p>
      <button className="z-btn z-btn--block z-btn--lg" disabled={state.kind !== 'found' || already}>
        {state.kind === 'found' ? `Add ${state.name.split(' ')[0]}` : 'Add'}
      </button>
    </form>
  );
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
          Name on the bill <span className="z-muted small">· up to {NAME_MAX} characters</span>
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
            <label key={c} className="swatch" style={{ background: personColourVar(c) }}>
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
              {person.colourIndex === c && <Icon name="check" size={16} />}
            </label>
          ))}
        </fieldset>
        {person.email && <p className="z-muted small">Invite goes to {person.email} when you save.</p>}
        {person.friendId && <p className="z-muted small">Zeno friend · they get a request when you save.</p>}
        {person.username && (
          <p className="z-muted small">@{person.username} · they get a request when you save.</p>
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
          {draft.payerIndex === i ? 'Paid the bill ✓' : `${person.isOwner ? 'I' : person.name} paid the bill`}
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
                {person.linked ? ', and the bill leaves their History when you save' : ''}.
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

function removePerson(d: Draft, i: number): Draft {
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
