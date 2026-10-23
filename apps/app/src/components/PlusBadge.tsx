import { useId } from 'react';

/**
 * Plus badge: Zeno's monkey as a tycoon, in a top hat with a gold band and a
 * gold monocle, on a gold medallion (design C, chosen 23 Oct 2026). Same fur,
 * face and line weight as the mascot. Shown only to Plus and Lifetime members.
 */
export function PlusBadge({ size = 48, lifetime = false }: { size?: number; lifetime?: boolean }) {
  const id = useId().replace(/:/g, '');
  const gold = `pb-gold-${id}`;
  const clip = `pb-clip-${id}`;
  const label = lifetime ? 'Lifetime Plus member' : 'Plus member';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role="img"
      aria-label={label}
      className="plus-badge"
    >
      <title>{label}</title>
      <defs>
        <linearGradient id={gold} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F7DC8A" />
          <stop offset="1" stopColor="#C99A3B" />
        </linearGradient>
        <clipPath id={clip}>
          <circle cx="60" cy="60" r="52" />
        </clipPath>
      </defs>
      <circle cx="60" cy="60" r="58" fill={`url(#${gold})`} />
      <circle cx="60" cy="60" r="52" fill="#F3ECD9" />
      <g clipPath={`url(#${clip})`}>
        <g transform="translate(0 14) scale(.6)">
          <circle cx="44" cy="104" r="17" fill="#C7BCAD" />
          <circle cx="44" cy="104" r="9" fill="#EDB3AC" />
          <circle cx="156" cy="104" r="17" fill="#C7BCAD" />
          <circle cx="156" cy="104" r="9" fill="#EDB3AC" />
          <path
            d="M100 40 C140 40 160 70 160 104 C160 142 134 166 100 166 C66 166 40 142 40 104 C40 70 60 40 100 40 Z"
            fill="#DCD3C6"
          />
          <path
            d="M100 82 C88 68 62 72 64 98 C66 126 82 150 100 152 C118 150 134 126 136 98 C138 72 112 68 100 82 Z"
            fill="#F0C1B9"
          />
          <path
            d="M78 104 Q87 111 96 104"
            stroke="#2A2A30"
            strokeWidth="5"
            fill="none"
            strokeLinecap="round"
          />
          <circle cx="114" cy="106" r="5.5" fill="#2A2A30" />
          <circle cx="114" cy="106" r="13" fill="none" stroke={`url(#${gold})`} strokeWidth="4" />
          <path d="M126 112 q10 18 2 34" stroke="#C99A3B" strokeWidth="2.5" fill="none" />
          <path
            d="M92 128 Q102 134 112 126"
            stroke="#2A2A30"
            strokeWidth="4"
            fill="none"
            strokeLinecap="round"
          />
          <g transform="rotate(-6 100 40)">
            <rect x="56" y="44" width="88" height="10" rx="5" fill="#1F1D1A" />
            <rect x="72" y="-6" width="56" height="52" rx="6" fill="#1F1D1A" />
            <rect x="72" y="30" width="56" height="10" fill={`url(#${gold})`} />
          </g>
        </g>
      </g>
    </svg>
  );
}
