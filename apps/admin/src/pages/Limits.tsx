import { useEffect, useMemo, useState } from 'react';
import { Notice, PageTitle, ReasonDialog, SkeletonKpis, fmtDateTime } from '../components';
import { api } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';
import { apiError } from '../lib/errors';

type Platform = 'pwa' | 'ios' | 'android';
type Tier = 'guest' | 'free' | 'paid';
type Period = 'day' | 'week' | 'month';
interface Row {
  platform: Platform;
  tier: Tier;
  max_scans: number | null;
  period: Period;
  updated_at?: string;
}

const PLATFORMS: { id: Platform; title: string; note: string }[] = [
  {
    id: 'pwa',
    title: 'Web app (PWA)',
    note: 'Read by Cloudflare Workers AI. Every scan costs compute, so keep these tighter.',
  },
  {
    id: 'ios',
    title: 'iPhone app',
    note: 'Read on the phone with Apple’s RecognizeDocumentsRequest. No server OCR cost.',
  },
  {
    id: 'android',
    title: 'Android app',
    note: 'Read on the phone with ML Kit Text Recognition. No server OCR cost.',
  },
];
const TIERS: { id: Tier; label: string }[] = [
  { id: 'guest', label: 'Guest' },
  { id: 'free', label: 'Free' },
  { id: 'paid', label: 'Plus' },
];
/** `fallback`: what the system uses when the setting has never been saved. */
const SETTINGS: {
  key: string;
  label: string;
  help: string;
  unit: string;
  fallback: number;
  /** The most it can be, when that's less than the usual ceiling. */
  max?: number;
}[] = [
  {
    fallback: 90,
    key: 'history_days_free',
    label: 'Free history kept for',
    help: 'Bills older than this are deleted nightly.',
    unit: 'days',
  },
  {
    fallback: 1825,
    key: 'history_days_paid',
    label: 'Plus history kept for',
    help: 'Bills older than this are deleted nightly.',
    unit: 'days',
  },
  {
    fallback: 20,
    key: 'guest_ip_daily_scans',
    label: 'Guest scans per network per day',
    help: 'Extra ceiling across all guest sessions on one network (hashed IP).',
    unit: 'scans',
  },
  {
    fallback: 4,
    max: 4,
    key: 'scan_max_photos',
    label: 'Photos for one long receipt',
    help: 'Counts as one scan, but each photo is one AI reading. 1 turns long receipts off.',
    unit: 'photos',
  },
  {
    fallback: 4,
    max: 10,
    key: 'upload_max_pictures',
    label: 'Pictures in one upload',
    help: 'Each separate bill is one scan and one AI reading. Keep this low: everyone shares the daily AI readings.',
    unit: 'pictures',
  },
  {
    fallback: 50,
    key: 'legal_email_daily_cap',
    label: 'Terms and privacy notice emails per day',
    help: "Stay under your Resend plan's daily limit, leaving room for sign-in codes.",
    unit: 'emails',
  },
];

const key = (r: { platform: Platform; tier: Tier }) => `${r.platform}:${r.tier}`;

export function LimitsPage() {
  const { role } = useAdmin();
  const editable = can(role, 'owner');
  const [saved, setSaved] = useState<Row[]>([]);
  const [draft, setDraft] = useState<Record<string, Row>>({});
  const [settings, setSettings] = useState<Record<string, number>>({});
  const [settingDraft, setSettingDraft] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  async function load() {
    const [l, s] = await Promise.all([
      api.get<{ limits: Row[] }>('/v1/admin/limits'),
      api.get<{ settings: { key: string; value: unknown }[] }>('/v1/admin/settings'),
    ]);
    setSaved(l.limits);
    setDraft(Object.fromEntries(l.limits.map((r) => [key(r), { ...r }])));
    const stored = Object.fromEntries(s.settings.map((x) => [x.key, Number(x.value)]));
    // Settings never saved show the value the system is using, not an empty box.
    const sv = Object.fromEntries(
      SETTINGS.map((x) => [x.key, Number.isFinite(stored[x.key]) ? stored[x.key]! : x.fallback]),
    );
    setSettings(sv);
    setSettingDraft(Object.fromEntries(SETTINGS.map((x) => [x.key, String(sv[x.key])])));
    setLoaded(true);
  }
  useEffect(() => {
    load().catch((e) => setError(apiError(e)));
  }, []);

  const changedLimits = useMemo(
    () =>
      Object.values(draft).filter((d) => {
        const s = saved.find((r) => key(r) === key(d));
        return !s || s.max_scans !== d.max_scans || s.period !== d.period;
      }),
    [draft, saved],
  );
  // Nothing counts as changed until the saved values have loaded.
  const changedSettings = loaded
    ? SETTINGS.filter(
        (s) => (settingDraft[s.key] ?? '') !== '' && Number(settingDraft[s.key]) !== settings[s.key],
      )
    : [];
  const invalid =
    Object.values(draft).some(
      (d) =>
        d.max_scans != null && (!Number.isInteger(d.max_scans) || d.max_scans < 0 || d.max_scans > 100000),
    ) ||
    changedSettings.some((s) => {
      const n = Number(settingDraft[s.key]);
      return !Number.isInteger(n) || n < 1 || n > (s.max ?? 36500);
    });
  const count = changedLimits.length + changedSettings.length;

  function set(p: Platform, t: Tier, patch: Partial<Row>) {
    setDraft((d) => {
      const cur = d[`${p}:${t}`] ?? { platform: p, tier: t, max_scans: 0, period: 'month' as Period };
      return { ...d, [`${p}:${t}`]: { ...cur, ...patch } };
    });
  }

  async function save(reason: string) {
    setError(null);
    try {
      if (changedLimits.length) {
        await api.put('/v1/admin/limits', {
          reason,
          limits: changedLimits.map((r) => ({
            platform: r.platform,
            tier: r.tier,
            maxScans: r.max_scans,
            period: r.period,
          })),
        });
      }
      for (const s of changedSettings)
        await api.put(`/v1/admin/settings/${s.key}`, { value: Number(settingDraft[s.key]), reason });
      setConfirm(false);
      setOk('Saved. New scans use these limits within a minute.');
      await load();
    } catch (e) {
      setConfirm(false);
      setError(apiError(e));
    }
  }

  return (
    <div className="page">
      <PageTitle
        title="Scan limits and settings"
        sub={
          editable
            ? 'Each platform has its own limits. Changes are logged with your reason.'
            : 'Only an Owner can change these.'
        }
      />
      <Notice error={error} ok={ok} />
      {!loaded && !error && <SkeletonKpis count={3} />}
      {loaded &&
        PLATFORMS.map((p) => (
          <section key={p.id} className="z-card z-stack" aria-labelledby={`h-${p.id}`}>
            <div>
              <h2 id={`h-${p.id}`} className="card-title">
                {p.title}
              </h2>
              <p className="z-muted small">{p.note}</p>
            </div>
            <div className="limit-grid">
              {TIERS.map((t) => {
                const r = draft[`${p.id}:${t.id}`];
                const unlimited = r?.max_scans == null;
                const id = `${p.id}-${t.id}`;
                return (
                  <div key={t.id} className="limit-cell">
                    <label htmlFor={id} className="strong">
                      {t.label}
                    </label>
                    <div className="z-row">
                      <input
                        id={id}
                        className="z-input num-input"
                        inputMode="numeric"
                        disabled={!editable || unlimited}
                        value={unlimited ? '' : String(r?.max_scans ?? '')}
                        placeholder={unlimited ? '∞' : ''}
                        onChange={(e) =>
                          set(p.id, t.id, {
                            max_scans:
                              e.target.value === ''
                                ? 0
                                : Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, '')))),
                          })
                        }
                      />
                      <span className="small z-muted">per</span>
                      <select
                        className="z-select period"
                        aria-label={`${p.title} ${t.label} period`}
                        disabled={!editable}
                        value={r?.period ?? 'month'}
                        onChange={(e) => set(p.id, t.id, { period: e.target.value as Period })}
                      >
                        <option value="day">day</option>
                        <option value="week">week</option>
                        <option value="month">month</option>
                      </select>
                    </div>
                    <label className="small check">
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={unlimited}
                        onChange={(e) =>
                          set(p.id, t.id, {
                            max_scans: e.target.checked
                              ? null
                              : (saved.find((s) => key(s) === `${p.id}:${t.id}`)?.max_scans ?? 10),
                          })
                        }
                      />{' '}
                      Unlimited
                    </label>
                    {r?.updated_at && (
                      <span className="tiny z-muted">Updated {fmtDateTime(r.updated_at)}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      {loaded && (
        <section className="z-card z-stack" aria-labelledby="h-settings">
          <h2 id="h-settings" className="card-title">
            Retention and abuse limits
          </h2>
          <div className="limit-grid">
            {SETTINGS.map((s) => (
              <div key={s.key} className="limit-cell">
                <label htmlFor={s.key} className="strong">
                  {s.label}
                </label>
                <div className="z-row">
                  <input
                    id={s.key}
                    className="z-input num-input"
                    inputMode="numeric"
                    disabled={!editable}
                    value={settingDraft[s.key] ?? ''}
                    onChange={(e) =>
                      setSettingDraft((d) => ({
                        ...d,
                        [s.key]: e.target.value.replace(/\D/g, '').slice(0, 5),
                      }))
                    }
                  />
                  <span className="small z-muted">{s.unit}</span>
                </div>
                <span className="tiny z-muted">{s.help}</span>
              </div>
            ))}
          </div>
          <p className="z-muted small">
            Receipt images are never kept, whatever the setting. Weeks start on Monday; all periods use
            Singapore time.
          </p>
        </section>
      )}
      {editable && loaded && count > 0 && (
        <div className="savebar">
          <p>
            {count} unsaved {count === 1 ? 'change' : 'changes'} · you’ll be asked for a reason, and the
            change is logged
          </p>
          <div className="z-row">
            <button type="button" className="z-btn z-btn--sm z-btn--quiet" onClick={() => load()}>
              Discard
            </button>
            <button
              type="button"
              className="z-btn z-btn--sm"
              disabled={invalid}
              onClick={() => setConfirm(true)}
            >
              Review and save
            </button>
          </div>
        </div>
      )}
      <ReasonDialog
        open={confirm}
        title="Save limit changes"
        summary={
          <ul className="small">
            {changedLimits.map((r) => (
              <li key={key(r)}>
                {PLATFORMS.find((p) => p.id === r.platform)?.title} ·{' '}
                {TIERS.find((t) => t.id === r.tier)?.label}: {r.max_scans ?? 'unlimited'} per {r.period}
              </li>
            ))}
            {changedSettings.map((s) => (
              <li key={s.key}>
                {s.label}: {settingDraft[s.key]} {s.unit}
              </li>
            ))}
          </ul>
        }
        onCancel={() => setConfirm(false)}
        onConfirm={save}
      />
    </div>
  );
}
