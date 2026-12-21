import {
  exportWorkspaceToMarkdown,
  isSafeHttpUrl,
  type SyncConfig,
  type VaultBundle,
  type Workspace,
} from '@tabvault/shared';
import { getBrowser } from './browser.js';

const api = getBrowser();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let currentBundle: VaultBundle | null = null;
let currentConfig: SyncConfig | null = null;

function setStatus(msg: string, isError = false) {
  const bar = $('statusBar');
  bar.textContent = msg;
  bar.style.color = isError ? '#f87171' : '#94a3b8';
}

function escapeHtml(str = ''): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function send<T = Record<string, unknown>>(message: Record<string, unknown>): Promise<T> {
  const res = (await api.runtime.sendMessage(message)) as { ok?: boolean; error?: string } & T;
  if (res && res.ok === false) {
    throw new Error(res.error || 'Extension action failed');
  }
  return res;
}

function switchTab(tabName: string) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn as HTMLElement).dataset.tab === tabName);
  });
  ['save', 'spaces', 'sync'].forEach((name) => {
    $(`panel-${name}`).classList.toggle('hidden', name !== tabName);
  });
}

function renderAppendOptions() {
  const select = $<HTMLSelectElement>('appendTarget');
  const active = (currentBundle?.workspaces || []).filter((w) => !w.deletedAt);
  select.innerHTML =
    '<option value="">Create new workspace</option>' +
    active
      .map((w) => `<option value="${escapeHtml(w.id)}">Append to: ${escapeHtml(w.name)} (${w.tabs.length})</option>`)
      .join('');
}

function renderSpaces(workspaces: Workspace[]) {
  const list = $('spacesList');
  if (workspaces.length === 0) {
    list.innerHTML = '<div class="card-meta" style="text-align:center;padding:24px;">No saved workspaces yet. Capture your open tabs on the Save tab!</div>';
    return;
  }

  list.innerHTML = workspaces
    .map(
      (ws) => `
      <div class="card">
        <div class="card-top">
          <div class="card-title">${escapeHtml(ws.icon || '🗂️')} ${escapeHtml(ws.name)}</div>
          <span class="card-meta">${ws.tabs.length} tabs</span>
        </div>
        <div class="card-meta">
          ${ws.tags.map((t) => `#${escapeHtml(t)}`).join(' ')}
          ${ws.groups.length ? `· ${ws.groups.length} group(s)` : ''}
        </div>
        <div class="card-actions">
          <button class="btn btn-primary btn-sm" data-restore-new="${escapeHtml(ws.id)}">Restore Window</button>
          <button class="btn btn-ghost btn-sm" data-restore-cur="${escapeHtml(ws.id)}">Here</button>
          <button class="btn btn-ghost btn-sm" data-copy-md="${escapeHtml(ws.id)}">Copy MD</button>
          <button class="btn btn-danger btn-sm" data-delete-ws="${escapeHtml(ws.id)}">Delete</button>
        </div>
      </div>
    `,
    )
    .join('');

  list.querySelectorAll('[data-restore-new]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const id = (btn as HTMLElement).dataset.restoreNew!;
        const res = await send<{ restoredCount: number }>({
          type: 'RESTORE_WORKSPACE',
          workspaceId: id,
          inNewWindow: true,
        });
        setStatus(`Restored ${res.restoredCount} tabs in a new window`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), true);
      }
    });
  });

  list.querySelectorAll('[data-restore-cur]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const id = (btn as HTMLElement).dataset.restoreCur!;
        const res = await send<{ restoredCount: number }>({
          type: 'RESTORE_WORKSPACE',
          workspaceId: id,
          inNewWindow: false,
        });
        setStatus(`Restored ${res.restoredCount} tabs in current window`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), true);
      }
    });
  });

  list.querySelectorAll('[data-copy-md]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const id = (btn as HTMLElement).dataset.copyMd!;
        const ws = workspaces.find((w) => w.id === id);
        if (!ws) return;
        await navigator.clipboard.writeText(exportWorkspaceToMarkdown(ws));
        setStatus(`Copied "${ws.name}" as Markdown`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), true);
      }
    });
  });

  list.querySelectorAll('[data-delete-ws]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = btn as HTMLButtonElement;
      if (el.dataset.armed !== '1') {
        el.dataset.armed = '1';
        el.textContent = 'Confirm?';
        setTimeout(() => {
          if (el.isConnected && el.dataset.armed === '1') {
            el.dataset.armed = '0';
            el.textContent = 'Delete';
          }
        }, 3000);
        return;
      }
      try {
        const id = el.dataset.deleteWs!;
        await send({ type: 'DELETE_WORKSPACE', workspaceId: id });
        setStatus('Workspace deleted');
        await hydrate();
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), true);
      }
    });
  });
}

function renderSearchHits(hits: Array<{ workspace: Workspace; tab: Workspace['tabs'][number] }>) {
  const list = $('spacesList');
  if (hits.length === 0) {
    list.innerHTML = '<div class="card-meta" style="text-align:center;padding:24px;">No matching tabs or archived text.</div>';
    return;
  }

  list.innerHTML = hits
    .map(
      ({ workspace, tab }) => `
      <div class="card">
        <div class="card-top">
          <a class="card-title" href="${escapeHtml(isSafeHttpUrl(tab.url) ? tab.url : '#')}" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:none;">
            ${escapeHtml(tab.title)}
          </a>
        </div>
        <div class="card-meta">${escapeHtml(tab.domain)} · ${escapeHtml(workspace.icon || '🗂️')} ${escapeHtml(workspace.name)}</div>
        ${tab.excerpt ? `<div class="card-meta">${escapeHtml(tab.excerpt.slice(0, 140))}</div>` : ''}
      </div>
    `,
    )
    .join('');
}

function updateBackendFieldsVisibility(mode: string) {
  ['server', 'github', 'webdav'].forEach((m) => {
    $(`fields-${m}`).classList.toggle('hidden', m !== mode);
  });
}

function populateSyncForm(config: SyncConfig) {
  $<HTMLInputElement>('deviceName').value = config.deviceName || 'My Browser';
  $<HTMLSelectElement>('syncMode').value = config.mode;
  updateBackendFieldsVisibility(config.mode);

  $<HTMLInputElement>('serverUrl').value = config.server?.url || 'http://localhost:8787';
  $<HTMLInputElement>('serverToken').value = config.server?.token || '';

  $<HTMLInputElement>('ghOwner').value = config.github?.owner || '';
  $<HTMLInputElement>('ghRepo').value = config.github?.repo || '';
  $<HTMLInputElement>('ghBranch').value = config.github?.branch || 'main';
  $<HTMLInputElement>('ghPath').value = config.github?.path || 'tabvault/vault.json';
  $<HTMLInputElement>('ghToken').value = config.github?.token || '';
  $<HTMLInputElement>('ghPassphrase').value = config.github?.passphrase || '';

  $<HTMLInputElement>('davUrl').value = config.webdav?.url || '';
  $<HTMLInputElement>('davUser').value = config.webdav?.username || '';
  $<HTMLInputElement>('davPass').value = config.webdav?.password || '';
  $<HTMLInputElement>('davPath').value = config.webdav?.filePath || 'tabvault.json';
  $<HTMLInputElement>('davPassphrase').value = config.webdav?.passphrase || '';

  const badgeLabels: Record<string, string> = {
    local: 'Local Vault',
    server: `Server · ${config.server?.url || 'Unconfigured'}`,
    github: `GitHub · ${config.github?.owner || '?'}/${config.github?.repo || '?'}`,
    webdav: 'WebDAV Sync',
  };
  $('syncBadge').textContent = badgeLabels[config.mode] || 'Local Vault';
}

function readSyncForm(): SyncConfig {
  return {
    mode: $<HTMLSelectElement>('syncMode').value as SyncConfig['mode'],
    deviceName: $<HTMLInputElement>('deviceName').value.trim() || 'My Browser',
    autoSyncMinutes: 15,
    server: {
      url: $<HTMLInputElement>('serverUrl').value.trim(),
      token: $<HTMLInputElement>('serverToken').value.trim(),
    },
    github: {
      owner: $<HTMLInputElement>('ghOwner').value.trim(),
      repo: $<HTMLInputElement>('ghRepo').value.trim(),
      branch: $<HTMLInputElement>('ghBranch').value.trim() || 'main',
      path: $<HTMLInputElement>('ghPath').value.trim() || 'tabvault/vault.json',
      token: $<HTMLInputElement>('ghToken').value.trim(),
      passphrase: $<HTMLInputElement>('ghPassphrase').value,
    },
    webdav: {
      url: $<HTMLInputElement>('davUrl').value.trim(),
      username: $<HTMLInputElement>('davUser').value.trim(),
      password: $<HTMLInputElement>('davPass').value,
      filePath: $<HTMLInputElement>('davPath').value.trim() || 'tabvault.json',
      passphrase: $<HTMLInputElement>('davPassphrase').value,
    },
  };
}

async function hydrate() {
  const data = await send<{
    bundle: VaultBundle;
    config: SyncConfig;
    status: { lastSyncedAt: string | null; message: string; error?: string };
  }>({ type: 'GET_STATE' });

  currentBundle = data.bundle;
  currentConfig = data.config;

  const active = currentBundle.workspaces.filter((w) => !w.deletedAt);
  $('spaceCount').textContent = String(active.length);
  renderAppendOptions();
  renderSpaces(active);
  populateSyncForm(currentConfig);
  setStatus(data.status.error ? `${data.status.message}: ${data.status.error}` : data.status.message, Boolean(data.status.error));
}

function init() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab((btn as HTMLElement).dataset.tab!));
  });

  $<HTMLSelectElement>('syncMode').addEventListener('change', (e) => {
    updateBackendFieldsVisibility((e.target as HTMLSelectElement).value);
  });

  $('captureBtn').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('captureBtn');
    btn.disabled = true;
    setStatus('Archiving tabs & extracting page text…');
    try {
      const name = $<HTMLInputElement>('wsName').value.trim();
      const tags = $<HTMLInputElement>('wsTags')
        .value.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const scope = $<HTMLSelectElement>('captureScope').value as
        | 'currentWindow'
        | 'allWindows'
        | 'activeTab';
      const appendToWorkspaceId = $<HTMLSelectElement>('appendTarget').value;
      const notes = $<HTMLTextAreaElement>('wsNote').value.trim();
      const extractText = $<HTMLInputElement>('extractTextToggle').checked;
      const closeAfterSave = $<HTMLInputElement>('closeAfterToggle').checked;

      const res = await send<{ workspace: Workspace; status: { message: string } }>({
        type: 'CAPTURE_WORKSPACE',
        appendToWorkspaceId,
        options: { name, tags, scope, notes, extractText, closeAfterSave },
      });

      $<HTMLInputElement>('wsName').value = '';
      $<HTMLInputElement>('wsTags').value = '';
      $<HTMLTextAreaElement>('wsNote').value = '';
      await hydrate();
      setStatus(`Saved "${res.workspace.name}" (${res.workspace.tabs.length} tabs) — ${res.status.message}`);
      switchTab('spaces');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      btn.disabled = false;
    }
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  $<HTMLInputElement>('searchInput').addEventListener('input', (e) => {
    const q = (e.target as HTMLInputElement).value;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!q.trim()) {
        renderSpaces((currentBundle?.workspaces || []).filter((w) => !w.deletedAt));
        return;
      }
      const res = await send<{ hits: Array<{ workspace: Workspace; tab: Workspace['tabs'][number] }> }>({
        type: 'SEARCH_LOCAL',
        q,
      });
      renderSearchHits(res.hits || []);
    }, 120);
  });

  $('saveSyncBtn').addEventListener('click', async () => {
    try {
      const config = readSyncForm();
      await send({ type: 'SAVE_SYNC_CONFIG', config });
      currentConfig = config;
      populateSyncForm(config);
      setStatus('Sync configuration saved');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    }
  });

  const triggerSync = async () => {
    setStatus('Syncing…');
    try {
      const config = readSyncForm();
      await send({ type: 'SAVE_SYNC_CONFIG', config });
      const res = await send<{ status: { message: string } }>({ type: 'SYNC_NOW' });
      await hydrate();
      setStatus(res.status.message);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  $('syncNowBtn').addEventListener('click', triggerSync);
  $('quickSyncBtn').addEventListener('click', triggerSync);

  hydrate().catch((err) => setStatus(String(err), true));
}

init();
