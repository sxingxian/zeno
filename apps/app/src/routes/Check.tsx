import type { Adjustment, AdjustmentKind, ParsedReceipt, ReceiptItem } from '@zeno/core';
import { checkArithmetic, currencySymbol, formatMoney, LIMITS, sum } from '@zeno/core';
import { DateField, TimeField, todayIso } from '@zeno/ui';
import { useReceiptTax } from '../lib/tax';
import { CurrencyCard } from '../components/CurrencyCard';
import { useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { MoneyInput } from '../components/MoneyInput';
import { FlowHeader, Sheet } from '../components/ui';
import { EarnScansSheet, useRewardOffer } from '../components/EarnScans';
import { useInDesk } from '../components/desk';
import { useDraft } from '../lib/draft';
import { CATEGORIES, formatDate } from '../lib/format';
import { categoryStyle } from '../lib/categories';

/** Charge names; tax uses its local name (GST, VAT, SST, sales tax…). */
const kindLabels = (tax: string): Record<AdjustmentKind, string> => ({
  discount: 'Discount',
  service: 'Service charge',
  tax,
  rounding: 'Rounding',
  other: 'Other',
});

/** What a percentage applies to: discounts on items; service after discounts; tax after service. */
function baseFor(kind: AdjustmentKind, r: ParsedReceipt, exclude: number): number {
  const items = sum(r.items.map((i) => i.totalCents));
  const of = (k: AdjustmentKind) =>
    sum(r.adjustments.filter((a, i) => a.kind === k && i !== exclude).map((a) => a.amountCents));
  if (kind === 'discount') return items;
  if (kind === 'service') return items + of('discount');
  if (kind === 'tax') return items + of('discount') + of('service');
  return items;
}

/** After items change, percentage charges follow: discounts, then service, then tax. */
function withRates(rc: ParsedReceipt): ParsedReceipt {
  let out = rc;
  for (const kind of ['discount', 'service', 'tax'] as const) {
    out = {
      ...out,
      adjustments: out.adjustments.map((a, i) => {
        if (a.kind !== kind || a.ratePercent == null) return a;
        const amount = Math.round((baseFor(kind, out, i) * a.ratePercent) / 100);
        return { ...a, amountCents: kind === 'discount' ? -amount : amount };
      }),
    };
  }
  // A tip entered as a percentage follows the items too (on the subtotal after discounts).
  out = {
    ...out,
    adjustments: out.adjustments.map((a) =>
      isTip(a) && a.ratePercent != null
        ? { ...a, amountCents: Math.round((tipBase(out) * a.ratePercent) / 100) }
        : a,
    ),
  };
  return out;
}

/** Tips are worked out on the items after discounts, before service charge and tax. */
function tipBase(r: ParsedReceipt): number {
  return (
    sum(r.items.map((i) => i.totalCents)) +
    sum(r.adjustments.filter((a) => a.kind === 'discount').map((a) => a.amountCents))
  );
}

export function Check() {
  const { draft, update } = useDraft();
  const navigate = useNavigate();
  const [itemEdit, setItemEdit] = useState<number | null>(null);
  const [adjEdit, setAdjEdit] = useState<number | null>(null);
  const KIND_LABEL = kindLabels(useReceiptTax(draft?.receipt.currency).label);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [earnOpen, setEarnOpen] = useState(false);
  const [rewardOffer] = useRewardOffer();
  const leaving = useRef(false);
  const { clear } = useDraft();
  const desk = useInDesk();

  const check = useMemo(() => (draft ? checkArithmetic(draft.receipt) : null), [draft]);
  // Router navigations run as transitions, so after clearing the draft on the way
  // out this screen renders once more: stay blank instead of bouncing to /scan.
  if (!draft || !check)
    return leaving.current ? null : <Navigate to={desk ? '/receipts' : '/scan'} replace />;

  const r = draft.receipt;
  const cur = r.currency;
  // Editing a saved bill: Back returns to that bill (asking first if anything changed).
  const editingBill = draft.editing?.entry === 'check' ? draft.editing : null;
  // Where Back goes: the bill being edited; on a computer (no camera) Receipts; when out of scans History;
  // otherwise the scanner, to retake the photo.
  const leaveTo = editingBill?.returnTo ?? (desk ? '/receipts' : draft?.outOfScans ? '/history' : null);
  function leave() {
    setConfirmLeave(false);
    leaving.current = true;
    clear();
    navigate(leaveTo ?? '/history', { replace: true });
  }
  function back() {
    if (!leaveTo) return navigate('/scan');
    const typedSomething = editingBill
      ? draft!.dirty
      : r.items.some((i) => i.name.trim() || i.totalCents !== 0) || !!r.merchant?.trim();
    if (typedSomething) setConfirmLeave(true);
    else leave();
  }
  const itemsTotal = sum(r.items.map((i) => i.totalCents));
  const calcTotal = itemsTotal + sum(r.adjustments.map((a) => a.amountCents));
  const flaggedCount = draft.flagged.length;
  const invalidItems = r.items.filter((i) => !i.name.trim()).length;
  const totalMismatch = calcTotal !== r.totalCents;

  const setReceipt = (fn: (r: ParsedReceipt) => ParsedReceipt) =>
    update((d) => ({ ...d, receipt: fn(d.receipt) }));

  function addItem() {
    if (r.items.length >= LIMITS.maxItems) return;
    update((d) => ({
      ...d,
      receipt: { ...d.receipt, items: [...d.receipt.items, { name: '', qty: 1, totalCents: 0 }] },
      allocations: [...d.allocations, []],
    }));
    setItemEdit(r.items.length);
  }

  function addAdjustment(kind: AdjustmentKind) {
    if (r.adjustments.length >= LIMITS.maxAdjustments) return;
    setReceipt((rc) => ({
      ...rc,
      adjustments: [...rc.adjustments, { kind, label: KIND_LABEL[kind], ratePercent: null, amountCents: 0 }],
    }));
    setAdjEdit(r.adjustments.length);
  }

  const scanned = draft.scannedAt
    ? new Date(draft.scannedAt).toLocaleString('en-SG', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="screen">
      <FlowHeader
        title={
          editingBill ? 'Edit the receipt' : desk || draft.outOfScans ? 'Add a bill' : 'Check the receipt'
        }
        step={1}
        onBack={back}
        action={
          editingBill || draft.outOfScans || desk ? undefined : (
            <button
              type="button"
              className="z-icon-btn glass"
              aria-label="Retake photo"
              onClick={() => navigate('/scan')}
            >
              <Icon name="camera" />
            </button>
          )
        }
      />
      <Sheet open={confirmLeave} onClose={() => setConfirmLeave(false)} title="Discard your changes?">
        <div className="z-stack">
          <p className="z-muted">
            {editingBill ? 'Your edits to this bill haven’t been saved.' : 'This bill hasn’t been saved yet.'}
          </p>
          <div className="btn-pair">
            <button type="button" className="z-btn z-btn--block z-btn--soft z-btn--lg" onClick={leave}>
              Discard changes
            </button>
            <button
              type="button"
              className="z-btn z-btn--block z-btn--lg"
              onClick={() => setConfirmLeave(false)}
            >
              Keep editing
            </button>
          </div>
        </div>
      </Sheet>
      <main className="screen-main with-footer check-main">
        {draft.outOfScans && (
          <p className="z-note out-of-scans" role="status">
            <strong>
              No scans left
              {draft.outOfScans.resetsOn
                ? ` until ${formatDate(draft.outOfScans.resetsOn, { day: 'numeric', month: 'short' })}`
                : ''}
              .
            </strong>{' '}
            Type the items in below and Zeno splits it the same way.{' '}
            {rewardOffer?.available ? (
              <button type="button" className="z-link" onClick={() => setEarnOpen(true)}>
                Watch a short ad for {rewardOffer.scans} more {rewardOffer.scans === 1 ? 'scan' : 'scans'}
              </button>
            ) : (
              <Link to={draft.outOfScans.guest ? '/signup?next=/scan' : '/settings/plan'}>
                {draft.outOfScans.guest ? 'Create a free account for more scans' : 'Get more scans'}
              </Link>
            )}
          </p>
        )}
        {rewardOffer?.available && (
          <EarnScansSheet open={earnOpen} onClose={() => setEarnOpen(false)} offer={rewardOffer} />
        )}
        <section className="z-card z-stack details-card" aria-label="Receipt details">
          <label className="z-field" htmlFor="merchant">
            Merchant
            <input
              id="merchant"
              className="z-input strong-input"
              maxLength={120}
              value={r.merchant ?? ''}
              placeholder="Where was this?"
              onChange={(e) => setReceipt((rc) => ({ ...rc, merchant: e.target.value || null }))}
            />
          </label>
          <div className="two-col two-col--date">
            <div className="z-field">
              <label htmlFor="date">Receipt date</label>
              <DateField
                id="date"
                label="Receipt date"
                value={r.date}
                max={todayIso()}
                presets={[
                  { label: 'Today', value: todayIso() },
                  { label: 'Yesterday', value: yesterdayIso() },
                ]}
                clearable
                onChange={(v) => setReceipt((rc) => ({ ...rc, date: v }))}
              />
            </div>
            <div className="z-field">
              <label htmlFor="time">Time</label>
              <TimeField
                id="time"
                label="Receipt time"
                value={r.time ?? null}
                placeholder="Add time"
                clearable
                onChange={(v) => setReceipt((rc) => ({ ...rc, time: v }))}
              />
            </div>
          </div>
          {scanned && <p className="meta-line">Scanned {scanned}</p>}
          <fieldset className="cat-pick">
            <legend>Category</legend>
            <div className="cat-grid">
              {CATEGORIES.map((c) => {
                const on = draft.category === c;
                const st = categoryStyle(c);
                return (
                  <button
                    key={c}
                    type="button"
                    className="cat-tile"
                    aria-pressed={on}
                    style={{ background: st.tint }}
                    onClick={() => update((d) => ({ ...d, category: on ? null : c }))}
                  >
                    <Icon name={st.icon} size={22} />
                    <span>{c === 'Entertainment' ? 'Fun' : c}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        </section>

        <CurrencyCard draft={draft} update={update} />

        {flaggedCount > 0 && (
          <p className="z-note z-note--warn note-icon" role="status">
            <Icon name="info" size={18} />
            <span>
              <strong>
                {flaggedCount} {flaggedCount === 1 ? 'thing' : 'things'} to check.
              </strong>{' '}
              The AI wasn’t sure about {flaggedCount === 1 ? 'this' : 'these'}. Tap to edit.
            </span>
          </p>
        )}

        <section className="z-card items-card" aria-labelledby="items-head">
          <div className="z-between items-head">
            <h2 id="items-head" className="card-title">
              Items ({r.items.length})
            </h2>
            <span className="z-muted small">Qty · price</span>
          </div>
          <ul className="plain-list item-rows">
            {r.items.map((it, i) => {
              const flagged = draft.flagged.includes(i) || !it.name.trim();
              return (
                <li key={i} className={`item-row ${flagged ? 'is-flagged' : ''}`}>
                  <span className="qty">{it.qty}×</span>
                  <span className="item-name">
                    {it.name || <em className="z-muted">Unnamed item</em>}
                    {draft.flagged.includes(i) && (
                      <span className="flag-note">{draft.flagNotes?.[i] ?? 'Check the name and price'}</span>
                    )}
                  </span>
                  <span className="price">{formatMoney(it.totalCents, cur, { symbol: false })}</span>
                  <button
                    type="button"
                    className="row-btn"
                    aria-label={`Edit ${it.name || 'item'}`}
                    onClick={() => setItemEdit(i)}
                  >
                    <Icon name="pencil" size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="dashed-btn" onClick={addItem}>
            + Add an item
          </button>
        </section>

        <FeesCard
          receipt={r}
          onChange={(adjustments) => setReceipt((rc) => withRates({ ...rc, adjustments }))}
          onEditOther={setAdjEdit}
          onAddOther={() => addAdjustment('other')}
        />

        <section className="z-card totals-card" aria-label="Totals check">
          <dl className="totals">
            <dt>Items subtotal</dt>
            <dd>{formatMoney(itemsTotal, cur)}</dd>
            {r.adjustments.map((a, i) => (
              <div key={i} className="contents">
                <dt>{a.label || KIND_LABEL[a.kind]}</dt>
                <dd className={a.amountCents < 0 ? 'good-ink' : ''}>
                  {a.amountCents < 0 ? '−' : ''}
                  {formatMoney(Math.abs(a.amountCents), cur)}
                </dd>
              </div>
            ))}
            <hr className="totals-rule" aria-hidden="true" />
            <dt className="total-dt">Total</dt>
            <dd className="total-dd z-display total-figure">{formatMoney(r.totalCents, cur)}</dd>
          </dl>
          {!totalMismatch && check.ok ? (
            <p className="match good-ink">
              <span className="match-tick" aria-hidden="true">
                <Icon name="check" size={13} stroke={2.2} />
              </span>
              Matches the total printed on the receipt
            </p>
          ) : (
            <div className="z-note z-note--warn mismatch">
              <p>
                Items and charges add up to <strong>{formatMoney(calcTotal, cur)}</strong>, but the total says{' '}
                <strong>{formatMoney(r.totalCents, cur)}</strong>. Check the lines above, or fix the total.
              </p>
              <label className="z-field total-fix" htmlFor="total">
                Total printed on the receipt
                <MoneyInput
                  id="total"
                  cents={r.totalCents}
                  currency={cur}
                  className="z-input money-input"
                  onChange={(c) => setReceipt((rc) => ({ ...rc, totalCents: c }))}
                />
              </label>
              <button
                type="button"
                className="z-btn z-btn--sm z-btn--quiet"
                onClick={() => setReceipt((rc) => ({ ...rc, totalCents: calcTotal }))}
              >
                Use {formatMoney(calcTotal, cur)}
              </button>
            </div>
          )}
        </section>
      </main>

      <div className="footer-cta">
        {invalidItems > 0 && <p className="z-error center">Give every item a name to continue.</p>}
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          disabled={invalidItems > 0 || r.totalCents <= 0}
          onClick={() => {
            update((d) => ({ ...d, flagged: [] }));
            navigate('/split');
          }}
        >
          {desk || !draft.scannedAt ? 'Next · who had what' : 'Looks right · assign items'}
        </button>
      </div>

      <ItemSheet
        index={itemEdit}
        item={itemEdit != null ? r.items[itemEdit] : undefined}
        currency={cur}
        onClose={() => setItemEdit(null)}
        onSave={(item) => {
          const i = itemEdit!;
          update((d) => ({
            ...d,
            receipt: withRates({ ...d.receipt, items: d.receipt.items.map((x, j) => (j === i ? item : x)) }),
            flagged: d.flagged.filter((f) => f !== i),
          }));
          setItemEdit(null);
        }}
        onDelete={
          r.items.length > 1
            ? () => {
                const i = itemEdit!;
                update((d) => ({
                  ...d,
                  receipt: withRates({ ...d.receipt, items: d.receipt.items.filter((_, j) => j !== i) }),
                  allocations: d.allocations.filter((_, j) => j !== i),
                  flagged: d.flagged.filter((f) => f !== i).map((f) => (f > i ? f - 1 : f)),
                }));
                setItemEdit(null);
              }
            : undefined
        }
      />

      <AdjustmentSheet
        index={adjEdit}
        adj={adjEdit != null ? r.adjustments[adjEdit] : undefined}
        base={(k) => baseFor(k, r, adjEdit ?? -1)}
        currency={cur}
        onClose={() => setAdjEdit(null)}
        onSave={(a) => {
          const i = adjEdit!;
          setReceipt((rc) => ({ ...rc, adjustments: rc.adjustments.map((x, j) => (j === i ? a : x)) }));
          setAdjEdit(null);
        }}
        onDelete={() => {
          const i = adjEdit!;
          setReceipt((rc) => ({ ...rc, adjustments: rc.adjustments.filter((_, j) => j !== i) }));
          setAdjEdit(null);
        }}
      />
    </div>
  );
}

function ItemSheet({
  index,
  item,
  currency,
  onClose,
  onSave,
  onDelete,
}: {
  index: number | null;
  item: ReceiptItem | undefined;
  currency: string;
  onClose: () => void;
  onSave: (i: ReceiptItem) => void;
  onDelete?: () => void;
}) {
  return (
    <Sheet open={index != null && !!item} onClose={onClose} title={item?.name ? 'Edit item' : 'Add an item'}>
      {item && <ItemForm key={index} item={item} currency={currency} onSave={onSave} onDelete={onDelete} />}
    </Sheet>
  );
}

function ItemForm({
  item,
  currency,
  onSave,
  onDelete,
}: {
  item: ReceiptItem;
  currency: string;
  onSave: (i: ReceiptItem) => void;
  onDelete?: () => void;
}) {
  const [name, setName] = useState(item.name);
  const [qty, setQty] = useState(item.qty);
  const [total, setTotal] = useState(item.totalCents);
  return (
    <form
      className="z-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onSave({
          name: name.trim().slice(0, LIMITS.maxNameLength),
          qty,
          totalCents: total,
          unitPriceCents: qty > 1 ? Math.round(total / qty) : null,
        });
      }}
    >
      <label className="z-field" htmlFor="item-name">
        Name
        <input
          id="item-name"
          className="z-input"
          maxLength={LIMITS.maxNameLength}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </label>
      <div className="two-col">
        <label className="z-field" htmlFor="item-qty">
          Quantity
          <input
            id="item-qty"
            className="z-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={LIMITS.maxQty}
            value={qty}
            onChange={(e) => setQty(Math.min(LIMITS.maxQty, Math.max(1, Number(e.target.value) || 1)))}
          />
        </label>
        <label className="z-field" htmlFor="item-total">
          Line total ({currency})
          <MoneyInput id="item-total" cents={total} currency={currency} onChange={setTotal} allowNegative />
        </label>
      </div>
      <p className="z-help">The line total is quantity × price, as printed on the receipt.</p>
      <div className={onDelete ? 'btn-pair' : undefined}>
        {onDelete && (
          <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={onDelete}>
            Remove item
          </button>
        )}
        <button className="z-btn z-btn--block" disabled={!name.trim()}>
          Save item
        </button>
      </div>
    </form>
  );
}

function AdjustmentSheet({
  index,
  adj,
  base,
  currency,
  onClose,
  onSave,
  onDelete,
}: {
  index: number | null;
  adj: Adjustment | undefined;
  base: (k: AdjustmentKind) => number;
  currency: string;
  onClose: () => void;
  onSave: (a: Adjustment) => void;
  onDelete: () => void;
}) {
  const KIND_LABEL = kindLabels(useReceiptTax(currency).label);
  return (
    <Sheet open={!!adj} onClose={onClose} title={adj ? KIND_LABEL[adj.kind] : 'Charge'}>
      {adj && (
        <AdjustmentForm
          key={index ?? -1}
          adj={adj}
          base={base}
          currency={currency}
          onSave={onSave}
          onDelete={onDelete}
        />
      )}
    </Sheet>
  );
}

function AdjustmentForm({
  adj,
  base,
  currency,
  onSave,
  onDelete,
}: {
  adj: Adjustment;
  base: (k: AdjustmentKind) => number;
  currency: string;
  onSave: (a: Adjustment) => void;
  onDelete: () => void;
}) {
  const KIND_LABEL = kindLabels(useReceiptTax(currency).label);
  const [kind, setKind] = useState<AdjustmentKind>(adj.kind);
  const [label, setLabel] = useState(adj.label);
  const [mode, setMode] = useState<'pct' | 'amt'>(
    adj.ratePercent != null ||
      (adj.amountCents === 0 && (adj.kind === 'service' || adj.kind === 'tax' || adj.kind === 'discount'))
      ? 'pct'
      : 'amt',
  );
  const [rate, setRate] = useState(
    adj.ratePercent != null
      ? String(adj.ratePercent)
      : adj.kind === 'tax'
        ? '9'
        : adj.kind === 'service'
          ? '10'
          : '',
  );
  const [amount, setAmount] = useState(adj.amountCents);

  const signed = kind === 'rounding' || kind === 'other';
  const effectiveMode = signed ? 'amt' : mode;
  const sign = kind === 'discount' ? -1 : 1;
  const rateNum = Number(rate);
  const baseCents = base(kind);
  const pctAmount = Number.isFinite(rateNum) ? Math.round((baseCents * rateNum) / 100) : 0;
  const finalCents =
    effectiveMode === 'pct' ? sign * Math.abs(pctAmount) : signed ? amount : sign * Math.abs(amount);
  const valid =
    effectiveMode === 'amt' || (Number.isFinite(rateNum) && rateNum >= 0 && rateNum <= 100 && rate !== '');

  return (
    <form
      className="z-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onSave({
          kind,
          label: (label.trim() || KIND_LABEL[kind]).slice(0, 60),
          ratePercent: effectiveMode === 'pct' ? rateNum : null,
          amountCents: finalCents,
        });
      }}
    >
      <label className="z-field" htmlFor="adj-kind">
        Type
        <select
          id="adj-kind"
          className="z-select"
          value={kind}
          onChange={(e) => setKind(e.target.value as AdjustmentKind)}
        >
          {Object.entries(KIND_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="z-field" htmlFor="adj-label">
        Label
        <input
          id="adj-label"
          className="z-input"
          maxLength={60}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      {!signed && (
        <div className="z-seg" role="group" aria-label="Enter as">
          <button type="button" aria-pressed={mode === 'pct'} onClick={() => setMode('pct')}>
            Percent
          </button>
          <button type="button" aria-pressed={mode === 'amt'} onClick={() => setMode('amt')}>
            Amount
          </button>
        </div>
      )}
      {effectiveMode === 'pct' ? (
        <label className="z-field" htmlFor="adj-rate">
          Rate (%)
          <input
            id="adj-rate"
            className="z-input"
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, '').slice(0, 6))}
          />
          <span className="z-help">
            {rate !== '' && valid
              ? `${formatMoney(finalCents, currency)} on ${formatMoney(baseCents, currency)}`
              : 'Enter a rate between 0 and 100.'}
          </span>
        </label>
      ) : (
        <label className="z-field" htmlFor="adj-amount">
          Amount ({currency})
          <MoneyInput
            id="adj-amount"
            cents={signed ? amount : Math.abs(amount)}
            currency={currency}
            allowNegative={signed}
            onChange={(c) => setAmount(signed ? c : Math.abs(c))}
          />
          {kind === 'discount' && <span className="z-help">Discounts are taken off the bill.</span>}
          {signed && <span className="z-help">Use a minus sign to take money off, for example -0.02.</span>}
        </label>
      )}
      <div className="btn-pair">
        <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={onDelete}>
          Remove
        </button>
        <button className="z-btn z-btn--block" disabled={!valid}>
          Save
        </button>
      </div>
    </form>
  );
}

const isTip = (a: Adjustment) => a.kind === 'other' && /tip/i.test(a.label);
const stripRate = (label: string) => label.replace(/\s*\d+(\.\d+)?\s*%$/, '').trim();
function discountLabel(a: Adjustment | null): string {
  const base = a ? stripRate(a.label) : '';
  if (!base) return 'Discount';
  return /discount/i.test(base) ? base : `${base} discount`;
}

/**
 * Discounts, service charge, tax and tip edited in place, as in the mockup.
 * Each standard row binds to the first charge of its kind (created when a
 * value is entered, removed when cleared). Anything else on the receipt
 * (rounding, extra charges) is listed below with its own editor.
 */
function FeesCard({
  receipt: r,
  onChange,
  onEditOther,
  onAddOther,
}: {
  receipt: ParsedReceipt;
  onChange: (a: Adjustment[]) => void;
  onEditOther: (i: number) => void;
  onAddOther: () => void;
}) {
  const cur = r.currency;
  const taxLabel = useReceiptTax(cur).label;
  const find = (pred: (a: Adjustment) => boolean) => r.adjustments.findIndex(pred);
  const idx = {
    discount: find((a) => a.kind === 'discount'),
    service: find((a) => a.kind === 'service'),
    tax: find((a) => a.kind === 'tax'),
    tip: find(isTip),
  };
  const standard = new Set(Object.values(idx).filter((i) => i >= 0));
  const others = r.adjustments.map((a, i) => ({ a, i })).filter(({ i }) => !standard.has(i));

  /** Replace, add or remove the charge at `i` (−1 = not on the receipt yet). */
  function put(i: number, next: Adjustment | null) {
    const list = [...r.adjustments];
    if (i < 0) {
      if (next && list.length >= LIMITS.maxAdjustments) return;
      if (next) list.push(next);
    } else if (next) list[i] = next;
    else list.splice(i, 1);
    // Keep a sensible order: discounts, service, tax, then the rest.
    const rank = (a: Adjustment) =>
      a.kind === 'discount' ? 0 : a.kind === 'service' ? 1 : a.kind === 'tax' ? 2 : isTip(a) ? 4 : 3;
    onChange(
      list
        .map((a, n) => ({ a, n }))
        .sort((x, y) => rank(x.a) - rank(y.a) || x.n - y.n)
        .map((x) => x.a),
    );
  }

  function setRate(kind: 'discount' | 'service' | 'tax', i: number, text: string) {
    const clean = text.replace(/[^\d.]/g, '').slice(0, 6);
    if (clean === '' || Number(clean) === 0) return put(i, null);
    const rate = Math.min(100, Number(clean));
    if (!Number.isFinite(rate)) return;
    const base = baseFor(kind, r, i);
    const amount = Math.round((base * rate) / 100);
    const fallback = kind === 'discount' ? 'Discount' : kind === 'service' ? 'Service charge' : taxLabel;
    const prev = i >= 0 ? stripRate(r.adjustments[i]!.label) : '';
    put(i, {
      kind,
      label: `${prev || fallback} ${rate}%`,
      ratePercent: rate,
      amountCents: kind === 'discount' ? -amount : amount,
    });
  }

  const disc = (idx.discount >= 0 ? r.adjustments[idx.discount] : null) ?? null;
  const tip = (idx.tip >= 0 ? r.adjustments[idx.tip] : null) ?? null;
  const [tipMode, setTipMode] = useState<'pct' | 'amt'>(tip && tip.ratePercent == null ? 'amt' : 'pct');
  function setTipRate(text: string) {
    const clean = text.replace(/[^\d.]/g, '').slice(0, 6);
    if (clean === '' || Number(clean) === 0) return put(idx.tip, null);
    const rate = Math.min(100, Number(clean));
    if (!Number.isFinite(rate)) return;
    put(idx.tip, {
      kind: 'other',
      label: `Tip ${rate}%`,
      ratePercent: rate,
      amountCents: Math.round((tipBase(r) * rate) / 100),
    });
  }
  const tipRateText = (() => {
    if (!tip) return '';
    if (tip.ratePercent != null) return String(tip.ratePercent);
    const base = tipBase(r);
    if (!base || !tip.amountCents) return '';
    return String(Math.round((tip.amountCents / base) * 10000) / 100);
  })();
  const [discMode, setDiscMode] = useState<'pct' | 'amt'>(disc && disc.ratePercent == null ? 'amt' : 'pct');
  // A charge printed as an amount only still fills its field: the percentage is worked out from what it applies to.
  const rateText = (i: number) => {
    const a = i >= 0 ? r.adjustments[i] : null;
    if (!a) return '';
    if (a.ratePercent != null) return String(a.ratePercent);
    const base = baseFor(a.kind, r, i);
    if (!base || !a.amountCents) return '';
    const pct = (Math.abs(a.amountCents) / base) * 100;
    const snapped = Math.abs(pct - Math.round(pct)) < 0.05 ? Math.round(pct) : Math.round(pct * 100) / 100;
    return String(snapped);
  };
  const amountNote = (i: number, fallback: string) => {
    const a = i >= 0 ? r.adjustments[i] : null;
    return a ? `${formatMoney(Math.abs(a.amountCents), cur)} on the receipt` : fallback;
  };

  return (
    <section className="z-card fees-card" aria-labelledby="fees-head">
      <h2 id="fees-head" className="card-title">
        Discounts, service charge and tax
      </h2>
      <div className="fees-grid">
        <label htmlFor="fee-disc">
          {discountLabel(disc)}
          <span>Before service charge</span>
        </label>
        <div className="fee-input">
          <div className="mini-seg" role="group" aria-label="Discount as">
            <button type="button" aria-pressed={discMode === 'pct'} onClick={() => setDiscMode('pct')}>
              %
            </button>
            <button type="button" aria-pressed={discMode === 'amt'} onClick={() => setDiscMode('amt')}>
              {currencySymbol(cur)}
            </button>
          </div>
          {discMode === 'pct' ? (
            <RateInput
              id="fee-disc"
              value={rateText(idx.discount)}
              onChange={(t) => setRate('discount', idx.discount, t)}
            />
          ) : (
            <MoneyInput
              id="fee-disc"
              cents={Math.abs(disc?.amountCents ?? 0)}
              currency={cur}
              className="z-input fee-field"
              onChange={(c) =>
                put(
                  idx.discount,
                  c === 0
                    ? null
                    : {
                        kind: 'discount',
                        label: (disc && stripRate(disc.label)) || 'Discount',
                        ratePercent: null,
                        amountCents: -Math.abs(c),
                      },
                )
              }
            />
          )}
        </div>

        <label htmlFor="fee-svc">
          Service charge
          {idx.service >= 0 && <span>{amountNote(idx.service, '')}</span>}
        </label>
        <div className="fee-input">
          <RateInput
            id="fee-svc"
            value={rateText(idx.service)}
            onChange={(t) => setRate('service', idx.service, t)}
          />
          <span className="unit">%</span>
        </div>

        <label htmlFor="fee-gst">
          {taxLabel}
          <span>{amountNote(idx.tax, 'On subtotal + service charge')}</span>
        </label>
        <div className="fee-input">
          <RateInput id="fee-gst" value={rateText(idx.tax)} onChange={(t) => setRate('tax', idx.tax, t)} />
          <span className="unit">%</span>
        </div>

        <label htmlFor="fee-tip">
          Tip
          <span>
            {tipMode === 'pct'
              ? tip
                ? `${formatMoney(tip.amountCents, cur)} on ${formatMoney(tipBase(r), cur)}`
                : 'On the items, after discounts'
              : 'Shared like the items'}
          </span>
        </label>
        <div className="fee-input">
          <div className="mini-seg" role="group" aria-label="Tip as">
            <button type="button" aria-pressed={tipMode === 'pct'} onClick={() => setTipMode('pct')}>
              %
            </button>
            <button type="button" aria-pressed={tipMode === 'amt'} onClick={() => setTipMode('amt')}>
              {currencySymbol(cur)}
            </button>
          </div>
          {tipMode === 'pct' ? (
            <RateInput id="fee-tip" value={tipRateText} onChange={setTipRate} />
          ) : (
            <MoneyInput
              id="fee-tip"
              cents={tip?.amountCents ?? 0}
              currency={cur}
              className="z-input fee-field"
              onChange={(c) =>
                put(
                  idx.tip,
                  c <= 0 ? null : { kind: 'other', label: 'Tip', ratePercent: null, amountCents: c },
                )
              }
            />
          )}
        </div>
      </div>

      {others.length > 0 && (
        <ul className="plain-list item-rows other-fees">
          {others.map(({ a, i }) => (
            <li key={i} className="item-row">
              <span className="item-name">{a.label || kindLabels(taxLabel)[a.kind]}</span>
              <span className={`price ${a.amountCents < 0 ? 'good-ink' : ''}`}>
                {formatMoney(a.amountCents, cur)}
              </span>
              <button
                type="button"
                className="row-btn"
                aria-label={`Edit ${a.label}`}
                onClick={() => onEditOther(i)}
              >
                <Icon name="pencil" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="link-btn add-other" onClick={onAddOther}>
        + Another charge or rounding
      </button>
    </section>
  );
}

/** Percentage field that keeps what is typed (e.g. "9." while typing "9.5"). */
function RateInput({ id, value, onChange }: { id: string; value: string; onChange: (t: string) => void }) {
  const [text, setText] = useState(value);
  const [focused, setFocused] = useState(false);
  const shown = focused ? text : value;
  return (
    <input
      id={id}
      className="z-input fee-field"
      inputMode="decimal"
      autoComplete="off"
      placeholder="0"
      value={shown}
      onFocus={(e) => {
        setFocused(true);
        setText(value);
        e.target.select();
      }}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        const t = e.target.value.replace(/[^\d.]/g, '').slice(0, 6);
        setText(t);
        if (!t.endsWith('.')) onChange(t);
      }}
    />
  );
}

function yesterdayIso(): string {
  const [y, m, d] = todayIso().split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}
