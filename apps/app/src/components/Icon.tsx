const PATHS = {
  back: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4z M12 9.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  photo: 'M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M15.5 8.5h.01',
  pencil: 'M4 20h4L19 9l-4-4L4 16z',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7',
  share: 'M12 15V4M8 8l4-4 4 4M5 13v6h14v-6',
  download: 'M12 4v11M8 11l4 4 4-4M5 19h14',
  copy: 'M8 8h11v11H8z M5 16V5h11',
  history: 'M4 12a8 8 0 1 0 2.3-5.6L4 8.7 M4 4v4.7h4.7 M12 8v4.5l3 2',
  user: 'M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8 M4.5 20c1.4-3.6 4.2-5.5 7.5-5.5s6.1 1.9 7.5 5.5',
  scan: 'M4 8V4h4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M7 12h10',
  trash: 'M5 7h14 M10 7V4h4v3 M7 7l1 13h8l1-13',
  even: 'M5 9h14M5 15h14',
  info: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18 M12 11v6 M12 7.5v.5',
  shield: 'M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6z',
  shieldcheck: 'M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6z M9 12l2 2 4-4',
  key: 'M14.5 4a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11 M10.5 13.5L4 20 M7 17l2.5 2.5',
  grid: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  receipt: 'M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21z M9 8h6 M9 12h6 M9 16h3',
  people:
    'M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 1 0 0 7 M3 20c.9-3.3 3.2-5 6-5s5.1 1.7 6 5 M16 4.5a3.3 3.3 0 0 1 0 6.3 M18 15c1.6.7 2.6 2.3 3 5',
  chart: 'M4 20V10 M10 20V4 M16 20v-7 M21 20H3',
  cog: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6 M19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-2 1.2l-.3 2h-4l-.3-2a7 7 0 0 1-2-1.2l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-2.4L3.4 9.9l2-3.4 1.9.7a7 7 0 0 1 2-1.2l.3-2h4l.3 2a7 7 0 0 1 2 1.2l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 2.4z',
  sun: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  logout: 'M15 4h4v16h-4 M10 8l-4 4 4 4 M6 12h10',
  bill: 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6',
  frame:
    'M4 8V5a1 1 0 0 1 1-1h3 M16 4h3a1 1 0 0 1 1 1v3 M20 16v3a1 1 0 0 1-1 1h-3 M8 20H5a1 1 0 0 1-1-1v-3 M7 12h10',
  flash: 'M13 3L5 14h6l-1 7 8-11h-6z',
  play: 'M3 8a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z M10 9.5v5l4.5-2.5z',
  star: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z',
  gallery:
    'M6 5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z M9 8.4a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2 M21 16l-5-5-8 8',
  search: 'M11 4.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13 M16 16l4 4',
  chat: 'M4 20l1.5-4A8 8 0 1 1 8 18.5z',
  send: 'M21 4L3 11l6 2 2 6 3-4 4 3z',
  divide: 'M5 12h14 M12 6.5h.01 M12 17.5h.01',
  merge: 'M3 6h3.5c4.5 0 4.5 6 9 6H21 M3 18h3.5c4.5 0 4.5-6 9-6 M17.5 8.5L21 12l-3.5 3.5',
  fork: 'M7 3v8 M5 3v5a2 2 0 0 0 4 0V3 M7 11v10 M16 3c-1.7 0-3 2.2-3 5s1.3 4 3 4v9 M16 3v18',
  bag: 'M5 8h14l-1 12H6z M9 8V6a3 3 0 0 1 6 0v2',
  basket: 'M4 9h16l-2 10H6z M8 9l3-5 M16 9l-3-5',
  car: 'M5 16V11l2-5h10l2 5v5 M3 16h18 M7 19v-3 M17 19v-3 M7.5 12.5h.01 M16.5 12.5h.01',
  tag: 'M3 12V4h8l10 10-8 8z M7.5 8.5h.01',
  gift: 'M4 11h16v9H4z M3 7h18v4H3z M12 7v13 M12 7c-2-4-6-4-6-1.5S10 7 12 7 M12 7c2-4 6-4 6-1.5S14 7 12 7',
  cup: 'M5 8h11v6a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z M16 9h1.5a2.5 2.5 0 0 1 0 5H16 M8 3v2 M12 3v2',
  glass: 'M7 3h10l-1 8a4 4 0 0 1-8 0z M12 15v6 M8 21h8',
  cake: 'M4 20h16 M5 20v-8h14v8 M5 16c1.8 1.4 2.9 1.4 4.7 0s2.9 1.4 4.6 0 2.9 1.2 4.7 0 M12 12V8 M12 5v.01',
  home: 'M4 11l8-7 8 7 M6 9.5V20h12V9.5 M10 20v-6h4v6',
  drop: 'M12 3c3.5 4.2 6 7.3 6 10.5a6 6 0 0 1-12 0C6 10.3 8.5 7.2 12 3z',
  trend: 'M4 16l5-5 4 4 7-8 M15 7h5v5',
  layers: 'M12 4l8 4-8 4-8-4z M4 12l8 4 8-4 M4 16l8 4 8-4',
  lang: 'M4 6h9 M8.5 4v2 M11 6c-1 4-3.5 6.5-7 8 M6 9c1 2.5 3 4 6 5 M13 20l4-9 4 9 M14.4 17h5.2',
  signal: 'M5 19v-3 M10 19v-6 M15 19v-9 M20 19V6',
  card: 'M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z M3 10h18 M14.5 14.5h3',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, stroke = 1.8 }: { name: IconName; size?: number; stroke?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
