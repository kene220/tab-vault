<div align="center">

# 🗂️ TabVault

**Zero-ops self-hosted & Git/WebDAV-synced cross-browser research workspace and full-text tab archive.**

*Archive 80 open tabs with their Tab Groups & full readable page text, free gigabytes of RAM, search everything offline in milliseconds (English & CJK), and sync across browsers without vendor lock-in.*

[![MIT License](https://img.shields.io/badge/license-MIT-6366f1.svg)](LICENSE)
[![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-339933.svg)](https://nodejs.org)
[![Zero Runtime Deps](https://img.shields.io/badge/server_runtime_deps-0-10b981.svg)](#architecture)
[![MV3 Extension](https://img.shields.io/badge/extension-Chrome%20%7C%20Edge%20%7C%20Brave%20%7C%20Firefox-0ea5e9.svg)](#browser-extension)

[English](README.md) · [简体中文](README.zh-CN.md)

</div>

---

## Why TabVault?

Most developers and researchers open 50–100+ tabs per topic. Existing options force an uncomfortable trade-off:
- **Commercial browser cloud sync** locks your browsing history into proprietary accounts and gives you no full-text search over closed pages.
- **Traditional session extensions** store flat URL lists locally — good luck finding *"that SQLite WAL article I closed two weeks ago"* when you only remember a paragraph inside it.
- **Heavy self-hosted bookmark suites** require Postgres + Redis + Elasticsearch containers just to save browser tabs.

**TabVault** solves this with a single-file **SQLite FTS5** self-hosted server (zero external database, zero native `node-gyp` build, zero runtime npm dependencies) paired with a cross-browser **Manifest V3 extension** that also supports **zero-server sync via a private GitHub repo or WebDAV** with optional **AES-256-GCM end-to-end encryption**.

---

## Key Features

- **🗂️ Research Workspaces, Not Flat Lists** — Capture your Current Window, All Windows, or Active Tab into project workspaces with icons, colors, tags, and markdown research notes.
- **🎨 Native Tab Groups & Pinned Tabs Preserved** — Captures Chrome/Edge tab group titles & colors and restores entire workspaces cleanly into a new window or current window.
- **📄 Offline Full-Text Page Snapshots** — Extracts clean readable article text right in the browser before closing tabs to free RAM. Read archived pages anytime in the slide-over reader drawer.
- **⚡ Sub-10ms SQLite FTS5 Full-Text Search (English + CJK)** — Powered by Node.js built-in `node:sqlite` + FTS5 `trigram` tokenizer with automatic short-token fallback, BM25 ranking, and `<mark>` snippet highlighting across titles, URLs, domains, notes, tags, and full page text.
- **🔄 4 Flexible Sync Backends (Conflict-Safe LWW Merge)**
  1. **Local Only** — 100% offline in browser storage.
  2. **Self-Hosted TabVault Server** — 1-container Docker / Node.js server with Web Dashboard + SQLite FTS5.
  3. **GitHub Private Repo (Zero-Server)** — Syncs straight to a private GitHub repository via GitHub Contents API with Git commit history.
  4. **WebDAV (Zero-Server)** — Works with Nextcloud, OwnCloud, Alist, Synology NAS, or Jianguoyun.
- **🔐 Optional Client-Side E2EE** — WebCrypto **AES-256-GCM + PBKDF2-SHA256 (210,000 iterations)** encrypts bundles before leaving your browser for GitHub/WebDAV sync.
- **📦 Zero Lock-In Import & Export** — Import standard Chrome/Edge/Firefox `bookmarks.html` or TabVault JSON; export to JSON, Markdown Research Dossiers (`.md`), or Netscape Bookmarks HTML.

---

## Comparison

| Feature | TabVault | Browser Cloud Sync | Heavy Self-Hosted Suites | Local-Only Extensions |
| :--- | :---: | :---: | :---: | :---: |
| Preserves Tab Groups & Pinned Tabs | ✅ | ⚠️ Partial | ❌ | ✅ |
| Full-Text Search Over Page Body (EN + CJK) | ✅ SQLite FTS5 | ❌ | ⚠️ Needs Search Engine | ❌ |
| Zero External DB / Single-File Storage | ✅ `node:sqlite` | N/A | ❌ Postgres + Redis | ✅ |
| Zero-Server GitHub / WebDAV Sync + E2EE | ✅ AES-256-GCM | ❌ | ❌ | ❌ |
| Offline Page Reader & Workspace Notes | ✅ | ❌ | ⚠️ Varies | ❌ |
| Export to Markdown & Standard Bookmarks | ✅ | ⚠️ HTML only | ⚠️ Varies | ⚠️ JSON |

---

## Quick Start

### Option 1: Docker Compose (Recommended for Self-Hosting)

```bash
git clone https://github.com/kene220/tab-vault.git
cd tab-vault
docker compose up -d
```

Open **`http://localhost:8787`**. Your SQLite database is persisted in the `tabvault_data` volume (`/data/tabvault.db`).

> **Security Tip:** Uncomment `TABVAULT_TOKEN` in `docker-compose.yml` when exposing TabVault behind a reverse proxy (Caddy / Nginx / Traefik).

### Option 2: Run Locally with Node.js (≥ 22.13)

```bash
git clone https://github.com/kene220/tab-vault.git
cd tab-vault
npm install
npm run build
npm run seed   # Starts server at http://127.0.0.1:8787 with sample workspaces
```

CLI options:
```bash
node packages/server/dist/cli.js \
  --port 8787 \
  --host 0.0.0.0 \
  --db ./data/tabvault.db \
  --token your-secret-token
```

---

## Browser Extension

After running `npm run build` (or downloading the prebuilt zip from GitHub Releases / CI artifacts):

### Chrome / Edge / Brave / Arc / Opera
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `packages/extension/dist/chrome`.
4. Press `Alt+Shift+S` (or click the TabVault toolbar icon) to archive tabs or configure sync!

### Firefox (≥ 121)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `packages/extension/dist/firefox/manifest.json`.

---

## Architecture

```text
tab-vault/
├── packages/
│   ├── shared/      # Data schemas, LWW conflict merge, WebCrypto AES-256-GCM, MD/HTML export & import
│   ├── server/      # Zero-dependency Node.js server (node:sqlite FTS5 WAL + node:http + CLI)
│   └── extension/   # Cross-browser MV3 extension (Chrome/Edge + Firefox) with 4 sync adapters
├── web/             # Fast, zero-dependency Web Dashboard (Ctrl+K search, reader drawer, dark/light theme)
├── scripts/         # Extension ZIP packager
├── Dockerfile       # Multi-stage node:24-alpine image with non-root user & HEALTHCHECK
└── docker-compose.yml
```

### REST API Overview

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check & auth status |
| `GET` | `/api/stats` | Workspace, tab, indexed bytes, top domains & tags |
| `GET` | `/api/workspaces` | List active workspaces (`?tag=...`) |
| `POST` | `/api/workspaces` | Create or upsert a workspace |
| `GET/PATCH/DELETE` | `/api/workspaces/:id` | Get, update, or soft/hard delete workspace |
| `POST` | `/api/workspaces/:id/tabs` | Append tabs to an existing workspace |
| `PATCH/DELETE` | `/api/workspaces/:id/tabs/:tabId` | Update tab note/title or remove tab |
| `GET` | `/api/search?q=...` | Full-text FTS5 search (`workspaceId`, `tag`, `domain`, `hasNotes`) |
| `POST` | `/api/sync` | Bidirectional LWW sync endpoint for browser extensions |
| `GET` | `/api/export?format=json\|markdown\|html` | Export vault or single workspace |
| `POST` | `/api/import` | Import TabVault JSON or Chrome/Firefox Netscape Bookmarks HTML |

---

## Development & Testing

```bash
npm install
npm run typecheck          # Strict TypeScript check across all packages
npm run build              # Build shared, server, and Chrome/Firefox MV3 extensions
npm test                   # Run unit + SQLite FTS5 + HTTP API + E2EE sync tests
npm run package:extension  # Output release/tabvault-{chrome,firefox}-v<version>.zip
```

---

## License

[MIT](LICENSE) — free to self-host, modify, and contribute.
