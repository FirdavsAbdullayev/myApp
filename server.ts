import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  generateImageWithRouter,
  generateVideoWithRouter,
  getProviderRuntimeList,
  ProviderFailure,
  resetProviderTelemetry,
  searchWithRouter,
  streamChatWithRouter,
  sttWithRouter,
  ttsWithRouter,
  verifyProviderConnection,
  type ProviderUserOverride,
} from './server/aiRouter.ts';
import { isOwnerToken, requireAuth, requireOwner, type AuthRequest } from './server/authMiddleware.ts';
import {
  ensureOwnerUid,
  getPublicEcosystemState,
  getRoutingMode,
  resolveOllamaConnection,
  saveGlobalProviderOverrides,
  setRoutingMode,
  updateBotConfig,
  updateOllamaSettings,
  type BotId,
  type RoutingMode,
} from './server/ecosystemStore.ts';
import { readSignedMediaAsset, saveMediaAsset } from './server/mediaStore.ts';
import {
  checkOllamaStatus,
  deleteOllamaModel,
  inspectOllamaModel,
  streamOllamaPull,
} from './server/ollamaClient.ts';
import { createRateLimiter } from './server/rateLimit.ts';
import {
  configureBotWebhook,
  getPollingStatus,
  processTelegramUpdate,
  registerBotRuntimeHooks,
  removeBotWebhook,
  syncBotRuntimes,
  testBotConnection,
  verifyWebhookSecretHeader,
  type TelegramUpdate,
} from './server/telegramBots.ts';
import { removeUserProviderKey, setUserProviderKey } from './server/vault.ts';
import { PROVIDER_CATALOG, type Capability } from './src/shared/catalog.ts';

interface VideoJobState {
  jobId: string;
  ownerId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress: number;
  mediaUrl?: string;
  mimeType?: string;
  provider?: string;
  model?: string;
  error?: string;
  createdAt: number;
}

const videoJobs = new Map<string, VideoJobState>();

function findProviderDef(providerId: string) {
  for (const cap of Object.keys(PROVIDER_CATALOG) as Capability[]) {
    const found = PROVIDER_CATALOG[cap].find((p) => p.id === providerId);
    if (found) return found;
  }
  return null;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  const aiLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'ai' });
  const adminLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 45, keyPrefix: 'admin' });
  const webhookLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'tg' });

  const allowedOrigins = new Set(
    [
      process.env.APP_URL,
      ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : []),
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]
      .filter((x): x is string => Boolean(x && x.trim()))
      .map((u) => {
        try {
          return new URL(u.trim()).origin;
        } catch {
          return u.trim().replace(/\/+$/, '');
        }
      }),
  );

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');

    const origin = req.header('origin');
    if (origin && req.path.startsWith('/api/') && !req.path.startsWith('/api/telegram/webhook/')) {
      const reqHostOrigin = `${req.protocol}://${req.get('host')}`;
      if (origin === reqHostOrigin || allowedOrigins.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      } else if (req.method === 'OPTIONS') {
        res.status(403).end();
        return;
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    if (req.path.startsWith('/api/') && !req.path.startsWith('/api/media/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });
  app.use(express.json({ limit: '25mb' }));

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // Signed media asset delivery (safe for <img>, <video>, <audio>, and download links)
  app.get('/api/media/:ownerId/:mediaId', (req, res) => {
    const { ownerId, mediaId } = req.params;
    const exp = String(req.query.exp || '');
    const sig = String(req.query.sig || '');
    const asset = readSignedMediaAsset(ownerId, mediaId, exp, sig);
    if (!asset) {
      res.status(403).json({ error: 'Invalid or expired media link.' });
      return;
    }
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${asset.filename}"`);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(asset.buffer);
  });

  // Provider Runtime Status & Key Management (keys stored encrypted server-side, never returned in full)
  app.post('/api/providers/status', requireAuth, adminLimiter, (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const overridesByCapability = (req.body?.overrides || {}) as Partial<
      Record<Capability, ProviderUserOverride[]>
    >;
    const capabilities: Capability[] = ['chat', 'image', 'video', 'coding', 'search', 'audio'];
    const isOwner = isOwnerToken(req.user!);
    if (isOwner) {
      ensureOwnerUid(uid);
    }
    const result = {} as Record<Capability, ReturnType<typeof getProviderRuntimeList>>;
    for (const cap of capabilities) {
      const capOv = overridesByCapability[cap] || [];
      if (isOwner && capOv.length > 0) {
        saveGlobalProviderOverrides(cap, capOv);
      }
      result[cap] = getProviderRuntimeList(uid, cap, capOv);
    }
    res.json({ providers: result });
  });

  app.post('/api/providers/key', requireAuth, (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const providerId = String(req.body?.providerId || '');
      const apiKey = String(req.body?.apiKey || '');
      const def = findProviderDef(providerId);
      if (!def) {
        res.status(400).json({ error: 'Unknown provider ID.' });
        return;
      }
      if (def.isBuiltInGemini) {
        res.status(400).json({ error: 'Google Gemini key is managed automatically by the server.' });
        return;
      }
      const keyHint = setUserProviderKey(uid, def.envKeyName, apiKey);
      resetProviderTelemetry(uid, def.id);
      res.json({ ok: true, keyHint, hasKey: true });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to save key.' });
    }
  });

  app.delete('/api/providers/key/:providerId', requireAuth, (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const providerId = String(req.params.providerId || '');
    const def = findProviderDef(providerId);
    if (!def) {
      res.status(400).json({ error: 'Unknown provider ID.' });
      return;
    }
    if (!def.isBuiltInGemini) {
      removeUserProviderKey(uid, def.envKeyName);
      resetProviderTelemetry(uid, def.id);
    }
    res.json({ ok: true });
  });

  app.post('/api/providers/reset/:providerId', requireAuth, (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const providerId = String(req.params.providerId || '');
    resetProviderTelemetry(uid, providerId);
    res.json({ ok: true });
  });

  app.post('/api/providers/verify/:providerId', requireAuth, async (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const providerId = String(req.params.providerId || '');
    try {
      const result = await verifyProviderConnection(uid, providerId);
      res.json(result);
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus || 500;
      res.status(status >= 400 && status < 600 ? status : 500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Verification failed.',
      });
    }
  });

  // Streaming AI Chat & AI Coding
  const handleStreamingGeneration = async (
    req: AuthRequest,
    res: express.Response,
    capability: 'chat' | 'coding',
  ) => {
    const uid = req.user!.uid;
    const start = Date.now();
    const { messages, systemInstruction, attachments, model, overrides, routingMode, allowLocalFallback } = req.body as {
      messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      systemInstruction?: string;
      attachments?: Array<{ name: string; mimeType: string; base64Data?: string; textContent?: string }>;
      model?: string;
      overrides?: ProviderUserOverride[];
      routingMode?: RoutingMode;
      allowLocalFallback?: boolean;
    };

    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Messages array is required.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const abortController = new AbortController();
    req.on('close', () => {
      abortController.abort();
    });

    const writeEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const result = await streamChatWithRouter({
        uid,
        capability,
        messages,
        systemInstruction,
        attachments,
        requestedModel: model,
        overrides,
        routingMode,
        allowLocalFallback,
        signal: abortController.signal,
        onMeta: (meta) => writeEvent('meta', meta),
        onToken: (text) => writeEvent('token', { text }),
      });
      writeEvent('done', {
        ...result,
        latencyMs: Date.now() - start,
      });
      res.end();
    } catch (error) {
      if (error instanceof ProviderFailure && error.code === 'LOCAL_FALLBACK_AVAILABLE') {
        writeEvent('fallback_offer', {
          error: error.message,
          code: error.code,
          localModel: error.localFallbackModel,
          capabilityNotice: error.capabilityNotice,
        });
        res.end();
        return;
      }
      const message = error instanceof Error ? error.message : 'Generation failed.';
      writeEvent('error', { error: message });
      res.end();
    }
  };

  app.post('/api/ai/chat', requireAuth, aiLimiter, (req: AuthRequest, res) =>
    handleStreamingGeneration(req, res, 'chat'),
  );

  app.post('/api/ai/coding', requireAuth, aiLimiter, (req: AuthRequest, res) =>
    handleStreamingGeneration(req, res, 'coding'),
  );

  // AI Image
  app.post('/api/ai/image', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const start = Date.now();
    try {
      const {
        prompt,
        aspectRatio,
        style,
        referenceImageBase64,
        referenceImageMimeType,
        preferredProviderId,
        overrides,
        routingMode,
      } = req.body as {
        prompt?: string;
        aspectRatio?: string;
        style?: string;
        referenceImageBase64?: string;
        referenceImageMimeType?: string;
        preferredProviderId?: string;
        overrides?: ProviderUserOverride[];
        routingMode?: RoutingMode;
      };

      if (!prompt || !prompt.trim()) {
        res.status(400).json({ error: 'Image prompt is required.' });
        return;
      }

      const out = await generateImageWithRouter({
        uid,
        prompt: prompt.trim(),
        aspectRatio: aspectRatio || '1:1',
        style: style || 'Photoreal',
        referenceImageBase64,
        referenceImageMimeType,
        preferredProviderId,
        overrides,
        routingMode,
      });

      const saved = saveMediaAsset(uid, out.buffer, out.mimeType);
      res.json({
        mediaUrl: saved.url,
        mimeType: out.mimeType,
        provider: out.provider,
        model: out.model,
        latencyMs: Date.now() - start,
      });
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus || 500;
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: error instanceof Error ? error.message : 'Image generation failed.',
      });
    }
  });

  // AI Video (Async Background Queue)
  app.post('/api/ai/video', requireAuth, aiLimiter, (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const {
      prompt,
      duration,
      aspectRatio,
      referenceImageBase64,
      referenceImageMimeType,
      preferredProviderId,
      overrides,
      routingMode,
    } = req.body as {
      prompt?: string;
      duration?: string;
      aspectRatio?: string;
      referenceImageBase64?: string;
      referenceImageMimeType?: string;
      preferredProviderId?: string;
      overrides?: ProviderUserOverride[];
      routingMode?: RoutingMode;
    };

    if (!prompt || !prompt.trim()) {
      res.status(400).json({ error: 'Video prompt is required.' });
      return;
    }

    const effectiveMode = routingMode ?? getRoutingMode();
    if (effectiveMode === 'offline') {
      res.status(503).json({
        error: 'AI Video generation requires Online or Automatic mode with cloud GPU providers. It is not available offline.',
      });
      return;
    }

    const cutoff = Date.now() - 3600_000;
    for (const [id, existing] of videoJobs.entries()) {
      if (existing.createdAt < cutoff && (existing.status === 'completed' || existing.status === 'failed')) {
        videoJobs.delete(id);
      }
    }

    const jobId = crypto.randomUUID().replace(/-/g, '');
    const job: VideoJobState = {
      jobId,
      ownerId: uid,
      status: 'processing',
      progress: 12,
      createdAt: Date.now(),
    };
    videoJobs.set(jobId, job);

    // Kick off non-blocking background execution
    void (async () => {
      const timer = setInterval(() => {
        const cur = videoJobs.get(jobId);
        if (cur && cur.status === 'processing' && cur.progress < 88) {
          cur.progress += 7;
        }
      }, 3000);
      try {
        const out = await generateVideoWithRouter({
          uid,
          prompt: prompt.trim(),
          duration: duration || '5s',
          aspectRatio: aspectRatio || '16:9',
          referenceImageBase64,
          referenceImageMimeType,
          preferredProviderId,
          overrides,
          routingMode: effectiveMode,
        });
        const saved = saveMediaAsset(uid, out.buffer, out.mimeType);
        const cur = videoJobs.get(jobId);
        if (cur) {
          cur.status = 'completed';
          cur.progress = 100;
          cur.mediaUrl = saved.url;
          cur.mimeType = out.mimeType;
          cur.provider = out.provider;
          cur.model = out.model;
        }
      } catch (error) {
        const cur = videoJobs.get(jobId);
        if (cur) {
          cur.status = 'failed';
          cur.progress = 0;
          cur.error = error instanceof Error ? error.message : 'Video generation failed.';
        }
      } finally {
        clearInterval(timer);
      }
    })();

    res.status(202).json({ jobId, status: 'processing', progress: 12 });
  });

  app.get('/api/ai/video/:jobId', requireAuth, (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const job = videoJobs.get(String(req.params.jobId));
    if (!job || job.ownerId !== uid) {
      res.status(404).json({ error: 'Video job not found.' });
      return;
    }
    res.json(job);
  });

  // AI Search (Real Web Grounding / Search Providers)
  app.post('/api/ai/search', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const start = Date.now();
    try {
      const { query, mode, preferredProviderId, overrides, routingMode } = req.body as {
        query?: string;
        mode?: 'quick' | 'research';
        preferredProviderId?: string;
        overrides?: ProviderUserOverride[];
        routingMode?: RoutingMode;
      };

      if (!query || !query.trim()) {
        res.status(400).json({ error: 'Search query is required.' });
        return;
      }

      const out = await searchWithRouter({
        uid,
        query: query.trim(),
        mode: mode === 'research' ? 'research' : 'quick',
        preferredProviderId,
        overrides,
        routingMode,
      });

      res.json({
        ...out,
        latencyMs: Date.now() - start,
      });
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus || 500;
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: error instanceof Error ? error.message : 'Search failed.',
      });
    }
  });

  // AI Audio TTS
  app.post('/api/ai/audio/tts', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const start = Date.now();
    try {
      const { text, voice, speed, preferredProviderId, overrides, routingMode } = req.body as {
        text?: string;
        voice?: string;
        speed?: string;
        preferredProviderId?: string;
        overrides?: ProviderUserOverride[];
        routingMode?: RoutingMode;
      };

      if (!text || !text.trim()) {
        res.status(400).json({ error: 'Text is required for speech synthesis.' });
        return;
      }

      const out = await ttsWithRouter({
        uid,
        text: text.trim(),
        voice: voice || 'Aziza',
        speed: speed || '1×',
        preferredProviderId,
        overrides,
        routingMode,
      });

      const saved = saveMediaAsset(uid, out.buffer, out.mimeType);
      res.json({
        mediaUrl: saved.url,
        mimeType: out.mimeType,
        provider: out.provider,
        model: out.model,
        latencyMs: Date.now() - start,
      });
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus || 500;
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: error instanceof Error ? error.message : 'Speech synthesis failed.',
      });
    }
  });

  // AI Audio STT
  app.post('/api/ai/audio/stt', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
    const uid = req.user!.uid;
    const start = Date.now();
    try {
      const { audioBase64, mimeType, preferredProviderId, overrides, routingMode } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        preferredProviderId?: string;
        overrides?: ProviderUserOverride[];
        routingMode?: RoutingMode;
      };

      if (!audioBase64) {
        res.status(400).json({ error: 'Audio data is required for transcription.' });
        return;
      }

      const out = await sttWithRouter({
        uid,
        audioBase64,
        mimeType: mimeType || 'audio/webm',
        preferredProviderId,
        overrides,
        routingMode,
      });

      res.json({
        ...out,
        latencyMs: Date.now() - start,
      });
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus || 500;
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: error instanceof Error ? error.message : 'Transcription failed.',
      });
    }
  });

  // ---------- UNIFIED ROUTING, LOCAL OFFLINE AI (OLLAMA) & TELEGRAM BOTS ----------

  app.get('/api/routing/summary', requireAuth, (req: AuthRequest, res) => {
    const conn = resolveOllamaConnection();
    res.json({
      routingMode: getRoutingMode(),
      activeLocalModel: conn.activeLocalModel,
      autoFallbackToLocal: conn.autoFallbackToLocal,
      isOwner: isOwnerToken(req.user!),
    });
  });

  app.get('/api/ecosystem/state', requireOwner, (_req: AuthRequest, res) => {
    res.json(getPublicEcosystemState(getPollingStatus()));
  });

  app.post('/api/ecosystem/routing', requireOwner, adminLimiter, (req: AuthRequest, res) => {
    const { routingMode, autoFallbackToLocal } = req.body as {
      routingMode?: RoutingMode;
      autoFallbackToLocal?: boolean;
    };
    if (routingMode && (routingMode === 'auto' || routingMode === 'online' || routingMode === 'offline')) {
      setRoutingMode(routingMode);
    }
    if (typeof autoFallbackToLocal === 'boolean') {
      updateOllamaSettings({ autoFallbackToLocal });
    }
    res.json(getPublicEcosystemState(getPollingStatus()));
  });

  app.get('/api/local-ai/status', requireOwner, adminLimiter, async (_req: AuthRequest, res) => {
    const status = await checkOllamaStatus();
    res.json(status);
  });

  app.post('/api/local-ai/config', requireOwner, adminLimiter, (req: AuthRequest, res) => {
    try {
      const {
        endpointUrl,
        gatewaySecret,
        clearGatewaySecret,
        activeLocalModel,
        autoFallbackToLocal,
        timeoutMs,
        generateNewSecret,
      } = req.body as {
        endpointUrl?: string;
        gatewaySecret?: string;
        clearGatewaySecret?: boolean;
        activeLocalModel?: string;
        autoFallbackToLocal?: boolean;
        timeoutMs?: number;
        generateNewSecret?: boolean;
      };

      const issuedToken = generateNewSecret ? crypto.randomBytes(24).toString('hex') : undefined;
      updateOllamaSettings({
        endpointUrl,
        gatewaySecret: issuedToken || gatewaySecret,
        clearGatewaySecret,
        activeLocalModel,
        autoFallbackToLocal,
        timeoutMs,
      });
      res.json({
        ok: true,
        generatedSecret: issuedToken,
        state: getPublicEcosystemState(getPollingStatus()),
      });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Failed to update Local AI settings.',
      });
    }
  });

  app.post('/api/local-ai/show', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    try {
      const model = String(req.body?.model || '');
      const details = await inspectOllamaModel(model);
      res.json({ ok: true, details });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Failed to inspect local model.',
      });
    }
  });

  app.post('/api/local-ai/pull', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    const model = String(req.body?.model || '').trim();
    if (!model) {
      res.status(400).json({ error: 'Model name is required.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    const sendEv = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      await streamOllamaPull(
        model,
        (ev) => sendEv('progress', ev),
        controller.signal,
      );
      sendEv('done', { ok: true, model });
      res.end();
    } catch (error) {
      sendEv('error', {
        error: error instanceof Error ? error.message : 'Failed to pull model.',
      });
      res.end();
    }
  });

  app.delete('/api/local-ai/model/:name', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    try {
      await deleteOllamaModel(decodeURIComponent(String(req.params.name || '')));
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Failed to delete local model.',
      });
    }
  });

  app.get('/api/local-ai/gateway-script', requireOwner, (_req: AuthRequest, res) => {
    const gwPath = path.resolve(process.cwd(), 'gateway', 'firdavs-local-gateway.mjs');
    if (!fs.existsSync(gwPath)) {
      res.status(404).json({ error: 'Gateway script missing.' });
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="firdavs-local-gateway.mjs"');
    res.sendFile(gwPath);
  });

  app.post('/api/telegram/config/:botId', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    const botId = String(req.params.botId || '') as BotId;
    if (botId !== 'assistant' && botId !== 'control') {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    try {
      const {
        enabled,
        mode,
        botToken,
        clearToken,
        webhookUrl,
        allowedUserIds,
        activeModel,
      } = req.body as {
        enabled?: boolean;
        mode?: 'polling' | 'webhook';
        botToken?: string;
        clearToken?: boolean;
        webhookUrl?: string;
        allowedUserIds?: number[];
        activeModel?: string;
      };

      updateBotConfig(botId, {
        enabled,
        mode,
        botToken,
        clearToken,
        webhookUrl,
        allowedUserIds,
        activeModel,
      });
      await syncBotRuntimes();
      res.json({ ok: true, state: getPublicEcosystemState(getPollingStatus()) });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Failed to update bot settings.',
      });
    }
  });

  app.post('/api/telegram/test/:botId', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    const botId = String(req.params.botId || '') as BotId;
    if (botId !== 'assistant' && botId !== 'control') {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    try {
      const info = await testBotConnection(botId);
      res.json({ ...info, state: getPublicEcosystemState(getPollingStatus()) });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Bot connection test failed.',
      });
    }
  });

  app.post('/api/telegram/webhook-setup/:botId', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    const botId = String(req.params.botId || '') as BotId;
    if (botId !== 'assistant' && botId !== 'control') {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    try {
      const webhookUrl = String(req.body?.webhookUrl || '').trim();
      await configureBotWebhook(botId, webhookUrl);
      res.json({ ok: true, state: getPublicEcosystemState(getPollingStatus()) });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Failed to configure webhook.',
      });
    }
  });

  app.post('/api/telegram/webhook-remove/:botId', requireOwner, adminLimiter, async (req: AuthRequest, res) => {
    const botId = String(req.params.botId || '') as BotId;
    if (botId !== 'assistant' && botId !== 'control') {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    await removeBotWebhook(botId);
    res.json({ ok: true, state: getPublicEcosystemState(getPollingStatus()) });
  });

  // Public Telegram Webhook Endpoints (protected by X-Telegram-Bot-Api-Secret-Token timingSafeEqual check)
  app.post('/api/telegram/webhook/:botId', webhookLimiter, (req, res) => {
    const botId = String(req.params.botId || '') as BotId;
    if (botId !== 'assistant' && botId !== 'control') {
      res.status(404).json({ error: 'Unknown bot.' });
      return;
    }
    const provided = req.header('x-telegram-bot-api-secret-token');
    if (!verifyWebhookSecretHeader(botId, provided)) {
      res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
      return;
    }
    const update = req.body as TelegramUpdate;
    res.status(200).json({ ok: true });
    if (update && typeof update.update_id === 'number') {
      void processTelegramUpdate(botId, update);
    }
  });

  const httpServer = http.createServer(app);

  // Vite dev middleware or production static assets
  if (process.env.NODE_ENV !== 'production') {
    process.env.DISABLE_HMR = process.env.DISABLE_HMR || 'true';
    app.get('/manifest.webmanifest', (_req, res) => {
      const distManifest = path.resolve(process.cwd(), 'dist', 'manifest.webmanifest');
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      if (fs.existsSync(distManifest)) {
        res.sendFile(distManifest);
      } else {
        res.json({
          id: '/',
          name: 'Firdavs AI',
          short_name: 'Firdavs AI',
          description: 'Your Personal AI Workspace',
          theme_color: '#5758D8',
          background_color: '#FFFFFF',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
        });
      }
    });
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: {
          server: httpServer,
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  registerBotRuntimeHooks({
    getActiveVideoJobsCount: () =>
      Array.from(videoJobs.values()).filter((j) => j.status === 'processing' || j.status === 'pending').length,
  });

  const port = Number(process.env.PORT) || 3000;
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Firdavs AI server listening on http://0.0.0.0:${port}`);
    void syncBotRuntimes();
  });
}

startServer().catch((err) => {
  console.error('Failed to start Firdavs AI server:', err);
  process.exit(1);
});
