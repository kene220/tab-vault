import {
  createId,
  deduplicateWorkspaceTabs,
  extractDomain,
  type SyncConfig,
  type VaultBundle,
  type Workspace,
} from '@tabvault/shared';
import { getBrowser } from './browser.js';
import { captureWorkspaceFromBrowser, restoreWorkspaceToBrowser, type CaptureOptions } from './capture.js';
import { runSync } from './sync.js';

const STORAGE_KEYS = {
  BUNDLE: 'tabvault_bundle',
  CONFIG: 'tabvault_sync_config',
  STATUS: 'tabvault_sync_status',
} as const;

const ALARM_NAME = 'tabvault_auto_sync';

function defaultBundle(): VaultBundle {
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    deviceName: 'Browser',
    workspaces: [],
  };
}

function defaultSyncConfig(): SyncConfig {
  return {
    mode: 'local',
    deviceName: 'My Browser',
    autoSyncMinutes: 15,
    server: { url: 'http://localhost:8787', token: '' },
    github: {
      owner: '',
      repo: '',
      branch: 'main',
      path: 'tabvault/vault.json',
      token: '',
      passphrase: '',
    },
    webdav: {
      url: '',
      username: '',
      password: '',
      filePath: 'tabvault.json',
      passphrase: '',
    },
  };
}

async function loadState(): Promise<{
  bundle: VaultBundle;
  config: SyncConfig;
  status: { lastSyncedAt: string | null; message: string; error?: string };
}> {
  const api = getBrowser();
  const data = await api.storage.local.get([
    STORAGE_KEYS.BUNDLE,
    STORAGE_KEYS.CONFIG,
    STORAGE_KEYS.STATUS,
  ]);
  const bundle = (data[STORAGE_KEYS.BUNDLE] as VaultBundle | undefined) || defaultBundle();
  const defaults = defaultSyncConfig();
  const savedCfg = (data[STORAGE_KEYS.CONFIG] as Partial<SyncConfig> | undefined) || {};
  const config: SyncConfig = {
    ...defaults,
    ...savedCfg,
    server: { ...defaults.server!, ...(savedCfg.server || {}) },
    github: { ...defaults.github!, ...(savedCfg.github || {}) },
    webdav: { ...defaults.webdav!, ...(savedCfg.webdav || {}) },
  };
  const status = (data[STORAGE_KEYS.STATUS] as {
    lastSyncedAt: string | null;
    message: string;
    error?: string;
  }) || { lastSyncedAt: null, message: 'Ready' };

  return { bundle, config, status };
}

async function saveBundle(bundle: VaultBundle): Promise<void> {
  const api = getBrowser();
  await api.storage.local.set({ [STORAGE_KEYS.BUNDLE]: bundle });
}

async function performSync(): Promise<{
  bundle: VaultBundle;
  status: { lastSyncedAt: string | null; message: string; error?: string };
}> {
  const api = getBrowser();
  const { bundle, config } = await loadState();
  try {
    const outcome = await runSync(bundle, config);
    const status = {
      lastSyncedAt: outcome.syncedAt,
      message: outcome.summary,
    };
    await api.storage.local.set({
      [STORAGE_KEYS.BUNDLE]: outcome.bundle,
      [STORAGE_KEYS.STATUS]: status,
    });
    return { bundle: outcome.bundle, status };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = {
      lastSyncedAt: null,
      message: 'Sync error',
      error: message,
    };
    await api.storage.local.set({ [STORAGE_KEYS.STATUS]: status });
    throw err;
  }
}

async function configureAlarm(config: SyncConfig): Promise<void> {
  const api = getBrowser();
  if (!api.alarms) return;
  await api.alarms.clear(ALARM_NAME);
  if (config.mode !== 'local' && (config.autoSyncMinutes ?? 0) > 0) {
    api.alarms.create(ALARM_NAME, {
      periodInMinutes: Math.max(5, config.autoSyncMinutes || 15),
    });
  }
}

const api = getBrowser();

api.runtime.onInstalled.addListener(() => {
  if (api.contextMenus) {
    api.contextMenus.removeAll(() => {
      api.contextMenus?.create({
        id: 'tabvault-save-tab',
        title: 'Save this tab to TabVault Quick Inbox',
        contexts: ['page'],
      });
    });
  }
});

api.contextMenus?.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'tabvault-save-tab' || !tab?.url) return;
  const { bundle, config } = await loadState();
  const now = new Date().toISOString();
  let inbox = bundle.workspaces.find((w) => w.id === 'ws_quick_inbox' && !w.deletedAt);
  const newTab = {
    id: createId('tab'),
    url: tab.url,
    title: tab.title || tab.url,
    domain: extractDomain(tab.url),
    favIconUrl: tab.favIconUrl?.startsWith('http') ? tab.favIconUrl : undefined,
    pinned: Boolean(tab.pinned),
    position: inbox ? inbox.tabs.length : 0,
    note: '',
    savedAt: now,
  };

  if (inbox) {
    inbox = deduplicateWorkspaceTabs({
      ...inbox,
      tabs: [...inbox.tabs, newTab],
      updatedAt: now,
    });
    bundle.workspaces = bundle.workspaces.map((w) => (w.id === inbox!.id ? inbox! : w));
  } else {
    inbox = {
      id: 'ws_quick_inbox',
      name: 'Quick Inbox',
      description: 'Single tabs saved via right-click menu',
      icon: '📥',
      color: '#0ea5e9',
      tags: ['inbox'],
      groups: [],
      tabs: [newTab],
      sourceDevice: config.deviceName,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    bundle.workspaces.unshift(inbox);
  }

  await saveBundle(bundle);
  if (config.mode !== 'local') {
    performSync().catch(() => {});
  }
});

api.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    performSync().catch(() => {});
  }
});

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    const type = String(msg.type || '');
    if (type === 'GET_STATE') {
      return await loadState();
    }

    if (type === 'CAPTURE_WORKSPACE') {
      const options = msg.options as CaptureOptions;
      const appendToId = typeof msg.appendToWorkspaceId === 'string' ? msg.appendToWorkspaceId : '';
      const { bundle, config } = await loadState();
      const { workspace } = await captureWorkspaceFromBrowser({
        ...options,
        deviceName: config.deviceName,
      });

      let savedWorkspace = workspace;
      if (appendToId) {
        const idx = bundle.workspaces.findIndex((w) => w.id === appendToId && !w.deletedAt);
        if (idx !== -1) {
          const existing = bundle.workspaces[idx];
          const groupMap = new Map(existing.groups.map((g) => [`${g.title}::${g.color}`, g]));
          for (const g of workspace.groups) {
            groupMap.set(`${g.title}::${g.color}`, g);
          }
          const mergedWs = deduplicateWorkspaceTabs({
            ...existing,
            tabs: [...existing.tabs, ...workspace.tabs],
            groups: Array.from(groupMap.values()),
            updatedAt: new Date().toISOString(),
          });
          bundle.workspaces[idx] = mergedWs;
          savedWorkspace = mergedWs;
        } else {
          bundle.workspaces.unshift(workspace);
        }
      } else {
        bundle.workspaces.unshift(workspace);
      }

      bundle.exportedAt = new Date().toISOString();
      await saveBundle(bundle);

      let syncStatus = { lastSyncedAt: null as string | null, message: 'Saved locally' };
      if (config.mode !== 'local') {
        try {
          const synced = await performSync();
          return { ok: true, workspace: savedWorkspace, bundle: synced.bundle, status: synced.status };
        } catch (err) {
          syncStatus = {
            lastSyncedAt: null,
            message: `Saved locally (sync pending: ${err instanceof Error ? err.message : String(err)})`,
          };
        }
      }
      return { ok: true, workspace: savedWorkspace, bundle, status: syncStatus };
    }

    if (type === 'RESTORE_WORKSPACE') {
      const workspaceId = String(msg.workspaceId || '');
      const inNewWindow = msg.inNewWindow !== false;
      const { bundle } = await loadState();
      const ws = bundle.workspaces.find((w) => w.id === workspaceId && !w.deletedAt);
      if (!ws) throw new Error('Workspace not found.');
      const res = await restoreWorkspaceToBrowser(ws, inNewWindow);
      return { ok: true, ...res };
    }

    if (type === 'DELETE_WORKSPACE') {
      const workspaceId = String(msg.workspaceId || '');
      const { bundle, config } = await loadState();
      const now = new Date().toISOString();
      bundle.workspaces = bundle.workspaces.map((w) =>
        w.id === workspaceId ? { ...w, updatedAt: now, deletedAt: now } : w,
      );
      await saveBundle(bundle);
      if (config.mode !== 'local') {
        performSync().catch(() => {});
      }
      return { ok: true, bundle };
    }

    if (type === 'SAVE_SYNC_CONFIG') {
      const config = msg.config as SyncConfig;
      await api.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      await configureAlarm(config);
      return { ok: true };
    }

    if (type === 'SYNC_NOW') {
      const result = await performSync();
      return { ok: true, ...result };
    }

    if (type === 'SEARCH_LOCAL') {
      const q = String(msg.q || '').trim().toLowerCase();
      const { bundle } = await loadState();
      const active = bundle.workspaces.filter((w) => !w.deletedAt);
      if (!q) return { ok: true, workspaces: active, hits: [] };

      const terms = q.split(/\s+/).filter(Boolean);
      const hits: Array<{ workspace: Workspace; tab: Workspace['tabs'][number] }> = [];
      for (const ws of active) {
        for (const tab of ws.tabs) {
          const haystack = [
            ws.name,
            ws.tags.join(' '),
            tab.title,
            tab.url,
            tab.domain,
            tab.note || '',
            tab.contentText || '',
          ]
            .join(' ')
            .toLowerCase();
          if (terms.every((t) => haystack.includes(t))) {
            hits.push({ workspace: ws, tab });
          }
        }
      }
      return { ok: true, hits: hits.slice(0, 50) };
    }

    throw new Error(`Unknown message type: ${type}`);
  })()
    .then((res) => sendResponse(res))
    .catch((err) =>
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  return true;
});
