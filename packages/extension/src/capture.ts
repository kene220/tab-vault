import {
  buildExcerpt,
  createId,
  deduplicateWorkspaceTabs,
  extractDomain,
  normalizeTags,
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

const VALID_GROUP_COLORS = new Set<TabGroupColor>([
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
]);

function isCapturableUrl(url: string | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url);
}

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
    const results = await api.scripting.executeScript({
      target: { tabId },
      func: extractReadablePageText,
    });
    return typeof results?.[0]?.result === 'string' ? results[0].result : '';
  } catch {
    return '';
  }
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

  const now = new Date().toISOString();
  const capturedTabIds: number[] = [];
  const usedGroups = new Map<string, TabGroupMeta>();
  const savedTabs: SavedTab[] = [];

  for (const tab of rawTabs) {
    const url = tab.url || tab.pendingUrl;
    if (!isCapturableUrl(url)) continue;

    let groupMeta: TabGroupMeta | null = null;
    if (typeof tab.groupId === 'number' && tab.groupId >= 0 && groupMap.has(tab.groupId)) {
      const rawGroup = groupMap.get(tab.groupId)!;
      const stableGroupId = `grp_${rawGroup.id}`;
      const color = VALID_GROUP_COLORS.has(rawGroup.color as TabGroupColor)
        ? (rawGroup.color as TabGroupColor)
        : 'blue';
      groupMeta = {
        id: stableGroupId,
        title: rawGroup.title?.trim() || 'Group',
        color,
        collapsed: rawGroup.collapsed,
      };
      usedGroups.set(stableGroupId, groupMeta);
    }

    let contentText = '';
    if (options.extractText && typeof tab.id === 'number') {
      contentText = truncateText(await tryExtractTabText(tab.id), 18_000);
    }

    savedTabs.push({
      id: createId('tab'),
      url,
      title: (tab.title || url).trim(),
      domain: extractDomain(url),
      favIconUrl: tab.favIconUrl?.startsWith('http') ? tab.favIconUrl : undefined,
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

  if (savedTabs.length === 0) {
    throw new Error('No http/https tabs found to capture in the selected scope.');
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
    // Open a blank tab first if we are closing every tab in the current window
    const unpinnedToClose = rawTabs
      .filter((t) => typeof t.id === 'number' && capturedTabIds.includes(t.id) && !t.pinned)
      .map((t) => t.id as number);

    if (unpinnedToClose.length > 0) {
      if (unpinnedToClose.length === rawTabs.length) {
        await api.tabs.create({ active: true });
      }
      await api.tabs.remove(unpinnedToClose);
    }
  }

  return { workspace, capturedTabIds };
}

export async function restoreWorkspaceToBrowser(
  workspace: Workspace,
  inNewWindow = true,
): Promise<{ restoredCount: number }> {
  const api = getBrowser();
  if (!workspace.tabs || workspace.tabs.length === 0) {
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
      url: workspace.tabs[0].url,
      focused: true,
    });
    targetWindowId = win.id;
    firstCreatedTab = win.tabs?.[0];
  } else {
    const win = await api.windows.getCurrent();
    targetWindowId = win.id;
  }

  const recordGroup = (tab: SavedTab, createdTabId?: number) => {
    if (!tab.groupTitle || typeof createdTabId !== 'number') return;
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
    recordGroup(workspace.tabs[0], firstCreatedTab.id);
  }

  const startIndex = inNewWindow ? 1 : 0;
  for (let i = startIndex; i < workspace.tabs.length; i++) {
    const tab = workspace.tabs[i];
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

  return { restoredCount: workspace.tabs.length };
}
