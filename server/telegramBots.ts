import crypto from 'crypto';
import { HEADER_CHAT_MODELS, PROVIDER_CATALOG, type Capability } from '../src/shared/catalog.ts';
import {
  appendTelegramChatHistory,
  clearTelegramChatHistory,
  getEcosystemState,
  getGlobalProviderOverrides,
  getRoutingMode,
  getTelegramChatHistory,
  resolveBotToken,
  saveGlobalProviderOverrides,
  setRoutingMode,
  updateBotConfig,
  updateOllamaSettings,
  type BotId,
  type RoutingMode,
} from './ecosystemStore.ts';
import {
  generateImageWithRouter,
  generateVideoWithRouter,
  getAllProvidersSummary,
  getTelemetryTotals,
  searchWithRouter,
  streamChatWithRouter,
  sttWithRouter,
  ttsWithRouter,
  type AttachmentInput,
  type ChatStreamMeta,
} from './aiRouter.ts';
import { checkOllamaStatus } from './ollamaClient.ts';

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
}

interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
  width: number;
  height: number;
}

interface TelegramDocument {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

interface TelegramVoiceOrAudio {
  file_id: string;
  mime_type?: string;
  file_size?: number;
  duration?: number;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  voice?: TelegramVoiceOrAudio;
  audio?: TelegramVoiceOrAudio;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface PendingConfirmation {
  token: string;
  ownerTelegramId: number;
  summary: string;
  expiresAt: number;
  execute: () => Promise<string>;
}

const pendingConfirmations = new Map<string, PendingConfirmation>();
const pollingControllers: Record<BotId, AbortController | null> = {
  assistant: null,
  control: null,
};
const pollingRunning: Record<BotId, boolean> = {
  assistant: false,
  control: false,
};
const pollingOffsets: Record<BotId, number> = {
  assistant: 0,
  control: 0,
};

let getActiveVideoJobsCountFn: () => number = () => 0;

export function registerBotRuntimeHooks(hooks: { getActiveVideoJobsCount: () => number }): void {
  getActiveVideoJobsCountFn = hooks.getActiveVideoJobsCount;
}

export function getPollingStatus(): Record<BotId, boolean> {
  return {
    assistant: pollingRunning.assistant,
    control: pollingRunning.control,
  };
}

function getEffectiveUid(): string {
  return getEcosystemState().ownerUid || process.env.DEFAULT_OWNER_UID?.trim() || 'system-owner';
}

export function verifyWebhookSecretHeader(botId: BotId, providedHeader: string | undefined): boolean {
  const expected = getEcosystemState().bots[botId].webhookSecret;
  if (!expected || !providedHeader) return false;
  const h1 = crypto.createHash('sha256').update(expected).digest();
  const h2 = crypto.createHash('sha256').update(providedHeader).digest();
  return crypto.timingSafeEqual(h1, h2);
}

async function tgCall<T = unknown>(
  token: string,
  method: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<{ ok: boolean; result?: T; description?: string; error_code?: number }> {
  const timeoutSignal = AbortSignal.timeout(method === 'getUpdates' ? 35_000 : 20_000);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: combined,
  });
  return (await res.json()) as { ok: boolean; result?: T; description?: string; error_code?: number };
}

async function tgSendMultipart(
  token: string,
  method: string,
  fields: Record<string, string | number>,
  fileField: string,
  buffer: Buffer,
  filename: string,
  mimeType: string,
): Promise<void> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  form.append(fileField, new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Telegram ${method} failed (${res.status}): ${txt.slice(0, 180)}`);
  }
}

async function sendText(
  token: string,
  chatId: number,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const clean = text.trim() || '(empty response)';
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += 3900) {
    chunks.push(clean.slice(i, i + 3900));
  }
  for (const chunk of chunks) {
    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text: chunk,
      ...extra,
    });
  }
}

async function downloadTelegramFile(
  token: string,
  fileId: string,
): Promise<{ buffer: Buffer; filePath: string }> {
  const info = await tgCall<{ file_path?: string; file_size?: number }>(token, 'getFile', {
    file_id: fileId,
  });
  if (!info.ok || !info.result?.file_path) {
    throw new Error(info.description || 'Could not inspect Telegram attachment.');
  }
  if (info.result.file_size && info.result.file_size > 8 * 1024 * 1024) {
    throw new Error('File exceeds the 8 MB limit for Telegram bot analysis.');
  }
  const res = await fetch(
    `https://api.telegram.org/file/bot${token}/${info.result.file_path}`,
    { signal: AbortSignal.timeout(30_000) },
  );
  if (!res.ok) {
    throw new Error(`Failed to download Telegram file (${res.status}).`);
  }
  return {
    buffer: Buffer.from(await res.arrayBuffer()),
    filePath: info.result.file_path,
  };
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function formatBytesGb(bytes: number): string {
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// ---------- BOT 1: FIRDAVS AI ASSISTANT ----------

async function handleAssistantMessage(token: string, msg: TelegramMessage): Promise<void> {
  const fromId = msg.from?.id;
  const chatId = msg.chat.id;
  if (!fromId) return;

  const state = getEcosystemState();
  const botCfg = state.bots.assistant;
  if (botCfg.allowedUserIds.length === 0 || !botCfg.allowedUserIds.includes(fromId)) {
    await sendText(
      token,
      chatId,
      `Access denied for Telegram user ID ${fromId}.\nAdd your ID (${fromId}) to Bot 1's Allowed User IDs in Firdavs AI -> Telegram Bots.`,
    );
    return;
  }

  const uid = getEffectiveUid();
  const rawText = (msg.text || msg.caption || '').trim();
  const historyKey = `assistant:${chatId}`;

  try {
    // Handle slash commands first
    if (rawText.startsWith('/')) {
      const [cmdRaw, ...restParts] = rawText.split(/\s+/);
      const cmd = cmdRaw.split('@')[0].toLowerCase();
      const arg = restParts.join(' ').trim();

      if (cmd === '/start' || cmd === '/help') {
        const mode = getRoutingMode();
        await sendText(
          token,
          chatId,
          [
            'Firdavs AI Assistant Bot is active.',
            `Routing Mode: ${mode.toUpperCase()} | Model: ${botCfg.activeModel}`,
            '',
            'Commands:',
            '/new or /clear — Clear conversation memory',
            '/model [name] — View or switch AI model (e.g. /model ollama:llama3.2)',
            '/image <prompt> — Generate an image',
            '/video <prompt> — Generate a short video clip',
            '/code <task> — Coding assistance',
            '/search <query> — Live web research with sources',
            '/tts <text> — Convert text to speech audio',
            '',
            'You can also send normal messages, photos (image analysis), documents (file analysis), or voice/audio notes (transcription + reply).',
          ].join('\n'),
        );
        return;
      }

      if (cmd === '/new' || cmd === '/clear') {
        clearTelegramChatHistory(historyKey);
        await sendText(token, chatId, 'Conversation history cleared.');
        return;
      }

      if (cmd === '/model') {
        if (!arg) {
          const ollama = await checkOllamaStatus().catch(() => null);
          const localList =
            ollama?.connected && ollama.models.length > 0
              ? ollama.models.map((m) => `- ollama:${m.name}`).join('\n')
              : '(Local Ollama disconnected or no models)';
          await sendText(
            token,
            chatId,
            [
              `Current Bot 1 model: ${botCfg.activeModel}`,
              '',
              'Cloud models:',
              ...HEADER_CHAT_MODELS.map((m) => `- ${m}`),
              '',
              'Local Ollama models:',
              localList,
              '',
              'Switch with: /model <model name>',
            ].join('\n'),
          );
          return;
        }
        updateBotConfig('assistant', { activeModel: arg });
        await sendText(token, chatId, `Assistant model updated to: ${arg}`);
        return;
      }

      if (cmd === '/image') {
        if (!arg) {
          await sendText(token, chatId, 'Usage: /image <description>');
          return;
        }
        await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'upload_photo' });
        const img = await generateImageWithRouter({
          uid,
          prompt: arg,
          aspectRatio: '1:1',
          style: 'Photoreal',
        });
        await tgSendMultipart(
          token,
          'sendPhoto',
          { chat_id: chatId, caption: `${img.provider} · ${img.model}` },
          'photo',
          img.buffer,
          'firdavs-image.png',
          img.mimeType,
        );
        return;
      }

      if (cmd === '/video') {
        if (!arg) {
          await sendText(token, chatId, 'Usage: /video <scene prompt>');
          return;
        }
        await sendText(token, chatId, 'Generating video via Firdavs AI router. This may take 30-90 seconds...');
        await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'upload_video' });
        const vid = await generateVideoWithRouter({
          uid,
          prompt: arg,
          duration: '5s',
          aspectRatio: '16:9',
        });
        await tgSendMultipart(
          token,
          'sendVideo',
          { chat_id: chatId, caption: `${vid.provider} · ${vid.model}` },
          'video',
          vid.buffer,
          'firdavs-video.mp4',
          vid.mimeType,
        );
        return;
      }

      if (cmd === '/search') {
        if (!arg) {
          await sendText(token, chatId, 'Usage: /search <question>');
          return;
        }
        await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
        const res = await searchWithRouter({
          uid,
          query: arg,
          mode: 'quick',
        });
        const sources = res.citations
          .slice(0, 6)
          .map((c, idx) => `${idx + 1}. ${c.title}: ${c.url}`)
          .join('\n');
        await sendText(
          token,
          chatId,
          `${res.summary}\n\n${sources ? `Sources (${res.provider}):\n${sources}` : `Provider: ${res.provider}`}`,
        );
        return;
      }

      if (cmd === '/tts') {
        if (!arg) {
          await sendText(token, chatId, 'Usage: /tts <text to speak>');
          return;
        }
        await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'upload_voice' });
        const audio = await ttsWithRouter({
          uid,
          text: arg.slice(0, 2000),
          voice: 'Aziza',
          speed: '1×',
        });
        const ext = audio.mimeType.includes('wav') ? 'wav' : 'mp3';
        await tgSendMultipart(
          token,
          'sendAudio',
          { chat_id: chatId, caption: `${audio.provider} · ${audio.model}` },
          'audio',
          audio.buffer,
          `firdavs-speech.${ext}`,
          audio.mimeType,
        );
        return;
      }

      if (cmd === '/code') {
        if (!arg) {
          await sendText(token, chatId, 'Usage: /code <coding question or task>');
          return;
        }
        await runAssistantChat({
          token,
          chatId,
          uid,
          capability: 'coding',
          userPrompt: arg,
          activeModel: botCfg.activeModel,
          historyKey,
        });
        return;
      }
    }

    // Handle Audio / Voice transcription
    if (msg.voice || msg.audio) {
      const media = msg.voice || msg.audio!;
      await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
      const file = await downloadTelegramFile(token, media.file_id);
      const mimeType = media.mime_type || 'audio/ogg';
      const stt = await sttWithRouter({
        uid,
        audioBase64: file.buffer.toString('base64'),
        mimeType,
      });
      await sendText(
        token,
        chatId,
        `Transcript (${stt.provider}):\n"${stt.transcript}"`,
      );
      if (stt.transcript.trim()) {
        await runAssistantChat({
          token,
          chatId,
          uid,
          capability: 'chat',
          userPrompt: stt.transcript,
          activeModel: botCfg.activeModel,
          historyKey,
        });
      }
      return;
    }

    // Handle Photos or Documents + standard text messages
    const attachments: AttachmentInput[] = [];
    let promptText = rawText;

    if (msg.photo && msg.photo.length > 0) {
      const largest = msg.photo[msg.photo.length - 1];
      const downloaded = await downloadTelegramFile(token, largest.file_id);
      attachments.push({
        name: 'telegram-photo.jpg',
        mimeType: 'image/jpeg',
        base64Data: downloaded.buffer.toString('base64'),
      });
      if (!promptText) {
        promptText = 'Analyze this image thoroughly and describe what you see.';
      }
    }

    if (msg.document) {
      const downloaded = await downloadTelegramFile(token, msg.document.file_id);
      const mime = msg.document.mime_type || 'application/octet-stream';
      const name = msg.document.file_name || 'document';
      const isTextLike =
        mime.startsWith('text/') ||
        mime.includes('json') ||
        mime.includes('xml') ||
        mime.includes('javascript') ||
        /\.(txt|md|json|ts|tsx|js|jsx|py|csv|yaml|yml|log|html|css|sql)$/i.test(name);

      if (isTextLike) {
        attachments.push({
          name,
          mimeType: 'text/plain',
          textContent: downloaded.buffer.toString('utf8').slice(0, 30_000),
        });
      } else {
        attachments.push({
          name,
          mimeType: mime,
          base64Data: downloaded.buffer.toString('base64'),
        });
      }
      if (!promptText) {
        promptText = `Analyze the attached file "${name}" and summarize its contents.`;
      }
    }

    if (!promptText) return;

    await runAssistantChat({
      token,
      chatId,
      uid,
      capability: 'chat',
      userPrompt: promptText,
      activeModel: botCfg.activeModel,
      historyKey,
      attachments,
    });
  } catch (err) {
    const msgErr = err instanceof Error ? err.message : 'Assistant request failed.';
    await sendText(token, chatId, `Error: ${msgErr}`).catch(() => {});
  }
}

async function runAssistantChat(params: {
  token: string;
  chatId: number;
  uid: string;
  capability: 'chat' | 'coding';
  userPrompt: string;
  activeModel: string;
  historyKey: string;
  attachments?: AttachmentInput[];
}): Promise<void> {
  await tgCall(params.token, 'sendChatAction', { chat_id: params.chatId, action: 'typing' });
  const prior = getTelegramChatHistory(params.historyKey);
  const messages = [...prior, { role: 'user' as const, content: params.userPrompt }];

  let reply = '';
  let metaInfo: ChatStreamMeta | null = null;
  const result = await streamChatWithRouter({
    uid: params.uid,
    capability: params.capability,
    messages,
    attachments: params.attachments,
    requestedModel: params.activeModel,
    allowLocalFallback: true,
    systemInstruction:
      params.capability === 'coding'
        ? 'You are Firdavs AI Assistant operating in Telegram coding mode. Give accurate, production-ready code and clear concise explanations.'
        : 'You are Firdavs AI Assistant operating via Telegram. Respond clearly, helpfully, and concisely.',
    onMeta: (m) => {
      metaInfo = m;
    },
    onToken: (chunk) => {
      reply += chunk;
    },
  });

  if (!params.attachments || params.attachments.length === 0) {
    appendTelegramChatHistory(params.historyKey, [
      { role: 'user', content: params.userPrompt },
      { role: 'assistant', content: reply },
    ]);
  }

  const metaObj = metaInfo as ChatStreamMeta | null;
  const prefixLines: string[] = [];
  if (metaObj?.fallbackFrom) {
    prefixLines.push(
      `[Fallback Notice: ${metaObj.fallbackFrom} failed; answered locally via ${result.provider} · ${result.model}]`,
    );
  }
  if (metaObj?.capabilityNotice) {
    prefixLines.push(`[Capability Notice: ${metaObj.capabilityNotice}]`);
  }
  const footer = `\n\n— ${result.provider} · ${result.model}`;
  const fullMessage =
    (prefixLines.length > 0 ? `${prefixLines.join('\n')}\n\n` : '') + reply + footer;

  await sendText(params.token, params.chatId, fullMessage);
}

// ---------- BOT 2: FIRDAVS AI CONTROL (OWNER ONLY) ----------

function createPendingConfirmation(
  ownerTelegramId: number,
  summary: string,
  execute: () => Promise<string>,
): PendingConfirmation {
  // Prune expired confirmations
  const now = Date.now();
  for (const [k, v] of pendingConfirmations.entries()) {
    if (v.expiresAt < now) pendingConfirmations.delete(k);
  }

  const token = crypto.randomBytes(6).toString('hex');
  const entry: PendingConfirmation = {
    token,
    ownerTelegramId,
    summary,
    expiresAt: now + 60_000,
    execute,
  };
  pendingConfirmations.set(token, entry);
  return entry;
}

async function promptConfirmation(
  botToken: string,
  chatId: number,
  ownerId: number,
  summary: string,
  execute: () => Promise<string>,
): Promise<void> {
  const pending = createPendingConfirmation(ownerId, summary, execute);
  await tgCall(botToken, 'sendMessage', {
    chat_id: chatId,
    text: `Confirm Control Action:\n${summary}\n\nExpires in 60 seconds.`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Confirm', callback_data: `confirm:${pending.token}` },
          { text: 'Cancel', callback_data: `cancel:${pending.token}` },
        ],
      ],
    },
  });
}

async function handleControlCallback(token: string, cq: TelegramCallbackQuery): Promise<void> {
  const fromId = cq.from.id;
  const allowed = getEcosystemState().bots.control.allowedUserIds;
  if (allowed.length === 0 || !allowed.includes(fromId)) {
    await tgCall(token, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'Unauthorized user.',
      show_alert: true,
    });
    return;
  }

  const data = cq.data || '';
  const [action, confToken] = data.split(':');
  const pending = confToken ? pendingConfirmations.get(confToken) : undefined;
  const chatId = cq.message?.chat.id;

  if (!pending || pending.ownerTelegramId !== fromId || Date.now() > pending.expiresAt) {
    if (confToken) pendingConfirmations.delete(confToken);
    await tgCall(token, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'Confirmation expired or invalid.',
      show_alert: true,
    });
    return;
  }

  pendingConfirmations.delete(confToken);

  if (action === 'cancel') {
    await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Cancelled.' });
    if (chatId) await sendText(token, chatId, `Cancelled: ${pending.summary}`);
    return;
  }

  if (action === 'confirm') {
    await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Executing...' });
    try {
      const outcome = await pending.execute();
      if (chatId) await sendText(token, chatId, `Confirmed & Applied:\n${outcome}`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to execute action.';
      if (chatId) await sendText(token, chatId, `Error: ${errMsg}`);
    }
  }
}

async function handleControlMessage(token: string, msg: TelegramMessage): Promise<void> {
  const fromId = msg.from?.id;
  const chatId = msg.chat.id;
  if (!fromId) return;

  const state = getEcosystemState();
  const controlCfg = state.bots.control;
  if (controlCfg.allowedUserIds.length === 0 || !controlCfg.allowedUserIds.includes(fromId)) {
    await sendText(
      token,
      chatId,
      `Unauthorized. Firdavs AI Control Bot is strictly owner-only.\nYour Telegram User ID is ${fromId}. Add this ID in Firdavs AI -> Telegram Bots -> Control Bot if you are the owner.`,
    );
    return;
  }

  const uid = getEffectiveUid();
  const raw = (msg.text || '').trim();
  const [cmdRaw, ...rest] = raw.split(/\s+/);
  const cmd = (cmdRaw || '').split('@')[0].toLowerCase();
  const arg = rest.join(' ').trim();

  try {
    if (cmd === '/start' || cmd === '/help') {
      await sendText(
        token,
        chatId,
        [
          'Firdavs AI Control Bot (Owner Console)',
          '',
          '/status — System, routing mode, bots & Ollama overview',
          '/models — List cloud & local Ollama models',
          '/switch <model> — Switch active model (requires confirmation)',
          '/online — Switch router to Online mode (requires confirmation)',
          '/offline — Switch router to Offline Ollama mode (requires confirmation)',
          '/auto — Switch router to Automatic mode (requires confirmation)',
          '/usage — Request, error, and job telemetry summary',
          '/providers — List all providers with masked hints (keys never exposed)',
          '/api_status — Check configured / cooldown / invalid provider health',
          '/local_ai — Detailed Ollama status, models, VRAM & host memory',
          '/generate <chat|image|search> <prompt> — Run quick AI generation',
          '/settings — View or toggle routing/bot/provider settings',
        ].join('\n'),
      );
      return;
    }

    if (cmd === '/status') {
      const ollama = await checkOllamaStatus().catch(() => null);
      const totals = getTelemetryTotals(uid);
      const assistantToken = resolveBotToken('assistant');
      await sendText(
        token,
        chatId,
        [
          'Firdavs AI System Status',
          `Routing Mode: ${state.routingMode.toUpperCase()}`,
          `Auto-Fallback to Local: ${state.ollama.autoFallbackToLocal ? 'Enabled' : 'Disabled'}`,
          `Assistant Model: ${state.bots.assistant.activeModel}`,
          `Local Active Model: ${state.ollama.activeLocalModel || '(auto first installed)'}`,
          '',
          `Ollama Engine: ${ollama?.connected ? `Connected (${ollama.models.length} models)` : `Offline (${ollama?.error || 'unreachable'})`}`,
          `Bot 1 (Assistant): ${state.bots.assistant.enabled ? 'Enabled' : 'Disabled'} (${state.bots.assistant.mode}, token ${assistantToken.token ? 'configured' : 'missing'}, polling=${pollingRunning.assistant})`,
          `Bot 2 (Control): Enabled (${state.bots.control.mode}, polling=${pollingRunning.control})`,
          `Active Video Jobs: ${getActiveVideoJobsCountFn()}`,
          `Server Telemetry: ${totals.totalRequests} requests, ${totals.totalErrors} errors`,
        ].join('\n'),
      );
      return;
    }

    if (cmd === '/models') {
      const ollama = await checkOllamaStatus().catch(() => null);
      const localNames = ollama?.connected
        ? ollama.models.map((m) => `- ollama:${m.name} (${formatBytesGb(m.size)})`)
        : ['(Local Ollama not connected)'];
      await sendText(
        token,
        chatId,
        [
          `Current Assistant Model: ${state.bots.assistant.activeModel}`,
          `Current Local Default: ${state.ollama.activeLocalModel || '(first installed)'}`,
          '',
          'Cloud Models:',
          ...HEADER_CHAT_MODELS.map((m) => `- ${m}`),
          '',
          'Local Ollama Models:',
          ...localNames,
        ].join('\n'),
      );
      return;
    }

    if (cmd === '/switch') {
      if (!arg) {
        await sendText(token, chatId, 'Usage: /switch <model name or ollama:model>');
        return;
      }
      await promptConfirmation(
        token,
        chatId,
        fromId,
        `Switch active Assistant model to "${arg}"${arg.toLowerCase().startsWith('ollama:') ? ' and set default local Ollama model' : ''}?`,
        async () => {
          updateBotConfig('assistant', { activeModel: arg });
          if (arg.toLowerCase().startsWith('ollama:')) {
            updateOllamaSettings({ activeLocalModel: arg.replace(/^ollama:/i, '').trim() });
          }
          return `Active model switched to "${arg}".`;
        },
      );
      return;
    }

    if (cmd === '/online' || cmd === '/auto') {
      const targetMode: RoutingMode = cmd === '/online' ? 'online' : 'auto';
      await promptConfirmation(
        token,
        chatId,
        fromId,
        `Switch global AI routing mode to ${targetMode.toUpperCase()}?`,
        async () => {
          setRoutingMode(targetMode);
          return `Global routing mode is now ${targetMode.toUpperCase()}.`;
        },
      );
      return;
    }

    if (cmd === '/offline') {
      const ollama = await checkOllamaStatus().catch(() => null);
      const warn = !ollama?.connected
        ? '\nWARNING: Local Ollama is currently NOT reachable from the server!'
        : ollama.models.length === 0
          ? '\nWARNING: Local Ollama is connected but has 0 installed models!'
          : `\nLocal Ollama ready (${ollama.models.length} models installed).`;
      await promptConfirmation(
        token,
        chatId,
        fromId,
        `Switch global AI routing mode to OFFLINE (Ollama only)?${warn}`,
        async () => {
          setRoutingMode('offline');
          return 'Global routing mode is now OFFLINE (Local Ollama only). Cloud-only image/video/web search/TTS are paused.';
        },
      );
      return;
    }

    if (cmd === '/usage') {
      const totals = getTelemetryTotals(uid);
      const summary = getAllProvidersSummary(uid);
      const lines: string[] = [
        'Firdavs AI Runtime Usage',
        `Requests (this runtime): ${totals.totalRequests}`,
        `Errors (this runtime): ${totals.totalErrors}`,
        `Verified Providers: ${totals.verifiedCount}`,
        `In Cooldown: ${totals.cooldownCount}`,
        `Invalid Keys: ${totals.invalidKeyCount}`,
        `Active Video Jobs: ${getActiveVideoJobsCountFn()}`,
        '',
        'Top Active Providers:',
      ];
      for (const cap of Object.keys(summary) as Capability[]) {
        for (const p of summary[cap]) {
          if (p.requestCount > 0) {
            lines.push(`- ${cap}/${p.name}: ${p.requestCount} req, ${p.errorCount} err (${p.status})`);
          }
        }
      }
      await sendText(token, chatId, lines.join('\n'));
      return;
    }

    if (cmd === '/providers' || cmd === '/api_status') {
      const summary = getAllProvidersSummary(uid);
      const lines: string[] = [
        cmd === '/api_status' ? 'API & Provider Health (Keys Masked)' : 'Configured AI Providers (Keys Masked)',
      ];
      for (const cap of Object.keys(summary) as Capability[]) {
        lines.push(`\n[${cap.toUpperCase()}]`);
        for (const p of summary[cap]) {
          const hint = p.hasKey ? p.keyHint || 'configured' : 'no key';
          lines.push(`- ${p.id} (${p.name}): ${p.enabled ? 'ON' : 'OFF'} | ${p.status} | ${hint}`);
        }
      }
      await sendText(token, chatId, lines.join('\n'));
      return;
    }

    if (cmd === '/local_ai') {
      const ollama = await checkOllamaStatus();
      if (!ollama.connected) {
        await sendText(
          token,
          chatId,
          [
            'Local AI (Ollama) Status: DISCONNECTED',
            `Endpoint: ${ollama.endpointUrl}`,
            `Error: ${ollama.error || 'Unreachable'}`,
            ollama.diagnostic ? `Diagnostic: ${ollama.diagnostic}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
        return;
      }
      const lines = [
        'Local AI (Ollama) Status: CONNECTED',
        `Endpoint: ${ollama.endpointUrl} (${ollama.isGateway ? 'Authenticated Gateway' : 'Direct Ollama'})`,
        `Ollama Version: ${ollama.version || 'unknown'}`,
        `Default Model: ${state.ollama.activeLocalModel || ollama.models[0]?.name || 'none'}`,
        '',
        `Installed Models (${ollama.models.length}):`,
        ...(ollama.models.length > 0
          ? ollama.models.map(
              (m) => `- ${m.name} (${formatBytesGb(m.size)}${m.parameterSize ? `, ${m.parameterSize}` : ''})`,
            )
          : ['- None installed']),
      ];
      if (ollama.runningModels.length > 0) {
        lines.push('', 'Loaded in Memory/VRAM:');
        for (const rm of ollama.runningModels) {
          lines.push(`- ${rm.name}: ${formatBytesGb(rm.sizeVram || rm.size)}`);
        }
      }
      if (ollama.hostResources) {
        lines.push(
          '',
          `Windows Host: ${ollama.hostResources.cpus} CPUs | Free RAM ${formatBytesMb(ollama.hostResources.freeMemMb * 1024 * 1024)} / ${formatBytesMb(ollama.hostResources.totalMemMb * 1024 * 1024)}`,
        );
      }
      await sendText(token, chatId, lines.join('\n'));
      return;
    }

    if (cmd === '/generate') {
      const [subTypeRaw, ...promptParts] = rest;
      const subType = (subTypeRaw || '').toLowerCase();
      const promptText = promptParts.join(' ').trim();
      if (!subType || !promptText || !['chat', 'image', 'search'].includes(subType)) {
        await sendText(token, chatId, 'Usage: /generate <chat|image|search> <prompt>');
        return;
      }
      if (subType === 'image') {
        await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'upload_photo' });
        const img = await generateImageWithRouter({
          uid,
          prompt: promptText,
          aspectRatio: '1:1',
          style: 'Photoreal',
        });
        await tgSendMultipart(
          token,
          'sendPhoto',
          { chat_id: chatId, caption: `${img.provider} · ${img.model}` },
          'photo',
          img.buffer,
          'control-gen.png',
          img.mimeType,
        );
        return;
      }
      if (subType === 'search') {
        const res = await searchWithRouter({ uid, query: promptText, mode: 'quick' });
        await sendText(token, chatId, `${res.summary}\n\n— ${res.provider}`);
        return;
      }
      let out = '';
      const res = await streamChatWithRouter({
        uid,
        capability: 'chat',
        messages: [{ role: 'user', content: promptText }],
        requestedModel: state.bots.assistant.activeModel,
        allowLocalFallback: true,
        onMeta: () => {},
        onToken: (t) => {
          out += t;
        },
      });
      await sendText(token, chatId, `${out}\n\n— ${res.provider} · ${res.model}`);
      return;
    }

    if (cmd === '/settings') {
      if (!arg) {
        await sendText(
          token,
          chatId,
          [
            'Current Settings:',
            `- Routing Mode: ${state.routingMode}`,
            `- Auto Fallback to Local: ${state.ollama.autoFallbackToLocal}`,
            `- Assistant Bot Enabled: ${state.bots.assistant.enabled}`,
            `- Assistant Mode: ${state.bots.assistant.mode}`,
            '',
            'Available toggles (all require confirmation):',
            '/settings fallback on|off',
            '/settings assistant on|off',
            '/settings provider <provider-id> on|off',
          ].join('\n'),
        );
        return;
      }

      const [sub, target, val] = rest;
      if (sub === 'fallback' && (target === 'on' || target === 'off')) {
        const nextVal = target === 'on';
        await promptConfirmation(
          token,
          chatId,
          fromId,
          `Set Auto-Fallback to Local Ollama to ${nextVal ? 'ON' : 'OFF'}?`,
          async () => {
            updateOllamaSettings({ autoFallbackToLocal: nextVal });
            return `Auto-Fallback to Local Ollama is now ${nextVal ? 'ON' : 'OFF'}.`;
          },
        );
        return;
      }

      if (sub === 'assistant' && (target === 'on' || target === 'off')) {
        const nextVal = target === 'on';
        await promptConfirmation(
          token,
          chatId,
          fromId,
          `${nextVal ? 'Enable' : 'Disable'} Bot 1 (Firdavs AI Assistant)?`,
          async () => {
            updateBotConfig('assistant', { enabled: nextVal });
            await syncBotRuntimes();
            return `Bot 1 (Assistant) is now ${nextVal ? 'ENABLED' : 'DISABLED'}.`;
          },
        );
        return;
      }

      if (sub === 'provider' && target && (val === 'on' || val === 'off')) {
        let foundCap: Capability | null = null;
        for (const cap of Object.keys(PROVIDER_CATALOG) as Capability[]) {
          if (PROVIDER_CATALOG[cap].some((p) => p.id === target)) {
            foundCap = cap;
            break;
          }
        }
        if (!foundCap) {
          await sendText(token, chatId, `Unknown provider ID "${target}". Run /providers to view valid IDs.`);
          return;
        }
        const nextEnabled = val === 'on';
        const cap = foundCap;
        await promptConfirmation(
          token,
          chatId,
          fromId,
          `Set provider "${target}" (${cap}) to ${nextEnabled ? 'ENABLED' : 'DISABLED'}?`,
          async () => {
            const existing = getGlobalProviderOverrides()[cap] || [];
            const defs = PROVIDER_CATALOG[cap];
            const nextList = defs.map((d) => {
              const cur = existing.find((x) => x.id === d.id);
              return {
                id: d.id,
                enabled: d.id === target ? nextEnabled : (cur?.enabled ?? d.enabled),
                priority: cur?.priority ?? d.priority,
                model: cur?.model ?? d.defaultModel,
              };
            });
            saveGlobalProviderOverrides(cap, nextList);
            return `Provider "${target}" is now ${nextEnabled ? 'ENABLED' : 'DISABLED'}.`;
          },
        );
        return;
      }

      await sendText(token, chatId, 'Invalid /settings syntax. Run /settings without arguments for help.');
      return;
    }

    await sendText(token, chatId, 'Unknown command. Send /help to list all Control Bot commands.');
  } catch (err) {
    const msgErr = err instanceof Error ? err.message : 'Control command failed.';
    await sendText(token, chatId, `Error: ${msgErr}`).catch(() => {});
  }
}

// ---------- DISPATCHER, POLLING, WEBHOOKS & CONNECTION TESTS ----------

export async function processTelegramUpdate(botId: BotId, update: TelegramUpdate): Promise<void> {
  const state = getEcosystemState();
  if (!state.bots[botId].enabled) return;
  const { token } = resolveBotToken(botId);
  if (!token) return;

  if (botId === 'assistant' && update.message) {
    await handleAssistantMessage(token, update.message);
  } else if (botId === 'control') {
    if (update.callback_query) {
      await handleControlCallback(token, update.callback_query);
    } else if (update.message) {
      await handleControlMessage(token, update.message);
    }
  }
}

export async function testBotConnection(botId: BotId): Promise<{
  ok: boolean;
  username: string;
  id: number;
  firstName: string;
}> {
  const { token } = resolveBotToken(botId);
  if (!token) {
    throw new Error(`No bot token configured for ${botId === 'assistant' ? 'Bot 1 (Assistant)' : 'Bot 2 (Control)'}.`);
  }
  const res = await tgCall<{ id: number; username?: string; first_name?: string }>(token, 'getMe');
  if (!res.ok || !res.result) {
    const errMsg = res.description || 'Telegram getMe failed.';
    updateBotConfig(botId, { lastError: errMsg });
    throw new Error(errMsg);
  }
  const username = res.result.username || '';
  updateBotConfig(botId, {
    username,
    botNumericId: res.result.id,
    lastConnectedAt: new Date().toISOString(),
    lastError: '',
  });
  return {
    ok: true,
    username,
    id: res.result.id,
    firstName: res.result.first_name || 'Bot',
  };
}

export async function configureBotWebhook(botId: BotId, webhookUrl: string): Promise<void> {
  const { token } = resolveBotToken(botId);
  if (!token) {
    throw new Error('Save a bot token before configuring a webhook.');
  }
  const parsed = new URL(webhookUrl.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error('Telegram requires an HTTPS URL for webhooks.');
  }
  stopPollingBot(botId);
  const st = getEcosystemState();
  const res = await tgCall(token, 'setWebhook', {
    url: parsed.toString(),
    secret_token: st.bots[botId].webhookSecret,
    allowed_updates: ['message', 'callback_query'],
  });
  if (!res.ok) {
    const msg = res.description || 'Telegram setWebhook failed.';
    updateBotConfig(botId, { lastError: msg });
    throw new Error(msg);
  }
  updateBotConfig(botId, {
    mode: 'webhook',
    webhookUrl: parsed.toString(),
    lastConnectedAt: new Date().toISOString(),
    lastError: '',
  });
}

export async function removeBotWebhook(botId: BotId): Promise<void> {
  const { token } = resolveBotToken(botId);
  if (token) {
    await tgCall(token, 'deleteWebhook', { drop_pending_updates: false }).catch(() => {});
  }
  updateBotConfig(botId, { mode: 'polling', webhookUrl: '', lastError: '' });
  await syncBotRuntimes();
}

export function stopPollingBot(botId: BotId): void {
  const ctrl = pollingControllers[botId];
  if (ctrl) {
    ctrl.abort();
    pollingControllers[botId] = null;
  }
  pollingRunning[botId] = false;
}

function startPollingBot(botId: BotId): void {
  if (pollingRunning[botId]) return;
  const ctrl = new AbortController();
  pollingControllers[botId] = ctrl;
  pollingRunning[botId] = true;

  void (async () => {
    try {
      const initTok = resolveBotToken(botId).token;
      if (!initTok) {
        pollingRunning[botId] = false;
        return;
      }
      // Ensure any old webhook is cleared so getUpdates never 409 conflicts
      await tgCall(initTok, 'deleteWebhook', { drop_pending_updates: false }, ctrl.signal).catch(() => {});
      const me = await tgCall<{ id: number; username?: string }>(initTok, 'getMe', {}, ctrl.signal).catch(
        () => null,
      );
      if (me?.ok && me.result) {
        updateBotConfig(botId, {
          username: me.result.username || '',
          botNumericId: me.result.id,
          lastConnectedAt: new Date().toISOString(),
          lastError: '',
        });
      }

      while (!ctrl.signal.aborted) {
        const st = getEcosystemState();
        const bot = st.bots[botId];
        const { token } = resolveBotToken(botId);
        if (!bot.enabled || bot.mode !== 'polling' || !token) {
          break;
        }
        try {
          const updates = await tgCall<TelegramUpdate[]>(
            token,
            'getUpdates',
            {
              offset: pollingOffsets[botId],
              timeout: 25,
              allowed_updates: ['message', 'callback_query'],
            },
            ctrl.signal,
          );
          if (!updates.ok) {
            updateBotConfig(botId, { lastError: updates.description || 'Polling error' });
            await new Promise((r) => setTimeout(r, 4000));
            continue;
          }
          for (const upd of updates.result || []) {
            pollingOffsets[botId] = upd.update_id + 1;
            void processTelegramUpdate(botId, upd);
          }
        } catch (err) {
          if (ctrl.signal.aborted) break;
          const errMsg = err instanceof Error ? err.message : 'Polling connection error';
          updateBotConfig(botId, { lastError: errMsg });
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    } finally {
      pollingRunning[botId] = false;
      if (pollingControllers[botId] === ctrl) {
        pollingControllers[botId] = null;
      }
    }
  })();
}

export async function syncBotRuntimes(): Promise<void> {
  const st = getEcosystemState();
  for (const botId of ['assistant', 'control'] as BotId[]) {
    const cfg = st.bots[botId];
    const { token } = resolveBotToken(botId);
    if (cfg.enabled && cfg.mode === 'polling' && token) {
      startPollingBot(botId);
    } else {
      stopPollingBot(botId);
    }
  }
}
