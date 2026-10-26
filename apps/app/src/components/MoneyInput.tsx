import { formatAmount, toCents } from '@zeno/core';
import { useEffect, useRef, useState } from 'react';

const MINUS = '−';
const clean = (cents: number, currency: string) => formatAmount(Math.abs(cents), currency).replace(/,/g, '');

/**
 * Amount field that keeps what the user types and reports integer cents.
 * With `allowNegative`, a ± key beside it flips the amount between adding and
 * taking off, since some phones' number pads have no minus key. Typing "-"
 * still works where the keyboard has one.
 */
export function MoneyInput({
  id,
  cents,
  currency,
  onChange,
  allowNegative = false,
  className = 'z-input money-input',
  label,
  disabled = false,
  describedBy,
}: {
  id: string;
  cents: number;
  currency: string;
  onChange: (cents: number) => void;
  allowNegative?: boolean;
  className?: string;
  label?: string;
  disabled?: boolean;
  /** Id of the help text that explains this field. */
  describedBy?: string;
}) {
  // The digits as typed (no sign) and the sign on its own.
  const [text, setText] = useState(clean(cents, currency));
  const [neg, setNeg] = useState(allowNegative && cents < 0);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focused) return;
    setText(clean(cents, currency));
    // An amount of 0 keeps the sign chosen with ±, so "− then type" works.
    if (cents !== 0) setNeg(allowNegative && cents < 0);
  }, [cents, currency, focused, allowNegative]);

  const report = (digits: string, negative: boolean) => {
    const c = toCents(digits === '' ? '0' : digits, currency);
    if (c != null && Math.abs(c) <= 100_000_000) onChange(negative && c !== 0 ? -Math.abs(c) : Math.abs(c));
  };

  const field = (
    <input
      ref={input}
      id={id}
      aria-label={label}
      aria-describedby={describedBy}
      className={className}
      inputMode="decimal"
      autoComplete="off"
      disabled={disabled}
      value={(neg ? MINUS : '') + text}
      onFocus={(e) => {
        setFocused(true);
        // Select the number only (not the sign), so typing a new amount keeps the
        // sign. Done a frame later to beat the phone's own caret placement, and
        // skipped if typing has already started by then.
        const el = e.target;
        const at = el.value;
        requestAnimationFrame(() => {
          if (el.value !== at || document.activeElement !== el) return;
          el.setSelectionRange(/^[-−]/.test(el.value) ? 1 : 0, el.value.length);
        });
      }}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        const raw = e.target.value;
        // Each minus typed flips the sign; removing the shown one makes it positive.
        const minuses = allowNegative ? (raw.match(/[-−]/g) ?? []).length : 0;
        const nextNeg = minuses % 2 === 1;
        const digits = raw.replace(/[^\d.,]/g, '').slice(0, 12);
        setNeg(nextNeg);
        setText(digits);
        report(digits, nextNeg);
      }}
    />
  );

  if (!allowNegative) return field;
  return (
    <span className="money-signed">
      <button
        type="button"
        className="sign-key"
        aria-pressed={neg}
        aria-label={neg ? 'Taking money off. Switch to adding' : 'Adding. Switch to taking money off'}
        title={neg ? 'Taking off: tap to add instead' : 'Tap to take money off'}
        disabled={disabled}
        onClick={() => {
          const next = !neg;
          setNeg(next);
          // Nothing typed yet: leave just the sign, ready for the amount.
          const empty = (toCents(text === '' ? '0' : text, currency) ?? 0) === 0;
          if (empty) setText('');
          report(empty ? '' : text, next);
          setFocused(true);
          input.current?.focus();
        }}
      >
        ±
      </button>
      {field}
    </span>
  );
}
