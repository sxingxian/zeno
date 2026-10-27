import {
  diffMarkdown,
  LEGAL_PATH,
  LEGAL_TITLE,
  markdownProblems,
  MIN_NOTICE_DAYS,
  noticeDays,
  renderMarkdown,
  SUMMARY_MAX_CHARS,
  SUMMARY_MAX_POINTS,
  type LegalDoc,
} from '@zeno/core';
import { ApiRequestError, DateField, mfaState, todayIso } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ConfirmDialog, Icon, Notice, PageTitle, SkeletonRows, fmtDate, fmtDateTime } from '../components';
import { api, supabase } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';
import { FaqPanel } from './Faq';

const SITE = 'https://zeno.midnightpoetry.studio';

export interface Stats {
  accountHolders: number;
  seen: number;
  accepted: number;
  emails: {
    total: number;
    paused: boolean;
    queued: number;
    sending: number;
    sent: number;
    failed: number;
    bounced: number;
    skipped: number;
  } | null;
}
interface VersionView {
  id: string;
  status: 'draft' | 'published';
  version: string | null;
  kind: 'initial' | 'minor' | 'material' | null;
  summary: string[];
  effectiveAt: string | null;
  noticeApp: boolean;
  noticeEmail: boolean;
  requireAcceptance: boolean;
  earlyReason: string | null;
  updatedAt: string;
  updatedBy: string | null;
  publishedAt: string | null;
  publishedBy: string | null;
  stats: Stats | null;
}
interface DocState {
  draft: (VersionView & { bodyMd: string }) | null;
  latest: (VersionView & { bodyMd: string }) | null;
  currentId: string | null;
  upcomingId: string | null;
  versions: VersionView[];
}
export interface LegalState {
  docs: Record<LegalDoc, DocState>;
  emailDailyCap: number;
  accountHolders: number | null;
  minNoticeDays: number;
}

type Tab = LegalDoc | 'faq';
const TABS: { id: Tab; label: string }[] = [
  { id: 'terms', label: 'Terms of use' },
  { id: 'privacy', label: 'Privacy policy' },
  { id: 'faq', label: 'FAQ' },
];

/** 00:00 Singapore time on a YYYY-MM-DD day, as an instant. */
const sgMidnight = (ymd: string) => new Date(`${ymd}T00:00:00+08:00`).toISOString();
function addDays(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const n = (v: number) => v.toLocaleString('en-SG');

export function LegalPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'terms') as Tab;
  const [state, setState] = useState<LegalState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api.get<LegalState>('/v1/admin/legal'));
    } catch (e) {
      setError(apiError(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="page">
      <PageTitle
        title="Legal and FAQ"
        sub="Edit the terms of use, privacy policy and FAQ on the landing page. Publishing updates the site within a couple of minutes."
      >
        <div className="z-seg" role="tablist" aria-label="Page to edit">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls="legal-panel"
              onClick={() => setParams({ tab: t.id }, { replace: true })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </PageTitle>
      <Notice error={error} />
      <div id="legal-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="z-stack">
        {tab === 'faq' ? (
          <FaqPanel />
        ) : state ? (
          <LegalDocPanel key={tab} doc={tab} state={state} reload={load} />
        ) : (
          !error && <SkeletonRows rows={6} cols={3} />
        )}
      </div>
    </div>
  );
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'conflict' }
  | { kind: 'error'; message: string };

function LegalDocPanel({
  doc,
  state,
  reload,
}: {
  doc: LegalDoc;
  state: LegalState;
  reload: () => Promise<void>;
}) {
  const { role } = useAdmin();
  const editor = can(role, 'owner', 'compliance');
  const d = state.docs[doc];
  const base = d.latest;
  const current = d.versions.find((v) => v.id === d.currentId) ?? null;
  const upcoming = d.versions.find((v) => v.id === d.upcomingId) ?? null;
  const lastMaterial = d.versions.find((v) => v.kind === 'material') ?? null;

  const [body, setBody] = useState(d.draft?.bodyMd ?? base?.bodyMd ?? '');
  const [summary, setSummary] = useState<string[]>(() => {
    const s = d.draft?.summary ?? [];
    return [...s, '', '', ''].slice(0, SUMMARY_MAX_POINTS);
  });
  const [expected, setExpected] = useState<string | null>(d.draft?.updatedAt ?? null);
  const [dirty, setDirty] = useState(false);
  const [save, setSave] = useState<SaveState>(
    d.draft ? { kind: 'saved', at: d.draft.updatedAt } : { kind: 'idle' },
  );
  const [kind, setKind] = useState<'minor' | 'material'>('material');
  const today = todayIso('Asia/Singapore');
  const [day, setDay] = useState<string>(() => {
    const earliest = upcoming?.effectiveAt
      ? new Date(upcoming.effectiveAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
      : today;
    const def = addDays(today, MIN_NOTICE_DAYS);
    return def < earliest ? earliest : def;
  });
  const [earlyReason, setEarlyReason] = useState('');
  const [showChanges, setShowChanges] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [viewing, setViewing] = useState<{ v: VersionView; compare: boolean } | null>(null);
  const [notice, setNotice] = useState<VersionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Autosave the draft a moment after typing stops.
  const latestBody = useRef(body);
  latestBody.current = body;
  const saveNow = useCallback(async () => {
    setSave({ kind: 'saving' });
    try {
      const r = await api.put<{ updatedAt: string }>(`/v1/admin/legal/${doc}/draft`, {
        bodyMd: latestBody.current,
        summary: summary.map((s) => s.trim()).filter(Boolean),
        expected,
      });
      setExpected(r.updatedAt);
      setDirty(false);
      setSave({ kind: 'saved', at: r.updatedAt });
      return r.updatedAt;
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === 'draft_changed') setSave({ kind: 'conflict' });
      else setSave({ kind: 'error', message: apiError(e) });
      return null;
    }
  }, [doc, expected, summary]);
  useEffect(() => {
    if (!dirty || !editor || save.kind === 'conflict') return;
    const t = window.setTimeout(saveNow, 1200);
    return () => window.clearTimeout(t);
  }, [dirty, editor, saveNow, save.kind, body, summary]);
  // Don't lose typing when the tab closes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const edit = (v: string) => {
    setBody(v);
    setDirty(true);
  };
  const editSummary = (i: number, v: string) => {
    setSummary((s) => s.map((x, k) => (k === i ? v.replace(/[\r\n]/g, ' ').slice(0, SUMMARY_MAX_CHARS) : x)));
    setDirty(true);
  };

  /** Toolbar: wrap the selection or start a line with Markdown. */
  function format(kind: 'h2' | 'h3' | 'bold' | 'list' | 'link') {
    const ta = textRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const sel = value.slice(s, e);
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    let next = value;
    let caret: [number, number] = [s, e];
    if (kind === 'bold') {
      const t = sel || 'bold text';
      next = `${value.slice(0, s)}**${t}**${value.slice(e)}`;
      caret = [s + 2, s + 2 + t.length];
    } else if (kind === 'link') {
      const t = sel || 'link text';
      next = `${value.slice(0, s)}[${t}](https://)${value.slice(e)}`;
      const at = s + t.length + 3;
      caret = [at, at + 8];
    } else {
      const prefix = kind === 'h2' ? '## ' : kind === 'h3' ? '### ' : '- ';
      const line = value.slice(lineStart).replace(/^(#{1,6}\s+|[-*+]\s+)/, '');
      next = `${value.slice(0, lineStart)}${prefix}${line}`;
      caret = [s + prefix.length, e + prefix.length];
    }
    edit(next);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(...caret);
    });
  }

  const changes = useMemo(() => diffMarkdown(base?.bodyMd ?? '', body), [base?.bodyMd, body]);
  const preview = useMemo(
    () => (showChanges && base ? changes.html : renderMarkdown(body)),
    [showChanges, base, changes.html, body],
  );
  const problems = useMemo(() => markdownProblems(body), [body]);
  const unchanged = !!base && base.bodyMd === body;
  const points = summary.map((s) => s.trim()).filter(Boolean);
  const days = noticeDays(sgMidnight(day));
  const short = kind === 'material' && days < MIN_NOTICE_DAYS;
  const upcomingDay = upcoming?.effectiveAt
    ? new Date(upcoming.effectiveAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
    : null;
  const beforeUpcoming = kind === 'material' && !!upcomingDay && day < upcomingDay;
  const canReview =
    editor &&
    !unchanged &&
    body.trim().length > 0 &&
    save.kind !== 'conflict' &&
    (kind === 'minor' ||
      (points.length > 0 && days >= 0 && !beforeUpcoming && (!short || earlyReason.trim().length >= 3)));

  async function discard() {
    setError(null);
    try {
      if (d.draft || expected) await api.del(`/v1/admin/legal/${doc}/draft`);
      setConfirmDiscard(false);
      await reload();
    } catch (e) {
      setError(apiError(e));
    }
  }

  const seenPct =
    lastMaterial?.stats && lastMaterial.stats.accountHolders > 0
      ? Math.round((lastMaterial.stats.seen / lastMaterial.stats.accountHolders) * 100)
      : null;

  return (
    <>
      <Notice error={error} />
      <section className="z-card live-strip" aria-label="Live version">
        <div>
          <p className="kpi-label">Live on the site</p>
          <p className="live-version">
            {current ? `Version ${current.version}` : 'Nothing published'}{' '}
            {current && <span className="z-chip z-chip--good">In effect</span>}
          </p>
          <p className="small z-muted">
            {current
              ? `Since ${fmtDate(current.effectiveAt)}${current.publishedBy ? ` · published by ${current.publishedBy}` : ''}`
              : ''}
          </p>
        </div>
        {upcoming ? (
          <div>
            <p className="kpi-label">Scheduled</p>
            <p className="live-version">
              Version {upcoming.version}{' '}
              <span className="z-chip z-chip--warn">Starts {fmtDate(upcoming.effectiveAt)}</span>
            </p>
            <p className="small z-muted">Edits now are based on this version.</p>
          </div>
        ) : (
          lastMaterial?.stats && (
            <div>
              <p className="kpi-label">Account holders who’ve seen Version {lastMaterial.version}</p>
              <p className="live-version">
                {n(lastMaterial.stats.seen)}{' '}
                <small className="z-muted">
                  of {n(lastMaterial.stats.accountHolders)}
                  {seenPct != null ? ` · ${seenPct}%` : ''}
                </small>
              </p>
              <span className="bar" aria-hidden="true">
                <i style={{ width: `${seenPct ?? 0}%` }} />
              </span>
            </div>
          )
        )}
        <div className="live-actions">
          <a
            className="z-btn z-btn--quiet z-btn--sm"
            href={`${SITE}${LEGAL_PATH[doc]}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            View live page ↗
          </a>
        </div>
      </section>

      <section className="z-card z-stack" aria-labelledby="draft-title">
        <div className="z-between wrap">
          <h2 id="draft-title" className="card-title">
            {d.draft || dirty ? 'Draft' : 'Edit'} · {LEGAL_TITLE[doc]}{' '}
            {(d.draft || dirty) && <span className="z-chip z-chip--warn">Not published</span>}
          </h2>
          <p className="small z-muted" role="status" aria-live="polite">
            {!editor
              ? 'Read only. Owners and Compliance can edit.'
              : save.kind === 'saving'
                ? 'Saving…'
                : save.kind === 'saved'
                  ? `Draft saved ${fmtDateTime(save.at)} · only staff see drafts`
                  : save.kind === 'conflict'
                    ? ''
                    : save.kind === 'error'
                      ? save.message
                      : `Starts from Version ${base?.version ?? '—'}. Nothing is saved until you type.`}
          </p>
        </div>
        {save.kind === 'conflict' && (
          <p className="z-note z-note--warn" role="alert">
            Someone else changed this draft. Reload to see their version; your last edits here aren’t saved.{' '}
            <button type="button" className="link-btn" onClick={() => reload()}>
              Reload
            </button>
          </p>
        )}

        <div className="md-edit">
          <div className="md-pane">
            <div className="md-toolbar" role="toolbar" aria-label="Formatting">
              <button
                type="button"
                onClick={() => format('h2')}
                disabled={!editor}
                aria-label="Section heading"
              >
                H2
              </button>
              <button type="button" onClick={() => format('h3')} disabled={!editor} aria-label="Sub-heading">
                H3
              </button>
              <span className="md-sep" aria-hidden="true" />
              <button type="button" onClick={() => format('bold')} disabled={!editor} aria-label="Bold">
                <strong>B</strong>
              </button>
              <button
                type="button"
                onClick={() => format('list')}
                disabled={!editor}
                aria-label="Bulleted list"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                >
                  <path d="M9 6h11M9 12h11M9 18h11" />
                  <circle cx="4.5" cy="6" r="1" />
                  <circle cx="4.5" cy="12" r="1" />
                  <circle cx="4.5" cy="18" r="1" />
                </svg>
              </button>
              <button type="button" onClick={() => format('link')} disabled={!editor} aria-label="Link">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                >
                  <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />
                </svg>
              </button>
              <span className="md-hint">
                Markdown · ## heading {'{#anchor}'}, **bold**, - list, [text](https://…)
              </span>
            </div>
            <label htmlFor={`body-${doc}`} className="z-sr">
              {LEGAL_TITLE[doc]} text
            </label>
            <textarea
              id={`body-${doc}`}
              ref={textRef}
              className="md-text"
              value={body}
              readOnly={!editor}
              spellCheck
              onChange={(e) => edit(e.target.value)}
            />
          </div>
          <div className="md-pane md-pane--preview">
            <div className="md-preview-head">
              <span className="strong small">Preview, as on the site</span>
              {base && (
                <label className="z-row small">
                  <input
                    type="checkbox"
                    checked={showChanges}
                    onChange={(e) => setShowChanges(e.target.checked)}
                  />
                  Show changes from Version {base.version}
                </label>
              )}
            </div>
            {/* Safe: the shared renderer escapes everything and allows only https/mailto/same-site links. */}
            <div className="md-preview" dangerouslySetInnerHTML={{ __html: preview }} />
            <p className="md-foot">
              {unchanged
                ? `Same as Version ${base?.version}.`
                : `${changes.stats.changed} changed · ${changes.stats.added} added · ${changes.stats.removed} removed.`}{' '}
              HTML is shown as text; links must start with https://, mailto: or /.
            </p>
            {problems.length > 0 && (
              <ul className="md-problems" aria-label="Check before publishing">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      {editor && (
        <section className="z-card z-stack" aria-labelledby="before-title">
          <h2 id="before-title" className="card-title">
            Before you publish
          </h2>
          <fieldset className="options">
            <legend>What kind of change is this?</legend>
            <label className="option">
              <input
                type="radio"
                name={`kind-${doc}`}
                checked={kind === 'minor'}
                onChange={() => setKind('minor')}
              />
              <span>
                <strong>Small fix</strong>
                <span>
                  Typos, wording, formatting. Goes live{' '}
                  {upcoming ? `with Version ${upcoming.version}` : 'straight away'}. Nobody is told; the
                  version history still records it.
                </span>
              </span>
            </label>
            <label className="option">
              <input
                type="radio"
                name={`kind-${doc}`}
                checked={kind === 'material'}
                onChange={() => setKind('material')}
              />
              <span>
                <strong>Important change</strong>
                <span>
                  New rules, prices, data uses or rights. Becomes a new version with a start date, and people
                  are told.
                </span>
              </span>
            </label>
          </fieldset>

          {kind === 'material' && (
            <div className="before-grid">
              <fieldset className="summary-points">
                <legend>
                  What’s changing, in plain words{' '}
                  <span className="z-muted">(shown in the app, the email and the page)</span>
                </legend>
                {summary.map((s, i) => (
                  <label key={i} className="summary-point">
                    <span className="z-sr">Point {i + 1}</span>
                    <span aria-hidden="true">•</span>
                    <input
                      className="z-input"
                      value={s}
                      maxLength={SUMMARY_MAX_CHARS}
                      placeholder={
                        i === 0 ? 'e.g. New: watch a short ad on Free for extra scans' : 'Optional'
                      }
                      onChange={(e) => editSummary(i, e.target.value)}
                    />
                  </label>
                ))}
                <p className="small z-muted">
                  Up to {SUMMARY_MAX_POINTS} points, {SUMMARY_MAX_CHARS} characters each. Plain text only.
                </p>
              </fieldset>
              <div className="z-stack">
                <span className="z-field">
                  <span id={`eff-${doc}`}>Takes effect</span>
                  <DateField
                    id={`eff-btn-${doc}`}
                    label="Takes effect"
                    value={day}
                    min={upcomingDay ?? today}
                    onChange={(v) => v && setDay(v)}
                    presets={[
                      { label: `In ${MIN_NOTICE_DAYS} days`, value: addDays(today, MIN_NOTICE_DAYS) },
                      { label: 'In 30 days', value: addDays(today, 30) },
                    ]}
                  />
                </span>
                <p className={`small strong ${short ? 'warn' : 'good-ink'}`}>
                  {days === 0 ? 'Today' : `${days} day${days === 1 ? '' : 's'}’ notice`}
                </p>
                {beforeUpcoming && (
                  <p className="z-error">
                    Pick {fmtDate(upcoming!.effectiveAt)} or later, after Version {upcoming!.version}.
                  </p>
                )}
                <p className="small z-muted">
                  Starts at 00:00 Singapore time. Important changes need at least {MIN_NOTICE_DAYS} days; an
                  earlier date asks for a reason, kept with the version and in the audit log.
                </p>
                {short && (
                  <label className="z-field">
                    Why so soon?
                    <textarea
                      className="z-textarea"
                      maxLength={500}
                      value={earlyReason}
                      onChange={(e) => setEarlyReason(e.target.value)}
                      placeholder="e.g. Required by law from this date"
                    />
                  </label>
                )}
              </div>
            </div>
          )}

          <div className="form-foot">
            <button
              type="button"
              className="z-btn z-btn--quiet z-btn--soft-danger"
              disabled={!d.draft && !expected && !dirty}
              onClick={() => setConfirmDiscard(true)}
            >
              Discard draft
            </button>
            <button
              type="button"
              className="z-btn"
              disabled={!canReview}
              onClick={async () => {
                // Publish exactly what's on screen.
                const at = dirty || !expected ? await saveNow() : expected;
                if (at) setPublishing(true);
              }}
            >
              Review and publish…
            </button>
          </div>
        </section>
      )}

      <section className="z-card" aria-labelledby={`hist-${doc}`}>
        <div className="card-head">
          <h2 id={`hist-${doc}`} className="card-title">
            Version history
          </h2>
        </div>
        <div className="z-scroll-x">
          <table className="z-table">
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">In effect</th>
                <th scope="col">Kind</th>
                <th scope="col">Emails</th>
                <th scope="col">Seen in app</th>
                <th scope="col">Published by</th>
                <th scope="col">
                  <span className="z-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d.versions.map((v, i) => {
                const next = d.versions[i - 1];
                const live = v.id === d.currentId;
                const soon = v.id === d.upcomingId;
                return (
                  <tr key={v.id}>
                    <td>
                      <span className="z-row">
                        <strong>{v.version}</strong>
                        {live && <span className="z-chip z-chip--good">Live</span>}
                        {soon && <span className="z-chip z-chip--warn">Scheduled</span>}
                      </span>
                    </td>
                    <td className="nowrap">
                      {fmtDate(v.effectiveAt)} {next?.effectiveAt ? `– ${fmtDate(next.effectiveAt)}` : '→'}
                    </td>
                    <td>
                      {v.kind === 'material'
                        ? 'Important'
                        : v.kind === 'minor'
                          ? 'Small fix'
                          : 'First version'}
                    </td>
                    <td>
                      {v.stats?.emails ? (
                        <>
                          {n(v.stats.emails.sent)} sent
                          {v.stats.emails.bounced > 0 && (
                            <span className="warn"> · {n(v.stats.emails.bounced)} bounced</span>
                          )}
                          {v.stats.emails.queued + v.stats.emails.sending > 0 && (
                            <span className="sub">
                              {v.stats.emails.paused ? 'Paused' : 'Sending'} ·{' '}
                              {n(v.stats.emails.queued + v.stats.emails.sending)} to go
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="z-muted">Not sent</span>
                      )}
                    </td>
                    <td>
                      {v.stats && v.noticeApp ? (
                        `${n(v.stats.seen)} of ${n(v.stats.accountHolders)}`
                      ) : (
                        <span className="z-muted">—</span>
                      )}
                    </td>
                    <td>{v.publishedBy ?? '—'}</td>
                    <td className="row-actions">
                      <span className="row-actions-in">
                        <button
                          type="button"
                          className="z-btn z-btn--quiet z-btn--xs"
                          onClick={() => setViewing({ v, compare: false })}
                        >
                          View
                        </button>
                        {i < d.versions.length - 1 && (
                          <button
                            type="button"
                            className="z-btn z-btn--quiet z-btn--xs"
                            onClick={() => setViewing({ v, compare: true })}
                          >
                            Compare
                          </button>
                        )}
                        {v.stats?.emails && (
                          <button
                            type="button"
                            className="z-btn z-btn--quiet z-btn--xs"
                            onClick={() => setNotice(v)}
                          >
                            Notice details
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="table-foot">
          Published versions can’t be edited or deleted. Each stays readable at {LEGAL_PATH[doc]}
          /v/&lt;version&gt; so you can show what someone agreed to.
        </p>
      </section>

      {publishing && (
        <PublishDialog
          doc={doc}
          kind={kind}
          summary={points}
          effectiveAt={kind === 'material' ? sgMidnight(day) : null}
          days={days}
          earlyReason={short ? earlyReason.trim() : null}
          expected={expected}
          upcoming={upcoming}
          state={state}
          onClose={async (done) => {
            setPublishing(false);
            if (done) await reload();
          }}
        />
      )}
      <ConfirmDialog
        open={confirmDiscard}
        title="Discard this draft?"
        confirm="Discard draft"
        danger
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={discard}
      >
        <p className="small">The live page stays as it is. This can’t be undone.</p>
      </ConfirmDialog>
      {viewing && (
        <VersionDialog
          doc={doc}
          versions={d.versions}
          target={viewing.v}
          compare={viewing.compare}
          onClose={() => setViewing(null)}
        />
      )}
      {notice && (
        <NoticeDialog
          version={notice}
          canEdit={editor}
          onClose={async () => {
            setNotice(null);
            await reload();
          }}
        />
      )}
    </>
  );
}

/** Confirms the authenticator code, so the session carries a fresh second factor. */
export async function stepUp(code: string): Promise<boolean> {
  const m = await mfaState(supabase);
  if (!m.factorId) return false;
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: m.factorId, code });
  return !error;
}

/** A <dialog> that opens as a modal when it mounts. */
function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return ref;
}

function PublishDialog({
  doc,
  kind,
  summary,
  effectiveAt,
  days,
  earlyReason,
  expected,
  upcoming,
  state,
  onClose,
}: {
  doc: LegalDoc;
  kind: 'minor' | 'material';
  summary: string[];
  effectiveAt: string | null;
  days: number;
  earlyReason: string | null;
  expected: string | null;
  upcoming: VersionView | null;
  state: LegalState;
  onClose: (done: boolean) => void;
}) {
  const material = kind === 'material';
  const [app, setApp] = useState(material);
  const [email, setEmail] = useState(material);
  const [accept, setAccept] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    id: string;
    version: string;
    effectiveAt: string;
    emailsQueued: number;
    site: string;
  } | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const ref = useModal();
  const holders = state.accountHolders ?? 0;
  const cap = state.emailDailyCap;
  const latest = state.docs[doc].latest;
  const nextVersion = latest?.version
    ? material
      ? String(Number.parseInt(latest.version, 10) + 1)
      : `${latest.version.split('.')[0]}.${Number(latest.version.split('.')[1] ?? 0) + 1}`
    : '1';

  // While emails go out, show progress.
  useEffect(() => {
    if (!done || done.emailsQueued === 0) return;
    let stop = false;
    const tick = async () => {
      try {
        const s = await api.get<Stats>(`/v1/admin/legal/notices/${done.id}`);
        if (!stop) setStats(s);
      } catch {
        /* keep the last numbers */
      }
    };
    tick();
    const t = window.setInterval(tick, 5000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [done]);

  async function publish() {
    setBusy(true);
    setError(null);
    try {
      if (!(await stepUp(code))) {
        setError('That code didn’t work. Use the newest code in your authenticator app.');
        return;
      }
      const r = await api.post<typeof done & object>(`/v1/admin/legal/${doc}/publish`, {
        kind,
        summary: material ? summary : [],
        effectiveAt,
        notice: material ? { app, email, requireAcceptance: doc === 'terms' && accept } : undefined,
        earlyReason,
        expected,
      });
      setDone(r);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }

  const sent = stats?.emails?.sent ?? 0;
  const total = stats?.emails?.total ?? done?.emailsQueued ?? 0;
  return (
    <dialog
      ref={ref}
      className="modal modal--wide"
      onClose={() => onClose(!!done)}
      aria-labelledby="pub-title"
    >
      {!done ? (
        <form
          className="z-stack"
          onSubmit={(e) => {
            e.preventDefault();
            publish();
          }}
        >
          <div>
            <p className="z-eyebrow accent">Review</p>
            <h2 id="pub-title" className="z-display modal-display">
              Publish {LEGAL_TITLE[doc]}, Version {nextVersion}
            </h2>
          </div>
          <dl className="review">
            <dt>Takes effect</dt>
            <dd>
              {material ? (
                <>
                  {fmtDateTime(effectiveAt)} SGT{' '}
                  <span className={days < MIN_NOTICE_DAYS ? 'warn' : 'good-ink'}>· {days} days’ notice</span>
                </>
              ) : upcoming ? (
                `With Version ${upcoming.version}, ${fmtDate(upcoming.effectiveAt)}`
              ) : (
                'Straight away'
              )}
            </dd>
            {material && (
              <>
                <dt>What’s changing</dt>
                <dd>
                  <ul>
                    {summary.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
            {earlyReason && (
              <>
                <dt>Short notice because</dt>
                <dd>{earlyReason}</dd>
              </>
            )}
            {material && (
              <>
                <dt>Until then</dt>
                <dd>
                  The current version stays in effect. {LEGAL_PATH[doc]} shows it, with a box linking to
                  Version {nextVersion}.
                </dd>
              </>
            )}
          </dl>

          {material ? (
            <fieldset className="tell">
              <legend>Tell people</legend>
              <label className="option">
                <input type="checkbox" checked={app} onChange={(e) => setApp(e.target.checked)} />
                <span>
                  <strong>Notice in the app</strong>
                  <span>
                    Shown once to everyone who opens Zeno, account holders and guests, on the web app and the
                    desktop page. When an account holder taps Got it, that’s recorded.
                  </span>
                </span>
              </label>
              <label className="option">
                <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />
                <span>
                  <strong>Email account holders</strong>
                  <span>
                    {holders ? `About ${n(holders)} accounts` : 'Every account'} with a confirmed email, from
                    zeno-noreply@app.midnightpoetry.studio. A service message about their account, so it goes
                    to everyone, not only people who allow marketing.
                  </span>
                  {email && holders > 0 && (
                    <span className={`option-note${holders > cap ? ' option-note--warn' : ''}`}>
                      Sent in batches within your daily limit of {n(cap)} notice emails
                      {holders > cap
                        ? `, so this takes about ${Math.ceil(holders / cap)} days`
                        : '; all go out today'}
                      . Change the limit under Scan limits and settings.
                    </span>
                  )}
                </span>
              </label>
              {doc === 'terms' && (
                <label className="option">
                  <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                  <span>
                    <strong>Ask account holders to accept</strong>
                    <span>
                      From {fmtDate(effectiveAt)}, they tap Accept before carrying on. The same screen lets
                      anyone who doesn’t agree download their data or delete their account.
                    </span>
                  </span>
                </label>
              )}
            </fieldset>
          ) : (
            <p className="small z-muted">
              A small fix doesn’t notify anyone. It’s listed in the version history.
            </p>
          )}

          <label className="z-field code-field">
            Authenticator code
            <input
              className="z-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder="6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
            />
            <span className="small z-muted">
              Asked again because this changes a legal page
              {material && email ? ' and emails every account holder' : ''}.
            </span>
          </label>
          <Notice error={error} />
          <div className="z-row modal-actions">
            <button type="button" className="z-btn z-btn--quiet" onClick={() => onClose(false)}>
              Back to editing
            </button>
            <button className="z-btn" disabled={busy || code.length !== 6}>
              {busy ? 'Publishing…' : material && (app || email) ? 'Publish and tell people' : 'Publish'}
            </button>
          </div>
        </form>
      ) : (
        <div className="z-stack">
          <div>
            <p className="z-eyebrow good-ink">Published</p>
            <h2 id="pub-title" className="z-display modal-display">
              {Date.parse(done.effectiveAt) > Date.now()
                ? `Version ${done.version} is scheduled for ${fmtDate(done.effectiveAt)}`
                : `Version ${done.version} is live`}
            </h2>
          </div>
          <ul className="steps-done">
            <li>
              <span className={`tick ${done.site === 'started' ? '' : 'is-open'}`} aria-hidden="true">
                <Icon name="check" size={14} />
              </span>
              <span>
                <strong>Landing page {done.site === 'started' ? 'updating' : 'not rebuilt'}</strong>
                <span className="small z-muted">
                  {done.site === 'started'
                    ? `Live in about a minute. ${LEGAL_PATH[doc]}/v/${done.version} will show this version.`
                    : 'The site deploy hook isn’t set up, so the page changes at the next deploy. See docs/deployment.md.'}
                </span>
              </span>
            </li>
            {kind === 'material' && app && (
              <li>
                <span className="tick" aria-hidden="true">
                  <Icon name="check" size={14} />
                </span>
                <span>
                  <strong>Notice in the app is on</strong>
                  <span className="small z-muted">People see it the next time they open Zeno.</span>
                </span>
              </li>
            )}
            {done.emailsQueued > 0 && (
              <li>
                <span className="tick is-open" aria-hidden="true">
                  <Icon name="mail" size={14} />
                </span>
                <span className="grow">
                  <span className="z-between">
                    <strong>Emails sending</strong>
                    <strong>
                      {n(sent)} of {n(total)}
                    </strong>
                  </span>
                  <span className="bar" aria-hidden="true">
                    <i style={{ width: `${total ? Math.round((sent / total) * 100) : 0}%` }} />
                  </span>
                  <span className="small z-muted">
                    {n(stats?.emails?.bounced ?? 0)} bounced · {n(stats?.emails?.failed ?? 0)} failed · more
                    every 10 minutes, up to {n(cap)} a day
                  </span>
                </span>
              </li>
            )}
          </ul>
          <p className="small z-muted">
            Publishing and every email batch are recorded. Version {done.version} can’t be edited now; to
            change it before it starts, publish a new version and its notice replaces this one.
          </p>
          <div className="z-row modal-actions">
            <button type="button" className="z-btn" onClick={() => onClose(true)}>
              Done
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

function VersionDialog({
  doc,
  versions,
  target,
  compare,
  onClose,
}: {
  doc: LegalDoc;
  versions: VersionView[];
  target: VersionView;
  compare: boolean;
  onClose: () => void;
}) {
  const ref = useModal();
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prev = versions[versions.findIndex((v) => v.id === target.id) + 1];
  useEffect(() => {
    (async () => {
      try {
        const get = (id: string) => api.get<{ bodyMd: string }>(`/v1/admin/legal/versions/${id}`);
        const now = await get(target.id);
        if (compare && prev) setHtml(diffMarkdown((await get(prev.id)).bodyMd, now.bodyMd).html);
        else setHtml(renderMarkdown(now.bodyMd));
      } catch (e) {
        setError(apiError(e));
      }
    })();
  }, [target.id, compare, prev]);
  return (
    <dialog ref={ref} className="modal modal--wide" onClose={onClose} aria-labelledby="ver-title">
      <div className="z-stack">
        <div className="z-between">
          <h2 id="ver-title" className="modal-title">
            {LEGAL_TITLE[doc]}, Version {target.version}
            {compare && prev ? ` compared with ${prev.version}` : ''}
          </h2>
          <button type="button" className="z-btn z-btn--quiet z-btn--sm" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="small z-muted">
          In effect from {fmtDate(target.effectiveAt)} · published {fmtDateTime(target.publishedAt)}
          {target.publishedBy ? ` by ${target.publishedBy}` : ''}
          {target.earlyReason ? ` · short notice: ${target.earlyReason}` : ''}
        </p>
        <Notice error={error} />
        {html == null && !error ? (
          <SkeletonRows rows={4} cols={1} />
        ) : (
          <div className="md-preview md-preview--dialog" dangerouslySetInnerHTML={{ __html: html ?? '' }} />
        )}
      </div>
    </dialog>
  );
}

function NoticeDialog({
  version,
  canEdit,
  onClose,
}: {
  version: VersionView;
  canEdit: boolean;
  onClose: () => void;
}) {
  const ref = useModal();
  const [stats, setStats] = useState<Stats | null>(version.stats);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const e = stats?.emails;
  async function toggle() {
    if (!e) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/v1/admin/legal/notices/${version.id}/${e.paused ? 'resume' : 'pause'}`);
      setStats(await api.get<Stats>(`/v1/admin/legal/notices/${version.id}`));
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  }
  const [askCode, setAskCode] = useState(false);
  const [code, setCode] = useState('');
  async function download() {
    setError(null);
    try {
      if (!(await stepUp(code))) {
        setError('That code didn’t work. Use the newest code in your authenticator app.');
        return;
      }
      setAskCode(false);
      setCode('');
      const blob = await api.download(`/v1/admin/legal/notices/${version.id}/undelivered.csv`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `zeno-undelivered-v${version.version}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(apiError(err));
    }
  }
  return (
    <dialog ref={ref} className="modal" onClose={onClose} aria-labelledby="notice-title">
      <div className="z-stack">
        <h2 id="notice-title" className="modal-title">
          Notice for Version {version.version}
        </h2>
        <Notice error={error} />
        <dl className="review">
          <dt>In the app</dt>
          <dd>
            {version.noticeApp
              ? `Seen by ${n(stats?.seen ?? 0)} of ${n(stats?.accountHolders ?? 0)} account holders`
              : 'Off'}
          </dd>
          {version.requireAcceptance && (
            <>
              <dt>Accepted</dt>
              <dd>{n(stats?.accepted ?? 0)}</dd>
            </>
          )}
          <dt>Emails</dt>
          <dd>
            {e
              ? `${n(e.sent)} sent of ${n(e.total)} · ${n(e.queued + e.sending)} to go · ${n(e.bounced)} bounced · ${n(e.failed)} failed · ${n(e.skipped)} skipped (account closed or unconfirmed)`
              : 'Not sent'}
            {e?.paused && <span className="z-chip z-chip--warn">Paused</span>}
          </dd>
        </dl>
        {askCode && (
          <form
            className="z-row wrap"
            onSubmit={(ev) => {
              ev.preventDefault();
              download();
            }}
          >
            <label className="z-field code-field">
              Authenticator code
              <input
                className="z-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="6-digit code"
                value={code}
                onChange={(ev) => setCode(ev.target.value.replace(/\D/g, '').slice(0, 6))}
                autoFocus
              />
            </label>
            <button className="z-btn" disabled={code.length !== 6}>
              Download
            </button>
          </form>
        )}
        <div className="z-row modal-actions wrap">
          {canEdit && e && e.bounced + e.failed > 0 && !askCode && (
            <button type="button" className="z-btn z-btn--quiet" onClick={() => setAskCode(true)}>
              Download undelivered list
            </button>
          )}
          {canEdit && e && e.queued + e.sending > 0 && (
            <button type="button" className="z-btn z-btn--quiet" disabled={busy} onClick={toggle}>
              {e.paused ? 'Resume emails' : 'Pause emails'}
            </button>
          )}
          <button type="button" className="z-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="small z-muted">
          The undelivered list contains email addresses; downloading it is recorded.
        </p>
      </div>
    </dialog>
  );
}
