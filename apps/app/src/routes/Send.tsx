import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { PayLine, QrCode } from '../components/claim';
import { SendRow } from '../components/SendRow';
import { ErrorNote, FlowHeader, Spinner } from '../components/ui';
import { api } from '../lib/clients';
import {
  inviteText,
  joinUrl,
  linkToken,
  openChat,
  readPayLine,
  rememberLink,
  type LinkView,
} from '../lib/links';

/** A2: the QR code and the ways to send a claim link. */
export function Send() {
  const { id = '' } = useParams();
  const [view, setView] = useState<LinkView | null>(null);
  const [token, setToken] = useState<string | null>(() => linkToken(id));
  const [pay, setPay] = useState(readPayLine);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await api.get<LinkView>(`/v1/links/${encodeURIComponent(id)}`));
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function replace() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ token: string }>(`/v1/links/${encodeURIComponent(id)}/replace`);
      rememberLink(id, r.token);
      setToken(r.token);
    } catch (e) {
      setError(errorMessage(e instanceof ApiRequestError ? e.code : 'network'));
    } finally {
      setBusy(false);
    }
  }

  if (!view)
    return error ? (
      <div className="screen">
        <FlowHeader title="Send the bill" backTo="/home" />
        <main className="screen-main">
          <ErrorNote message={error} />
        </main>
      </div>
    ) : (
      <Spinner label="Getting your link" />
    );

  const merchant = view.receipt.merchant;
  const url = token ? joinUrl(token) : null;
  const text = (link?: string) => inviteText(merchant, pay, link);

  return (
    <div className="screen send-screen">
      <FlowHeader title="Everyone taps their own" backTo={`/tap/${id}`} />
      <main className="screen-main with-footer">
        {url ? (
          <>
            <section className="qr-side">
              <QrCode text={url} label="QR code to open this bill" />
              <p className="strong">Still at the table? Let them scan this.</p>
              <p className="z-muted small">It opens this bill. It can’t take a payment.</p>
            </section>
            <SendRow
              onChat={(app) => openChat(app, text, url)}
              middle={{
                icon: copied ? 'check' : 'copy',
                label: copied ? 'Copied' : 'Copy link',
                go: async () => {
                  try {
                    await navigator.clipboard.writeText(url);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 2000);
                  } catch {
                    setError('Copying didn’t work here. Use WhatsApp, Telegram or More.');
                  }
                },
              }}
              noMore={typeof navigator.share !== 'function'}
              onMore={() => {
                navigator.share({ text: text(), url }).catch((e: unknown) => {
                  if ((e as Error).name !== 'AbortError')
                    setError('Sharing didn’t work here. Copy the link instead.');
                });
              }}
            />
          </>
        ) : (
          <section className="z-stack">
            <p>
              This phone doesn’t have the link. For safety, Zeno only keeps a scrambled copy, so make a new one.
              The old link stops working, and everyone’s picks stay.
            </p>
            <button type="button" className="z-btn z-btn--block" onClick={replace} disabled={busy}>
              {busy ? 'Making a new link…' : 'Make a new link'}
            </button>
          </section>
        )}
        <ErrorNote message={error} />
        {view.people.some((p) => p.isPayer && p.isOwner) && <PayLine value={pay} onChange={setPay} />}
        <span className="grow" />
        <p className="z-muted small" style={{ margin: 0 }}>
          Anyone with the link can see names, items and amounts. It closes after 30 days.
        </p>
      </main>
      <div className="footer-cta">
        <Link to={`/tap/${id}`} className="z-btn z-btn--block">
          See who’s picking
        </Link>
      </div>
    </div>
  );
}
