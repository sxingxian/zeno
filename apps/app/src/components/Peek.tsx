import { Monkey } from '@zeno/ui';

/** Peek looking over the top of the sheet: for pages with little else on them. */
export function PeekPage({ awake = false, size = 200 }: { awake?: boolean; size?: number }) {
  return (
    <div className="peek-page" aria-hidden="true">
      <Monkey eyes={awake ? 'open' : undefined} width={size} height={size} />
    </div>
  );
}
