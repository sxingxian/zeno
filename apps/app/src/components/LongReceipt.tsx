import { formatMoney, type JoinQuestion } from '@zeno/core';
import { useState } from 'react';
import { canRetake, photosLeft, type LongReceipt, type PhotoPart } from '../lib/long-receipt';
import { useInDesk } from './desk';
import { Icon } from './Icon';
import { ErrorNote, FlowHeader, Sheet } from './ui';

const WORDS = ['no', 'one', 'two', 'three'];

/** After a first picture with no total in it. */
export function KeepsGoing({
  open,
  left,
  onAdd,
  onDone,
  onClose,
}: {
  open: boolean;
  left: number;
  onAdd: () => void;
  onDone: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="This receipt keeps going">
      <p className="z-muted sheet-text">
        Zeno can’t see a total yet.{' '}
        {left === 1
          ? 'Add the rest in one more picture.'
          : `Add the rest in up to ${WORDS[left] ?? left} more pictures.`}{' '}
        It still counts as one scan.
      </p>
      <button type="button" className="z-btn z-btn--block" onClick={onAdd}>
        <Icon name="camera" /> Add the next part
      </button>
      <button type="button" className="z-btn z-btn--block z-btn--soft" onClick={onDone}>
        That’s all of it
      </button>
    </Sheet>
  );
}

function about(p: PhotoPart): string {
  if (!p.part) return 'Not read yet';
  const n = p.part.items.length;
  return `${n} ${n === 1 ? 'item' : 'items'}${p.part.total != null ? ', and the total' : ''}`;
}

/** Every picture of the receipt, to take again, leave out or read. */
export function ReceiptParts({
  long,
  busy,
  error,
  onRetake,
  onRemove,
  onAdd,
  onRead,
  onLeave,
  onAnswer,
  onCloseQuestion,
}: {
  long: LongReceipt;
  busy: boolean;
  error: string | null;
  onRetake: (i: number) => void;
  onRemove: (i: number) => void;
  onAdd: () => void;
  onRead: () => void;
  onLeave: () => void;
  onAnswer: (key: string, a: 'once' | 'twice') => void;
  onCloseQuestion: () => void;
}) {
  // No camera on a computer: the pictures are the ones chosen.
  const desk = useInDesk();
  const left = photosLeft(long);
  const waiting = long.parts.filter((p) => !p.part).length;
  return (
    <div className="screen">
      <FlowHeader
        title={
          long.parts.length === 1
            ? 'One part so far'
            : `${['', '', 'Two', 'Three', 'Four'][long.parts.length] ?? long.parts.length} parts, one receipt`
        }
        step={0}
        onBack={onLeave}
      />
      <main className="screen-main with-footer">
        <ErrorNote message={error} />
        <ul className="plain-list part-list" aria-busy={busy}>
          {long.parts.map((p, i) => (
            <li key={p.id}>
              <img src={p.url} alt={`Part ${i + 1} of the receipt`} />
              <span className="part-about">
                <strong>Part {i + 1}</strong>
                {p.error ? (
                  <span className="small part-error" role="alert">
                    {p.error}
                  </span>
                ) : (
                  <span className="z-muted small">{busy && !p.part ? 'Reading…' : about(p)}</span>
                )}
              </span>
              {!desk && (
                <button
                  type="button"
                  className="z-icon-btn part-btn"
                  aria-label={`Take part ${i + 1} again`}
                  disabled={busy || !canRetake(long, p)}
                  onClick={() => onRetake(i)}
                >
                  <Icon name="camera" />
                </button>
              )}
              <button
                type="button"
                className="z-icon-btn part-btn"
                aria-label={`Leave out part ${i + 1}`}
                disabled={busy || long.parts.length === 1}
                onClick={() => onRemove(i)}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
        {desk ? null : left > 0 ? (
          <button type="button" className="dashed-btn" disabled={busy} onClick={onAdd}>
            <Icon name="plus" size={18} /> Add another part
          </button>
        ) : (
          <p className="z-muted small center">That’s all the pictures one receipt can have.</p>
        )}
        <span className="grow" />
        <p className="z-muted small" style={{ margin: 0 }}>
          Zeno puts the parts in order for you, reads them, then deletes them. Uses one scan.
        </p>
      </main>
      <div className="footer-cta">
        <button
          type="button"
          className="z-btn z-btn--block"
          disabled={busy}
          aria-busy={busy}
          onClick={onRead}
        >
          {busy
            ? waiting === 1
              ? 'Reading the last part…'
              : `Reading ${waiting} parts…`
            : 'Read the receipt'}
        </button>
      </div>
      {long.question && (
        <OneOrTwo
          key={long.question.key}
          q={long.question}
          currency={long.parts.map((p) => p.part?.currency).find((c) => c && c !== 'SGD') ?? 'SGD'}
          hasTotal={long.parts.some((p) => p.part?.total != null)}
          onAnswer={onAnswer}
          onClose={onCloseQuestion}
        />
      )}
    </div>
  );
}

/** The same line ends one picture and starts the next, and the total can't say whether it's one or two. */
function OneOrTwo({
  q,
  currency,
  hasTotal,
  onAnswer,
  onClose,
}: {
  q: JoinQuestion;
  currency: string;
  hasTotal: boolean;
  onAnswer: (key: string, a: 'once' | 'twice') => void;
  onClose: () => void;
}) {
  const [pick, setPick] = useState<'once' | 'twice'>('once');
  const [a, b] = q.key.split('-').map((n) => Number(n) + 1);
  const amount = (c: number) => formatMoney(c, currency, { symbol: false });
  const strip = (lines: JoinQuestion['before'], same: number, label: string) => (
    <figure>
      <ul className="plain-list">
        {lines.map((l, i) => (
          <li key={i} className={i === same ? 'is-same' : undefined}>
            <span>{l.name}</span>
            <span>{amount(l.cents)}</span>
          </li>
        ))}
      </ul>
      <figcaption className="z-muted small">{label}</figcaption>
    </figure>
  );
  return (
    <Sheet open onClose={onClose} title={`Did you buy one ${q.name} or two?`}>
      <p className="z-muted sheet-text">
        It’s the last line of part {a} and the first of part {b}, and{' '}
        {hasTotal ? 'the printed total doesn’t settle it.' : 'there’s no printed total to settle it.'}
      </p>
      <div className="part-ends">
        {strip(q.before, q.before.length - 1, `End of part ${a}`)}
        {strip(q.after, 0, `Start of part ${b}`)}
      </div>
      <div role="radiogroup" aria-label="One or two" className="opts">
        {(
          [
            ['once', 'One, it’s in both pictures', q.onceCents],
            ['twice', 'Two', q.twiceCents],
          ] as const
        ).map(([k, label, cents]) => (
          <button
            key={k}
            type="button"
            role="radio"
            className="opt"
            aria-checked={pick === k}
            onClick={() => setPick(k)}
          >
            <span>
              <strong>{label}</strong>
              <small>Items come to {formatMoney(cents, currency)}</small>
            </span>
          </button>
        ))}
      </div>
      <button type="button" className="z-btn z-btn--block" onClick={() => onAnswer(q.key, pick)}>
        Save
      </button>
    </Sheet>
  );
}

/** In the camera: the end of the part before, to line the next picture up with. */
export function PartGhost({ url, n }: { url: string; n: number }) {
  return (
    <div className="part-ghost">
      <img src={url} alt="" />
      <span>End of part {n}</span>
    </div>
  );
}
