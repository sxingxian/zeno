import { formatMoney } from '@zeno/core';
import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, FlowHeader, Sheet, initialOf, tintVar } from '../components/ui';
import { api } from '../lib/clients';
import { computeShares, useDraft, type Draft } from '../lib/draft';
import { useMyAvatar, useSession } from '../lib/session';
import type { Friend, Person } from '../lib/types';
import { useReceiptTax } from '../lib/tax';
import { formatRate } from '@zeno/core';

const MAX_PEOPLE = 30;

export function Split() {
  const { draft, update } = useDraft();
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const result = useMemo(() => (draft ? computeShares(draft) : null), [draft]);
  const tax = useReceiptTax(draft?.receipt.currency).name;
  if (!draft || !result) return <Navigate to="/scan" replace />;

  const cur = draft.receipt.currency;
  const { shares, unassigned, fx } = result;
  // Each person's share in the currency the group settles in.
  const owed = (sh: (typeof shares)[number]) =>
    fx && sh.convertedCents != null ? formatMoney(sh.convertedCents, fx.to) : formatMoney(sh.shareCents, cur);
  const unassignedCents = unassigned.reduce((s, i) => s + (draft.receipt.items[i]?.totalCents ?? 0), 0);
  const ready = draft.mode === 'even' || unassigned.length === 0;

  function toggle(item: number, person: number) {
    update((d) => {
      const allocations = d.allocations.map((a) => [...a]);
      while (allocations.length < d.receipt.items.length) allocations.push([]);
      const who = allocations[item]!;
      const at = who.indexOf(person);
      if (at >= 0) who.splice(at, 1);
      else who.push(person);
      who.sort((a, b) => a - b);
      return { ...d, allocations };
    });
  }

  function everyone(item: number) {
    update((d) => {
      const allocations = d.allocations.map((a) => [...a]);
      allocations[item] = d.people.map((_, i) => i);
      return { ...d, allocations };
    });
  }

  return (
    <div className="screen">
      <FlowHeader
        title={draft.mode === 'even' ? 'Split evenly' : 'Who had what?'}
        step={2}
        backTo="/check"
        action={
          <button
            type="button"
            className="z-icon-btn glass even-btn"
            aria-label="Split evenly"
            aria-pressed={draft.mode === 'even'}
            onClick={() => update((d) => ({ ...d, mode: d.mode === 'even' ? 'items' : 'even' }))}
          >
            <Icon name="divide" size={20} stroke={2} />
          </button>
        }
      />
      <div className="split-top">
        <ul className="people-row" aria-label="People">
          {shares.map((s) => (
            <li key={s.index}>
              <button
                type="button"
                className="person-chip"
                style={{ background: tintVar(s.person.colourIndex) }}
                onClick={() => setEditing(s.index)}
                aria-label={`${s.person.name}, ${owed(s)}. Edit`}
              >
                <Avatar
                  name={s.person.name}
                  colourIndex={s.person.colourIndex}
                  size={30}
                  src={s.person.isOwner ? myAvatar : s.person.avatarUrl}
                />
                <span className="person-chip-text">
                  <strong>{s.person.isOwner ? 'You' : s.person.name}</strong>
                  <span>{owed(s)}</span>
                </span>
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
                return (
                  <li key={i} className={`assign-card ${who.length === 0 ? 'is-unassigned' : ''}`}>
                    <div className="z-between assign-head">
                      <span className="assign-name">
                        {it.qty > 1 ? `${it.qty}× ` : ''}
                        {it.name}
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
                            style={on ? { background: `var(--z-p${(p.colourIndex % 6) + 1})` } : undefined}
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
                          : who.length > 1
                            ? `Shared by ${who.length} · ${formatMoney(each, cur)} each`
                            : ''}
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
            <button
              type="button"
              className="z-btn z-btn--block z-btn--soft"
              onClick={() => update((d) => ({ ...d, mode: 'items' }))}
            >
              Split by item instead
            </button>
          </div>
        )}
      </main>

      <section className="totals-sheet" aria-label="Live totals">
        <span className="grabber" aria-hidden="true" />
        <ul className="plain-list totals-list">
          {shares.map((s) => (
            <li key={s.index}>
              <span
                className="dot"
                style={{ background: `var(--z-p${(s.person.colourIndex % 6) + 1})` }}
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
            ? ` · discount, service charge and ${tax} shared in proportion to each person’s items.`
            : ''}
        </p>
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          disabled={!ready}
          onClick={() => navigate('/share')}
        >
          {ready ? 'Review summary' : 'Assign every item to continue'}
        </button>
      </section>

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

function nextColour(d: Draft): number {
  const used = new Set(d.people.map((p) => p.colourIndex));
  for (let i = 0; i < 6; i++) if (!used.has(i)) return i;
  return d.people.length % 6;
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
  const [tab, setTab] = useState<'name' | 'friend'>('name');
  const [name, setName] = useState('');
  const [colour, setColour] = useState(0);
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [query, setQuery] = useState('');
  const [email, setEmail] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setEmail('');
      setPicked(new Set());
      setError(null);
      setColour(nextColour(draft));
    }
  }, [open, draft]);

  useEffect(() => {
    if (!open || !signedIn || tab !== 'friend' || friends) return;
    api
      .get<{ friends: Friend[] }>('/v1/friends')
      .then((r) => setFriends(r.friends))
      .catch(() => setFriends([]));
  }, [open, signedIn, tab, friends]);

  const onBill = new Set(draft.people.map((p) => p.friendId).filter(Boolean));
  const shown = (friends ?? []).filter(
    (f) => !onBill.has(f.id) && f.name.toLowerCase().includes(query.toLowerCase()),
  );
  const close = () => onClose();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const count = picked.size + (emailOk ? 1 : 0);

  return (
    <Sheet open={open} onClose={close} title="Add people">
      <div className="z-stack">
        {signedIn && (
          <div className="z-seg" role="tablist" aria-label="Add by">
            <button type="button" role="tab" aria-selected={tab === 'name'} onClick={() => setTab('name')}>
              Just a name
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'friend'}
              onClick={() => setTab('friend')}
            >
              Zeno friend
            </button>
          </div>
        )}

        {tab === 'name' || !signedIn ? (
          <form
            className="z-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const n = name.trim().slice(0, 40);
              if (!n) return;
              onAdd({ name: n, colourIndex: colour, isOwner: false, paid: false });
              close();
            }}
          >
            <label className="z-field" htmlFor="person-name">
              Name
              <input
                id="person-name"
                className="z-input"
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                autoComplete="off"
              />
            </label>
            <fieldset className="colour-pick">
              <legend className="z-field">Colour</legend>
              {[0, 1, 2, 3, 4, 5].map((c) => (
                <label key={c} className="swatch" style={{ background: `var(--z-p${c + 1})` }}>
                  <input
                    type="radio"
                    name="colour"
                    className="z-sr"
                    checked={colour === c}
                    onChange={() => setColour(c)}
                  />
                  <span className="z-sr">Colour {c + 1}</span>
                  {colour === c && <Icon name="check" size={16} />}
                </label>
              ))}
            </fieldset>
            <p className="info-box">
              {name.trim() || 'They'} {name.trim() ? 'is' : 'are'} saved on this bill only. Send the share
              image so they know their part.
              {signedIn ? ' If they join Zeno later, you can link them from the bill.' : ''}
            </p>
            <button className="z-btn z-btn--block z-btn--lg" disabled={!name.trim()}>
              Add {name.trim() || 'person'}
            </button>
          </form>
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
              let colour = nextColour(draft);
              const add = (p: Omit<Person, 'colourIndex' | 'isOwner' | 'paid'>) => {
                onAdd({ ...p, colourIndex: colour % 6, isOwner: false, paid: false });
                colour += 1;
              };
              for (const f of (friends ?? []).filter((f) => picked.has(f.id)))
                add({ name: f.name.slice(0, 40), friendId: f.id, avatarUrl: f.avatarUrl ?? null });
              if (em) add({ name: nameFromEmail(em), email: em });
              close();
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
                    <li key={f.id}>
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
                          colourIndex={(nextColour(draft) + k) % 6}
                          size={38}
                          src={f.avatarUrl}
                        />
                        <span className="friend-text">
                          <strong>{f.name}</strong>
                          <span>Zeno friend · gets a request when you save</span>
                        </span>
                        <span className="check-box" aria-hidden="true">
                          {on && <Icon name="check" size={16} stroke={2.4} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <label className="z-field invite-field" htmlFor="invite-email">
              Not a friend yet? Invite by email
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
              They get a request and choose to accept. Then this bill shows in their history, and on their
              computer if they’re on Plus. They see this bill’s items, who had what and the totals, never your
              other bills. We don’t say whether an email has an account.
            </p>
            <button className="z-btn z-btn--block z-btn--lg" disabled={count === 0}>
              {count === 0 ? 'Choose who to add' : `Add ${count} ${count === 1 ? 'person' : 'people'}`}
            </button>
          </form>
        )}
      </div>
    </Sheet>
  );
}

/** "daniel.lim@x.com" → "Daniel". They can be renamed from their chip. */
function nameFromEmail(email: string): string {
  const first = (email.split('@')[0] ?? '').split(/[._+-]/)[0] ?? '';
  const n = first.replace(/\d+/g, '');
  return n ? (n[0]!.toUpperCase() + n.slice(1)).slice(0, 40) : 'Guest';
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
  useEffect(() => setName(person?.name ?? ''), [person?.name, index]);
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
          const n = name.trim().slice(0, 40);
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
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={person.linked}
          />
        </label>
        {person.email && <p className="z-muted small">Invite goes to {person.email} when you save.</p>}
        {person.friendId && <p className="z-muted small">Zeno friend · they get a request when you save.</p>}
        <button
          type="button"
          className="z-btn z-btn--block z-btn--quiet"
          aria-pressed={draft.payerIndex === i}
          onClick={() => {
            onChange((d) => ({ ...d, payerIndex: i }));
            onClose();
          }}
        >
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
        {!person.isOwner && !person.linked && (
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            onClick={() => {
              onChange((d) => removePerson(d, i));
              onClose();
            }}
          >
            <Icon name="trash" size={18} /> Remove from bill
          </button>
        )}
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
    payerIndex: d.payerIndex === i ? fix(Math.max(0, owner)) : fix(d.payerIndex),
  };
}
