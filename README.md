# PvME preset storage

`presets/` is the source of truth for saved preset JSON. This repository turns each JSON file (except `preset-index.json`) into crawler-readable static embed pages and WebP previews; the editor application remains a separate repository.

## Local development

Run `npm install`, then `npm run dev`. It selects and renders ten random presets rather than the full corpus, then opens a dashboard at `http://localhost:3001/`. The dashboard links to each source JSON, both WebPs, and an `OG inspect` page that disables the human redirect only in local development so metadata can be examined. Editing one of those ten JSON files regenerates only its previews. The layout-less URL is a real landscape (`7x4`) HTML page, so Discord can read its OpenGraph metadata.

Renderer and asset edits also regenerate the current sample. Refresh the dashboard to get the new content-addressed image links; an already-open WebP URL continues to identify its original image. Local responses disable browser caching, and opening an OG inspect page checks its preset and renderer fingerprint before serving it.

`EMBED_SITE_URL` defaults to `http://localhost:3001/`; `EDITOR_SITE_URL` defaults to `http://localhost:5173/`. The former creates image, canonical, and OpenGraph URLs. The latter is only the human redirect target (`#/ID?layout=…`). Override either as needed. Use `npm run generate` or `npm run generate:force` for one-off runs.

## Publication and cache

GCP publishing uses the same renderer as Pages; the backend pins and packages a committed version. See the [server README](https://github.com/pvme/preset-maker-api/blob/master/README.md#trial-setup-and-deployment-order) for configuration, deployment order and rollback.

### Worker route

After approval, attach `worker/embed-router.mjs` as a route for `pvme.io/preset-maker-storage/embeds/*`, preserving the existing DNS/origin setup. Do not replace the site's custom domain.

| Variable | Value |
|---------|-------|
| `GCS_EMBED_ORIGIN` | `https://storage.googleapis.com/<embed-bucket>/embeds/` |
| `PAGES_EMBED_ORIGIN` | Verified direct Pages origin containing `embeds/`, with a trailing slash |

Verify that the Pages origin serves static files without redirecting through the Worker; `https://pvme.github.io/preset-maker-storage/embeds/` is a candidate requiring live verification.

* Untouched presets use Pages; updated presets use GCP pointers. Newer successful Pages snapshots win after rollback, using Git ancestry rather than timestamps.
* GCP errors fall back to working Pages content. Failed renders retain the last good release. Deletion tombstones block stale Pages content.
* Only successful immutable images receive long-lived edge caching. HTML, status, pointers and missing/error responses bypass caching.
* Keep the Worker and bucket through rollback. Run `npm test` for routing/generator regressions; server integration tests use the actual Worker with local filesystem origins.

The Pages workflow runs on relevant pushes to `main`, plus a daily reconciliation and manual force option. It generates an artefact, never commits WebPs to `main`, serializes deployments, and enforces a size budget. It fingerprints original JSON plus renderer assets, uses SHA-256 content-addressed WebPs, repairs missing cache files, removes deleted pages/unreferenced images, and keeps last-known-good previews when rendering a changed preset fails. Failed presets retry on the next run.

Run `npm test` for generator behavior tests. Old `https://presets.pvme.io?id=<id>` links cannot produce per-preset OpenGraph metadata on GitHub Pages: query-based compatibility needs a separate HTTP-level redirect/proxy during infrastructure migration.
