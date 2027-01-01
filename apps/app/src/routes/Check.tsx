import type { Adjustment, AdjustmentKind, ParsedReceipt, ReceiptItem } from '@zeno/core';
import {
  checkArithmetic,
  countedTotal,
  currencySymbol,
  feeBase,
  feeKind,
  formatMoney,
  isCounted,
  isTip,
  LIMITS,
  includedLabel,
  isIncludedCharge,
  itemPriceBeforePromo,
  itemPromosCents,
  recalcReceipt,
  sum,
  type FeeKind,
} from '@zeno/core';
import { DateField, TimeField, todayIso } from '@zeno/ui';
import { useReceiptTax } from '../lib/tax';
import { CurrencyCard, useHomeCurrency } from '../components/CurrencyCard';
import { useShowCurrency } from '../lib/prefs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { MoneyInput } from '../components/MoneyInput';
import { FlowHeader, Sheet } from '../components/ui';
import {
  countedDiscounts,
  creditText,
  discountNoun,
  ExtraRow,
  needsAsking,
  WhoseCard,
  WhoseSheet,
} from '../components/extras';
import { PhotoViewer } from '../components/PhotoViewer';
import { Printed, TranslateRow } from '../components/translate';
import { languageOf } from '../lib/translate';
import { loadReceiptPhoto } from '../lib/receipt-photo';
import { EarnScansSheet, useRewardOffer } from '../components/EarnScans';
import { useInDesk } from '../components/desk';
import { useGoBack } from '../lib/back';
import { computeShares, hasText, itemsKey, setCredit, unfinished, useDraft } from '../lib/draft';
import { extraPeople, tryShares } from '../lib/extras';
import { useSession } from '../lib/session';
import { CATEGORIES, formatDate } from '../lib/format';
import { categoryLabel, categoryStyle } from '../lib/categories';

/** Charge names; tax uses its local name (GST, VAT, SST, sales tax…). */
const kindLabels = (tax: string): Record<AdjustmentKind, string> => ({
  discount: 'Discount',
  service: 'Service charge',
  tax,
  rounding: 'Rounding',
  other: 'Other',
});

/** What a percentage applies to (see feeBase in @zeno/core); rounding and other charges: the items. */
function baseFor(kind: AdjustmentKind, r: ParsedReceipt, exclude: number): number {
  if (kind === 'discount' || kind === 'service' || kind === 'tax') return feeBase(kind, r, exclude);
  return sum(r.items.map((i) => i.totalCents));
}

/** "service charge and GST" */
function joinNames(names: string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Why the amount being split differs from the receipt's total, in plain words. */
function differenceReason(r: ParsedReceipt, taxName: string): string {
  const name = (k: FeeKind) =>
    k === 'tax'
      ? taxName
      : k === 'service'
        ? 'service charge'
        : k === 'discount'
          ? 'the discount'
          : 'the tip';
  const inclusive = new Set<FeeKind>(r.inclusive ?? []);
  const has = (k: FeeKind) => r.adjustments.some((a) => feeKind(a) === k && a.amountCents !== 0);
  const off = (r.notCounted ?? []).filter((k) => !inclusive.has(k) && has(k));
  const added = [...inclusive].filter((k) => !(r.notCounted ?? []).includes(k) && has(k));
  const parts: string[] = [];
  if (off.length) parts.push(`${joinNames(off.map(name))} ${off.length === 1 ? 'isn’t' : 'aren’t'} counted`);
  if (added.length)
    parts.push(
      `${joinNames(added.map(name))} ${added.length === 1 ? 'is' : 'are'} added though the prices include it`,
    );
  return parts.length ? ` because ${parts.join(', and ')}` : '';
}

export function Check() {
  const { draft, update } = useDraft();
  const navigate = useNavigate();
  const goBack = useGoBack();
  const [itemEdit, setItemEdit] = useState<number | null>(null);
  const [details, setDetails] = useState(false);
  const [feesOpen, setFeesOpen] = useState(false);
  const [fixTotal, setFixTotal] = useState(false);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [adjEdit, setAdjEdit] = useState<number | null>(null);
  const [asking, setAsking] = useState<number | null>(null);
  const taxName = useReceiptTax(draft?.receipt.currency).label;
  const KIND_LABEL = kindLabels(taxName);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [earnOpen, setEarnOpen] = useState(false);
  // The receipt photo, if this bill was scanned on this phone (kept until the bill is done).
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [viewingPhoto, setViewingPhoto] = useState(false);
  const scannedAt = draft?.scannedAt;
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    void loadReceiptPhoto(scannedAt).then((blob) => {
      if (!alive || !blob) return;
      url = URL.createObjectURL(blob);
      setPhotoUrl(url);
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
      setPhotoUrl(null);
    };
  }, [scannedAt]);
  const [rewardOffer] = useRewardOffer();
  // Plus already has the most scans there are: no upsell when they run out.
  const { me, isGuest } = useSession();
  const isPlus = !isGuest && me?.tier === 'paid';
  /*
   * Currency: hidden unless the receipt isn't in your own currency (or the bill
   * already converts). Plus can show it for every bill (here or in Account);
   * once shown on this bill it stays while you fix it.
   */
  const home = useHomeCurrency();
  const [showCurrencyPref] = useShowCurrency();
  const currencyAuto =
    !!draft && (draft.receipt.currency !== home || (!!draft.fx && draft.fx.to !== draft.receipt.currency));
  const [currencyShown, setCurrencyShown] = useState(false);
  useEffect(() => {
    if (currencyAuto) setCurrencyShown(true);
  }, [currencyAuto]);
  const plus = isPlus;
  const showCurrency = currencyAuto || currencyShown || (plus && showCurrencyPref);
  const leaving = useRef(false);
  const { clear } = useDraft();
  const desk = useInDesk();

  const check = useMemo(() => (draft ? checkArithmetic(draft.receipt) : null), [draft]);
  // Router navigations run as transitions, so after clearing the draft on the way
  // out this screen renders once more: stay blank instead of bouncing to Home.
  if (!draft || !check)
    return leaving.current ? null : <Navigate to={'/home'} replace />;

  const r = draft.receipt;
  const cur = r.currency;
  // Editing a saved bill: Back returns to that bill (asking first if anything changed).
  const editingBill = draft.editing?.entry === 'check' ? draft.editing : null;
  // Where Back goes: the bill being edited; otherwise Home, where a bill that
  // isn't saved yet waits to be carried on with. Never the scanner: that would cost another scan.
  const leaveTo = editingBill?.returnTo ?? ('/home');
  function leave() {
    setConfirmLeave(false);
    leaving.current = true;
    clear();
    goBack(leaveTo);
  }
  function back() {
    if (!desk && unfinished(draft)) return goBack(leaveTo);
    if (editingBill ? draft!.dirty : hasText(r)) setConfirmLeave(true);
    else leave();
  }
  const retake = () => navigate('/scan', { replace: true });
  const promos = itemPromosCents(r.items);
  // The amount to split: items plus the charges that count.
  const splitTotal = countedTotal(r);
  const flaggedCount = draft.flagged.length;
  const invalidItems = r.items.filter((i) => !i.name.trim()).length;
  const printed = r.printedTotalCents ?? null;
  // What the receipt's own total should be (every charge except those already in the prices).
  const expectedPrinted = check.issues.find(
    (i) => i.code === 'items_vs_total' || i.code === 'subtotal_vs_total',
  );
  // The count printed under the items didn't match the read: said until the items are changed.
  const countOff = draft.countOff && draft.countOff.items === itemsKey(r.items) ? draft.countOff : null;
  const countText = (v: number) => String(Math.round(v * 1000) / 1000);

  // Every change re-works the percentages and the total to split.
  const setReceipt = (fn: (r: ParsedReceipt) => ParsedReceipt) =>
    update((d) => ({ ...d, receipt: recalcReceipt(fn(d.receipt)) }));
  function toggleCounted(k: FeeKind) {
    setReceipt((rc) => {
      const off = new Set(rc.notCounted ?? []);
      if (off.has(k)) off.delete(k);
      else off.add(k);
      return { ...rc, notCounted: [...off] };
    });
  }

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

  const off = printed != null && !check.ok && expectedPrinted ? printed - expectedPrinted.expectedCents : 0;
  const typed = !draft.scannedAt;
  const title = editingBill
    ? 'Change the receipt'
    : typed
      ? 'What was on the bill?'
      : off > 0
        ? `${formatMoney(off, cur)} is missing`
        : off < 0
          ? `${formatMoney(-off, cur)} too much`
          : 'Is this right?';
  const under = typed
    ? 'Tap a line to fill it in.'
    : off !== 0
      ? `The receipt says ${formatMoney(printed!, cur)}. Tap a line to fix it.`
      : 'Tap anything to change it.';
  const when = [
    r.date ? formatDate(r.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : 'No date',
    r.time ? clock(r.time) : null,
  ]
    .filter(Boolean)
    .join(', ');
  const cat = draft.category ? categoryStyle(draft.category) : null;
  // Charges that came to nothing stay off the receipt: they're one tap away.
  const charges = r.adjustments.map((a, i) => ({ a, i, counted: isCounted(r, a) }));
  const shownCharges = charges.filter(({ a, counted }) => a.amountCents !== 0 && !isIncludedCharge(a, counted));
  const included = charges.filter(({ a, counted }) => a.amountCents !== 0 && isIncludedCharge(a, counted));
  const canRetake = !editingBill && !draft.outOfScans && !desk && !typed;
  const next = () => {
    update((d) => ({
      ...d,
      flagged: [],
      receipt: recalcReceipt({
        ...d.receipt,
        // "The lines are right": the printed total was misread, so it follows them.
        ...(off !== 0 ? { printedTotalCents: expectedPrinted!.expectedCents } : {}),
      }),
    }));
    navigate('/split');
  };
  const paper = (
    <section className="slip" aria-label="Receipt">
      <button type="button" className="slip-head" onClick={() => setDetails(true)}>
        <span>
          <strong>{r.merchant || 'Where was this?'}</strong>
          {r.translation?.merchant && r.translation.merchant !== r.merchant && (
            <Printed name={r.translation.merchant} />
          )}
          <span>{when}</span>
        </span>
        <span className="slip-cat" style={cat ? { background: cat.tint } : undefined}>
          {cat && <Icon name={cat.icon} size={17} />}
          {draft.category ? categoryLabel(draft.category) : 'Category'}
        </span>
      </button>
      <hr />
      <ul className="plain-list">
        {r.items.map((it, i) => {
          const flagged = draft.flagged.includes(i);
          const blank = !it.name.trim();
          return (
            <li key={i}>
              <button
                type="button"
                className={`slip-row${flagged || (blank && !typed) ? ' is-flagged' : ''}`}
                aria-label={`Change ${it.name || 'this item'}`}
                onClick={() => setItemEdit(i)}
              >
                <span className="slip-qty">{it.qty}</span>
                <span className="slip-name">
                  {it.name || (typed ? 'Tap to add an item' : 'No name')}
                  <Printed name={it.printed} />
                  {!!it.discountCents && (
                    <span className="slip-sub is-good">
                      {formatMoney(itemPriceBeforePromo(it), cur)} less {formatMoney(it.discountCents, cur)} promo
                    </span>
                  )}
                  {flagged && (
                    <span className="slip-sub is-warn">{draft.flagNotes?.[i] ?? 'Check the name and price'}</span>
                  )}
                </span>
                <span>{formatMoney(it.totalCents, cur, { symbol: false })}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="slip-add" onClick={addItem}>
        <Icon name="plus" size={17} stroke={2.2} /> Add an item
      </button>
      <hr />
      {promos > 0 && (
        <div className="slip-line">
          <span>Promos, already taken off</span>
          <span>−{formatMoney(promos, cur, { symbol: false })}</span>
        </div>
      )}
      {shownCharges.map(({ a, i, counted }) => (
        <button
          key={i}
          type="button"
          className={`slip-line${counted ? '' : ' is-off'}`}
          onClick={() => setFeesOpen(true)}
        >
          <span>
            {a.label || KIND_LABEL[a.kind]}
            {!counted && ', not counted'}
          </span>
          <span>
            {a.amountCents < 0 ? '−' : ''}
            {formatMoney(Math.abs(a.amountCents), cur, { symbol: false })}
          </span>
        </button>
      ))}
      <button type="button" className="slip-add" onClick={() => setFeesOpen(true)}>
        <Icon name="plus" size={17} stroke={2.2} />{' '}
        {shownCharges.length > 0 ? 'Add a discount, tip or other charge' : 'Add service charge, tax or a discount'}
      </button>
      <hr />
      <div className="slip-total">
        <span>{off !== 0 ? 'TOTAL SO FAR' : 'TOTAL'}</span>
        <span>{formatMoney(splitTotal, cur)}</span>
      </div>
      {included.map(({ a, i }) => (
        <div key={i} className="slip-line is-small">
          <span>{includedLabel(a, { taxLabel: taxName, totalCents: splitTotal })}</span>
          <span>{formatMoney(Math.abs(a.amountCents), cur, { symbol: false })}</span>
        </div>
      ))}
      {printed == null ? null : off !== 0 ? (
        <button type="button" className="slip-line is-small" onClick={() => setFixTotal(true)}>
          <span>On the receipt</span>
          <span>{formatMoney(printed, cur)}</span>
        </button>
      ) : splitTotal !== printed ? (
        <p className="slip-says">
          The receipt’s total is {formatMoney(printed, cur)}. You’re splitting {formatMoney(splitTotal, cur)}
          {differenceReason(r, taxName)}.
        </p>
      ) : (
        <p className="slip-says is-good">
          <Icon name="check" size={17} stroke={2.6} /> Adds up to the printed total
        </p>
      )}
    </section>
  );
  const continueButton = (
    <button
      type="button"
      className={`z-btn z-btn--block${off !== 0 ? ' z-btn--ghost' : ''}`}
      disabled={invalidItems > 0 || splitTotal <= 0}
      onClick={next}
    >
      {off !== 0 ? 'The lines are right, carry on' : typed ? 'Next, who had what' : 'Looks right'}
    </button>
  );

  return (
    <div className="screen">
      <FlowHeader
        title={title}
        sub={under}
        step={1}
        onBack={back}
        action={
          photoUrl && !desk ? (
            <button
              type="button"
              className="z-icon-btn"
              aria-label="Look at the picture"
              onClick={() => setViewingPhoto(true)}
            >
              <Icon name="gallery" size={20} />
            </button>
          ) : canRetake ? (
            <button type="button" className="z-icon-btn" aria-label="Take the picture again" onClick={retake}>
              <Icon name="camera" size={20} />
            </button>
          ) : undefined
        }
      />
      {viewingPhoto && photoUrl && <PhotoViewer url={photoUrl} onClose={() => setViewingPhoto(false)} />}
      <Sheet open={confirmLeave} onClose={() => setConfirmLeave(false)} title="Leave without saving?">
        <p className="z-muted">
          {editingBill ? 'Your changes to this bill haven’t been saved.' : 'This bill hasn’t been saved yet.'}
        </p>
        <div className="btn-pair">
          <button type="button" className="z-btn z-btn--block z-btn--soft" onClick={leave}>
            {editingBill ? 'Discard my changes' : 'Discard it'}
          </button>
          <button type="button" className="z-btn z-btn--block" onClick={() => setConfirmLeave(false)}>
            Keep editing
          </button>
        </div>
      </Sheet>
      <main className="check-main">
        {draft.outOfScans && (
          <div className="tile on-top" role="status">
            <span className="tile-text">
              <strong>
                No scans left
                {draft.outOfScans.resetsOn
                  ? ` until ${formatDate(draft.outOfScans.resetsOn, { day: 'numeric', month: 'short' })}`
                  : ''}
              </strong>
              <span>Type it in and Zeno splits it the same way.</span>
            </span>
            {rewardOffer?.available ? (
              <button type="button" className="pill-btn" onClick={() => setEarnOpen(true)}>
                <Icon name="play" size={18} /> Watch an ad
              </button>
            ) : isPlus ? null : (
              <Link
                to={draft.outOfScans.guest ? '/signup?next=/scan' : '/settings/plan'}
                className="pill-btn"
              >
                {draft.outOfScans.guest ? 'Get more' : 'See Plus'}
              </Link>
            )}
          </div>
        )}
        {rewardOffer?.available && (
          <EarnScansSheet open={earnOpen} onClose={() => setEarnOpen(false)} offer={rewardOffer} />
        )}
        {(showCurrency || currencyOpen) && (
          <CurrencyCard
            draft={draft}
            update={update}
            open={currencyOpen}
            onOpen={() => setCurrencyOpen(true)}
            onClose={() => setCurrencyOpen(false)}
          />
        )}
        {flaggedCount > 0 && off === 0 && (
          <p className="tile is-warn" role="status">
            <Icon name="info" size={22} />
            <span className="tile-text">
              <strong>
                {flaggedCount} {flaggedCount === 1 ? 'line' : 'lines'} to check
              </strong>
              <span>Zeno wasn’t sure about {flaggedCount === 1 ? 'the one in colour' : 'the ones in colour'}.</span>
            </span>
          </p>
        )}
        {draft.joined && (
          <p className="tile is-good" role="status">
            <Icon name="layers" size={22} />
            <span className="tile-text">
              <strong>
                {r.items.length} {r.items.length === 1 ? 'item' : 'items'} from {draft.joined.photos}{' '}
                {draft.joined.photos === 1 ? 'picture' : 'pictures'}
              </strong>
              <span>
                {draft.joined.repeated > 0 &&
                  `${draft.joined.repeated} ${draft.joined.repeated === 1 ? 'line was' : 'lines were'} in two pictures and ${
                    draft.joined.repeated === 1 ? 'is' : 'are'
                  } counted once. `}
                {printed == null && 'No total was in the picture, so check nothing is missing.'}
              </span>
            </span>
          </p>
        )}
        {countOff && (
          <p className="tile is-warn" role="status">
            <Icon name="info" size={22} />
            <span className="tile-text">
              <strong>An amount may be on the wrong item</strong>
              <span>
                The receipt counts {countText(countOff.printed)} under the items, but these come to{' '}
                {countText(countOff.read)}. Check them against the picture.
              </span>
            </span>
          </p>
        )}
        <TranslateRow
          receipt={r}
          language={languageOf(r)}
          plus={plus}
          onChange={(next) => setReceipt(() => next)}
        />
        {desk && photoUrl ? (
          <div className="check-pair">
            <div className="check-photo">
              <img src={photoUrl} alt="Your picture of the receipt" />
            </div>
            <div className="check-side">
              {paper}
              {continueButton}
            </div>
          </div>
        ) : (
          paper
        )}
        {off !== 0 && canRetake && (
          <p className="hint-line center">
            Still off?{' '}
            <button type="button" className="link-btn" onClick={retake}>
              Take the picture again
            </button>{' '}
            with just the receipt in it.
          </p>
        )}

        {countedDiscounts(r.adjustments, (a) => isCounted(r, a)).map(({ a, index }) => {
          const answer = draft.whose?.[a.label];
          const alone = draft.people.length < 2;
          const noun = discountNoun(a.label);
          const say = (v: 'everyone' | 'one') =>
            update((d) => ({ ...d, whose: { ...d.whose, [a.label]: v } }));
          // With nobody else on the bill yet, the person is picked on the next screen.
          const one = () => (alone ? say('one') : setAsking(index));
          if (needsAsking(a, answer) && answer !== 'one')
            return (
              <WhoseCard
                key={index}
                adj={a}
                currency={cur}
                onEveryone={() => update((d) => setCredit(d, index, null))}
                onOne={one}
              />
            );
          return (
            <ExtraRow
              key={index}
              icon="tag"
              title={
                answer === 'one' && !a.credit
                  ? `The ${noun} is one person’s`
                  : creditText(a, extraPeople(draft))
              }
              sub={
                answer === 'one' && !a.credit
                  ? 'You’ll pick who on the next screen. Tap to share it instead.'
                  : a.credit
                    ? 'Tap to change'
                    : 'Tap if it was one person’s'
              }
              onClick={() => (answer === 'one' && !a.credit ? say('everyone') : one())}
            />
          );
        })}
      </main>

      {!(desk && photoUrl) && (
        <div className="footer-cta on-bg">
          {invalidItems > 0 && !typed && <p className="z-error center">Give every item a name to carry on.</p>}
          {continueButton}
        </div>
      )}

      <Sheet open={details} onClose={() => setDetails(false)} title="About this bill">
        <label className="z-field" htmlFor="merchant">
          Place
          <input
            id="merchant"
            className="z-input"
            maxLength={120}
            value={r.merchant ?? ''}
            placeholder="Where was this?"
            onChange={(e) => setReceipt((rc) => ({ ...rc, merchant: e.target.value || null }))}
          />
        </label>
        <div className="two-col two-col--date">
          <div className="z-field">
            <label htmlFor="date">Date</label>
            <DateField
              id="date"
              label="When was it?"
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
              label="What time?"
              value={r.time ?? null}
              placeholder="Add time"
              clearable
              onChange={(v) => setReceipt((rc) => ({ ...rc, time: v }))}
            />
          </div>
        </div>
        <div className="cat-grid" role="group" aria-label="Category">
          {CATEGORIES.map((c) => {
            const on = draft.category === c;
            const st = categoryStyle(c);
            return (
              <button
                key={c}
                type="button"
                className="cat-tile"
                aria-pressed={on}
                style={{ background: on ? st.tint.replace('--t', '--z-p') : st.tint }}
                onClick={() => update((d) => ({ ...d, category: on ? null : c }))}
              >
                <Icon name={st.icon} size={22} />
                <span>{categoryLabel(c)}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="tile"
          onClick={() => {
            setDetails(false);
            setCurrencyOpen(true);
          }}
        >
          <span className="tile-text">
            <strong>Currency</strong>
          </span>
          <span>{cur}</span>
          <span className="chev-r">
            <Icon name="back" size={16} stroke={2} />
          </span>
        </button>
        <button type="button" className="z-btn z-btn--block" onClick={() => setDetails(false)}>
          Done
        </button>
      </Sheet>

      <Sheet open={feesOpen} onClose={() => setFeesOpen(false)} title="Discount, tip and charges">
        <FeesCard
          receipt={r}
          onToggle={toggleCounted}
          onChange={(adjustments) => setReceipt((rc) => ({ ...rc, adjustments }))}
          onEditOther={(i) => {
            setFeesOpen(false);
            setAdjEdit(i);
          }}
          onAddOther={() => {
            setFeesOpen(false);
            addAdjustment('other');
          }}
        />
        <div className="z-between">
          <strong>Total to split</strong>
          <span className="z-display total-figure">{formatMoney(splitTotal, cur)}</span>
        </div>
        <button type="button" className="z-btn z-btn--block" onClick={() => setFeesOpen(false)}>
          Done
        </button>
      </Sheet>

      <Sheet open={fixTotal && printed != null} onClose={() => setFixTotal(false)} title="The printed total">
        <p className="z-muted">If Zeno read it wrong, type what the receipt says.</p>
        <label className="z-field" htmlFor="total">
          Total on the receipt ({cur})
          <MoneyInput
            id="total"
            cents={printed ?? 0}
            currency={cur}
            onChange={(c) => setReceipt((rc) => ({ ...rc, printedTotalCents: c }))}
          />
        </label>
        <button type="button" className="z-btn z-btn--block" onClick={() => setFixTotal(false)}>
          Done
        </button>
      </Sheet>

      <WhoseSheet
        adj={asking != null ? (r.adjustments[asking] ?? null) : null}
        onClose={() => setAsking(null)}
        people={extraPeople(draft)}
        currency={cur}
        complete={computeShares(draft).unassigned.length === 0}
        shares={(credit) => tryShares({ ...setCredit(draft, asking!, credit), treat: null })}
        onSave={(credit) => {
          const i = asking!;
          update((d) => setCredit(d, i, credit));
          setAsking(null);
        }}
      />

      <ItemSheet
        index={itemEdit}
        item={itemEdit != null ? r.items[itemEdit] : undefined}
        currency={cur}
        onClose={() => setItemEdit(null)}
        onSave={(item) => {
          const i = itemEdit!;
          update((d) => ({
            ...d,
            receipt: recalcReceipt({
              ...d.receipt,
              items: d.receipt.items.map((x, j) => (j === i ? item : x)),
            }),
            // "2 of 3" means nothing once there are four of them: back to sharing equally.
            portions:
              d.receipt.items[i]?.qty === item.qty
                ? d.portions
                : d.portions?.map((p, j) => (j === i ? null : p)),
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
                  receipt: recalcReceipt({ ...d.receipt, items: d.receipt.items.filter((_, j) => j !== i) }),
                  allocations: d.allocations.filter((_, j) => j !== i),
                  portions: d.portions?.filter((_, j) => j !== i),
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
          setReceipt((rc) => ({
            ...rc,
            adjustments: rc.adjustments.map((x, j) =>
              j === i ? { ...(x.credit && a.kind === 'discount' ? { credit: x.credit } : {}), ...a } : x,
            ),
          }));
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
  // Kept as typed so it can be cleared to type 2 or 3; it must be 1 or more to save.
  const [qtyText, setQtyText] = useState(String(item.qty));
  const qty = /^\d+$/.test(qtyText) ? Number(qtyText) : 0;
  const qtyOk = qty >= 1 && qty <= LIMITS.maxQty;
  // Price each × quantity = line total. A scanned line keeps its printed total
  // until the quantity or price is changed; typing a total works out the price.
  // A promo printed under the item comes off this item only: line total =
  // quantity × price each − promo. Typing a total keeps the promo and works
  // out the price each.
  const [promo, setPromo] = useState(item.discountCents ?? 0);
  const [total, setTotal] = useState(item.totalCents);
  const [price, setPrice] = useState(
    item.unitPriceCents ??
      (item.qty > 0 ? Math.round(itemPriceBeforePromo(item) / item.qty) : itemPriceBeforePromo(item)),
  );
  const changeQty = (text: string) => {
    setQtyText(text);
    const n = /^\d+$/.test(text) ? Number(text) : 0;
    if (n >= 1) setTotal(price * n - promo);
  };
  const changePrice = (cents: number) => {
    setPrice(cents);
    if (qtyOk) setTotal(cents * qty - promo);
  };
  const changePromo = (cents: number) => {
    const off = Math.max(0, cents);
    setPromo(off);
    if (qtyOk) setTotal(price * qty - off);
  };
  const changeTotal = (cents: number) => {
    setTotal(cents);
    if (qtyOk) setPrice(Math.round((cents + promo) / qty));
  };
  const promoOk = total >= 0 || promo === 0;
  return (
    <form
      className="z-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !qtyOk || !promoOk) return;
        const before = total + promo;
        onSave({
          name: name.trim().slice(0, LIMITS.maxNameLength),
          qty,
          totalCents: total,
          unitPriceCents: qty > 1 ? (price * qty === before ? price : Math.round(before / qty)) : null,
          ...(promo > 0 ? { discountCents: promo } : {}),
          ...(item.printed ? { printed: item.printed } : {}),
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
      {item.printed && <p className="z-help">On the receipt: {item.printed}</p>}
      <div className="two-col">
        <label className="z-field" htmlFor="item-qty">
          Quantity
          <input
            id="item-qty"
            className="z-input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            maxLength={String(LIMITS.maxQty).length}
            value={qtyText}
            aria-invalid={!qtyOk}
            aria-describedby={qtyOk ? undefined : 'item-qty-err'}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, '').replace(/^0+/, '');
              changeQty(digits === '' ? '' : String(Math.min(LIMITS.maxQty, Number(digits))));
            }}
          />
        </label>
        <label className="z-field" htmlFor="item-price">
          Price each ({currency})
          <MoneyInput id="item-price" cents={price} currency={currency} onChange={changePrice} />
        </label>
      </div>
      <label className="z-field" htmlFor="item-promo">
        Promo on this item ({currency})
        <MoneyInput
          id="item-promo"
          cents={promo}
          currency={currency}
          onChange={changePromo}
          describedBy="item-promo-help"
        />
      </label>
      <p id="item-promo-help" className="z-help">
        Optional. Comes off this item only, so whoever had it gets the saving.
      </p>
      <label className="z-field" htmlFor="item-total">
        Line total ({currency})
        <MoneyInput id="item-total" cents={total} currency={currency} onChange={changeTotal} />
      </label>
      {!qtyOk ? (
        <p id="item-qty-err" className="z-error" role="alert">
          Enter a quantity of 1 or more.
        </p>
      ) : !promoOk ? (
        <p className="z-error" role="alert">
          The promo can’t be more than the item costs.
        </p>
      ) : (
        <p className="z-help">
          {promo > 0
            ? 'Quantity × price each, less the promo. Or type the line total from the receipt.'
            : 'Quantity × price each. Or type the line total from the receipt.'}
        </p>
      )}
      <div className={onDelete ? 'btn-pair' : undefined}>
        {onDelete && (
          <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={onDelete}>
            Remove item
          </button>
        )}
        <button className="z-btn z-btn--block" disabled={!name.trim() || !qtyOk || !promoOk}>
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
          {signed && <span className="z-help">Tap ± to take money off, for example −0.02.</span>}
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

const stripRate = (label: string) => label.replace(/\s*\d+(\.\d+)?\s*%$/, '').trim();
function discountLabel(a: Adjustment | null): string {
  const base = a ? stripRate(a.label) : '';
  if (!base) return 'Discount';
  return /discount/i.test(base) ? base : `${base} discount`;
}

/**
 * Discounts, service charge, tax and tip, edited in place. Each row binds to
 * the first charge of its kind (created when a value is entered, removed when
 * cleared), takes a percentage or an amount, and has a switch: off means it's
 * shown but not added (already in the prices, or left out on purpose). Anything
 * else on the receipt (rounding, extra charges) is listed below with its own editor.
 */
function FeesCard({
  receipt: r,
  onChange,
  onToggle,
  onEditOther,
  onAddOther,
}: {
  receipt: ParsedReceipt;
  onChange: (a: Adjustment[]) => void;
  onToggle: (k: FeeKind) => void;
  onEditOther: (i: number) => void;
  onAddOther: () => void;
}) {
  const cur = r.currency;
  const taxLabel = useReceiptTax(cur).label;
  const promos = itemPromosCents(r.items);
  const find = (k: FeeKind) => r.adjustments.findIndex((a) => feeKind(a) === k);
  const idx: Record<FeeKind, number> = {
    discount: find('discount'),
    service: find('service'),
    tax: find('tax'),
    tip: find('tip'),
  };
  const standard = new Set(Object.values(idx).filter((i) => i >= 0));
  const others = r.adjustments.map((a, i) => ({ a, i })).filter(({ i }) => !standard.has(i));
  const adj = (k: FeeKind) => (idx[k] >= 0 ? r.adjustments[idx[k]]! : null);
  const [mode, setMode] = useState<Record<FeeKind, 'pct' | 'amt'>>(() => ({
    discount: adj('discount') && adj('discount')!.ratePercent == null ? 'amt' : 'pct',
    service: adj('service') && adj('service')!.ratePercent == null ? 'amt' : 'pct',
    tax: adj('tax') && adj('tax')!.ratePercent == null ? 'amt' : 'pct',
    tip: adj('tip') && adj('tip')!.ratePercent == null ? 'amt' : 'pct',
  }));

  /** Replace, add or remove the charge at `i` (−1 = not on the receipt yet). */
  function put(i: number, next: Adjustment | null) {
    const list = [...r.adjustments];
    if (i < 0) {
      if (next && list.length >= LIMITS.maxAdjustments) return;
      if (next) list.push(next);
    } else if (next) list[i] = next;
    else list.splice(i, 1);
    // Keep a sensible order: discounts, service, tax, then the rest, tip last.
    const rank = (a: Adjustment) =>
      a.kind === 'discount' ? 0 : a.kind === 'service' ? 1 : a.kind === 'tax' ? 2 : isTip(a) ? 4 : 3;
    onChange(
      list
        .map((a, n) => ({ a, n }))
        .sort((x, y) => rank(x.a) - rank(y.a) || x.n - y.n)
        .map((x) => x.a),
    );
  }

  const name = (k: FeeKind) =>
    k === 'discount' ? 'Discount' : k === 'service' ? 'Service charge' : k === 'tax' ? taxLabel : 'Tip';

  /** Switched off because the receipt's prices already include it. */
  const inPrices = (k: FeeKind) =>
    (r.notCounted ?? []).includes(k) && (r.inclusive ?? []).includes(k as 'service' | 'tax');

  /** What's known about the charge besides its amount, kept when the amount is corrected. */
  const keep = (i: number) => {
    const a = i >= 0 ? r.adjustments[i] : undefined;
    return {
      ...(a?.credit ? { credit: a.credit } : {}),
      ...(a?.afterCharges ? { afterCharges: true } : {}),
    };
  };

  function setRate(k: FeeKind, text: string) {
    const i = idx[k];
    const clean = text.replace(/[^\d.]/g, '').slice(0, 6);
    if (clean === '' || Number(clean) === 0) return put(i, null);
    const rate = Math.min(100, Number(clean));
    if (!Number.isFinite(rate)) return;
    // Kept for the record while switched off; a charge already in the prices is the part of them it makes up.
    const amount = Math.round(
      inPrices(k) ? (feeBase(k, r, i) * rate) / (100 + rate) : (feeBase(k, r, i) * rate) / 100,
    );
    const prev = i >= 0 ? stripRate(r.adjustments[i]!.label) : '';
    put(i, {
      ...keep(i),
      kind: k === 'tip' ? 'other' : k,
      label: `${(k === 'tip' ? 'Tip' : prev) || name(k)} ${rate}%`,
      ratePercent: rate,
      amountCents: k === 'discount' ? -amount : amount,
    });
  }
  function setAmount(k: FeeKind, cents: number) {
    const i = idx[k];
    const c = Math.abs(cents);
    if (c === 0) return put(i, null);
    const prev = i >= 0 ? stripRate(r.adjustments[i]!.label) : '';
    put(i, {
      ...keep(i),
      kind: k === 'tip' ? 'other' : k,
      label: (k === 'tip' ? 'Tip' : prev) || name(k),
      ratePercent: null,
      amountCents: k === 'discount' ? -c : c,
    });
  }
  // A charge printed as an amount only still fills the % field: worked out from what it applies to.
  const rateText = (k: FeeKind) => {
    const a = adj(k);
    if (!a) return '';
    if (a.ratePercent != null) return String(a.ratePercent);
    const base = feeBase(k, r, idx[k]);
    if (!base || !a.amountCents) return '';
    const pct = inPrices(k)
      ? (Math.abs(a.amountCents) / Math.max(1, base - Math.abs(a.amountCents))) * 100
      : (Math.abs(a.amountCents) / base) * 100;
    const snapped = Math.abs(pct - Math.round(pct)) < 0.05 ? Math.round(pct) : Math.round(pct * 100) / 100;
    return String(snapped);
  };
  const hint: Record<FeeKind, string> = {
    discount: promos > 0 ? 'On the whole bill' : 'Off the items',
    service: 'After discounts',
    tax: 'On items + service charge',
    tip: 'On the items, after discounts',
  };
  const sub = (k: FeeKind) => {
    const a = adj(k);
    const off = (r.notCounted ?? []).includes(k);
    const amt = a ? formatMoney(Math.abs(a.amountCents), cur) : null;
    if (off) {
      // Same wording as the receipt view: "GST 9% included, S$1.20".
      if (a && (k === 'service' || k === 'tax'))
        return `${includedLabel(a, { taxLabel, totalCents: countedTotal(r) })}${a.amountCents ? `, ${amt}` : ''}`;
      return a?.amountCents ? `Not counted, ${amt} on the receipt` : 'Not counted';
    }
    if (!a || !a.amountCents) return hint[k];
    if (k === 'discount') return a.afterCharges ? `−${amt} off the total` : `−${amt} off the items`;
    return `${amt} on ${formatMoney(feeBase(k, r, idx[k]), cur)}`;
  };

  const row = (k: FeeKind, title: string) => {
    const id = `fee-${k}`;
    const off = (r.notCounted ?? []).includes(k);
    const a = adj(k);
    return (
      <div className={`fee-row${off ? ' is-off' : ''}`} key={k}>
        <label htmlFor={id} className="fee-label">
          <strong>{title}</strong>
          <span>{sub(k)}</span>
        </label>
        <div className="mini-seg" role="group" aria-label={`${title} as`}>
          <button
            type="button"
            aria-pressed={mode[k] === 'pct'}
            onClick={() => setMode((m) => ({ ...m, [k]: 'pct' }))}
          >
            %
          </button>
          <button
            type="button"
            aria-pressed={mode[k] === 'amt'}
            onClick={() => setMode((m) => ({ ...m, [k]: 'amt' }))}
          >
            {currencySymbol(cur)}
          </button>
        </div>
        {mode[k] === 'pct' ? (
          <RateInput id={id} value={rateText(k)} onChange={(t) => setRate(k, t)} />
        ) : (
          <MoneyInput
            id={id}
            cents={Math.abs(a?.amountCents ?? 0)}
            currency={cur}
            className="z-input fee-field"
            onChange={(c) => setAmount(k, c)}
          />
        )}
        <button
          type="button"
          role="switch"
          className="z-switch fee-switch"
          aria-checked={!off}
          aria-label={`Count ${k === 'tax' ? taxLabel : title.toLowerCase()}`}
          onClick={() => onToggle(k)}
        />
      </div>
    );
  };

  return (
    <section className="fees-card" aria-label={`Discount, service charge, ${taxLabel} and tip`}>
      {promos > 0 && (
        <p className="z-note z-note--good promo-summary">
          <Icon name="tag" size={18} />
          <span>
            <strong>Item promos −{formatMoney(promos, cur)}</strong>
            <span>Already taken off those items</span>
          </span>
        </p>
      )}
      <div className="fee-rows">
        {row('discount', discountLabel(adj('discount')))}
        {row('service', 'Service')}
        {row('tax', taxLabel)}
        {row('tip', 'Tip')}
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
        <Icon name="plus" size={18} stroke={2.2} /> Another charge or rounding
      </button>
    </section>
  );
}

/** Percentage field that keeps what is typed (e.g. "9." while typing "9.5"). */
function RateInput({
  id,
  value,
  onChange,
  disabled = false,
}: {
  id: string;
  value: string;
  onChange: (t: string) => void;
  disabled?: boolean;
}) {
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
      disabled={disabled}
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

/** "19:42" → "7:42 pm" */
function clock(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

function yesterdayIso(): string {
  const [y, m, d] = todayIso().split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}
