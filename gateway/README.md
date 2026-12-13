# Firdavs AI — Local AI Gateway (Windows / macOS / Linux)

A cloud-hosted web app (Vercel / Cloud Run) cannot connect directly to `http://127.0.0.1:11434` on your personal laptop, and Ollama should never be exposed directly to the public internet without authentication.

`firdavs-local-gateway.mjs` solves both safely:

1. **Install Ollama** on your laptop from [ollama.com](https://ollama.com) and pull at least one model:
   ```bash
   ollama pull llama3.2
   ```
2. **Start the Authenticated Gateway** on Windows:
   ```bat
   set FIRDAVS_GATEWAY_TOKEN=your-strong-secret-token
   node gateway\firdavs-local-gateway.mjs
   ```
   Or double-click `gateway\start-windows.bat`.
3. **Connect from Firdavs AI**:
   - **Same computer / Local PWA offline mode**: Use `http://127.0.0.1:11435` + your Gateway Token.
   - **Cloud-hosted Firdavs AI (Vercel / AI Studio / Telegram bots)**: Start an HTTPS tunnel to the gateway (never directly to port `11434`!):
     ```bash
     cloudflared tunnel --url http://127.0.0.1:11435
     ```
     Paste the resulting `https://...trycloudflare.com` (or your named Cloudflare Tunnel URL) and your `FIRDAVS_GATEWAY_TOKEN` into **Offline AI → Gateway Configuration**.
