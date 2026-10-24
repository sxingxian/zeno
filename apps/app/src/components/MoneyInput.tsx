import { formatAmount, toCents } from '@zeno/core';
import { useEffect, useState } from 'react';

/** Amount field that keeps what the user types and reports integer cents. */
export function MoneyInput({
  id,
  cents,
  currency,
  onChange,
  allowNegative = false,
  className = 'z-input money-input',
  label,
  disabled = false,
}: {
  id: string;
  cents: number;
  currency: string;
  onChange: (cents: number) => void;
  allowNegative?: boolean;
  className?: string;
  label?: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState(formatAmount(cents, currency).replace(/,/g, ''));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(formatAmount(cents, currency).replace(/,/g, ''));
  }, [cents, currency, focused]);

  return (
    <input
      id={id}
      aria-label={label}
      className={className}
      inputMode="decimal"
      autoComplete="off"
      disabled={disabled}
      value={text}
      onFocus={(e) => {
        setFocused(true);
        e.target.select();
      }}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        const v = e.target.value.replace(allowNegative ? /[^\d.,-]/g : /[^\d.,]/g, '').slice(0, 12);
        setText(v);
        const c = toCents(v === '' ? '0' : v, currency);
        if (c != null && Math.abs(c) <= 100_000_000) onChange(c);
      }}
    />
  );
}
