import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { authFetch } from '../lib/firebase.ts';
import {
  loadOfflineConversations,
  probeBrowserLocalOllama,
  saveOfflineConversations,
  streamBrowserLocalChat,
  type OfflineConversation,
} from '../lib/localOllama.ts';
import { useAppStore, type LocalModelSummary, type RoutingMode } from '../stores/useAppStore.ts';
import { Composer, type ComposerAttachment } from '../components/Composer.tsx';
import { Icon } from '../components/Icons.tsx';
import { MarkdownView } from '../components/MarkdownView.tsx';
import { ErrorBanner, Modal, SegmentedTabs } from '../components/ui.tsx';

const StatCard: React.FC<{
  label: string;
  value: string | number;
  sub?: string;
  accent?: boolean;
}> = ({ label, value, sub, accent }) => (
  <div className={`bg-surface border rounded-2xl p-4 shadow-soft ${accent ? 'border-brand/35' : 'border-line'}`}>
    <div className="text-[11.5px] font-semibold text-mute">{label}</div>
    <div className="font-display font-extrabold text-xl mt-1 truncate">{value}</div>
    {sub && <div className="text-[11.5px] text-mute mt-0.5 truncate">{sub}</div>}
  </div>
);

interface BackendLocalStatus {
  connected: boolean;
  isGateway: boolean;
  endpointUrl: string;
  version?: string;
  models: LocalModelSummary[];
  runningModels: Array<{ name: string; sizeVram: number; size: number; expiresAt?: string }>;
  hostResources?: { freeMemMb: number; totalMemMb: number; cpus: number; platform: string };
  error?: string;
  diagnostic?: string;
}

const POPULAR_MODELS = [
  'llama3.2',
  'qwen2.5-coder:7b',
  'gemma3:4b',
  'mistral',
  'deepseek-r1:8b',
];

function fmtGb(bytes: number): string {
  if (!bytes) return '—';
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const OfflineAIPage: React.FC<{ user: User }> = () => {
  const {
    routingMode,
    setRoutingMode,
    activeLocalModel,
    setActiveLocalModel,
    setLocalConnected,
    setLocalModels,
    localGatewayUrl,
    setLocalGatewayUrl,
    localGatewayToken,
    setLocalGatewayToken,
    pushToast,
  } = useAppStore();

  const [tab, setTab] = useState<'engine' | 'chat'>('engine');
  const [endpointUrl, setEndpointUrl] = useState('http://127.0.0.1:11434');
  const [gatewaySecretInput, setGatewaySecretInput] = useState('');
  const [hasGatewaySecret, setHasGatewaySecret] = useState(false);
  const [gatewayHint, setGatewayHint] = useState('');
  const [autoFallback, setAutoFallback] = useState(true);
  const [timeoutSec, setTimeoutSec] = useState(60);

  const [serverStatus, setServerStatus] = useState<BackendLocalStatus | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BackendLocalStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [error, setError] = useState('');
  const [generatedSecret, setGeneratedSecret] = useState('');

  // Pull & inspect
  const [pullModelName, setPullModelName] = useState('');
  const [pulling, setPulling] = useState(false);
  const [pullStatusText, setPullStatusText] = useState('');
  const [pullPct, setPullPct] = useState(0);
  const [inspectModal, setInspectModal] = useState<{ name: string; data: Record<string, unknown> } | null>(null);

  // Offline local chat workspace (works via direct browser gateway or backend)
  const [offlineConvs, setOfflineConvs] = useState<OfflineConversation[]>(() => loadOfflineConversations());
  const [activeConvId, setActiveConvId] = useState<string | null>(() => loadOfflineConversations()[0]?.id || null);
  const [chatInput, setChatInput] = useState('');
  const [chatAttachments, setChatAttachments] = useState<ComposerAttachment[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [chatStreaming, setChatStreaming] = useState('');
  const [chatSystemTask, setChatSystemTask] = useState<'general' | 'translate' | 'explain' | 'coding'>('general');
  const abortRef = useRef<AbortController | null>(null);

  const refreshAll = async () => {
    setLoadingStatus(true);
    setError('');
    try {
      const [ecoRes, statusRes, directProbe] = await Promise.all([
        authFetch('/api/ecosystem/state').catch(() => null),
        authFetch('/api/local-ai/status').catch(() => null),
        probeBrowserLocalOllama(localGatewayUrl, localGatewayToken).catch(() => null),
      ]);

      if (ecoRes && ecoRes.ok) {
        const eco = (await ecoRes.json()) as {
          routingMode: RoutingMode;
          ollama: {
            endpointUrl: string;
            hasGatewaySecret: boolean;
            gatewaySecretHint: string;
            activeLocalModel: string;
            autoFallbackToLocal: boolean;
            timeoutMs: number;
          };
        };
        setRoutingMode(eco.routingMode);
        setEndpointUrl(eco.ollama.endpointUrl);
        setHasGatewaySecret(eco.ollama.hasGatewaySecret);
        setGatewayHint(eco.ollama.gatewaySecretHint);
        setActiveLocalModel(eco.ollama.activeLocalModel);
        setAutoFallback(eco.ollama.autoFallbackToLocal);
        setTimeoutSec(Math.round(eco.ollama.timeoutMs / 1000));
      }

      let resolvedModels: LocalModelSummary[] = [];
      let isAnyConnected = false;

      if (statusRes && statusRes.ok) {
        const st = (await statusRes.json()) as BackendLocalStatus;
        setServerStatus(st);
        if (st.connected) {
          isAnyConnected = true;
          resolvedModels = st.models;
        }
      }

      if (directProbe) {
        setBrowserStatus(directProbe);
        if (directProbe.connected && resolvedModels.length === 0) {
          isAnyConnected = true;
          resolvedModels = directProbe.models;
        }
      }

      setLocalConnected(isAnyConnected);
      setLocalModels(resolvedModels);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Local AI status.');
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    void refreshAll();
  }, []);

  const activeModels =
    serverStatus?.connected && serverStatus.models.length > 0
      ? serverStatus.models
      : browserStatus?.models || [];
  const activeRunning =
    serverStatus?.connected ? serverStatus.runningModels : browserStatus?.runningModels || [];
  const activeResources = serverStatus?.hostResources || browserStatus?.hostResources;
  const effectiveLocalModel = activeLocalModel || activeModels[0]?.name || '';

  const saveRoutingMode = async (nextMode: RoutingMode) => {
    setRoutingMode(nextMode);
    try {
      const res = await authFetch('/api/ecosystem/routing', {
        method: 'POST',
        body: JSON.stringify({ routingMode: nextMode }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error((j as { error?: string }).error || 'Failed to update routing mode.');
      }
      pushToast('Routing mode updated', `Mode: ${nextMode.toUpperCase()}`, 'success');
    } catch (err) {
      pushToast('Local mode set offline', err instanceof Error ? err.message : 'Saved in browser only');
    }
  };

  const toggleAutoFallback = async () => {
    const next = !autoFallback;
    setAutoFallback(next);
    try {
      await authFetch('/api/ecosystem/routing', {
        method: 'POST',
        body: JSON.stringify({ autoFallbackToLocal: next }),
      });
      pushToast('Fallback preference saved', next ? 'Offer local Ollama when cloud fails' : 'Disabled', 'success');
    } catch {
      // ignore
    }
  };

  const saveConfig = async (opts?: { generateNewSecret?: boolean; clearGatewaySecret?: boolean; activeLocalModel?: string }) => {
    setSavingConfig(true);
    setError('');
    try {
      const res = await authFetch('/api/local-ai/config', {
        method: 'POST',
        body: JSON.stringify({
          endpointUrl,
          gatewaySecret: gatewaySecretInput || undefined,
          clearGatewaySecret: opts?.clearGatewaySecret,
          generateNewSecret: opts?.generateNewSecret,
          activeLocalModel: opts?.activeLocalModel ?? activeLocalModel,
          timeoutMs: timeoutSec * 1000,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        generatedSecret?: string;
        state?: {
          ollama: {
            endpointUrl: string;
            hasGatewaySecret: boolean;
            gatewaySecretHint: string;
            activeLocalModel: string;
          };
        };
      };
      if (!res.ok) throw new Error(data.error || 'Failed to save configuration.');

      if (data.generatedSecret) {
        setGeneratedSecret(data.generatedSecret);
        setLocalGatewayToken(data.generatedSecret);
      } else if (gatewaySecretInput.trim()) {
        setLocalGatewayToken(gatewaySecretInput.trim());
      } else if (opts?.clearGatewaySecret) {
        setLocalGatewayToken('');
        setGeneratedSecret('');
      }
      setGatewaySecretInput('');
      if (data.state?.ollama) {
        setHasGatewaySecret(data.state.ollama.hasGatewaySecret);
        setGatewayHint(data.state.ollama.gatewaySecretHint);
        setActiveLocalModel(data.state.ollama.activeLocalModel);
      }
      pushToast('Local AI config saved', undefined, 'success');
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handlePullModel = async (targetName?: string) => {
    const clean = (targetName ?? pullModelName).trim();
    if (!clean || pulling) return;
    setPulling(true);
    setPullStatusText(`Requesting ${clean}…`);
    setPullPct(0);
    setError('');

    try {
      const res = await authFetch('/api/local-ai/pull', {
        method: 'POST',
        body: JSON.stringify({ model: clean }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error((j as { error?: string }).error || 'Failed to start download.');
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('Stream unavailable.');
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const blk of blocks) {
          let ev = 'message';
          let dataStr = '';
          for (const line of blk.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            if (line.startsWith('data:')) dataStr = line.slice(5).trim();
          }
          if (!dataStr) continue;
          const payload = JSON.parse(dataStr) as {
            status?: string;
            total?: number;
            completed?: number;
            error?: string;
          };
          if (ev === 'progress') {
            setPullStatusText(payload.status || 'Downloading…');
            if (payload.total && payload.completed) {
              setPullPct(Math.min(100, Math.round((payload.completed / payload.total) * 100)));
            }
          } else if (ev === 'done') {
            setPullPct(100);
            setPullStatusText('Download complete');
            setPullModelName('');
            pushToast('Model downloaded', clean, 'success');
            await refreshAll();
          } else if (ev === 'error') {
            throw new Error(payload.error || 'Download failed.');
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model download failed.');
    } finally {
      setPulling(false);
    }
  };

  const handleDeleteModel = async (name: string) => {
    try {
      const res = await authFetch(`/api/local-ai/model/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error((j as { error?: string }).error || 'Delete failed.');
      }
      pushToast('Local model deleted', name);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete model.');
    }
  };

  const handleInspectModel = async (name: string) => {
    try {
      const res = await authFetch('/api/local-ai/show', {
        method: 'POST',
        body: JSON.stringify({ model: name }),
      });
      const data = (await res.json()) as { details?: Record<string, unknown>; error?: string };
      if (!res.ok) throw new Error(data.error || 'Inspection failed.');
      setInspectModal({ name, data: data.details || {} });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect model.');
    }
  };

  const handleDownloadGatewayScript = async () => {
    try {
      const res = await authFetch('/api/local-ai/gateway-script');
      if (!res.ok) throw new Error('Download failed.');
      const text = await res.text();
      const blob = new Blob([text], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'firdavs-local-gateway.mjs';
      a.click();
      URL.revokeObjectURL(url);
      pushToast('Downloaded gateway script', 'firdavs-local-gateway.mjs', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download script.');
    }
  };

  // ---------- OFFLINE LOCAL CHAT HANDLERS ----------
  const activeConv = offlineConvs.find((c) => c.id === activeConvId) || null;

  const persistOfflineConvs = (next: OfflineConversation[]) => {
    setOfflineConvs(next);
    saveOfflineConversations(next);
  };

  const sendLocalChat = async () => {
    const clean = chatInput.trim();
    if ((!clean && chatAttachments.length === 0) || chatBusy) return;
    if (!effectiveLocalModel) {
      setError('No local Ollama model is selected or installed. Connect Ollama and pull a model first.');
      return;
    }

    setError('');
    setChatInput('');
    const atts = chatAttachments;
    setChatAttachments([]);
    setChatBusy(true);
    setChatStreaming('');

    const systemPrompt =
      chatSystemTask === 'translate'
        ? 'You are an expert translator running locally on Ollama. Translate clearly, accurately, and preserve tone.'
        : chatSystemTask === 'explain'
          ? 'You are a clear educator running locally on Ollama. Break concepts down step-by-step.'
          : chatSystemTask === 'coding'
            ? 'You are a senior software engineer running locally on Ollama. Provide clean code and concise debugging insights.'
            : 'You are Firdavs AI running locally via Ollama.';

    const userMsg = {
      id: `u-${Date.now()}`,
      role: 'user' as const,
      content: clean || `(Attached ${atts.map((a) => a.name).join(', ')})`,
      model: effectiveLocalModel,
      createdAt: Date.now(),
      attachmentNames: atts.map((a) => a.name),
    };

    const convId = activeConv?.id || `off-${Date.now()}`;
    const baseMsgs = activeConv ? activeConv.messages : [];
    const updatedWithUser: OfflineConversation = {
      id: convId,
      title: activeConv?.title || (clean || atts[0]?.name || 'Offline chat').slice(0, 80),
      model: effectiveLocalModel,
      updatedAt: Date.now(),
      messages: [...baseMsgs, userMsg],
    };

    const otherConvs = offlineConvs.filter((c) => c.id !== convId);
    persistOfflineConvs([updatedWithUser, ...otherConvs]);
    setActiveConvId(convId);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let reply = '';

    try {
      // Prefer direct local browser gateway/Ollama when browser is offline or directly connected; otherwise backend SSE
      const useBrowserDirect = !navigator.onLine || (browserStatus?.connected && !serverStatus?.connected);
      if (useBrowserDirect) {
        await streamBrowserLocalChat({
          baseUrl: localGatewayUrl,
          bearerToken: localGatewayToken,
          model: effectiveLocalModel,
          systemInstruction: systemPrompt,
          attachments: atts,
          messages: updatedWithUser.messages.map((m) => ({ role: m.role, content: m.content })),
          signal: ctrl.signal,
          onToken: (chunk) => {
            reply += chunk;
            setChatStreaming(reply);
          },
        });
      } else {
        const res = await authFetch('/api/ai/chat', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({
            routingMode: 'offline',
            model: `ollama:${effectiveLocalModel}`,
            systemInstruction: systemPrompt,
            attachments: atts,
            messages: updatedWithUser.messages.map((m) => ({ role: m.role, content: m.content })),
          }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error((j as { error?: string }).error || 'Offline chat failed.');
        }
        const reader = res.body?.getReader();
        if (!reader) throw new Error('Stream unavailable.');
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const blk of blocks) {
            let ev = 'message';
            let dataStr = '';
            for (const line of blk.split('\n')) {
              if (line.startsWith('event:')) ev = line.slice(6).trim();
              if (line.startsWith('data:')) dataStr = line.slice(5).trim();
            }
            if (!dataStr) continue;
            const payload = JSON.parse(dataStr) as { text?: string; error?: string };
            if (ev === 'token' && payload.text) {
              reply += payload.text;
              setChatStreaming(reply);
            } else if (ev === 'error') {
              throw new Error(payload.error || 'Local Ollama error.');
            }
          }
        }
      }

      if (reply) {
        const finalConv: OfflineConversation = {
          ...updatedWithUser,
          updatedAt: Date.now(),
          messages: [
            ...updatedWithUser.messages,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: reply,
              model: effectiveLocalModel,
              createdAt: Date.now(),
            },
          ],
        };
        persistOfflineConvs([finalConv, ...offlineConvs.filter((c) => c.id !== convId)]);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Local generation failed.');
      }
    } finally {
      abortRef.current = null;
      setChatBusy(false);
      setChatStreaming('');
    }
  };

  return (
    <div className="enter max-w-6xl mx-auto flex flex-col gap-6">
      {/* Header + Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight">
            Offline AI & <span className="gtext">Local Router</span>
          </h2>
          <p className="text-sm text-mute mt-1">
            Connect Ollama via direct localhost or your authenticated Windows Local AI Gateway.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <SegmentedTabs
            value={tab}
            onChange={(v) => setTab(v as 'engine' | 'chat')}
            items={[
              { id: 'engine', label: 'Engine & Models', icon: 'cpu' },
              { id: 'chat', label: 'Local Chat Studio', icon: 'chat' },
            ]}
          />
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loadingStatus}
            className="chip flex items-center gap-1.5 cursor-pointer"
          >
            <Icon n="refresh" s={14} className={loadingStatus ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      <ErrorBanner message={error} onDismiss={() => setError('')} />

      {/* Top KPI Strip */}
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Routing Mode"
          value={routingMode === 'auto' ? 'Automatic' : routingMode === 'online' ? 'Online Only' : 'Offline Only'}
          sub={autoFallback ? 'Offers local fallback if cloud fails' : 'Manual fallback only'}
          accent
        />
        <StatCard
          label="Ollama Status"
          value={serverStatus?.connected || browserStatus?.connected ? 'Connected' : 'Disconnected'}
          sub={
            serverStatus?.connected
              ? `Server -> ${serverStatus.version ? `v${serverStatus.version}` : 'Ready'}`
              : browserStatus?.connected
                ? 'Direct Browser Localhost Ready'
                : 'Not reachable'
          }
        />
        <StatCard
          label="Installed Models"
          value={activeModels.length}
          sub={effectiveLocalModel ? `Active: ${effectiveLocalModel}` : 'No model selected'}
        />
        <StatCard
          label="Host Memory / VRAM"
          value={
            activeResources
              ? `${(activeResources.freeMemMb / 1024).toFixed(1)} / ${(activeResources.totalMemMb / 1024).toFixed(0)} GB`
              : activeRunning.length > 0
                ? `${activeRunning.length} loaded`
                : '—'
          }
          sub={activeResources ? `${activeResources.cpus} CPUs (${activeResources.platform})` : 'Connect gateway for RAM stats'}
        />
      </div>

      {tab === 'engine' ? (
        <div className="grid gap-6 lg:grid-cols-[1.15fr_1fr]">
          {/* Left Column: Routing Mode, Capabilities & Connection Settings */}
          <div className="flex flex-col gap-6">
            {/* Routing Mode Selector */}
            <section className="bg-surface border border-line rounded-2xl p-5 shadow-soft flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-display font-bold text-base">AI Router Mode</h3>
                <label className="flex items-center gap-2 text-xs font-semibold text-mute cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoFallback}
                    onChange={() => void toggleAutoFallback()}
                    className="accent-brand"
                  />
                  Offer local fallback if cloud fails
                </label>
              </div>

              <div className="grid sm:grid-cols-3 gap-2.5">
                {([
                  {
                    id: 'auto' as RoutingMode,
                    title: 'Automatic',
                    desc: 'Uses cloud providers first; offers Ollama fallback when offline or out of quota.',
                    icon: 'sparkles',
                  },
                  {
                    id: 'online' as RoutingMode,
                    title: 'Online Only',
                    desc: 'Uses Gemini, OpenAI, Anthropic, Groq & cloud media/search exclusively.',
                    icon: 'wifi',
                  },
                  {
                    id: 'offline' as RoutingMode,
                    title: 'Offline Only',
                    desc: 'Routes chat, coding & text docs strictly to local Ollama with zero cloud calls.',
                    icon: 'wifiOff',
                  },
                ] as const).map((m) => {
                  const selected = routingMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => void saveRoutingMode(m.id)}
                      className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                        selected
                          ? 'border-brand bg-soft shadow-soft'
                          : 'border-line hover:border-brand/40'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-sm text-ink">
                        <Icon n={m.icon} s={15} className={selected ? 'text-brand' : 'text-mute'} />
                        {m.title}
                      </div>
                      <p className="text-[11.5px] text-mute mt-1.5 leading-relaxed">{m.desc}</p>
                    </button>
                  );
                })}
              </div>

              {/* Honest Capability Matrix */}
              <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-line/70 text-xs">
                <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/50">
                  <div className="font-bold text-emerald-700 dark:text-emerald-300 mb-1">
                    Works Fully Offline (Ollama)
                  </div>
                  <p className="text-mute leading-relaxed">
                    AI Chat, Streaming, Coding Assistance, Explanations, Translation, Text Document Analysis (.txt/.md/.json/.py/.ts), Local Conversation History.
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/50">
                  <div className="font-bold text-amber-800 dark:text-amber-300 mb-1">
                    Online Cloud Only
                  </div>
                  <p className="text-mute leading-relaxed">
                    AI Image Generation, AI Video Synthesis, Live Web Search, Text-to-Speech, Speech-to-Text, and Binary PDF OCR require internet & cloud providers.
                  </p>
                </div>
              </div>
            </section>

            {/* Gateway & Connection Architecture */}
            <section className="bg-surface border border-line rounded-2xl p-5 shadow-soft flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display font-bold text-base flex items-center gap-2">
                  <Icon n="server" s={17} className="text-brand" />
                  Ollama & Windows Local AI Gateway
                </h3>
                <button
                  type="button"
                  onClick={() => void handleDownloadGatewayScript()}
                  className="chip flex items-center gap-1.5 text-xs cursor-pointer"
                >
                  <Icon n="download" s={13} />
                  Download Gateway Script
                </button>
              </div>

              {serverStatus && !serverStatus.connected && (
                <div className="p-3.5 rounded-xl bg-soft border border-brand/25 text-xs leading-relaxed">
                  <div className="font-bold text-brand mb-1">Connection Diagnostic</div>
                  <p className="text-ink">{serverStatus.error}</p>
                  {serverStatus.diagnostic && <p className="text-mute mt-1">{serverStatus.diagnostic}</p>}
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5 text-xs font-semibold">
                  Backend Ollama / HTTPS Tunnel URL
                  <input
                    value={endpointUrl}
                    onChange={(e) => setEndpointUrl(e.target.value)}
                    placeholder="https://ollama-tunnel.yourdomain.com or http://127.0.0.1:11434"
                    className="field h-10 px-3 text-xs text-ink font-mono"
                  />
                </label>

                <label className="flex flex-col gap-1.5 text-xs font-semibold">
                  Gateway Bearer Token {hasGatewaySecret && <span className="text-emerald-600">({gatewayHint})</span>}
                  <input
                    type="password"
                    value={gatewaySecretInput}
                    onChange={(e) => setGatewaySecretInput(e.target.value)}
                    placeholder={hasGatewaySecret ? 'Configured (enter new to rotate)' : 'Optional Bearer token'}
                    className="field h-10 px-3 text-xs text-ink font-mono"
                  />
                </label>
              </div>

              {generatedSecret && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-emerald-700 dark:text-emerald-300">
                      New Gateway Token Generated (copy now):
                    </div>
                    <code className="font-mono text-[11px] break-all">{generatedSecret}</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(generatedSecret);
                      pushToast('Copied gateway token');
                    }}
                    className="chip text-xs cursor-pointer"
                  >
                    Copy
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void saveConfig()}
                  className="grad text-white text-xs font-bold px-4 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {savingConfig ? 'Saving…' : 'Save & Test Connection'}
                </button>
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void saveConfig({ generateNewSecret: true })}
                  className="chip text-xs cursor-pointer"
                >
                  Generate Gateway Token
                </button>
                {hasGatewaySecret && (
                  <button
                    type="button"
                    disabled={savingConfig}
                    onClick={() => void saveConfig({ clearGatewaySecret: true })}
                    className="chip text-xs text-red-600 cursor-pointer"
                  >
                    Clear Token
                  </button>
                )}
              </div>

              {/* Direct Browser Localhost Settings for pure offline PWA on Windows */}
              <div className="pt-3 border-t border-line/70 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-ink">
                    Direct Browser Localhost (Zero-Internet PWA Mode)
                  </span>
                  <span className={`text-[11px] font-bold ${browserStatus?.connected ? 'text-emerald-600' : 'text-mute'}`}>
                    {browserStatus?.connected ? `Browser Connected (${browserStatus.models.length} models)` : 'Not reachable from browser'}
                  </span>
                </div>
                <div className="grid sm:grid-cols-2 gap-2">
                  <input
                    value={localGatewayUrl}
                    onChange={(e) => setLocalGatewayUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11435"
                    className="field h-9 px-3 text-xs font-mono text-ink"
                  />
                  <input
                    type="password"
                    value={localGatewayToken}
                    onChange={(e) => setLocalGatewayToken(e.target.value)}
                    placeholder="Local gateway Bearer token"
                    className="field h-9 px-3 text-xs font-mono text-ink"
                  />
                </div>
                <p className="text-[11px] text-mute leading-relaxed">
                  On your Windows laptop, run <code className="font-mono">gateway/start-windows.bat</code> with your Gateway Token, or expose <code className="font-mono">http://127.0.0.1:11435</code> over HTTPS via Cloudflare Tunnel so both the web app and Telegram bots can reach Ollama.
                </p>
              </div>
            </section>
          </div>

          {/* Right Column: Model Discovery, Pull & Resource Manager */}
          <div className="flex flex-col gap-6">
            {/* Download / Pull Models */}
            <section className="bg-surface border border-line rounded-2xl p-5 shadow-soft flex flex-col gap-4">
              <h3 className="font-display font-bold text-base flex items-center gap-2">
                <Icon n="download" s={16} className="text-brand" />
                Download Local Model (Ollama Pull)
              </h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handlePullModel();
                }}
                className="flex gap-2"
              >
                <input
                  value={pullModelName}
                  onChange={(e) => setPullModelName(e.target.value)}
                  placeholder="e.g. llama3.2, qwen2.5-coder:7b, gemma3:4b"
                  className="field h-10 px-3 text-xs flex-1 text-ink font-mono"
                />
                <button
                  type="submit"
                  disabled={pulling || !pullModelName.trim()}
                  className="grad text-white text-xs font-bold px-4 rounded-xl cursor-pointer disabled:opacity-40"
                >
                  {pulling ? 'Pulling…' : 'Pull'}
                </button>
              </form>

              <div className="flex flex-wrap gap-1.5">
                {POPULAR_MODELS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={pulling}
                    onClick={() => void handlePullModel(m)}
                    className="chip text-[11px] cursor-pointer"
                  >
                    + {m}
                  </button>
                ))}
              </div>

              {pulling && (
                <div className="p-3 rounded-xl bg-soft flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="truncate">{pullStatusText}</span>
                    <span className="tabular-nums text-brand">{pullPct}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-line overflow-hidden">
                    <div className="h-full grad transition-all duration-300" style={{ width: `${pullPct}%` }} />
                  </div>
                </div>
              )}
            </section>

            {/* Installed Local Models */}
            <section className="bg-surface border border-line rounded-2xl p-5 shadow-soft flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display font-bold text-base flex items-center gap-2">
                  <Icon n="drive" s={16} className="text-brand" />
                  Installed Local Models
                </h3>
                <span className="text-xs text-mute">{activeModels.length} discovered</span>
              </div>

              {activeModels.length === 0 ? (
                <div className="py-8 text-center text-xs text-mute">
                  No local Ollama models detected yet. Start Ollama & Local Gateway on Windows or pull a model above.
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {activeModels.map((m) => {
                    const isDefault = effectiveLocalModel === m.name;
                    const loaded = activeRunning.find((r) => r.name === m.name);
                    return (
                      <div
                        key={m.name}
                        className={`p-3.5 rounded-xl border transition flex flex-wrap items-center justify-between gap-3 ${
                          isDefault ? 'border-brand bg-soft/70' : 'border-line'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm truncate">{m.name}</span>
                            {isDefault && (
                              <span className="text-[10.5px] font-bold text-brand px-2 py-0.5 rounded-md bg-brand/10">
                                Active
                              </span>
                            )}
                            {loaded && (
                              <span className="text-[10.5px] font-bold text-emerald-600 px-2 py-0.5 rounded-md bg-emerald-500/10">
                                Loaded · {fmtGb(loaded.sizeVram || loaded.size)}
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] text-mute mt-0.5">
                            {fmtGb(m.size)}
                            {m.parameterSize ? ` · ${m.parameterSize}` : ''}
                            {m.quantization ? ` · ${m.quantization}` : ''}
                            {m.supportsVision ? ' · Vision' : ' · Text/Code'}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isDefault && (
                            <button
                              type="button"
                              onClick={() => void saveConfig({ activeLocalModel: m.name })}
                              className="chip text-xs cursor-pointer"
                            >
                              Activate
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleInspectModel(m.name)}
                            className="chip text-xs cursor-pointer"
                          >
                            Info
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteModel(m.name)}
                            aria-label={`Delete ${m.name}`}
                            className="p-2 rounded-lg text-mute hover:text-red-600 cursor-pointer"
                          >
                            <Icon n="trash" s={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : (
        /* ---------- LOCAL CHAT STUDIO (ZERO-INTERNET OFFLINE CAPABLE) ---------- */
        <div className="grid lg:grid-cols-[240px_1fr] gap-5 items-start">
          <aside className="bg-surface border border-line rounded-2xl p-3 shadow-soft flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setActiveConvId(null)}
              className="grad text-white rounded-xl py-2 px-3 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Icon n="plus" s={14} />
              New Offline Chat
            </button>

            <div className="text-[11px] font-bold text-mute px-1 pt-2">
              Local Browser History ({offlineConvs.length})
            </div>

            {offlineConvs.length === 0 ? (
              <p className="text-xs text-mute px-1 py-3">Saved locally in browser storage.</p>
            ) : (
              <div className="flex flex-col gap-1 max-h-96 overflow-y-auto">
                {offlineConvs.map((c) => (
                  <div
                    key={c.id}
                    className={`flex items-center justify-between gap-1 px-2.5 py-2 rounded-xl text-xs ${
                      activeConvId === c.id ? 'bg-soft text-brand font-semibold' : 'hover:bg-soft'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveConvId(c.id)}
                      className="flex-1 text-left truncate cursor-pointer"
                    >
                      {c.title}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = offlineConvs.filter((x) => x.id !== c.id);
                        persistOfflineConvs(next);
                        if (activeConvId === c.id) setActiveConvId(next[0]?.id || null);
                      }}
                      className="p-1 text-mute hover:text-red-600 cursor-pointer"
                    >
                      <Icon n="trash" s={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>

          <div className="bg-surface border border-line rounded-2xl p-4 sm:p-5 shadow-soft flex flex-col gap-4 min-h-[500px]">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-line">
              <div className="flex flex-wrap items-center gap-1.5">
                {([
                  ['general', 'Chat'],
                  ['translate', 'Translate'],
                  ['explain', 'Explain'],
                  ['coding', 'Coding'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={chatSystemTask === id}
                    onClick={() => setChatSystemTask(id)}
                    className="chip text-xs cursor-pointer"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-mute font-mono">
                {effectiveLocalModel ? `ollama:${effectiveLocalModel}` : 'No model'}
              </span>
            </div>

            <div className="flex-1 flex flex-col gap-4 overflow-y-auto max-h-[55vh] pr-1">
              {(!activeConv || activeConv.messages.length === 0) && !chatBusy && (
                <div className="text-sm text-mute py-10 text-center">
                  Chat offline with your local Ollama models. Attach text or code files (<code className="font-mono">.txt, .md, .json, .py, .ts</code>) for local document analysis.
                </div>
              )}

              {activeConv?.messages.map((m) => (
                <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[88%] px-4 py-3 rounded-2xl text-sm leading-relaxed ${
                      m.role === 'user' ? 'grad text-white rounded-br-md' : 'bg-soft text-ink rounded-tl-md'
                    }`}
                  >
                    {m.attachmentNames && m.attachmentNames.length > 0 && (
                      <div className="text-[11px] opacity-80 mb-1 font-semibold">
                        Attached: {m.attachmentNames.join(', ')}
                      </div>
                    )}
                    {m.role === 'assistant' ? <MarkdownView content={m.content} /> : m.content}
                  </div>
                </div>
              ))}

              {chatBusy && (
                <div className="bg-soft text-ink max-w-[88%] px-4 py-3 rounded-2xl rounded-tl-md text-sm">
                  {chatStreaming ? <MarkdownView content={chatStreaming} /> : <div className="shimmer h-8 w-36 rounded-lg" />}
                </div>
              )}
            </div>

            <Composer
              v={chatInput}
              set={setChatInput}
              onSend={() => void sendLocalChat()}
              onStop={() => abortRef.current?.abort()}
              busy={chatBusy}
              ph="Ask your local Ollama model offline…"
              model={effectiveLocalModel || 'No local model'}
              setModel={(m) => {
                const clean = m.replace(/^ollama:/i, '');
                setActiveLocalModel(clean);
                void saveConfig({ activeLocalModel: clean });
              }}
              models={activeModels.length > 0 ? activeModels.map((m) => m.name) : ['No local model']}
              attachments={chatAttachments}
              onAttach={(files) => setChatAttachments((p) => [...p, ...files].slice(0, 4))}
              onRemoveAttachment={(i) => setChatAttachments((p) => p.filter((_, idx) => idx !== i))}
            />
          </div>
        </div>
      )}

      {/* Model Details Modal */}
      <Modal open={Boolean(inspectModal)} onClose={() => setInspectModal(null)} maxWidth="max-w-2xl">
        {inspectModal && (
          <div className="p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-base">Model Info · {inspectModal.name}</h3>
              <button type="button" onClick={() => setInspectModal(null)} className="chip text-xs cursor-pointer">
                Close
              </button>
            </div>
            <pre className="p-3 rounded-xl bg-soft text-[11.5px] font-mono overflow-auto max-h-[60vh]">
              {JSON.stringify(
                {
                  details: inspectModal.data.details,
                  model_info: inspectModal.data.model_info,
                  parameters: inspectModal.data.parameters,
                  template: inspectModal.data.template,
                },
                null,
                2,
              )}
            </pre>
          </div>
        )}
      </Modal>
    </div>
  );
};
