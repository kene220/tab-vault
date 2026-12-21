import {
  decryptVaultPayload,
  encryptVaultPayload,
  isEncryptedEnvelope,
  mergeVaultBundles,
  type EncryptedEnvelope,
  type SyncConfig,
  type VaultBundle,
} from '@tabvault/shared';

export interface SyncOutcome {
  bundle: VaultBundle;
  mode: SyncConfig['mode'];
  syncedAt: string;
  summary: string;
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  const CHUNK_SIZE = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE)));
  }
  return btoa(chunks.join(''));
}

function decodeUtf8Base64(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function decodePossiblyEncryptedBundle(
  rawJson: unknown,
  passphrase?: string,
): Promise<VaultBundle> {
  if (isEncryptedEnvelope(rawJson)) {
    if (!passphrase) {
      throw new Error('Remote vault is encrypted. Enter your sync passphrase to decrypt.');
    }
    return decryptVaultPayload<VaultBundle>(rawJson, passphrase);
  }
  const b = rawJson as Partial<VaultBundle>;
  return {
    schemaVersion: 1,
    exportedAt: b.exportedAt || new Date().toISOString(),
    deviceName: b.deviceName,
    workspaces: Array.isArray(b.workspaces) ? b.workspaces : [],
  };
}

async function encodePossiblyEncryptedBundle(
  bundle: VaultBundle,
  passphrase?: string,
): Promise<VaultBundle | EncryptedEnvelope> {
  if (passphrase && passphrase.trim()) {
    return encryptVaultPayload(bundle, passphrase.trim());
  }
  return bundle;
}

export async function syncWithServer(
  localBundle: VaultBundle,
  config: NonNullable<SyncConfig['server']>,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncOutcome> {
  const baseUrl = config.url.trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('Server URL is required.');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.token?.trim()) {
    headers['Authorization'] = `Bearer ${config.token.trim()}`;
  }

  const res = await fetchImpl(`${baseUrl}/api/sync`, {
    method: 'POST',
    headers,
    body: JSON.stringify(localBundle),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Server sync failed (${res.status}): ${errText || res.statusText}`);
  }

  const data = (await res.json()) as {
    bundle: VaultBundle;
    stats?: { addedFromRemote: number; updatedFromRemote: number; total: number };
  };

  return {
    bundle: data.bundle,
    mode: 'server',
    syncedAt: new Date().toISOString(),
    summary: `Synced with server (${data.stats?.total ?? data.bundle.workspaces.length} spaces)`,
  };
}

export async function syncWithGitHub(
  localBundle: VaultBundle,
  config: NonNullable<SyncConfig['github']>,
  deviceName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncOutcome> {
  const { owner, repo, token } = config;
  const branch = (config.branch || 'main').trim();
  const filePath = (config.path || 'tabvault/vault.json').replace(/^\/+/, '');
  if (!owner || !repo || !token) {
    throw new Error('GitHub owner, repo, and personal access token are required.');
  }

  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const authHeaders: Record<string, string> = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  let remoteSha: string | undefined;
  let remoteBundle: VaultBundle = {
    schemaVersion: 1,
    exportedAt: new Date(0).toISOString(),
    workspaces: [],
  };

  const getRes = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
    method: 'GET',
    headers: authHeaders,
  });

  if (getRes.ok) {
    const fileMeta = (await getRes.json()) as {
      sha?: string;
      content?: string;
      encoding?: string;
    };
    remoteSha = fileMeta.sha;
    let rawContentB64 = fileMeta.content || '';

    // GitHub Contents API omits `content` (encoding: "none") for files > 1 MB;
    // fall back to the Git Blobs API so large vaults never silently overwrite remote data.
    if ((!rawContentB64 || fileMeta.encoding === 'none') && remoteSha) {
      const blobUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(remoteSha)}`;
      const blobRes = await fetchImpl(blobUrl, { method: 'GET', headers: authHeaders });
      if (!blobRes.ok) {
        const errText = await blobRes.text().catch(() => '');
        throw new Error(`GitHub blob read failed (${blobRes.status}): ${errText}`);
      }
      const blobData = (await blobRes.json()) as { content?: string };
      rawContentB64 = blobData.content || '';
    }

    if (rawContentB64) {
      const parsed = JSON.parse(decodeUtf8Base64(rawContentB64));
      remoteBundle = await decodePossiblyEncryptedBundle(parsed, config.passphrase);
    }
  } else if (getRes.status !== 404) {
    const errText = await getRes.text().catch(() => '');
    throw new Error(`GitHub read failed (${getRes.status}): ${errText}`);
  }

  const { merged, stats } = mergeVaultBundles(localBundle, remoteBundle, deviceName);
  const payloadToWrite = await encodePossiblyEncryptedBundle(merged, config.passphrase);
  const serialized = JSON.stringify(payloadToWrite, null, 2);

  const putRes = await fetchImpl(apiUrl, {
    method: 'PUT',
    headers: authHeaders,
    body: JSON.stringify({
      message: `chore(tabvault): sync ${stats.total} workspaces from ${deviceName || 'browser'}`,
      content: encodeUtf8Base64(serialized),
      branch,
      ...(remoteSha ? { sha: remoteSha } : {}),
    }),
  });

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw new Error(`GitHub commit failed (${putRes.status}): ${errText}`);
  }

  return {
    bundle: merged,
    mode: 'github',
    syncedAt: new Date().toISOString(),
    summary: `Synced to GitHub ${owner}/${repo} (${stats.total} spaces${config.passphrase ? ', E2EE' : ''})`,
  };
}

export async function syncWithWebDav(
  localBundle: VaultBundle,
  config: NonNullable<SyncConfig['webdav']>,
  deviceName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncOutcome> {
  const baseUrl = config.url.trim().replace(/\/+$/, '');
  const relPath = (config.filePath || 'tabvault.json').replace(/^\/+/, '');
  if (!baseUrl) throw new Error('WebDAV URL is required.');

  const targetUrl = `${baseUrl}/${relPath}`;
  const headers: Record<string, string> = {};
  if (config.username || config.password) {
    headers['Authorization'] = `Basic ${encodeUtf8Base64(`${config.username}:${config.password}`)}`;
  }

  let remoteBundle: VaultBundle = {
    schemaVersion: 1,
    exportedAt: new Date(0).toISOString(),
    workspaces: [],
  };

  const getRes = await fetchImpl(targetUrl, { method: 'GET', headers });
  if (getRes.ok) {
    const text = await getRes.text();
    if (text.trim()) {
      const parsed = JSON.parse(text);
      remoteBundle = await decodePossiblyEncryptedBundle(parsed, config.passphrase);
    }
  } else if (getRes.status !== 404) {
    throw new Error(`WebDAV read failed (${getRes.status}): ${getRes.statusText}`);
  }

  const { merged, stats } = mergeVaultBundles(localBundle, remoteBundle, deviceName);
  const payloadToWrite = await encodePossiblyEncryptedBundle(merged, config.passphrase);

  const putRes = await fetchImpl(targetUrl, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payloadToWrite, null, 2),
  });

  if (!putRes.ok) {
    throw new Error(`WebDAV upload failed (${putRes.status}): ${putRes.statusText}`);
  }

  return {
    bundle: merged,
    mode: 'webdav',
    syncedAt: new Date().toISOString(),
    summary: `Synced to WebDAV (${stats.total} spaces${config.passphrase ? ', E2EE' : ''})`,
  };
}

export async function runSync(
  localBundle: VaultBundle,
  config: SyncConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncOutcome> {
  if (config.mode === 'server' && config.server) {
    return syncWithServer(localBundle, config.server, fetchImpl);
  }
  if (config.mode === 'github' && config.github) {
    return syncWithGitHub(localBundle, config.github, config.deviceName, fetchImpl);
  }
  if (config.mode === 'webdav' && config.webdav) {
    return syncWithWebDav(localBundle, config.webdav, config.deviceName, fetchImpl);
  }
  return {
    bundle: localBundle,
    mode: 'local',
    syncedAt: new Date().toISOString(),
    summary: 'Local-only mode (saved in browser storage)',
  };
}
