import { includedLabel, isCounted, isIncludedCharge, sum } from '@zeno/core';
import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router';
import { SendRow } from '../components/SendRow';
import { ErrorNote, FlowHeader } from '../components/ui';
import { useGoBack } from '../lib/back';
import { api } from '../lib/clients';
import { billName, computeShares, toBillInput, useDraft, type Draft } from '../lib/draft';
import { config } from '../lib/config';
import { downloadBlob } from '../lib/format';
import { saveLocalBill } from '../lib/guest-store';
import { useSession } from '../lib/session';
import { AdSlot, ConsentBanner } from '../lib/ads';
import {
  feesLabel,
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
import { listNames } from '../lib/extras';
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
  const { draft, clear } = useDraft();
  const { signedIn, me } = useSession();
  // Your own full name from your profile, also on bills saved before names were shown in full.
  const myName = billName(me?.profile?.display_name ?? '') || null;
  const goBack = useGoBack();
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
      feesLabel: feesLabel(draft.receipt, tax),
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
  if (!draft || !input) return leaving.current ? null : <Navigate to="/home" replace />;
  const d = draft;
  const owed = (sh: (typeof input.shares)[number]) => owedOn(input, sh);
  const title = d.receipt.merchant ?? 'Your bill';
  const kind = asPdf ? 'PDF' : 'picture';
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
      goBack(path, warnings.length ? { warnings } : undefined);
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    } finally {
      setBusy(false);
    }
  }

  const asks = input.shares
    .filter((s) => s.index !== d.payerIndex && !s.person.linked)
    .filter((s) => s.person.friendId || s.person.username || s.person.email)
    .map((s) => s.person.name);

  return (
    <div className="screen share-screen">
      <FlowHeader
        title="Ready to send"
        step={3}
        onBack={() => {
          // Opened from a saved bill: Back returns to that bill.
          if (d.editing?.entry === 'share') {
            const to = d.editing.returnTo;
            leaving.current = true;
            if (!d.dirty) clear();
            goBack(to);
          } else goBack('/split');
        }}
      />
      <div className={`share-stage is-${asPdf ? 'pdf' : shown}`}>
        {preview ? (
          <figure>
            <img
              src={preview.url}
              alt={`${asPdf ? 'First page of the PDF' : 'The picture'}: ${input.shares
                .map((s) => `${s.person.name} ${owed(s)}`)
                .join(', ')}`}
            />
            {asPdf && preview.pages != null && (
              <figcaption>
                {preview.pages} {preview.pages === 1 ? 'page' : 'pages'}
              </figcaption>
            )}
          </figure>
        ) : (
          <span className="z-spinner" role="status" aria-label={`Making the ${kind}`} />
        )}
      </div>
      <main className="screen-main with-footer">
        {asPdf ? (
          <p className="z-muted small center">
            {input.shares.length > PICTURE_MAX_PEOPLE
              ? `${input.shares.length} people don’t fit in one picture, so this is a PDF.`
              : 'There are too many items for one picture, so this is a PDF.'}
          </p>
        ) : (
          storyOk && (
            <div className="z-seg" role="group" aria-label="Shape of the picture">
              <button type="button" aria-pressed={shown === 'chat'} onClick={() => setSize('chat')}>
                For a chat
              </button>
              <button type="button" aria-pressed={shown === 'story'} onClick={() => setSize('story')}>
                For a story
              </button>
            </div>
          )
        )}
        <SendRow
          onChat={(app) => void openChat(app)}
          disabled={!preview}
          middle={{
            icon: 'download',
            label: asPdf ? 'Save PDF' : 'Save',
            go: () => preview && downloadBlob(preview.blob, fileName(d, asPdf ? 'pdf' : 'png')),
          }}
          onMore={() => void share()}
        />
        <ErrorNote message={error} />
        {note && (
          <p className="z-note z-note--good small" role="status">
            {note}
          </p>
        )}
        {signedIn && asks.length > 0 && (
          <p className="hint-line center">
            Done also sends {listNames(asks)} a request to accept this bill.
          </p>
        )}
        <AdSlot placement="share" />
        <ConsentBanner />
      </main>
      <div className="footer-cta">
        <button type="button" className="z-btn z-btn--block" onClick={done} disabled={busy} aria-busy={busy}>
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
