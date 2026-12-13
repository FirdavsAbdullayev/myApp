import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { authFetch, db, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import { t } from '../lib/i18n.ts';
import { HEADER_CHAT_MODELS } from '../shared/catalog.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { CommandPalette } from '../components/CommandPalette.tsx';
import { Icon } from '../components/Icons.tsx';
import { OfflineIndicator, PWAInstallButton } from '../components/PWAControls.tsx';
import { ToastContainer } from '../components/ui.tsx';

export interface RecentConversation {
  id: string;
  title: string;
  model: string;
}

const PRIMARY_NAV = [
  { id: 'home', key: 'home', icon: 'home', path: '/' },
  { id: 'chat', key: 'chat', icon: 'chat', path: '/chat' },
  { id: 'studio', key: 'studio', icon: 'wand', path: '/studio' },
  { id: 'coding', key: 'coding', icon: 'code', path: '/coding' },
  { id: 'search', key: 'search', icon: 'search', path: '/search' },
  { id: 'offline-ai', key: 'offlineAi', icon: 'cpu', path: '/offline-ai' },
] as const;

const SYSTEM_NAV = [
  { id: 'bots', key: 'bots', icon: 'bot', path: '/bots' },
  { id: 'providers', key: 'providers', icon: 'plug', path: '/providers' },
  { id: 'settings', key: 'settings', icon: 'gear', path: '/settings' },
] as const;

function resolveSectionId(pathname: string): string {
  if (pathname === '/' || pathname === '') return 'home';
  const seg = pathname.replace(/^\//, '').split('/')[0];
  if (seg === 'image' || seg === 'video' || seg === 'audio' || seg === 'studio') return 'studio';
  if (seg === 'models' || seg === 'api' || seg === 'usage' || seg === 'providers') return 'providers';
  return seg || 'home';
}

function routeToTitle(pathname: string, lang: ReturnType<typeof useAppStore.getState>['language']): string {
  const sec = resolveSectionId(pathname);
  if (sec === 'home') return t(lang, 'home');
  if (sec === 'chat') return t(lang, 'chat');
  if (sec === 'studio') return t(lang, 'studio');
  if (sec === 'coding') return t(lang, 'coding');
  if (sec === 'search') return t(lang, 'search');
  if (sec === 'offline-ai') return t(lang, 'offlineAi');
  if (sec === 'bots') return t(lang, 'bots');
  if (sec === 'providers') return t(lang, 'providers');
  if (sec === 'settings') return t(lang, 'settings');
  return 'Firdavs AI';
}

export const WorkspaceLayout: React.FC<{
  user: User;
  children: React.ReactNode;
}> = ({ user, children }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    dark,
    setDark,
    language,
    model,
    setModel,
    routingMode,
    setRoutingMode,
    localModels,
    localConnected,
    setCmdOpen,
    favoriteIds,
    notifications,
    markNotificationsRead,
    activeVideoJobs,
    upsertVideoJob,
    removeVideoJob,
    pushNotification,
    pushToast,
  } = useAppStore();

  const headerModels = [
    ...HEADER_CHAT_MODELS,
    ...localModels.map((m) => `ollama:${m.name}`),
  ];

  const handleModeSwitch = async (next: 'auto' | 'online' | 'offline') => {
    setRoutingMode(next);
    try {
      await authFetch('/api/ecosystem/routing', {
        method: 'POST',
        body: JSON.stringify({ routingMode: next }),
      });
    } catch {
      // keep local browser routing mode when offline
    }
    pushToast('AI Mode', next === 'auto' ? 'Automatic' : next === 'online' ? 'Online Only' : 'Offline (Ollama)');
  };

  const [recentChats, setRecentChats] = useState<RecentConversation[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Global keyboard shortcuts: Cmd/Ctrl+K search, Cmd/Ctrl+Shift+N new chat, Escape close popovers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen(!useAppStore.getState().cmdOpen);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        navigate('/chat?new=1');
      } else if (e.key === 'Escape') {
        setNotifOpen(false);
        setMobileMenuOpen(false);
        setCmdOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate, setCmdOpen]);

  // Sync recent conversations from Firestore
  useEffect(() => {
    const q = query(
      collection(db, 'conversations'),
      where('ownerId', '==', user.uid),
      limit(50),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.updatedAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              title: String(data.title || 'Untitled chat'),
              model: String(data.model || HEADER_CHAT_MODELS[0]),
              updatedMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => {
            const aFav = favoriteIds.includes(`chat:${a.id}`) ? 1 : 0;
            const bFav = favoriteIds.includes(`chat:${b.id}`) ? 1 : 0;
            if (aFav !== bFav) return bFav - aFav;
            return b.updatedMs - a.updatedMs;
          })
          .slice(0, 6)
          .map(({ id, title, model: convModel }) => ({ id, title, model: convModel }));
        setRecentChats(rows);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'conversations'),
    );
    return unsub;
  }, [favoriteIds, user.uid]);

  // Background non-blocking video job poller
  useEffect(() => {
    const pending = activeVideoJobs.filter(
      (j) => j.status === 'pending' || j.status === 'processing',
    );
    if (pending.length === 0) return;

    const timer = setInterval(() => {
      void (async () => {
        for (const job of pending) {
          try {
            const res = await authFetch(`/api/ai/video/${job.jobId}`);
            if (!res.ok) continue;
            const data = (await res.json()) as {
              status: 'pending' | 'processing' | 'completed' | 'failed';
              progress: number;
              mediaUrl?: string;
              mimeType?: string;
              provider?: string;
              model?: string;
              error?: string;
            };
            if (data.status === 'completed' || data.status === 'failed') {
              await updateDoc(doc(db, 'creations', job.creationId), {
                status: data.status,
                mediaUrl: (data.mediaUrl || '').slice(0, 1900),
                mimeType: (data.mimeType || 'video/mp4').slice(0, 90),
                provider: (data.provider || 'Google Gemini Omni').slice(0, 75),
                model: (data.model || 'gemini-omni-1.2-flash').slice(0, 115),
                errorMessage: (data.error || '').slice(0, 950),
                updatedAt: serverTimestamp(),
              }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `creations/${job.creationId}`));

              const ok = data.status === 'completed';
              const title = ok ? 'Video ready' : 'Video generation failed';
              const detail = ok ? job.prompt : data.error || job.prompt;
              pushNotification(title, detail);
              pushToast(title, detail, ok ? 'success' : 'error');
              removeVideoJob(job.jobId);
            } else {
              upsertVideoJob({ ...job, status: data.status, progress: data.progress });
            }
          } catch {
            // silent retry on transient network error
          }
        }
      })();
    }, 3500);

    return () => clearInterval(timer);
  }, [activeVideoJobs, pushNotification, pushToast, removeVideoJob, upsertVideoJob]);

  const currentSec = resolveSectionId(location.pathname);
  const initials = (user.displayName || user.email || 'FA')
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const unreadCount = notifications.filter((n) => !n.read).length;

  const navBtn = (id: string, label: string, icon: string, targetPath: string, onSelect?: () => void) => {
    const active = currentSec === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
          navigate(targetPath);
          onSelect?.();
        }}
        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13.5px] font-semibold transition whitespace-nowrap cursor-pointer ${
          active
            ? 'bg-white/18 text-white shadow-sm dark:bg-soft dark:text-brand'
            : 'text-white/75 hover:bg-white/10 hover:text-white dark:text-mute dark:hover:bg-soft dark:hover:text-ink'
        }`}
      >
        <Icon n={icon} s={17} />
        <span className="truncate">{label}</span>
      </button>
    );
  };

  const mobileTabs = [
    ['home', t(language, 'home'), 'home', '/'],
    ['chat', 'Chat', 'chat', '/chat'],
    ['studio', 'Studio', 'wand', '/studio'],
    ['search', 'Search', 'search', '/search'],
    ['providers', 'API', 'plug', '/providers'],
  ] as const;

  return (
    <div className="min-h-screen flex bg-bg text-ink overflow-x-clip">
      {/* Desktop & Tablet Deep Indigo Sidebar */}
      <aside className="hidden md:flex w-56 lg:w-64 shrink-0 flex-col gap-5 p-4 sidebar-shell text-white sticky top-0 h-screen overflow-y-auto">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="flex items-center gap-2.5 px-2 pt-1 text-left cursor-pointer"
        >
          <div className="grad w-9 h-9 rounded-xl grid place-items-center text-white shrink-0 ring-1 ring-white/25">
            <Icon n="sparkle" s={18} />
          </div>
          <div className="min-w-0">
            <div className="font-display font-extrabold text-[15px] leading-tight text-white dark:text-ink">
              Firdavs AI
            </div>
            <div className="text-[11px] text-white/65 dark:text-mute truncate">
              {t(language, 'workspace')}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/chat?new=1')}
          className="bg-white text-indigo hover:bg-white/95 dark:grad dark:text-white rounded-xl py-2.5 px-3 font-bold text-sm flex items-center justify-center gap-2 transition active:scale-[.98] whitespace-nowrap shadow-sm cursor-pointer"
        >
          <Icon n="plus" s={16} />
          {t(language, 'newChat')}
        </button>

        <nav className="flex flex-col gap-0.5" aria-label="Primary sections">
          {PRIMARY_NAV.map((m) => navBtn(m.id, t(language, m.key), m.icon, m.path))}
        </nav>

        <div className="flex flex-col gap-0.5">
          <div className="text-[11.5px] font-semibold text-white/55 dark:text-mute px-3 mb-1">
            {t(language, 'recent')}
          </div>
          {recentChats.length === 0 ? (
            <div className="px-3 py-1.5 text-[12px] text-white/55 dark:text-mute">
              No conversations yet
            </div>
          ) : (
            recentChats.map((r) => {
              const isFav = favoriteIds.includes(`chat:${r.id}`);
              const isSelected = location.pathname === `/chat/${r.id}`;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => navigate(`/chat/${r.id}`)}
                  className={`text-left flex items-center gap-2 px-3 py-2 rounded-lg text-[13px] transition cursor-pointer ${
                    isSelected
                      ? 'bg-white/18 text-white font-semibold dark:bg-soft dark:text-brand'
                      : 'text-white/75 hover:bg-white/10 hover:text-white dark:text-mute dark:hover:bg-soft dark:hover:text-ink'
                  }`}
                >
                  <Icon
                    n={isFav ? 'star' : 'clock'}
                    s={13}
                    filled={isFav}
                    className="shrink-0 opacity-85"
                  />
                  <span className="truncate">{r.title}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="mt-auto flex flex-col gap-0.5 pt-4 border-t border-white/15 dark:border-line">
          {SYSTEM_NAV.map((m) => navBtn(m.id, t(language, m.key), m.icon, m.path))}

          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="mt-3 flex items-center gap-3 p-2 rounded-xl hover:bg-white/10 dark:hover:bg-soft transition text-left cursor-pointer"
          >
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || 'User'}
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-full object-cover shrink-0 ring-2 ring-white/25"
              />
            ) : (
              <div className="grad w-9 h-9 rounded-full grid place-items-center text-white text-xs font-bold shrink-0 ring-1 ring-white/30">
                {initials}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-bold truncate text-white dark:text-ink">
                {user.displayName || user.email?.split('@')[0] || 'Firdavs'}
              </div>
              <div className="text-[11.5px] text-white/65 dark:text-mute truncate">
                {t(language, 'proPlan')}
              </div>
            </div>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header
          className="sticky top-0 z-20 h-16 px-3 sm:px-4 md:px-8 flex items-center gap-2 sm:gap-3 border-b border-line"
          style={{
            background: 'color-mix(in srgb, var(--surface) 88%, transparent)',
            backdropFilter: 'blur(10px)',
          }}
        >
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="iconbtn md:hidden cursor-pointer"
            aria-label="Open navigation menu"
          >
            <Icon n="menu" s={17} />
          </button>

          <h1 className="font-display font-extrabold text-[16px] sm:text-[17px] tracking-tight truncate">
            {routeToTitle(location.pathname, language)}
          </h1>

          {/* Global Command Search Button */}
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="hidden md:flex items-center justify-between gap-3 field h-9 w-48 lg:w-72 ml-2 lg:ml-4 px-3 text-mute hover:text-ink hover:border-brand/40 transition cursor-pointer"
          >
            <span className="flex items-center gap-2 text-xs font-medium truncate">
              <Icon n="search" s={14} />
              {t(language, 'searchPlaceholder')}
            </span>
            <kbd className="text-[10.5px] font-mono text-mute px-1.5 py-0.5 rounded bg-soft border border-line">
              ⌘K
            </kbd>
          </button>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2 relative">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="iconbtn md:hidden cursor-pointer"
              aria-label="Global search"
            >
              <Icon n="search" s={15} />
            </button>

            <PWAInstallButton variant="compact" />

            <select
              className="sel hidden sm:block max-w-[115px]"
              value={routingMode}
              onChange={(e) => void handleModeSwitch(e.target.value as 'auto' | 'online' | 'offline')}
              aria-label="Routing mode"
              title={localConnected ? 'Ollama local engine connected' : 'Routing mode'}
            >
              <option value="auto">Auto</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
            </select>

            <select
              className="sel hidden md:block md:max-w-[155px] lg:max-w-[185px]"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              aria-label="Default model"
            >
              {headerModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="iconbtn cursor-pointer"
              onClick={() => setDark(!dark)}
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              <Icon n={dark ? 'sun' : 'moon'} s={16} />
            </button>

            <button
              type="button"
              onClick={() => {
                setNotifOpen((v) => !v);
                markNotificationsRead();
              }}
              className="iconbtn relative cursor-pointer"
              aria-label="Notifications"
            >
              <Icon n="bell" s={16} />
              {(unreadCount > 0 || activeVideoJobs.length > 0) && (
                <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-magenta" />
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 w-[min(20rem,calc(100vw-1.5rem))] bg-surface border border-line rounded-2xl shadow-soft p-4 z-40">
                <div className="flex items-center justify-between mb-3">
                  <span className="font-display font-bold text-sm">Activity</span>
                  <button
                    type="button"
                    onClick={() => setNotifOpen(false)}
                    className="text-xs text-mute hover:text-ink"
                  >
                    Close
                  </button>
                </div>
                {activeVideoJobs.length > 0 && (
                  <div className="mb-3 flex flex-col gap-2">
                    {activeVideoJobs.map((j) => (
                      <div key={j.jobId} className="p-2.5 rounded-xl bg-soft text-xs">
                        <div className="font-semibold text-brand tabular-nums">
                          Generating video · {j.progress}%
                        </div>
                        <div className="text-mute truncate mt-0.5">{j.prompt}</div>
                      </div>
                    ))}
                  </div>
                )}
                {notifications.length === 0 ? (
                  <p className="text-xs text-mute py-3 text-center">No recent alerts.</p>
                ) : (
                  <div className="flex flex-col gap-2 max-h-60 overflow-y-auto">
                    {notifications.map((n) => (
                      <div key={n.id} className="p-2.5 rounded-xl border border-line text-xs">
                        <div className="font-semibold text-ink">{n.title}</div>
                        <div className="text-mute truncate mt-0.5">{n.detail}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="grad w-9 h-9 rounded-full grid place-items-center text-white text-xs font-bold md:hidden shrink-0"
              aria-label="Account settings"
            >
              {initials}
            </button>
          </div>
        </header>

        <main className="flex-1 px-3 py-4 sm:p-4 md:p-8 pb-24 md:pb-12">{children}</main>
      </div>

      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 bg-ink/45 backdrop-blur-[2px] flex"
          onClick={() => setMobileMenuOpen(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[85vw] h-full flex flex-col gap-5 p-4 sidebar-shell text-white overflow-y-auto enter"
          >
            <div className="flex items-center justify-between gap-2 px-1">
              <button
                type="button"
                onClick={() => {
                  navigate('/');
                  setMobileMenuOpen(false);
                }}
                className="flex items-center gap-2.5 text-left cursor-pointer"
              >
                <div className="grad w-9 h-9 rounded-xl grid place-items-center text-white shrink-0 ring-1 ring-white/25">
                  <Icon n="sparkle" s={18} />
                </div>
                <div>
                  <div className="font-display font-extrabold text-[15px] leading-tight text-white dark:text-ink">
                    Firdavs AI
                  </div>
                  <div className="text-[11px] text-white/65 dark:text-mute">
                    {t(language, 'workspace')}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 rounded-xl text-white/75 hover:bg-white/10 dark:text-mute cursor-pointer"
              >
                <Icon n="close" s={18} />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                navigate('/chat?new=1');
                setMobileMenuOpen(false);
              }}
              className="bg-white text-indigo hover:bg-white/95 dark:grad dark:text-white rounded-xl py-2.5 px-3 font-bold text-sm flex items-center justify-center gap-2 shadow-sm cursor-pointer"
            >
              <Icon n="plus" s={16} />
              {t(language, 'newChat')}
            </button>

            <nav className="flex flex-col gap-0.5" aria-label="Mobile drawer sections">
              {PRIMARY_NAV.map((m) =>
                navBtn(m.id, t(language, m.key), m.icon, m.path, () => setMobileMenuOpen(false)),
              )}
            </nav>

            {recentChats.length > 0 && (
              <div className="flex flex-col gap-0.5">
                <div className="text-[11.5px] font-semibold text-white/55 dark:text-mute px-3 mb-1">
                  {t(language, 'recent')}
                </div>
                {recentChats.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      navigate(`/chat/${r.id}`);
                      setMobileMenuOpen(false);
                    }}
                    className="text-left flex items-center gap-2 px-3 py-2 rounded-lg text-[13px] text-white/80 hover:bg-white/10 dark:text-mute dark:hover:bg-soft cursor-pointer"
                  >
                    <Icon n="clock" s={13} className="shrink-0 opacity-80" />
                    <span className="truncate">{r.title}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="mt-auto flex flex-col gap-1.5 pt-4 border-t border-white/15 dark:border-line">
              <PWAInstallButton variant="menu" onAction={() => setMobileMenuOpen(false)} />
              {SYSTEM_NAV.map((m) =>
                navBtn(m.id, t(language, m.key), m.icon, m.path, () => setMobileMenuOpen(false)),
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Mobile Bottom Navigation */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-surface border-t border-line grid grid-cols-5 pb-[env(safe-area-inset-bottom,0px)]"
        aria-label="Primary mobile"
      >
        {mobileTabs.map(([id, label, icon, path]) => (
          <button
            key={id}
            type="button"
            onClick={() => navigate(path)}
            className={`py-2.5 flex flex-col items-center gap-1 text-[11px] font-semibold min-h-[54px] ${
              currentSec === id ? 'text-brand' : 'text-mute'
            }`}
          >
            <Icon n={icon} s={18} />
            {label}
          </button>
        ))}
      </nav>

      <CommandPalette user={user} />
      <ToastContainer />
      <OfflineIndicator />
    </div>
  );
};
