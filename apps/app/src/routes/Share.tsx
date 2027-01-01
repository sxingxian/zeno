import { includedLabel, isCounted, isIncludedCharge, sum, withCountedFlags } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, FlowHeader, isOnZeno, PaidTick, ZenoBadge } from '../components/ui';
import { api } from '../lib/clients';
import { billName, computeShares, toBillInput, useDraft, type Draft } from '../lib/draft';
import { config } from '../lib/config';
import { downloadBlob } from '../lib/format';
import { saveLocalBill } from '../lib/guest-store';
import { useMyAvatar, useSession } from '../lib/session';
import { AdSlot, ConsentBanner } from '../lib/ads';
import {
  isTreatedShare,
  owed as owedOn,
  PICTURE_MAX_PEOPLE,
  pictureFits,
  renderShareImage,
  shareCaption,
  shareText,
  type ShareImageInput,
  type ShareSize,
} from '../lib/share-image';
import type { BillDetail } from '../lib/types';
import { useReceiptTax } from '../lib/tax';

/** The bill's own lines: the items, each charge added, and any already in the prices. */
function billLines(d: Draft, taxLabel: string): NonNullable<ShareImageInput['bill']> {
  const r = d.receipt;
  const added = [{ label: 'Items', cents: sum(r.items.map((i) => i.totalCents)) }];
  const included: { label: string; cents: number }[] = [];
  for (const a of r.adjustments) {
    const counted = isCounted(r, a);
    if (isIncludedCharge(a, counted)) {
      included.push({
        label: includedLabel(a, { taxLabel, totalCents: r.totalCents }),
        cents: Math.abs(a.amountCents),
      });
    } else if (counted) added.push({ label: a.label, cents: a.amountCents });
  }
  const items = r.items.map((i) => ({ name: i.name, qty: i.qty, cents: i.totalCents }));
  return { added, included, items };
}

function fileName(d: Draft, ext: 'png' | 'pdf' = 'png'): string {
  const base = (d.receipt.merchant ?? 'bill')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `zeno-${base || 'bill'}.${ext}`;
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
  const { signedIn, me } = useSession();
  // Your own full name from your profile, also on bills saved before names were shown in full.
  const myName = billName(me?.profile?.display_name ?? '') || null;
  const myAvatar = useMyAvatar();
  const navigate = useNavigate();
  const [size, setSize] = useState<ShareSize>('chat');
  // The picture, or for a big group the PDF (with its first page to show).
  const [preview, setPreview] = useState<{ url: string; blob: Blob; pages?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const leaving = useRef(false);
  const receiptTax = useReceiptTax(draft?.receipt.currency);
  const tax = receiptTax.name;

  const input = useMemo<ShareImageInput | null>(() => {
    if (!draft) return null;
    const computed = computeShares(draft);
    const fx = computed.fx;
    const named = (p: Draft['people'][number]) => (p.isOwner && myName ? myName : p.name);
    const shares = computed.shares.map((sh) => ({ ...sh, person: { ...sh.person, name: named(sh.person) } }));
    const payer = draft.people[draft.payerIndex];
    return {
      fx: fx ? { to: fx.to, rate: fx.rate, totalCents: fx.totalCents } : null,
      merchant: draft.receipt.merchant,
      date: draft.receipt.date,
      currency: draft.receipt.currency,
      totalCents: draft.receipt.totalCents,
      shares,
      payerName: payer ? named(payer) : null,
      even: draft.mode === 'even',
      title: storyTitle(draft.category, draft.receipt.merchant),
      // A voucher that was one person's has its own line, so it isn't in everyone's fees.
      feesLabel: withCountedFlags(draft.receipt).some(
        (a) => a.kind === 'discount' && a.counted !== false && !a.credit,
      )
        ? `Discount, service & ${tax}`
        : `Service & ${tax}`,
      discounts: draft.receipt.adjustments.map((a) => a.label),
      bill: billLines(draft, receiptTax.label),
    };
  }, [draft, tax, receiptTax.label, myName]);
  /*
   * Picture or PDF: a PDF when the group is too big for one picture, or when the
   * picture would have to hide items ("+ 3 more"). Story is offered only when
   * it too can show everything.
   */
  const [format, setFormat] = useState<{ pdf: boolean; story: boolean } | null>(null);
  useEffect(() => {
    if (!input) return;
    let alive = true;
    const tooMany = input.shares.length > PICTURE_MAX_PEOPLE;
    (async () => {
      const pdf = tooMany || !(await pictureFits(input, 'chat'));
      const story = !pdf && (await pictureFits(input, 'story'));
      if (alive) setFormat({ pdf, story });
    })().catch(() => {
      if (alive) setFormat({ pdf: tooMany, story: !tooMany });
    });
    return () => {
      alive = false;
    };
  }, [input]);
  const asPdf = format?.pdf ?? (input?.shares.length ?? 0) > PICTURE_MAX_PEOPLE;
  const storyOk = format?.story ?? true;
  const shown: ShareSize = storyOk ? size : 'chat';

  useEffect(() => {
    if (!input || !format) return;
    let alive = true;
    let url: string | null = null;
    const t = window.setTimeout(() => {
      const made = asPdf
        ? import('../lib/share-pdf')
            .then(({ renderSharePdf }) => renderSharePdf(input))
            .then((r) => ({
              show: r.firstPage,
              blob: r.pdf,
              pages: r.pages,
            }))
        : renderShareImage(input, shown).then((blob) => ({ show: blob, blob, pages: undefined }));
      made
        .then(({ show, blob, pages }) => {
          if (!alive) return;
          url = URL.createObjectURL(show);
          setPreview({ url, blob, pages });
        })
        .catch(() => setPreview(null));
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(t);
      if (url) URL.revokeObjectURL(url);
    };
  }, [input, shown, asPdf, format]);

  // After Done or Back clears the draft, don't bounce to History while the router moves on.
  if (!draft || !input) return leaving.current ? null : <Navigate to="/history" replace />;
  const d = draft;
  const owed = (sh: (typeof input.shares)[number]) => owedOn(input, sh);
  const title = d.receipt.merchant ?? 'Your bill';
  const heading = storyTitle(d.category, d.receipt.merchant);
  const kind = asPdf ? 'PDF' : 'image';
  const sharedFile = (blob: Blob) =>
    new File([blob], fileName(d, asPdf ? 'pdf' : 'png'), { type: asPdf ? 'application/pdf' : 'image/png' });

  async function share() {
    if (!preview || !input) return;
    setError(null);
    const file = sharedFile(preview.blob);
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title, text: shareCaption(input, { pdf: asPdf }) });
      } else if (navigator.share) {
        await navigator.share({ title, text: shareText(input) });
      } else {
        downloadBlob(preview.blob, file.name);
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(`Sharing didn’t work here. Save the ${kind} instead.`);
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
    const file = sharedFile(preview.blob);
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title, text: shareCaption(input, { pdf: asPdf }) });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    downloadBlob(preview.blob, file.name);
    // The file goes in by hand, so the chat gets the short message. Telegram adds the link itself.
    const url =
      app === 'whatsapp'
        ? `https://wa.me/?text=${encodeURIComponent(shareCaption(input, { pdf: asPdf }))}`
        : `https://t.me/share/url?url=${encodeURIComponent(config.siteUrl)}&text=${encodeURIComponent(shareCaption(input, { pdf: asPdf, link: false }))}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setNote(`The ${kind} is saved. Attach it in the chat that just opened.`);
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
          <div className={`share-preview ${asPdf ? 'pdf' : shown}`}>
            {preview ? (
              <>
                <img
                  src={preview.url}
                  alt={`${asPdf ? 'First page of the PDF' : 'Share image'}: ${input.shares
                    .map((s) => `${s.person.name} ${owed(s)}`)
                    .join(', ')}`}
                />
                {asPdf && preview.pages != null && (
                  <span className="pdf-badge">
                    PDF · {preview.pages} {preview.pages === 1 ? 'page' : 'pages'}
                  </span>
                )}
              </>
            ) : (
              <span className="z-spinner" role="status" aria-label={`Making the ${kind}`} />
            )}
          </div>
          <figcaption className="share-caption">
            <span className="z-eyebrow">{asPdf ? 'Itemised PDF' : 'Share image'}</span>
            <span className="z-display share-title">{heading}</span>
            {asPdf ? (
              <span className="z-muted small">
                {input.shares.length > PICTURE_MAX_PEOPLE
                  ? `${input.shares.length} people won’t fit in one picture, so this bill is shared as a PDF with every item listed.`
                  : 'Too many items for one picture, so this bill is shared as a PDF with every item listed.'}
              </span>
            ) : (
              <>
                <span className="z-muted small">
                  Itemised, with everyone’s full name. Looks the same in light or dark mode.
                </span>
                {storyOk && (
                  <div className="z-seg" role="group" aria-label="Image size">
                    <button type="button" aria-pressed={shown === 'chat'} onClick={() => setSize('chat')}>
                      Chat
                    </button>
                    <button type="button" aria-pressed={shown === 'story'} onClick={() => setSize('story')}>
                      Story
                    </button>
                  </div>
                )}
              </>
            )}
          </figcaption>
        </figure>

        <section className="z-card owes" aria-label="Who owes">
          <ul className="plain-list">
            {input.shares.map((s) => {
              const isPayer = s.index === d.payerIndex;
              const p = s.person;
              // Someone with a Zeno account gets the Zeno badge on their picture; the line under the name only says what happens next.
              const onZeno = isOnZeno(p);
              // Paid or not first, then what happens when the bill is saved.
              const next =
                !p.linked && (p.friendId || p.username)
                  ? 'request sent when you save'
                  : p.email
                    ? `invite to ${p.email} when you save`
                    : null;
              const nothing = s.shareCents === 0;
              const status = isPayer
                ? 'Paid the bill'
                : isTreatedShare(s)
                  ? 'Nothing to pay'
                  : p.paid
                    ? s.shareCents < 0
                      ? 'Paid back'
                      : 'Paid'
                    : s.shareCents < 0
                      ? 'To get back'
                      : nothing
                        ? 'Nothing to pay'
                        : 'To pay';
              const sub = next && !isPayer ? `${status} · ${next}` : status;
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
                    <strong className="owe-name">{p.isOwner ? `${p.name} (you)` : p.name}</strong>
                    <span className={isPayer || p.paid ? 'good-ink small' : 'z-muted small'}>{sub}</span>
                  </span>
                  <span className={`owe-amt amt${p.paid || isPayer ? ' is-settled' : ''}`}>{owed(s)}</span>
                  {isPayer ? (
                    <PaidTick paid payer name={p.name} />
                  ) : nothing ? (
                    <span className="paid-tick-space" aria-hidden="true" />
                  ) : (
                    <PaidTick
                      paid={p.paid}
                      name={p.name}
                      onToggle={() =>
                        update((dd) => ({
                          ...dd,
                          people: dd.people.map((x, k) => (k === s.index ? { ...x, paid: !x.paid } : x)),
                        }))
                      }
                    />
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
              onClick={() => preview && downloadBlob(preview.blob, fileName(d, asPdf ? 'pdf' : 'png'))}
              disabled={!preview}
            >
              <Icon name="download" size={22} stroke={1.7} />
              {asPdf ? 'Save PDF' : 'Save'}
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
