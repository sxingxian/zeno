import { Link } from 'react-router';
import { formatDate } from '../lib/format';
import type { BillRow } from '../lib/book';
import { Strip } from './people';

/** One bill in a list: the day, the place, who still owes, and what's left. */
export function BillLine({ row, month = false }: { row: BillRow; month?: boolean }) {
  return (
    <Link to={row.href} className="bill-line">
      <span className="bill-day">
        <strong>{Number(row.day.slice(8, 10))}</strong>
        {month && formatDate(row.day, { month: 'short' })}
      </span>
      <span className="bill-mid">
        <strong>{row.name}</strong>
        <Strip parts={row.strip} />
      </span>
      <span className="bill-end">
        <span className="amt">{row.amount}</span>
        <span className={row.way === 'in' ? 'is-in' : row.way === 'out' ? 'is-out' : undefined}>
          {row.status}
        </span>
      </span>
    </Link>
  );
}
