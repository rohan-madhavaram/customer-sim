# Customer Sim

An automated testing system for AI customer-service agents. AI-played customers hold realistic conversations with a support agent for a fictional outdoor retailer. A second AI grades every conversation against the store's refund policy and quotes the exact sentence behind each grade. When the agent fails, a third AI rewrites its instructions and keeps the change only if the scores improve.

Live site: **[customer-sim-phi.vercel.app/dashboard](https://customer-sim-phi.vercel.app/dashboard)**

Write-up: **[WRITEUP.md](https://github.com/rohan-madhavaram/customer-sim/blob/master/WRITEUP.md)**

Demo video: **[Watch on YouTube](https://www.youtube.com/watch?v=-fGtZqAsbTs)**

## Run it locally

Requires Node.js 20 or newer.

```bash
npm install
npm run dev        # http://localhost:3000 redirects to /dashboard
```

Production build:

```bash
npm run build
npm start
```

Other checks: `npm test`, `npx tsc --noEmit`, `npm run lint`.

## Demo mode

The deployed site is demo mode. It needs no API key and makes no model calls.

- `/` redirects to `/dashboard`.
- The dashboard imports `public/demo-data/index.json`, and the conversation viewer fetches `public/demo-data/runs/*.json`. Nothing else is read at runtime, so the site builds and serves without the local `runs/` folder.
- `npm run export-demo` regenerates `public/demo-data/` from local `runs/` and `calibration/`. This is the only step that needs those folders.
- The live chat simulator (`/chat`, `/api/chat`) returns 404 unless `ENABLE_LIVE_CHAT=1` is set.

To run real simulations, put `ANTHROPIC_API_KEY` (and optionally `LLM_PROVIDER`, `LLM_MODEL`, `CUSTOMER_MODEL`) in `.env.local`, then use `npm run sim`, `judge`, `planted`, `orchestrate` and the other scripts in `package.json`. `.env*`, `runs/` and the calibration answer keys are git-ignored.

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, the Anthropic SDK, Vitest, ESLint. Deployed on Vercel.
