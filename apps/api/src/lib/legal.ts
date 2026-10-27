import { LEGAL_PATH, LEGAL_TITLE, type LegalDoc } from '@zeno/core';
import type { Env } from '../env';
import { esc, layout } from './email';
import { rebuildSite } from './site-rebuild';
import { serviceClient } from './supabase';

export interface VersionRow {
  id: string;
  doc: LegalDoc;
  status: 'draft' | 'published';
  version: string | null;
  seq: number | null;
  kind: 'initial' | 'minor' | 'material' | null;
  body_md: string;
  summary: string[];
  effective_at: string | null;
  notice_app: boolean;
  notice_email: boolean;
  require_acceptance: boolean;
  early_reason: string | null;
  created_by: string | null;
  updated_by: string | null;
  updated_at: string;
  published_by: string | null;
  published_at: string | null;
}

export const VERSION_COLUMNS =
  'id, doc, status, version, seq, kind, body_md, summary, effective_at, notice_app, notice_email, require_acceptance, early_reason, created_by, updated_by, updated_at, published_by, published_at';

/** What anyone may see of a published version (no staff ids or internal notes). */
export function publicVersion(v: VersionRow, withBody = true) {
  return {
    id: v.id,
    version: v.version,
    kind: v.kind,
    effectiveAt: v.effective_at,
    publishedAt: v.published_at,
    summary: v.summary ?? [],
    requireAcceptance: v.require_acceptance,
    ...(withBody ? { bodyMd: v.body_md } : {}),
  };
}

/** Current (in effect) and upcoming versions, from published rows sorted by seq desc. */
export function splitVersions(rows: VersionRow[], now = Date.now()) {
  const published = rows.filter((r) => r.status === 'published');
  const current = published.find((r) => Date.parse(r.effective_at!) <= now) ?? null;
  const upcoming = published.find((r) => Date.parse(r.effective_at!) > now) ?? null;
  return { current, upcoming, published };
}

/** "Thursday, 12 November 2026" in Singapore. */
export function longDateSg(iso: string): string {
  return new Date(iso).toLocaleDateString('en-SG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Singapore',
  });
}
const shortDateSg = (iso: string) =>
  new Date(iso).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' });

export interface NoticeEmailVersion {
  doc: LegalDoc;
  version: string;
  summary: string[];
  effective_at: string;
  require_acceptance: boolean;
}

/** The notice email. Names and summaries are escaped; links point only at the site. */
export function noticeEmail(env: Env, v: NoticeEmailVersion, name: string | null) {
  const title = LEGAL_TITLE[v.doc].toLowerCase();
  const url = `${env.SITE_ORIGIN}${LEGAL_PATH[v.doc]}/v/${v.version}`;
  const when = longDateSg(v.effective_at);
  const subject = `We're updating Zeno's ${title} on ${shortDateSg(v.effective_at)}`;
  const first = (name ?? '').trim().split(/\s+/)[0]?.slice(0, 40) || '';
  const hi = first ? `Hi ${first},` : 'Hi,';
  const next = v.require_acceptance
    ? `From ${when}, Zeno will ask you to accept the new terms before you carry on. If you'd rather not, you can download your data or delete your account in the app under Settings › Your data and privacy.`
    : `You don't need to do anything. If you keep using Zeno from ${when}, the new ${title} applies. If you'd rather not, you can download your data or delete your account in the app under Settings › Your data and privacy.`;
  const footer =
    "You're getting this because you have a Zeno account. It's a service message about your account, sent to every account holder whatever your email settings.";
  const html = layout(
    subject,
    `<p style="margin:0 0 16px;font-size:16px">${esc(hi)}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6">We're updating our ${esc(title)}. The new version takes effect on <strong>${esc(when)}</strong>. Here's what's changing:</p>
<ul style="margin:0 0 20px;padding:14px 16px 14px 34px;border-radius:12px;background:#F6F1E7;font-size:15px;line-height:1.55">${v.summary
      .map((s) => `<li>${esc(s)}</li>`)
      .join('')}</ul>
<p style="margin:0 0 20px"><a href="${esc(url)}" style="display:inline-block;padding:13px 22px;border-radius:999px;background:#1F1D1A;color:#FFFDF8;text-decoration:none;font-size:15px">Read the updated ${esc(title)}</a></p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#3B3731">${esc(next)}</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#3B3731">Questions? Just reply to this email.</p>
<p style="margin:0 0 20px;font-size:14px">The Zeno team</p>
<p style="margin:0;font-size:12px;line-height:1.55;color:#5A544A">${esc(footer)}</p>`,
  );
  const text = [
    hi,
    '',
    `We're updating our ${title}. The new version takes effect on ${when}. Here's what's changing:`,
    '',
    ...v.summary.map((s) => `- ${s}`),
    '',
    `Read it: ${url}`,
    '',
    next,
    '',
    'Questions? Just reply to this email.',
    '',
    'The Zeno team',
    '',
    footer,
  ].join('\n');
  return { subject, html, text };
}

interface Claimed {
  version_id: string;
  user_id: string;
  email: string;
  display_name: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Send the next notice emails (Resend batch API, 100 per call), within the
 * daily cap the database enforces. Returns how many were sent.
 */
export async function sendLegalEmails(env: Env, max = 300): Promise<{ sent: number; failed: number }> {
  if (!env.RESEND_API_KEY?.trim()) return { sent: 0, failed: 0 };
  const svc = serviceClient(env);
  const { data, error } = await svc.rpc('legal_email_claim', { p_limit: max });
  if (error) {
    console.error('legal_email_claim_failed', error.code);
    return { sent: 0, failed: 0 };
  }
  const rows = (data ?? []) as Claimed[];
  if (!rows.length) return { sent: 0, failed: 0 };

  const ids = [...new Set(rows.map((r) => r.version_id))];
  const { data: versions } = await svc
    .from('legal_versions')
    .select('id, doc, version, summary, effective_at, require_acceptance')
    .in('id', ids);
  const byId = new Map(((versions ?? []) as (NoticeEmailVersion & { id: string })[]).map((v) => [v.id, v]));

  let sent = 0;
  let failed = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const payload = chunk.map((r) => {
      const v = byId.get(r.version_id)!;
      const m = noticeEmail(env, v, r.display_name);
      return {
        from: env.EMAIL_FROM,
        reply_to: env.EMAIL_REPLY_TO || undefined,
        to: [r.email],
        subject: m.subject,
        html: m.html,
        text: m.text,
      };
    });
    let results: { versionId: string; userId: string; ok: boolean; providerId?: string }[];
    try {
      if (chunk.some((r) => !byId.has(r.version_id))) throw new Error('version_missing');
      const res = await fetch('https://api.resend.com/emails/batch', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          // The same people for the same version are never emailed twice by a retried call.
          'Idempotency-Key': `legal-${(await sha256Hex(chunk.map((r) => `${r.version_id}:${r.user_id}`).join(','))).slice(0, 48)}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`resend_${res.status}`);
      const body = (await res.json()) as { data?: { id?: string }[] };
      results = chunk.map((r, k) => ({
        versionId: r.version_id,
        userId: r.user_id,
        ok: true,
        providerId: body.data?.[k]?.id,
      }));
      sent += chunk.length;
    } catch (e) {
      console.error('legal_email_batch_failed', (e as Error).message);
      results = chunk.map((r) => ({ versionId: r.version_id, userId: r.user_id, ok: false }));
      failed += chunk.length;
    }
    const mark = await svc.rpc('legal_email_mark', { p_results: results });
    if (mark.error) console.error('legal_email_mark_failed', mark.error.code);
    // Resend allows a few requests a second; leave room for sign-in codes.
    if (i + 100 < rows.length) await sleep(700);
  }
  return { sent, failed };
}

/**
 * Every 10 minutes: send notice emails, and rebuild the landing site when a
 * version has reached its start date since the last check (so /terms shows it).
 */
export async function legalTick(env: Env): Promise<void> {
  const svc = serviceClient(env);
  const now = new Date().toISOString();
  const [latest, seen] = await Promise.all([
    svc
      .from('legal_versions')
      .select('effective_at')
      .eq('status', 'published')
      .lte('effective_at', now)
      .order('effective_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    svc.from('app_settings').select('value').eq('key', 'legal_effective_seen').maybeSingle(),
  ]);
  const newest = (latest.data as { effective_at?: string } | null)?.effective_at ?? null;
  const last = typeof seen.data?.value === 'string' ? (seen.data.value as string) : null;
  if (newest && (!last || Date.parse(newest) > Date.parse(last))) {
    // The first run only records where things stand; the site was built at deploy.
    if (last) await rebuildSite(env);
    await svc.from('app_settings').upsert({ key: 'legal_effective_seen', value: newest, updated_at: now });
  }
  const r = await sendLegalEmails(env);
  if (r.sent || r.failed) console.warn('legal_emails', JSON.stringify(r));
}

/** Resend webhook signatures (Svix): "v1,<base64 HMAC-SHA256 of id.timestamp.body>". */
export async function verifyResendSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false;
  const raw = secret.trim().replace(/^whsec_/, '');
  let keyBytes: Uint8Array;
  try {
    keyBytes = Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0));
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)),
  );
  const expected = btoa(String.fromCharCode(...mac));
  const same = (a: string, b: string) => {
    if (a.length !== b.length) return false;
    let d = 0;
    for (let k = 0; k < a.length; k++) d |= a.charCodeAt(k) ^ b.charCodeAt(k);
    return d === 0;
  };
  return signature
    .split(' ')
    .map((s) => s.split(','))
    .some(([v, sig]) => v === 'v1' && !!sig && same(sig, expected));
}
