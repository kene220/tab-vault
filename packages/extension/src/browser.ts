// Minimal cross-browser MV3 WebExtension API declarations (Chrome, Edge, Brave, Firefox)

export interface BrowserTab {
  id?: number;
  windowId: number;
  index: number;
  url?: string;
  pendingUrl?: string;
  title?: string;
  favIconUrl?: string;
  pinned?: boolean;
  groupId?: number;
  highlighted?: boolean;
  active?: boolean;
}

export interface BrowserTabGroup {
  id: number;
  title?: string;
  color: string;
  collapsed: boolean;
  windowId: number;
}

export interface BrowserApi {
  tabs: {
    query(queryInfo: Record<string, unknown>): Promise<BrowserTab[]>;
    create(createProperties: Record<string, unknown>): Promise<BrowserTab>;
    update?(tabId: number, updateProperties: Record<string, unknown>): Promise<BrowserTab>;
    remove(tabIds: number | number[]): Promise<void>;
    group?(options: { tabIds: number[]; createProperties?: { windowId?: number } }): Promise<number>;
  };
  tabGroups?: {
    query(queryInfo: Record<string, unknown>): Promise<BrowserTabGroup[]>;
    update(groupId: number, updateProperties: { title?: string; color?: string; collapsed?: boolean }): Promise<BrowserTabGroup>;
  };
  windows: {
    create(createData: Record<string, unknown>): Promise<{ id?: number; tabs?: BrowserTab[] }>;
    getCurrent(): Promise<{ id?: number }>;
  };
  scripting?: {
    executeScript(injection: {
      target: { tabId: number };
      func: () => string;
    }): Promise<Array<{ result?: string }>>;
  };
  storage: {
    local: {
      get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
  runtime: {
    onInstalled: { addListener(cb: () => void): void };
    onMessage: {
      addListener(
        cb: (
          message: Record<string, unknown>,
          sender: unknown,
          sendResponse: (response: unknown) => void,
        ) => boolean | void,
      ): void;
    };
    sendMessage<T = unknown>(message: Record<string, unknown>): Promise<T>;
  };
  contextMenus?: {
    removeAll(cb?: () => void): void;
    create(props: Record<string, unknown>): void;
    onClicked: { addListener(cb: (info: Record<string, unknown>, tab?: BrowserTab) => void): void };
  };
  alarms?: {
    create(name: string, alarmInfo: { periodInMinutes: number }): void;
    clear(name: string): Promise<boolean>;
    onAlarm: { addListener(cb: (alarm: { name: string }) => void): void };
  };
}

export function getBrowser(): BrowserApi {
  const g = globalThis as unknown as { browser?: BrowserApi; chrome?: BrowserApi };
  const api = g.browser || g.chrome;
  if (!api) {
    throw new Error('WebExtension API is not available in this context.');
  }
  return api;
}
