/**
 * Illustrations from the PWA mockups (Paper & ink). All decorative: aria-hidden.
 * Motion lives in app.css (.sc-*) and stops under prefers-reduced-motion.
 */

const TOWEL =
  'M70 30 h60 v18 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 z';
const HEAD =
  'M100 40 C140 40 160 70 160 104 C160 142 134 166 100 166 C66 166 40 142 40 104 C40 70 60 40 100 40 Z';
const FACE =
  'M100 82 C88 68 62 72 64 98 C66 126 82 150 100 152 C118 150 134 126 136 98 C138 72 112 68 100 82 Z';

/** 1A · Welcome, light: Zeno soaking in an onsen, steam, ripples, a swaying leaf. */
export function OnsenScene({ view = '60 60 560 460' }: { view?: string }) {
  return (
    <svg
      className="scene-svg"
      viewBox={view}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="520" cy="150" r="46" fill="#F8EADB" />
      <g className="sc-drift" fill="#FFFFFF" fillOpacity="0.85">
        <rect x="110" y="132" width="150" height="32" rx="16" />
        <circle cx="150" cy="132" r="22" />
        <circle cx="192" cy="122" r="28" />
      </g>
      <path d="M0 330 C120 280 230 300 340 322 S 570 284 680 302 V680 H0 Z" fill="#CBC4DD" opacity="0.8" />
      <path d="M0 386 C150 344 270 374 390 364 S 590 334 680 352 V680 H0 Z" fill="#B9CAB5" />
      <path d="M0 440 C160 420 300 432 420 428 S 620 418 680 426 V680 H0 Z" fill="#EAE2D4" />
      <ellipse cx="340" cy="526" rx="262" ry="98" fill="#D7CFC3" />
      <ellipse cx="340" cy="526" rx="238" ry="80" fill="#A9BDDD" />
      <g fill="none" stroke="#FFFFFF" strokeWidth="7" strokeLinecap="round">
        <path className="sc-steam" d="M250 300 c-12 -14 12 -24 0 -40" />
        <path className="sc-steam sc-steam--late" d="M440 296 c-12 -14 12 -24 0 -40" />
      </g>
      <g transform="translate(180 270) scale(1.6)">
        <circle cx="44" cy="104" r="17" fill="#C7BCAD" />
        <circle cx="44" cy="104" r="9" fill="#EDB3AC" />
        <circle cx="156" cy="104" r="17" fill="#C7BCAD" />
        <circle cx="156" cy="104" r="9" fill="#EDB3AC" />
        <path d={HEAD} fill="#DCD3C6" />
        <path d={FACE} fill="#F0C1B9" />
        <path
          d="M78 104 Q87 111 96 104 M104 104 Q113 111 122 104"
          stroke="#2A2A30"
          strokeWidth="3.4"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="M93 133 Q100 138 107 133"
          stroke="#9A6660"
          strokeWidth="2.4"
          fill="none"
          strokeLinecap="round"
        />
        <ellipse cx="76" cy="124" rx="7" ry="4" fill="#E79C98" opacity="0.45" />
        <ellipse cx="124" cy="124" rx="7" ry="4" fill="#E79C98" opacity="0.45" />
        <g transform="rotate(-8 100 44)">
          <path d={TOWEL} fill="#FFFDF8" stroke="#E2DCD0" strokeWidth="1.2" />
          <path d="M78 38 H104 M112 38 H122" stroke="#BDB4A3" strokeWidth="2.6" strokeLinecap="round" />
        </g>
      </g>
      <path d="M102 526 C190 494 490 494 578 526 A238 80 0 0 1 102 526 Z" fill="#A9BDDD" />
      <ellipse
        className="sc-ripple"
        cx="340"
        cy="516"
        rx="120"
        ry="16"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="3"
      />
      <g className="sc-sway">
        <path d="M560 512 C564 470 554 440 540 410" stroke="#6F8A70" strokeWidth="3" fill="none" />
        <path d="M550 444 c24 -8 32 -26 30 -38 c-14 4 -28 16 -30 38 z" fill="#8BA48A" />
        <path d="M546 470 c-24 -4 -36 -20 -36 -32 c16 0 30 12 36 32 z" fill="#9DB59B" />
      </g>
    </svg>
  );
}

// Fixed star field (seeded), so it never shifts between renders.
const STARS = (() => {
  let s = 717;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  return Array.from({ length: 26 }, () => ({
    x: (rnd() * 97).toFixed(1),
    y: Math.round(rnd() * 420) + 10,
    size: (1 + rnd() * 2).toFixed(1),
    dur: (2 + rnd() * 3).toFixed(1),
    delay: (rnd() * 3).toFixed(1),
  }));
})();

/** 1B · Welcome, dark: Zeno asleep on the crescent moon among the stars. */
export function MidnightScene() {
  return (
    <>
      <div className="stars" aria-hidden="true">
        {STARS.map((st, i) => (
          <span
            key={i}
            style={{
              left: `${st.x}%`,
              top: st.y,
              width: `${st.size}px`,
              height: `${st.size}px`,
              animationDuration: `${st.dur}s`,
              animationDelay: `${st.delay}s`,
            }}
          />
        ))}
      </div>
      <svg className="moon-svg" viewBox="0 0 560 560" aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id="zMoonGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="#F3E6D3" stopOpacity="0.35" />
            <stop offset="1" stopColor="#F3E6D3" stopOpacity="0" />
          </radialGradient>
          <mask id="zMoonMask">
            <rect width="560" height="560" fill="#FFFFFF" />
            <circle cx="372" cy="222" r="172" fill="#000000" />
          </mask>
        </defs>
        <circle className="sc-glow" cx="300" cy="280" r="270" fill="url(#zMoonGlow)" />
        <circle cx="300" cy="280" r="200" fill="#F3E6D3" mask="url(#zMoonMask)" />
        <g className="sc-swing">
          <path
            d="M398 380 C436 398 444 448 420 470 C410 478 398 468 408 460"
            stroke="#B9AFA2"
            strokeWidth="9"
            fill="none"
            strokeLinecap="round"
          />
        </g>
        <ellipse cx="360" cy="372" rx="48" ry="34" fill="#CFC6B9" />
        <ellipse cx="360" cy="380" rx="30" ry="22" fill="#DED6CA" />
        <g transform="rotate(-5 356 382)">
          <path
            d="M336 360 h40 v34 l-4 4 l-4 -4 l-4 4 l-4 -4 l-4 4 l-4 -4 l-4 4 l-4 -4 l-4 4 l-4 -4 z"
            fill="#FBF9F5"
          />
        </g>
        <ellipse cx="336" cy="376" rx="9" ry="7" fill="#E2ABA3" />
        <ellipse cx="380" cy="372" rx="9" ry="7" fill="#E2ABA3" />
        <g transform="translate(276 217) scale(0.8)">
          <circle cx="44" cy="104" r="17" fill="#B9AFA2" />
          <circle cx="156" cy="104" r="17" fill="#B9AFA2" />
          <path d={HEAD} fill="#CFC6B9" />
          <path d={FACE} fill="#E6B3AB" />
          <path
            d="M78 108 Q87 114 96 108 M104 108 Q113 114 122 108"
            stroke="#23242F"
            strokeWidth="3.6"
            fill="none"
            strokeLinecap="round"
          />
          <g transform="rotate(-8 100 44)">
            <path d={TOWEL} fill="#F3F1EC" />
          </g>
        </g>
      </svg>
    </>
  );
}

/** Zeno holding up an envelope: sign-in and code screens. */
export function MailScene() {
  return (
    <div className="mail-scene" aria-hidden="true">
      <svg viewBox="0 0 220 150" width="220" height="150" focusable="false">
        <g transform="translate(58 4) scale(0.52)">
          <circle cx="44" cy="104" r="17" fill="#C7BCAD" />
          <circle cx="44" cy="104" r="9" fill="#EDB3AC" />
          <circle cx="156" cy="104" r="17" fill="#C7BCAD" />
          <circle cx="156" cy="104" r="9" fill="#EDB3AC" />
          <path d={HEAD} fill="#DCD3C6" />
          <path d={FACE} fill="#F0C1B9" />
          <g className="z-blink">
            <circle cx="86" cy="104" r="6" fill="#2A2A30" />
            <circle cx="114" cy="104" r="6" fill="#2A2A30" />
          </g>
          <g transform="rotate(-8 100 44)">
            <path d={TOWEL} fill="#FFFDF8" stroke="#E2DCD0" strokeWidth="2" />
          </g>
        </g>
        <g className="sc-bob">
          <rect x="54" y="80" width="112" height="70" rx="10" fill="#FFFDF8" />
          <path
            d="M54 86 L110 120 L166 86"
            fill="none"
            stroke="#DDD5C6"
            strokeWidth="3"
            strokeLinejoin="round"
          />
        </g>
        <ellipse cx="68" cy="82" rx="11" ry="8" fill="#E9B8B0" />
        <ellipse cx="152" cy="82" rx="11" ry="8" fill="#E9B8B0" />
      </svg>
    </div>
  );
}

/** The onsen again, closer in: behind the sheet on the first visit Home. */
export function HomeScene() {
  return <OnsenScene view="90 190 500 400" />;
}
