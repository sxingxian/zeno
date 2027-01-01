import { Icon, type IconName } from './Icon';

/** The four ways to send something, the same on every page that sends. */
export function SendRow({
  onChat,
  middle,
  onMore,
  disabled = false,
  noMore = false,
}: {
  onChat: (app: 'whatsapp' | 'telegram') => void;
  middle: { icon: IconName; label: string; go: () => void };
  onMore: () => void;
  disabled?: boolean;
  noMore?: boolean;
}) {
  const ways: { icon: IconName; label: string; go: () => void; off?: boolean }[] = [
    { icon: 'chat', label: 'WhatsApp', go: () => onChat('whatsapp') },
    { icon: 'send', label: 'Telegram', go: () => onChat('telegram') },
    middle,
    { icon: 'share', label: 'More', go: onMore, off: noMore },
  ];
  return (
    <ul className="plain-list send-row" aria-label="Send with">
      {ways.map((w) => (
        <li key={w.icon}>
          <button type="button" onClick={w.go} disabled={disabled || w.off}>
            <Icon name={w.icon} size={22} stroke={1.7} />
            <span aria-live={w === middle ? 'polite' : undefined}>{w.label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
