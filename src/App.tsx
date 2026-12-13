import React, { Suspense, lazy, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { MotionConfig } from 'motion/react';
import { auth, db, ensureUserDocuments, handleFirestoreError, OperationType, authFetch } from './lib/firebase.ts';
import type { LanguageCode } from './lib/i18n.ts';
import { probeBrowserLocalOllama } from './lib/localOllama.ts';
import type { Capability } from './shared/catalog.ts';
import { useAppStore, type RoutingMode } from './stores/useAppStore.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Icon } from './components/Icons.tsx';
import { PWAUpdatePrompt } from './components/PWAControls.tsx';
import { WorkspaceLayout } from './layouts/WorkspaceLayout.tsx';

const HomePage = lazy(() => import('./pages/HomePage.tsx').then((m) => ({ default: m.HomePage })));
const ChatPage = lazy(() => import('./pages/ChatPage.tsx').then((m) => ({ default: m.ChatPage })));
const StudioPage = lazy(() =>
  import('./pages/StudioPage.tsx').then((m) => ({ default: m.StudioPage })),
);
const CodingPage = lazy(() =>
  import('./pages/CodingPage.tsx').then((m) => ({ default: m.CodingPage })),
);
const SearchPage = lazy(() =>
  import('./pages/SearchPage.tsx').then((m) => ({ default: m.SearchPage })),
);
const OfflineAIPage = lazy(() =>
  import('./pages/OfflineAIPage.tsx').then((m) => ({ default: m.OfflineAIPage })),
);
const TelegramBotsPage = lazy(() =>
  import('./pages/TelegramBotsPage.tsx').then((m) => ({ default: m.TelegramBotsPage })),
);
const ProvidersAndModelsPage = lazy(() =>
  import('./pages/ProvidersAndModelsPage.tsx').then((m) => ({
    default: m.ProvidersAndModelsPage,
  })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
    },
  },
});

const PageFallback: React.FC = () => (
  <div className="max-w-4xl mx-auto pt-6 flex flex-col gap-4">
    <div className="shimmer h-10 w-64 rounded-2xl" />
    <div className="shimmer h-40 rounded-2xl" />
  </div>
);

function AppShell() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const {
    dark,
    setDark,
    setLanguage,
    setModel,
    setStreamResponses,
    setSaveHistory,
    setDesktopNotifications,
    setFavoriteModels,
    setCapabilityOverrides,
    setRoutingMode,
    setActiveLocalModel,
    setIsOwner,
    setLocalConnected,
    setLocalModels,
  } = useAppStore();

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthReady(true);
      if (u && u.emailVerified) {
        await ensureUserDocuments(u);
      }
    });
    return unsub;
  }, []);

  // Hydrate persisted user preferences
  useEffect(() => {
    if (!user || !user.emailVerified) return;
    const unsub = onSnapshot(doc(db, 'users', user.uid), (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (data.theme === 'dark' || data.theme === 'light') {
        setDark(data.theme === 'dark');
      }
      if (data.language) setLanguage(data.language as LanguageCode);
      if (data.defaultModel) setModel(String(data.defaultModel));
      if (typeof data.streamResponses === 'boolean') setStreamResponses(data.streamResponses);
      if (typeof data.saveHistory === 'boolean') setSaveHistory(data.saveHistory);
      if (typeof data.desktopNotifications === 'boolean') {
        setDesktopNotifications(data.desktopNotifications);
      }
      if (Array.isArray(data.favoriteModels)) {
        setFavoriteModels(data.favoriteModels as string[]);
      }
    });
    return unsub;
  }, [
    user,
    setDark,
    setDesktopNotifications,
    setFavoriteModels,
    setLanguage,
    setModel,
    setSaveHistory,
    setStreamResponses,
  ]);

  // Hydrate saved multi-provider priority settings globally across all modules
  useEffect(() => {
    if (!user || !user.emailVerified) return;
    const caps: Capability[] = ['chat', 'image', 'video', 'coding', 'search', 'audio'];
    const q = query(collection(db, 'providerSettings'), where('ownerId', '==', user.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        for (const d of snap.docs) {
          const cap = d.data().capability as Capability;
          const items = d.data().items as Array<{
            id: string;
            enabled?: boolean;
            priority?: number;
            model?: string;
          }>;
          if (caps.includes(cap) && Array.isArray(items)) {
            setCapabilityOverrides(cap, items);
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'providerSettings'),
    );
    return unsub;
  }, [setCapabilityOverrides, user]);

  // Hydrate unified routing mode & local Ollama discovery on startup
  useEffect(() => {
    if (!user || !user.emailVerified) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await authFetch('/api/routing/summary');
        if (res.ok && !cancelled) {
          const data = (await res.json()) as {
            routingMode?: RoutingMode;
            activeLocalModel?: string;
            isOwner?: boolean;
          };
          if (data.routingMode) setRoutingMode(data.routingMode);
          if (data.activeLocalModel) setActiveLocalModel(data.activeLocalModel);
          if (typeof data.isOwner === 'boolean') setIsOwner(data.isOwner);
        }
        const locRes = await authFetch('/api/local-ai/status').catch(() => null);
        if (locRes && locRes.ok && !cancelled) {
          const st = (await locRes.json()) as {
            connected?: boolean;
            models?: Array<{ name: string; size: number }>;
          };
          if (st.connected) {
            setLocalConnected(true);
            setLocalModels(st.models || []);
            return;
          }
        }
      } catch {
        // fallback to direct browser probe if offline
      }
      const st = useAppStore.getState();
      const browserProbe = await probeBrowserLocalOllama(st.localGatewayUrl, st.localGatewayToken).catch(
        () => null,
      );
      if (!cancelled && browserProbe?.connected) {
        setLocalConnected(true);
        setLocalModels(browserProbe.models);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setActiveLocalModel, setIsOwner, setLocalConnected, setLocalModels, setRoutingMode, user]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-bg text-ink flex items-center justify-center">
        <div className="flex items-center gap-3">
          <div className="grad glow w-10 h-10 rounded-xl grid place-items-center text-white">
            <Icon n="sparkle" s={20} />
          </div>
          <span className="font-display font-extrabold text-lg">Firdavs AI</span>
        </div>
      </div>
    );
  }

  if (!user || !user.emailVerified) {
    return <AuthGate user={user} />;
  }

  return (
    <WorkspaceLayout user={user}>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<HomePage user={user} />} />
          <Route path="/chat" element={<ChatPage user={user} />} />
          <Route path="/chat/:conversationId" element={<ChatPage user={user} />} />
          <Route path="/studio" element={<StudioPage user={user} />} />
          <Route path="/coding" element={<CodingPage user={user} />} />
          <Route path="/search" element={<SearchPage user={user} />} />
          <Route path="/offline-ai" element={<OfflineAIPage user={user} />} />
          <Route path="/bots" element={<TelegramBotsPage user={user} />} />
          <Route path="/providers" element={<ProvidersAndModelsPage user={user} />} />
          <Route path="/settings" element={<SettingsPage user={user} />} />

          {/* Clean redirects from legacy fragmented routes */}
          <Route path="/image" element={<Navigate to="/studio?tab=image" replace />} />
          <Route path="/video" element={<Navigate to="/studio?tab=video" replace />} />
          <Route path="/audio" element={<Navigate to="/studio?tab=audio" replace />} />
          <Route path="/models" element={<Navigate to="/providers?tab=models" replace />} />
          <Route path="/api" element={<Navigate to="/providers?tab=providers" replace />} />
          <Route path="/usage" element={<Navigate to="/providers?tab=usage" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </WorkspaceLayout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <MotionConfig reducedMotion="user">
          <BrowserRouter>
            <AppShell />
            <PWAUpdatePrompt />
          </BrowserRouter>
        </MotionConfig>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
