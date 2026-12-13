import { create } from 'zustand';
import type { LanguageCode } from '../lib/i18n.ts';
import { HEADER_CHAT_MODELS, type Capability } from '../shared/catalog.ts';

export type RoutingMode = 'auto' | 'online' | 'offline';

export interface LocalModelSummary {
  name: string;
  size: number;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  supportsVision?: boolean;
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  createdAt: number;
  read: boolean;
}

export interface ToastItem {
  id: string;
  title: string;
  detail?: string;
  tone: 'info' | 'success' | 'error';
}

export interface ActiveVideoJob {
  jobId: string;
  creationId: string;
  prompt: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress: number;
}

interface AppState {
  dark: boolean;
  setDark: (dark: boolean) => void;
  language: LanguageCode;
  setLanguage: (lang: LanguageCode) => void;
  model: string;
  setModel: (model: string) => void;
  routingMode: RoutingMode;
  setRoutingMode: (mode: RoutingMode) => void;
  activeLocalModel: string;
  setActiveLocalModel: (name: string) => void;
  localConnected: boolean;
  setLocalConnected: (connected: boolean) => void;
  localModels: LocalModelSummary[];
  setLocalModels: (models: LocalModelSummary[]) => void;
  localGatewayUrl: string;
  setLocalGatewayUrl: (url: string) => void;
  localGatewayToken: string;
  setLocalGatewayToken: (token: string) => void;
  isOwner: boolean;
  setIsOwner: (v: boolean) => void;
  globalSearch: string;
  setGlobalSearch: (q: string) => void;
  cmdOpen: boolean;
  setCmdOpen: (open: boolean) => void;
  streamResponses: boolean;
  setStreamResponses: (v: boolean) => void;
  saveHistory: boolean;
  setSaveHistory: (v: boolean) => void;
  desktopNotifications: boolean;
  setDesktopNotifications: (v: boolean) => void;
  favoriteModels: string[];
  setFavoriteModels: (models: string[]) => void;
  favoriteIds: string[];
  toggleFavoriteId: (id: string) => void;
  notifications: NotificationItem[];
  pushNotification: (title: string, detail: string) => void;
  markNotificationsRead: () => void;
  toasts: ToastItem[];
  pushToast: (title: string, detail?: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: string) => void;
  activeVideoJobs: ActiveVideoJob[];
  upsertVideoJob: (job: ActiveVideoJob) => void;
  removeVideoJob: (jobId: string) => void;
  providerOverrides: Partial<Record<Capability, Array<{ id: string; enabled?: boolean; priority?: number; model?: string }>>>;
  setCapabilityOverrides: (
    cap: Capability,
    items: Array<{ id: string; enabled?: boolean; priority?: number; model?: string }>,
  ) => void;
}

const initialDark =
  typeof window !== 'undefined' && window.localStorage.getItem('firdavs_theme') === 'dark';

function readLs(key: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeLs(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function loadFavoriteIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem('firdavs_favorites');
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const initialRoutingRaw = readLs('firdavs_routing_mode', 'auto');
const initialRouting: RoutingMode =
  initialRoutingRaw === 'online' || initialRoutingRaw === 'offline' || initialRoutingRaw === 'auto'
    ? initialRoutingRaw
    : 'auto';

export const useAppStore = create<AppState>((set) => ({
  dark: initialDark,
  setDark: (dark) => {
    writeLs('firdavs_theme', dark ? 'dark' : 'light');
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', dark);
    }
    set({ dark });
  },
  language: 'en',
  setLanguage: (language) => set({ language }),
  model: HEADER_CHAT_MODELS[0],
  setModel: (model) => set({ model }),
  routingMode: initialRouting,
  setRoutingMode: (routingMode) => {
    writeLs('firdavs_routing_mode', routingMode);
    set({ routingMode });
  },
  activeLocalModel: readLs('firdavs_active_local_model', ''),
  setActiveLocalModel: (activeLocalModel) => {
    writeLs('firdavs_active_local_model', activeLocalModel);
    set({ activeLocalModel });
  },
  localConnected: false,
  setLocalConnected: (localConnected) => set({ localConnected }),
  localModels: [],
  setLocalModels: (localModels) => set({ localModels }),
  localGatewayUrl: readLs('firdavs_local_gateway_url', 'http://127.0.0.1:11435'),
  setLocalGatewayUrl: (localGatewayUrl) => {
    writeLs('firdavs_local_gateway_url', localGatewayUrl);
    set({ localGatewayUrl });
  },
  localGatewayToken: readLs('firdavs_local_gateway_token', ''),
  setLocalGatewayToken: (localGatewayToken) => {
    writeLs('firdavs_local_gateway_token', localGatewayToken);
    set({ localGatewayToken });
  },
  isOwner: false,
  setIsOwner: (isOwner) => set({ isOwner }),
  globalSearch: '',
  setGlobalSearch: (globalSearch) => set({ globalSearch }),
  cmdOpen: false,
  setCmdOpen: (cmdOpen) => set({ cmdOpen }),
  streamResponses: true,
  setStreamResponses: (streamResponses) => set({ streamResponses }),
  saveHistory: true,
  setSaveHistory: (saveHistory) => set({ saveHistory }),
  desktopNotifications: false,
  setDesktopNotifications: (desktopNotifications) => set({ desktopNotifications }),
  favoriteModels: ['Gemini 4 Hydrogen'],
  setFavoriteModels: (favoriteModels) => set({ favoriteModels }),
  favoriteIds: loadFavoriteIds(),
  toggleFavoriteId: (id) =>
    set((s) => {
      const exists = s.favoriteIds.includes(id);
      const next = exists ? s.favoriteIds.filter((x) => x !== id) : [id, ...s.favoriteIds].slice(0, 100);
      writeLs('firdavs_favorites', JSON.stringify(next));
      return { favoriteIds: next };
    }),
  notifications: [],
  pushNotification: (title, detail) =>
    set((s) => ({
      notifications: [
        { id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title, detail, createdAt: Date.now(), read: false },
        ...s.notifications,
      ].slice(0, 20),
    })),
  markNotificationsRead: () =>
    set((s) => ({
      notifications: s.notifications.map((n) => ({ ...n, read: true })),
    })),
  toasts: [],
  pushToast: (title, detail, tone = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({
      toasts: [{ id, title, detail, tone }, ...s.toasts].slice(0, 4),
    }));
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 4200);
    }
  },
  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  activeVideoJobs: [],
  upsertVideoJob: (job) =>
    set((s) => {
      const idx = s.activeVideoJobs.findIndex((j) => j.jobId === job.jobId);
      if (idx === -1) return { activeVideoJobs: [job, ...s.activeVideoJobs] };
      const next = [...s.activeVideoJobs];
      next[idx] = job;
      return { activeVideoJobs: next };
    }),
  removeVideoJob: (jobId) =>
    set((s) => ({ activeVideoJobs: s.activeVideoJobs.filter((j) => j.jobId !== jobId) })),
  providerOverrides: {},
  setCapabilityOverrides: (cap, items) =>
    set((s) => ({
      providerOverrides: { ...s.providerOverrides, [cap]: items },
    })),
}));
