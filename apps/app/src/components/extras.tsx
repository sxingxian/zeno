import {
  formatMoney,
  isPersonalDiscount,
  treatPayers,
  type Adjustment,
  type Credit,
  type ShareExtra,
  type Treat,
} from '@zeno/core';
import { useEffect, useState, type CSSProperties } from 'react';
import { listNames } from '../lib/extras';
import { Icon } from './Icon';
import { colourVar } from './people';
import { Avatar, Sheet } from './ui';

/** Someone on the bill, by their place on it. */
export interface ExtraPerson {
  /** "You" for yourself. */
  name: string;
  /** The name their initial comes from, when `name` is "You". */
  face?: string;
  colourIndex: number;
  isPayer: boolean;
  avatarUrl?: string | null;
}
/** One person's share for a choice being tried out. */
export interface Tried {
  cents: number;
  extras: ShareExtra[];
  /** The share as it's shown elsewhere (converted when the bill is). */
  text: string;
}

const mid = (name: string) => (name === 'You' ? 'you' : name);
const whose = (name: string) => (name === 'You' ? 'yours' : `${name}’s`);
/** "voucher" when it is one, otherwise "discount". */
export const discountNoun = (label: string) =>
  /vouche?r|vchr|coupon|gift\s?card/i.test(label) ? 'voucher' : 'discount';

function PersonToggle({ person, on, onClick }: { person: ExtraPerson; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="pick-pill"
      aria-pressed={on}
      style={{ '--who': colourVar(person.colourIndex) } as CSSProperties}
      onClick={onClick}
    >
      <Avatar
        name={person.face ?? person.name}
        colourIndex={person.colourIndex}
        size={34}
        src={person.avatarUrl}
      />
      {person.name}
    </button>
  );
}

/** What everyone pays with this choice. */
function TriedList({ people, rows }: { people: ExtraPerson[]; rows: { text: string; sub: string }[] }) {
  return (
    <ul className="plain-list tried" aria-live="polite">
      {people.map((p, i) => (
        <li key={i}>
          <Avatar name={p.face ?? p.name} colourIndex={p.colourIndex} size={42} src={p.avatarUrl} />
          <span className="owe-text">
            <strong className="owe-name">{p.name}</strong>
            <span className="z-muted small">{rows[i]?.sub}</span>
          </span>
          <span className="amt strong">{rows[i]?.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** F2: who is being treated, and who shares their cost. */
export function TreatSheet({
  open,
  onClose,
  people,
  value,
  currency,
  shares,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  people: ExtraPerson[];
  value: Treat | null;
  currency: string;
  shares: (t: Treat | null) => Tried[];
  onSave: (t: Treat | null) => void;
}) {
  const [who, setWho] = useState<number[]>([]);
  const [left, setLeft] = useState<number[]>([]);
  useEffect(() => {
    if (!open) return;
    setWho(value?.who ?? []);
    const by = value ? treatPayers(value, people.length) : [];
    setLeft(value ? people.map((_, i) => i).filter((i) => !value.who.includes(i) && !by.includes(i)) : []);
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open)
    return (
      <Sheet open={false} onClose={onClose} title="Who’s being treated?">
        <span />
      </Sheet>
    );
  const rest = people.map((_, i) => i).filter((i) => !who.includes(i));
  const chosen = rest.filter((i) => !left.includes(i));
  const by = chosen.length ? chosen : rest;
  const treat: Treat | null = who.length ? { who, ...(by.length < rest.length ? { by } : {}) } : null;
  const tried = shares(treat);
  const names = who.length > 1 ? 'them' : mid(people[who[0] ?? 0]?.name ?? '');
  return (
    <Sheet open onClose={onClose} title="Who’s being treated?">
      <div role="group" aria-label="Who is being treated" className="pill-row">
        {people.map((p, i) => (
          <PersonToggle
            key={i}
            person={p}
            on={who.includes(i)}
            onClick={() => {
              const next = who.includes(i) ? who.filter((x) => x !== i) : [...who, i].sort((a, b) => a - b);
              // Somebody has to pay.
              if (next.length < people.length) setWho(next);
            }}
          />
        ))}
      </div>
      {who.length > 0 && (
        <>
          <div>
            <h3 className="sheet-label">Who shares the cost?</h3>
            {rest.length > 1 && (
              <p className="z-muted small">Tap to leave someone out. It’s split equally.</p>
            )}
          </div>
          <div role="group" aria-label="Who shares the cost" className="pill-row">
            {rest.map((i) => (
              <PersonToggle
                key={i}
                person={people[i]!}
                on={by.includes(i)}
                onClick={() => {
                  const next = by.includes(i) ? by.filter((x) => x !== i) : [...by, i];
                  if (next.length) setLeft(rest.filter((x) => !next.includes(x)));
                }}
              />
            ))}
          </div>
        </>
      )}
      <h3 className="sheet-label">What everyone pays</h3>
      <TriedList
        people={people}
        rows={tried.map((t, i) => {
          const pays = t.extras.find((e) => e.kind === 'treating');
          return {
            text: t.text,
            sub: who.includes(i)
              ? 'Treated, nothing to pay'
              : pays
                ? `Includes ${formatMoney(pays.cents, currency)} for ${names}`
                : people[i]!.name === 'You'
                  ? 'Just your own'
                  : 'Just their own',
          };
        })}
      />
      <button
        type="button"
        className="z-btn z-btn--block"
        disabled={!treat && !value}
        onClick={() => onSave(treat)}
      >
        {treat ? 'Save' : value ? 'Nobody is treated' : 'Pick who is treated'}
      </button>
      <p className="z-muted small center">The picture shows who was treated, without their prices.</p>
    </Sheet>
  );
}

/** G2 and G3: whose discount it was, and what to do when it's worth more than their share. */
export function WhoseSheet({
  adj,
  atRest = false,
  onClose,
  people,
  currency,
  shares,
  complete,
  onSave,
}: {
  /** The discount being asked about; null when closed. */
  adj: Adjustment | Pick<Adjustment, 'label' | 'amountCents' | 'credit' | 'kind'> | null;
  /** Straight to "what about the rest?". */
  atRest?: boolean;
  onClose: () => void;
  people: ExtraPerson[];
  currency: string;
  shares: (c: Credit | null) => Tried[];
  /** Every item has someone, so shares are final and the rest is known. */
  complete: boolean;
  onSave: (c: Credit | null) => void;
}) {
  const [to, setTo] = useState<number | null>(null);
  const [rest, setRest] = useState<'back' | number[]>('back');
  const [step, setStep] = useState<'who' | 'rest'>('who');
  useEffect(() => {
    if (!adj) return;
    setTo(adj.credit?.to ?? null);
    setRest(adj.credit?.rest ?? 'back');
    setStep(atRest && adj.credit ? 'rest' : 'who');
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adj == null]);
  if (!adj)
    return (
      <Sheet open={false} onClose={onClose} title="Whose voucher was it?">
        <span />
      </Sheet>
    );
  const noun = discountNoun(adj.label);
  const money = (c: number) => formatMoney(c, currency);
  const amount = money(Math.abs(adj.amountCents));

  if (step === 'rest' && to != null) {
    const owner = people[to]!;
    const back = shares({ to, rest: 'back' })[to]!;
    const over = Math.max(0, -back.cents);
    const value = back.extras.find((e) => e.kind === 'voucher')?.cents ?? 0;
    const others = people.map((_, i) => i).filter((i) => i !== to);
    const list = rest === 'back' ? others : rest;
    const tried = shares({ to, rest });
    return (
      <Sheet open onClose={onClose} title={`${money(over)} of the ${noun} is left`}>
        <p className="sheet-text z-muted">
          {owner.name === 'You' ? 'Your' : `${owner.name}’s`} {noun} saved {money(-value)}, and{' '}
          {owner.name === 'You' ? 'you' : 'their share'} {owner.name === 'You' ? 'had' : 'was'}{' '}
          {money(back.cents - value)}. What about the rest?
        </p>
        <div role="radiogroup" aria-label="What to do with the rest" className="opts">
          <button
            type="button"
            role="radio"
            className="opt"
            aria-checked={rest === 'back'}
            onClick={() => setRest('back')}
          >
            <span>
              <strong>{owner.isPayer ? `It’s ${whose(owner.name)}` : `Pay ${mid(owner.name)} back`}</strong>
              <small>
                {owner.isPayer
                  ? 'Everyone else pays their full share.'
                  : `${owner.name} ${owner.name === 'You' ? 'get' : 'gets'} ${money(over)}. Everyone else pays their full share.`}
              </small>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            className="opt"
            aria-checked={rest !== 'back'}
            onClick={() => setRest(list)}
          >
            <span>
              <strong>Share it with others</strong>
              <small>Pick who pays a little less.</small>
            </span>
          </button>
        </div>
        {rest !== 'back' && (
          <>
            <h3 className="sheet-label">Who shares it?</h3>
            <div role="group" aria-label="Who shares the rest" className="pill-row">
              {others.map((i) => (
                <PersonToggle
                  key={i}
                  person={people[i]!}
                  on={rest.includes(i)}
                  onClick={() => {
                    const next = rest.includes(i)
                      ? rest.filter((x) => x !== i)
                      : [...rest, i].sort((a, b) => a - b);
                    if (next.length) setRest(next);
                  }}
                />
              ))}
            </div>
          </>
        )}
        <TriedList
          people={people}
          rows={tried.map((t, i) => {
            const cut = t.extras.find((e) => e.kind === 'rest');
            return {
              text: t.text,
              sub:
                i === to
                  ? t.cents < 0
                    ? owner.isPayer
                      ? `Kept from the ${noun}`
                      : `Gets this back from ${mid(people.find((p) => p.isPayer)?.name ?? 'the payer')}`
                    : `Covered by the ${noun}`
                  : cut
                    ? `${money(t.cents - cut.cents)} less ${money(-cut.cents)}`
                    : 'Full share',
            };
          })}
        />
        <button type="button" className="z-btn z-btn--block" onClick={() => onSave({ to, rest })}>
          Save
        </button>
      </Sheet>
    );
  }

  const tried = shares(
    to == null ? null : { to, ...(adj.credit?.to === to ? { rest: adj.credit.rest } : {}) },
  );
  return (
    <Sheet open onClose={onClose} title={`Whose ${amount} ${noun} was it?`}>
      <div role="radiogroup" aria-label={`Whose ${noun}`} className="pill-row">
        <button
          type="button"
          role="radio"
          className="pick-pill is-plain"
          aria-checked={to == null}
          onClick={() => setTo(null)}
        >
          Everyone
        </button>
        {people.map((p, i) => (
          <button
            key={i}
            type="button"
            role="radio"
            className="pick-pill"
            aria-checked={to === i}
            style={{ '--who': colourVar(p.colourIndex) } as CSSProperties}
            onClick={() => setTo(i)}
          >
            <Avatar name={p.face ?? p.name} colourIndex={p.colourIndex} size={34} src={p.avatarUrl} />
            {p.name}
          </button>
        ))}
      </div>
      <h3 className="sheet-label">{complete ? 'What everyone pays' : 'What everyone pays so far'}</h3>
      <TriedList
        people={people}
        rows={tried.map((t) => {
          const v = t.extras.find((e) => e.kind === 'voucher');
          return {
            text: t.text,
            sub: v
              ? `${money(t.cents - v.cents)} less ${money(-v.cents)}`
              : to == null
                ? `With a part of the ${noun}`
                : 'Full share',
          };
        })}
      />
      <button
        type="button"
        className="z-btn z-btn--block"
        onClick={() => {
          if (to == null) return onSave(null);
          const rested = adj.credit?.to === to ? adj.credit.rest : undefined;
          if (complete && !rested && shares({ to, rest: 'back' })[to]!.cents < 0) setStep('rest');
          else onSave({ to, ...(rested ? { rest: rested } : {}) });
        }}
      >
        Save
      </button>
      <p className="z-muted small center">You can change this until the bill is saved.</p>
    </Sheet>
  );
}

/** G1: Zeno asks whose voucher or card discount it was. */
export function WhoseCard({
  adj,
  currency,
  onEveryone,
  onOne,
}: {
  adj: Pick<Adjustment, 'label' | 'amountCents'>;
  currency: string;
  onEveryone: () => void;
  onOne: () => void;
}) {
  return (
    <section className="boxed ask-card" aria-label="Whose discount was it?">
      <h3>
        Whose {formatMoney(Math.abs(adj.amountCents), currency)} {discountNoun(adj.label)} was it?
      </h3>
      <div className="two-col">
        <button type="button" className="pill-btn" onClick={onEveryone}>
          Everyone’s
        </button>
        <button type="button" className="pill-btn" onClick={onOne}>
          One person’s
        </button>
      </div>
    </section>
  );
}

/** A row that opens one of the sheets above: "Is it someone's treat?", "Voucher: Priya's". */
export function ExtraRow({
  icon,
  title,
  sub,
  onClick,
}: {
  icon: 'gift' | 'tag';
  title: string;
  sub?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="tile extra-row" onClick={onClick}>
      <Icon name={icon} size={20} />
      <span className="tile-text">
        <strong>{title}</strong>
        {sub && <span>{sub}</span>}
      </span>
      <span className="chev-r">
        <Icon name="back" size={16} stroke={2} />
      </span>
    </button>
  );
}

/** "You’re treating Mei", "Arif and Priya are treating Mei". */
export function treatText(t: Treat, people: ExtraPerson[]): { title: string; sub: string } {
  const by = treatPayers(t, people.length);
  const who = listNames(t.who.map((i) => mid(people[i]?.name ?? '')));
  const all = by.length === people.length - t.who.length;
  return {
    title: `Treating ${who}`,
    sub:
      by.length === 1
        ? `On ${mid(people[by[0]!]?.name ?? '')}`
        : all
          ? 'Everyone else shares the cost'
          : `${listNames(by.map((i) => people[i]?.name ?? ''))} share the cost`,
  };
}

export function creditText(adj: Pick<Adjustment, 'label' | 'credit'>, people: ExtraPerson[]): string {
  const name = people[adj.credit?.to ?? -1]?.name;
  const noun = discountNoun(adj.label);
  return name ? `The ${noun} was ${whose(name)}` : `The ${noun} is shared by everyone`;
}

/** Discounts that count, with their place among the charges. */
export function countedDiscounts<A extends Adjustment>(list: readonly A[], counted: (a: A) => boolean) {
  return list
    .map((a, index) => ({ a, index }))
    .filter(({ a }) => a.kind === 'discount' && a.amountCents < 0 && counted(a));
}

/** Should Zeno ask? A voucher or card discount nobody has answered for, or "one person's" not chosen yet. */
export function needsAsking(
  a: Pick<Adjustment, 'kind' | 'label' | 'amountCents' | 'credit'>,
  answer: 'everyone' | 'one' | undefined,
): boolean {
  if (a.credit) return false;
  return answer === 'one' || (answer === undefined && isPersonalDiscount(a));
}
