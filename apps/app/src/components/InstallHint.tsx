import { useEffect, useState } from 'react';
import { Icon } from './Icon';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const KEY = 'zeno-install-hint-dismissed';

export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

// Chrome fires this once, early; keep it for when the person taps Install.
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    listeners.forEach((l) => l());
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    listeners.forEach((l) => l());
  });
}

/** How Zeno can be installed here: the browser's own prompt, steps for iPhone/iPad, or not at all. */
export function useInstall(): { mode: 'none' | 'prompt' | 'ios'; install: () => Promise<void> } {
  const pick = () => (isStandalone() ? 'none' : deferred ? 'prompt' : isIos() ? 'ios' : 'none');
  const [mode, setMode] = useState<'none' | 'prompt' | 'ios'>(pick);
  useEffect(() => {
    const on = () => setMode(pick());
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, []);
  return {
    mode,
    install: async () => {
      if (!deferred) return;
      await deferred.prompt();
      await deferred.userChoice.catch(() => undefined);
      deferred = null;
      setMode(pick());
    },
  };
}

/** "Add Zeno to your home screen" (same as Zyra): one tap on Android and desktop Chrome, steps on iPhone. */
export function InstallHint() {
  const { mode, install } = useInstall();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  });
  if (mode === 'none' || dismissed) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* private mode */
    }
  };
  return (
    <section className="install-hint" aria-label="Install Zeno">
      <span className="install-icon" aria-hidden="true">
        <Icon name="download" size={18} />
      </span>
      <div className="install-text">
        <p className="strong">Add Zeno to your home screen</p>
        {mode === 'ios' ? (
          <p className="z-muted small">
            In Safari, tap <Icon name="share" size={14} /> <strong>Share</strong>, then{' '}
            <strong>Add to Home Screen</strong>. Zeno opens full-screen, like an app.
          </p>
        ) : (
          <>
            <p className="z-muted small">Opens full-screen, like an app, and starts faster.</p>
            <button type="button" className="z-btn z-btn--sm install-btn" onClick={install}>
              Install
            </button>
          </>
        )}
      </div>
      <button type="button" className="z-icon-btn install-close" aria-label="Not now" onClick={dismiss}>
        <Icon name="close" size={16} />
      </button>
    </section>
  );
}
