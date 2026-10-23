import { useEffect, useMemo, useState } from 'react';
import { Notice, PageTitle, ReasonDialog, SkeletonKpis, fmtDateTime } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

type Placement = 'history' | 'share';
interface Settings {
  enabled: boolean;
  impressions_per_session: number;
  placements: Placement[];
  network_enabled: boolean;
  adsense_client: string | null;
  adsense_slots: Partial<Record<Placement, string>>;
  consent_version: number;
  updated_at?: string;
}
interface Data {
  settings: Settings;
  impressions: { day: string; placement: Placement; tier: 'guest' | 'free'; count: number }[];
  consent: { total: number; personalised: number };
}
interface Draft {
  enabled: boolean;
  perSession: number;
  placements: Placement[];
  network: boolean;
  client: string;
  slots: Record<Placement, string>;
  askAgain: boolean;
}

const PLACES: { id: Placement; label: string; help: string }[] = [
  { id: 'history', label: 'History list', help: 'One card near the top of History.' },
  { id: 'share', label: 'After sharing a bill', help: 'Below the share buttons.' },
];

function toDraft(s: Settings): Draft {
  return {
    enabled: s.enabled,
    perSession: s.impressions_per_session,
    placements: s.placements,
    network: s.network_enabled,
    client: s.adsense_client ?? '',
    slots: { history: s.adsense_slots.history ?? '', share: s.adsense_slots.share ?? '' },
    askAgain: false,
  };
}

/** Free and guest ads, the same model as Zyra: switch, cap, places, and the AdSense network. */
export function AdsPage() {
  const { role } = useAdmin();
  const editable = can(role, 'owner');
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function load() {
    const d = await api.get<Data>('/v1/admin/ads');
    setData(d);
    setDraft(toDraft(d.settings));
  }
  useEffect(() => {
    load().catch((e) => setError(apiError(e)));
  }, []);

  const saved = data ? toDraft(data.settings) : null;
  const dirty = !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  const clientOk =
    !draft || /^ca-pub-[0-9]{10,20}$/.test(draft.client.trim()) || (!draft.network && !draft.client);
  const slotsOk = !draft || Object.values(draft.slots).every((v) => v === '' || /^[0-9]{6,20}$/.test(v));
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  // Daily totals, last 30 days.
  const days = useMemo(
    () =>
      Array.from({ length: 30 }, (_, i) =>
        new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10),
      ),
    [],
  );
  const byDay = new Map<string, number>();
  for (const r of data?.impressions ?? []) byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.count);
  const total = days.reduce((s, d) => s + (byDay.get(d) ?? 0), 0);
  const max = Math.max(1, ...days.map((d) => byDay.get(d) ?? 0));
  const byTier = (t: 'guest' | 'free') =>
    (data?.impressions ?? []).filter((r) => r.tier === t).reduce((s, r) => s + r.count, 0);
  const pct = data?.consent.total ? Math.round((data.consent.personalised / data.consent.total) * 100) : null;

  async function save(reason: string) {
    if (!draft) return;
    setError(null);
    try {
      await api.put('/v1/admin/ads', {
        enabled: draft.enabled,
        perSession: draft.perSession,
        placements: draft.placements,
        network: draft.network,
        client: draft.client.trim() || null,
        slots: Object.fromEntries(Object.entries(draft.slots).filter(([, v]) => v)),
        askAgain: draft.askAgain,
        reason,
      });
      setConfirm(false);
      setOk(
        draft.askAgain
          ? 'Saved. Everyone will be asked about ads again. The app picks this up within 5 minutes.'
          : 'Saved. The app picks this up within 5 minutes.',
      );
      await load();
    } catch (e) {
      setConfirm(false);
      setError(apiError(e));
    }
  }

  return (
    <div className="page">
      <PageTitle
        title="Ads"
        sub="Only free and guest users see ads. Plus and Lifetime members never do. Changes are logged with your reason."
      />
      <Notice error={error} ok={ok} />
      {!draft && !error && <SkeletonKpis count={3} />}
      {draft && data && (
        <>
          <div className="ads-grid">
            <section className="z-card z-stack" aria-labelledby="h-ads">
              <h2 id="h-ads" className="card-title">
                Ads in the app
              </h2>
              <div className="switch-row">
                <span>
                  <strong>Show ads to free and guest users</strong>
                  <span className="z-muted small">Off: no ad cards at all.</span>
                </span>
                <button
                  type="button"
                  role="switch"
                  className="z-switch"
                  aria-checked={draft.enabled}
                  disabled={!editable}
                  onClick={() => set({ enabled: !draft.enabled })}
                />
              </div>
              <label className="z-field" htmlFor="per-session">
                Ads per app session
                <select
                  id="per-session"
                  className="z-select"
                  value={draft.perSession}
                  disabled={!editable}
                  onChange={(e) => set({ perSession: Number(e.target.value) })}
                >
                  {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n === 0 ? 'None' : n}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="plain-fieldset">
                <legend className="strong small">Where</legend>
                {PLACES.map((p) => (
                  <label key={p.id} className="check">
                    <input
                      type="checkbox"
                      disabled={!editable}
                      checked={draft.placements.includes(p.id)}
                      onChange={(e) =>
                        set({
                          placements: e.target.checked
                            ? [...draft.placements, p.id]
                            : draft.placements.filter((x) => x !== p.id),
                        })
                      }
                    />{' '}
                    {p.label} <span className="z-muted tiny">· {p.help}</span>
                  </label>
                ))}
              </fieldset>
              <p className="z-muted tiny">
                Never shown while scanning, checking or splitting, or on sign-in and account pages. Without
                the ad network, the card shows Zeno’s own Plus promotion.
              </p>
              {data.settings.updated_at && (
                <p className="tiny z-muted">Updated {fmtDateTime(data.settings.updated_at)}</p>
              )}
            </section>

            <section className="z-card z-stack" aria-labelledby="h-imp">
              <div className="z-between">
                <h2 id="h-imp" className="card-title">
                  Impressions, last 30 days
                </h2>
                <strong className="z-mono">{total.toLocaleString()}</strong>
              </div>
              <div className="day-bars" role="img" aria-label={`${total} impressions in the last 30 days`}>
                {days.map((d) => {
                  const v = byDay.get(d) ?? 0;
                  return (
                    <i key={d} title={`${d}: ${v}`} style={{ height: `${Math.max(2, (v / max) * 100)}%` }} />
                  );
                })}
              </div>
              <div className="z-between tiny z-muted">
                <span>{days[0]}</span>
                <span>{days[days.length - 1]}</span>
              </div>
              <p className="small z-muted">
                Free {byTier('free').toLocaleString()} · Guests {byTier('guest').toLocaleString()}
              </p>
            </section>
          </div>

          <section className="z-card z-stack" aria-labelledby="h-net">
            <div className="z-between">
              <h2 id="h-net" className="card-title">
                Ad network (Google AdSense)
              </h2>
              <p className="small z-muted">
                Last 30 days: <strong>{data.consent.total.toLocaleString()}</strong> privacy choices
                {pct !== null && <>, {pct}% allowed personalised ads</>}
              </p>
            </div>
            <div className="ads-grid">
              <div className="z-stack">
                <div className="switch-row">
                  <span>
                    <strong>Show AdSense ads</strong>
                    <span className="z-muted small">
                      Only to people who allow personalised ads; everyone else sees the Plus promotion.
                    </span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    className="z-switch"
                    aria-checked={draft.network}
                    disabled={!editable}
                    onClick={() => set({ network: !draft.network })}
                  />
                </div>
                <label className="z-field" htmlFor="ad-client">
                  Publisher ID
                  <input
                    id="ad-client"
                    className="z-input z-mono"
                    placeholder="ca-pub-0000000000000000"
                    value={draft.client}
                    disabled={!editable}
                    onChange={(e) => set({ client: e.target.value.trim() })}
                    aria-invalid={!clientOk}
                  />
                  {!clientOk && (
                    <span className="z-help warn-ink">Use the ID from AdSense, starting with ca-pub-.</span>
                  )}
                </label>
                {PLACES.map((p) => (
                  <label key={p.id} className="z-field" htmlFor={`slot-${p.id}`}>
                    Ad unit ID · {p.label}
                    <input
                      id={`slot-${p.id}`}
                      className="z-input z-mono"
                      inputMode="numeric"
                      placeholder="1234567890"
                      value={draft.slots[p.id]}
                      disabled={!editable}
                      onChange={(e) =>
                        set({
                          slots: { ...draft.slots, [p.id]: e.target.value.replace(/\D/g, '').slice(0, 20) },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="z-stack">
                <div className="z-note small">
                  <strong>Before switching on</strong>
                  <ul>
                    <li>
                      Get midnightpoetry.studio approved in AdSense. The app serves the matching ads.txt by
                      itself while the network is on.
                    </li>
                    <li>
                      Turn on Google’s “European regulations” message in AdSense › Privacy &amp; messaging.
                    </li>
                    <li>The privacy policy names Google as an advertising partner.</li>
                    <li>
                      While on, the app switches to Google’s nonce-based security policy within 5 minutes; off
                      restores the strict policy.
                    </li>
                  </ul>
                </div>
                {editable && (
                  <label className="check small">
                    <input
                      type="checkbox"
                      checked={draft.askAgain}
                      onChange={(e) => set({ askAgain: e.target.checked })}
                    />{' '}
                    Ask everyone again (after changing ad partners or the privacy policy). Current version:{' '}
                    {data.settings.consent_version}.
                  </label>
                )}
              </div>
            </div>
          </section>
        </>
      )}
      {editable && dirty && (
        <div className="savebar">
          <p>Unsaved ad settings · you’ll be asked for a reason, and the change is logged</p>
          <div className="z-row">
            <button
              type="button"
              className="z-btn z-btn--sm z-btn--quiet"
              onClick={() => data && setDraft(toDraft(data.settings))}
            >
              Discard
            </button>
            <button
              type="button"
              className="z-btn z-btn--sm"
              disabled={!clientOk || !slotsOk || (draft!.network && !draft!.client)}
              onClick={() => setConfirm(true)}
            >
              Review and save
            </button>
          </div>
        </div>
      )}
      <ReasonDialog
        open={confirm}
        title="Save ad settings"
        summary={
          draft && (
            <ul className="small">
              <li>
                Ads {draft.enabled ? 'on' : 'off'} · {draft.perSession} per session
              </li>
              <li>
                Where:{' '}
                {draft.placements.map((p) => PLACES.find((x) => x.id === p)?.label).join(', ') || 'nowhere'}
              </li>
              <li>AdSense {draft.network ? 'on' : 'off'}</li>
              {draft.askAgain && <li>Everyone is asked about ads again</li>}
            </ul>
          )
        }
        onCancel={() => setConfirm(false)}
        onConfirm={save}
      />
    </div>
  );
}
