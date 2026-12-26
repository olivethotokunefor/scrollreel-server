# Scrollreel Server

Node + Express 5 + TypeScript + Playwright backend for **Scrollreel**. Captures full-page screenshots (capped at `10,000px`) with SSRF protection, rate limiting, strict CORS, and single-concurrency queueing tuned for Render's free tier (512MB RAM, 0.1 CPU).

Companion frontend: [`scrollreel-client`](https://github.com/olivethotokunefor/scrollreel-client)

## Endpoints

- `GET /health` — health check and live queue status.
- `POST /api/capture` — `{ "url": "https://example.com", "device": "desktop" | "phone" }` → returns raw `image/png` with `X-Capture-Width`, `X-Capture-Height`, and `X-Capture-Truncated` headers.

## Local development

```bash
npm install
npx playwright install chromium
npm run dev
```

Runs on `http://localhost:3001` by default (see `.env.example`).

## Build & typecheck

```bash
npm run typecheck
npm run build
```

## Deploy to Render

1. Create a new **Web Service** on Render from this repository (auto-configured via `render.yaml`, runtime **Docker**, free plan).
2. Set environment variables:
   - `NODE_ENV` = `production`
   - `ALLOWED_ORIGIN` = your exact Netlify frontend URL (no trailing slash; comma-separated for multiple origins).
3. `Dockerfile` uses `mcr.microsoft.com/playwright:v1.66.1-noble` matching the exact pinned `playwright` version in `package.json`.
