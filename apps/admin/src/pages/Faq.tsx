import { FAQ_A_MAX, FAQ_MAX_ITEMS, FAQ_Q_MAX, FaqItemsSchema, renderInline, type FaqItem } from '@zeno/core';
import { ApiRequestError } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog, Icon, Notice, SkeletonRows, fmtDateTime } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

interface FaqState {
  published: { items: FaqItem[]; publishedAt: string; publishedBy: string | null } | null;
  draft: { items: FaqItem[]; updatedAt: string; updatedBy: string | null } | null;
}

function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(b, (x) => (x % 36).toString(36)).join('') + 'faq';
}

const same = (a: FaqItem[], b: FaqItem[]) => JSON.stringify(a) === JSON.stringify(b);

export function FaqPanel() {
  const { role } = useAdmin();
  const editor = can(role, 'owner', 'compliance', 'support');
  const [state, setState] = useState<FaqState | null>(null);
  const [items, setItems] = useState<FaqItem[]>([]);
  const [expected, setExpected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'conflict'>('idle');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'publish' | 'discard' | { remove: string } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const live = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async () => {
    try {
      const s = await api.get<FaqState>('/v1/admin/faq');
      setState(s);
      setItems(s.draft?.items ?? s.published?.items ?? []);
      setExpected(s.draft?.updatedAt ?? null);
      setDirty(false);
      setSaving(s.draft ? 'saved' : 'idle');
    } catch (e) {
      setError(apiError(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const valid = useMemo(() => FaqItemsSchema.safeParse(items).success, [items]);
  const save = useCallback(async () => {
    if (!FaqItemsSchema.safeParse(items).success) return null;
    setSaving('saving');
    try {
      const r = await api.put<{ updatedAt: string }>('/v1/admin/faq/draft', { items, expected });
      setExpected(r.updatedAt);
      setDirty(false);
      setSaving('saved');
      return r.updatedAt;
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === 'draft_changed') setSaving('conflict');
      else setError(apiError(e));
      setSaving((s) => (s === 'saving' ? 'idle' : s));
      return null;
    }
  }, [items, expected]);
  useEffect(() => {
    if (!dirty || !editor || saving === 'conflict') return;
    const t = window.setTimeout(save, 1200);
    return () => window.clearTimeout(t);
  }, [dirty, editor, save, saving]);

  const change = (next: FaqItem[], say?: string) => {
    setItems(next);
    setDirty(true);
    setOk(null);
    if (say && live.current) live.current.textContent = say;
  };
  const update = (id: string, patch: Partial<FaqItem>) =>
    change(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it!);
    change(next, `Moved to position ${to + 1} of ${items.length}`);
  };
  const add = () => {
    const id = newId();
    change([...items, { id, q: '', a: '', privacyLink: false, visible: false }]);
    setOpen(id);
  };

  const published = state?.published?.items ?? [];
  const unpublished = state ? !same(items, published) : false;
  const changedIds = new Set(
    items
      .filter(
        (i) =>
          !same(
            [i],
            published.filter((p) => p.id === i.id),
          ),
      )
      .map((i) => i.id),
  );
  const shownCount = published.filter((i) => i.visible).length;

  async function publish() {
    setError(null);
    try {
      const at = dirty || !expected ? await save() : expected;
      if (!at) return;
      const r = await api.post<{ site: string }>('/v1/admin/faq/publish', { expected: at });
      setConfirm(null);
      await load();
      setOk(
        r.site === 'started'
          ? 'Published. The landing page, its Google FAQ data and llms.txt update in about a minute.'
          : 'Published. The site deploy hook isn’t set up, so the landing page changes at the next deploy.',
      );
    } catch (e) {
      setConfirm(null);
      setError(apiError(e));
    }
  }
  async function discard() {
    setError(null);
    try {
      await api.del('/v1/admin/faq/draft');
      setConfirm(null);
      await load();
    } catch (e) {
      setError(apiError(e));
    }
  }

  if (!state) return error ? <Notice error={error} /> : <SkeletonRows rows={8} cols={2} />;

  return (
    <>
      <Notice error={error} ok={ok} />
      <section className="z-card live-strip" aria-label="Publishing">
        <div>
          <p className="live-version">
            {shownCount} question{shownCount === 1 ? '' : 's'} live{' '}
            {unpublished && <span className="z-chip z-chip--warn">Unpublished changes</span>}
          </p>
          <p className="small z-muted">
            {state.published
              ? `Last published ${fmtDateTime(state.published.publishedAt)}${state.published.publishedBy ? ` by ${state.published.publishedBy}` : ''}. `
              : ''}
            The landing page, its Google FAQ data and llms.txt update together, about a minute after you
            publish.
          </p>
          <p className="small z-muted" role="status" aria-live="polite">
            {saving === 'saving'
              ? 'Saving…'
              : saving === 'saved' && unpublished
                ? 'Changes saved as a draft.'
                : ''}
          </p>
        </div>
        {editor && (
          <div className="live-actions">
            <button
              type="button"
              className="z-btn z-btn--quiet"
              disabled={!unpublished && !state.draft}
              onClick={() => setConfirm('discard')}
            >
              Discard changes
            </button>
            <button
              type="button"
              className="z-btn"
              disabled={!unpublished || !valid || saving === 'conflict'}
              onClick={() => setConfirm('publish')}
            >
              Publish FAQ
            </button>
          </div>
        )}
      </section>
      {saving === 'conflict' && (
        <p className="z-note z-note--warn" role="alert">
          Someone else changed the FAQ draft. Reload to see their version; your last edits here aren’t saved.{' '}
          <button type="button" className="link-btn" onClick={load}>
            Reload
          </button>
        </p>
      )}

      <section className="z-card" aria-labelledby="faq-list-title">
        <div className="card-head">
          <h2 id="faq-list-title" className="card-title">
            Questions, in the order shown
          </h2>
          {editor && <p className="small z-muted">Drag to reorder, or use the arrows</p>}
        </div>
        <p ref={live} className="z-sr" aria-live="polite" />
        <ol className="faq-list">
          {items.map((it, i) => {
            const editing = open === it.id;
            const isNew = !published.some((p) => p.id === it.id);
            return (
              <li
                key={it.id}
                className={`faq-item${editing ? ' is-open' : ''}${drag === i ? ' is-dragging' : ''}`}
                draggable={editor && !editing}
                onDragStart={(e) => {
                  setDrag(i);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  if (drag === null) return;
                  e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag !== null) move(drag, i);
                  setDrag(null);
                }}
                onDragEnd={() => setDrag(null)}
              >
                <div className="faq-row">
                  {editor && (
                    <span className="faq-grip" aria-hidden="true">
                      <Icon name="grip" />
                    </span>
                  )}
                  {editor && (
                    <span className="faq-move">
                      <button
                        type="button"
                        aria-label={`Move “${it.q || 'new question'}” up`}
                        disabled={i === 0}
                        onClick={() => move(i, i - 1)}
                      >
                        <Icon name="up" size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move “${it.q || 'new question'}” down`}
                        disabled={i === items.length - 1}
                        onClick={() => move(i, i + 1)}
                      >
                        <Icon name="down" size={14} />
                      </button>
                    </span>
                  )}
                  <span className="faq-q">
                    {it.q || <span className="z-muted">New question</span>}
                    {it.privacyLink && <span className="small z-muted"> · privacy policy link</span>}
                  </span>
                  {isNew ? (
                    <span className="z-chip z-chip--ink">New</span>
                  ) : (
                    changedIds.has(it.id) && <span className="z-chip z-chip--warn">Edited</span>
                  )}
                  <span className={`z-chip ${it.visible ? 'z-chip--good' : 'z-chip--soft'}`}>
                    {it.visible ? 'Shown' : 'Hidden'}
                  </span>
                  <button
                    type="button"
                    className="z-btn z-btn--quiet z-btn--xs"
                    aria-expanded={editing}
                    onClick={() => setOpen(editing ? null : it.id)}
                  >
                    {editing ? 'Close' : editor ? 'Edit' : 'View'}
                  </button>
                </div>
                {editing && (
                  <div className="faq-edit z-stack">
                    <label className="z-field">
                      Question
                      <input
                        className="z-input"
                        value={it.q}
                        maxLength={FAQ_Q_MAX}
                        readOnly={!editor}
                        onChange={(e) => update(it.id, { q: e.target.value.replace(/[\r\n]/g, ' ') })}
                      />
                      <span className="small z-muted">
                        {it.q.length} / {FAQ_Q_MAX}
                      </span>
                    </label>
                    <label className="z-field">
                      Answer
                      <textarea
                        className="z-textarea"
                        value={it.a}
                        maxLength={FAQ_A_MAX}
                        readOnly={!editor}
                        rows={4}
                        onChange={(e) => update(it.id, { a: e.target.value })}
                      />
                      <span className="small z-muted">
                        {it.a.length} / {FAQ_A_MAX} · plain text; a link can be written as [words](https://…)
                      </span>
                    </label>
                    {it.a && (
                      <p className="faq-preview small">
                        <span className="z-muted">Preview: </span>
                        <span dangerouslySetInnerHTML={{ __html: renderInline(it.a) }} />
                      </p>
                    )}
                    <div className="z-row wrap faq-opts">
                      <label className="z-row small">
                        <input
                          type="checkbox"
                          checked={it.privacyLink}
                          disabled={!editor}
                          onChange={(e) => update(it.id, { privacyLink: e.target.checked })}
                        />
                        Add “Read the privacy policy” under the answer
                      </label>
                      <span className="z-row small">
                        <span id={`vis-${it.id}`}>Shown on the site</span>
                        <button
                          type="button"
                          role="switch"
                          className="mini-switch"
                          aria-checked={it.visible}
                          aria-labelledby={`vis-${it.id}`}
                          disabled={!editor}
                          onClick={() => update(it.id, { visible: !it.visible })}
                        />
                      </span>
                    </div>
                    {editor && (
                      <div className="z-between wrap faq-actions">
                        <button
                          type="button"
                          className="z-btn z-btn--quiet z-btn--soft-danger z-btn--sm"
                          onClick={() => setConfirm({ remove: it.id })}
                        >
                          Delete question
                        </button>
                        <button type="button" className="z-btn z-btn--sm" onClick={() => setOpen(null)}>
                          Done
                        </button>
                      </div>
                    )}
                    {(it.q.trim().length < 3 || it.a.trim().length < 3) && (
                      <p className="z-error">
                        A question and an answer of at least 3 characters are needed to publish.
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {editor && (
          <div className="z-between wrap faq-foot">
            <button
              type="button"
              className="z-btn z-btn--quiet faq-add"
              disabled={items.length >= FAQ_MAX_ITEMS}
              onClick={add}
            >
              <Icon name="plus" size={16} /> Add a question
            </button>
            <p className="small z-muted">
              Up to {FAQ_MAX_ITEMS} questions. Hidden questions are kept as drafts and never reach the site or
              search results.
            </p>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={confirm === 'publish'}
        title="Publish the FAQ?"
        confirm="Publish FAQ"
        onCancel={() => setConfirm(null)}
        onConfirm={publish}
      >
        <p className="small">
          {items.filter((i) => i.visible).length} questions will show on the landing page, in Google’s FAQ
          data and in llms.txt for AI assistants. Hidden ones stay here.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard FAQ changes?"
        confirm="Discard changes"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={discard}
      >
        <p className="small">The FAQ goes back to what’s live on the site.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={typeof confirm === 'object' && confirm !== null}
        title="Delete this question?"
        confirm="Delete question"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (typeof confirm === 'object' && confirm) {
            change(
              items.filter((i) => i.id !== confirm.remove),
              'Question deleted',
            );
            setOpen(null);
          }
          setConfirm(null);
        }}
      >
        <p className="small">
          It leaves the site when you next publish. Until then you can discard changes to get it back.
        </p>
      </ConfirmDialog>
    </>
  );
}
