export type TabGroupColor =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

export interface SavedTab {
  id: string;
  url: string;
  title: string;
  domain: string;
  favIconUrl?: string;
  pinned?: boolean;
  groupId?: string | null;
  groupTitle?: string | null;
  groupColor?: TabGroupColor | null;
  position: number;
  note?: string;
  excerpt?: string;
  contentText?: string;
  savedAt: string;
}

export interface TabGroupMeta {
  id: string;
  title: string;
  color: TabGroupColor;
  collapsed?: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  tags: string[];
  notes?: string;
  pinned?: boolean;
  sourceDevice?: string;
  groups: TabGroupMeta[];
  tabs: SavedTab[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface VaultBundle {
  schemaVersion: 1;
  exportedAt: string;
  deviceName?: string;
  workspaces: Workspace[];
}

export interface EncryptedEnvelope {
  encrypted: true;
  algorithm: 'AES-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export type SyncBackendType = 'local' | 'server' | 'github' | 'webdav';

export interface SyncConfig {
  mode: SyncBackendType;
  deviceName: string;
  autoSyncMinutes?: number;
  server?: {
    url: string;
    token?: string;
  };
  github?: {
    owner: string;
    repo: string;
    branch: string;
    path: string;
    token: string;
    passphrase?: string;
  };
  webdav?: {
    url: string;
    username: string;
    password: string;
    filePath: string;
    passphrase?: string;
  };
}

export interface SearchOptions {
  q: string;
  workspaceId?: string;
  tag?: string;
  domain?: string;
  hasNotes?: boolean;
  limit?: number;
  offset?: number;
}

export interface SearchHit {
  tabId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceColor: string;
  workspaceIcon: string;
  title: string;
  url: string;
  domain: string;
  favIconUrl?: string;
  groupTitle?: string | null;
  groupColor?: TabGroupColor | null;
  note?: string;
  snippet: string;
  tags: string[];
  savedAt: string;
  score: number;
}

export interface VaultStats {
  totalWorkspaces: number;
  totalTabs: number;
  totalIndexedChars: number;
  uniqueDomains: number;
  topDomains: Array<{ domain: string; count: number }>;
  topTags: Array<{ tag: string; count: number }>;
  lastUpdatedAt: string | null;
}
