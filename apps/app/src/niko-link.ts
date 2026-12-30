/**
 * Linking Superior Niko without leaving it: it shows this page in a frame. Only its address may (the page's own
 * frame-ancestors), and every other page of this app stays unframeable. Allowing makes the same code Settings makes, which
 * works once, for ten minutes, and tells it to that one address only. Signing in never happens in the frame.
 */
import { api } from './lib/clients';

interface Problem {
  status?: number;
  code?: string;
}
interface Answer {
  code?: string;
  may?: boolean;
}

const call = (method: 'GET' | 'POST') =>
  method === 'GET' ? api.get<Answer>('/v1/me/niko') : api.post<Answer>('/v1/me/niko', {});

const NIKO = 'https://app.midnightpoetry.studio';
const el = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
const main = el('link');
const say = el('say');
const allow = el<HTMLButtonElement>('allow');
const signIn = el<HTMLAnchorElement>('sign-in');
const app = main.dataset.app;
const signInPage = signIn.href;
const tell = (what: object) => window.parent.postMessage(what, NIKO);
let busy = false;
let done = false;
let turn = 0; // An answer that was overtaken by a later tap or look changes nothing.

/** What went wrong, and what to do about it. */
function show(e: Problem) {
  const again = e.code === 'reauth_required';
  const out = e.status === 401;
  const there = out || e.status === 403 || e.status === 428;
  signIn.href = (again && main.dataset.again) || (out ? signInPage : '/');
  signIn.textContent = out || again ? `Sign in to ${app}` : `Open ${app}`;
  signIn.hidden = !there;
  allow.hidden = there;
  say.textContent = again
    ? `For your security, sign in to ${app} again, then come back here.`
    : out
      ? `You’re signed out of ${app}. Sign in, then come back here.`
      : there
        ? `${app} needs something from you first. Open it, then come back here.`
        : e.status
          ? 'That didn’t work. Try again in a moment.'
          : `${app} can’t be reached. Check your connection and try again.`;
}

async function look() {
  if (busy || done) return;
  const mine = ++turn;
  try {
    const r = await call('GET');
    if (mine !== turn) return;
    const may = r.may !== false;
    say.textContent = may ? '' : `Only a grown-up can link ${app}.`;
    signIn.hidden = true;
    allow.hidden = false;
    allow.disabled = !may;
  } catch (e) {
    if (mine !== turn) return;
    show(e as Problem);
    allow.disabled = false;
  }
}

allow.addEventListener('click', async (e) => {
  if (!e.isTrusted || busy || done) return;
  turn++;
  busy = allow.disabled = true;
  try {
    const { code } = await call('POST');
    done = true;
    allow.textContent = 'Allowed';
    say.textContent = '';
    tell({ niko: 'code', code });
  } catch (x) {
    show(x as Problem);
    allow.disabled = false;
  }
  busy = false;
});

if (window.parent === window) {
  say.textContent = 'Open this from Superior Niko, on its page for this app.';
  allow.hidden = true;
} else {
  // Back from signing in, in the other tab.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void look());
  window.addEventListener('focus', () => void look());
  new ResizeObserver(() =>
    tell({ niko: 'size', height: Math.ceil(main.getBoundingClientRect().height) }),
  ).observe(main);
  tell({ niko: 'ready' });
  void look();
}
