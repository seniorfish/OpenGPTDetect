# Public demo

The demo is a separate build. The normal editor keeps its local server and polling.
Cloudflare Workers serves the single HTML file and handles the two same-origin
routes. GET /api/health returns configuration only. POST /api/ppl verifies
Turnstile and reserves quota in a SQLite-backed Durable Object. A shared secret
authenticates the Worker to a CPU-only Modal endpoint. Only that endpoint can
invoke the private L4 scorer. Neither application logs submitted text. Text is
processed by Cloudflare and Modal, so avoid sensitive data.

## Deploy from the repository root

Use Node 24, the repository npm dependencies and Python with modal==1.7.0.
Authenticate with Modal and Wrangler. Set workspace billing limits before
enabling live requests. The local account credentials stay outside the repo.

1. Create the Modal Volume with `python -m modal volume create opengptdetect-weights`.
   Run `python -m modal run deploy/demo/download.py` once. The job checks the SHA-256
   of the public Hugging Face weights before publishing the file.
2. Create the Modal Secret `opengptdetect-gateway` containing a random
   `GATEWAY_KEY` of at least 32 random bytes. Keep the value in a password manager.
   Run `python -m modal deploy deploy/demo/app.py`. Keep the emitted HTTPS
   endpoint out of the repo; it becomes the MODAL_ENDPOINT Worker secret below.
3. Register a managed Turnstile widget restricted to the chosen Worker hostname.
   Set VITE_TURNSTILE_SITE_KEY to its public site key in the build shell.
   Run `npm run build -w editor -- --mode demo --outDir ../deploy/demo/dist`.
   Use a dedicated output directory containing only index.html.
4. From deploy/demo, run `npx wrangler@4.173.1 deploy --var LIVE:false`.
   Use `npx wrangler@4.173.1 secret put GATEWAY_KEY`,
   `npx wrangler@4.173.1 secret put TURNSTILE_SECRET` and
   `npx wrangler@4.173.1 secret put MODAL_ENDPOINT` (endpoint plus /ppl) for the
   shared key, private widget key and gateway URL. Never put these in Vite
   variables. For `wrangler dev`, put them in an untracked .dev.vars file.
5. Run `node --test worker.test.mjs` and `node check.mjs` (set CHROME to
   your executable path outside Windows). Set LIVE to "true" in wrangler.toml
   and deploy again. Submit a short original text in a browser to verify live
   scoring. The five examples use cached scores and cannot test the GPU.
   Redeploy with LIVE set to "false" to disable new submissions.

## Operations

Set LIMITS in wrangler.toml to "off" to lift the per-IP and per-session quotas
below while traffic is low; the daily GPU budget still applies. Any other value
enables them. Redeploy after changing it.

The quota allows ten submissions per rolling minute and eighty per UTC day
per IP, with a separate browser-session limit of three per minute and twenty per UTC day. Daily keyed digests identify IPs and sessions. Counters clear
at UTC midnight. Each request reserves 90 seconds against 3,000 seconds of daily
GPU budget, then settles at elapsed time plus 10 seconds, capped at the reservation.
Failed upstream requests release unused reserved time. This is a cost estimate. CPU,
memory, cold starts and provider billing can differ. Keep the workspace cap.

The L4 scorer uses CUDA architecture 89 and NumPy for the NLL reduction.
Rebuild for the target architecture if changing the GPU. To regenerate
examples, use the local server environment with the same Q4_K_S model and run
`python deploy/demo/samples.py`. The literary excerpts are from Liu Yuxi's
*陋室铭* and Jane Austen's *Pride and Prejudice*. The remaining prose is
AI-generated. Familiar passages can have very low perplexity regardless of
authorship.
