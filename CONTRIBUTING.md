# Contributing to TabVault

Thank you for your interest in contributing to **TabVault**!

## Development Setup

Requirements:
- **Node.js ≥ 22.13** (for built-in `node:sqlite` with FTS5 support)
- **npm ≥ 10**

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Project Layout

- `packages/shared` — Shared schemas, LWW merge engine, WebCrypto AES-256-GCM encryption, Markdown & Netscape Bookmark HTML exporters/importers.
- `packages/server` — Zero-runtime-dependency HTTP server (`node:http`) and SQLite FTS5 store (`node:sqlite`).
- `packages/extension` — Manifest V3 browser extension targeting Chromium (`dist/chrome`) and Firefox (`dist/firefox`).
- `web` — Static self-hosted Web Dashboard served by `@tabvault/server`.

## Pull Request Guidelines

1. Keep the server runtime dependency-free (`node:*` stdlib + `@tabvault/shared` only).
2. Add or update unit/integration tests under `packages/*/test/` for any new behavior.
3. Run `npm run typecheck && npm test` before opening a pull request.
