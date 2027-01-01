import {
  combineBills,
  formatMoney,
  matchPeople,
  sum,
  validRate,
  type Combined,
  type MatchAnswers,
  type PersonGroup,
} from '@zeno/core';
import { ApiRequestError, Monkey, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { PayLine } from '../components/claim';
import { useInDesk } from '../components/desk';
import { Icon } from '../components/Icon';
import { Avatar, ErrorNote, FlowHeader, PageHeader, Sheet, SkeletonList } from '../components/ui';
import { useGoBack } from '../lib/back';
import { api } from '../lib/clients';
import {
  billsTitle,
  breakdown,
  combinedText,
  currencyName,
  inOneCurrency,
  loadChosen,
  markAllPaid,
  nettingNote,
  onlyCreditor,
  personLabel,
  renderCombinedImage,
  resultTitle,
  unpaidLines,
  type ChosenBill,
} from '../lib/combine';
import { billName, computeShares } from '../lib/draft';
import { downloadBlob, shortDay } from '../lib/format';
import { listLocalBills } from '../lib/guest-store';
import { openChat, readPayLine } from '../lib/links';
import { useSession } from '../lib/session';
import type { MyBill } from '../lib/types';

/** As many as the API adds up at once. */
const MAX_BILLS = 20;
const PAGE = 50;

interface Choice {
  id: string;
  local: boolean;
  label: string;
  sub: string;
  sortKey: string;
  currency: string;
  cents: number;
}

const failed = (e: unknown) => errorMessage(e instanceof ApiRequestError ? e.code : 'network');

/** Travels with the page's history entry, so Back, a reload or turning the screen keep your choices. */
interface Kept {
  picked?: Choice[];
  answers?: MatchAnswers;
}
const NO_ANSWERS: MatchAnswers = { same: [], different: [] };
const NO_PICKS: Choice[] = [];

/** Several bills, one total each: choose the bills, check who is who, see what everyone owes, share it. */
export function Combine() {
  const { ready, session, me } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const kept = (location.state ?? {}) as Kept;
  const picked = kept.picked ?? NO_PICKS;
  const answers = kept.answers ?? NO_ANSWERS;
  const step = new URLSearchParams(location.search).get('step');

  const [loaded, setLoaded] = useState<{ key: string; bills: ChosenBill[] } | null>(null);
  const [rates, setRates] = useState<{ to: string; of: Record<string, number> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const myName = billName(me?.profile?.display_name ?? '');
  const key = picked.map((p) => p.id).join();
  const bills = loaded?.key === key ? loaded.bills : null;

  const load = useCallback(async () => {
    const got = await loadChosen(
      picked.filter((p) => !p.local).map((p) => p.id),
      picked.filter((p) => p.local).map((p) => p.id),
      myName,
    );
    // Deleted, or no longer shared with you, since the list was loaded.
    if (got.length < 2) throw new ApiRequestError(404, 'not_found', {});
    setLoaded({ key, bills: got });
    return got;
  }, [picked, key, myName]);

  // A later step opened afresh (a reload, or the phone layout turning into the desktop one).
  const missing = !!step && !!session && picked.length > 1 && !bills;
  useEffect(() => {
    if (missing) load().catch((e) => setError(failed(e)));
  }, [missing, load]);

  const matching = useMemo(() => (bills ? matchPeople(bills, answers) : null), [bills, answers]);
  const shown = useMemo(
    () => (bills && rates ? inOneCurrency(bills, rates.to, rates.of) : bills),
    [bills, rates],
  );
  const results = useMemo(
    () => (shown && matching ? combineBills(shown, matching.groups) : null),
    [shown, matching],
  );

  const go = (to: string, next: MatchAnswers = answers) => {
    navigate(`/combine?step=${to}`, { state: { picked, answers: next } satisfies Kept });
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  if (ready && !session) return <Navigate to="/" replace />;
  if (!step)
    return (
      <Choose
        picked={picked}
        onPick={(p) => navigate('/combine', { replace: true, state: { picked: p } satisfies Kept })}
        onNext={async () => {
          const got = await load();
          setRates(null);
          go(matchPeople(got).questions.length > 0 ? 'match' : 'totals', NO_ANSWERS);
        }}
      />
    );
  if (picked.length < 2) return <Navigate to="/combine" replace />;
  if (!bills || !shown || !matching || !results)
    return (
      <div className="screen">
        <FlowHeader title={`Combine ${picked.length} bills`} />
        <main className="screen-main">
          {error ? <ErrorNote message={error} /> : <SkeletonList rows={4} label="Adding up" />}
        </main>
      </div>
    );

  if (step === 'match') {
    const q = matching.questions[0];
    if (!q) return <Navigate to="/combine?step=totals" replace state={kept} />;
    // The name on more bills is the one they know.
    const question: [PersonGroup, PersonGroup] = q[1].billIds.length > q[0].billIds.length ? [q[1], q[0]] : q;
    return (
      <Match
        bills={bills}
        groups={matching.groups}
        question={question}
        left={matching.questions.length}
        answered={answers.same.length + answers.different.length > 0}
        onAnswer={(same) => {
          const pair: [string, string] = [question[0].refs[0]!, question[1].refs[0]!];
          const next = same
            ? { ...answers, same: [...answers.same, pair] }
            : { ...answers, different: [...answers.different, pair] };
          // Back from the totals returns to the last question, so a wrong tap can be put right.
          if (matchPeople(bills, next).questions.length === 0) go('totals', next);
          else
            navigate('/combine?step=match', {
              replace: true,
              state: { picked, answers: next } satisfies Kept,
            });
        }}
        onRestart={() => navigate('/combine?step=match', { replace: true, state: { picked } satisfies Kept })}
      />
    );
  }
  if (step === 'share') return <ShareTotals bills={shown} groups={matching.groups} results={results} />;
  return (
    <Totals
      bills={shown}
      groups={matching.groups}
      results={results}
      converted={rates}
      plus={me?.tier === 'paid'}
      onConvert={async (to) => {
        if (!to) return setRates(null);
        const jobs = new Map<string, Promise<{ rate: number }>>();
        const of: Record<string, number> = {};
        await Promise.all(
          bills
            .filter((b) => b.currency !== to)
            .map(async (b) => {
              const q = new URLSearchParams({ from: b.currency, to });
              if (b.date) q.set('date', b.date);
              const ask = q.toString();
              if (!jobs.has(ask)) jobs.set(ask, api.get<{ rate: number }>(`/v1/fx?${ask}`));
              const { rate } = await jobs.get(ask)!;
              if (!validRate(rate)) throw new ApiRequestError(503, 'rate_unavailable', {});
              of[b.id] = rate;
            }),
        );
        setRates({ to, of });
      }}
      onPaid={async () => {
        await markAllPaid(bills);
        await load();
      }}
      onShare={() => go('share')}
    />
  );
}

// ---------------------------------------------------------------- 1. choose

function Choose({
  picked,
  onPick,
  onNext,
}: {
  picked: Choice[];
  onPick: (p: Choice[]) => void;
  onNext: () => Promise<void>;
}) {
  const { session, signedIn } = useSession();
  const desk = useInDesk();
  const [list, setList] = useState<MyBill[] | null>(null);
  const [local, setLocal] = useState<Choice[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (before?: string) => {
    const r = await api.get<{ bills: MyBill[] }>(
      `/v1/bills?scope=all&limit=${PAGE}${before ? `&before=${encodeURIComponent(before)}` : ''}`,
    );
    setList((prev) => (before && prev ? [...prev, ...r.bills] : r.bills));
    setMore(r.bills.length === PAGE);
  };
  useEffect(() => {
    if (!session) return;
    if (signedIn)
      load().catch((e) => {
        setList([]);
        setError(failed(e));
      });
    void listLocalBills().then((all) =>
      setLocal(
        all
          .filter((l) => l.people > 1)
          .map((l) => {
            const fx = computeShares(l.draft).fx;
            const day = l.draft.receipt.date ?? l.createdAt.slice(0, 10);
            return {
              id: l.id,
              local: true,
              label: l.merchant ?? 'Receipt',
              sub: `${shortDay(day)} · ${l.people} people · on this phone`,
              sortKey: l.createdAt,
              currency: fx?.to ?? l.currency,
              cents: fx?.totalCents ?? l.totalCents,
            };
          }),
      ),
    );
  }, [session, signedIn]);

  const rows = useMemo<Choice[]>(
    () =>
      [
        ...(list ?? [])
          // Bills just for you have nobody to add up, and a request isn't yours until you accept it.
          .filter((b) => Number(b.people) > 1 && (b.is_owner || b.my_invite_status === 'accepted'))
          .map((b) => {
            const fx = !!b.fx_currency && b.fx_total_cents != null;
            return {
              id: b.bill_id,
              local: false,
              label: b.merchant ?? 'Receipt',
              sub: `${shortDay(b.receipt_date ?? b.created_at.slice(0, 10))} · ${
                b.is_owner ? `${Number(b.people)} people` : `shared by ${b.owner_name ?? 'a friend'}`
              }${b.status === 'settled' ? ' · settled' : ''}`,
              sortKey: b.created_at,
              currency: fx ? b.fx_currency! : b.currency,
              cents: Number(fx ? b.fx_total_cents : b.total_cents),
            };
          }),
        ...(local ?? []),
      ].sort((a, b) => b.sortKey.localeCompare(a.sortKey)),
    [list, local],
  );

  const loading = (signedIn && list === null) || local === null;
  const full = picked.length >= MAX_BILLS;
  const totals = [...new Set(picked.map((p) => p.currency))].map((c) =>
    formatMoney(sum(picked.filter((p) => p.currency === c).map((p) => p.cents)), c),
  );

  return (
    <div className="screen">
      {desk ? (
        <FlowHeader title="Choose bills" backTo="/receipts" />
      ) : (
        <PageHeader title="Choose bills">
          <Link to="/history" className="z-btn z-btn--soft combine-cancel">
            Cancel
          </Link>
        </PageHeader>
      )}
      <main className="screen-main with-two">
        <ErrorNote message={error} />
        {loading ? (
          <SkeletonList rows={5} label="Loading bills" />
        ) : rows.length < 2 ? (
          <div className="empty">
            <Monkey width={96} height={96} />
            <p className="z-display empty-title">Nothing to combine yet</p>
            <p className="z-muted">Split two bills with friends, then add them up here.</p>
          </div>
        ) : (
          <ul className="plain-list pick-list">
            {rows.map((r) => {
              const on = picked.some((p) => p.id === r.id);
              return (
                <li key={r.id}>
                  <label className={`pick-row${on ? ' is-on' : ''}`}>
                    <input
                      type="checkbox"
                      className="z-sr"
                      checked={on}
                      disabled={busy || (full && !on)}
                      onChange={() => onPick(on ? picked.filter((p) => p.id !== r.id) : [...picked, r])}
                    />
                    <span className="pick-box" aria-hidden="true">
                      {on && <Icon name="check" size={17} stroke={2.6} />}
                    </span>
                    <span className="bill-main">
                      <strong>{r.label}</strong>
                      <span>{r.sub}</span>
                    </span>
                    <span className="amt">{formatMoney(r.cents, r.currency)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {more && list && (
          <button
            type="button"
            className="z-btn z-btn--soft z-btn--block"
            onClick={() => load(list[list.length - 1]?.created_at).catch((e) => setError(failed(e)))}
          >
            Load older bills
          </button>
        )}
      </main>
      {rows.length > 1 && (
        <section className="claim-total" aria-label="Chosen bills">
          <div className="claim-total-line">
            <span aria-live="polite" className="strong">
              {picked.length === 0
                ? 'Choose two or more'
                : `${picked.length} ${picked.length === 1 ? 'bill' : 'bills'}${full ? ', the most at once' : ''}`}
            </span>
            {totals.length > 0 && (
              <span className={`claim-sum${totals.length > 1 ? ' is-many' : ''}`}>{totals.join(' + ')}</span>
            )}
          </div>
          <button
            type="button"
            className="z-btn z-btn--block z-btn--lg"
            disabled={picked.length < 2 || busy}
            aria-busy={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              onNext()
                .catch((e) => setError(failed(e)))
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Adding up…' : 'Combine'}
          </button>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 2. who is who

function Match({
  bills,
  groups,
  question,
  left,
  answered,
  onAnswer,
  onRestart,
}: {
  bills: ChosenBill[];
  groups: PersonGroup[];
  question: [PersonGroup, PersonGroup];
  left: number;
  answered: boolean;
  onAnswer: (same: boolean) => void;
  onRestart: () => void;
}) {
  const asked = new Set(question.map((g) => g.id));
  const labels = (g: PersonGroup) =>
    bills
      .filter((b) => g.billIds.includes(b.id))
      .map((b) => b.label)
      .join(', ');
  return (
    <div className="screen">
      <FlowHeader title={`Combine ${bills.length} bills`} />
      <main className="screen-main">
        <h2 className="z-display page-lead" aria-live="polite">
          Is {question[1].name} the same person as {question[0].name}?
        </h2>
        <section className="z-card same-card">
          <div className="same-two">
            <PersonBig g={question[0]} sub={labels(question[0])} />
            <span className="z-display same-eq" aria-hidden="true">
              =
            </span>
            <PersonBig g={question[1]} sub={labels(question[1])} />
          </div>
          <div className="two-col">
            <button type="button" className="z-btn z-btn--ghost" onClick={() => onAnswer(false)}>
              No, two people
            </button>
            <button type="button" className="z-btn" onClick={() => onAnswer(true)}>
              Yes, same
            </button>
          </div>
        </section>
        {left > 1 && <p className="z-muted small center">{left - 1} more to check</p>}
        <h3 className="section-label">Already matched</h3>
        <section className="z-card owes">
          <ul className="plain-list">
            {groups
              .filter((g) => !asked.has(g.id))
              .map((g) => (
                <li key={g.id} className="owe-row">
                  <Avatar name={g.name} colourIndex={g.colourIndex} size={36} />
                  <span className="owe-text">
                    <strong className="owe-name">{personLabel(g)}</strong>
                    <span className="z-muted small">
                      {g.billIds.length === bills.length
                        ? bills.length === 2
                          ? 'On both bills'
                          : `On all ${bills.length} bills`
                        : g.billIds.length === 1
                          ? `On ${labels(g)}`
                          : `On ${g.billIds.length} bills`}
                    </span>
                  </span>
                  <span className="good-ink match-ok" role="img" aria-label="Matched">
                    <Icon name="check" size={20} stroke={2.2} />
                  </span>
                </li>
              ))}
          </ul>
        </section>
        <p className="z-muted small">
          Zeno matches friends by their account, and everyone else by name. It asks when it isn’t sure.
          {answered && (
            <>
              {' '}
              <button type="button" className="link-btn" onClick={onRestart}>
                Change my answers
              </button>
            </>
          )}
        </p>
      </main>
    </div>
  );
}

function PersonBig({ g, sub }: { g: PersonGroup; sub: string }) {
  return (
    <span className="same-person">
      <Avatar name={g.name} colourIndex={g.colourIndex} size={60} />
      <strong>{personLabel(g)}</strong>
      <span className="z-muted">{sub}</span>
    </span>
  );
}

// ---------------------------------------------------------------- 3. totals

function Totals({
  bills,
  groups,
  results,
  converted,
  plus,
  onConvert,
  onPaid,
  onShare,
}: {
  bills: ChosenBill[];
  groups: PersonGroup[];
  results: Combined[];
  converted: { to: string } | null;
  plus: boolean;
  onConvert: (to: string | null) => Promise<void>;
  onPaid: () => Promise<void>;
  onShare: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<'paid' | 'fx' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const many = results.length > 1;
  const due = results.some((r) => r.payments.length > 0);
  const { mine, others } = unpaidLines(bills);

  const run = (kind: 'paid' | 'fx', job: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    job()
      .catch((e) => setError(failed(e)))
      .finally(() => {
        setBusy(null);
        setConfirm(false);
      });
  };
  const only = results[0]!;

  return (
    <div className="screen">
      <FlowHeader title={billsTitle(bills)} />
      <main className="screen-main with-footer with-two">
        {many ? (
          <h2 className="z-display page-lead">
            {results.length === 2 ? 'Two currencies' : `${results.length} currencies`}, kept apart
          </h2>
        ) : (
          <div className="lead-block">
            <h2 className="z-display page-lead">{resultTitle(only, groups)}</h2>
            <p className="z-muted">
              {due
                ? `${formatMoney(sum(only.payments.map((p) => p.cents)), only.currency)} to come, from ${formatMoney(only.totalCents, only.currency)} of bills.`
                : `Nothing left to pay on ${formatMoney(only.totalCents, only.currency)} of bills.`}
            </p>
          </div>
        )}
        {results.map((r) => (
          <ResultCard key={r.currency} r={r} groups={groups} bills={bills} titled={many} />
        ))}
        {(many || converted) && (
          <section className="one-currency">
            <span>
              <strong>
                {converted ? `All in ${currencyName(converted.to)}` : 'Add it all up in one currency'}
              </strong>
              <span className="z-muted small">
                {converted
                  ? 'At the rate on the day of each bill.'
                  : plus
                    ? `In ${currencyName(results[0]!.currency)}, at the rate on the day of each bill.`
                    : 'Part of Plus, like converting one bill.'}
              </span>
            </span>
            {plus ? (
              <button
                type="button"
                className="z-btn z-btn--sm"
                disabled={busy !== null}
                onClick={() => run('fx', () => onConvert(converted ? null : results[0]!.currency))}
              >
                {busy === 'fx' ? 'Converting…' : converted ? 'Keep apart' : 'Convert'}
              </button>
            ) : (
              <Link to="/settings/plan" className="z-btn z-btn--sm">
                See Plus
              </Link>
            )}
          </section>
        )}
        <ErrorNote message={error} />
      </main>
      <div className="footer-cta z-stack">
        {mine.length > 0 && (
          <button
            type="button"
            className="z-btn z-btn--ghost z-btn--block z-btn--lg"
            onClick={() => setConfirm(true)}
          >
            Mark everything paid
          </button>
        )}
        <button type="button" className="z-btn z-btn--block z-btn--lg" onClick={onShare}>
          <Icon name="share" /> Share the totals
        </button>
      </div>
      <Sheet open={confirm} onClose={() => setConfirm(false)} title="Has everyone paid?">
        <p className="sheet-text">
          This ticks off {mine.length} {mine.length === 1 ? 'share' : 'shares'} on{' '}
          {new Set(mine.map((x) => x.bill.id)).size === 1
            ? mine[0]?.bill.label
            : `${new Set(mine.map((x) => x.bill.id)).size} bills`}
          . Check your bank first. You can untick them on each bill.
        </p>
        {others.length > 0 && (
          <p className="z-note small">
            {[...new Set(others.map((x) => x.bill.label))].join(', ')} isn’t your bill, so what others owe on
            it stays open until the person who added it ticks it.
          </p>
        )}
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          disabled={busy !== null}
          aria-busy={busy === 'paid'}
          onClick={() => run('paid', onPaid)}
        >
          {busy === 'paid' ? 'Saving…' : 'Yes, mark paid'}
        </button>
        <button
          type="button"
          className="z-btn z-btn--block z-btn--quiet"
          onClick={() => setConfirm(false)}
          disabled={busy !== null}
        >
          Not yet
        </button>
      </Sheet>
    </div>
  );
}

function ResultCard({
  r,
  groups,
  bills,
  titled,
}: {
  r: Combined;
  groups: PersonGroup[];
  bills: ChosenBill[];
  titled: boolean;
}) {
  const sole = onlyCreditor(r);
  const people = r.people.filter((p) => p.group !== sole && (p.lines.length > 0 || p.netCents !== 0));
  // The first total that isn't just its bills added up opens by itself: it's the one people ask about.
  const [open, setOpen] = useState<string[]>(() => {
    const p = people.find((x) => x.netCents > 0 && x.lines.some((l) => l.kind === 'owed'));
    return p ? [p.group] : [];
  });
  const group = (id: string) => groups.find((g) => g.id === id)!;
  const note = nettingNote(r, groups, bills);
  const sub = (p: Combined['people'][number]) => {
    const n = group(p.group).billIds.filter((b) => r.billIds.includes(b)).length;
    const paid = p.lines.filter((l) => l.kind === 'paid').length;
    if (!sole && p.netCents > 0)
      return `Pays ${r.payments
        .filter((x) => x.from === p.group)
        .map((x) => `${group(x.to).name} ${formatMoney(x.cents, r.currency)}`)
        .join(', ')}`;
    if (p.netCents < 0) return 'Gets this back';
    if (p.netCents === 0) return 'Nothing left to pay';
    return [
      `${n} ${n === 1 ? 'bill' : 'bills'}`,
      paid > 0 && `${paid} already paid`,
      p.lines.some((l) => l.kind === 'owed') &&
        `after what ${group(p.group).name === 'You' ? 'you are' : `${group(p.group).name} is`} owed`,
    ]
      .filter(Boolean)
      .join(', ');
  };
  return (
    <>
      <section className="z-card owes" aria-label={currencyName(r.currency)}>
        {titled && (
          <div className="currency-head">
            <h3 className="z-display">{currencyName(r.currency)}</h3>
            <span className="z-muted small">
              {r.billIds.length} {r.billIds.length === 1 ? 'bill' : 'bills'}
            </span>
          </div>
        )}
        {titled && sole && r.payments.length > 1 && (
          <p className="z-muted small currency-to">{resultTitle(r, groups)}</p>
        )}
        {people.length === 0 && <p className="z-muted">Nothing to pay.</p>}
        <ul className="plain-list">
          {people.map((p) => {
            const g = group(p.group);
            const rows = breakdown(r, p.group, groups, bills);
            const on = open.includes(p.group);
            return (
              <li key={p.group} className="sum-person">
                <button
                  type="button"
                  className="owe-row owe-row--tap"
                  aria-expanded={on}
                  onClick={() => setOpen(on ? open.filter((x) => x !== p.group) : [...open, p.group])}
                >
                  <Avatar name={g.name} colourIndex={g.colourIndex} size={38} />
                  <span className="owe-text">
                    <strong className="owe-name">{personLabel(g)}</strong>
                    <span className="z-muted small">{sub(p)}</span>
                  </span>
                  <span
                    className={`sum-amt amt${p.netCents < 0 ? ' good-ink' : p.netCents === 0 ? ' is-settled' : ''}`}
                  >
                    {formatMoney(Math.abs(p.netCents), r.currency)}
                  </span>
                </button>
                {on && (
                  <ul className="plain-list sum-lines">
                    {rows.map((b, i) => (
                      <li key={i} className={`is-${b.tone}`}>
                        <span>{b.label}</span>
                        <span>{b.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {note && (
        <p className="fine-print">
          <Icon name="divide" size={20} />
          <span>{note}</span>
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- 4. share

export function ShareTotals({
  bills,
  groups,
  results,
  doneTo,
}: {
  bills: ChosenBill[];
  groups: PersonGroup[];
  results: Combined[];
  /** Where Done goes; the list of bills when left out. */
  doneTo?: string;
}) {
  const goBack = useGoBack();
  const desk = useInDesk();
  const [preview, setPreview] = useState<{ url: string; blob: Blob } | null>(null);
  const [pay, setPay] = useState(readPayLine);
  const hadPay = useRef(pay !== '').current;
  const [include, setInclude] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let url: string | null = null;
    renderCombinedImage(results, groups, bills)
      .then((blob) => {
        if (!alive) return;
        url = URL.createObjectURL(blob);
        setPreview({ url, blob });
      })
      .catch(() => alive && setError('The picture couldn’t be made. You can still send the totals as text.'));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [results, groups, bills]);

  // "How to pay me" only makes sense when someone is paying you.
  const toMe = results.some((r) => r.payments.some((p) => groups.find((g) => g.id === p.to)?.isMe));
  const payLine = toMe && include ? pay : '';
  const title = billsTitle(bills);
  const text = () => combinedText(results, groups, bills, { payLine });
  const fileName = 'zeno-totals.png';

  /** The phone's share sheet with the picture attached. False when this device can't. */
  async function shareFile(): Promise<boolean> {
    if (!preview) return false;
    const file = new File([preview.blob], fileName, { type: 'image/png' });
    if (!navigator.canShare?.({ files: [file] })) return false;
    try {
      await navigator.share({ files: [file], title, text: text() });
      return true;
    } catch (e) {
      return (e as Error).name === 'AbortError';
    }
  }

  async function chat(app: 'whatsapp' | 'telegram') {
    setError(null);
    if (await shareFile()) return;
    if (preview) {
      downloadBlob(preview.blob, fileName);
      setNote('The picture is saved. Attach it in the chat that just opened.');
    }
    openChat(app, () => combinedText(results, groups, bills, { payLine, link: app === 'whatsapp' }));
  }

  async function other() {
    setError(null);
    if (await shareFile()) return;
    try {
      if (navigator.share) await navigator.share({ title, text: text() });
      else {
        await navigator.clipboard.writeText(text());
        setNote('The totals are copied. Paste them anywhere.');
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError('Sharing didn’t work here. Save the picture instead.');
    }
  }

  return (
    <div className="screen">
      <FlowHeader title="Share the totals" />
      <main className="screen-main with-footer">
        <div className="totals-picture">
          {preview ? (
            <img
              src={preview.url}
              alt={`Share picture. ${combinedText(results, groups, bills, { link: false })}`}
            />
          ) : (
            !error && <span className="z-spinner" role="status" aria-label="Making the picture" />
          )}
        </div>
        <ul className="share-actions plain-list" aria-label="Share to">
          <li>
            <button type="button" onClick={() => void chat('whatsapp')}>
              <Icon name="chat" size={22} stroke={1.7} />
              WhatsApp
            </button>
          </li>
          <li>
            <button type="button" onClick={() => void chat('telegram')}>
              <Icon name="send" size={22} stroke={1.7} />
              Telegram
            </button>
          </li>
          <li>
            <button
              type="button"
              disabled={!preview}
              onClick={() => preview && downloadBlob(preview.blob, fileName)}
            >
              <Icon name="download" size={22} stroke={1.7} />
              Save
            </button>
          </li>
          <li>
            <button type="button" onClick={() => void other()}>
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
        {toMe &&
          (hadPay ? (
            <label className="check-row">
              <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
              Include how to pay me in the message
            </label>
          ) : (
            <PayLine value={pay} onChange={setPay} />
          ))}
      </main>
      <div className="footer-cta">
        <button
          type="button"
          className="z-btn z-btn--block z-btn--lg"
          onClick={() => goBack(doneTo ?? (desk ? '/receipts' : '/history'))}
        >
          Done
        </button>
      </div>
    </div>
  );
}
