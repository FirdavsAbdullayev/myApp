import React, { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { Icon } from './Icons.tsx';
import { Modal } from './ui.tsx';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type InstallPlatform = 'windows' | 'mac' | 'android' | 'ios' | 'other';

interface SharedPWAState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
  platform: InstallPlatform;
  browserLabel: string;
}

const listeners = new Set<() => void>();
let initialized = false;
let state: SharedPWAState = {
  deferredPrompt: null,
  isInstalled: false,
  platform: 'other',
  browserLabel: 'browser',
};

function detectPlatform(): { platform: InstallPlatform; browserLabel: string; isInstalled: boolean } {
  if (typeof window === 'undefined') {
    return { platform: 'other', browserLabel: 'browser', isInstalled: false };
  }
  const ua = window.navigator.userAgent.toLowerCase();
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;

  let platform: InstallPlatform = 'other';
  if (/iphone|ipad|ipod/.test(ua)) platform = 'ios';
  else if (/android/.test(ua)) platform = 'android';
  else if (/win/.test(ua)) platform = 'windows';
  else if (/macintosh|mac os x/.test(ua)) platform = 'mac';

  let browserLabel = 'your browser';
  if (ua.includes('edg/')) browserLabel = 'Microsoft Edge';
  else if (ua.includes('chrome') && !ua.includes('edg/')) browserLabel = 'Google Chrome';
  else if (ua.includes('safari') && !ua.includes('chrome')) browserLabel = 'Safari';
  else if (ua.includes('firefox')) browserLabel = 'Firefox';

  return { platform, browserLabel, isInstalled: isStandalone };
}

function initPWAListeners() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  const info = detectPlatform();
  state = { ...state, ...info };

  const notify = () => listeners.forEach((fn) => fn());

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    state = { ...state, deferredPrompt: e as BeforeInstallPromptEvent };
    notify();
  });

  window.addEventListener('appinstalled', () => {
    state = { ...state, isInstalled: true, deferredPrompt: null };
    notify();
  });

  const mediaQuery = window.matchMedia('(display-mode: standalone)');
  mediaQuery.addEventListener('change', (ev) => {
    if (ev.matches) {
      state = { ...state, isInstalled: true, deferredPrompt: null };
      notify();
    }
  });
}

export function usePWAInstall() {
  const [snap, setSnap] = useState<SharedPWAState>(() => {
    initPWAListeners();
    return state;
  });

  useEffect(() => {
    initPWAListeners();
    const update = () => setSnap({ ...state });
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);

  const triggerNativeInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!state.deferredPrompt) return 'unavailable';
    await state.deferredPrompt.prompt();
    const { outcome } = await state.deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      state = { ...state, isInstalled: true, deferredPrompt: null };
      listeners.forEach((fn) => fn());
      return 'accepted';
    }
    return 'dismissed';
  };

  return {
    isInstallable: Boolean(snap.deferredPrompt),
    isInstalled: snap.isInstalled,
    platform: snap.platform,
    browserLabel: snap.browserLabel,
    triggerNativeInstall,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  return isOnline;
}

const INSTALL_BENEFITS = [
  'Launch directly from your desktop or home screen',
  'Dedicated standalone window without browser tabs',
  'Faster workspace startup with cached shell assets',
  'Native-like full-screen responsive experience',
  'Convenient Firdavs AI application icon',
];

export const InstallAppModal: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const { isInstallable, isInstalled, platform, browserLabel, triggerNativeInstall } =
    usePWAInstall();
  const [installing, setInstalling] = useState(false);
  const [feedback, setFeedback] = useState('');

  const handleInstallClick = async () => {
    setInstalling(true);
    setFeedback('');
    try {
      const outcome = await triggerNativeInstall();
      if (outcome === 'accepted') {
        onClose();
      } else if (outcome === 'dismissed') {
        setFeedback('Installation was cancelled. You can install anytime from the header or Settings.');
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} maxWidth="max-w-md">
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <img
              src="/icon.svg"
              alt="Firdavs AI icon"
              className="w-12 h-12 rounded-2xl shadow-soft shrink-0"
            />
            <div>
              <h3 className="font-display font-extrabold text-lg leading-tight text-ink">
                Install Firdavs AI
              </h3>
              <p className="text-xs text-mute mt-0.5">Your Personal AI Workspace</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install dialog"
            className="p-1.5 text-mute hover:text-ink rounded-lg hover:bg-soft cursor-pointer"
          >
            <Icon n="close" s={16} />
          </button>
        </div>

        <p className="mt-4 text-sm text-mute leading-relaxed">
          Get a faster, app-like experience directly on your device.
        </p>

        <ul className="mt-4 flex flex-col gap-2.5">
          {INSTALL_BENEFITS.map((item) => (
            <li key={item} className="flex items-start gap-2.5 text-[13.5px] text-ink">
              <span className="mt-0.5 w-5 h-5 rounded-full bg-soft text-brand grid place-items-center shrink-0">
                <Icon n="check" s={12} />
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ul>

        {isInstalled ? (
          <div className="mt-6 p-3.5 rounded-xl bg-soft text-brand text-sm font-semibold flex items-center gap-2">
            <Icon n="checkCircle" s={16} />
            Firdavs AI is already running in standalone app mode.
          </div>
        ) : isInstallable ? (
          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstallClick()}
              className="w-full grad glow text-white font-bold text-sm rounded-xl py-3 px-4 flex items-center justify-center gap-2 transition hover:brightness-110 active:scale-[.99] disabled:opacity-60 cursor-pointer"
            >
              <Icon n="download" s={16} />
              {installing ? 'Waiting for confirmation…' : 'Install App'}
            </button>
            {feedback && <p className="text-xs text-mute text-center">{feedback}</p>}
          </div>
        ) : (
          <div className="mt-5 rounded-xl border border-line bg-bg p-4 text-xs leading-relaxed text-ink">
            <div className="font-bold text-[13px] mb-1.5 flex items-center gap-1.5 text-brand">
              <Icon n={platform === 'ios' || platform === 'android' ? 'smartphone' : 'monitor'} s={14} />
              Install via {browserLabel}
            </div>
            {platform === 'ios' ? (
              <ol className="list-decimal pl-4 space-y-1 text-mute">
                <li>
                  Tap the <strong className="text-ink">Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-ink">Add to Home Screen</strong>, then tap <strong className="text-ink">Add</strong>.
                </li>
              </ol>
            ) : platform === 'android' ? (
              <ol className="list-decimal pl-4 space-y-1 text-mute">
                <li>
                  Open the browser menu (<strong className="text-ink">⋮</strong>) in Chrome or Edge.
                </li>
                <li>
                  Tap <strong className="text-ink">Install app</strong> or <strong className="text-ink">Add to Home screen</strong>.
                </li>
              </ol>
            ) : (
              <ol className="list-decimal pl-4 space-y-1 text-mute">
                <li>
                  Open Firdavs AI directly in <strong className="text-ink">Microsoft Edge</strong> or <strong className="text-ink">Google Chrome</strong> (outside an embedded preview frame).
                </li>
                <li>
                  Click the <strong className="text-ink">Install icon</strong> in the address bar, or open <strong className="text-ink">Menu → Apps / Cast, save, and share → Install Firdavs AI</strong>.
                </li>
              </ol>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

export const PWAInstallButton: React.FC<{
  variant?: 'compact' | 'card' | 'pill' | 'menu';
  onAction?: () => void;
}> = ({ variant = 'compact', onAction }) => {
  const { isInstalled, isInstallable } = usePWAInstall();
  const [modalOpen, setModalOpen] = useState(false);

  if (isInstalled) {
    if (variant === 'card') {
      return (
        <div className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
          <Icon n="checkCircle" s={16} />
          Installed as standalone app
        </div>
      );
    }
    return null;
  }

  const label = isInstallable ? 'Install App' : 'Install App';

  const buttonClass =
    variant === 'card'
      ? 'grad glow text-white font-bold text-sm rounded-xl px-4 py-2.5 flex items-center gap-2 whitespace-nowrap shrink-0 transition hover:brightness-110 cursor-pointer'
      : variant === 'pill'
        ? 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-line bg-surface text-brand text-xs font-bold hover:border-brand/50 hover:bg-soft transition whitespace-nowrap shrink-0 cursor-pointer'
        : variant === 'menu'
          ? 'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13.5px] font-semibold bg-white/15 text-white hover:bg-white/25 dark:bg-soft dark:text-brand transition whitespace-nowrap cursor-pointer'
          : 'inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-soft text-brand text-xs font-bold hover:brightness-95 transition whitespace-nowrap shrink-0 cursor-pointer min-h-[36px]';

  return (
    <>
      <button
        type="button"
        onClick={() => {
          onAction?.();
          setModalOpen(true);
        }}
        className={buttonClass}
      >
        <Icon n="download" s={14} />
        <span className={variant === 'compact' ? 'hidden xs:inline sm:inline' : ''}>{label}</span>
      </button>
      <InstallAppModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </>
  );
};

export const PWAUpdatePrompt: React.FC = () => {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [updateRunner, setUpdateRunner] = useState<((reloadPage?: boolean) => Promise<void>) | null>(
    null,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        setNeedRefresh(true);
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        const check = () => {
          if (document.visibilityState === 'visible') {
            void registration.update().catch(() => {});
          }
        };
        document.addEventListener('visibilitychange', check);
      },
    });
    setUpdateRunner(() => updateSW);
  }, []);

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      className="fixed top-4 right-4 z-50 w-[min(340px,calc(100vw-2rem))] bg-surface border border-brand/35 rounded-2xl shadow-soft p-3.5 flex items-center justify-between gap-3 enter"
    >
      <div className="min-w-0">
        <div className="text-xs font-bold text-ink">Update ready</div>
        <div className="text-[11.5px] text-mute mt-0.5">
          A new version of Firdavs AI is available.
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            if (updateRunner) void updateRunner(true);
            else window.location.reload();
          }}
          className="grad text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer"
        >
          Update
        </button>
        <button
          type="button"
          onClick={() => setNeedRefresh(false)}
          aria-label="Dismiss update notification"
          className="p-1 text-mute hover:text-ink cursor-pointer"
        >
          <Icon n="close" s={14} />
        </button>
      </div>
    </div>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 md:bottom-5 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-soft"
    >
      <span>Offline — Cached shell active. AI generation requires an internet connection.</span>
    </div>
  );
};
