import { formatMoney } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, FlowHeader, isOnZeno, ZenoBadge } from '../components/ui';
import { api } from '../lib/clients';
import { computeShares, toBillInput, useDraft, type Draft } from '../lib/draft';
import { config } from '../lib/config';
import { downloadBlob } from '../lib/format';
import { saveLocalBill } from '../lib/guest-store';
import { useMyAvatar, useSession } from '../lib/session';
import { AdSlot, ConsentBanner } from '../lib/ads';
import {
  renderShareImage,
  shareCaption,
  shareText,
  type ShareImageInput,
  type ShareSize,
} from '../lib/share-image';
import type { BillDetail } from '../lib/types';
import { useReceiptTax } from '../lib/tax';

function fileName(d: Draft): string {
  const base = (d.receipt.merchant ?? 'bill')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `zeno-${base || 'bill'}.png`;
}

/** Saves the draft to the account (and sends link requests), or to this phone for guests. */
export async function saveDraft(
  draft: Draft,
  signedIn: boolean,
): Promise<{ path: string; warnings: string[] }> {
  if (!signedIn) {
    const id = await saveLocalBill(draft);
    return { path: `/local/${id}`, warnings: [] };
  }
  const body = toBillInput(draft);
  const id =
    draft.savedId && !draft.savedLocally
      ? (await api.put<{ id: string }>(`/v1/bills/${draft.savedId}`, body)).id
      : (await api.post<{ id: string }>('/v1/bills', body)).id;

  const warnings: string[] = [];
  const toLink = draft.people
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !p.linked && (p.friendId || p.username || p.email));
  if (toLink.length > 0) {
    const detail = await api.get<BillDetail>(`/v1/bills/${id}`);
    for (const { p, i } of toLink) {
      const pid = detail.participants[i]?.id;
      if (!pid) continue;
      try {
        await api.post(
          `/v1/bills/${id}/participants/${pid}/link`,
          p.friendId ? { friendId: p.friendId } : p.username ? { username: p.username } : { email: p.email },
        );
      } catch (e) {
        const code = e instanceof ApiRequestError ? e.code : 'network';
        warnings.push(`${p.name}: ${errorMessage(code)}`);
      }
    }
  }
  return { path: `/bills/${id}`, warnings };
}

export function Share() {
  const { draft, update, clear } = useDraft();
  const { signedIn } = useSession();
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const [size, setSize] = useState<ShareSize>('chat');
  const [preview, setPreview] = useState<{ url: string; blob: Blob } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const leaving = useRef(false);
  const tax = useReceiptTax(draft?.receipt.currency).name;

  const input = useMemo<ShareImageInput | null>(() => {
    if (!draft) return null;
    const { shares, fx } = computeShares(draft);
    return {
      fx: fx ? { to: fx.to, rate: fx.rate, totalCents: fx.totalCents } : null,
      merchant: draft.receipt.merchant,
      date: draft.receipt.date,
      currency: draft.receipt.currency,
      totalCents: draft.receipt.totalCents,
      shares,
      payerName: draft.people[draft.payerIndex]?.name ?? null,
      even: draft.mode === 'even',
      title: storyTitle(draft.category, draft.receipt.merchant),
      feesLabel: `Discount, service & ${tax}`,
    };
  }, [draft, tax]);

  useEffect(() => {
    if (!input) return;
    let alive = true;
    let url: string | null = null;
    const t = window.setTimeout(() => {
      renderShareImage(input, size)
        .then((blob) => {
          if (!alive) return;
          url = URL.createObjectURL(blob);
          setPreview({ url, blob });
        })
        .catch(() => setPreview(null));
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(t);
      if (url) URL.revokeObjectURL(url);
    };
  }, [input, size]);

  // After Done or Back clears the draft, don't bounce to History while the router moves on.
  if (!draft || !input) return leaving.current ? null : <Navigate to="/history" replace />;
  const d = draft;
  const cur = d.receipt.currency;
  const owed = (sh: (typeof input.shares)[number]) =>
    input.fx && sh.convertedCents != null
      ? formatMoney(sh.convertedCents, input.fx.to)
      : formatMoney(sh.shareCents, cur);
  const title = d.receipt.merchant ?? 'Your bill';
  const heading = storyTitle(d.category, d.receipt.merchant);

  async function share() {
    if (!preview || !input) return;
    setError(null);
    const file = new File([preview.blob], fileName(d), { type: 'image/png' });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title, text: shareCaption(input) });
      } else if (navigator.share) {
        await navigator.share({ title, text: shareText(input) });
      } else {
        downloadBlob(preview.blob, fileName(d));
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError('Sharing didn’t work here. Save the image instead.');
    }
  }

  /**
   * WhatsApp and Telegram get the picture. A web page can't hand an image to one
   * app directly, so the phone's share sheet opens with the image attached (pick
   * WhatsApp or Telegram there). Where files can't be shared (most computers),
   * the image is saved and the chat opens with the text.
   */
  async function openChat(app: 'whatsapp' | 'telegram') {
    if (!input || !preview) return;
    setError(null);
    const file = new File([preview.blob], fileName(d), { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title, text: shareCaption(input) });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    downloadBlob(preview.blob, fileName(d));
    const text = shareText(input);
    const url =
      app === 'whatsapp'
        ? `https://wa.me/?text=${encodeURIComponent(text)}`
        : `https://t.me/share/url?url=${encodeURIComponent(config.siteUrl)}&text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setNote('The image is saved. Attach it in the chat that just opened.');
  }

  async function done() {
    setBusy(true);
    setError(null);
    try {
      const { path, warnings } = await saveDraft(d, signedIn);
      leaving.current = true;
      clear();
      navigate(path, { replace: true, state: warnings.length ? { warnings } : undefined });
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen share-screen">
      <FlowHeader
        title="Share the bill"
        step={3}
        onBack={() => {
          // Opened from a saved bill's "Share or mark paid": Back returns to that bill.
          if (d.editing?.entry === 'share') {
            const to = d.editing.returnTo;
            leaving.current = true;
            if (!d.dirty) clear();
            navigate(to, { replace: true });
          } else navigate('/split');
        }}
      />
      <main className="screen-main share-main">
        <figure className="share-figure">
          <div className={`share-preview ${size}`}>
            {preview ? (
              <img
                src={preview.url}
                alt={`Share image: ${input.shares.map((s) => `${s.person.name} ${owed(s)}`).join(', ')}`}
              />
            ) : (
              <span className="z-spinner" role="status" aria-label="Drawing the image" />
            )}
          </div>
          <figcaption className="share-caption">
            <span className="z-eyebrow">Share image</span>
            <span className="z-display share-title">{heading}</span>
            <span className="z-muted small">
              Itemised, first names only. Looks the same in light or dark mode.
            </span>
            <div className="z-seg" role="group" aria-label="Image size">
              <button type="button" aria-pressed={size === 'chat'} onClick={() => setSize('chat')}>
                Chat
              </button>
              <button type="button" aria-pressed={size === 'story'} onClick={() => setSize('story')}>
                Story
              </button>
            </div>
          </figcaption>
        </figure>

        <section className="z-card owes" aria-label="Who owes">
          <ul className="plain-list">
            {input.shares.map((s) => {
              const isPayer = s.index === d.payerIndex;
              const p = s.person;
              // Someone with a Zeno account gets the Zeno badge on their picture; the line under the name only says what happens next.
              const onZeno = isOnZeno(p);
              const sub = isPayer
                ? 'Paid the bill'
                : !p.linked && (p.friendId || p.username)
                  ? 'Request sent when you save'
                  : p.email
                    ? `Invite to ${p.email} when you save`
                    : null;
              return (
                <li key={s.index} className="owe-row">
                  <Avatar
                    name={p.name}
                    colourIndex={p.colourIndex}
                    size={30}
                    src={p.isOwner ? myAvatar : p.avatarUrl}
                    onZeno={onZeno}
                  />
                  <span className="owe-text">
                    <strong>
                      {p.isOwner ? `${p.name} (you)` : p.name}
                      {!isPayer && <span className="z-mono"> {owed(s)}</span>}
                    </strong>
                    {sub && <span className={isPayer ? 'good-ink small' : 'z-muted small'}>{sub}</span>}
                  </span>
                  {isPayer && <span className="z-mono strong">{owed(s)}</span>}
                  {!isPayer && (
                    <button
                      type="button"
                      className={`paid-btn ${p.paid ? 'is-paid' : ''}`}
                      aria-pressed={p.paid}
                      aria-label={`${p.name} ${p.paid ? 'has paid' : 'has not paid yet'}`}
                      onClick={() =>
                        update((dd) => ({
                          ...dd,
                          people: dd.people.map((x, k) => (k === s.index ? { ...x, paid: !x.paid } : x)),
                        }))
                      }
                    >
                      {p.paid ? 'Paid' : 'Mark paid'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {input.shares.some((s) => isOnZeno(s.person)) && (
            <p className="zeno-legend z-muted small">
              <ZenoBadge size={18} inline />
              On Zeno: the bill shows up in their app.
            </p>
          )}
        </section>

        <ul className="share-actions plain-list" aria-label="Share to">
          <li>
            <button type="button" onClick={() => openChat('whatsapp')}>
              <Icon name="chat" size={22} stroke={1.7} />
              WhatsApp
            </button>
          </li>
          <li>
            <button type="button" onClick={() => openChat('telegram')}>
              <Icon name="send" size={22} stroke={1.7} />
              Telegram
            </button>
          </li>
          <li>
            <button
              type="button"
              onClick={() => preview && downloadBlob(preview.blob, fileName(d))}
              disabled={!preview}
            >
              <Icon name="download" size={22} stroke={1.7} />
              Save
            </button>
          </li>
          <li>
            <button type="button" onClick={share} disabled={!preview}>
              <Icon name="share" size={22} stroke={1.7} />
              More
            </button>
          </li>
        </ul>
        <ErrorNote message={error} />
        {note && (
          <p className="z-note z-note--good small" role="status">
            {note}
          </p>
        )}
        <p className="z-muted tiny center">
          No payment details are shared. People settle their own way, then you mark them paid.
          {signedIn ? ' Done saves the bill and sends any requests.' : ' Done saves the bill on this phone.'}
        </p>
        <AdSlot placement="share" />
        <ConsentBanner />
      </main>
      <div className="footer-cta">
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          onClick={done}
          disabled={busy}
          aria-busy={busy}
        >
          {busy ? 'Saving…' : 'Done'}
        </button>
      </div>
    </div>
  );
}

/** The story heading for each category: "Dining at McDonald’s", "Shopping at NTUC". */
const STORY_LEAD: Record<string, string> = {
  Dining: 'Dining at',
  Groceries: 'Groceries at',
  Retail: 'Shopping at',
  Transport: 'Ride with',
  Travel: 'Travel with',
  Entertainment: 'Fun at',
};

/** "[Activity] at [shop]", the same wording for every bill; "Bill at" when there's no category. */
export function storyTitle(category: string | null | undefined, merchant: string | null | undefined): string {
  const m = merchant?.trim();
  if (!m) return 'Your bill';
  return `${(category && STORY_LEAD[category]) || 'Bill at'} ${m}`;
}
