import { formatMoney } from '@zeno/core';
import { Monkey } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router';
import { ClaimList, ShareReceipt } from '../components/claim';
import { GuestLimit } from '../components/GuestLimit';
import { Icon } from '../components/Icon';
import { discountNoun } from '../components/extras';
import { Avatar, ErrorNote, Spinner } from '../components/ui';
import { api } from '../lib/clients';
import { config } from '../lib/config';
import { NAME_MAX } from '../lib/draft';
import { formatDate, titleCaseInput } from '../lib/format';
import { listNames } from '../lib/extras';
import {
  isTreated,
  linkTotals,
  owedText,
  useLinkView,
  withPick,
  forgetLater,
  joinLater,
  laterToken,
  type LinkView,
  type PickMode,
} from '../lib/links';
import { guestError, isGuestLimit } from '../lib/guest-start';
import { useSession } from '../lib/session';
import { languageOf } from '../lib/translate';
import { useTurnstile } from '../lib/turnstile';

const KEY = 'zeno-join';

/**
 * The link's token is in the address after '#', which browsers never send to a
 * server. It's moved out of the address bar at once, so it doesn't end up in
 * screenshots or a shared address, and kept for this tab only.
 */
export function takeToken(): string | null {
  const hash = window.location.hash.slice(1);
  if (/^[A-Za-z0-9_-]{40,60}$/.test(hash)) {
    try {
      sessionStorage.setItem(KEY, hash);
    } catch {
      /* storage off: it lives in memory for this visit */
    }
    window.history.replaceState(window.history.state, '', '/join');
    return hash;
  }
  try {
    return sessionStorage.getItem(KEY) ?? laterToken();
  } catch {
    return laterToken();
  }
}

/** What a friend sees: pick a name, tap items, see the share, say it's paid. No account needed. */
export function Join() {
  const { ready, session, startGuest } = useSession();
  const [token, setToken] = useState<string | null>(takeToken);
  const { element, getToken } = useTurnstile(ready && !session);
  const [startError, setStartError] = useState<{ full: boolean; text: string } | null>(null);
  const starting = useRef(false);

  // Another link opened in the same tab.
  useEffect(() => {
    const on = () => {
      const t = takeToken();
      if (t) setToken(t);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const begin = useCallback(async () => {
    if (starting.current) return;
    starting.current = true;
    setStartError(null);
    try {
      const captcha = await getToken();
      await startGuest(captcha || undefined);
    } catch (e) {
      setStartError({ full: isGuestLimit(e), text: guestError(e).text });
    } finally {
      starting.current = false;
    }
  }, [getToken, startGuest]);

  // A short guest session, checked for bots by Supabase, so picks belong to one phone.
  useEffect(() => {
    if (ready && !session && token) void begin();
  }, [ready, session, token, begin]);

  if (!token) return <Closed text="Open the link from your friend’s message again, or scan their code." />;
  if (!session)
    return (
      <JoinShell>
        {startError?.full ? (
          <GuestLimit
            toDo="open the bill"
            next="/join"
            onAccount={() => joinLater(token)}
            onRetry={() => void begin()}
          />
        ) : startError ? (
          <div className="join-wait">
            <ErrorNote message={startError.text} />
            <button type="button" className="z-btn" onClick={() => void begin()}>
              Try again
            </button>
          </div>
        ) : (
          <Spinner label="Opening the bill" />
        )}
        {element}
      </JoinShell>
    );
  return <JoinBill key={token} token={token} />;
}

function JoinBill({ token }: { token: string }) {
  const fetchView = useCallback(
    (rev?: number) => api.post<LinkView | { unchanged: true }>('/v1/join/view', { token, rev }),
    [token],
  );
  const { view, error, closed, change } = useLinkView(fetchView);
  // Here now: nothing left waiting for after a sign-up.
  useEffect(forgetLater, []);
  const [renaming, setRenaming] = useState(false);
  /** After the lock: looking at the share of a name that's in use on another phone. */
  const [looking, setLooking] = useState<string | null>(null);
  const totals = useMemo(() => (view ? linkTotals(view) : null), [view]);

  if (closed) return <Closed text="Ask whoever paid to send you a new one." />;
  if (!view || !totals)
    return (
      <JoinShell>{error ? <ErrorNote message={error} /> : <Spinner label="Opening the bill" />}</JoinShell>
    );
  // You opened your own link: back to your side of it.
  if (view.isOwner && view.id) return <Navigate to={`/tap/${view.id}`} replace />;

  const payer = view.people.find((p) => p.isPayer) ?? view.people.find((p) => p.isOwner);
  const payerName = payer?.name ?? 'Someone';
  const mine = totals.shares.find((s) => s.person.isYou);
  const merchant = view.receipt.merchant ?? 'Receipt';

  async function takeName(body: { person: string } | { name: string }) {
    if (await change(null, () => api.post<LinkView>('/v1/join/name', { token, ...body }))) {
      setRenaming(false);
      setLooking(null);
      window.scrollTo({ top: 0 });
    }
  }
  const mark = (what: 'done' | 'paid', on: boolean) =>
    change(null, () => api.post<LinkView>('/v1/join/mark', { token, what, on }));

  // ---- B1: which one is you?
  const seen = looking ? totals.shares.find((s) => s.person.id === looking) : undefined;
  if ((!mine || renaming) && !seen)
    return (
      <JoinShell>
        <main className="join-main join-narrow">
          <article className="z-paper join-bill" aria-label="The bill">
            <p className="join-payer">
              <Avatar name={payerName} colourIndex={payer?.colourIndex ?? 0} size={34} paid />
              {payerName} paid
            </p>
            <h1 className="z-display">{merchant}</h1>
            <p className="join-facts">
              <span>
                {view.receipt.date
                  ? `${formatDate(view.receipt.date, { weekday: 'short', day: 'numeric', month: 'short' })}, `
                  : ''}
                {view.receipt.items.length} {view.receipt.items.length === 1 ? 'item' : 'items'}
              </span>
              <strong>{formatMoney(view.receipt.totalCents, view.receipt.currency)}</strong>
            </p>
          </article>
          <h2 className="z-display page-lead">Which one is you?</h2>
          <ErrorNote message={error} />
          <ul className="plain-list name-list">
            {view.people
              .filter((p) => !p.isOwner)
              .map((p) => {
                const locked = view.state === 'locked';
                const usable = p.isYou || !p.taken || locked;
                const sub = p.isYou
                  ? 'This is you now'
                  : p.taken
                    ? locked
                      ? 'See this share'
                      : 'Already tapping on another phone'
                    : locked
                      ? 'See your share'
                      : 'Tap to start';
                const inner = (
                  <>
                    <Avatar name={p.name} colourIndex={p.colourIndex} size={44} />
                    <span className="owe-text">
                      <strong className="name-big">{p.name}</strong>
                      <span className="z-muted small">{sub}</span>
                    </span>
                  </>
                );
                return (
                  <li key={p.id}>
                    {usable ? (
                      <button
                        type="button"
                        className="name-row"
                        onClick={() => {
                          if (p.isYou) setRenaming(false);
                          else if (p.taken) setLooking(p.id);
                          else void takeName({ person: p.id });
                        }}
                      >
                        {inner}
                        <span className="name-go" aria-hidden="true">
                          <Icon name="back" size={18} stroke={2} />
                        </span>
                      </button>
                    ) : (
                      <div className="name-row is-taken">{inner}</div>
                    )}
                  </li>
                );
              })}
          </ul>
          {view.state === 'open' && <AddName onAdd={(name) => void takeName({ name })} />}
          <p className="fine-print">
            <Icon name="shieldcheck" size={20} />
            <span>
              No app or account needed. We keep your first name and what you tap with this bill.{' '}
              <a href={`${config.siteUrl}/privacy`} target="_blank" rel="noopener">
                Privacy policy
              </a>
            </span>
          </p>
        </main>
      </JoinShell>
    );

  const share = seen ?? mine!;
  const you = (
    <button
      type="button"
      className="you-chip"
      aria-label={`You are ${share.person.name}. Change name`}
      onClick={() => {
        setLooking(null);
        setRenaming(true);
      }}
    >
      <Avatar name={share.person.name} colourIndex={share.person.colourIndex} size={30} />
      {share.person.name}
    </button>
  );

  // ---- B5: locked
  if (view.state === 'locked') {
    const isPayer = share.person.isPayer;
    const treated = isTreated(share);
    const treat = share.extras.find((e) => e.kind === 'treated');
    const voucher = share.extras.find((e) => e.kind === 'voucher');
    /** Money the payer gives them: what was left of their voucher. */
    const back = share.cents < 0 && !isPayer;
    const owes = !isPayer && !treated && share.cents > 0;
    return (
      <JoinShell right={you}>
        <main className="join-main join-narrow with-footer">
          <div className="lead-block">
            <h1 className="z-display page-lead">
              {isPayer
                ? 'You paid this one'
                : treated && !seen
                  ? `It’s on them, ${share.person.name}`
                  : share.cents === 0
                    ? `${seen ? `${share.person.name} has` : 'You have'} nothing to pay`
                    : back
                      ? share.person.paid
                        ? 'You’re all paid up'
                        : `${payerName} owes ${seen ? share.person.name : 'you'} ${owedText(view, share)}`
                      : seen
                        ? `${share.person.name} owes ${payerName} ${owedText(view, share)}`
                        : share.person.paid
                          ? 'You’re all paid up'
                          : `You owe ${payerName} ${owedText(view, share)}`}
            </h1>
            <p className="z-muted">
              {treated && treat && !seen
                ? `${listNames(treat.people.map((i) => view.people[i]?.name ?? ''))} ${treat.people.length === 1 ? 'is' : 'are'} treating you. There’s nothing to pay.`
                : 'The bill is locked, so this is final.'}
            </p>
          </div>
          <ErrorNote message={error} />
          <ShareReceipt view={view} share={share} />
          {treated && (
            <p className="fine-print">
              <Icon name="gift" size={20} />
              <span>Prices are left out here, because it’s a treat.</span>
            </p>
          )}
          {voucher && !seen && !treated && (
            <p className="fine-print">
              <Icon name="tag" size={20} />
              <span>
                {formatMoney(-voucher.cents, view.receipt.currency)} went to you, because it was your{' '}
                {discountNoun(view.receipt.adjustments[voucher.adjustment ?? -1]?.label ?? '')}.
              </span>
            </p>
          )}
          {owes && !seen && !share.person.paid && (
            <p className="fine-print fine-print--ink">
              <Icon name="chat" size={20} />
              <span>How to pay: check {payerName}’s message, or just ask.</span>
            </p>
          )}
        </main>
        <div className="join-foot z-stack">
          {owes &&
            !seen &&
            !share.person.paid &&
            (share.person.saidPaid ? (
              <div className="said-note" role="status">
                <Icon name="check" size={20} stroke={2.2} />
                <span>{payerName} will tick it off once it arrives.</span>
                <button type="button" className="link-btn" onClick={() => void mark('paid', false)}>
                  Undo
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="z-btn z-btn--block z-btn--lg"
                onClick={() => void mark('paid', true)}
              >
                I’ve paid
              </button>
            ))}
          <Link to="/" className="join-promo">
            <Monkey width={52} height={52} className="only-day" />
            <Monkey width={52} height={52} night className="only-night" />
            <span>
              <strong>{treated ? 'Your turn to treat next time?' : 'Your turn to pay next time?'}</strong>
              <span>Scan it with Zeno, free</span>
            </span>
          </Link>
        </div>
      </JoinShell>
    );
  }

  // ---- B4: done, waiting for the lock
  if (share.person.done)
    return (
      <JoinShell right={you}>
        <main className="join-main join-narrow with-footer">
          <h1 className="z-display page-lead">Thanks, {share.person.name}</h1>
          <ErrorNote message={error} />
          <ShareReceipt view={view} share={share} />
          <section className="z-card hold-card">
            <Icon name="history" size={22} />
            <div>
              <h2>Hold off paying for now</h2>
              <p className="z-muted small">
                The bill gets locked once everyone has tapped. Your share can still change if someone joins a
                shared dish. This page updates by itself.
              </p>
            </div>
          </section>
        </main>
        <div className="join-foot">
          <button
            type="button"
            className="z-btn z-btn--block z-btn--lg z-btn--ghost"
            onClick={() => void mark('done', false)}
          >
            Change what I had
          </button>
        </div>
      </JoinShell>
    );

  // ---- B2: tap what you had
  const pick = (item: number, p: PickMode) =>
    void change(
      (v) => withPick(v, share.person.id, item, p),
      () => api.post<LinkView>('/v1/join/pick', { token, person: share.person.id, item, ...p }),
    );
  const cur = view.receipt.currency;
  const parts = [
    `Items ${formatMoney(share.itemsCents, cur, { symbol: false })}`,
    ...share.fees.map((f) => `${shortFee(f.label)} ${formatMoney(f.amountCents, cur, { symbol: false })}`),
    ...share.extras.map(
      (e) =>
        `${e.kind === 'voucher' || e.kind === 'rest' ? discountNoun(view.receipt.adjustments[e.adjustment ?? -1]?.label ?? '') : e.kind === 'treating' ? 'treat' : 'treated'} ${formatMoney(e.cents, cur, { symbol: false })}`,
    ),
  ];
  const language = view.receipt.translated ? languageOf(view.receipt) : null;
  return (
    <JoinShell right={you}>
      <div className="join-claim">
        <main className="join-main">
          <div className="lead-block">
            <h1 className="z-display page-lead">Tap what you had</h1>
            <p className="z-muted">
              {merchant} · {payerName} paid
              {view.receipt.translated &&
                `. Item names have been translated${language?.name ? ` from ${language.name}` : ''}. The original names are shown below them.`}
            </p>
          </div>
          <ErrorNote message={error} />
          <ClaimList view={view} personId={share.person.id} onPick={pick} />
        </main>
        <section className="claim-total" aria-label="Your share">
          <div className="claim-total-line">
            <span>
              <span className="strong">{share.cents < 0 ? 'You get back, so far' : 'Your share so far'}</span>
              <span className="z-muted claim-parts">{parts.join(' · ')}</span>
            </span>
            <span className="claim-sum amt" aria-live="polite">
              {isTreated(share) ? 'Treated' : owedText(view, share)}
            </span>
          </div>
          <button
            type="button"
            className="z-btn z-btn--block z-btn--lg"
            disabled={share.lines.length === 0}
            onClick={async () => {
              if (await mark('done', true)) window.scrollTo({ top: 0 });
            }}
          >
            I’m done
          </button>
        </section>
      </div>
    </JoinShell>
  );
}

/** "Service charge 10%" → "service": the amount follows, so the rate only adds noise. */
function shortFee(label: string): string {
  const t = label.replace(/\s*\(?\d+(\.\d+)?\s*%\)?/g, '').trim() || label;
  return /^service charge$/i.test(t) ? 'service' : t;
}

function AddName({ onAdd }: { onAdd: (name: string) => void }) {
  const [name, setName] = useState('');
  return (
    <form
      className="add-name"
      onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim().replace(/\s+/g, ' ');
        if (n) onAdd(n);
      }}
    >
      <label className="z-sr" htmlFor="join-name">
        Your first name
      </label>
      <input
        id="join-name"
        className="z-input"
        placeholder="Not listed? Your first name"
        autoComplete="given-name"
        maxLength={NAME_MAX}
        value={name}
        onChange={(e) => titleCaseInput(e, setName)}
      />
      <button className="z-btn" disabled={!name.trim()}>
        Add me
      </button>
    </form>
  );
}

export function JoinShell({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="join">
      <header className="join-top">
        <span className="z-logo" role="img" aria-label="Zeno">
          <Monkey width={30} height={30} className="only-day" />
          <Monkey width={30} height={30} night className="only-night" />
          <span className="z-logo-word" aria-hidden="true">
            zeno
          </span>
        </span>
        {right}
      </header>
      {children}
    </div>
  );
}

function Closed({ text }: { text: string }) {
  return (
    <JoinShell>
      <main className="join-closed">
        <Monkey width={140} height={140} className="only-day" />
        <Monkey width={140} height={140} night className="only-night" />
        <h1 className="z-display">This link has closed</h1>
        <p>{text}</p>
      </main>
      <div className="join-foot">
        <Link to="/" className="z-btn z-btn--block z-btn--lg z-btn--ghost">
          <Icon name="scan" /> Split my own bill
        </Link>
      </div>
    </JoinShell>
  );
}
