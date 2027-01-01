import {
  TRANSLATE_LABEL,
  TRANSLATE_TO,
  type ParsedReceipt,
  type ReceiptLanguage,
  type TranslateTo,
} from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useState } from 'react';
import { Link } from 'react-router';
import { asPrinted, translateReceipt } from '../lib/translate';
import { Icon } from './Icon';
import { ErrorNote, Sheet } from './ui';

/** Names stay as printed until someone asks: this row offers it, and undoes it. */
export function TranslateRow({
  receipt,
  language,
  plus,
  onChange,
}: {
  receipt: ParsedReceipt;
  language: ReceiptLanguage | null;
  plus: boolean;
  onChange: (r: ParsedReceipt) => void;
}) {
  const [open, setOpen] = useState(false);
  const done = receipt.translation;
  if (!done && !language) return null;
  const title = done
    ? `Item names have been translated to ${TRANSLATE_LABEL[done.to].english || TRANSLATE_LABEL[done.to].own}`
    : language?.name
      ? `This receipt is in ${language.name}`
      : 'Is this receipt in another language?';
  return (
    <section className="one-currency translate-row" aria-label="Item names">
      <Icon name="lang" size={22} />
      <span>
        <strong>{title}</strong>
        <span className="z-muted small">
          {done
            ? 'The original names are shown below them.'
            : plus
              ? 'Would you like to translate the item names?'
              : 'Upgrade to Plus to translate the item names.'}
        </span>
      </span>
      {done ? (
        <button type="button" className="z-btn z-btn--sm" onClick={() => onChange(asPrinted(receipt))}>
          Undo
        </button>
      ) : plus ? (
        <button type="button" className="z-btn z-btn--sm" onClick={() => setOpen(true)}>
          Translate
        </button>
      ) : (
        <Link to="/settings/plan" className="z-btn z-btn--sm">
          See Plus
        </Link>
      )}
      <TranslateSheet
        open={open}
        receipt={receipt}
        language={language}
        onClose={() => setOpen(false)}
        onChange={(r) => {
          setOpen(false);
          onChange(r);
        }}
      />
    </section>
  );
}

const SAMPLE: Record<TranslateTo, [string, string][]> = {
  en: [
    ['Edamame', '枝豆'],
    ['Fried chicken', '鶏の唐揚げ'],
    ['Draft beer', '生ビール'],
  ],
  zh: [
    ['毛豆', '枝豆'],
    ['炸鸡', '鶏の唐揚げ'],
    ['生啤酒', '生ビール'],
  ],
  ms: [
    ['Kacang edamame', '枝豆'],
    ['Ayam goreng', '鶏の唐揚げ'],
    ['Bir draf', '生ビール'],
  ],
};

const LAST = 'zeno-translate-to';
function lastUsed(): TranslateTo {
  try {
    const v = localStorage.getItem(LAST) as TranslateTo | null;
    return v && TRANSLATE_TO.includes(v) ? v : 'en';
  } catch {
    return 'en';
  }
}

function TranslateSheet({
  open,
  receipt,
  language,
  onClose,
  onChange,
}: {
  open: boolean;
  receipt: ParsedReceipt;
  language: ReceiptLanguage | null;
  onClose: () => void;
  onChange: (r: ParsedReceipt) => void;
}) {
  const choices = TRANSLATE_TO.filter((t) => t !== language?.code);
  const [to, setTo] = useState<TranslateTo>(lastUsed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = choices.includes(to) ? to : choices[0]!;
  return (
    <Sheet open={open} onClose={() => (busy ? undefined : onClose())} title="Choose a language">
      <div role="radiogroup" aria-label="Language" className="part-options">
        {choices.map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={t === picked}
            disabled={busy}
            onClick={() => setTo(t)}
          >
            <strong lang={t}>{TRANSLATE_LABEL[t].own}</strong>
            <span className="z-muted small">{TRANSLATE_LABEL[t].english}</span>
          </button>
        ))}
      </div>
      <div className="part-options">
        <strong className="small">Preview</strong>
        <ul className="plain-list how-it-looks">
          {SAMPLE[picked].map(([name, printed]) => (
            <li key={printed}>
              {name}
              <Printed name={printed} />
            </li>
          ))}
        </ul>
      </div>
      <ErrorNote message={error} />
      <button
        type="button"
        className="z-btn z-btn--block z-btn--lg"
        disabled={busy}
        aria-busy={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          translateReceipt(receipt, picked)
            .then((r) => {
              try {
                localStorage.setItem(LAST, picked);
              } catch {
                /* the choice just isn't remembered */
              }
              onChange(r);
            })
            .catch((e) => setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network')))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? 'Translating…' : 'Translate'}
      </button>
      <p className="z-muted small center">
        Only the names are translated. Prices and quantities stay the same.
      </p>
    </Sheet>
  );
}

/** The name on the receipt, under its translation. */
export function Printed({ name }: { name: string | null | undefined }) {
  return name ? <span className="printed-name">{name}</span> : null;
}
