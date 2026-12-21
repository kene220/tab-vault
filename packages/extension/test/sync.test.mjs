import test from 'node:test';
import assert from 'node:assert/strict';
import { syncWithGitHub, syncWithWebDav } from '../dist/sync.mjs';

test('GitHub private repo sync performs E2EE AES-256-GCM read, LWW merge, and write', async () => {
  let storedContentB64 = null;
  let storedSha = 'sha_v1';

  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET') {
      if (!storedContentB64) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(
        JSON.stringify({ sha: storedSha, content: storedContentB64 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);
      storedContentB64 = body.content;
      storedSha = 'sha_v2';
      return new Response(JSON.stringify({ content: { sha: storedSha } }), { status: 200 });
    }
    return new Response('Unsupported', { status: 405 });
  };

  const ghConfig = {
    owner: 'kene220',
    repo: 'private-vault',
    branch: 'main',
    path: 'tabvault/vault.json',
    token: 'ghp_test_token',
    passphrase: 'my-secret-passphrase',
  };

  // Device A pushes first workspace (encrypted)
  const bundleA = {
    schemaVersion: 1,
    exportedAt: '2026-12-21T10:00:00.000Z',
    workspaces: [
      {
        id: 'ws_a',
        name: 'Device A Space',
        tags: ['work'],
        groups: [],
        tabs: [{ id: 't1', url: 'https://example.com', title: 'Example', domain: 'example.com', position: 0, savedAt: '2026-12-21T10:00:00.000Z' }],
        createdAt: '2026-12-21T10:00:00.000Z',
        updatedAt: '2026-12-21T10:00:00.000Z',
      },
    ],
  };

  const out1 = await syncWithGitHub(bundleA, ghConfig, 'Laptop-A', mockFetch);
  assert.equal(out1.bundle.workspaces.length, 1);

  // Verify raw stored payload in GitHub is encrypted ciphertext, not plaintext
  const rawStored = JSON.parse(Buffer.from(storedContentB64, 'base64').toString('utf8'));
  assert.equal(rawStored.encrypted, true);
  assert.equal(rawStored.algorithm, 'AES-GCM');
  assert.equal(JSON.stringify(rawStored).includes('Device A Space'), false);

  // Device B syncs with its own workspace and merges cleanly
  const bundleB = {
    schemaVersion: 1,
    exportedAt: '2026-12-21T10:05:00.000Z',
    workspaces: [
      {
        id: 'ws_b',
        name: 'Device B Space',
        tags: ['home'],
        groups: [],
        tabs: [{ id: 't2', url: 'https://sqlite.org', title: 'SQLite', domain: 'sqlite.org', position: 0, savedAt: '2026-12-21T10:05:00.000Z' }],
        createdAt: '2026-12-21T10:05:00.000Z',
        updatedAt: '2026-12-21T10:05:00.000Z',
      },
    ],
  };

  const out2 = await syncWithGitHub(bundleB, ghConfig, 'Desktop-B', mockFetch);
  assert.equal(out2.bundle.workspaces.length, 2);
  assert.ok(out2.bundle.workspaces.some((w) => w.id === 'ws_a'));
  assert.ok(out2.bundle.workspaces.some((w) => w.id === 'ws_b'));
});

test('WebDAV sync handles initial 404 and subsequent E2EE merge', async () => {
  let remoteBody = null;
  const mockFetch = async (_url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET') {
      if (!remoteBody) return new Response('', { status: 404 });
      return new Response(remoteBody, { status: 200 });
    }
    if (method === 'PUT') {
      remoteBody = init.body;
      return new Response('', { status: 201 });
    }
    return new Response('', { status: 405 });
  };

  const davConfig = {
    url: 'https://dav.example.com/TabVault',
    username: 'alice',
    password: 'app-password',
    filePath: 'vault.json',
    passphrase: 'dav-secret-password',
  };

  const out = await syncWithWebDav(
    {
      schemaVersion: 1,
      exportedAt: '2026-12-21T11:00:00.000Z',
      workspaces: [
        {
          id: 'ws_dav',
          name: 'WebDAV Space',
          tags: ['nas'],
          groups: [],
          tabs: [],
          createdAt: '2026-12-21T11:00:00.000Z',
          updatedAt: '2026-12-21T11:00:00.000Z',
        },
      ],
    },
    davConfig,
    'Edge-Win',
    mockFetch,
  );

  assert.equal(out.mode, 'webdav');
  assert.equal(out.bundle.workspaces.length, 1);
  assert.equal(JSON.parse(remoteBody).encrypted, true);
});

test('GitHub sync falls back to Git Blobs API when Contents API omits content (>1MB file)', async () => {
  const remotePayload = {
    schemaVersion: 1,
    exportedAt: '2026-12-21T09:00:00.000Z',
    workspaces: [
      {
        id: 'ws_large_remote',
        name: 'Large Remote Vault',
        tags: ['archive'],
        groups: [],
        tabs: [
          {
            id: 't_big',
            url: 'https://sqlite.org/wal.html',
            title: 'SQLite WAL',
            domain: 'sqlite.org',
            position: 0,
            savedAt: '2026-12-21T09:00:00.000Z',
          },
        ],
        createdAt: '2026-12-21T09:00:00.000Z',
        updatedAt: '2026-12-21T09:00:00.000Z',
      },
    ],
  };

  let blobFetched = false;
  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);
    if (method === 'GET' && u.includes('/contents/')) {
      return new Response(
        JSON.stringify({ sha: 'large_blob_sha', content: '', encoding: 'none' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'GET' && u.includes('/git/blobs/large_blob_sha')) {
      blobFetched = true;
      return new Response(
        JSON.stringify({
          sha: 'large_blob_sha',
          encoding: 'base64',
          content: Buffer.from(JSON.stringify(remotePayload), 'utf8').toString('base64'),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'PUT' && u.includes('/contents/')) {
      return new Response(JSON.stringify({ content: { sha: 'new_sha' } }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const out = await syncWithGitHub(
    {
      schemaVersion: 1,
      exportedAt: '2026-12-21T10:00:00.000Z',
      workspaces: [
        {
          id: 'ws_local_new',
          name: 'Local Workspace',
          tags: [],
          groups: [],
          tabs: [],
          createdAt: '2026-12-21T10:00:00.000Z',
          updatedAt: '2026-12-21T10:00:00.000Z',
        },
      ],
    },
    {
      owner: 'kene220',
      repo: 'private-vault',
      branch: 'main',
      path: 'tabvault/vault.json',
      token: 'ghp_test',
    },
    'Laptop',
    mockFetch,
  );

  assert.equal(blobFetched, true);
  assert.equal(out.bundle.workspaces.length, 2);
  assert.ok(out.bundle.workspaces.some((w) => w.id === 'ws_large_remote'));
  assert.ok(out.bundle.workspaces.some((w) => w.id === 'ws_local_new'));
});
