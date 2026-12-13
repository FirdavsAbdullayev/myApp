import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { authFetch } from '../lib/firebase.ts';
import { HEADER_CHAT_MODELS } from '../shared/catalog.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from '../components/Icons.tsx';
import { ErrorBanner } from '../components/ui.tsx';

type BotId = 'assistant' | 'control';

interface BotStatusView {
  id: BotId;
  enabled: boolean;
  mode: 'polling' | 'webhook';
  hasToken: boolean;
  tokenSource: 'env' | 'vault' | 'none';
  tokenHint: string;
  username: string;
  botNumericId?: number;
  webhookUrl: string;
  webhookSecretConfigured: boolean;
  allowedUserIds: number[];
  activeModel: string;
  pollingRunning: boolean;
  lastConnectedAt?: string;
  lastError?: string;
}

interface BotFormState {
  enabled: boolean;
  mode: 'polling' | 'webhook';
  tokenInput: string;
  allowedIdsInput: string;
  webhookUrlInput: string;
  activeModel: string;
}

export const TelegramBotsPage: React.FC<{ user: User }> = () => {
  const { localModels, pushToast } = useAppStore();
  const [bots, setBots] = useState<Record<BotId, BotStatusView> | null>(null);
  const [forms, setForms] = useState<Record<BotId, BotFormState>>({
    assistant: {
      enabled: false,
      mode: 'polling',
      tokenInput: '',
      allowedIdsInput: '',
      webhookUrlInput: '',
      activeModel: HEADER_CHAT_MODELS[0],
    },
    control: {
      enabled: false,
      mode: 'polling',
      tokenInput: '',
      allowedIdsInput: '',
      webhookUrlInput: '',
      activeModel: HEADER_CHAT_MODELS[0],
    },
  });
  const [busyBot, setBusyBot] = useState<BotId | null>(null);
  const [error, setError] = useState('');

  const hydrateFromState = (data: { bots: Record<BotId, BotStatusView> }) => {
    setBots(data.bots);
    setForms((prev) => ({
      assistant: {
        enabled: data.bots.assistant.enabled,
        mode: data.bots.assistant.mode,
        tokenInput: prev.assistant.tokenInput,
        allowedIdsInput: data.bots.assistant.allowedUserIds.join(', '),
        webhookUrlInput:
          data.bots.assistant.webhookUrl ||
          `${window.location.origin}/api/telegram/webhook/assistant`,
        activeModel: data.bots.assistant.activeModel,
      },
      control: {
        enabled: data.bots.control.enabled,
        mode: data.bots.control.mode,
        tokenInput: prev.control.tokenInput,
        allowedIdsInput: data.bots.control.allowedUserIds.join(', '),
        webhookUrlInput:
          data.bots.control.webhookUrl ||
          `${window.location.origin}/api/telegram/webhook/control`,
        activeModel: data.bots.control.activeModel,
      },
    }));
  };

  const loadState = async () => {
    setError('');
    try {
      const res = await authFetch('/api/ecosystem/state');
      const data = (await res.json()) as { bots?: Record<BotId, BotStatusView>; error?: string };
      if (!res.ok || !data.bots) {
        throw new Error(data.error || 'Owner permissions required to manage Telegram bots.');
      }
      hydrateFromState({ bots: data.bots });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bot settings.');
    }
  };

  useEffect(() => {
    void loadState();
  }, []);

  const parseUserIds = (raw: string): number[] =>
    raw
      .split(/[,\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);

  const saveBot = async (botId: BotId, opts?: { clearToken?: boolean; overrideEnabled?: boolean }) => {
    setBusyBot(botId);
    setError('');
    const f = forms[botId];
    try {
      const res = await authFetch(`/api/telegram/config/${botId}`, {
        method: 'POST',
        body: JSON.stringify({
          enabled: opts?.overrideEnabled ?? f.enabled,
          mode: f.mode,
          botToken: f.tokenInput.trim() || undefined,
          clearToken: opts?.clearToken,
          webhookUrl: f.mode === 'webhook' ? f.webhookUrlInput.trim() : undefined,
          allowedUserIds: parseUserIds(f.allowedIdsInput),
          activeModel: f.activeModel,
        }),
      });
      const data = (await res.json()) as { state?: { bots: Record<BotId, BotStatusView> }; error?: string };
      if (!res.ok || !data.state) throw new Error(data.error || 'Failed to save bot config.');
      setForms((prev) => ({ ...prev, [botId]: { ...prev[botId], tokenInput: '' } }));
      hydrateFromState(data.state);
      pushToast(
        botId === 'assistant' ? 'Bot 1 settings saved' : 'Bot 2 settings saved',
        undefined,
        'success',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save bot configuration.');
    } finally {
      setBusyBot(null);
    }
  };

  const testBot = async (botId: BotId) => {
    setBusyBot(botId);
    setError('');
    try {
      const res = await authFetch(`/api/telegram/test/${botId}`, { method: 'POST' });
      const data = (await res.json()) as {
        username?: string;
        state?: { bots: Record<BotId, BotStatusView> };
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Bot connection test failed.');
      if (data.state) hydrateFromState(data.state);
      pushToast('Bot connected', `@${data.username || botId}`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusyBot(null);
    }
  };

  const configureWebhook = async (botId: BotId) => {
    setBusyBot(botId);
    setError('');
    try {
      const url = forms[botId].webhookUrlInput.trim();
      const res = await authFetch(`/api/telegram/webhook-setup/${botId}`, {
        method: 'POST',
        body: JSON.stringify({ webhookUrl: url }),
      });
      const data = (await res.json()) as { state?: { bots: Record<BotId, BotStatusView> }; error?: string };
      if (!res.ok || !data.state) throw new Error(data.error || 'Webhook registration failed.');
      hydrateFromState(data.state);
      pushToast('HTTPS Webhook configured', url, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook setup failed.');
    } finally {
      setBusyBot(null);
    }
  };

  const removeWebhook = async (botId: BotId) => {
    setBusyBot(botId);
    setError('');
    try {
      const res = await authFetch(`/api/telegram/webhook-remove/${botId}`, { method: 'POST' });
      const data = (await res.json()) as { state?: { bots: Record<BotId, BotStatusView> }; error?: string };
      if (!res.ok || !data.state) throw new Error(data.error || 'Failed to remove webhook.');
      hydrateFromState(data.state);
      pushToast('Webhook removed', 'Switched to Long Polling', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove webhook.');
    } finally {
      setBusyBot(null);
    }
  };

  const modelChoices = [
    ...HEADER_CHAT_MODELS,
    ...localModels.map((m) => `ollama:${m.name}`),
  ];

  const renderCard = (botId: BotId) => {
    const isAssistant = botId === 'assistant';
    const st = bots?.[botId];
    const form = forms[botId];
    const isBusy = busyBot === botId;

    const statusBadge = !st?.hasToken
      ? { label: 'Token Missing', cls: 'bg-soft text-mute' }
      : !st.enabled
        ? { label: 'Disabled', cls: 'bg-soft text-mute' }
        : st.mode === 'webhook'
          ? { label: 'Webhook Ready', cls: 'bg-emerald-500/12 text-emerald-600' }
          : st.pollingRunning
            ? { label: 'Polling Active', cls: 'bg-emerald-500/12 text-emerald-600' }
            : { label: 'Starting…', cls: 'bg-amber-500/12 text-amber-600' };

    return (
      <section
        key={botId}
        className="bg-surface border border-line rounded-2xl p-5 sm:p-6 shadow-soft flex flex-col gap-4"
      >
        {/* Card Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className={`w-11 h-11 rounded-xl grid place-items-center text-white shrink-0 ${isAssistant ? 'grad' : 'bg-ink'}`}>
              <Icon n={isAssistant ? 'bot' : 'shield'} s={20} />
            </div>
            <div>
              <h3 className="font-display font-bold text-lg leading-tight">
                {isAssistant ? 'Bot 1 · Firdavs AI Assistant' : 'Bot 2 · Firdavs AI Control'}
              </h3>
              <div className="text-xs text-mute mt-0.5">
                {st?.username ? `@${st.username}` : isAssistant ? 'AI Chat, Media, Search & Files' : 'Owner-Only System & Model Console'}
              </div>
            </div>
          </div>

          <span className={`text-xs font-bold px-2.5 py-1 rounded-lg ${statusBadge.cls}`}>
            {statusBadge.label}
          </span>
        </div>

        {!isAssistant && (
          <div className="p-3 rounded-xl bg-soft border border-brand/20 text-xs leading-relaxed">
            <span className="font-bold text-brand">Owner-Only Security:</span> Bot 2 rejects every Telegram account except numeric IDs explicitly listed below, masks all API keys, and asks inline button confirmation before switching models or modes.
          </div>
        )}

        {st?.lastError && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            Last error: {st.lastError}
          </div>
        )}

        {/* Enable toggle */}
        <div className="flex items-center justify-between p-3 rounded-xl bg-soft/60 border border-line">
          <div>
            <div className="text-sm font-bold">Enable Bot</div>
            <div className="text-[11.5px] text-mute">
              {form.mode === 'polling' ? 'Server receives Telegram updates automatically' : 'Receives HTTPS webhook POST updates'}
            </div>
          </div>
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => {
              const checked = e.target.checked;
              setForms((p) => ({ ...p, [botId]: { ...p[botId], enabled: checked } }));
            }}
            className="w-4 h-4 accent-brand cursor-pointer"
          />
        </div>

        {/* Encrypted Token */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs font-semibold">
            <span>Telegram Bot Token (AES-256 Encrypted)</span>
            {st?.hasToken && (
              <span className="text-emerald-600 font-mono">
                {st.tokenHint} ({st.tokenSource})
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <input
              type="password"
              value={form.tokenInput}
              onChange={(e) =>
                setForms((p) => ({ ...p, [botId]: { ...p[botId], tokenInput: e.target.value } }))
              }
              placeholder={st?.hasToken ? 'Token configured — enter new to replace' : 'Paste token from @BotFather'}
              className="field h-10 px-3 text-xs flex-1 font-mono text-ink"
            />
            {st?.hasToken && st.tokenSource === 'vault' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void saveBot(botId, { clearToken: true, overrideEnabled: false })}
                className="chip text-xs text-red-600 cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
        </div>

        {/* Allowed Telegram User IDs */}
        <label className="flex flex-col gap-1.5 text-xs font-semibold">
          Allowed Telegram User IDs (comma-separated numbers)
          <input
            value={form.allowedIdsInput}
            onChange={(e) =>
              setForms((p) => ({ ...p, [botId]: { ...p[botId], allowedIdsInput: e.target.value } }))
            }
            placeholder="e.g. 123456789 (send /start to your bot to see your ID)"
            className="field h-10 px-3 text-xs font-mono text-ink"
          />
        </label>

        {/* Bot 1 Default Model */}
        {isAssistant && (
          <label className="flex flex-col gap-1.5 text-xs font-semibold">
            Default AI Model (Bot 1)
            <select
              value={form.activeModel}
              onChange={(e) =>
                setForms((p) => ({ ...p, [botId]: { ...p[botId], activeModel: e.target.value } }))
              }
              className="sel h-10 px-3 text-xs w-full"
            >
              {modelChoices.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Transport Mode: Polling vs Webhook */}
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold">Connection Mode</span>
          <div className="grid grid-cols-2 gap-2">
            {(['polling', 'webhook'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={form.mode === m}
                onClick={() =>
                  setForms((p) => ({ ...p, [botId]: { ...p[botId], mode: m } }))
                }
                className="chip py-2 text-xs font-bold capitalize cursor-pointer"
              >
                {m === 'polling' ? 'Long Polling (Dev / VPS)' : 'HTTPS Webhook (Vercel / Cloud)'}
              </button>
            ))}
          </div>

          {form.mode === 'webhook' && (
            <div className="flex flex-col gap-2 pt-1">
              <input
                value={form.webhookUrlInput}
                onChange={(e) =>
                  setForms((p) => ({ ...p, [botId]: { ...p[botId], webhookUrlInput: e.target.value } }))
                }
                placeholder={`https://your-domain.com/api/telegram/webhook/${botId}`}
                className="field h-9 px-3 text-xs font-mono text-ink"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void configureWebhook(botId)}
                  className="chip text-xs text-brand font-bold cursor-pointer"
                >
                  Set Telegram Webhook
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void removeWebhook(botId)}
                  className="chip text-xs cursor-pointer"
                >
                  Remove Webhook
                </button>
              </div>
              <p className="text-[11px] text-mute">
                Protected automatically with an internal <code className="font-mono">X-Telegram-Bot-Api-Secret-Token</code> verification header.
              </p>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-line/70">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void saveBot(botId)}
            className="grad text-white text-xs font-bold px-4 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
          >
            {isBusy ? 'Saving…' : 'Save Bot Config'}
          </button>
          <button
            type="button"
            disabled={isBusy || !st?.hasToken}
            onClick={() => void testBot(botId)}
            className="chip text-xs cursor-pointer disabled:opacity-40"
          >
            Test Bot (getMe)
          </button>
        </div>

        {/* Commands summary */}
        <div className="pt-2 border-t border-line/70 text-[11.5px] text-mute leading-relaxed">
          <span className="font-bold text-ink">Capabilities: </span>
          {isAssistant
            ? 'Normal chat, photo vision analysis, file analysis, voice/audio transcription, /image, /video, /code, /search, /tts, /model, /new, /clear.'
            : '/status, /models, /switch, /online, /offline, /auto, /usage, /providers, /api_status, /local_ai, /generate, /settings (with owner confirmation).'}
        </div>
      </section>
    );
  };

  return (
    <div className="enter max-w-6xl mx-auto flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight">
            Telegram <span className="gtext">Bot Ecosystem</span>
          </h2>
          <p className="text-sm text-mute mt-1">
            Operate two independent Telegram bots connected to Firdavs AI&apos;s central router and local Ollama engine.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadState()}
          className="chip flex items-center gap-1.5 cursor-pointer"
        >
          <Icon n="refresh" s={14} />
          Refresh Status
        </button>
      </div>

      <ErrorBanner message={error} onDismiss={() => setError('')} />

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        {renderCard('assistant')}
        {renderCard('control')}
      </div>
    </div>
  );
};
