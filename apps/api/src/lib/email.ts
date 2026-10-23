import type { Env } from '../env';

export interface EmailAttachment {
  filename: string;
  /** base64 */
  content: string;
}

export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

const escapeMap: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => escapeMap[ch]!);
}

/** Send through Resend. Returns false (and logs) on failure; callers decide whether that matters. */
export async function sendEmail(env: Env, email: Email): Promise<boolean> {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        reply_to: env.EMAIL_REPLY_TO || undefined,
        to: [email.to],
        subject: email.subject,
        html: email.html,
        text: email.text,
        attachments: email.attachments,
      }),
    });
    if (!res.ok) {
      console.error('email_failed', res.status);
      return false;
    }
    return true;
  } catch (e) {
    console.error('email_failed', (e as Error).name);
    return false;
  }
}

/** Simple branded wrapper shared by every Zeno email. */
export function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title></head>
<body style="margin:0;background:#F6F1E7;font-family:'Inter Tight',Helvetica,Arial,sans-serif;color:#1F1D1A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:520px;background:#FFFDF8;border-radius:16px" cellpadding="0" cellspacing="0"><tr><td style="padding:32px">
<p style="margin:0 0 16px;font-family:Georgia,serif;font-size:28px">zeno</p>
${bodyHtml}
<p style="margin:32px 0 0;font-size:12px;color:#5A544A">Zeno · A Midnight Poetry Studio app · zeno.midnightpoetry.studio</p>
</td></tr></table></td></tr></table></body></html>`;
}
