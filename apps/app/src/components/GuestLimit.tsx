import { Link } from 'react-router';
import { Icon } from './Icon';

/** Only some phones say which connection they're on. The others are most likely on Wi-Fi. */
const onMobileData = () =>
  (navigator as Navigator & { connection?: { type?: string } }).connection?.type === 'cellular';

/** No room for another guest just now: an account doesn't count towards the limit. */
export function GuestLimit({
  toDo,
  next,
  busy = false,
  onAccount,
  onRetry,
}: {
  /** What the account lets them do: "open the bill". */
  toDo: string;
  /** Where to carry on once signed in. */
  next: string;
  busy?: boolean;
  /** They're off to sign up or sign in. */
  onAccount?: () => void;
  onRetry: () => void;
}) {
  const mobile = onMobileData();
  const network = mobile ? 'network' : 'Wi-Fi';
  const retry = (label: string) => (
    <button type="button" className="z-link" disabled={busy} aria-busy={busy} onClick={onRetry}>
      {label}
    </button>
  );
  return (
    <main className="guest-limit">
      <section className="z-card" role="alert" aria-labelledby="guest-limit-title">
        <h1 id="guest-limit-title" className="z-display">
          This {network} has reached its guest limit
        </h1>
        <p className="z-muted">
          Too many guests have joined from this {network} in the past hour. Create a free account to {toDo}{' '}
          now.
        </p>
        <Link to={`/signup?next=${next}`} className="z-btn z-btn--block z-btn--lg" onClick={onAccount}>
          Create a free account
        </Link>
        <Link
          to={`/signin?next=${next}`}
          className="z-btn z-btn--block z-btn--lg z-btn--soft"
          onClick={onAccount}
        >
          I already have an account
        </Link>
        <p className="guest-limit-note z-muted small">
          <Icon name="signal" size={20} />
          <span>
            Prefer to continue as a guest?{' '}
            {mobile ? <>{retry('Try again')} later.</> : <>Switch to mobile data and {retry('try again')}.</>}
          </span>
        </p>
      </section>
    </main>
  );
}
