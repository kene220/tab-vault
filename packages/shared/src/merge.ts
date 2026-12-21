import type { SavedTab, VaultBundle, Workspace } from './types.js';
import { normalizeUrl, normalizeWorkspace } from './utils.js';

export interface MergeResult {
  merged: VaultBundle;
  stats: {
    addedFromRemote: number;
    updatedFromRemote: number;
    keptLocal: number;
    total: number;
  };
}

function parseTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Conflict-safe Last-Write-Wins merge of two workspace lists.
 * Uses `updatedAt` (or `deletedAt` if newer) per workspace ID so cross-device
 * syncs never duplicate workspaces or silently resurrect deleted items.
 */
export function mergeVaultBundles(
  local: VaultBundle,
  remote: VaultBundle,
  deviceName?: string,
): MergeResult {
  const map = new Map<string, Workspace>();
  for (const ws of local.workspaces) {
    map.set(ws.id, normalizeWorkspace(ws));
  }

  let addedFromRemote = 0;
  let updatedFromRemote = 0;
  let keptLocal = 0;

  for (const rawRemote of remote.workspaces) {
    const remoteWs = normalizeWorkspace(rawRemote);
    const localWs = map.get(remoteWs.id);

    if (!localWs) {
      map.set(remoteWs.id, remoteWs);
      addedFromRemote += 1;
      continue;
    }

    const localTime = Math.max(
      parseTimestamp(localWs.updatedAt),
      parseTimestamp(localWs.deletedAt),
    );
    const remoteTime = Math.max(
      parseTimestamp(remoteWs.updatedAt),
      parseTimestamp(remoteWs.deletedAt),
    );

    if (remoteTime > localTime) {
      map.set(remoteWs.id, remoteWs);
      updatedFromRemote += 1;
    } else {
      keptLocal += 1;
    }
  }

  const workspaces = Array.from(map.values()).sort(
    (a, b) => parseTimestamp(b.updatedAt) - parseTimestamp(a.updatedAt),
  );

  return {
    merged: {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      deviceName: deviceName || local.deviceName || remote.deviceName,
      workspaces,
    },
    stats: {
      addedFromRemote,
      updatedFromRemote,
      keptLocal,
      total: workspaces.filter((w) => !w.deletedAt).length,
    },
  };
}

/**
 * Deduplicate tabs within a single workspace by normalized URL while preserving
 * the richer content/notes and earliest position.
 */
export function deduplicateWorkspaceTabs(workspace: Workspace): Workspace {
  const seen = new Map<string, number>();
  const deduped: SavedTab[] = [];

  for (const tab of workspace.tabs) {
    const key = normalizeUrl(tab.url);
    const existingIdx = seen.get(key);
    if (existingIdx === undefined) {
      seen.set(key, deduped.length);
      deduped.push({ ...tab, position: deduped.length });
    } else {
      const existing = deduped[existingIdx];
      deduped[existingIdx] = {
        ...existing,
        pinned: existing.pinned || tab.pinned,
        note: existing.note || tab.note,
        contentText:
          (existing.contentText?.length ?? 0) >= (tab.contentText?.length ?? 0)
            ? existing.contentText
            : tab.contentText,
        excerpt: existing.excerpt || tab.excerpt,
      };
    }
  }

  return {
    ...workspace,
    tabs: deduped,
  };
}
