import { Hono } from 'hono';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { z } from 'zod';
import { formatAmount } from '@zeno/core';
import type { AppEnv, Env } from './env';
import { assertMfa, requireUser } from './lib/auth';
import { layout, sendEmail } from './lib/email';
import { ApiError, forbidden, parseQuery } from './lib/http';
import { burst } from './lib/limits';
import { serviceClient } from './lib/supabase';
import { effectiveTier, loadEntitlement } from './lib/tier';

export interface ReportRow {
  date: string;
  place: string;
  category: string;
  currency: string;
  billTotalCents: number;
  myShareCents: number;
  /** Receipt currency and amount when the bill was converted (otherwise the same as above). */
  receiptCurrency: string;
  receiptShareCents: number;
  paidByMe: boolean;
  status: string;
}

export const REPORT_JOIN = 'bills!bill_participants_bill_id_fkey!inner';

/** Rows for one user: their own share of every bill they own or accepted, oldest first. */
export async function reportRows(env: Env, userId: string, from: string, to: string): Promise<ReportRow[]> {
  // bills and bill_participants are linked twice (bill_participants.bill_id and
  // bills.payer_participant_id), so the join must name the foreign key it uses;
  // without the hint PostgREST refuses the query as ambiguous (PGRST201).
  const { data, error } = await serviceClient(env)
    .from('bill_participants')
    .select(
      `share_cents, fx_share_cents, invite_status, paid_at, ${REPORT_JOIN}(id, owner_id, merchant, category, currency, total_cents, fx_currency, fx_total_cents, receipt_date, created_at, status, payer_participant_id), id`,
    )
    .eq('user_id', userId)
    .in('invite_status', ['accepted'])
    .gte('bills.created_at', `${from}T00:00:00+08:00`)
    .lt('bills.created_at', `${to}T00:00:00+08:00`)
    .limit(5000);
  if (error) {
    console.error('report query failed', error.code, error.message);
    throw new ApiError(500, 'database_error');
  }
  type Row = {
    id: string;
    share_cents: number;
    fx_share_cents: number | null;
    bills: {
      fx_currency: string | null;
      fx_total_cents: number | null;
      merchant: string | null;
      category: string | null;
      currency: string;
      total_cents: number;
      receipt_date: string | null;
      created_at: string;
      status: string;
      payer_participant_id: string | null;
    };
  };
  const rows = ((data ?? []) as unknown as Row[]).sort((a, b) =>
    a.bills.created_at < b.bills.created_at ? -1 : a.bills.created_at > b.bills.created_at ? 1 : 0,
  );
  return rows.map((r) => {
    // Spending counts in the currency the bill was settled in.
    const fx = r.bills.fx_currency && r.fx_share_cents != null && r.bills.fx_total_cents != null;
    return {
      date: r.bills.receipt_date ?? r.bills.created_at.slice(0, 10),
      place: r.bills.merchant ?? 'Receipt',
      category: r.bills.category ?? '',
      currency: fx ? r.bills.fx_currency! : r.bills.currency,
      billTotalCents: Number(fx ? r.bills.fx_total_cents : r.bills.total_cents),
      myShareCents: Number(fx ? r.fx_share_cents : r.share_cents),
      receiptCurrency: r.bills.currency,
      receiptShareCents: Number(r.share_cents),
      paidByMe: r.bills.payer_participant_id === r.id,
      status: r.bills.status,
    };
  });
}

function csvCell(v: string): string {
  // Neutralise spreadsheet formula injection and quote everything.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsv(rows: ReportRow[]): string {
  const header = [
    'Date',
    'Place',
    'Category',
    'Currency',
    'Bill total',
    'Your share',
    'You paid the bill',
    'Status',
    'Receipt currency',
    'Your share on the receipt',
  ];
  const lines = rows.map((r) =>
    [
      r.date,
      r.place,
      r.category,
      r.currency,
      formatAmount(r.billTotalCents, r.currency),
      formatAmount(r.myShareCents, r.currency),
      r.paidByMe ? 'yes' : 'no',
      r.status,
      r.receiptCurrency,
      formatAmount(r.receiptShareCents, r.receiptCurrency),
    ]
      .map(csvCell)
      .join(','),
  );
  return [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
}

export async function toPdf(rows: ReportRow[], title: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setProducer('Zeno');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.11, 0.1);
  const muted = rgb(0.35, 0.33, 0.29);
  let page = doc.addPage([595, 842]);
  let y = 790;
  page.drawText('zeno', { x: 48, y, size: 22, font: bold, color: ink });
  y -= 28;
  page.drawText(title, { x: 48, y, size: 13, font, color: ink });
  y -= 30;
  const cols = [48, 120, 300, 420, 500];
  const head = ['Date', 'Place', 'Bill total', 'Your share', 'Paid'];
  const drawHead = () => {
    head.forEach((h, i) => page.drawText(h, { x: cols[i]!, y, size: 9, font: bold, color: muted }));
    y -= 16;
  };
  drawHead();
  // Totals per currency: amounts in different currencies are never added together.
  const totals = new Map<string, number>();
  for (const r of rows) {
    if (y < 60) {
      page = doc.addPage([595, 842]);
      y = 790;
      drawHead();
    }
    totals.set(r.currency, (totals.get(r.currency) ?? 0) + r.myShareCents);
    // Standard fonts are WinAnsi only; strip anything else.
    const place = r.place.replace(/[^\x20-\x7E]/g, '?').slice(0, 30);
    const cells = [
      r.date,
      place,
      `${r.currency} ${formatAmount(r.billTotalCents, r.currency)}`,
      `${r.currency} ${formatAmount(r.myShareCents, r.currency)}`,
      r.paidByMe ? 'You' : '',
    ];
    cells.forEach((t, i) => page.drawText(t, { x: cols[i]!, y, size: 10, font, color: ink }));
    y -= 15;
  }
  y -= 10;
  const sums = [...totals].map(([cur, cents]) => `${cur} ${formatAmount(cents, cur)}`).join(' + ');
  page.drawText(`Your total: ${sums || '0.00'}  ·  ${rows.length} bills`, {
    x: 48,
    y,
    size: 11,
    font: bold,
    color: ink,
  });
  return doc.save();
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Monthly emailed reports for Plus users who turned them on. */
export async function sendMonthlyReports(env: Env, now = new Date()): Promise<number> {
  const sg = new Date(now.getTime() + 8 * 3600_000);
  const to = `${sg.getUTCFullYear()}-${String(sg.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const prev = new Date(Date.UTC(sg.getUTCFullYear(), sg.getUTCMonth() - 1, 1));
  const from = prev.toISOString().slice(0, 10);
  const monthName = prev.toLocaleString('en-SG', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const svc = serviceClient(env);
  const { data: jobs } = await svc
    .from('report_jobs')
    .select('id, user_id, format')
    .eq('enabled', true)
    .limit(5000);
  let sent = 0;
  for (const job of jobs ?? []) {
    if (effectiveTier(await loadEntitlement(env, job.user_id)) !== 'paid') continue;
    const { data: u } = await svc.auth.admin.getUserById(job.user_id);
    const email = u.user?.email;
    if (!email) continue;
    const rows = await reportRows(env, job.user_id, from, to);
    const title = `Your Zeno spending · ${monthName}`;
    const attachment =
      job.format === 'pdf'
        ? { filename: `zeno-${from.slice(0, 7)}.pdf`, content: b64(await toPdf(rows, title)) }
        : {
            filename: `zeno-${from.slice(0, 7)}.csv`,
            content: btoa(unescape(encodeURIComponent(toCsv(rows)))),
          };
    const ok = await sendEmail(env, {
      to: email,
      subject: title,
      text: `Your Zeno report for ${monthName} is attached (${rows.length} bills). Turn monthly reports off in Settings.`,
      html: layout(
        title,
        `<p style="font-size:16px;line-height:1.5">Your report for ${monthName} is attached: ${rows.length} bills, counting only your share of each.</p><p style="font-size:13px;color:#5A544A">Turn monthly reports off in Settings › Reports.</p>`,
      ),
      attachments: [attachment],
    });
    if (ok) {
      sent++;
      await svc.from('report_jobs').update({ last_sent_at: new Date().toISOString() }).eq('id', job.id);
    }
  }
  return sent;
}

/** On-demand export for the Plus desktop Reports page (up to 6 months at a time). */
export function reportRoutes() {
  const app = new Hono<AppEnv>();
  app.get('/', requireUser(), burst('SENSITIVE_BURST'), async (c) => {
    const user = c.get('user');
    await assertMfa(c.env, user);
    if (effectiveTier(await loadEntitlement(c.env, user.id)) !== 'paid') throw forbidden('plus_required');
    const q = parseQuery(
      c,
      z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        format: z.enum(['csv', 'pdf', 'json']).default('json'),
      }),
    );
    const span = (Date.parse(q.to) - Date.parse(q.from)) / 86400_000;
    if (!(span > 0) || span > 186) throw new ApiError(400, 'range_invalid', 'Choose up to 6 months');
    const rows = await reportRows(c.env, user.id, q.from, q.to);
    c.header('Cache-Control', 'no-store');
    if (q.format === 'csv') {
      c.header('Content-Type', 'text/csv; charset=utf-8');
      c.header('Content-Disposition', `attachment; filename="zeno-${q.from}-to-${q.to}.csv"`);
      return c.body(toCsv(rows));
    }
    if (q.format === 'pdf') {
      c.header('Content-Type', 'application/pdf');
      c.header('Content-Disposition', `attachment; filename="zeno-${q.from}-to-${q.to}.pdf"`);
      return c.body(new Uint8Array(await toPdf(rows, `Your Zeno spending · ${q.from} to ${q.to}`)));
    }
    return c.json({ rows });
  });
  return app;
}
