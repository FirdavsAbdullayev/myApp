import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Capability } from '../src/shared/catalog.ts';
import { decryptSecret, encryptSecret, maskSecret } from './vault.ts';

export type RoutingMode = 'auto' | 'online' | 'offline';
export type BotId = 'assistant' | 'control';
export type BotTransportMode = 'polling' | 'webhook';

interface StoredSecret {
  iv: string;
  tag: string;
  cipher: string;
  hint: string;
  updatedAt: string;
}

export interface BotConfigStored {
  enabled: boolean;
  mode: BotTransportMode;
  token?: StoredSecret;
  webhookSecret: string;
  webhookUrl: string;
  username: string;
  botNumericId?: number;
  allowedUserIds: number[];
  activeModel: string;
  lastConnectedAt?: string;
  lastError?: string;
}

export interface OllamaConfigStored {
  endpointUrl: string;
  gatewaySecret?: StoredSecret;
  activeLocalModel: string;
  autoFallbackToLocal: boolean;
  timeoutMs: number;
}

export interface EcosystemStateStored {
  ownerUid?: string;
  routingMode: RoutingMode;
  ollama: OllamaConfigStored;
  bots: Record<BotId, BotConfigStored>;
  providerOverrides: Partial<
    Record<Capability, Array<{ id: string; enabled?: boolean; priority?: number; model?: string }>>
  >;
  telegramHistories: Record<string, Array<{ role: 'user' | 'assistant'; content: string }>>;
}

export interface PublicBotStatus {
  id: BotId;
  enabled: boolean;
  mode: BotTransportMode;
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

export interface PublicEcosystemState {
  ownerUid: string | null;
  routingMode: RoutingMode;
  ollama: {
    endpointUrl: string;
    hasGatewaySecret: boolean;
    gatewaySecretHint: string;
    activeLocalModel: string;
    autoFallbackToLocal: boolean;
    timeoutMs: number;
  };
  bots: Record<BotId, PublicBotStatus>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const ECOSYSTEM_FILE = path.join(DATA_DIR, 'ecosystem.json');

function defaultState(): EcosystemStateStored {
  const defaultOllamaUrl =
    process.env.OLLAMA_GATEWAY_URL?.trim() ||
    process.env.OLLAMA_BASE_URL?.trim() ||
    'http://127.0.0.1:11434';

  return {
    routingMode: 'auto',
    ollama: {
      endpointUrl: defaultOllamaUrl,
      activeLocalModel: '',
      autoFallbackToLocal: true,
      timeoutMs: 60_000,
    },
    bots: {
      assistant: {
        enabled: false,
        mode: 'polling',
        webhookSecret: crypto.randomBytes(24).toString('hex'),
        webhookUrl: '',
        username: '',
        allowedUserIds: [],
        activeModel: 'Gemini 4 Hydrogen',
      },
      control: {
        enabled: false,
        mode: 'polling',
        webhookSecret: crypto.randomBytes(24).toString('hex'),
        webhookUrl: '',
        username: '',
        allowedUserIds: [],
        activeModel: 'Gemini 4 Hydrogen',
      },
    },
    providerOverrides: {},
    telegramHistories: {},
  };
}

function readRaw(): EcosystemStateStored {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(ECOSYSTEM_FILE)) {
    const initial = defaultState();
    fs.writeFileSync(ECOSYSTEM_FILE, JSON.stringify(initial, null, 2), { mode: 0o600 });
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(ECOSYSTEM_FILE, 'utf8')) as Partial<EcosystemStateStored>;
    const def = defaultState();
    return {
      ownerUid: parsed.ownerUid,
      routingMode:
        parsed.routingMode === 'online' || parsed.routingMode === 'offline' || parsed.routingMode === 'auto'
          ? parsed.routingMode
          : def.routingMode,
      ollama: {
        ...def.ollama,
        ...(parsed.ollama || {}),
      },
      bots: {
        assistant: {
          ...def.bots.assistant,
          ...(parsed.bots?.assistant || {}),
          webhookSecret:
            parsed.bots?.assistant?.webhookSecret || def.bots.assistant.webhookSecret,
        },
        control: {
          ...def.bots.control,
          ...(parsed.bots?.control || {}),
          webhookSecret:
            parsed.bots?.control?.webhookSecret || def.bots.control.webhookSecret,
        },
      },
      providerOverrides: parsed.providerOverrides || {},
      telegramHistories: parsed.telegramHistories || {},
    };
  } catch {
    return defaultState();
  }
}

function writeRaw(next: EcosystemStateStored): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ECOSYSTEM_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
}

export function validateOllamaEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid endpoint URL.');
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(
      'Remote endpoints must use HTTPS. Plain HTTP is allowed only for local 127.0.0.1 / localhost.',
    );
  }

  // Block cloud metadata and non-loopback private RFC1918 targets to prevent SSRF scanning.
  if (
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host === '0.0.0.0' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error(
      'Private LAN/metadata IPs are blocked. Use http://127.0.0.1:11434 (local) or an authenticated HTTPS tunnel URL.',
    );
  }

  return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
}

export function getEcosystemState(): EcosystemStateStored {
  return readRaw();
}

export function ensureOwnerUid(uid: string): string {
  const st = readRaw();
  if (!st.ownerUid) {
    st.ownerUid = uid;
    writeRaw(st);
  }
  return st.ownerUid;
}

export function getRoutingMode(): RoutingMode {
  return readRaw().routingMode;
}

export function setRoutingMode(mode: RoutingMode): RoutingMode {
  const st = readRaw();
  st.routingMode = mode;
  writeRaw(st);
  return st.routingMode;
}

export function updateOllamaSettings(patch: {
  endpointUrl?: string;
  gatewaySecret?: string;
  clearGatewaySecret?: boolean;
  activeLocalModel?: string;
  autoFallbackToLocal?: boolean;
  timeoutMs?: number;
}): void {
  const st = readRaw();
  if (typeof patch.endpointUrl === 'string' && patch.endpointUrl.trim()) {
    st.ollama.endpointUrl = validateOllamaEndpoint(patch.endpointUrl);
  }
  if (patch.clearGatewaySecret) {
    delete st.ollama.gatewaySecret;
  } else if (typeof patch.gatewaySecret === 'string' && patch.gatewaySecret.trim()) {
    st.ollama.gatewaySecret = encryptSecret(patch.gatewaySecret.trim());
  }
  if (typeof patch.activeLocalModel === 'string') {
    st.ollama.activeLocalModel = patch.activeLocalModel.trim().slice(0, 120);
  }
  if (typeof patch.autoFallbackToLocal === 'boolean') {
    st.ollama.autoFallbackToLocal = patch.autoFallbackToLocal;
  }
  if (typeof patch.timeoutMs === 'number' && Number.isFinite(patch.timeoutMs)) {
    st.ollama.timeoutMs = Math.min(180_000, Math.max(5_000, Math.round(patch.timeoutMs)));
  }
  writeRaw(st);
}

export function resolveOllamaConnection(): {
  endpointUrl: string;
  gatewaySecret: string | null;
  activeLocalModel: string;
  autoFallbackToLocal: boolean;
  timeoutMs: number;
} {
  const st = readRaw();
  const envSecret = process.env.OLLAMA_GATEWAY_TOKEN?.trim() || null;
  const storedSecret = decryptSecret(st.ollama.gatewaySecret);
  return {
    endpointUrl: st.ollama.endpointUrl,
    gatewaySecret: storedSecret || envSecret,
    activeLocalModel: st.ollama.activeLocalModel,
    autoFallbackToLocal: st.ollama.autoFallbackToLocal,
    timeoutMs: st.ollama.timeoutMs,
  };
}

export function resolveBotToken(botId: BotId): {
  token: string | null;
  source: 'env' | 'vault' | 'none';
  hint: string;
} {
  const st = readRaw();
  const stored = decryptSecret(st.bots[botId].token);
  if (stored) {
    return { token: stored, source: 'vault', hint: st.bots[botId].token?.hint || maskSecret(stored) };
  }
  const envName =
    botId === 'assistant' ? 'TELEGRAM_ASSISTANT_BOT_TOKEN' : 'TELEGRAM_CONTROL_BOT_TOKEN';
  const envVal = process.env[envName]?.trim();
  if (envVal) {
    return { token: envVal, source: 'env', hint: maskSecret(envVal) };
  }
  return { token: null, source: 'none', hint: '' };
}

export function updateBotConfig(
  botId: BotId,
  patch: {
    enabled?: boolean;
    mode?: BotTransportMode;
    botToken?: string;
    clearToken?: boolean;
    webhookUrl?: string;
    username?: string;
    botNumericId?: number;
    allowedUserIds?: number[];
    activeModel?: string;
    lastConnectedAt?: string;
    lastError?: string;
  },
): void {
  const st = readRaw();
  const bot = st.bots[botId];
  if (typeof patch.enabled === 'boolean') bot.enabled = patch.enabled;
  if (patch.mode === 'polling' || patch.mode === 'webhook') bot.mode = patch.mode;
  if (patch.clearToken) {
    delete bot.token;
    bot.username = '';
    bot.botNumericId = undefined;
  } else if (typeof patch.botToken === 'string' && patch.botToken.trim()) {
    const clean = patch.botToken.trim();
    if (!/^\d{5,16}:[A-Za-z0-9_-]{20,100}$/.test(clean)) {
      throw new Error('Invalid Telegram bot token format.');
    }
    bot.token = encryptSecret(clean);
  }
  if (typeof patch.webhookUrl === 'string') {
    const cleanUrl = patch.webhookUrl.trim();
    if (cleanUrl) {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'https:') {
        throw new Error('Telegram webhooks require an HTTPS URL.');
      }
      bot.webhookUrl = parsed.toString();
    } else {
      bot.webhookUrl = '';
    }
  }
  if (typeof patch.username === 'string') bot.username = patch.username.replace(/^@/, '').trim();
  if (typeof patch.botNumericId === 'number') bot.botNumericId = patch.botNumericId;
  if (Array.isArray(patch.allowedUserIds)) {
    bot.allowedUserIds = Array.from(
      new Set(
        patch.allowedUserIds
          .map((n) => Math.trunc(Number(n)))
          .filter((n) => Number.isFinite(n) && n > 0),
      ),
    ).slice(0, 20);
  }
  if (typeof patch.activeModel === 'string' && patch.activeModel.trim()) {
    bot.activeModel = patch.activeModel.trim().slice(0, 120);
  }
  if (typeof patch.lastConnectedAt === 'string') bot.lastConnectedAt = patch.lastConnectedAt;
  if (patch.lastError !== undefined) bot.lastError = patch.lastError || undefined;
  writeRaw(st);
}

export function saveGlobalProviderOverrides(
  cap: Capability,
  items: Array<{ id: string; enabled?: boolean; priority?: number; model?: string }>,
): void {
  const st = readRaw();
  st.providerOverrides[cap] = items;
  writeRaw(st);
}

export function getGlobalProviderOverrides() {
  return readRaw().providerOverrides;
}

export function getTelegramChatHistory(chatKey: string) {
  const st = readRaw();
  return st.telegramHistories[chatKey] || [];
}

export function appendTelegramChatHistory(
  chatKey: string,
  turns: Array<{ role: 'user' | 'assistant'; content: string }>,
): void {
  const st = readRaw();
  const existing = st.telegramHistories[chatKey] || [];
  st.telegramHistories[chatKey] = [...existing, ...turns].slice(-20);
  writeRaw(st);
}

export function clearTelegramChatHistory(chatKey: string): void {
  const st = readRaw();
  delete st.telegramHistories[chatKey];
  writeRaw(st);
}

export function getPublicEcosystemState(pollingStatus: Record<BotId, boolean>): PublicEcosystemState {
  const st = readRaw();
  const envGatewaySecret = process.env.OLLAMA_GATEWAY_TOKEN?.trim();
  const hasSecret = Boolean(st.ollama.gatewaySecret || envGatewaySecret);
  const secretHint = st.ollama.gatewaySecret?.hint
    ? st.ollama.gatewaySecret.hint
    : envGatewaySecret
      ? maskSecret(envGatewaySecret)
      : '';

  const buildBotPublic = (botId: BotId): PublicBotStatus => {
    const b = st.bots[botId];
    const tok = resolveBotToken(botId);
    return {
      id: botId,
      enabled: b.enabled,
      mode: b.mode,
      hasToken: Boolean(tok.token),
      tokenSource: tok.source,
      tokenHint: tok.hint,
      username: b.username,
      botNumericId: b.botNumericId,
      webhookUrl: b.webhookUrl,
      webhookSecretConfigured: Boolean(b.webhookSecret),
      allowedUserIds: b.allowedUserIds,
      activeModel: b.activeModel,
      pollingRunning: pollingStatus[botId],
      lastConnectedAt: b.lastConnectedAt,
      lastError: b.lastError,
    };
  };

  return {
    ownerUid: st.ownerUid || null,
    routingMode: st.routingMode,
    ollama: {
      endpointUrl: st.ollama.endpointUrl,
      hasGatewaySecret: hasSecret,
      gatewaySecretHint: secretHint,
      activeLocalModel: st.ollama.activeLocalModel,
      autoFallbackToLocal: st.ollama.autoFallbackToLocal,
      timeoutMs: st.ollama.timeoutMs,
    },
    bots: {
      assistant: buildBotPublic('assistant'),
      control: buildBotPublic('control'),
    },
  };
}
