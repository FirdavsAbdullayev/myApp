import { GoogleGenAI, type Part } from '@google/genai';
import {
  PROVIDER_CATALOG,
  type Capability,
  type ProviderDefinition,
  type ProviderHealthStatus,
  type ProviderRuntimeState,
} from '../src/shared/catalog.ts';
import {
  getGlobalProviderOverrides,
  getRoutingMode,
  resolveOllamaConnection,
  type RoutingMode,
} from './ecosystemStore.ts';
import { checkOllamaStatus, streamOllamaChat } from './ollamaClient.ts';
import { getUserProviderKeyInfo, resolveProviderSecret } from './vault.ts';

const geminiAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

export interface ProviderUserOverride {
  id: string;
  enabled?: boolean;
  priority?: number;
  model?: string;
}

interface TelemetryRecord {
  requestCount: number;
  errorCount: number;
  quotaUsedPct: number;
  cooldownUntil: number | null;
  invalidKey: boolean;
  verified: boolean;
  lastError?: string;
}

const telemetryStore = new Map<string, TelemetryRecord>();

function telemetryKey(uid: string, providerId: string): string {
  return `${uid}:${providerId}`;
}

function getTelemetry(uid: string, providerId: string): TelemetryRecord {
  const k = telemetryKey(uid, providerId);
  let rec = telemetryStore.get(k);
  if (!rec) {
    rec = {
      requestCount: 0,
      errorCount: 0,
      quotaUsedPct: 0,
      cooldownUntil: null,
      invalidKey: false,
      verified: false,
    };
    telemetryStore.set(k, rec);
  }
  if (rec.cooldownUntil && Date.now() >= rec.cooldownUntil) {
    rec.cooldownUntil = null;
  }
  return rec;
}

export function resetProviderTelemetry(uid: string, providerId: string): void {
  const rec = getTelemetry(uid, providerId);
  rec.cooldownUntil = null;
  rec.invalidKey = false;
  rec.verified = false;
  rec.lastError = undefined;
}

export function getProviderRuntimeList(
  uid: string,
  capability: Capability,
  overrides: ProviderUserOverride[] = [],
): ProviderRuntimeState[] {
  const defs = PROVIDER_CATALOG[capability] || [];
  const overrideMap = new Map(overrides.map((o) => [o.id, o]));

  return defs
    .map((def) => {
      const ov = overrideMap.get(def.id);
      const keyInfo = getUserProviderKeyInfo(uid, def.envKeyName);
      const tel = getTelemetry(uid, def.id);
      const enabled = ov?.enabled ?? def.enabled;
      const priority = ov?.priority ?? def.priority;
      const model = ov?.model && def.availableModels.includes(ov.model) ? ov.model : def.defaultModel;

      let status: ProviderHealthStatus = tel.verified ? 'Verified' : 'Configured';
      if (!keyInfo.hasKey || !enabled) {
        status = 'Not connected';
      } else if (tel.invalidKey) {
        status = 'Invalid key';
      } else if (tel.cooldownUntil && Date.now() < tel.cooldownUntil) {
        status = 'Cooldown';
      } else if (tel.quotaUsedPct >= 85) {
        status = 'Quota low';
      }

      return {
        id: def.id,
        name: def.name,
        capability,
        model,
        availableModels: def.availableModels,
        priority,
        enabled,
        isBuiltInGemini: Boolean(def.isBuiltInGemini),
        hasKey: keyInfo.hasKey,
        verified: tel.verified,
        keyHint: keyInfo.keyHint,
        keySource: keyInfo.source,
        status,
        quotaUsedPct: tel.quotaUsedPct,
        requestCount: tel.requestCount,
        errorCount: tel.errorCount,
        cooldownUntil: tel.cooldownUntil,
        lastError: tel.lastError,
      };
    })
    .sort((a, b) => a.priority - b.priority);
}

export function getAllProvidersSummary(
  uid: string,
  overridesByCap: Partial<Record<Capability, ProviderUserOverride[]>> = {},
): Record<Capability, ProviderRuntimeState[]> {
  const globalOv = getGlobalProviderOverrides();
  const caps: Capability[] = ['chat', 'image', 'video', 'coding', 'search', 'audio'];
  const out = {} as Record<Capability, ProviderRuntimeState[]>;
  for (const cap of caps) {
    const ov = overridesByCap[cap] && overridesByCap[cap]!.length > 0
      ? overridesByCap[cap]!
      : globalOv[cap] || [];
    out[cap] = getProviderRuntimeList(uid, cap, ov);
  }
  return out;
}

export function getTelemetryTotals(uid: string): {
  totalRequests: number;
  totalErrors: number;
  verifiedCount: number;
  cooldownCount: number;
  invalidKeyCount: number;
} {
  let totalRequests = 0;
  let totalErrors = 0;
  let verifiedCount = 0;
  let cooldownCount = 0;
  let invalidKeyCount = 0;
  const prefix = `${uid}:`;
  for (const [k, rec] of telemetryStore.entries()) {
    if (!k.startsWith(prefix)) continue;
    totalRequests += rec.requestCount;
    totalErrors += rec.errorCount;
    if (rec.verified) verifiedCount += 1;
    if (rec.cooldownUntil && Date.now() < rec.cooldownUntil) cooldownCount += 1;
    if (rec.invalidKey) invalidKeyCount += 1;
  }
  return { totalRequests, totalErrors, verifiedCount, cooldownCount, invalidKeyCount };
}

type ErrorKind = 'quota' | 'invalid_key' | 'timeout' | 'outage' | 'bad_request';

export class ProviderFailure extends Error {
  kind: ErrorKind;
  retryAfterMs: number;
  httpStatus: number;
  code?: string;
  localFallbackModel?: string;
  capabilityNotice?: string;

  constructor(
    message: string,
    kind: ErrorKind,
    httpStatus = 500,
    retryAfterMs = 60_000,
    extra?: { code?: string; localFallbackModel?: string; capabilityNotice?: string },
  ) {
    super(message);
    this.kind = kind;
    this.httpStatus = httpStatus;
    this.retryAfterMs = retryAfterMs;
    this.code = extra?.code;
    this.localFallbackModel = extra?.localFallbackModel;
    this.capabilityNotice = extra?.capabilityNotice;
  }
}

function parseRetryAfter(headerVal: string | null): number {
  if (!headerVal) return 60_000;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 300_000);
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(dateMs - Date.now(), 300_000);
  }
  return 60_000;
}

function classifyError(err: unknown): ProviderFailure {
  if (err instanceof ProviderFailure) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const status =
    typeof (err as { status?: number })?.status === 'number'
      ? (err as { status: number }).status
      : typeof (err as { code?: number })?.code === 'number'
        ? (err as { code: number }).code
        : 500;

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    return new ProviderFailure(msg, 'quota', 429, 90_000);
  }
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key')
  ) {
    return new ProviderFailure(msg, 'invalid_key', status === 403 ? 403 : 401, 0);
  }
  if (lower.includes('timeout') || lower.includes('aborted') || status === 408 || status === 504) {
    return new ProviderFailure(msg, 'timeout', 504, 30_000);
  }
  if (status === 400 || lower.includes('invalid_argument')) {
    return new ProviderFailure(msg, 'bad_request', 400, 0);
  }
  return new ProviderFailure(msg, 'outage', status >= 500 ? status : 502, 45_000);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 45_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ProviderFailure('Upstream request timed out.', 'timeout', 504, 30_000);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function throwHttpFailure(res: Response, providerName: string): Promise<never> {
  const text = await res.text().catch(() => '');
  let detail = text.slice(0, 300);
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string') detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
    else if (parsed.message) detail = parsed.message;
  } catch {
    // ignore non-json error bodies
  }
  const msg = `${providerName} (${res.status}): ${detail || res.statusText}`;
  const retryAfter = parseRetryAfter(res.headers.get('retry-after'));

  if (res.status === 429) throw new ProviderFailure(msg, 'quota', 429, retryAfter);
  if (res.status === 401 || res.status === 403) throw new ProviderFailure(msg, 'invalid_key', res.status, 0);
  if (res.status === 400 || res.status === 422) throw new ProviderFailure(msg, 'bad_request', 400, 0);
  if (res.status === 408 || res.status === 504) throw new ProviderFailure(msg, 'timeout', res.status, retryAfter);
  throw new ProviderFailure(msg, 'outage', res.status, retryAfter);
}

function selectCandidates(
  uid: string,
  capability: Capability,
  overrides: ProviderUserOverride[] = [],
  preferredProviderId?: string,
  preferredModel?: string,
): Array<{ def: ProviderDefinition; model: string; secret: string }> {
  const defs = PROVIDER_CATALOG[capability] || [];
  const runtime = getProviderRuntimeList(uid, capability, overrides);
  const defMap = new Map(defs.map((d) => [d.id, d]));

  const ordered = [...runtime];
  if (preferredProviderId) {
    const idx = ordered.findIndex((p) => p.id === preferredProviderId);
    if (idx > 0) {
      const [picked] = ordered.splice(idx, 1);
      ordered.unshift(picked);
    }
  }

  const candidates: Array<{ def: ProviderDefinition; model: string; secret: string }> = [];
  for (const item of ordered) {
    if (!item.enabled) continue;
    const def = defMap.get(item.id);
    if (!def) continue;
    const tel = getTelemetry(uid, def.id);
    if (tel.invalidKey) continue;
    if (tel.cooldownUntil && Date.now() < tel.cooldownUntil) continue;
    const secret = resolveProviderSecret(uid, def.envKeyName);
    if (!secret) continue;
    const model =
      preferredProviderId === item.id && preferredModel
        ? preferredModel
        : item.model;
    candidates.push({ def, model, secret });
  }

  return candidates;
}

function recordSuccess(uid: string, providerId: string): void {
  const tel = getTelemetry(uid, providerId);
  tel.requestCount += 1;
  tel.quotaUsedPct = Math.min(99, tel.quotaUsedPct + 2);
  tel.cooldownUntil = null;
  tel.invalidKey = false;
  tel.verified = true;
  tel.lastError = undefined;
}

function recordFailure(uid: string, providerId: string, failure: ProviderFailure): void {
  const tel = getTelemetry(uid, providerId);
  tel.requestCount += 1;
  tel.errorCount += 1;
  tel.lastError = failure.message.slice(0, 240);
  if (failure.kind === 'invalid_key') {
    tel.invalidKey = true;
    tel.verified = false;
  } else if (failure.kind === 'quota') {
    tel.quotaUsedPct = Math.max(tel.quotaUsedPct, 95);
    tel.cooldownUntil = Date.now() + failure.retryAfterMs;
  } else if (failure.kind === 'timeout' || failure.kind === 'outage') {
    tel.cooldownUntil = Date.now() + failure.retryAfterMs;
  }
}

function mapFriendlyModel(requestedModel?: string): { providerId?: string; apiModel?: string } {
  if (!requestedModel) return {};
  const m = requestedModel.trim();
  const lower = m.toLowerCase();
  if (lower === 'gemini 4 hydrogen' || lower === 'gemini-4-hydrogen') {
    return { providerId: 'gemini-chat', apiModel: 'gemini-4-hydrogen' };
  }
  if (lower === 'gemini 3.5 flash lite' || lower === 'gemini-3.5-flash-lite') {
    return { providerId: 'gemini-chat', apiModel: 'gemini-3.5-flash-lite' };
  }
  if (lower === 'gemini 4 neon' || lower === 'gemini-4-neon') {
    return { providerId: 'gemini-chat', apiModel: 'gemini-4-neon' };
  }
  if (lower.includes('gpt-5') || lower.includes('gpt-4')) {
    return { providerId: 'openai-chat', apiModel: 'gpt-4o' };
  }
  if (lower.includes('claude')) {
    return { providerId: 'anthropic-chat', apiModel: 'claude-sonnet-4-20250514' };
  }
  if (lower.includes('llama')) {
    return { providerId: 'groq-chat', apiModel: 'meta-llama/llama-4-maverick-17b-128e-instruct' };
  }
  return {};
}

// ---------- CHAT & CODING STREAMING ----------

export interface ChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface AttachmentInput {
  name: string;
  mimeType: string;
  base64Data?: string;
  textContent?: string;
}

export interface ChatStreamMeta {
  provider: string;
  model: string;
  fallbackFrom?: string;
  isLocal?: boolean;
  capabilityNotice?: string;
}

function buildLocalCapabilityNotice(
  requestedModel: string | undefined,
  attachments: AttachmentInput[] | undefined,
  localModel: string,
): string | undefined {
  const notes: string[] = [];
  if (requestedModel && !requestedModel.toLowerCase().startsWith('ollama:')) {
    notes.push(
      `Local model "${localModel}" may have lower reasoning depth, shorter context, and more limited multimodal support than "${requestedModel}".`,
    );
  }
  const hasUnsupportedBinary = (attachments || []).some(
    (a) => !a.textContent && (a.mimeType === 'application/pdf' || a.mimeType.startsWith('audio/')),
  );
  if (hasUnsupportedBinary) {
    notes.push('Binary PDF/audio attachments require an online multimodal cloud model and cannot be parsed natively by text-only local models.');
  }
  return notes.length > 0 ? notes.join(' ') : undefined;
}

export async function streamChatWithRouter(params: {
  uid: string;
  capability: 'chat' | 'coding';
  messages: ChatTurnInput[];
  systemInstruction?: string;
  attachments?: AttachmentInput[];
  requestedModel?: string;
  overrides?: ProviderUserOverride[];
  routingMode?: RoutingMode;
  allowLocalFallback?: boolean;
  signal?: AbortSignal;
  onMeta: (meta: ChatStreamMeta) => void;
  onToken: (text: string) => void;
}): Promise<{ provider: string; model: string; tokensIn: number; tokensOut: number; isLocal?: boolean }> {
  const mode: RoutingMode = params.routingMode ?? getRoutingMode();
  const requested = params.requestedModel?.trim() || '';
  const explicitLocal = requested.toLowerCase().startsWith('ollama:');
  const globalOverrides = getGlobalProviderOverrides()[params.capability] || [];
  const effectiveOverrides =
    params.overrides && params.overrides.length > 0 ? params.overrides : globalOverrides;

  if (explicitLocal && mode === 'online') {
    throw new ProviderFailure(
      'Selected Ollama local model cannot run while Online-only mode is active. Switch to Automatic or Offline mode.',
      'bad_request',
      400,
    );
  }

  // Direct local route (Offline mode OR explicit ollama:model selection in Automatic mode)
  if (mode === 'offline' || explicitLocal) {
    const localModelArg = explicitLocal ? requested.replace(/^ollama:/i, '').trim() : undefined;
    const notice = buildLocalCapabilityNotice(
      explicitLocal ? undefined : params.requestedModel,
      params.attachments,
      localModelArg || resolveOllamaConnection().activeLocalModel || 'local Ollama model',
    );
    let sentMeta = false;
    const result = await streamOllamaChat({
      model: localModelArg,
      messages: params.messages,
      systemInstruction: params.systemInstruction,
      attachments: params.attachments,
      signal: params.signal,
      onToken: (chunk) => {
        if (!sentMeta) {
          sentMeta = true;
          params.onMeta({
            provider: 'Ollama (Local)',
            model: resultModelFallback(localModelArg),
            isLocal: true,
            capabilityNotice: notice,
          });
        }
        params.onToken(chunk);
      },
    });
    if (!sentMeta) {
      params.onMeta({
        provider: 'Ollama (Local)',
        model: result.model,
        isLocal: true,
        capabilityNotice: notice,
      });
    }
    return {
      provider: 'Ollama (Local)',
      model: result.model,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      isLocal: true,
    };
  }

  const mapped = mapFriendlyModel(params.requestedModel);
  const preferredProviderId =
    params.capability === 'coding' && mapped.providerId
      ? mapped.providerId.replace('-chat', '-coding')
      : mapped.providerId;

  const candidates = selectCandidates(
    params.uid,
    params.capability,
    effectiveOverrides,
    preferredProviderId,
    mapped.apiModel,
  );

  let lastFailure: ProviderFailure | null =
    candidates.length === 0
      ? new ProviderFailure(
          `No active ${params.capability} provider with a valid API key is available. Check API Providers or wait for cooldowns to clear.`,
          'outage',
          503,
        )
      : null;
  let fallbackFrom: string | undefined;

  for (const cand of candidates) {
    if (params.signal?.aborted) {
      throw new Error('Request cancelled by user.');
    }

    try {
      let streamedAny = false;
      let totalChars = 0;

      const emit = (chunkText: string) => {
        if (!streamedAny) {
          streamedAny = true;
          params.onMeta({ provider: cand.def.name, model: cand.model, fallbackFrom });
        }
        totalChars += chunkText.length;
        params.onToken(chunkText);
      };

      if (cand.def.isBuiltInGemini) {
        const parts: Part[] = [];
        const conversationText = params.messages
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
          .join('\n\n');

        if (params.attachments && params.attachments.length > 0) {
          for (const att of params.attachments) {
            if (att.base64Data && (att.mimeType.startsWith('image/') || att.mimeType === 'application/pdf' || att.mimeType.startsWith('audio/'))) {
              parts.push({ inlineData: { mimeType: att.mimeType, data: att.base64Data } });
            } else if (att.textContent) {
              parts.push({ text: `[Attached file: ${att.name}]\n${att.textContent.slice(0, 30_000)}` });
            }
          }
        }
        parts.push({ text: conversationText });

        const stream = await geminiAi.models.generateContentStream({
          model: cand.model,
          contents: { parts },
          config: params.systemInstruction
            ? { systemInstruction: params.systemInstruction }
            : undefined,
        });

        for await (const chunk of stream) {
          if (params.signal?.aborted) break;
          if (chunk.text) emit(chunk.text);
        }
      } else if (cand.def.id.startsWith('anthropic')) {
        const res = await fetchWithTimeout(
          'https://api.anthropic.com/v1/messages',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': cand.secret,
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model: cand.model,
              max_tokens: 4096,
              stream: true,
              system: params.systemInstruction || undefined,
              messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
            }),
          },
          60_000,
        );
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        await parseSseLines(res, (dataStr) => {
          if (dataStr === '[DONE]') return;
          const ev = JSON.parse(dataStr) as { type?: string; delta?: { text?: string } };
          if (ev.type === 'content_block_delta' && ev.delta?.text) {
            emit(ev.delta.text);
          }
        }, params.signal);
      } else {
        // OpenAI / Groq / OpenRouter compatible streaming
        const url = cand.def.id.startsWith('groq')
          ? 'https://api.groq.com/openai/v1/chat/completions'
          : cand.def.id.startsWith('openrouter')
            ? 'https://openrouter.ai/api/v1/chat/completions'
            : 'https://api.openai.com/v1/chat/completions';

        const msgs = [
          ...(params.systemInstruction ? [{ role: 'system', content: params.systemInstruction }] : []),
          ...params.messages.map((m) => ({ role: m.role, content: m.content })),
        ];

        const res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cand.secret}`,
            },
            body: JSON.stringify({
              model: cand.model,
              messages: msgs,
              stream: true,
            }),
          },
          60_000,
        );
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        await parseSseLines(res, (dataStr) => {
          if (dataStr === '[DONE]') return;
          const ev = JSON.parse(dataStr) as { choices?: Array<{ delta?: { content?: string } }> };
          const delta = ev.choices?.[0]?.delta?.content;
          if (delta) emit(delta);
        }, params.signal);
      }

      if (!streamedAny) {
        params.onMeta({ provider: cand.def.name, model: cand.model, fallbackFrom });
      }
      recordSuccess(params.uid, cand.def.id);
      const inputChars = params.messages.reduce((acc, m) => acc + m.content.length, 0);
      return {
        provider: cand.def.name,
        model: cand.model,
        tokensIn: Math.max(1, Math.round(inputChars / 4)),
        tokensOut: Math.max(1, Math.round(totalChars / 4)),
      };
    } catch (err) {
      if (params.signal?.aborted) throw err;
      const failure = classifyError(err);
      recordFailure(params.uid, cand.def.id, failure);
      lastFailure = failure;
      fallbackFrom = cand.def.name;
      if (failure.kind === 'bad_request') {
        throw failure;
      }
      // Continue to next compatible provider in priority order
    }
  }

  // All cloud providers failed or unavailable — check whether Automatic mode can offer/execute local fallback
  if (mode === 'auto') {
    const conn = resolveOllamaConnection();
    if (conn.autoFallbackToLocal) {
      const localStatus = await checkOllamaStatus().catch(() => null);
      if (localStatus?.connected && localStatus.models.length > 0) {
        const pickedLocal =
          conn.activeLocalModel && localStatus.models.some((m) => m.name === conn.activeLocalModel)
            ? conn.activeLocalModel
            : localStatus.models[0].name;
        const notice =
          buildLocalCapabilityNotice(params.requestedModel, params.attachments, pickedLocal) ||
          `Local model "${pickedLocal}" generally has lower reasoning and multimodal capabilities than cloud models.`;

        if (params.allowLocalFallback) {
          let sentMeta = false;
          const localRes = await streamOllamaChat({
            model: pickedLocal,
            messages: params.messages,
            systemInstruction: params.systemInstruction,
            attachments: params.attachments,
            signal: params.signal,
            onToken: (chunk) => {
              if (!sentMeta) {
                sentMeta = true;
                params.onMeta({
                  provider: 'Ollama (Local Fallback)',
                  model: pickedLocal,
                  fallbackFrom: fallbackFrom || 'Cloud providers',
                  isLocal: true,
                  capabilityNotice: notice,
                });
              }
              params.onToken(chunk);
            },
          });
          if (!sentMeta) {
            params.onMeta({
              provider: 'Ollama (Local Fallback)',
              model: localRes.model,
              fallbackFrom: fallbackFrom || 'Cloud providers',
              isLocal: true,
              capabilityNotice: notice,
            });
          }
          return {
            provider: 'Ollama (Local Fallback)',
            model: localRes.model,
            tokensIn: localRes.tokensIn,
            tokensOut: localRes.tokensOut,
            isLocal: true,
          };
        }

        throw new ProviderFailure(
          `${lastFailure?.message || 'Cloud providers are currently unavailable.'} Local Ollama model "${pickedLocal}" is ready for fallback.`,
          'outage',
          503,
          0,
          {
            code: 'LOCAL_FALLBACK_AVAILABLE',
            localFallbackModel: pickedLocal,
            capabilityNotice: notice,
          },
        );
      }
    }
  }

  throw lastFailure ?? new ProviderFailure('All providers failed.', 'outage', 502);
}

function resultModelFallback(explicit?: string): string {
  return explicit || resolveOllamaConnection().activeLocalModel || 'local-ollama';
}

async function parseSseLines(
  res: Response,
  onData: (data: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      break;
    }
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      try {
        onData(payload);
      } catch {
        // ignore malformed partial SSE JSON
      }
    }
  }
}

// ---------- IMAGE GENERATION ----------

export async function generateImageWithRouter(params: {
  uid: string;
  prompt: string;
  aspectRatio: string;
  style: string;
  referenceImageBase64?: string;
  referenceImageMimeType?: string;
  preferredProviderId?: string;
  overrides?: ProviderUserOverride[];
  routingMode?: RoutingMode;
}): Promise<{ buffer: Buffer; mimeType: string; provider: string; model: string }> {
  const mode = params.routingMode ?? getRoutingMode();
  if (mode === 'offline') {
    throw new ProviderFailure(
      'AI Image generation requires Online or Automatic mode with internet access. Local Ollama only supports text chat, coding, and text document analysis offline.',
      'outage',
      503,
    );
  }
  const effectiveOverrides =
    params.overrides && params.overrides.length > 0
      ? params.overrides
      : getGlobalProviderOverrides().image || [];
  const candidates = selectCandidates(
    params.uid,
    'image',
    effectiveOverrides,
    params.preferredProviderId,
  );
  if (candidates.length === 0) {
    throw new ProviderFailure(
      'No active image provider is configured with a key. Configure Replicate, OpenAI, Stability, FAL, or enable billing on Gemini.',
      'outage',
      503,
    );
  }

  const fullPrompt = params.style && params.style !== 'Photoreal'
    ? `${params.prompt} (${params.style} style)`
    : params.prompt;

  let lastFailure: ProviderFailure | null = null;
  for (const cand of candidates) {
    try {
      if (cand.def.isBuiltInGemini) {
        const parts: Part[] = [];
        if (params.referenceImageBase64 && params.referenceImageMimeType) {
          parts.push({
            inlineData: {
              data: params.referenceImageBase64,
              mimeType: params.referenceImageMimeType,
            },
          });
        }
        parts.push({ text: fullPrompt });

        const response = await geminiAi.models.generateContent({
          model: cand.model,
          contents: { parts },
          config: {
            imageConfig: {
              aspectRatio: params.aspectRatio || '1:1',
            },
          },
        });

        for (const part of response.candidates?.[0]?.content?.parts ?? []) {
          if (part.thought) continue;
          if (part.inlineData?.data) {
            recordSuccess(params.uid, cand.def.id);
            return {
              buffer: Buffer.from(part.inlineData.data, 'base64'),
              mimeType: part.inlineData.mimeType ?? 'image/png',
              provider: cand.def.name,
              model: cand.model,
            };
          }
        }
        throw new ProviderFailure('Gemini returned no image bytes.', 'outage', 502);
      } else if (cand.def.id === 'openai-image') {
        const sizeMap: Record<string, string> = {
          '1:1': '1024x1024',
          '16:9': '1536x1024',
          '9:16': '1024x1536',
          '4:3': '1024x1024',
        };
        const res = await fetchWithTimeout('https://api.openai.com/v1/images/generations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cand.secret}`,
          },
          body: JSON.stringify({
            model: cand.model,
            prompt: fullPrompt,
            size: sizeMap[params.aspectRatio] || '1024x1024',
            response_format: 'b64_json',
          }),
        }, 90_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
        const b64 = json.data?.[0]?.b64_json;
        if (b64) {
          recordSuccess(params.uid, cand.def.id);
          return { buffer: Buffer.from(b64, 'base64'), mimeType: 'image/png', provider: cand.def.name, model: cand.model };
        }
        const imgUrl = json.data?.[0]?.url;
        if (imgUrl) {
          const imgRes = await fetchWithTimeout(imgUrl, {}, 30_000);
          const buf = Buffer.from(await imgRes.arrayBuffer());
          recordSuccess(params.uid, cand.def.id);
          return { buffer: buf, mimeType: 'image/png', provider: cand.def.name, model: cand.model };
        }
        throw new ProviderFailure('OpenAI returned empty image payload.', 'outage', 502);
      } else if (cand.def.id === 'replicate-image') {
        const createRes = await fetchWithTimeout(
          `https://api.replicate.com/v1/models/${cand.model}/predictions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cand.secret}`,
              Prefer: 'wait',
            },
            body: JSON.stringify({
              input: {
                prompt: fullPrompt,
                aspect_ratio: params.aspectRatio || '1:1',
                output_format: 'png',
              },
            }),
          },
          90_000,
        );
        if (!createRes.ok) await throwHttpFailure(createRes, cand.def.name);
        let pred = (await createRes.json()) as { id: string; status: string; output?: string | string[]; urls?: { get: string } };
        let tries = 0;
        while ((pred.status === 'starting' || pred.status === 'processing') && tries < 25 && pred.urls?.get) {
          await new Promise((r) => setTimeout(r, 1500));
          const poll = await fetchWithTimeout(pred.urls.get, { headers: { Authorization: `Bearer ${cand.secret}` } }, 20_000);
          pred = (await poll.json()) as typeof pred;
          tries += 1;
        }
        const outUrl = Array.isArray(pred.output) ? pred.output[0] : pred.output;
        if (!outUrl) throw new ProviderFailure('Replicate prediction did not return an image.', 'outage', 502);
        const imgRes = await fetchWithTimeout(outUrl, {}, 30_000);
        const buf = Buffer.from(await imgRes.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'image/png', provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'stability-image') {
        const form = new FormData();
        form.append('prompt', fullPrompt);
        form.append('aspect_ratio', params.aspectRatio || '1:1');
        form.append('output_format', 'png');
        const res = await fetchWithTimeout('https://api.stability.ai/v2beta/stable-image/generate/core', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cand.secret}`,
            Accept: 'image/*',
          },
          body: form,
        }, 90_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const buf = Buffer.from(await res.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'image/png', provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'fal-image') {
        const res = await fetchWithTimeout(`https://fal.run/${cand.model}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Key ${cand.secret}`,
          },
          body: JSON.stringify({ prompt: fullPrompt }),
        }, 90_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as { images?: Array<{ url: string }> };
        const imgUrl = json.images?.[0]?.url;
        if (!imgUrl) throw new ProviderFailure('FAL returned no image URL.', 'outage', 502);
        const imgRes = await fetchWithTimeout(imgUrl, {}, 30_000);
        const buf = Buffer.from(await imgRes.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'image/png', provider: cand.def.name, model: cand.model };
      }
    } catch (err) {
      const failure = classifyError(err);
      recordFailure(params.uid, cand.def.id, failure);
      lastFailure = failure;
      if (failure.kind === 'bad_request') throw failure;
    }
  }

  throw lastFailure ?? new ProviderFailure('Image generation failed across all providers.', 'outage', 502);
}

// ---------- VIDEO GENERATION ----------

export async function generateVideoWithRouter(params: {
  uid: string;
  prompt: string;
  duration: string;
  aspectRatio: string;
  referenceImageBase64?: string;
  referenceImageMimeType?: string;
  preferredProviderId?: string;
  overrides?: ProviderUserOverride[];
  routingMode?: RoutingMode;
}): Promise<{ buffer: Buffer; mimeType: string; provider: string; model: string }> {
  const mode = params.routingMode ?? getRoutingMode();
  if (mode === 'offline') {
    throw new ProviderFailure(
      'AI Video generation requires Online or Automatic mode with cloud GPU providers. It is not available offline.',
      'outage',
      503,
    );
  }
  const effectiveOverrides =
    params.overrides && params.overrides.length > 0
      ? params.overrides
      : getGlobalProviderOverrides().video || [];
  const candidates = selectCandidates(
    params.uid,
    'video',
    effectiveOverrides,
    params.preferredProviderId,
  );
  if (candidates.length === 0) {
    throw new ProviderFailure(
      'No active video provider is available. Configure Replicate, Runway, Luma, FAL, or a billing-enabled Gemini API key.',
      'outage',
      503,
    );
  }

  let lastFailure: ProviderFailure | null = null;
  for (const cand of candidates) {
    try {
      if (cand.def.isBuiltInGemini) {
        const input =
          params.referenceImageBase64 && params.referenceImageMimeType
            ? [
                {
                  type: 'image' as const,
                  mime_type: params.referenceImageMimeType,
                  data: params.referenceImageBase64,
                },
                {
                  type: 'text' as const,
                  text: params.prompt,
                },
              ]
            : params.prompt;

        const interaction = await geminiAi.interactions.create(
          {
            model: cand.model,
            input,
            background: false,
            store: false,
            stream: false,
            response_format: {
              type: 'video',
              aspect_ratio: params.aspectRatio === '9:16' ? '9:16' : '16:9',
              duration: params.duration || '5s',
              resolution: '720p',
            },
          },
          { timeout: 300_000 },
        );

        const videoPart = interaction.output_video;
        if (videoPart?.data) {
          recordSuccess(params.uid, cand.def.id);
          return {
            buffer: Buffer.from(videoPart.data, 'base64'),
            mimeType: videoPart.mime_type || 'video/mp4',
            provider: cand.def.name,
            model: cand.model,
          };
        }
        throw new ProviderFailure('Gemini Omni returned no video data.', 'outage', 502);
      } else if (cand.def.id === 'replicate-video') {
        const res = await fetchWithTimeout(
          `https://api.replicate.com/v1/models/${cand.model}/predictions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cand.secret}`,
            },
            body: JSON.stringify({ input: { prompt: params.prompt } }),
          },
          60_000,
        );
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        let pred = (await res.json()) as { status: string; output?: string | string[]; urls?: { get: string } };
        let tries = 0;
        while ((pred.status === 'starting' || pred.status === 'processing') && tries < 60 && pred.urls?.get) {
          await new Promise((r) => setTimeout(r, 3000));
          const poll = await fetchWithTimeout(pred.urls.get, { headers: { Authorization: `Bearer ${cand.secret}` } }, 20_000);
          pred = (await poll.json()) as typeof pred;
          tries += 1;
        }
        const vidUrl = Array.isArray(pred.output) ? pred.output[0] : pred.output;
        if (!vidUrl) throw new ProviderFailure('Replicate returned no video URL.', 'outage', 502);
        const vidRes = await fetchWithTimeout(vidUrl, {}, 60_000);
        const buf = Buffer.from(await vidRes.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'video/mp4', provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'runway-video') {
        const isImgToVid = Boolean(params.referenceImageBase64 && params.referenceImageMimeType);
        const endpoint = isImgToVid
          ? 'https://api.dev.runwayml.com/v1/image_to_video'
          : 'https://api.dev.runwayml.com/v1/text_to_video';
        const body: Record<string, unknown> = {
          model: cand.model,
          promptText: params.prompt,
          ratio: params.aspectRatio === '9:16' ? '720:1280' : '1280:720',
          duration: params.duration === '10s' ? 10 : 5,
        };
        if (isImgToVid) {
          body.promptImage = `data:${params.referenceImageMimeType};base64,${params.referenceImageBase64}`;
        }
        const createRes = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cand.secret}`,
            'X-Runway-Version': '2024-11-06',
          },
          body: JSON.stringify(body),
        }, 60_000);
        if (!createRes.ok) await throwHttpFailure(createRes, cand.def.name);
        const created = (await createRes.json()) as { id?: string };
        if (!created.id) throw new ProviderFailure('Runway returned no task ID.', 'outage', 502);
        let task: { status?: string; output?: string[]; failure?: string } = {};
        for (let tries = 0; tries < 60; tries += 1) {
          await new Promise((r) => setTimeout(r, 3000));
          const poll = await fetchWithTimeout(`https://api.dev.runwayml.com/v1/tasks/${created.id}`, {
            headers: {
              Authorization: `Bearer ${cand.secret}`,
              'X-Runway-Version': '2024-11-06',
            },
          }, 20_000);
          if (!poll.ok) await throwHttpFailure(poll, cand.def.name);
          task = (await poll.json()) as typeof task;
          if (task.status === 'SUCCEEDED') break;
          if (task.status === 'FAILED') {
            throw new ProviderFailure(task.failure || 'Runway generation failed.', 'outage', 502);
          }
        }
        const vidUrl = task.output?.[0];
        if (!vidUrl) throw new ProviderFailure('Runway did not return a video URL.', 'outage', 502);
        const vidRes = await fetchWithTimeout(vidUrl, {}, 60_000);
        const buf = Buffer.from(await vidRes.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'video/mp4', provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'luma-video') {
        const createRes = await fetchWithTimeout('https://api.lumalabs.ai/dream-machine/v1/generations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cand.secret}`,
          },
          body: JSON.stringify({
            prompt: params.prompt,
            model: cand.model,
            aspect_ratio: params.aspectRatio || '16:9',
          }),
        }, 60_000);
        if (!createRes.ok) await throwHttpFailure(createRes, cand.def.name);
        let gen = (await createRes.json()) as {
          id?: string;
          state?: string;
          failure_reason?: string;
          assets?: { video?: string };
        };
        for (let tries = 0; tries < 60 && gen.id && gen.state !== 'completed'; tries += 1) {
          if (gen.state === 'failed') {
            throw new ProviderFailure(gen.failure_reason || 'Luma generation failed.', 'outage', 502);
          }
          await new Promise((r) => setTimeout(r, 3000));
          const poll = await fetchWithTimeout(
            `https://api.lumalabs.ai/dream-machine/v1/generations/${gen.id}`,
            { headers: { Authorization: `Bearer ${cand.secret}` } },
            20_000,
          );
          if (!poll.ok) await throwHttpFailure(poll, cand.def.name);
          gen = (await poll.json()) as typeof gen;
        }
        const vidUrl = gen.assets?.video;
        if (!vidUrl) throw new ProviderFailure('Luma did not return a video URL.', 'outage', 502);
        const vidRes = await fetchWithTimeout(vidUrl, {}, 60_000);
        const buf = Buffer.from(await vidRes.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'video/mp4', provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'fal-video') {
        const submitRes = await fetchWithTimeout(`https://queue.fal.run/${cand.model}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Key ${cand.secret}`,
          },
          body: JSON.stringify({
            prompt: params.prompt,
            aspect_ratio: params.aspectRatio || '16:9',
          }),
        }, 60_000);
        if (!submitRes.ok) await throwHttpFailure(submitRes, cand.def.name);
        const queued = (await submitRes.json()) as {
          status_url?: string;
          response_url?: string;
          video?: { url?: string };
        };
        let vidUrl = queued.video?.url;
        if (!vidUrl && queued.status_url && queued.response_url) {
          for (let tries = 0; tries < 60; tries += 1) {
            await new Promise((r) => setTimeout(r, 3000));
            const stRes = await fetchWithTimeout(queued.status_url, {
              headers: { Authorization: `Key ${cand.secret}` },
            }, 20_000);
            if (!stRes.ok) await throwHttpFailure(stRes, cand.def.name);
            const st = (await stRes.json()) as { status?: string };
            if (st.status === 'COMPLETED') {
              const outRes = await fetchWithTimeout(queued.response_url, {
                headers: { Authorization: `Key ${cand.secret}` },
              }, 20_000);
              if (!outRes.ok) await throwHttpFailure(outRes, cand.def.name);
              const outJson = (await outRes.json()) as { video?: { url?: string } };
              vidUrl = outJson.video?.url;
              break;
            }
          }
        }
        if (!vidUrl) throw new ProviderFailure('FAL did not return a video URL.', 'outage', 502);
        const vidRes = await fetchWithTimeout(vidUrl, {}, 60_000);
        const buf = Buffer.from(await vidRes.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'video/mp4', provider: cand.def.name, model: cand.model };
      }
    } catch (err) {
      const failure = classifyError(err);
      recordFailure(params.uid, cand.def.id, failure);
      lastFailure = failure;
      if (failure.kind === 'bad_request') throw failure;
    }
  }

  throw lastFailure ?? new ProviderFailure('Video generation failed across all providers.', 'outage', 502);
}

// ---------- WEB SEARCH & CITATIONS ----------

export interface SearchCitation {
  title: string;
  url: string;
}

export async function searchWithRouter(params: {
  uid: string;
  query: string;
  mode: 'quick' | 'research';
  preferredProviderId?: string;
  overrides?: ProviderUserOverride[];
  routingMode?: RoutingMode;
}): Promise<{ summary: string; citations: SearchCitation[]; provider: string; model: string }> {
  const routingMode = params.routingMode ?? getRoutingMode();
  if (routingMode === 'offline') {
    throw new ProviderFailure(
      'Live Web Search requires Online or Automatic mode with internet access. Local Ollama cannot browse the live web offline.',
      'outage',
      503,
    );
  }
  const effectiveOverrides =
    params.overrides && params.overrides.length > 0
      ? params.overrides
      : getGlobalProviderOverrides().search || [];
  const candidates = selectCandidates(
    params.uid,
    'search',
    effectiveOverrides,
    params.preferredProviderId,
  );
  if (candidates.length === 0) {
    throw new ProviderFailure('No active search provider is available.', 'outage', 503);
  }

  let lastFailure: ProviderFailure | null = null;
  for (const cand of candidates) {
    try {
      if (cand.def.isBuiltInGemini) {
        const prompt =
          params.mode === 'research'
            ? `Conduct thorough web research on the following query. Synthesize key findings clearly with sections, facts, and dates:\n\n${params.query}`
            : `Answer concisely using current web information:\n\n${params.query}`;

        const response = await geminiAi.models.generateContent({
          model: cand.model,
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
          },
        });

        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const citations: SearchCitation[] = [];
        const seen = new Set<string>();
        for (const chunk of chunks) {
          const uri = chunk.web?.uri;
          const title = chunk.web?.title || uri;
          if (uri && !seen.has(uri)) {
            seen.add(uri);
            citations.push({ title: title || uri, url: uri });
          }
        }

        recordSuccess(params.uid, cand.def.id);
        return {
          summary: response.text || 'No summary returned.',
          citations,
          provider: cand.def.name,
          model: cand.model,
        };
      } else if (cand.def.id === 'tavily-search') {
        const res = await fetchWithTimeout('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: cand.secret,
            query: params.query,
            search_depth: params.mode === 'research' ? 'advanced' : 'basic',
            include_answer: true,
            max_results: 6,
          }),
        });
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as {
          answer?: string;
          results?: Array<{ title: string; url: string; content: string }>;
        };
        const citations = (json.results ?? []).map((r) => ({ title: r.title, url: r.url }));
        const summary =
          json.answer ||
          (json.results ?? []).map((r) => `- **${r.title}**: ${r.content}`).join('\n');
        recordSuccess(params.uid, cand.def.id);
        return { summary, citations, provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'perplexity-search') {
        const res = await fetchWithTimeout('https://api.perplexity.ai/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cand.secret}`,
          },
          body: JSON.stringify({
            model: cand.model,
            messages: [{ role: 'user', content: params.query }],
          }),
        });
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          citations?: string[];
        };
        const citations = (json.citations ?? []).map((url, idx) => ({
          title: `Source ${idx + 1}`,
          url,
        }));
        recordSuccess(params.uid, cand.def.id);
        return {
          summary: json.choices?.[0]?.message?.content || '',
          citations,
          provider: cand.def.name,
          model: cand.model,
        };
      } else if (cand.def.id === 'serper-search') {
        const res = await fetchWithTimeout('https://google.serper.dev/search', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-KEY': cand.secret,
          },
          body: JSON.stringify({ q: params.query }),
        });
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as {
          organic?: Array<{ title: string; link: string; snippet: string }>;
        };
        const citations = (json.organic ?? []).slice(0, 6).map((o) => ({ title: o.title, url: o.link }));
        const summary = (json.organic ?? [])
          .slice(0, 5)
          .map((o) => `**${o.title}**\n${o.snippet}`)
          .join('\n\n');
        recordSuccess(params.uid, cand.def.id);
        return { summary, citations, provider: cand.def.name, model: cand.model };
      } else if (cand.def.id === 'brave-search') {
        const res = await fetchWithTimeout(
          `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(params.query)}&count=6`,
          {
            headers: {
              Accept: 'application/json',
              'X-Subscription-Token': cand.secret,
            },
          },
        );
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as {
          web?: { results?: Array<{ title: string; url: string; description: string }> };
        };
        const results = json.web?.results ?? [];
        const citations = results.map((r) => ({ title: r.title, url: r.url }));
        const summary = results.map((r) => `**${r.title}**\n${r.description}`).join('\n\n');
        recordSuccess(params.uid, cand.def.id);
        return { summary, citations, provider: cand.def.name, model: cand.model };
      }
    } catch (err) {
      const failure = classifyError(err);
      recordFailure(params.uid, cand.def.id, failure);
      lastFailure = failure;
      if (failure.kind === 'bad_request') throw failure;
    }
  }

  throw lastFailure ?? new ProviderFailure('Search failed across all providers.', 'outage', 502);
}

// ---------- AUDIO TTS & STT ----------

const GEMINI_VOICE_MAP: Record<string, string> = {
  Aziza: 'Kore',
  Daniel: 'Puck',
  Mia: 'Zephyr',
  Kore: 'Kore',
  Puck: 'Puck',
  Charon: 'Charon',
  Fenrir: 'Fenrir',
  Zephyr: 'Zephyr',
};

export async function ttsWithRouter(params: {
  uid: string;
  text: string;
  voice: string;
  speed: string;
  preferredProviderId?: string;
  overrides?: ProviderUserOverride[];
  routingMode?: RoutingMode;
}): Promise<{ buffer: Buffer; mimeType: string; provider: string; model: string }> {
  const mode = params.routingMode ?? getRoutingMode();
  if (mode === 'offline') {
    throw new ProviderFailure(
      'Text-to-Speech requires Online or Automatic mode with cloud audio providers.',
      'outage',
      503,
    );
  }
  const effectiveOverrides =
    params.overrides && params.overrides.length > 0
      ? params.overrides
      : getGlobalProviderOverrides().audio || [];
  const candidates = selectCandidates(
    params.uid,
    'audio',
    effectiveOverrides,
    params.preferredProviderId,
  );
  if (candidates.length === 0) {
    throw new ProviderFailure('No active audio provider is available.', 'outage', 503);
  }

  let lastFailure: ProviderFailure | null = null;
  for (const cand of candidates) {
    try {
      if (cand.def.isBuiltInGemini) {
        const prebuilt = GEMINI_VOICE_MAP[params.voice] || 'Kore';
        const ttsModel = 'gemini-3.8-flash-lite-tts';
        const stylePrompt =
          params.speed === '1.25×'
            ? 'Speak at a brisk, energetic pace'
            : params.speed === '0.75×'
              ? 'Speak slowly and deliberately'
              : 'Clear, natural, warm studio voice';

        const response = await ttsAi.models.generateContent({
          model: ttsModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: params.text,
                  speechMetadata: {
                    style: stylePrompt,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: prebuilt },
              },
            },
          },
        });

        const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!base64Audio) {
          throw new ProviderFailure('Gemini TTS returned empty audio.', 'outage', 502);
        }
        recordSuccess(params.uid, cand.def.id);
        return {
          buffer: Buffer.from(base64Audio, 'base64'),
          mimeType: 'audio/wav',
          provider: cand.def.name,
          model: ttsModel,
        };
      } else if (cand.def.id === 'elevenlabs-audio') {
        const voiceId = '21m00Tcm4TlvDq8ikWAM';
        const res = await fetchWithTimeout(
          `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'xi-api-key': cand.secret,
            },
            body: JSON.stringify({
              text: params.text,
              model_id: 'eleven_multilingual_v2',
            }),
          },
          60_000,
        );
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const buf = Buffer.from(await res.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'audio/mpeg', provider: cand.def.name, model: 'eleven_multilingual_v2' };
      } else if (cand.def.id === 'openai-audio') {
        const res = await fetchWithTimeout('https://api.openai.com/v1/audio/speech', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cand.secret}`,
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini-tts',
            voice: 'alloy',
            input: params.text,
          }),
        }, 60_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const buf = Buffer.from(await res.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'audio/mpeg', provider: cand.def.name, model: 'gpt-4o-mini-tts' };
      } else if (cand.def.id === 'deepgram-audio') {
        const res = await fetchWithTimeout('https://api.deepgram.com/v1/speak?model=aura-2-asteria-en', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Token ${cand.secret}`,
          },
          body: JSON.stringify({ text: params.text }),
        }, 60_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const buf = Buffer.from(await res.arrayBuffer());
        recordSuccess(params.uid, cand.def.id);
        return { buffer: buf, mimeType: 'audio/mpeg', provider: cand.def.name, model: 'aura-2-asteria-en' };
      }
    } catch (err) {
      const failure = classifyError(err);
      recordFailure(params.uid, cand.def.id, failure);
      lastFailure = failure;
      if (failure.kind === 'bad_request') throw failure;
    }
  }

  throw lastFailure ?? new ProviderFailure('Text-to-speech failed across all providers.', 'outage', 502);
}

export async function sttWithRouter(params: {
  uid: string;
  audioBase64: string;
  mimeType: string;
  preferredProviderId?: string;
  overrides?: ProviderUserOverride[];
  routingMode?: RoutingMode;
}): Promise<{ transcript: string; provider: string; model: string }> {
  const mode = params.routingMode ?? getRoutingMode();
  if (mode === 'offline') {
    throw new ProviderFailure(
      'Audio transcription requires Online or Automatic mode with cloud speech-to-text providers.',
      'outage',
      503,
    );
  }
  const effectiveOverrides =
    params.overrides && params.overrides.length > 0
      ? params.overrides
      : getGlobalProviderOverrides().audio || [];
  const candidates = selectCandidates(
    params.uid,
    'audio',
    effectiveOverrides,
    params.preferredProviderId,
  );
  if (candidates.length === 0) {
    throw new ProviderFailure('No active transcription provider is available.', 'outage', 503);
  }

  let lastFailure: ProviderFailure | null = null;
  for (const cand of candidates) {
    try {
      if (cand.def.isBuiltInGemini) {
        const response = await geminiAi.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType || 'audio/webm',
                  data: params.audioBase64,
                },
              },
              { text: 'Transcribe this audio accurately with proper punctuation.' },
            ],
          },
        });
        recordSuccess(params.uid, cand.def.id);
        return {
          transcript: response.text || '',
          provider: cand.def.name,
          model: 'gemini-3.5-transcribe',
        };
      } else if (cand.def.id === 'groq-audio' || cand.def.id === 'openai-audio') {
        const url =
          cand.def.id === 'groq-audio'
            ? 'https://api.groq.com/openai/v1/audio/transcriptions'
            : 'https://api.openai.com/v1/audio/transcriptions';
        const model = cand.def.id === 'groq-audio' ? 'whisper-large-v3-turbo' : 'whisper-1';
        const audioBuf = Buffer.from(params.audioBase64, 'base64');
        const form = new FormData();
        form.append('file', new Blob([audioBuf], { type: params.mimeType || 'audio/webm' }), 'audio.webm');
        form.append('model', model);
        const res = await fetchWithTimeout(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cand.secret}` },
          body: form,
        }, 60_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as { text?: string };
        recordSuccess(params.uid, cand.def.id);
        return { transcript: json.text || '', provider: cand.def.name, model };
      } else if (cand.def.id === 'deepgram-audio') {
        const audioBuf = Buffer.from(params.audioBase64, 'base64');
        const res = await fetchWithTimeout('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true', {
          method: 'POST',
          headers: {
            Authorization: `Token ${cand.secret}`,
            'Content-Type': params.mimeType || 'audio/webm',
          },
          body: audioBuf,
        }, 60_000);
        if (!res.ok) await throwHttpFailure(res, cand.def.name);
        const json = (await res.json()) as {
          results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
        };
        const transcript = json.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';
        recordSuccess(params.uid, cand.def.id);
        return { transcript, provider: cand.def.name, model: 'nova-3' };
      }
    } catch (err) {
      const failure = classifyError(err);
      recordFailure(params.uid, cand.def.id, failure);
      lastFailure = failure;
      if (failure.kind === 'bad_request') throw failure;
    }
  }

  throw lastFailure ?? new ProviderFailure('Audio transcription failed across all providers.', 'outage', 502);
}

export async function verifyProviderConnection(
  uid: string,
  providerId: string,
): Promise<{ ok: boolean; detail: string }> {
  let targetDef: ProviderDefinition | null = null;
  for (const cap of Object.keys(PROVIDER_CATALOG) as Capability[]) {
    const found = PROVIDER_CATALOG[cap].find((p) => p.id === providerId);
    if (found) {
      targetDef = found;
      break;
    }
  }
  if (!targetDef) {
    throw new ProviderFailure('Unknown provider ID.', 'bad_request', 400);
  }

  const secret = resolveProviderSecret(uid, targetDef.envKeyName);
  if (!secret) {
    throw new ProviderFailure('No API key configured for this provider.', 'invalid_key', 401);
  }

  try {
    if (targetDef.isBuiltInGemini) {
      await geminiAi.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: 'Reply with OK',
      });
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Google Gemini API verified live.' };
    }

    if (targetDef.id.startsWith('openai-')) {
      const res = await fetchWithTimeout('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'OpenAI API key verified.' };
    }

    if (targetDef.id.startsWith('anthropic-')) {
      const res = await fetchWithTimeout('https://api.anthropic.com/v1/models', {
        headers: {
          'x-api-key': secret,
          'anthropic-version': '2023-06-01',
        },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Anthropic API key verified.' };
    }

    if (targetDef.id.startsWith('groq-')) {
      const res = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Groq API key verified.' };
    }

    if (targetDef.id.startsWith('openrouter-')) {
      const res = await fetchWithTimeout('https://openrouter.ai/api/v1/models', {
        headers: { Authorization: `Bearer ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'OpenRouter API key verified.' };
    }

    if (targetDef.id.startsWith('replicate-')) {
      const res = await fetchWithTimeout('https://api.replicate.com/v1/account', {
        headers: { Authorization: `Bearer ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Replicate API token verified.' };
    }

    if (targetDef.id.startsWith('stability-')) {
      const res = await fetchWithTimeout('https://api.stability.ai/v1/user/account', {
        headers: { Authorization: `Bearer ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Stability AI key verified.' };
    }

    if (targetDef.id.startsWith('elevenlabs-')) {
      const res = await fetchWithTimeout('https://api.elevenlabs.io/v1/user', {
        headers: { 'xi-api-key': secret },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'ElevenLabs API key verified.' };
    }

    if (targetDef.id.startsWith('deepgram-')) {
      const res = await fetchWithTimeout('https://api.deepgram.com/v1/projects', {
        headers: { Authorization: `Token ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Deepgram API key verified.' };
    }

    if (targetDef.id === 'tavily-search') {
      const res = await fetchWithTimeout('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: secret, query: 'ping', max_results: 1 }),
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Tavily API key verified.' };
    }

    if (targetDef.id === 'brave-search') {
      const res = await fetchWithTimeout('https://api.search.brave.com/res/v1/web/search?q=ping&count=1', {
        headers: { 'X-Subscription-Token': secret },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Brave Search API key verified.' };
    }

    if (targetDef.id === 'serper-search') {
      const res = await fetchWithTimeout('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': secret },
        body: JSON.stringify({ q: 'ping', num: 1 }),
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Serper API key verified.' };
    }

    if (targetDef.id === 'perplexity-search') {
      const res = await fetchWithTimeout('https://api.perplexity.ai/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify({
          model: 'sonar',
          messages: [{ role: 'user', content: 'ok' }],
          max_tokens: 1,
        }),
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Perplexity API key verified.' };
    }

    if (targetDef.id.startsWith('fal-')) {
      const res = await fetchWithTimeout('https://queue.fal.run/fal-ai/flux/dev/requests/0/status', {
        headers: { Authorization: `Key ${secret}` },
      }, 15_000);
      if (res.status === 401 || res.status === 403) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'FAL AI credentials verified.' };
    }

    if (targetDef.id === 'runway-video') {
      const res = await fetchWithTimeout('https://api.dev.runwayml.com/v1/organization', {
        headers: { Authorization: `Bearer ${secret}`, 'X-Runway-Version': '2024-11-06' },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Runway API key verified.' };
    }

    if (targetDef.id === 'luma-video') {
      const res = await fetchWithTimeout('https://api.lumalabs.ai/dream-machine/v1/generations?limit=1', {
        headers: { Authorization: `Bearer ${secret}` },
      }, 15_000);
      if (!res.ok) await throwHttpFailure(res, targetDef.name);
      recordSuccess(uid, targetDef.id);
      return { ok: true, detail: 'Luma Dream Machine key verified.' };
    }

    throw new ProviderFailure('Unsupported provider verification.', 'bad_request', 400);
  } catch (err) {
    const failure = classifyError(err);
    recordFailure(uid, targetDef.id, failure);
    throw failure;
  }
}
