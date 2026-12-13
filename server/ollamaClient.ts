import { resolveOllamaConnection, validateOllamaEndpoint } from './ecosystemStore.ts';

export interface OllamaModelInfo {
  name: string;
  size: number;
  modifiedAt: string;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  supportsVision?: boolean;
}

export interface OllamaRunningModel {
  name: string;
  sizeVram: number;
  size: number;
  expiresAt?: string;
}

export interface OllamaStatusResult {
  connected: boolean;
  isGateway: boolean;
  endpointUrl: string;
  version?: string;
  models: OllamaModelInfo[];
  runningModels: OllamaRunningModel[];
  hostResources?: {
    freeMemMb: number;
    totalMemMb: number;
    cpus: number;
    platform: string;
  };
  error?: string;
  diagnostic?: string;
}

export function validateOllamaModelName(name: string): string {
  const clean = name.trim();
  if (!/^[a-zA-Z0-9._:/-]{1,120}$/.test(clean) || clean.includes('..')) {
    throw new Error('Invalid Ollama model identifier.');
  }
  return clean;
}

function buildHeaders(gatewaySecret: string | null, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  if (gatewaySecret) {
    headers.Authorization = `Bearer ${gatewaySecret}`;
  }
  return headers;
}

async function ollamaFetch(
  pathName: string,
  init: RequestInit = {},
  timeoutMsOverride?: number,
): Promise<Response> {
  const conn = resolveOllamaConnection();
  const base = validateOllamaEndpoint(conn.endpointUrl);
  const timeoutMs = timeoutMsOverride ?? conn.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const combinedSignal = init.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal;

  try {
    return await fetch(`${base}${pathName}`, {
      ...init,
      headers: buildHeaders(conn.gatewaySecret, (init.headers as Record<string, string>) || {}),
      signal: combinedSignal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Timed out connecting to the local Ollama runtime.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkOllamaStatus(): Promise<OllamaStatusResult> {
  const conn = resolveOllamaConnection();
  let safeEndpoint = conn.endpointUrl;
  try {
    safeEndpoint = validateOllamaEndpoint(conn.endpointUrl);
  } catch (err) {
    return {
      connected: false,
      isGateway: false,
      endpointUrl: conn.endpointUrl,
      models: [],
      runningModels: [],
      error: err instanceof Error ? err.message : 'Invalid Ollama endpoint.',
      diagnostic: 'Configure a valid http://127.0.0.1:11434 local URL or authenticated HTTPS gateway URL.',
    };
  }

  try {
    let isGateway = false;
    let hostResources: OllamaStatusResult['hostResources'];

    // Probe optional authenticated gateway health endpoint first
    try {
      const gwRes = await ollamaFetch('/health', { method: 'GET' }, 4_500);
      if (gwRes.status === 401 || gwRes.status === 403) {
        return {
          connected: false,
          isGateway: true,
          endpointUrl: safeEndpoint,
          models: [],
          runningModels: [],
          error: 'Local AI Gateway rejected authentication token (HTTP 401/403).',
          diagnostic: 'Update the Gateway Bearer Token in Offline AI settings to match your Windows gateway.',
        };
      }
      if (gwRes.ok) {
        const gwJson = (await gwRes.json().catch(() => ({}))) as {
          gateway?: boolean;
          resources?: OllamaStatusResult['hostResources'];
        };
        if (gwJson.gateway) {
          isGateway = true;
          hostResources = gwJson.resources;
        }
      }
    } catch {
      // Ignore if endpoint is direct Ollama (no /health route)
    }

    const tagsRes = await ollamaFetch('/api/tags', { method: 'GET' }, 7_000);
    if (tagsRes.status === 401 || tagsRes.status === 403) {
      return {
        connected: false,
        isGateway: true,
        endpointUrl: safeEndpoint,
        models: [],
        runningModels: [],
        error: 'Gateway authentication failed (HTTP 401/403).',
        diagnostic: 'Check your Gateway Bearer Token in Offline AI configuration.',
      };
    }
    if (!tagsRes.ok) {
      throw new Error(`Ollama returned HTTP ${tagsRes.status}`);
    }

    const tagsJson = (await tagsRes.json()) as {
      models?: Array<{
        name?: string;
        size?: number;
        modified_at?: string;
        details?: { family?: string; parameter_size?: string; quantization_level?: string };
      }>;
    };

    const models: OllamaModelInfo[] = (tagsJson.models || []).map((m) => {
      const name = String(m.name || '');
      const lower = name.toLowerCase();
      return {
        name,
        size: Number(m.size || 0),
        modifiedAt: String(m.modified_at || ''),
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

    const [psRes, verRes] = await Promise.all([
      ollamaFetch('/api/ps', { method: 'GET' }, 4_500).catch(() => null),
      ollamaFetch('/api/version', { method: 'GET' }, 4_500).catch(() => null),
    ]);

    let runningModels: OllamaRunningModel[] = [];
    if (psRes && psRes.ok) {
      const psJson = (await psRes.json().catch(() => ({}))) as {
        models?: Array<{ name?: string; size_vram?: number; size?: number; expires_at?: string }>;
      };
      runningModels = (psJson.models || []).map((rm) => ({
        name: String(rm.name || ''),
        sizeVram: Number(rm.size_vram || 0),
        size: Number(rm.size || 0),
        expiresAt: rm.expires_at,
      }));
    }

    let version: string | undefined;
    if (verRes && verRes.ok) {
      const verJson = (await verRes.json().catch(() => ({}))) as { version?: string };
      version = verJson.version;
    }

    return {
      connected: true,
      isGateway,
      endpointUrl: safeEndpoint,
      version,
      models,
      runningModels,
      hostResources,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to reach Ollama.';
    const isLoopback =
      safeEndpoint.includes('127.0.0.1') || safeEndpoint.includes('localhost');
    return {
      connected: false,
      isGateway: false,
      endpointUrl: safeEndpoint,
      models: [],
      runningModels: [],
      error: msg,
      diagnostic: isLoopback
        ? 'The backend server cannot reach 127.0.0.1 on your personal laptop when hosted in the cloud. Run the Local AI Gateway on Windows with an authenticated HTTPS tunnel (Cloudflare Tunnel / ngrok) and enter its URL above, or use local browser mode when offline on your laptop.'
        : 'Verify that your Local AI Gateway and Ollama are running on Windows and the HTTPS tunnel URL and Gateway Token are active.',
    };
  }
}

export async function inspectOllamaModel(modelName: string): Promise<Record<string, unknown>> {
  const valid = validateOllamaModelName(modelName);
  const res = await ollamaFetch(
    '/api/show',
    {
      method: 'POST',
      body: JSON.stringify({ model: valid }),
    },
    10_000,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to inspect model (${res.status}): ${text.slice(0, 200)}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

export async function deleteOllamaModel(modelName: string): Promise<void> {
  const valid = validateOllamaModelName(modelName);
  const res = await ollamaFetch(
    '/api/delete',
    {
      method: 'DELETE',
      body: JSON.stringify({ model: valid }),
    },
    15_000,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to delete model (${res.status}): ${text.slice(0, 200)}`);
  }
}

export async function streamOllamaPull(
  modelName: string,
  onProgress: (ev: { status: string; total?: number; completed?: number; digest?: string }) => void,
  signal?: AbortSignal,
): Promise<void> {
  const valid = validateOllamaModelName(modelName);
  const res = await ollamaFetch(
    '/api/pull',
    {
      method: 'POST',
      body: JSON.stringify({ model: valid, stream: true }),
      signal,
    },
    600_000,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ollama pull failed (${res.status}): ${text.slice(0, 250)}`);
  }

  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new Error('Model download cancelled.');
    }
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = JSON.parse(trimmed) as {
        status?: string;
        total?: number;
        completed?: number;
        digest?: string;
        error?: string;
      };
      if (parsed.error) throw new Error(parsed.error);
      onProgress({
        status: parsed.status || 'downloading',
        total: parsed.total,
        completed: parsed.completed,
        digest: parsed.digest,
      });
    }
  }
}

export async function streamOllamaChat(params: {
  model?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  systemInstruction?: string;
  attachments?: Array<{ name: string; mimeType: string; base64Data?: string; textContent?: string }>;
  signal?: AbortSignal;
  onToken: (text: string) => void;
}): Promise<{ model: string; tokensIn: number; tokensOut: number }> {
  const conn = resolveOllamaConnection();
  let modelName = (params.model || conn.activeLocalModel || '').replace(/^ollama:/i, '').trim();

  if (!modelName) {
    const status = await checkOllamaStatus();
    if (!status.connected) {
      throw new Error(status.error || 'Local Ollama engine is not connected.');
    }
    if (status.models.length === 0) {
      throw new Error('Ollama is connected, but no local models are installed yet. Pull a model in Offline AI first.');
    }
    modelName = status.models[0].name;
  }

  const validModel = validateOllamaModelName(modelName);
  const ollamaMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string; images?: string[] }> = [];

  if (params.systemInstruction) {
    ollamaMessages.push({ role: 'system', content: params.systemInstruction });
  }

  const extraTextDocs: string[] = [];
  const imagePayloads: string[] = [];
  for (const att of params.attachments || []) {
    if (att.textContent) {
      extraTextDocs.push(`[Attached file: ${att.name}]\n${att.textContent.slice(0, 24_000)}`);
    } else if (att.base64Data && att.mimeType.startsWith('image/')) {
      imagePayloads.push(att.base64Data);
    } else if (att.mimeType === 'application/pdf') {
      extraTextDocs.push(
        `[Attached PDF: ${att.name} — Note: Binary PDF vision requires an online multimodal model or plain text extraction.]`,
      );
    }
  }

  params.messages.forEach((m, idx) => {
    const isLastUser = idx === params.messages.length - 1 && m.role === 'user';
    const content =
      isLastUser && extraTextDocs.length > 0
        ? `${extraTextDocs.join('\n\n')}\n\n${m.content}`
        : m.content;
    ollamaMessages.push({
      role: m.role,
      content,
      ...(isLastUser && imagePayloads.length > 0 ? { images: imagePayloads } : {}),
    });
  });

  const res = await ollamaFetch(
    '/api/chat',
    {
      method: 'POST',
      body: JSON.stringify({
        model: validModel,
        messages: ollamaMessages,
        stream: true,
      }),
      signal: params.signal,
    },
    conn.timeoutMs,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Ollama error (${res.status}): ${errText.slice(0, 250)}`);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Ollama stream unavailable.');
  const decoder = new TextDecoder();
  let buffer = '';
  let tokensIn = 0;
  let tokensOut = 0;
  let totalChars = 0;

  while (true) {
    if (params.signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new Error('Request cancelled by user.');
    }
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const chunk = JSON.parse(trimmed) as {
        message?: { content?: string };
        done?: boolean;
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      };
      if (chunk.error) throw new Error(chunk.error);
      if (chunk.message?.content) {
        totalChars += chunk.message.content.length;
        params.onToken(chunk.message.content);
      }
      if (chunk.done) {
        tokensIn = chunk.prompt_eval_count || Math.max(1, Math.round(totalChars / 4));
        tokensOut = chunk.eval_count || Math.max(1, Math.round(totalChars / 4));
      }
    }
  }

  return {
    model: validModel,
    tokensIn: tokensIn || 1,
    tokensOut: tokensOut || Math.max(1, Math.round(totalChars / 4)),
  };
}
