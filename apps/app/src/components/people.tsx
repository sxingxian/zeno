import { PEOPLE_COLOUR_COUNT, personColourVar } from '@zeno/tokens';
import type { Stretch } from '../lib/book';

/** Somebody's colour, for something still owed or chosen. */
export const colourVar = (index: number) => personColourVar(index);
/** The same colour, pale: paid, or not chosen. */
export function tintOf(index: number): string {
  return `var(--t${(((index % PEOPLE_COLOUR_COUNT) + PEOPLE_COLOUR_COUNT) % PEOPLE_COLOUR_COUNT) + 1})`;
}

/** Who has paid and who hasn't, as one thin bar. The words beside it say the same. */
export function Strip({ parts }: { parts: readonly Stretch[] }) {
  return (
    <span className="strip" aria-hidden="true">
      {parts.map((p, i) => (
        <span key={i} style={{ flex: `${p.weight} 1 0`, background: p.colour }} />
      ))}
    </span>
  );
}
