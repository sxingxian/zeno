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

/** Who has an item: small faces, overlapping. The words beside them say the names. */
export function Faces({ people }: { people: readonly { name: string; colourIndex: number }[] }) {
  if (people.length === 0) return null;
  const shown = people.length > 4 ? people.slice(0, 3) : people;
  return (
    <span className="faces" aria-hidden="true">
      {shown.map((p, i) => (
        <span key={i} style={{ background: colourVar(p.colourIndex) }}>
          {(p.name.trim()[0] ?? '?').toUpperCase()}
        </span>
      ))}
      {people.length > shown.length && <span className="is-more">+{people.length - shown.length}</span>}
    </span>
  );
}

/** Everyone's share of a bill side by side: strong while they still owe, pale once it's paid. */
export function PeopleBar({
  people,
}: {
  people: readonly { name: string; colourIndex: number; cents: number; text: string; owing: boolean }[];
}) {
  const shown = people.filter((p) => p.cents > 0);
  if (shown.length === 0) return null;
  const many = shown.length > 4;
  return (
    <div className={`people-bar${many ? ' is-many' : ''}`} aria-hidden="true">
      {shown.map((p, i) => (
        <span
          key={i}
          className={`seg${p.owing ? '' : ' is-paid'}`}
          style={{
            flex: `${p.cents} 1 0`,
            background: p.owing ? colourVar(p.colourIndex) : tintOf(p.colourIndex),
          }}
        >
          <span>{many ? (p.name.trim()[0] ?? '?') : p.name}</span>
          {!many && <strong>{p.text.replace(/^[^\d]+/, '')}</strong>}
        </span>
      ))}
    </div>
  );
}
