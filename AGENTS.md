# AGENTS.md

RSS/Atom reader: React 19 + Vite SPA, single-file Fastify backend. Use **bun** for all commands. Both `bun.lock` and `package-lock.json` are checked in — prefer `bun.lock` and don't run `npm install` / regenerate the npm lockfile.

## Commands

- Install: `bun install`
- Dev: `bun run dev` — runs `tsx server.ts` on port 3008, with Vite middleware attached to the same Fastify server.
- Typecheck (the only check): `bun run lint` = `tsc --noEmit`. No test framework, no linter, no CI in this repo.
- Build: `bun run build` — `vite build` (→ `dist/`) then esbuild bundles the backend to `dist/server.cjs`.
- Prod: `NODE_ENV=production bun start`. **`bun start` alone is not production** — with `NODE_ENV` unset `server.ts` boots the Vite dev middleware and serves transformed sources, not `dist/`.

### Dev-server gotchas

- `tsx` is **not** in watch mode: editing `server.ts` requires restarting `bun run dev`. Frontend files hot-reload normally.
- A second `bun run dev` fails with `EADDRINUSE` (port 3008). Already-running servers keep serving old `server.ts` code.
- `DISABLE_HMR=true` disables Vite HMR and file watching (used by AI Studio; don't remove the logic).

## Architecture

- `server.ts` (repo root, not `src/`) is the backend entry. Routes: `GET /api/rss?url=` (fetch + parse + media extraction) and `GET /api/health`. In dev it owns non-`/api/*` requests via Vite; in prod it serves `dist/` with an SPA fallback.
- Frontend: `src/main.tsx` → `src/App.tsx`. No router — tab/view state lives in `App.tsx` and is mirrored to the URL query params `?rss=`, `?view=all`, and `?article=` (also accepts `url`/`RSS`/`feed` aliases on mount). Browser Back/Forward restore list scroll via `popstate`.
- `src/services/rssService.ts` — all feed fetching, `localStorage` persistence, URL normalization/dedup, favicon URLs. Reads `/api/rss`, then falls back to the `allorigins` CORS proxy if it fails.
- `src/utils/imageFilter.ts` is shared by client and server. `src/utils/googleNews.ts` is **server-only** (network + Node) — never import it into the client bundle.
- Path alias `@` → repo root (set in both `vite.config.ts` and `tsconfig.json`).

## Backend behavior to preserve

- Feeds are fetched separately and parsed with `parser.parseString` only. HTTP options on the `rss-parser` instance are intentionally omitted because `parseURL` is never called.
- `fetchFeedText` retries transient failures (429/5xx/network) and, on 403, retries with a `curl/8.9.1` User-Agent; hosts that answered 403 are remembered in `curlUaHosts`. This is a deliberate Cloudflare workaround (Politico etc.) — see `dev-notes/todo.md`.
- Client-side bulk refreshes are rate-limited on purpose: `BULK_REFRESH_CONCURRENCY = 4` and Reddit feeds spaced by `REDDIT_MIN_GAP_MS` to avoid 429s.

## Client behavior to preserve

- All persisted keys are prefixed `rss_viewer_*`; the feed cache (`rss_viewer_feeds_cache_v2`) is capped at 30 entries. `normalizeFeedUrl` collapses equivalent URL spellings so one feed can't be stored/displayed twice.
- React Compiler is **not** enabled. Manual `memo(FeedItemCard)` + `useCallback` are load-bearing; the perf analysis (and the "Show all" / scroll findings) is in `dev-notes/todo.md`.
- Tailwind v4 is configured in CSS (`src/index.css`, `@import "tailwindcss"` + `@custom-variant dark`), not a `tailwind.config.*` file.

## Notes

- `dev-notes/todo.md` is in French and holds the hard-won rationale for the Cloudflare/UA fix, image handling, and performance work. Check it before changing related code.
- `README.md` documents the `?rss=` extension/bookmarklet flow and the feed URL examples; the `bun` vs `npm` commands above supersede its `npm` examples.
- `src/types/google-news-url-decoder.d.ts` provides ambient types for that untyped dependency — keep it in sync if its usage changes.

Read: dev-notes\coding-standards.md 
Read: dev-notes\karpathy-guidelines.md