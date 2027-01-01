import { ApiRequestError, errorMessage } from '@zeno/ui';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { PayLine, QrCode } from '../components/claim';
import { Icon } from '../components/Icon';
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
        <FlowHeader title="Send the bill" backTo="/history" />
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
      <FlowHeader title="Send the bill" backTo={`/tap/${id}`} />
      <main className="screen-main with-footer">
        <h2 className="z-display page-lead">Everyone taps their own</h2>
        {url ? (
          <>
            <section className="z-card qr-card">
              <QrCode text={url} label="QR code to open this bill" />
              <p className="strong">Still at the table? Let them scan this.</p>
              <p className="z-muted small">It opens this bill. It can’t take a payment.</p>
            </section>
            <ul className="share-actions plain-list" aria-label="Send the link">
              <li>
                <button type="button" onClick={() => openChat('whatsapp', text, url)}>
                  <Icon name="chat" size={22} stroke={1.7} />
                  WhatsApp
                </button>
              </li>
              <li>
                <button type="button" onClick={() => openChat('telegram', text, url)}>
                  <Icon name="send" size={22} stroke={1.7} />
                  Telegram
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url);
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 2000);
                    } catch {
                      setError('Copying didn’t work here. Use WhatsApp, Telegram or More.');
                    }
                  }}
                >
                  <Icon name={copied ? 'check' : 'copy'} size={22} stroke={1.7} />
                  <span aria-live="polite">{copied ? 'Copied' : 'Copy link'}</span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  disabled={typeof navigator.share !== 'function'}
                  onClick={() => {
                    navigator.share({ text: text(), url }).catch((e: unknown) => {
                      if ((e as Error).name !== 'AbortError')
                        setError('Sharing didn’t work here. Copy the link instead.');
                    });
                  }}
                >
                  <Icon name="share" size={22} stroke={1.7} />
                  More
                </button>
              </li>
            </ul>
          </>
        ) : (
          <section className="z-card z-stack">
            <p>
              This phone doesn’t have the link. For safety, Zeno only keeps a scrambled copy, so make a new
              one. The old link stops working; everyone’s picks stay.
            </p>
            <button type="button" className="z-btn z-btn--block" onClick={replace} disabled={busy}>
              {busy ? 'Making a new link…' : 'Make a new link'}
            </button>
          </section>
        )}
        <ErrorNote message={error} />
        {view.people.some((p) => p.isPayer && p.isOwner) && <PayLine value={pay} onChange={setPay} />}
        <p className="fine-print">
          <Icon name="shieldcheck" size={20} />
          <span>
            Anyone with the link can see names, items and amounts. Tapping stops when you lock the bill. The
            link closes after 30 days.
          </span>
        </p>
      </main>
      <div className="footer-cta">
        <Link to={`/tap/${id}`} className="z-btn z-btn--block z-btn--lg">
          See who’s tapping
        </Link>
      </div>
    </div>
  );
}
