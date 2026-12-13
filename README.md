# Firdavs AI

Firdavs AI is a personal all-in-one AI workspace unifying **AI Chat**, **AI Image**, **AI Video**, **AI Coding**, **AI Search**, and **AI Audio** behind a resilient multi-provider router with encrypted server-side key management, Firebase Authentication + Cloud Firestore persistence, and Progressive Web App (PWA) installability.

## Architecture

- **Frontend**: React 19, Vite, Tailwind CSS v4, React Router, TanStack Query, Zustand, `react-markdown` + `remark-gfm`, and `vite-plugin-pwa`.
- **Backend Server (`server.ts`)**: Express server running on port `3000` with Vite middleware in development and static serving from `dist/` in production.
- **Multi-Provider AI Router (`server/aiRouter.ts`)**:
  - 30 provider slots (5 per capability across Chat, Image, Video, Coding, Search, Audio).
  - Automatic priority ordering, per-provider cooldown tracking, `Retry-After` handling, error classification (`quota`, `invalid_key`, `timeout`, `outage`, `bad_request`), and seamless fallback rotation.
  - Real integrations via `@google/genai` SDK (Gemini 4 Hydrogen, Gemini 3.5 Flash Lite, Gemini 3.8 TTS, Gemini 3.5 Transcribe, Google Search Grounding) plus OpenAI, Anthropic, Groq, OpenRouter, Replicate, Stability AI, FAL, ElevenLabs, Deepgram, Tavily, Perplexity, Serper, and Brave.
- **Encrypted Key Vault (`server/vault.ts`)**: External provider keys are encrypted at rest using AES-256-GCM (`VAULT_MASTER_SECRET` or server-derived key) and never returned in full to the browser. `GEMINI_API_KEY` is managed strictly server-side via environment variables.
- **Database & Auth**: Firebase Authentication (Google + Email/Password with email verification) and Cloud Firestore secured by `firestore.rules` with strict owner-based access control and schema validation.

## Environment Variables

Copy `.env.example` to `.env` for local or external deployments:

- `GEMINI_API_KEY`: Server-side Google Gemini API key (free-tier models work out of the box; paid models such as Gemini image/video require a billing-enabled key or external provider keys configured in **API Providers**).
- `APP_URL`: Public URL of the running app.
- `VAULT_MASTER_SECRET` *(optional in production)*: Secret used to derive AES-256-GCM keys for encrypted provider keys and signed media URLs.
- `FIREBASE_SERVICE_ACCOUNT_JSON` *(optional if running outside Firebase App Hosting/AI Studio)*: Service account credentials if required by your target Node environment.

## Local Development

```bash
npm install
npm run dev
```

The server listens on `http://localhost:3000`.

## Build & Verification

```bash
npm run lint
npm run build
npm start
```

## Deploying Firestore Rules

```bash
npx eslint firestore.rules
firebase deploy --only firestore:rules
```

## Deploying to Cloud Run / Node Hosting or Vercel

- **Full-Stack Node Hosting (Cloud Run, Railway, Render, Fly.io)**: Build with `npm run build` and run `NODE_ENV=production npm start` on port `3000` (or `PORT`). Ensure `GEMINI_API_KEY`, `VAULT_MASTER_SECRET`, and persistent volume/storage for `.data/` are configured.
- **Vercel**: `vercel.json` is included for frontend static output (`dist/`) and SPA rewrites. Note that stateful server routes (`/api/*`) require Node serverless/container hosting if deploying outside AI Studio/Cloud Run.
