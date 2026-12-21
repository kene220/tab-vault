import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptVaultPayload,
  deduplicateWorkspaceTabs,
  encryptVaultPayload,
  exportWorkspacesToNetscapeHtml,
  exportWorkspaceToMarkdown,
  importNetscapeHtmlToWorkspaces,
  isEncryptedEnvelope,
  mergeVaultBundles,
  normalizeWorkspace,
} from '../dist/index.js';

test('AES-256-GCM encryption & decryption round-trip and wrong passphrase rejection', async () => {
  const payload = {
    schemaVersion: 1,
    exportedAt: '2026-12-21T00:00:00.000Z',
    workspaces: [{ id: 'ws_1', name: 'Secret Research 机密笔记', tabs: [] }],
  };

  const envelope = await encryptVaultPayload(payload, 'strong-passphrase-123');
  assert.equal(isEncryptedEnvelope(envelope), true);
  assert.equal(envelope.algorithm, 'AES-GCM');

  const decrypted = await decryptVaultPayload(envelope, 'strong-passphrase-123');
  assert.deepEqual(decrypted, payload);

  await assert.rejects(
    () => decryptVaultPayload(envelope, 'wrong-passphrase'),
    /Failed to decrypt vault/,
  );
});

test('LWW merge resolves updates and preserves deletion tombstones', () => {
  const local = {
    schemaVersion: 1,
    exportedAt: '2026-12-21T10:00:00.000Z',
    workspaces: [
      normalizeWorkspace({
        id: 'ws_shared',
        name: 'Old Local Name',
        updatedAt: '2026-12-21T08:00:00.000Z',
        tabs: [],
      }),
      normalizeWorkspace({
        id: 'ws_deleted',
        name: 'Deleted on Local',
        updatedAt: '2026-12-21T09:30:00.000Z',
        deletedAt: '2026-12-21T09:30:00.000Z',
        tabs: [],
      }),
    ],
  };

  const remote = {
    schemaVersion: 1,
    exportedAt: '2026-12-21T10:00:00.000Z',
    workspaces: [
      normalizeWorkspace({
        id: 'ws_shared',
        name: 'Newer Remote Name',
        updatedAt: '2026-12-21T09:00:00.000Z',
        tabs: [],
      }),
      normalizeWorkspace({
        id: 'ws_deleted',
        name: 'Older Remote Copy',
        updatedAt: '2026-12-21T08:00:00.000Z',
        deletedAt: null,
        tabs: [],
      }),
      normalizeWorkspace({
        id: 'ws_remote_only',
        name: 'From Laptop',
        updatedAt: '2026-12-21T09:45:00.000Z',
        tabs: [],
      }),
    ],
  };

  const { merged, stats } = mergeVaultBundles(local, remote, 'Desktop');
  assert.equal(stats.addedFromRemote, 1);
  assert.equal(stats.updatedFromRemote, 1);
  assert.equal(stats.keptLocal, 1);
  assert.equal(stats.total, 2);

  const shared = merged.workspaces.find((w) => w.id === 'ws_shared');
  assert.equal(shared.name, 'Newer Remote Name');

  const deleted = merged.workspaces.find((w) => w.id === 'ws_deleted');
  assert.ok(deleted.deletedAt);
});

test('deduplicateWorkspaceTabs merges duplicate URLs keeping richer content & notes', () => {
  const ws = normalizeWorkspace({
    id: 'ws_dedupe',
    name: 'Dedup Test',
    tabs: [
      {
        id: 't1',
        url: 'https://sqlite.org/fts5.html#section1',
        title: 'FTS5',
        domain: 'sqlite.org',
        position: 0,
        note: 'Great doc',
        contentText: 'short',
        savedAt: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 't2',
        url: 'https://sqlite.org/fts5.html#section2',
        title: 'FTS5 Full',
        domain: 'sqlite.org',
        pinned: true,
        position: 1,
        note: '',
        contentText: 'much longer extracted page content for fts5 indexing',
        savedAt: '2026-12-21T00:01:00.000Z',
      },
    ],
  });

  const result = deduplicateWorkspaceTabs(ws);
  assert.equal(result.tabs.length, 1);
  assert.equal(result.tabs[0].pinned, true);
  assert.equal(result.tabs[0].note, 'Great doc');
  assert.match(result.tabs[0].contentText, /much longer/);
});

test('Markdown & Netscape Bookmark HTML export/import round-trip', () => {
  const ws = normalizeWorkspace({
    id: 'ws_export',
    name: 'DevOps Stack',
    tags: ['docker', 'caddy'],
    notes: 'Remember to set WAL mode.',
    tabs: [
      {
        id: 't1',
        url: 'https://caddyserver.com/docs/',
        title: 'Caddy Docs',
        domain: 'caddyserver.com',
        groupTitle: 'Proxy',
        groupColor: 'blue',
        position: 0,
        note: 'Automatic HTTPS',
        excerpt: 'Caddy obtains TLS certificates automatically.',
        savedAt: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  const md = exportWorkspaceToMarkdown(ws);
  assert.match(md, /# 🗂️ DevOps Stack/);
  assert.match(md, /## Proxy/);
  assert.match(md, /Automatic HTTPS/);

  const html = exportWorkspacesToNetscapeHtml([ws]);
  assert.match(html, /NETSCAPE-Bookmark-file-1/);

  const imported = importNetscapeHtmlToWorkspaces(html);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].name, 'DevOps Stack');
  assert.equal(imported[0].tabs.length, 1);
  assert.equal(imported[0].tabs[0].url, 'https://caddyserver.com/docs/');
});

test('sanitizes unsafe URLs, CSS colors, Markdown parentheses URLs, and single-quoted Netscape HTML', () => {
  const ws = normalizeWorkspace({
    id: 'ws_sec',
    name: 'Security Check',
    color: 'red; background-image: url(evil)',
    tabs: [
      {
        id: 'bad',
        url: 'javascript:alert(1)',
        title: 'Bad',
        domain: 'bad',
        position: 0,
        savedAt: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 'wiki',
        url: 'https://en.wikipedia.org/wiki/Rust_(programming_language)',
        title: 'Rust [Lang]',
        domain: 'en.wikipedia.org',
        position: 1,
        savedAt: '2026-12-21T00:00:00.000Z',
      },
    ],
  });

  assert.equal(ws.color, '#6366f1');
  assert.equal(ws.tabs.length, 1);
  assert.equal(ws.tabs[0].id, 'wiki');

  const md = exportWorkspaceToMarkdown(ws);
  assert.match(md, /\[Rust \\\[Lang\\\]\]\(<https:\/\/en\.wikipedia\.org\/wiki\/Rust_\(programming_language\)>\)/);

  const singleQuoted = `<DL><H3>Single</H3><DL><A HREF='https://example.org/a' ADD_DATE='1700000000000'>Example</A></DL></DL>`;
  const parsed = importNetscapeHtmlToWorkspaces(singleQuoted);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].tabs[0].url, 'https://example.org/a');
});
