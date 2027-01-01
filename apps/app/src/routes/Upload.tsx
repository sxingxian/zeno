import { Monkey } from '@zeno/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useInDesk } from '../components/desk';
import { OutOfScansSheet } from '../components/EarnScans';
import { Icon } from '../components/Icon';
import { PhotoInput } from '../components/PhotoInput';
import { ErrorNote, FlowHeader } from '../components/ui';
import { formatMoney } from '@zeno/core';
import { billName, newDraft, useDraft } from '../lib/draft';
import { useWaiting } from '../lib/inbox';
import { handOverLong } from '../lib/long-receipt';
import { knownQuota, loadQuota, useManualEntry } from '../lib/quota';
import { dropJob, failedText, readAll, readPicture, retryJob, useJobs, type Job } from '../lib/reader';
import { prepareReceiptPhoto } from '../lib/receipt-detect';
import { saveReceiptPhoto } from '../lib/receipt-photo';
import { useSession } from '../lib/session';
import type { Quota } from '../lib/types';
import { takeUploads, uploadMax } from '../lib/upload';

const WORDS = ['No', 'One', 'Two', 'Three', 'Four'];
const word = (n: number) => WORDS[n] ?? String(n);

interface Picked {
  id: string;
  file: File;
  url: string;
}
const picked = (file: File): Picked => ({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) });

/** Pictures of receipts from the phone or computer: several bills, or the parts of one long receipt. */
export function Upload() {
  const { ready, session, me } = useSession();
  const navigate = useNavigate();
  const desk = useInDesk();
  const typeIn = useManualEntry();
  const jobs = useJobs();
  const { start } = useDraft();
  const [list, setList] = useState<Picked[]>(() => takeUploads().slice(0, uploadMax()).map(picked));
  const [extra, setExtra] = useState(false);
  const [parts, setParts] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quota, setQuota] = useState<Quota | null>(() => knownQuota());
  const [outOfScans, setOutOfScans] = useState(false);
  const photos = useRef<HTMLInputElement>(null);
  const owner = billName(me?.profile?.display_name ?? '') || 'You';
  const max = Math.max(1, quota?.uploadMax ?? uploadMax());
  const left = quota?.max == null ? null : (quota.remaining ?? 0);
  const begun = useRef(false);

  useEffect(() => {
    if (session) void loadQuota().then((q) => q && setQuota(q));
  }, [session]);
  const urls = useRef(list);
  urls.current = list;
  useEffect(() => () => urls.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  // One picture has nothing to choose: it's read straight away.
  useEffect(() => {
    if (
      begun.current ||
      !session ||
      list.length !== 1 ||
      jobs.some((j) => j.state === 'waiting' || j.state === 'reading')
    )
      return;
    begun.current = true;
    go(list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, list]);

  function add(files: File[]) {
    setError(null);
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length < files.length) setError('Only pictures can be read: JPEG, PNG or WebP.');
    const next = [...list, ...images.map(picked)];
    next.slice(max).forEach((p) => URL.revokeObjectURL(p.url));
    setExtra(next.length > max);
    setList(next.slice(0, max));
  }
  // Dropped or pasted while this page is open.
  const addRef = useRef(add);
  addRef.current = add;
  useEffect(() => {
    const on = (e: Event) => addRef.current((e as CustomEvent<File[]>).detail);
    window.addEventListener('zeno:pictures', on);
    return () => window.removeEventListener('zeno:pictures', on);
  }, []);

  function go(now: Picked[]) {
    if (left === 0) return setOutOfScans(true);
    readAll(
      now.map((p) => p.file),
      owner,
    );
    now.forEach((p) => URL.revokeObjectURL(p.url));
    setList([]);
  }

  /** The first picture is the scan; the others follow it for free, as parts of the same receipt. */
  async function goTogether() {
    if (left === 0) return setOutOfScans(true);
    setReading(true);
    setError(null);
    try {
      const blobs: Blob[] = [];
      for (const p of list) blobs.push((await prepareReceiptPhoto(p.file)).blob);
      const res = await readPicture(blobs[0]!, { parts: true });
      if (res.part) {
        handOverLong({
          scanId: res.scanId,
          reads: res.scanId ? res.photosLeft : 0,
          parts: blobs.map((blob, id) => ({
            id,
            blob,
            url: URL.createObjectURL(blob),
            part: id === 0 ? (res.part ?? null) : null,
          })),
          view: 'parts',
          retake: null,
          answers: {},
          question: null,
        });
        navigate('/scan', { replace: true });
        return;
      }
      const d = newDraft(res.receipt, res.check, owner);
      if (d.scannedAt) await saveReceiptPhoto(blobs[0]!, d.scannedAt);
      start(d);
      navigate('/check', { replace: true });
    } catch (e) {
      setError(failedText(e));
      setReading(false);
    }
  }

  if (ready && !session) return <Navigate to="/" replace />;
  const choose = <PhotoInput ref={photos} onPick={add} />;
  const sheet = <OutOfScansSheet open={outOfScans} onClose={() => setOutOfScans(false)} quota={quota} />;

  if (list.length === 0 && jobs.length > 0) return <Queue jobs={jobs} owner={owner} />;

  if (list.length === 0)
    return (
      <div className="screen">
        <FlowHeader backTo="/home" title={desk ? 'Upload a receipt' : undefined} />
        <button type="button" className="drop-zone" onClick={() => photos.current?.click()}>
          <Monkey eyes="open" width={130} height={130} />
          <strong>{desk ? 'Drop your receipts here' : 'Choose your pictures'}</strong>
          <span>
            One picture or up to {max}.{desk && ' You can also paste a screenshot.'}
          </span>
          <span className="z-btn">
            <Icon name="gallery" size={20} /> Choose pictures
          </span>
        </button>
        <ErrorNote message={error} />
        {choose}
        {sheet}
      </div>
    );

  const n = list.length;
  const one = parts && n > 1;
  const uses = one ? 1 : n;
  const short = left != null && left < uses;
  const of = left == null ? '' : ` of your ${left} ${left === 1 ? 'scan' : 'scans'}`;
  return (
    <div className="screen upload">
      <FlowHeader
        title={reading ? 'Reading your pictures' : `${word(n)} ${n === 1 ? 'picture' : 'pictures'}`}
        sub={reading ? 'Just a few seconds.' : undefined}
        backTo="/home"
      />
      <ul className="plain-list shots" aria-busy={reading}>
        {list.map((p, i) => (
          <li key={p.id}>
            <img src={p.url} alt={`Picture ${i + 1}`} />
            {reading ? (
              <span className="scan-line" aria-hidden="true" />
            ) : (
              <button
                type="button"
                aria-label={`Remove picture ${i + 1}`}
                onClick={() => {
                  URL.revokeObjectURL(p.url);
                  setExtra(false);
                  setList(list.filter((x) => x.id !== p.id));
                }}
              >
                <Icon name="close" size={15} stroke={2.4} />
              </button>
            )}
          </li>
        ))}
        {n < max && !reading && (
          <li>
            <button type="button" className="shot-add" onClick={() => photos.current?.click()}>
              <Icon name="plus" size={24} /> Add more
            </button>
          </li>
        )}
      </ul>
      <main className="screen-main">
        <ErrorNote message={error} />
        {extra && (
          <p className="z-note" role="status">
            {word(max)} at a time. The first {word(max).toLowerCase()} are here; add the rest after.
          </p>
        )}
        {n > 1 && (
          <section aria-labelledby="one-or-more">
            <h2 id="one-or-more" className="h2" style={{ paddingBottom: 10 }}>
              Are these one receipt?
            </h2>
            <div className="opts" role="radiogroup" aria-labelledby="one-or-more">
              <button
                type="button"
                role="radio"
                className="opt"
                aria-checked={!parts}
                disabled={reading}
                onClick={() => setParts(false)}
              >
                <span>
                  <strong>No, separate bills</strong>
                  <small>
                    Uses {n}
                    {of || ' scans'}
                  </small>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                className="opt"
                aria-checked={parts}
                disabled={reading}
                onClick={() => setParts(true)}
              >
                <span>
                  <strong>Yes, parts of one long receipt</strong>
                  <small>Uses 1{of || ' scan'}</small>
                </span>
              </button>
            </div>
          </section>
        )}
        {short && left! > 0 && (
          <p className="z-note z-note--warn" role="status">
            You have {left} {left === 1 ? 'scan' : 'scans'} left. Remove {uses - left!}{' '}
            {uses - left! === 1 ? 'picture' : 'pictures'}, or type one in.
          </p>
        )}
        <button
          type="button"
          className="z-btn z-btn--block"
          disabled={reading || (short && left! > 0)}
          aria-busy={reading}
          onClick={() => (one ? void goTogether() : go(list))}
        >
          {reading ? 'Reading…' : one ? 'Read as one bill' : n === 1 ? 'Read this bill' : `Read ${n} bills`}
        </button>
        <p className="z-muted small center">
          Zeno deletes its copy once it’s read.{' '}
          <button type="button" className="link-btn" disabled={reading} onClick={() => typeIn(null)}>
            Type it in instead
          </button>
        </p>
      </main>
      {choose}
      {sheet}
    </div>
  );
}

/** What's been read, what's being read, and what needs another picture. */
function Queue({ jobs, owner }: { jobs: Job[]; owner: string }) {
  const navigate = useNavigate();
  const typeIn = useManualEntry();
  const { open } = useWaiting();
  const again = useRef<HTMLInputElement>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const ready = jobs.filter((j) => j.state === 'ready');
  const busy = jobs.some((j) => j.state === 'waiting' || j.state === 'reading');
  // The last of several is left for its own tap: the one before it is still being checked.
  const only = jobs.length === 1 && jobs[0]!.alone ? jobs[0]! : null;
  const opened = useRef(false);

  async function check(j: Job) {
    if (!j.bill) return;
    await open(j.bill);
    dropJob(j.id);
    navigate('/check');
  }
  // A single picture goes straight on to checking.
  useEffect(() => {
    if (!only || only.state !== 'ready' || opened.current) return;
    opened.current = true;
    void check(only);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [only]);

  const title = only
    ? only.state === 'failed'
      ? 'That one was hard to read'
      : 'Reading your picture'
    : busy
      ? `${ready.length} of ${jobs.length} ${ready.length === 1 ? 'is' : 'are'} ready`
      : ready.length === jobs.length
        ? 'All ready to check'
        : ready.length === 0
          ? 'None of them were read'
          : `${ready.length} of ${jobs.length} ready to check`;
  return (
    <div className="screen">
      <FlowHeader
        title={title}
        sub={
          busy
            ? 'You can leave. They’ll wait for you on Home.'
            : only?.state === 'failed'
              ? 'No scan was used.'
              : undefined
        }
        backTo="/home"
      />
      <main className="screen-main" aria-live="polite">
        <ul className="plain-list">
          {jobs.map((j, i) => (
            <li key={j.id} className="job">
              <img src={j.url} alt="" />
              <span className="tick-text">
                <strong>
                  {j.state === 'ready' && j.bill
                    ? j.bill.draft.receipt.merchant || 'Receipt'
                    : j.state === 'failed'
                      ? `Picture ${i + 1} wasn’t read`
                      : `Picture ${i + 1}`}
                </strong>
                <span className={j.state === 'failed' ? 'warn-ink' : undefined}>
                  {j.state === 'ready' && j.bill
                    ? `${formatMoney(j.bill.draft.receipt.totalCents, j.bill.draft.receipt.currency)}, ${j.bill.draft.receipt.items.length} items`
                    : j.state === 'failed'
                      ? j.error
                      : j.state === 'reading'
                        ? 'Reading now'
                        : 'Waiting its turn'}
                </span>
              </span>
              {j.state === 'ready' ? (
                <button type="button" className="pill-btn" onClick={() => void check(j)}>
                  Check
                </button>
              ) : j.state === 'failed' ? (
                j.out ? (
                  <Link to="/home" className="pill-btn">
                    Get more
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => {
                      setFixing(j.id);
                      again.current?.click();
                    }}
                  >
                    Try another
                  </button>
                )
              ) : (
                <span className="dots" data-on={j.state === 'reading' ? '' : undefined} aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              )}
            </li>
          ))}
        </ul>
        {jobs.some((j) => j.state === 'failed') && (
          <p className="hint-line">
            Lay the receipt flat in good light, with all of it in the picture. No scan was used for a picture
            that couldn’t be read.
          </p>
        )}
        <div className="grow" />
        <button type="button" className="z-btn z-btn--block z-btn--soft" onClick={() => typeIn(null)}>
          <Icon name="pencil" size={19} /> Type one in instead
        </button>
      </main>
      <PhotoInput
        ref={again}
        many={false}
        onPick={(f) => {
          if (fixing && f[0]) retryJob(fixing, f[0], owner);
          setFixing(null);
        }}
      />
    </div>
  );
}
