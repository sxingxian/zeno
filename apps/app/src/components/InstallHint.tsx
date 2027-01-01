import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { Sheet } from './ui';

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
      <div className="install-top">
        <img src="/icons/app-peek.png" alt="" width={56} height={56} />
        <div>
          <h2 className="h2">Keep Zeno handy</h2>
          {mode === 'prompt' && <p>It opens full screen and starts faster.</p>}
        </div>
      </div>
      {mode === 'ios' && <Steps />}
      <div className="two-col">
        <button type="button" className="z-btn z-btn--block z-btn--ghost" onClick={dismiss}>
          Not now
        </button>
        {mode === 'prompt' && (
          <button type="button" className="z-btn" onClick={() => void install()}>
            Install
          </button>
        )}
      </div>
    </section>
  );
}

function Steps() {
  return (
    <ol className="install-steps">
      <li>
        <Icon name="share" size={20} />
        <span>
          Tap <strong>Share</strong> in Safari
        </span>
      </li>
      <li>
        <Icon name="plus" size={20} />
        <span>
          Choose <strong>Add to Home Screen</strong>
        </span>
      </li>
    </ol>
  );
}

/** The same steps, from Account. */
export function IphoneSteps({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Keep Zeno handy">
      <Steps />
      <button type="button" className="z-btn z-btn--block" onClick={onClose}>
        Got it
      </button>
    </Sheet>
  );
}
