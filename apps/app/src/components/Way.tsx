import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon, type IconName } from './Icon';

/** One thing to do in a pop-up, as a row in a `.ways` list. */
export function Way({
  icon,
  face,
  title,
  sub,
  to,
  replace,
  onClick,
  danger = false,
}: {
  icon?: IconName;
  /** Somebody's picture in place of the icon. */
  face?: ReactNode;
  title: string;
  sub?: string;
  to?: string;
  replace?: boolean;
  onClick?: () => void;
  danger?: boolean;
}) {
  const inner = (
    <>
      {face}
      {icon && (
        <span className="way-icon" aria-hidden="true">
          <Icon name={icon} size={21} />
        </span>
      )}
      <span className="way-text">
        <strong>{title}</strong>
        {sub && <span>{sub}</span>}
      </span>
      <span className="chev-r">
        <Icon name="back" size={16} stroke={2} />
      </span>
    </>
  );
  const cls = `way${danger ? ' is-danger' : ''}`;
  return (
    <li>
      {to ? (
        <Link to={to} replace={replace} className={cls} onClick={onClick}>
          {inner}
        </Link>
      ) : (
        <button type="button" className={cls} onClick={onClick}>
          {inner}
        </button>
      )}
    </li>
  );
}
