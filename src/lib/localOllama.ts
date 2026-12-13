import type { LocalModelSummary } from '../stores/useAppStore.ts';
import type { ComposerAttachment } from '../components/Composer.tsx';

export interface BrowserOllamaStatus {
  connected: boolean;
  isGateway: boolean;
  endpointUrl: string;
  version?: string;
  models: LocalModelSummary[];
  runningModels: Array<{ name: string; sizeVram: number; size: number }>;
  hostResources?: { freeMemMb: number; totalMemMb: number; cpus: number; platform: string };
  error?: string;
}

export interface OfflineMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string;
  createdAt: number;
  attachmentNames?: string[];
}

export interface OfflineConversation {
  id: string;
  title: string;
  model: string;
  updatedAt: number;
  messages: OfflineMessage[];
}

const OFFLINE_HISTORY_KEY = 'firdavs_offline_conversations_v1';

export function loadOfflineConversations(): OfflineConversation[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OfflineConversation[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineConversations(list: OfflineConversation[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(OFFLINE_HISTORY_KEY, JSON.stringify(list.slice(0, 40)));
  } catch {
    // ignore storage errors
  }
}

function buildAuthHeaders(bearerToken?: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (bearerToken && bearerToken.trim()) {
    h.Authorization = `Bearer ${bearerToken.trim()}`;
  }
  return h;
}

export async function probeBrowserLocalOllama(
  baseUrl: string,
  bearerToken?: string,
): Promise<BrowserOllamaStatus> {
  const cleanUrl = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanUrl) {
    return { connected: false, isGateway: false, endpointUrl: cleanUrl, models: [], runningModels: [], error: 'No local endpoint URL specified.' };
  }

  let isGateway = false;
  let hostResources: BrowserOllamaStatus['hostResources'];

  try {
    const healthRes = await fetch(`${cleanUrl}/health`, {
      method: 'GET',
      headers: buildAuthHeaders(bearerToken),
      signal: AbortSignal.timeout(3500),
    }).catch(() => null);

    if (healthRes && (healthRes.status === 401 || healthRes.status === 403)) {
      return {
        connected: false,
        isGateway: true,
        endpointUrl: cleanUrl,
        models: [],
        runningModels: [],
        error: 'Local gateway rejected Bearer token (401/403).',
      };
    }
    if (healthRes && healthRes.ok) {
      const hJson = (await healthRes.json().catch(() => ({}))) as {
        gateway?: boolean;
        resources?: BrowserOllamaStatus['hostResources'];
      };
      if (hJson.gateway) {
        isGateway = true;
        hostResources = hJson.resources;
      }
    }

    const tagsRes = await fetch(`${cleanUrl}/api/tags`, {
      method: 'GET',
      headers: buildAuthHeaders(bearerToken),
      signal: AbortSignal.timeout(5000),
    });
    if (!tagsRes.ok) {
      return {
        connected: false,
        isGateway,
        endpointUrl: cleanUrl,
        models: [],
        runningModels: [],
        error: `Local endpoint returned HTTP ${tagsRes.status}`,
      };
    }

    const tags = (await tagsRes.json()) as {
      models?: Array<{
        name?: string;
        size?: number;
        details?: { family?: string; parameter_size?: string; quantization_level?: string };
      }>;
    };

    const models: LocalModelSummary[] = (tags.models || []).map((m) => {
      const name = String(m.name || '');
      const lower = name.toLowerCase();
      return {
        name,
        size: Number(m.size || 0),
        family: m.details?.family,
        parameterSize: m.details?.parameter_size,
        quantization: m.details?.quantization_level,
        supportsVision:
          lower.includes('vision') ||
          lower.includes('llava') ||
          lower.includes('minicpm-v') ||
          lower.includes('moondream') ||
          lower.includes('gemma3'),
      };
    });

    let runningModels: BrowserOllamaStatus['runningModels'] = [];
    let version: string | undefined;

    const [psRes, verRes] = await Promise.all([
      fetch(`${cleanUrl}/api/ps`, { headers: buildAuthHeaders(bearerToken), signal: AbortSignal.timeout(3000) }).catch(() => null),
      fetch(`${cleanUrl}/api/version`, { headers: buildAuthHeaders(bearerToken), signal: AbortSignal.timeout(3000) }).catch(() => null),
    ]);
    if (psRes && psRes.ok) {
      const psJson = (await psRes.json().catch(() => ({}))) as {
        models?: Array<{ name?: string; size_vram?: number; size?: number }>;
      };
      runningModels = (psJson.models || []).map((rm) => ({
        name: String(rm.name || ''),
        sizeVram: Number(rm.size_vram || 0),
        size: Number(rm.size || 0),
      }));
    }
    if (verRes && verRes.ok) {
      const vJson = (await verRes.json().catch(() => ({}))) as { version?: string };
      version = vJson.version;
    }

    return {
      connected: true,
      isGateway,
      endpointUrl: cleanUrl,
      version,
      models,
      runningModels,
      hostResources,
    };
  } catch (err) {
    return {
      connected: false,
      isGateway,
      endpointUrl: cleanUrl,
      models: [],
      runningModels: [],
      error: err instanceof Error ? err.message : 'Unable to reach local gateway or Ollama on 127.0.0.1.',
    };
  }
}

export async function streamBrowserLocalChat(params: {
  baseUrl: string;
  bearerToken?: string;
  model: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  systemInstruction?: string;
  attachments?: ComposerAttachment[];
  signal?: AbortSignal;
  onToken: (chunk: string) => void;
}): Promise<{ model: string }> {
  const cleanUrl = params.baseUrl.trim().replace(/\/+$/, '');
  const cleanModel = params.model.replace(/^ollama:/i, '').trim();
  const payloadMsgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string; images?: string[] }> = [];

  if (params.systemInstruction) {
    payloadMsgs.push({ role: 'system', content: params.systemInstruction });
  }

  const textDocs: string[] = [];
  const images: string[] = [];
  for (const att of params.attachments || []) {
    if (att.textContent) {
      textDocs.push(`[Attached file: ${att.name}]\n${att.textContent.slice(0, 24_000)}`);
    } else if (att.base64Data && att.mimeType.startsWith('image/')) {
      images.push(att.base64Data);
    } else {
      textDocs.push(`[Attached binary file: ${att.name} — binary PDF/audio parsing requires online mode.]`);
    }
  }

  params.messages.forEach((m, idx) => {
    const isLastUser = idx === params.messages.length - 1 && m.role === 'user';
    payloadMsgs.push({
      role: m.role,
      content: isLastUser && textDocs.length > 0 ? `${textDocs.join('\n\n')}\n\n${m.content}` : m.content,
      ...(isLastUser && images.length > 0 ? { images } : {}),
    });
  });

  const res = await fetch(`${cleanUrl}/api/chat`, {
    method: 'POST',
    headers: buildAuthHeaders(params.bearerToken),
    body: JSON.stringify({
      model: cleanModel,
      messages: payloadMsgs,
      stream: true,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Local Ollama error (${res.status}): ${txt.slice(0, 200)}`);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Local Ollama stream unavailable.');

  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = JSON.parse(trimmed) as { message?: { content?: string }; error?: string };
      if (parsed.error) throw new Error(parsed.error);
      if (parsed.message?.content) params.onToken(parsed.message.content);
    }
  }

  return { model: cleanModel };
}
