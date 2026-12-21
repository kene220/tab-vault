import {
  buildExcerpt,
  createId,
  deduplicateWorkspaceTabs,
  extractDomain,
  isSafeHttpUrl,
  normalizeTags,
  sanitizeGroupColor,
  truncateText,
  type SavedTab,
  type TabGroupColor,
  type TabGroupMeta,
  type Workspace,
} from '@tabvault/shared';
import { getBrowser, type BrowserTab, type BrowserTabGroup } from './browser.js';

export interface CaptureOptions {
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  tags?: string[];
  notes?: string;
  scope: 'currentWindow' | 'allWindows' | 'activeTab';
  extractText: boolean;
  closeAfterSave: boolean;
  deviceName?: string;
}

const EXTRACT_CONCURRENCY = 6;
const EXTRACT_TIMEOUT_MS = 2500;

/**
 * Executed in-page via chrome.scripting.executeScript to extract clean,
 * readable main text without navbars, scripts, or ads.
 */
function extractReadablePageText(): string {
  try {
    const root =
      document.querySelector('article') ||
      document.querySelector('main') ||
      document.querySelector('[role="main"]') ||
      document.body;
    if (!root) return '';

    const clone = root.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll('script, style, noscript, iframe, svg, nav, footer, header, aside')
      .forEach((el) => el.remove());

    const metaDesc =
      document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    const text = (clone.innerText || clone.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();

    const combined = metaDesc && !text.startsWith(metaDesc) ? `${metaDesc}\n\n${text}` : text;
    return combined.slice(0, 18_000);
  } catch {
    return '';
  }
}

async function tryExtractTabText(tabId: number): Promise<string> {
  const api = getBrowser();
  if (!api.scripting) return '';
  try {
    const timeoutPromise = new Promise<string>((resolve) =>
      setTimeout(() => resolve(''), EXTRACT_TIMEOUT_MS),
    );
    const execPromise = api.scripting
      .executeScript({
        target: { tabId },
        func: extractReadablePageText,
      })
      .then((results) => (typeof results?.[0]?.result === 'string' ? results[0].result : ''))
      .catch(() => '');
    return await Promise.race([execPromise, timeoutPromise]);
  } catch {
    return '';
  }
}

async function extractTextsInBatches(tabIds: number[]): Promise<Map<number, string>> {
  const results = new Map<number, string>();
  for (let i = 0; i < tabIds.length; i += EXTRACT_CONCURRENCY) {
    const slice = tabIds.slice(i, i + EXTRACT_CONCURRENCY);
    const texts = await Promise.all(slice.map((id) => tryExtractTabText(id)));
    slice.forEach((id, idx) => results.set(id, texts[idx]));
  }
  return results;
}

export async function captureWorkspaceFromBrowser(
  options: CaptureOptions,
): Promise<{ workspace: Workspace; capturedTabIds: number[] }> {
  const api = getBrowser();
  const queryInfo =
    options.scope === 'allWindows'
      ? {}
      : options.scope === 'activeTab'
        ? { active: true, currentWindow: true }
        : { currentWindow: true };

  const rawTabs = await api.tabs.query(queryInfo);
  const groupMap = new Map<number, BrowserTabGroup>();

  if (api.tabGroups) {
    try {
      const groups = await api.tabGroups.query(
        options.scope === 'allWindows' ? {} : { windowId: rawTabs[0]?.windowId },
      );
      for (const g of groups) {
        groupMap.set(g.id, g);
      }
    } catch {
      // Tab groups not supported on this browser/version
    }
  }

  const capturableTabs = rawTabs.filter((t) => isSafeHttpUrl(t.url || t.pendingUrl));
  if (capturableTabs.length === 0) {
    throw new Error('No http/https tabs found to capture in the selected scope.');
  }

  const extractedByTabId = options.extractText
    ? await extractTextsInBatches(
        capturableTabs
          .map((t) => t.id)
          .filter((id): id is number => typeof id === 'number'),
      )
    : new Map<number, string>();

  const now = new Date().toISOString();
  const capturedTabIds: number[] = [];
  const usedGroups = new Map<string, TabGroupMeta>();
  const savedTabs: SavedTab[] = [];

  for (const tab of capturableTabs) {
    const url = (tab.url || tab.pendingUrl)!;

    let groupMeta: TabGroupMeta | null = null;
    if (
      !tab.pinned &&
      typeof tab.groupId === 'number' &&
      tab.groupId >= 0 &&
      groupMap.has(tab.groupId)
    ) {
      const rawGroup = groupMap.get(tab.groupId)!;
      const stableGroupId = `grp_${rawGroup.id}`;
      const color: TabGroupColor = sanitizeGroupColor(rawGroup.color) ?? 'blue';
      groupMeta = {
        id: stableGroupId,
        title: rawGroup.title?.trim() || 'Group',
        color,
        collapsed: rawGroup.collapsed,
      };
      usedGroups.set(stableGroupId, groupMeta);
    }

    const rawText = typeof tab.id === 'number' ? extractedByTabId.get(tab.id) || '' : '';
    const contentText = truncateText(rawText, 18_000);

    savedTabs.push({
      id: createId('tab'),
      url,
      title: (tab.title || url).trim(),
      domain: extractDomain(url),
      favIconUrl: isSafeHttpUrl(tab.favIconUrl) ? tab.favIconUrl : undefined,
      pinned: Boolean(tab.pinned),
      groupId: groupMeta?.id ?? null,
      groupTitle: groupMeta?.title ?? null,
      groupColor: groupMeta?.color ?? null,
      position: savedTabs.length,
      note: '',
      excerpt: buildExcerpt(contentText),
      contentText,
      savedAt: now,
    });

    if (typeof tab.id === 'number') {
      capturedTabIds.push(tab.id);
    }
  }

  const workspace = deduplicateWorkspaceTabs({
    id: createId('ws'),
    name: options.name.trim() || `Session ${new Date().toLocaleDateString()}`,
    description: options.description?.trim() || '',
    icon: options.icon?.trim() || '🗂️',
    color: options.color?.trim() || '#6366f1',
    tags: normalizeTags(options.tags),
    notes: options.notes?.trim() || '',
    pinned: false,
    sourceDevice: options.deviceName || 'Browser',
    groups: Array.from(usedGroups.values()),
    tabs: savedTabs,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });

  if (options.closeAfterSave && capturedTabIds.length > 0) {
    // Group unpinned tabs to close by windowId so we only spawn a fallback tab
    // in windows where EVERY tab is being closed.
    const toCloseByWindow = new Map<number, number[]>();
    for (const t of capturableTabs) {
      if (typeof t.id === 'number' && !t.pinned) {
        const arr = toCloseByWindow.get(t.windowId) ?? [];
        arr.push(t.id);
        toCloseByWindow.set(t.windowId, arr);
      }
    }

    for (const [windowId, ids] of toCloseByWindow.entries()) {
      const allWindowTabs = await api.tabs.query({ windowId });
      if (ids.length >= allWindowTabs.length) {
        await api.tabs.create({ windowId, active: true });
      }
      await api.tabs.remove(ids);
    }
  }

  return { workspace, capturedTabIds };
}

export async function restoreWorkspaceToBrowser(
  workspace: Workspace,
  inNewWindow = true,
): Promise<{ restoredCount: number }> {
  const api = getBrowser();
  const safeTabs = (workspace.tabs || []).filter((t) => isSafeHttpUrl(t.url));
  if (safeTabs.length === 0) {
    return { restoredCount: 0 };
  }

  let targetWindowId: number | undefined;
  const createdTabsByGroup = new Map<
    string,
    { title: string; color: string; tabIds: number[] }
  >();

  let firstCreatedTab: BrowserTab | undefined;
  if (inNewWindow) {
    const win = await api.windows.create({
      url: safeTabs[0].url,
      focused: true,
    });
    targetWindowId = win.id;
    firstCreatedTab = win.tabs?.[0];
    if (safeTabs[0].pinned && typeof firstCreatedTab?.id === 'number' && api.tabs.update) {
      try {
        await api.tabs.update(firstCreatedTab.id, { pinned: true });
      } catch {
        // Ignore if pinning fails
      }
    }
  } else {
    const win = await api.windows.getCurrent();
    targetWindowId = win.id;
  }

  const recordGroup = (tab: SavedTab, createdTabId?: number) => {
    // Chromium throws if you try to place a pinned tab into a tab group
    if (tab.pinned || !tab.groupTitle || typeof createdTabId !== 'number') return;
    const key = `${tab.groupTitle}::${tab.groupColor || 'blue'}`;
    const entry: { title: string; color: string; tabIds: number[] } = createdTabsByGroup.get(key) ?? {
      title: tab.groupTitle,
      color: tab.groupColor || 'blue',
      tabIds: [] as number[],
    };
    entry.tabIds.push(createdTabId);
    createdTabsByGroup.set(key, entry);
  };

  if (inNewWindow && firstCreatedTab) {
    recordGroup(safeTabs[0], firstCreatedTab.id);
  }

  const startIndex = inNewWindow ? 1 : 0;
  for (let i = startIndex; i < safeTabs.length; i++) {
    const tab = safeTabs[i];
    const created = await api.tabs.create({
      windowId: targetWindowId,
      url: tab.url,
      pinned: Boolean(tab.pinned),
      active: false,
    });
    recordGroup(tab, created.id);
  }

  // Recreate native Chrome/Edge tab groups where supported
  if (api.tabs.group && api.tabGroups && createdTabsByGroup.size > 0) {
    for (const grp of createdTabsByGroup.values()) {
      try {
        const groupId = await api.tabs.group({
          tabIds: grp.tabIds,
          createProperties: targetWindowId ? { windowId: targetWindowId } : undefined,
        });
        await api.tabGroups.update(groupId, {
          title: grp.title,
          color: grp.color,
        });
      } catch {
        // Ignore if browser does not support tabGroups API (e.g. older Firefox)
      }
    }
  }

  return { restoredCount: safeTabs.length };
}
