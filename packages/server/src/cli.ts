#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTabVaultServer, TabVaultStore, buildDemoWorkspaces } from './server.js';

const VERSION = (() => {
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version || '1.0.1';
  } catch {
    return '1.0.1';
  }
})();

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function printHelp(): void {
  console.log(`
TabVault v${VERSION} — Zero-ops self-hosted research workspace & full-text tab archive

Usage:
  tabvault [options]

Options:
  --port <port>      HTTP port (default: 8787, env: PORT)
  --host <host>      Bind address (default: 127.0.0.1, env: HOST)
  --db <path>        SQLite database path (default: ./data/tabvault.db, env: TABVAULT_DB)
  --token <secret>   Optional API Bearer token (env: TABVAULT_TOKEN)
  --seed-demo        Seed demo workspaces if database is empty
  --version          Print version
  --help             Show this help
`);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  printHelp();
  process.exit(0);
}
if (args.version) {
  console.log(`tab-vault ${VERSION}`);
  process.exit(0);
}

const portRaw = args.port ?? process.env.PORT ?? '8787';
const port = Number(portRaw);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`[TabVault] Invalid --port value "${portRaw}". Expected an integer between 1 and 65535.`);
  process.exit(1);
}

const host = String(args.host || process.env.HOST || '127.0.0.1');
const dbPath = String(args.db || process.env.TABVAULT_DB || path.resolve(process.cwd(), 'data/tabvault.db'));
const token = typeof args.token === 'string'
  ? args.token
  : process.env.TABVAULT_TOKEN || undefined;

const store = new TabVaultStore(dbPath);

if (args['seed-demo'] && store.getStats().totalWorkspaces === 0) {
  const demos = buildDemoWorkspaces();
  for (const ws of demos) {
    store.upsertWorkspace(ws);
  }
  console.log(`[TabVault] Seeded ${demos.length} demo workspaces.`);
}

const server = createTabVaultServer({ store, token });

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[TabVault] Port ${port} is already in use on ${host}. Try passing --port <other>.`);
  } else {
    console.error(`[TabVault] Failed to start server: ${err.message}`);
  }
  store.close();
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`\n  🗂️  TabVault Server v${VERSION}`);
  console.log(`  ─────────────────────────────────────────────`);
  console.log(`  Dashboard : http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`  Database  : ${dbPath}`);
  console.log(`  Auth      : ${token ? 'Enabled (Bearer / X-TabVault-Token)' : 'Disabled (local mode)'}`);
  console.log(`  ─────────────────────────────────────────────\n`);
});

const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
