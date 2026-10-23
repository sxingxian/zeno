import type { SVGProps } from 'react';

export interface MonkeyProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  /** Eyes: closed arcs (calm) or open with highlights (peeking). */
  eyes?: 'closed' | 'open';
  /** Dusk tones for dark surfaces. */
  night?: boolean;
  /** Crop to the head only (logo) or include ears fully. */
  title?: string;
}

/**
 * Zeno, the snow monkey, wearing the receipt like an onsen towel.
 * Decorative by default; pass `title` to make it meaningful to screen readers.
 */
export function Monkey({ eyes = 'closed', night = false, title, ...rest }: MonkeyProps) {
  const fur = night ? '#CFC6B9' : '#DCD3C6';
  const fur2 = night ? '#BDB2A3' : '#C7BCAD';
  const face = night ? '#E6B3AB' : '#F0C1B9';
  const ear = night ? '#D9A39C' : '#EDB3AC';
  const towel = night ? '#F4EFE6' : '#FBF9F5';
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true as const };
  return (
    <svg viewBox="26 22 148 148" {...a11y} {...rest}>
      <circle cx="44" cy="104" r="17" fill={fur2} />
      <circle cx="44" cy="104" r="9" fill={ear} />
      <circle cx="156" cy="104" r="17" fill={fur2} />
      <circle cx="156" cy="104" r="9" fill={ear} />
      <path
        d="M100 40 C140 40 160 70 160 104 C160 142 134 166 100 166 C66 166 40 142 40 104 C40 70 60 40 100 40 Z"
        fill={fur}
      />
      <path
        d="M100 82 C88 68 62 72 64 98 C66 126 82 150 100 152 C118 150 134 126 136 98 C138 72 112 68 100 82 Z"
        fill={face}
      />
      {eyes === 'closed' ? (
        <path
          d="M78 104 Q87 111 96 104 M104 104 Q113 111 122 104"
          stroke="#2A2A30"
          strokeWidth="5"
          fill="none"
          strokeLinecap="round"
        />
      ) : (
        <g className="z-blink">
          <circle cx="86" cy="106" r="6.5" fill="#2A2A30" />
          <circle cx="114" cy="106" r="6.5" fill="#2A2A30" />
          <circle cx="88.5" cy="103.5" r="2" fill="#FFFFFF" />
          <circle cx="116.5" cy="103.5" r="2" fill="#FFFFFF" />
        </g>
      )}
      <g transform="rotate(-8 100 44)">
        <path
          d="M70 30 h60 v18 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 z"
          fill={towel}
          stroke="#E2DCD0"
          strokeWidth="2"
        />
      </g>
    </svg>
  );
}

export function Logo({
  size = 32,
  night = false,
  label = 'Zeno',
}: {
  size?: number;
  night?: boolean;
  label?: string;
}) {
  return (
    <span className="z-logo" aria-label={label} role="img">
      <Monkey width={size} height={size} night={night} />
      <span className="z-logo-word" aria-hidden="true">
        zeno
      </span>
    </span>
  );
}
