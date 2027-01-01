import {
  formatAmount,
  formatMoney,
  formatRate,
  includedLabel,
  isCounted,
  isIncludedCharge,
  itemPriceBeforePromo,
  itemPromosCents,
  portionLabel,
} from '@zeno/core';
import { portionsOf, type ComputedShare, type Draft } from '../lib/draft';
import { extraLabel } from '../lib/extras';
import { formatDate } from '../lib/format';
import { feesLabel, isTreatedShare, lineLabel } from '../lib/share-image';
import { useReceiptTax } from '../lib/tax';
import { Printed } from './translate';

/** Who had a dish, in words: "Everyone", "Mei", "You 1, Arif 2". */
function whoHad(d: Draft, item: number, name: (i: number) => string): string {
  const who = d.allocations[item] ?? [];
  const parts = portionsOf(d, item);
  if (d.people.length > 2 && who.length === d.people.length && Object.keys(parts).length === 0)
    return 'Everyone';
  const qty = d.receipt.items[item]?.qty ?? 1;
  return who
    .map((p) => {
      const part = parts[p];
      return part && part.num !== part.den ? `${name(p)} ${portionLabel(part, qty)}` : name(p);
    })
    .join(', ');
}

/** The whole receipt as it was saved, and who had what. */
export function ReceiptSlip({ draft, names }: { draft: Draft; names: (i: number) => string }) {
  const r = draft.receipt;
  const cur = r.currency;
  const taxLabel = useReceiptTax(cur).label;
  const money = (c: number) => formatMoney(c, cur, { symbol: false });
  const saved = itemPromosCents(r.items);
  const split = draft.mode === 'items' && draft.people.length > 1;
  return (
    <article className="slip is-flat" aria-label="Receipt">
      <div className="slip-top">
        <strong>{r.merchant ?? 'Receipt'}</strong>
        {r.date && (
          <span>
            {formatDate(r.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
            {r.time ? `, ${r.time.slice(0, 5)}` : ''}
          </span>
        )}
      </div>
      <hr />
      <ul className="plain-list">
        {r.items.map((it, i) => (
          <li key={i} className="slip-item">
            <span className="slip-qty">{it.qty}</span>
            <span className="slip-name">
              {it.name}
              <Printed name={it.printed} />
              {split && <span className="slip-sub">{whoHad(draft, i, names)}</span>}
              {!!it.discountCents && <span className="slip-sub is-good">{money(it.discountCents)} off</span>}
            </span>
            <span>{money(itemPriceBeforePromo(it))}</span>
          </li>
        ))}
      </ul>
      <hr />
      {saved > 0 && (
        <div className="slip-line is-good">
          <span>Promos</span>
          <span>{money(-saved)}</span>
        </div>
      )}
      {r.adjustments
        .filter((a) => !isIncludedCharge(a, isCounted(r, a)))
        .map((a, i) => {
          const counted = isCounted(r, a);
          return (
            <div key={i} className={`slip-line${counted ? '' : ' is-off'}`}>
              <span>
                {a.label}
                {!counted && ', not counted'}
              </span>
              <span>{counted ? money(a.amountCents) : `(${money(Math.abs(a.amountCents))})`}</span>
            </div>
          );
        })}
      <div className="slip-total">
        <span>TOTAL</span>
        <span>{formatMoney(r.totalCents, cur)}</span>
      </div>
      {/* Tax already in the prices: printed under the total, as on the receipt. */}
      {r.adjustments
        .filter((a) => isIncludedCharge(a, isCounted(r, a)))
        .map((a, i) => (
          <div key={i} className="slip-line is-small">
            <span>{includedLabel(a, { taxLabel, totalCents: r.totalCents })}</span>
            <span>{money(Math.abs(a.amountCents))}</span>
          </div>
        ))}
    </article>
  );
}

/** One person's part of a bill, line by line. */
export function MySlip({
  draft,
  share,
  amount,
  label,
}: {
  draft: Draft;
  share: ComputedShare;
  amount: string;
  label: string;
}) {
  const r = draft.receipt;
  const cur = r.currency;
  const tax = useReceiptTax(cur).name;
  // Someone being treated sees what they had, not what it cost.
  const treated = isTreatedShare(share);
  const extra = share.extras.reduce((n, e) => n + e.cents, 0);
  const money = (c: number) => (treated ? '' : formatAmount(c, cur));
  return (
    <article className="slip is-flat" aria-label={label}>
      {draft.mode === 'even' ? (
        <div className="slip-line">
          <span>Equal share of {formatMoney(r.totalCents, cur)}</span>
          <span>{money(share.shareCents - extra)}</span>
        </div>
      ) : (
        <>
          {share.lines.map((l, i) => (
            <div key={i} className="slip-line">
              <span>
                {lineLabel(l)}
                {!l.portion && l.sharedBy > 1 ? `, 1 of ${l.sharedBy}` : ''}
              </span>
              <span>{money(l.cents)}</span>
            </div>
          ))}
          {share.adjustmentsCents !== 0 && !treated && (
            <div className="slip-line">
              <span>{feesLabel(r, tax)}</span>
              <span>{money(share.adjustmentsCents)}</span>
            </div>
          )}
        </>
      )}
      {!treated &&
        share.extras
          .filter((e) => e.cents !== 0)
          .map((e, i) => (
            <div key={i} className={`slip-line${e.cents < 0 ? ' is-good' : ''}`}>
              <span>
                {extraLabel(
                  e,
                  (k) => draft.people[k]?.name ?? '',
                  (k) => r.adjustments[k]?.label ?? 'Voucher',
                )}
              </span>
              <span>{money(e.cents)}</span>
            </div>
          ))}
      <hr />
      <div className="slip-total is-mine">
        <span>{label.toUpperCase()}</span>
        <span>{amount}</span>
      </div>
      {draft.fx && !treated && (
        <div className="slip-line is-small">
          <span>{formatMoney(Math.abs(share.shareCents), cur)} on the receipt</span>
          <span>at {formatRate(cur, draft.fx.to, draft.fx.rate)}</span>
        </div>
      )}
    </article>
  );
}
