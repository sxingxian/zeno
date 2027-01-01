import { formatMoney } from '@zeno/core';
import { Monkey } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router';
import { ClaimList, ShareReceipt } from '../components/claim';
import { GuestLimit } from '../components/GuestLimit';
import { Icon } from '../components/Icon';
import { discountNoun } from '../components/extras';
import { PeekPage } from '../components/Peek';
import { colourVar } from '../components/people';
import { Avatar, ErrorNote, Spinner, initialOf } from '../components/ui';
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
          <Still title="That didn’t open" text={startError.text}>
            <button type="button" className="z-btn z-btn--block" onClick={() => void begin()}>
              Try again
            </button>
          </Still>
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
      <JoinShell>
        {error ? <Still title="That didn’t open" text={error} /> : <Spinner label="Opening the bill" />}
      </JoinShell>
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
        <div className="head-title join-head">
          <h1>Which one is you?</h1>
          <p>
            {merchant}
            {view.receipt.date
              ? `, ${formatDate(view.receipt.date, { day: 'numeric', month: 'short' })}`
              : ''}
            . {payerName} paid {formatMoney(view.receipt.totalCents, view.receipt.currency)}.
          </p>
        </div>
        <main className="screen-main">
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
                    <span className="pal-face" aria-hidden="true">
                      {initialOf(p.name)}
                    </span>
                    <span className="pal-text">
                      <strong>{p.name}</strong>
                      <span>{sub}</span>
                    </span>
                  </>
                );
                return (
                  <li key={p.id}>
                    {usable ? (
                      <button
                        type="button"
                        className="pal"
                        style={{ background: colourVar(p.colourIndex) }}
                        onClick={() => {
                          if (p.isYou) setRenaming(false);
                          else if (p.taken) setLooking(p.id);
                          else void takeName({ person: p.id });
                        }}
                      >
                        {inner}
                        <span className="chev-r" style={{ color: 'inherit' }} aria-hidden="true">
                          <Icon name="back" size={18} stroke={2} />
                        </span>
                      </button>
                    ) : (
                      <div className="pal is-taken">{inner}</div>
                    )}
                  </li>
                );
              })}
          </ul>
          {view.state === 'open' && <AddName onAdd={(name) => void takeName({ name })} />}
          <div className="grow" />
          <p className="z-muted small" style={{ margin: 0 }}>
            No app or account needed. We keep your first name and what you tap with this bill, nothing else.{' '}
            <a href={`${config.siteUrl}/privacy`} target="_blank" rel="noopener">
              Privacy policy
            </a>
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
    const name = share.person.name;
    /** Nothing left to do here. */
    const settled = isPayer || treated || share.cents === 0 || share.person.paid;
    const words = isPayer
      ? 'You paid this one'
      : treated && !seen
        ? `It’s on them, ${name}`
        : share.cents === 0
          ? `${seen ? `${name} has` : 'You have'} nothing to pay`
          : seen
            ? `${name} has paid`
            : 'You’re all paid up';
    const big =
      settled && !(seen && owes && !share.person.paid)
        ? null
        : {
            words: back
              ? `${payerName} owes ${seen ? name : 'you'}`
              : seen
                ? `${name} owes ${payerName}`
                : `You owe ${payerName}`,
            amount: owedText(view, share),
          };
    return (
      <JoinShell right={you}>
        {settled && !seen ? (
          <PeekPage awake={treated} size={200} />
        ) : (
          <div className="head-title join-head">
            {big ? (
              <h1 className="is-sum">
                <span>{big.words}</span>
                <span className={`big-money${big.amount.length > 9 ? ' is-long' : ''}`}>{big.amount}</span>
              </h1>
            ) : (
              <h1>{words}</h1>
            )}
            {!big && <p>The bill is locked, so this is final.</p>}
          </div>
        )}
        <main className="screen-main">
          {settled && !seen && (
            <div>
              <h1>{words}</h1>
              <p className="z-muted" style={{ margin: '8px 0 0', fontSize: 16 }}>
                {treated && treat
                  ? `${listNames(treat.people.map((i) => view.people[i]?.name ?? ''))} ${treat.people.length === 1 ? 'is' : 'are'} treating you. There’s nothing to pay for ${merchant}.`
                  : share.cents > 0
                    ? `${owedText(view, share)} to ${payerName} for ${merchant}.`
                    : `For ${merchant}.`}
              </p>
            </div>
          )}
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
          <div className="grow" />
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
            <Monkey width={40} height={40} className="only-day" />
            <Monkey width={40} height={40} night className="only-night" />
            <span>
              {treated ? 'Treating next time?' : 'Paying next time?'} <strong>Use Zeno, free</strong>
            </span>
          </Link>
        </main>
      </JoinShell>
    );
  }

  // ---- B4: done, waiting for the lock
  if (share.person.done)
    return (
      <JoinShell right={you}>
        <div className="head-title join-head">
          <h1>Thanks, {share.person.name}</h1>
          <p>Hold off paying for now.</p>
        </div>
        <main className="screen-main">
          <ErrorNote message={error} />
          <ShareReceipt view={view} share={share} />
          <p className="z-muted" style={{ margin: 0 }}>
            {payerName} locks the bill once everyone has picked. Your share can still change if someone joins
            a shared dish. This page updates by itself.
          </p>
          <div className="grow" />
          <button
            type="button"
            className="z-btn z-btn--block z-btn--ghost"
            onClick={() => void mark('done', false)}
          >
            Change what I had
          </button>
        </main>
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
        <main className="claim-main">
          <div className="head-title">
            <h1>Tap what you had</h1>
            <p>
              {merchant}, {payerName} paid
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
              <span className="z-muted claim-parts">{parts.join(', ')}</span>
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
      <label className="section-label" htmlFor="join-name">
        Not listed?
      </label>
      <input
        id="join-name"
        className="z-input"
        placeholder="Your first name"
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
    <div className="screen join">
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

/** Peek, a few words, and at most one thing to do. */
function Still({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <>
      <PeekPage size={210} />
      <main className="screen-main">
        <h1>{title}</h1>
        <p>{text}</p>
        {children}
      </main>
    </>
  );
}

function Closed({ text }: { text: string }) {
  return (
    <JoinShell>
      <Still title="This link has closed" text={text}>
        <Link to="/" className="z-btn z-btn--block">
          <Icon name="frame" size={21} /> Split my own bill
        </Link>
      </Still>
    </JoinShell>
  );
}
