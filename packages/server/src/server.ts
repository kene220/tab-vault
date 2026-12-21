import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exportVaultToMarkdown,
  exportWorkspacesToNetscapeHtml,
  exportWorkspaceToMarkdown,
  importNetscapeHtmlToWorkspaces,
  type SavedTab,
  type VaultBundle,
  type Workspace,
} from '@tabvault/shared';
import { TabVaultStore } from './db.js';
import { buildDemoWorkspaces } from './demo.js';

export interface TabVaultServerOptions {
  store: TabVaultStore;
  token?: string;
  webDir?: string;
  maxBodyBytes?: number;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function defaultWebDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // packages/server/dist -> ../../../web
  const candidate = path.resolve(here, '../../../web');
  if (fs.existsSync(candidate)) return candidate;
  // packages/server/src -> ../../../web
  return path.resolve(process.cwd(), 'web');
}

const SERVER_VERSION = (() => {
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version || '1.0.1';
  } catch {
    return '1.0.1';
  }
})();

function setCommonHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-TabVault-Token',
  );
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  setCommonHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendText(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  downloadFilename?: string,
): void {
  setCommonHeaders(res);
  const headers: Record<string, string> = { 'Content-Type': contentType };
  if (downloadFilename) {
    headers['Content-Disposition'] = `attachment; filename="${downloadFilename}"`;
  }
  res.writeHead(status, headers);
  res.end(body);
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', reject);
  });
}

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAuthorized(req: IncomingMessage, expectedToken?: string): boolean {
  if (!expectedToken) return true;
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const customHeader = typeof req.headers['x-tabvault-token'] === 'string'
    ? req.headers['x-tabvault-token'].trim()
    : '';
  const candidate = bearer || customHeader;
  if (!candidate) return false;
  return timingSafeEquals(candidate, expectedToken);
}

function serveStaticFile(
  webDir: string,
  pathname: string,
  method: string,
  res: ServerResponse,
): boolean {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decodedPath.includes('\0')) return false;

  const webRoot = path.resolve(webDir);
  const cleanRel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const resolved = path.resolve(webRoot, cleanRel);
  if (resolved !== webRoot && !resolved.startsWith(webRoot + path.sep)) {
    return false;
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for non-API routes
    filePath = path.join(webRoot, 'index.html');
    if (!fs.existsSync(filePath)) return false;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(filePath);
  setCommonHeaders(res);
  const headers: Record<string, string | number> = {
    'Content-Type': contentType,
    'Content-Length': content.byteLength,
  };
  if (ext === '.html') {
    headers['Content-Security-Policy'] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'";
  }
  res.writeHead(200, headers);
  if (method === 'HEAD') {
    res.end();
  } else {
    res.end(content);
  }
  return true;
}

export function createTabVaultServer(options: TabVaultServerOptions): http.Server {
  const { store, token } = options;
  const webDir = options.webDir || defaultWebDir();
  const maxBodyBytes = options.maxBodyBytes ?? 25 * 1024 * 1024;

  return http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      if (method === 'OPTIONS') {
        setCommonHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      // Public health endpoint (omits vault counts when token auth is enabled)
      if ((method === 'GET' || method === 'HEAD') && pathname === '/api/health') {
        const payload: Record<string, unknown> = {
          status: 'ok',
          service: 'tab-vault',
          version: SERVER_VERSION,
          authRequired: Boolean(token),
        };
        if (!token) {
          const stats = store.getStats();
          payload.workspaces = stats.totalWorkspaces;
          payload.tabs = stats.totalTabs;
        }
        setCommonHeaders(res);
        const body = JSON.stringify(payload);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(method === 'HEAD' ? undefined : body);
        return;
      }

      // All other /api/* endpoints require auth if token is configured
      if (pathname.startsWith('/api/')) {
        if (!isAuthorized(req, token)) {
          sendJson(res, 401, {
            error: 'Unauthorized',
            message: 'Missing or invalid Bearer / X-TabVault-Token.',
          });
          return;
        }

        // GET /api/stats
        if (method === 'GET' && pathname === '/api/stats') {
          sendJson(res, 200, store.getStats());
          return;
        }

        // GET /api/workspaces
        if (method === 'GET' && pathname === '/api/workspaces') {
          const includeDeleted = url.searchParams.get('includeDeleted') === '1';
          const includeContent = url.searchParams.get('includeContent') !== '0';
          const tag = url.searchParams.get('tag') || undefined;
          const workspaces = store.listWorkspaces({ includeDeleted, includeContent, tag });
          sendJson(res, 200, { workspaces });
          return;
        }

        // POST /api/workspaces
        if (method === 'POST' && pathname === '/api/workspaces') {
          const raw = await readBody(req, maxBodyBytes);
          const payload = JSON.parse(raw || '{}') as Partial<Workspace>;
          if (!payload.name || typeof payload.name !== 'string') {
            sendJson(res, 400, { error: 'Workspace name is required.' });
            return;
          }
          const deduplicate = url.searchParams.get('dedupe') !== '0';
          const saved = store.upsertWorkspace(payload as Partial<Workspace> & { name: string }, {
            deduplicate,
          });
          sendJson(res, 201, { workspace: saved });
          return;
        }

        // /api/workspaces/:id/tabs/:tabId
        const tabMatch = /^\/api\/workspaces\/([^/]+)\/tabs\/([^/]+)$/.exec(pathname);
        if (tabMatch) {
          const workspaceId = decodeURIComponent(tabMatch[1]);
          const tabId = decodeURIComponent(tabMatch[2]);
          if (method === 'PATCH') {
            const raw = await readBody(req, maxBodyBytes);
            const patch = JSON.parse(raw || '{}') as Partial<SavedTab>;
            const updated = store.updateTab(workspaceId, tabId, patch);
            if (!updated) {
              sendJson(res, 404, { error: 'Workspace or tab not found.' });
              return;
            }
            sendJson(res, 200, { workspace: updated });
            return;
          }
          if (method === 'DELETE') {
            const updated = store.deleteTab(workspaceId, tabId);
            if (!updated) {
              sendJson(res, 404, { error: 'Workspace or tab not found.' });
              return;
            }
            sendJson(res, 200, { workspace: updated });
            return;
          }
        }

        // POST /api/workspaces/:id/tabs
        const tabsCollectionMatch = /^\/api\/workspaces\/([^/]+)\/tabs$/.exec(pathname);
        if (tabsCollectionMatch && method === 'POST') {
          const workspaceId = decodeURIComponent(tabsCollectionMatch[1]);
          const raw = await readBody(req, maxBodyBytes);
          const payload = JSON.parse(raw || '{}') as {
            tabs?: Array<Partial<SavedTab> & { url: string }>;
            tab?: Partial<SavedTab> & { url: string };
          };
          const toAdd = Array.isArray(payload.tabs)
            ? payload.tabs
            : payload.tab
              ? [payload.tab]
              : [];
          if (toAdd.length === 0) {
            sendJson(res, 400, { error: 'Provide `tab` or non-empty `tabs` array.' });
            return;
          }
          const updated = store.appendTabs(workspaceId, toAdd, true);
          if (!updated) {
            sendJson(res, 404, { error: 'Workspace not found.' });
            return;
          }
          sendJson(res, 200, { workspace: updated });
          return;
        }

        // /api/workspaces/:id
        const wsMatch = /^\/api\/workspaces\/([^/]+)$/.exec(pathname);
        if (wsMatch) {
          const id = decodeURIComponent(wsMatch[1]);
          if (method === 'GET') {
            const ws = store.getWorkspace(id);
            if (!ws) {
              sendJson(res, 404, { error: 'Workspace not found.' });
              return;
            }
            sendJson(res, 200, { workspace: ws });
            return;
          }
          if (method === 'PATCH') {
            const raw = await readBody(req, maxBodyBytes);
            const patch = JSON.parse(raw || '{}') as Partial<Workspace>;
            const updated = store.patchWorkspace(id, patch);
            if (!updated) {
              sendJson(res, 404, { error: 'Workspace not found.' });
              return;
            }
            sendJson(res, 200, { workspace: updated });
            return;
          }
          if (method === 'DELETE') {
            const hard = url.searchParams.get('hard') === '1';
            const ok = store.deleteWorkspace(id, { hard });
            if (!ok) {
              sendJson(res, 404, { error: 'Workspace not found.' });
              return;
            }
            sendJson(res, 200, { deleted: true, id, hard });
            return;
          }
        }

        // GET /api/search
        if (method === 'GET' && pathname === '/api/search') {
          const q = url.searchParams.get('q') || '';
          const workspaceId = url.searchParams.get('workspaceId') || undefined;
          const tag = url.searchParams.get('tag') || undefined;
          const domain = url.searchParams.get('domain') || undefined;
          const hasNotes = url.searchParams.get('hasNotes') === '1';
          const limit = Number(url.searchParams.get('limit') || '40');
          const offset = Number(url.searchParams.get('offset') || '0');

          const hits = store.search({
            q,
            workspaceId,
            tag,
            domain,
            hasNotes,
            limit: Number.isFinite(limit) ? limit : 40,
            offset: Number.isFinite(offset) ? offset : 0,
          });
          sendJson(res, 200, { q, count: hits.length, hits });
          return;
        }

        // POST /api/sync
        if (method === 'POST' && pathname === '/api/sync') {
          const raw = await readBody(req, maxBodyBytes);
          const incoming = JSON.parse(raw || '{}') as Partial<VaultBundle>;
          const bundle: VaultBundle = {
            schemaVersion: 1,
            exportedAt: incoming.exportedAt || new Date().toISOString(),
            deviceName: incoming.deviceName,
            workspaces: Array.isArray(incoming.workspaces) ? incoming.workspaces : [],
          };
          const result = store.mergeBundle(bundle);
          sendJson(res, 200, result);
          return;
        }

        // GET /api/export?format=json|markdown|html&workspaceId=...
        if (method === 'GET' && pathname === '/api/export') {
          const format = (url.searchParams.get('format') || 'json').toLowerCase();
          const workspaceId = url.searchParams.get('workspaceId');
          const workspaces = workspaceId
            ? [store.getWorkspace(workspaceId)].filter((w): w is Workspace => Boolean(w))
            : store.listWorkspaces({ includeDeleted: false, includeContent: true });

          if (format === 'markdown' || format === 'md') {
            const md =
              workspaceId && workspaces.length === 1
                ? exportWorkspaceToMarkdown(workspaces[0])
                : exportVaultToMarkdown(workspaces);
            sendText(res, 200, 'text/markdown; charset=utf-8', md, 'tabvault-export.md');
            return;
          }

          if (format === 'html' || format === 'bookmarks') {
            const html = exportWorkspacesToNetscapeHtml(workspaces);
            sendText(res, 200, 'text/html; charset=utf-8', html, 'tabvault-bookmarks.html');
            return;
          }

          const bundle: VaultBundle = {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            workspaces,
          };
          sendText(
            res,
            200,
            'application/json; charset=utf-8',
            JSON.stringify(bundle, null, 2),
            'tabvault-bundle.json',
          );
          return;
        }

        // POST /api/import (JSON bundle OR Netscape Bookmarks HTML)
        if (method === 'POST' && pathname === '/api/import') {
          const raw = await readBody(req, maxBodyBytes);
          const contentType = (req.headers['content-type'] || '').toLowerCase();
          const trimmed = raw.trim();

          if (
            contentType.includes('text/html') ||
            trimmed.startsWith('<!DOCTYPE NETSCAPE-Bookmark') ||
            trimmed.includes('<DL>')
          ) {
            const workspaces = importNetscapeHtmlToWorkspaces(raw);
            for (const ws of workspaces) {
              store.upsertWorkspace(ws, { deduplicate: true });
            }
            sendJson(res, 200, {
              format: 'netscape-html',
              importedWorkspaces: workspaces.length,
              importedTabs: workspaces.reduce((sum, w) => sum + w.tabs.length, 0),
            });
            return;
          }

          const parsed = JSON.parse(raw || '{}') as Partial<VaultBundle> & {
            workspace?: Workspace;
          };
          const incomingWorkspaces = Array.isArray(parsed.workspaces)
            ? parsed.workspaces
            : parsed.workspace
              ? [parsed.workspace]
              : [];

          if (incomingWorkspaces.length === 0) {
            sendJson(res, 400, { error: 'No valid workspaces found in import payload.' });
            return;
          }

          const { stats } = store.mergeBundle({
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            workspaces: incomingWorkspaces,
          });

          sendJson(res, 200, {
            format: 'tabvault-json',
            importedWorkspaces: incomingWorkspaces.length,
            stats,
          });
          return;
        }

        // POST /api/demo/seed
        if (method === 'POST' && pathname === '/api/demo/seed') {
          const demos = buildDemoWorkspaces();
          for (const ws of demos) {
            store.upsertWorkspace(ws);
          }
          sendJson(res, 200, { seeded: demos.length, stats: store.getStats() });
          return;
        }

        sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
        return;
      }

      // Serve Web Dashboard static assets
      if (method === 'GET' || method === 'HEAD') {
        if (serveStaticFile(webDir, pathname, method, res)) {
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      const status =
        error.statusCode ||
        (error instanceof SyntaxError || error instanceof URIError ? 400 : 500);
      sendJson(res, status, {
        error:
          error instanceof SyntaxError
            ? 'Invalid JSON payload'
            : error instanceof URIError
              ? 'Malformed URL encoding'
              : error.message || 'Internal Server Error',
      });
    }
  });
}

export { TabVaultStore } from './db.js';
export { buildDemoWorkspaces } from './demo.js';
