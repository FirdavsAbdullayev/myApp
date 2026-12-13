#!/usr/bin/env node
/**
 * Firdavs AI — Authenticated Local AI Gateway (Windows / macOS / Linux)
 * Bridges a locally running Ollama daemon (127.0.0.1:11434) behind Bearer-token
 * authentication, origin allowlisting, and rate limiting.
 *
 * Security guarantees:
 * - Binds strictly to 127.0.0.1 (never 0.0.0.0) so unauthenticated LAN/WAN access is blocked.
 * - Requires FIRDAVS_GATEWAY_TOKEN (or auto-generates a strong random token on startup).
 * - Only forwards safe Ollama REST routes (/api/tags, /api/ps, /api/show, /api/version, /api/pull, /api/delete, /api/chat).
 * - Never executes shell commands.
 */

import crypto from 'crypto';
import http from 'http';
import os from 'os';
import { Readable } from 'stream';

const HOST = '127.0.0.1';
const PORT = Number(process.env.GATEWAY_PORT || 11435);
const OLLAMA_HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const TOKEN = process.env.FIRDAVS_GATEWAY_TOKEN?.trim() || crypto.randomBytes(24).toString('hex');

const DEFAULT_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  ...(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
];

const ALLOWED_OLLAMA_PATHS = new Set([
  '/api/tags',
  '/api/ps',
  '/api/show',
  '/api/version',
  '/api/pull',
  '/api/delete',
  '/api/chat',
]);

// Sliding-window rate limit (90 req / min per IP)
const rateMap = new Map();
function allowRate(ip) {
  const now = Date.now();
  const rec = rateMap.get(ip);
  if (!rec || rec.resetAt <= now) {
    rateMap.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  rec.count += 1;
  return rec.count <= 90;
}

function timingSafeAuth(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = Buffer.from(authHeader.slice(7).trim(), 'utf8');
  const expected = Buffer.from(TOKEN, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

function isOriginAllowed(origin) {
  if (!origin) return true; // Server-to-server requests (Express / curl)
  if (DEFAULT_ORIGINS.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.vercel.app'))
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  }
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    if (req.headers.origin && !isOriginAllowed(req.headers.origin)) {
      res.writeHead(403);
      res.end('Origin blocked');
      return;
    }
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.headers.origin && !isOriginAllowed(req.headers.origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Origin not allowed by Local AI Gateway.' }));
    return;
  }

  const clientIp = req.socket.remoteAddress || 'local';
  if (!allowRate(clientIp)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Rate limit exceeded on Local AI Gateway.' }));
    return;
  }

  if (!timingSafeAuth(req.headers.authorization)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized. Valid Bearer gateway token required.' }));
    return;
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (url.pathname === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        gateway: true,
        ollamaHost: OLLAMA_HOST,
        resources: {
          freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
          totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
          cpus: os.cpus().length,
          platform: os.platform(),
        },
      }),
    );
    return;
  }

  if (!ALLOWED_OLLAMA_PATHS.has(url.pathname)) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unsupported Ollama gateway endpoint.' }));
    return;
  }

  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

  try {
    const upstream = await fetch(`${OLLAMA_HOST}${url.pathname}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: req.method === 'GET' ? undefined : body,
    });

    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      'Cache-Control': 'no-store',
    });

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: `Could not reach local Ollama at ${OLLAMA_HOST}: ${err instanceof Error ? err.message : String(err)}`,
      }),
    );
  }
});

server.listen(PORT, HOST, () => {
  console.log('\n==============================================================');
  console.log(' Firdavs AI — Authenticated Local AI Gateway');
  console.log('==============================================================');
  console.log(` Gateway URL   : http://${HOST}:${PORT}`);
  console.log(` Ollama Target : ${OLLAMA_HOST}`);
  console.log(` Gateway Token : ${TOKEN}`);
  console.log('==============================================================');
  console.log(' Keep this token private. Paste it into Firdavs AI -> Offline AI.');
  console.log(' To expose securely to cloud deployments, run:');
  console.log(`   cloudflared tunnel --url http://${HOST}:${PORT}\n`);
});
