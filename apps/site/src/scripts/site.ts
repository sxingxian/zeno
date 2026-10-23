import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { API_URL } from '../data/site';
import { taxName } from '@zeno/core';

gsap.registerPlugin(ScrollTrigger);

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = window.matchMedia('(pointer: fine) and (min-width: 1024px)').matches;

// ---- Smooth scrolling (Lenis) on desktop only, synced with ScrollTrigger
if (!reduced && finePointer) {
  const lenis = new Lenis({ lerp: 0.11, wheelMultiplier: 1, anchors: { offset: -80 } });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
}

// ---- Reveal on scroll (GSAP + ScrollTrigger)
const reveals = gsap.utils.toArray<HTMLElement>('[data-reveal]');
if (reduced) {
  gsap.set(reveals, { opacity: 1, y: 0 });
} else {
  reveals.forEach((el) => {
    gsap.to(el, {
      opacity: 1,
      y: 0,
      duration: 0.9,
      ease: 'power3.out',
      scrollTrigger: { trigger: el, start: 'top 88%', once: true },
    });
  });
  const receipt = document.querySelector('[data-float]');
  if (receipt) {
    gsap.from(receipt, { y: 40, rotate: -4, opacity: 0, duration: 1.1, ease: 'power3.out', delay: 0.2 });
    gsap.to(receipt, {
      yPercent: -6,
      ease: 'none',
      scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true },
    });
  }
}

// ---- Header border once scrolled
const head = document.querySelector('[data-head]');
const onScroll = () => head?.classList.toggle('is-scrolled', window.scrollY > 8);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

// ---- Theme toggle (follows the system until chosen; remembered on this device)
document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
  const root = document.documentElement;
  const current =
    root.getAttribute('data-theme') ??
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  root.setAttribute('data-theme', next);
  try {
    localStorage.setItem('zeno-theme', next);
  } catch {
    /* private mode */
  }
});

// ---- How it works: accessible tabs (arrow keys move between steps)
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tab]'));
function selectTab(i: number, focus = false) {
  tabs.forEach((t, j) => {
    const on = i === j;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    const end = t.querySelector('.end');
    if (end) end.textContent = on ? '●' : (end.getAttribute('data-label') ?? end.textContent);
    const panel = document.getElementById(`panel-${j}`);
    if (panel) {
      panel.hidden = !on;
      if (on && !reduced)
        gsap.fromTo(panel, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power2.out' });
    }
  });
  if (focus) tabs[i]?.focus();
}
tabs.forEach((t, i) => {
  const end = t.querySelector('.end');
  if (end) end.setAttribute('data-label', end.textContent ?? '');
  t.addEventListener('click', () => selectTab(i));
  t.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      selectTab((i + 1) % tabs.length, true);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      selectTab((i - 1 + tabs.length) % tabs.length, true);
    }
  });
});
if (tabs.length) selectTab(0);

// ---- Fair splits: even vs by item
const money = (c: number) => `S$${(Math.abs(c) / 100).toFixed(2)}`;
const fairButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-fair-toggle] [data-mode]'),
);
const persons = Array.from(document.querySelectorAll<HTMLElement>('[data-person]'));
const verdict = document.querySelector('[data-verdict]');
function setMode(mode: 'fair' | 'even') {
  fairButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  let over = 0;
  persons.forEach((p) => {
    const fair = Number(p.dataset.fair);
    const even = Number(p.dataset.even);
    const amt = mode === 'fair' ? fair : even;
    const amountEl = p.querySelector<HTMLElement>('[data-amount]');
    const bar = p.querySelector<HTMLElement>('[data-bar]');
    const diff = p.querySelector<HTMLElement>('[data-diff]');
    const cap = p.querySelector<HTMLElement>('[data-caption]');
    if (bar) bar.style.width = `${((amt / 6000) * 100).toFixed(1)}%`;
    if (cap) cap.textContent = `· ${mode === 'fair' ? p.dataset.cap : 'one third'}`;
    if (amountEl) {
      const from = Number(amountEl.dataset.cents ?? fair);
      amountEl.dataset.cents = String(amt);
      if (reduced) amountEl.textContent = money(amt);
      else {
        const o = { v: from };
        gsap.to(o, {
          v: amt,
          duration: 0.6,
          ease: 'power2.out',
          onUpdate: () => (amountEl.textContent = money(Math.round(o.v))),
        });
      }
    }
    if (diff) {
      const delta = even - fair;
      if (mode === 'fair') {
        diff.textContent = 'Matches what they ordered';
        diff.className = 'diff good';
      } else if (delta > 0) {
        over += delta;
        diff.textContent = `Overpays ${money(delta)}`;
        diff.className = 'diff warn';
      } else {
        diff.textContent = `Pays ${money(delta)} less`;
        diff.className = 'diff muted';
      }
    }
  });
  if (verdict) {
    verdict.textContent =
      mode === 'fair'
        ? 'Each person pays for what they ordered, to the cent.'
        : `Even split: Ben and Chen overpay by ${money(over)} between them.`;
  }
}
fairButtons.forEach((b) =>
  b.addEventListener('click', () => setMode(b.dataset.mode === 'even' ? 'even' : 'fair')),
);
if (persons.length) setMode('fair');

// ---- Plans: prices and allowances come from the admin portal (via the API)
type Plans = {
  country?: string | null;
  pwa?: Record<string, { max: number | null; period: string }>;
  prices?: Partial<Record<'monthly' | 'yearly', { amountCents: number; currency: string }>> & {
    lifetime?: { amountCents: number; currency: string; saleEndsAt: string | null };
  };
};
const priceEl = document.querySelector<HTMLElement>('[data-price]');
const pendingEl = document.querySelector<HTMLElement>('[data-price-pending]');
const billing = document.querySelector<HTMLElement>('[data-billing]');
let period: 'monthly' | 'yearly' = 'monthly';

function showPrice() {
  if (!priceEl) return;
  const monthly = priceEl.dataset.monthly ?? '';
  const yearly = priceEl.dataset.yearly ?? '';
  const use = period === 'yearly' && yearly ? 'yearly' : monthly ? 'monthly' : yearly ? 'yearly' : null;
  priceEl.hidden = !use;
  if (pendingEl) pendingEl.hidden = !!use;
  if (billing) billing.hidden = !(monthly && yearly);
  if (!use) return;
  const per = document.createElement('small');
  per.textContent = use === 'yearly' ? '/ year' : '/ month';
  priceEl.textContent = `${use === 'yearly' ? yearly : monthly} `;
  priceEl.append(per);
}

billing?.querySelectorAll<HTMLButtonElement>('[data-bill]').forEach((b, _, all) => {
  b.addEventListener('click', () => {
    all.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    period = b.dataset.bill === 'yearly' ? 'yearly' : 'monthly';
    showPrice();
  });
});

const fmtPrice = (p?: { amountCents: number }) =>
  p ? `S$${(p.amountCents / 100).toFixed(2).replace(/\.00$/, '')}` : '';
const limitEls = document.querySelectorAll<HTMLElement>('[data-limit]');
if (limitEls.length || priceEl) {
  fetch(`${API_URL}/v1/public/plans`, { credentials: 'omit', referrerPolicy: 'no-referrer' })
    .then((r) => (r.ok ? (r.json() as Promise<Plans>) : null))
    .then((d) => {
      if (!d) return;
      // The connection's country (Cloudflare) beats the browser's guess.
      if (d.country) {
        const name = taxName(d.country);
        document.querySelectorAll<HTMLElement>('[data-tax]').forEach((el) => {
          if (el.textContent !== name) el.textContent = name;
        });
      }
      limitEls.forEach((el) => {
        const l = d.pwa?.[el.dataset.limit ?? ''];
        if (!l) return;
        el.textContent = l.max == null ? 'unlimited AI scans' : `${l.max} AI scans a ${l.period}`;
      });
      if (priceEl && d.prices) {
        priceEl.dataset.monthly = fmtPrice(d.prices.monthly);
        priceEl.dataset.yearly = fmtPrice(d.prices.yearly);
        showPrice();
      }
      // Lifetime is only listed while its sale window is open.
      const lifeEl = document.querySelector<HTMLElement>('[data-lifetime]');
      const life = d.prices?.lifetime;
      if (lifeEl && life) {
        const until = life.saleEndsAt
          ? ` · until ${new Date(life.saleEndsAt).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short' })}`
          : '';
        lifeEl.textContent = `Or ${fmtPrice(life)} once for lifetime Plus${until}`;
        lifeEl.hidden = false;
      }
    })
    .catch(() => undefined);
}
