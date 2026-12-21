import test from 'node:test';
import assert from 'node:assert/strict';
import { createTabVaultServer, TabVaultStore, buildDemoWorkspaces } from '../dist/server.js';

async function startTestServer(token = undefined) {
  const store = new TabVaultStore(':memory:');
  const server = createTabVaultServer({ store, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    store,
    server,
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      store.close();
    },
  };
}

test('SQLite FTS5 supports English trigram, CJK 3+ char, and CJK 2-char full-text search', () => {
  const store = new TabVaultStore(':memory:');
  for (const ws of buildDemoWorkspaces()) {
    store.upsertWorkspace(ws);
  }

  // English FTS5 trigram inside archived contentText
  const walHits = store.search({ q: 'Checkpointing' });
  assert.equal(walHits.length, 1);
  assert.match(walHits[0].snippet, /<mark>Checkpointing<\/mark>/i);

  // CJK 3-char FTS5 trigram search
  const cjkLongHits = store.search({ q: '自托管' });
  assert.ok(cjkLongHits.length >= 1);
  assert.match(cjkLongHits[0].snippet, /<mark>自托管<\/mark>/);

  // CJK 2-char short query fallback
  const cjkShortHits = store.search({ q: '标签' });
  assert.ok(cjkShortHits.length >= 1);

  // Filter by tag + hasNotes
  const filtered = store.search({ q: '', tag: 'sqlite', hasNotes: true });
  assert.ok(filtered.length >= 2);
  assert.ok(filtered.every((h) => h.tags.includes('sqlite') && h.note.length > 0));

  store.close();
});

test('HTTP API CRUD, Auth enforcement, Sync merge, Import & Export', async () => {
  const env = await startTestServer('super-secret-token');
  try {
    // Public health check works without auth
    const healthRes = await fetch(`${env.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.authRequired, true);

    // Protected route rejects missing token
    const unauthRes = await fetch(`${env.baseUrl}/api/workspaces`);
    assert.equal(unauthRes.status, 401);

    const headers = {
      Authorization: 'Bearer super-secret-token',
      'Content-Type': 'application/json',
    };

    // Create workspace
    const createRes = await fetch(`${env.baseUrl}/api/workspaces`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Rust Async Deep Dive',
        tags: ['rust', 'tokio'],
        tabs: [
          {
            url: 'https://tokio.rs/tokio/tutorial',
            title: 'Tokio Tutorial',
            contentText: 'Asynchronous runtime in Rust with work-stealing scheduler.',
            note: 'Read select! macro chapter',
          },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const { workspace } = await createRes.json();
    assert.equal(workspace.tabs.length, 1);

    // Search via API
    const searchRes = await fetch(`${env.baseUrl}/api/search?q=work-stealing`, { headers });
    assert.equal(searchRes.status, 200);
    const searchData = await searchRes.json();
    assert.equal(searchData.count, 1);
    assert.equal(searchData.hits[0].title, 'Tokio Tutorial');

    // Sync endpoint merges remote device workspace
    const syncRes = await fetch(`${env.baseUrl}/api/sync`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        deviceName: 'MacBook',
        workspaces: [
          {
            id: 'ws_from_mac',
            name: 'Homelab Notes',
            tags: ['homelab'],
            tabs: [{ url: 'https://caddyserver.com', title: 'Caddy' }],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncData = await syncRes.json();
    assert.equal(syncData.stats.total, 2);

    // Export Markdown
    const mdRes = await fetch(`${env.baseUrl}/api/export?format=markdown`, { headers });
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /Rust Async Deep Dive/);
    assert.match(mdText, /Homelab Notes/);

    // Import Netscape Bookmarks HTML
    const htmlPayload = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
      <DL><p>
        <DT><H3>Imported Folder</H3>
        <DL><p>
          <DT><A HREF="https://news.ycombinator.com">Hacker News</A>
        </DL><p>
      </DL><p>`;
    const importRes = await fetch(`${env.baseUrl}/api/import`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-token',
        'Content-Type': 'text/html',
      },
      body: htmlPayload,
    });
    assert.equal(importRes.status, 200);
    const importData = await importRes.json();
    assert.equal(importData.importedWorkspaces, 1);
    assert.equal(importData.importedTabs, 1);

    // Delete workspace (soft delete tombstone)
    const delRes = await fetch(`${env.baseUrl}/api/workspaces/${workspace.id}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delRes.status, 200);

    const statsRes = await fetch(`${env.baseUrl}/api/stats`, { headers });
    const stats = await statsRes.json();
    assert.equal(stats.totalWorkspaces, 2);
  } finally {
    await env.close();
  }
});

test('FTS5 snippets escape raw HTML (no stored XSS), composite tab keys work, and SQL tag filter paginates accurately', () => {
  const store = new TabVaultStore(':memory:');

  // 1. Stored XSS attempt in archived contentText
  store.upsertWorkspace({
    id: 'ws_xss',
    name: 'XSS Test',
    tags: ['sec'],
    tabs: [
      {
        id: 'tab_shared_id',
        url: 'https://example.com/xss',
        title: 'XSS Page',
        contentText: 'Before <img src=x onerror=alert(1)> SQLiteFTSTarget <script>evil()</script> after',
      },
    ],
  });

  const hits = store.search({ q: 'SQLiteFTSTarget' });
  assert.equal(hits.length, 1);
  assert.match(hits[0].snippet, /<mark>SQLiteFTSTarget<\/mark>/);
  assert.doesNotMatch(hits[0].snippet, /<img\b/i);
  assert.doesNotMatch(hits[0].snippet, /<script\b/i);
  assert.match(hits[0].snippet, /&lt;img/);

  // 2. Duplicate tab ID across two different workspaces does not collide
  store.upsertWorkspace({
    id: 'ws_second',
    name: 'Second Workspace',
    tags: ['needle'],
    tabs: [
      {
        id: 'tab_shared_id',
        url: 'https://example.com/second',
        title: 'Same Tab ID Different Space',
        contentText: 'unique marker alpha',
      },
    ],
  });
  assert.equal(store.getWorkspace('ws_xss').tabs.length, 1);
  assert.equal(store.getWorkspace('ws_second').tabs.length, 1);

  // 3. Many newer untagged workspaces do not push a tagged workspace out of SQL LIMIT
  for (let i = 0; i < 30; i++) {
    store.upsertWorkspace({
      id: `ws_noise_${i}`,
      name: `Noise ${i}`,
      tags: ['noise'],
      tabs: [{ url: `https://noise.example/${i}`, title: `Noise ${i}` }],
    });
  }
  const tagHits = store.search({ q: '', tag: 'needle', limit: 5 });
  assert.equal(tagHits.length, 1);
  assert.equal(tagHits[0].workspaceId, 'ws_second');

  store.close();
});

test('HTTP security hardening: no query token, CSP headers, HEAD support, 400 on bad URI & unsafe URL', async () => {
  const env = await startTestServer('hardened-secret');
  try {
    // Health endpoint hides counts when auth is enabled
    const health = await (await fetch(`${env.baseUrl}/api/health`)).json();
    assert.equal(health.authRequired, true);
    assert.equal(health.workspaces, undefined);

    // Query ?token= must be rejected
    const qRes = await fetch(`${env.baseUrl}/api/workspaces?token=hardened-secret`);
    assert.equal(qRes.status, 401);

    // Malformed percent-encoding returns 400 instead of 500
    const badUriRes = await fetch(`${env.baseUrl}/api/workspaces/%E0%A4%A`, {
      headers: { Authorization: 'Bearer hardened-secret' },
    });
    assert.equal(badUriRes.status, 400);

    // HEAD / returns 200 with CSP and X-Frame-Options and empty body
    const headRes = await fetch(`${env.baseUrl}/`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.ok(headRes.headers.get('content-security-policy'));
    assert.equal(headRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(await headRes.text(), '');

    // Reject javascript: tab URL on append
    const created = await (
      await fetch(`${env.baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer hardened-secret',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: 'Safe Space', tabs: [] }),
      })
    ).json();

    const jsTabRes = await fetch(`${env.baseUrl}/api/workspaces/${created.workspace.id}/tabs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer hardened-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tab: { url: 'javascript:alert(1)', title: 'Nope' } }),
    });
    assert.equal(jsTabRes.status, 400);
  } finally {
    await env.close();
  }
});
