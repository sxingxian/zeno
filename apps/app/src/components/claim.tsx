import { fitsIn, formatAmount, formatMoney, openPortion, portionLabel, type Portion } from '@zeno/core';
import { personColourVar } from '@zeno/tokens';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import encodeQR from 'qr';
import { Icon } from './Icon';
import { Faces, tintOf } from './people';
import { Avatar, Sheet } from './ui';
import { extraLabel } from '../lib/extras';
import { discountNoun } from './extras';
import {
  isTreated,
  linkTotals,
  openChat,
  owedText,
  PAY_LINE_MAX,
  readPayLine,
  reminderText,
  savePayLine,
  type LinkShare,
  type LinkView,
  type PickMode,
} from '../lib/links';

/** A QR code drawn as one SVG path. It opens a bill; it can't take a payment. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { path, size } = useMemo(() => {
    const rows = encodeQR(text, 'raw', { ecc: 'medium', border: 1 });
    let d = '';
    rows.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path: d, size: rows.length };
  }, [text]);
  return (
    <svg
      className="qr"
      role="img"
      aria-label={label}
      viewBox={`-2 -2 ${size + 4} ${size + 4}`}
      shapeRendering="crispEdges"
    >
      <path d={path} />
    </svg>
  );
}

function others(v: LinkView, item: number, me: string) {
  return v.picks
    .filter((k) => k.item === item && k.person !== me)
    .map((k) => ({ ...k, name: v.people.find((p) => p.id === k.person)?.name ?? '' }));
}

/** What's left of an item for one person, whatever they have now. */
function leftFor(v: LinkView, item: number, me: string): Portion | null {
  return openPortion(others(v, item, me).map((k) => k.portion));
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The receipt as a list to tap. Used by friends for themselves, and by the
 * payer for their own items or for someone without a phone to hand.
 */
export function ClaimList({
  view,
  personId,
  onPick,
}: {
  view: LinkView;
  personId: string;
  onPick: (item: number, p: PickMode) => void;
}) {
  const [sizing, setSizing] = useState<number | null>(null);
  const cur = view.receipt.currency;
  const mineCents = new Map<number, number>();
  const totals = useMemo(() => linkTotals(view), [view]);
  const me = totals.shares.find((s) => s.person.id === personId);
  const colour = personColourVar(me?.person.colourIndex ?? 0);
  const pale = tintOf(me?.person.colourIndex ?? 0);
  view.picks.filter((k) => k.person === personId).forEach((k) => mineCents.set(k.item, 0));
  {
    // Lines come in item order, one per item this person has.
    const items = [...mineCents.keys()].sort((a, b) => a - b);
    me?.lines.forEach((l, i) => items[i] != null && mineCents.set(items[i]!, l.cents));
  }

  return (
    <>
      <ul className="plain-list claim-list">
        {view.receipt.items.map((it, i) => {
          const mine = view.picks.find((k) => k.item === i && k.person === personId);
          const rest = others(view, i, personId);
          const left = leftFor(view, i, personId);
          const gone = !mine && !left && !rest.some((k) => !k.portion);
          const counted = it.qty > 1 && (!mine || (mine.portion != null && it.qty % mine.portion.den === 0));
          const count =
            mine?.portion && it.qty % mine.portion.den === 0
              ? (mine.portion.num * it.qty) / mine.portion.den
              : 0;
          const names = [...new Set(rest.map((k) => k.name))];
          const spare = mine ? openPortion([...rest.map((k) => k.portion), mine.portion]) : left;
          const spareText = spare && (spare.num < spare.den || mine) ? `${portionLabel(spare, it.qty)}` : '';
          const allEqual = rest.every((k) => !k.portion) && !mine?.portion;
          const money = formatMoney(mineCents.get(i) ?? 0, cur);
          const note = mine
            ? rest.length === 0 && !mine.portion
              ? 'Just you'
              : allEqual
                ? `Shared by ${rest.length + 1}, ${money} each`
                : `${money}${spare ? `, ${counted ? `${spareText.replace(/ of \d+$/, '')} left` : `${spareText} still open`}` : rest.length ? `, with ${names.length > 2 ? `${names.length} others` : names.join(' and ')}` : ''}`
            : gone
              ? `All taken by ${names.length > 2 ? `${names.length} people` : names.join(' and ')}`
              : rest.length === 0
                ? 'No one yet'
                : rest.length > 1 && !rest.some((k) => k.portion)
                  ? `Shared by ${rest.length}, tap to join`
                  : rest.some((k) => k.portion) && spare
                    ? `${names.length > 2 ? `${names.length} people` : names.join(' and ')} had some, ${spareText.replace(/ of \d+$/, '')} left`
                    : `${names.join(' and ')}, tap to share`;
          const chip = mine
            ? mine.portion
              ? cap(portionLabel(mine.portion, it.qty))
              : rest.length
                ? 'Equal'
                : 'All'
            : null;
          const unit: Portion = { num: 1, den: it.qty };
          const canMore = left != null && fitsIn({ num: count + 1, den: it.qty }, left);
          const setCount = (n: number) =>
            onPick(i, n <= 0 ? { mode: 'none' } : { mode: 'part', num: n * unit.num, den: unit.den });
          return (
            <li
              key={i}
              className={`claim-row${mine ? ' is-mine' : ''}${gone ? ' is-gone' : ''}`}
              style={{ '--who': colour, '--who-pale': pale } as CSSProperties}
            >
              {counted ? (
                <button
                  type="button"
                  className="claim-tap"
                  onClick={() => setSizing(i)}
                  disabled={gone}
                  aria-label={`${it.qty} ${it.name}. ${note}. Choose how much`}
                >
                  <span className="claim-text">
                    <span className="claim-name">
                      {it.qty}× {it.name}
                    </span>
                    <span className="claim-note">{it.printed ? `${it.printed}, ${note}` : note}</span>
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  className="claim-tap"
                  aria-pressed={!!mine}
                  disabled={gone}
                  onClick={() => onPick(i, { mode: mine ? 'none' : 'equal' })}
                >
                  <span className={`claim-tick${mine ? ' is-on' : ''}`} aria-hidden="true">
                    {mine && <Icon name="check" size={17} stroke={2.6} />}
                  </span>
                  <span className="claim-text">
                    <span className="claim-name">
                      {it.qty > 1 ? `${it.qty}× ` : ''}
                      {it.name}
                    </span>
                    <span className="claim-note">{it.printed ? `${it.printed}, ${note}` : note}</span>
                  </span>
                </button>
              )}
              {counted && !gone ? (
                <span className="claim-count">
                  <button
                    type="button"
                    aria-label={`One ${it.name} less`}
                    disabled={count === 0}
                    onClick={() => setCount(count - 1)}
                  >
                    −
                  </button>
                  <span aria-live="polite">{count}</span>
                  <button
                    type="button"
                    aria-label={`One ${it.name} more`}
                    disabled={!canMore}
                    onClick={() => setCount(count + 1)}
                  >
                    +
                  </button>
                </span>
              ) : (
                chip && (
                  <button
                    type="button"
                    className="claim-chip"
                    aria-label={`You had: ${chip}. Change how much of the ${it.name}`}
                    onClick={() => setSizing(i)}
                  >
                    {chip}
                  </button>
                )
              )}
              <Faces
                people={view.people.filter((p) => view.picks.some((k) => k.item === i && k.person === p.id))}
              />
              <span className="claim-price amt">{formatAmount(it.totalCents, cur)}</span>
            </li>
          );
        })}
      </ul>
      <PortionSheet
        view={view}
        item={sizing}
        personId={personId}
        onClose={() => setSizing(null)}
        onSave={(p) => {
          if (sizing != null) onPick(sizing, p);
          setSizing(null);
        }}
      />
    </>
  );
}

const PARTS: [Portion, string][] = [
  [{ num: 1, den: 1 }, 'All of it'],
  [{ num: 1, den: 2 }, 'Half'],
  [{ num: 1, den: 3 }, 'A third'],
  [{ num: 1, den: 4 }, 'A quarter'],
];

function PortionSheet({
  view,
  item,
  personId,
  onClose,
  onSave,
}: {
  view: LinkView;
  item: number | null;
  personId: string;
  onClose: () => void;
  onSave: (p: PickMode) => void;
}) {
  const it = item != null ? view.receipt.items[item] : undefined;
  const mine = view.picks.find((k) => k.item === item && k.person === personId);
  const [value, setValue] = useState('equal');
  const key = (p: Portion) => `${p.num}/${p.den}`;
  useEffect(() => {
    if (item == null) return;
    const k = view.picks.find((x) => x.item === item && x.person === personId);
    setValue(k?.portion ? key(k.portion) : 'equal');
    // Only when it opens: a friend's tap meanwhile must not move your choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);
  if (!it || item == null)
    return (
      <Sheet open={false} onClose={onClose} title="How much was yours?">
        <span />
      </Sheet>
    );
  const cur = view.receipt.currency;
  const rest = others(view, item, personId);
  const left = leftFor(view, item, personId);
  const someShare = rest.some((k) => !k.portion);
  const options: { id: string; label: string; cents: number; part: Portion }[] =
    it.qty > 1 && it.qty <= 8
      ? Array.from({ length: it.qty }, (_, n) => ({ num: n + 1, den: it.qty })).map((p) => ({
          id: key(p),
          label: p.num === p.den ? `All ${it.qty}` : `${p.num} of ${it.qty}`,
          cents: Math.round((it.totalCents * p.num) / p.den),
          part: p,
        }))
      : PARTS.map(([p, label]) => ({
          id: key(p),
          label,
          cents: Math.round((it.totalCents * p.num) / p.den),
          part: p,
        }));
  // A part picked elsewhere (by the payer) that isn't one of the usual ones.
  if (mine?.portion && !options.some((o) => o.id === key(mine.portion!)))
    options.push({
      id: key(mine.portion),
      label: cap(portionLabel(mine.portion, it.qty)),
      cents: Math.round((it.totalCents * mine.portion.num) / mine.portion.den),
      part: mine.portion,
    });
  // Fits what others left; and if someone is sharing the rest, some rest has to remain.
  const fits = (p: Portion) =>
    someShare
      ? p.num < p.den && (openPortion([...rest.map((k) => k.portion).filter(Boolean), p]) ?? null) != null
      : fitsIn(p, left);
  const equalOk = someShare || left != null;
  const chosen = options.find((o) => o.id === value);
  const ok = chosen ? fits(chosen.part) : equalOk;
  const after = chosen ? openPortion([...rest.map((k) => k.portion), chosen.part]) : null;
  const note = !chosen
    ? 'Your part gets smaller as more people tap it.'
    : !ok
      ? 'Someone else has taken too much of it for that.'
      : after
        ? `${cap(portionLabel(after, it.qty))} stays open for someone else.`
        : someShare
          ? 'The others share the rest equally.'
          : 'Nothing left for anyone else to tap.';
  return (
    <Sheet open onClose={onClose} title={`How much of the ${it.name} was yours?`}>
      <div role="radiogroup" aria-label="Your part" className="part-options">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={value === o.id}
            disabled={!fits(o.part)}
            onClick={() => setValue(o.id)}
          >
            <span>{o.label}</span>
            <span className="amt">{formatAmount(o.cents, cur)}</span>
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={value === 'equal'}
          disabled={!equalOk}
          onClick={() => setValue('equal')}
        >
          <span>Share equally with whoever taps it</span>
        </button>
      </div>
      <p className="z-muted small" aria-live="polite">
        {note}
      </p>
      <button
        type="button"
        className="z-btn z-btn--block z-btn--lg"
        disabled={!ok}
        onClick={() => onSave(chosen ? { mode: 'part', ...chosen.part } : { mode: 'equal' })}
      >
        Save
      </button>
      {mine && (
        <button
          type="button"
          className="z-btn z-btn--block z-btn--quiet"
          onClick={() => onSave({ mode: 'none' })}
        >
          I didn’t have this
        </button>
      )}
    </Sheet>
  );
}

/** One person's share as a small receipt: their items, each charge, a voucher or a treat, the total. */
export function ShareReceipt({ view, share }: { view: LinkView; share: LinkShare }) {
  const cur = view.receipt.currency;
  // Someone being treated sees what they had, not what it cost.
  const treated = isTreated(share);
  const extra = share.extras.reduce((n, e) => n + e.cents, 0);
  const label = (e: LinkShare['extras'][number]) =>
    e.kind === 'voucher'
      ? `Your ${discountNoun(view.receipt.adjustments[e.adjustment ?? -1]?.label ?? '')}`
      : extraLabel(
          e,
          (i) => view.people[i]?.name ?? '',
          (i) => view.receipt.adjustments[i]?.label ?? 'Voucher',
        );
  return (
    <article className="z-paper share-receipt" aria-label={`${share.person.name}’s share`}>
      <p className="share-receipt-head">
        <span>{view.receipt.merchant ?? 'Receipt'}</span>
        {view.receipt.date && (
          <span>
            {new Date(`${view.receipt.date}T00:00:00`).toLocaleDateString('en-SG', {
              day: 'numeric',
              month: 'short',
            })}
          </span>
        )}
      </p>
      <ul className="plain-list">
        {view.splitMode === 'even' ? (
          <li>
            <span>
              {extra ? 'Equal share' : `Equal share of ${formatMoney(view.receipt.totalCents, cur)}`}
            </span>
            <span>{treated ? '' : formatAmount(share.cents - extra, cur)}</span>
          </li>
        ) : (
          share.lines.map((l, i) => (
            <li key={i}>
              <span>
                {l.name || 'Item'}
                {l.portion && l.portion.num < l.portion.den
                  ? `, ${portionLabel(l.portion, l.qty)}`
                  : !l.portion && l.sharedBy > 1
                    ? `, 1 of ${l.sharedBy}`
                    : ''}
              </span>
              <span>{treated ? '' : formatAmount(l.cents, cur)}</span>
            </li>
          ))
        )}
      </ul>
      {!treated && share.fees.length + share.extras.length > 0 && (
        <ul className="plain-list share-receipt-fees">
          {share.fees.map((f, i) => (
            <li key={i}>
              <span>{f.label}</span>
              <span>{formatAmount(f.amountCents, cur)}</span>
            </li>
          ))}
          {share.extras.map((e, i) => (
            <li key={`x${i}`} className={e.cents < 0 ? 'good-ink' : undefined}>
              <span>{label(e)}</span>
              <span>{formatAmount(e.cents, cur)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="share-receipt-total">
        <span>{treated ? 'To pay' : share.cents < 0 ? 'To get back' : share.person.isYou ? 'Your share' : 'Share'}</span>
        <span>{treated ? 'Nothing' : owedText(view, share)}</span>
      </p>
      {view.receipt.fx && share.fxCents != null && !treated && (
        <p className="share-receipt-fx">{formatMoney(share.cents, cur)} on the receipt</p>
      )}
    </article>
  );
}

/** "PayNow me at…": kept on this phone, added only to messages the person sends. */
export function PayLine({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <section className="z-card pay-line">
      <label className="z-field" htmlFor="pay-line">
        <span className="strong">
          How to pay you <span className="z-muted">(optional)</span>
        </span>
        <input
          id="pay-line"
          className="z-input"
          type="text"
          autoComplete="off"
          maxLength={PAY_LINE_MAX}
          placeholder="e.g. PayNow me at my mobile number"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            savePayLine(e.target.value);
          }}
        />
      </label>
      <p className="z-muted small">Stays on this device. Added only to messages you send.</p>
    </section>
  );
}

export interface Reminder {
  name: string;
  merchant: string | null;
  /** Several bills in one message. */
  bills?: string[];
  /** Bills of theirs, where your share is taken off. */
  less?: string[];
  amount: string;
  url?: string | null;
}

/** A ready-made message. The payer sends it from their own WhatsApp or Telegram. */
export function RemindSheet({ to, onClose }: { to: Reminder | null; onClose: () => void }) {
  const [pay, setPay] = useState('');
  const [include, setInclude] = useState(true);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!to) return;
    setPay(readPayLine());
    setInclude(true);
    setCopied(false);
  }, [to]);
  if (!to)
    return (
      <Sheet open={false} onClose={onClose} title="Remind">
        <span />
      </Sheet>
    );
  const text = (url?: string) => reminderText({ ...to, url, payLine: include ? pay : '' });
  return (
    <Sheet open onClose={onClose} title={`Remind ${to.name}`}>
      <p className="msg-bubble">{text(to.url ?? undefined)}</p>
      {pay && (
        <label className="check-row">
          <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
          Include how to pay me
        </label>
      )}
      <button
        type="button"
        className="z-btn z-btn--block z-btn--lg"
        onClick={() => openChat('whatsapp', text, to.url)}
      >
        <Icon name="chat" /> Send on WhatsApp
      </button>
      <div className="two-col">
        <button
          type="button"
          className="z-btn z-btn--ghost"
          onClick={() => openChat('telegram', text, to.url)}
        >
          Telegram
        </button>
        <button
          type="button"
          className="z-btn z-btn--ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text(to.url ?? undefined));
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? 'Copied' : 'Copy text'}
        </button>
      </div>
      <p className="z-muted small center">You press send. Zeno never messages your friends by itself.</p>
    </Sheet>
  );
}

/** "Mei says it's paid": only the payer can tick it off. */
export function SaidPaidCard({
  name,
  colourIndex,
  amount,
  onYes,
  onNo,
}: {
  name: string;
  colourIndex: number;
  amount: string;
  onYes: () => void;
  onNo: () => void;
}) {
  return (
    <section className="boxed said-paid" aria-label={`${name} says it’s paid`}>
      <div className="z-row">
        <Avatar name={name} colourIndex={colourIndex} size={38} />
        <span className="owe-text">
          <strong className="owe-name">{name} says it’s paid</strong>
          <span className="z-muted small">Check your bank first.</span>
        </span>
        <span className="owe-amt amt">{amount}</span>
      </div>
      <div className="two-col">
        <button type="button" className="z-btn z-btn--ghost" onClick={onNo}>
          Not yet
        </button>
        <button type="button" className="z-btn" onClick={onYes}>
          Yes, got it
        </button>
      </div>
    </section>
  );
}
