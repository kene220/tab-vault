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
