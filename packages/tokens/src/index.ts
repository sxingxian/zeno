/** People colours in assignment order (light, dark). Always shown with a name or initial. */
export const PEOPLE_COLOURS = [
  { light: '#E7B8BF', dark: '#F0B7C2', tint: '#F7E3E6' },
  { light: '#9DB3D6', dark: '#A9C2EE', tint: '#E3E9F3' },
  { light: '#8BA48A', dark: '#A8C8A3', tint: '#E6ECE5' },
  { light: '#C9B37A', dark: '#E2CC8F', tint: '#F3ECD9' },
  { light: '#B8AED7', dark: '#D6CFF0', tint: '#EDE8F4' },
  { light: '#D88E68', dark: '#F2B898', tint: '#F6E3D6' },
] as const;

export const SHARED_TINT = '#EDE8F4';

export function personColour(index: number) {
  return PEOPLE_COLOURS[((index % PEOPLE_COLOURS.length) + PEOPLE_COLOURS.length) % PEOPLE_COLOURS.length]!;
}

/** Fixed palette for the share image: the same in light and dark mode. */
export const SHARE_IMAGE = {
  background: '#F6F1E7',
  rule: 'rgba(157,179,214,0.30)',
  margin: 'rgba(231,184,191,0.75)',
  paper: '#FFFDF8',
  ink: '#1F1D1A',
  ink2: '#4A453D',
  muted: '#5A544A',
  dash: '#CFC8BA',
} as const;

export const THEME_COLOR = { light: '#F6F1E7', dark: '#121216' } as const;
