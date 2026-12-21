import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildExcerpt,
  createId,
  deduplicateWorkspaceTabs,
  extractDomain,
  isSafeHttpUrl,
  mergeVaultBundles,
  normalizeTags,
  normalizeWorkspace,
  sanitizeGroupColor,
  truncateText,
  type SavedTab,
  type SearchHit,
  type SearchOptions,
  type TabGroupColor,
  type TabGroupMeta,
  type VaultBundle,
  type VaultStats,
  type Workspace,
} from '@tabvault/shared';

interface WorkspaceRow {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  tags_json: string;
  notes: string;
  pinned: number;
  source_device: string;
  groups_json: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface TabRow {
  id: string;
  workspace_id: string;
  url: string;
  title: string;
  domain: string;
  favicon_url: string;
  pinned: number;
  group_id: string | null;
  group_title: string | null;
  group_color: string | null;
  position: number;
  note: string;
  excerpt: string;
  content_text: string;
  saved_at: string;
}

const MARK_START = '\u0001';
const MARK_END = '\u0002';

function escapeHtmlSnippet(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderEscapedFtsSnippet(raw: string): string {
  return escapeHtmlSnippet(raw)
    .replaceAll(MARK_START, '<mark>')
    .replaceAll(MARK_END, '</mark>');
}

function stripSentinels(text: string): string {
  return text.replace(/[\u0001\u0002]/g, '');
}

function highlightMatch(text: string, terms: string[], maxLen = 190): string {
  if (!text) return '';
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  const lower = cleaned.toLowerCase();
  let matchPos = -1;
  for (const t of terms) {
    const idx = lower.indexOf(t.toLowerCase());
    if (idx !== -1 && (matchPos === -1 || idx < matchPos)) {
      matchPos = idx;
    }
  }

  let slice = cleaned;
  let prefix = '';
  let suffix = '';
  if (cleaned.length > maxLen) {
    const start = matchPos === -1 ? 0 : Math.max(0, matchPos - 55);
    const end = Math.min(cleaned.length, start + maxLen);
    slice = cleaned.slice(start, end);
    if (start > 0) prefix = '…';
    if (end < cleaned.length) suffix = '…';
  }

  let escaped = escapeHtmlSnippet(slice);
  for (const term of terms) {
    if (!term) continue;
    const escapedTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    escaped = escaped.replace(new RegExp(`(${escapedTerm})`, 'gi'), '<mark>$1</mark>');
  }

  return `${prefix}${escaped}${suffix}`;
}

function tokenizeQuery(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export class TabVaultStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.init();
  }

  private init(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT '🗂️',
        color TEXT NOT NULL DEFAULT '#6366f1',
        tags_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        source_device TEXT NOT NULL DEFAULT '',
        groups_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_workspaces_updated ON workspaces(updated_at DESC);

      CREATE TABLE IF NOT EXISTS tabs (
        id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        domain TEXT NOT NULL,
        favicon_url TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        group_id TEXT,
        group_title TEXT,
        group_color TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        note TEXT NOT NULL DEFAULT '',
        excerpt TEXT NOT NULL DEFAULT '',
        content_text TEXT NOT NULL DEFAULT '',
        saved_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_tabs_workspace ON tabs(workspace_id, position);
      CREATE INDEX IF NOT EXISTS idx_tabs_domain ON tabs(domain);

      CREATE VIRTUAL TABLE IF NOT EXISTS tabs_fts USING fts5(
        tab_id UNINDEXED,
        workspace_id UNINDEXED,
        title,
        url,
        domain,
        note,
        content_text,
        tags,
        workspace_name,
        tokenize='trigram'
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  private mapTabRow(row: TabRow): SavedTab {
    return {
      id: row.id,
      url: row.url,
      title: row.title,
      domain: row.domain,
      favIconUrl: row.favicon_url || undefined,
      pinned: Boolean(row.pinned),
      groupId: row.group_id,
      groupTitle: row.group_title,
      groupColor: (row.group_color as TabGroupColor | null) ?? null,
      position: row.position,
      note: row.note,
      excerpt: row.excerpt,
      contentText: row.content_text,
      savedAt: row.saved_at,
    };
  }

  private mapWorkspaceRow(row: WorkspaceRow, tabs: SavedTab[]): Workspace {
    let tags: string[] = [];
    let groups: TabGroupMeta[] = [];
    try {
      tags = JSON.parse(row.tags_json);
    } catch {
      tags = [];
    }
    try {
      groups = JSON.parse(row.groups_json);
    } catch {
      groups = [];
    }

    return {
      id: row.id,
      name: row.name,
      description: row.description,
      icon: row.icon,
      color: row.color,
      tags,
      notes: row.notes,
      pinned: Boolean(row.pinned),
      sourceDevice: row.source_device,
      groups,
      tabs,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  listWorkspaces(options?: {
    includeDeleted?: boolean;
    tag?: string;
    includeContent?: boolean;
  }): Workspace[] {
    const includeDeleted = Boolean(options?.includeDeleted);
    const includeContent = options?.includeContent !== false;
    const rows = this.db
      .prepare(
        `SELECT * FROM workspaces ${includeDeleted ? '' : 'WHERE deleted_at IS NULL'}
         ORDER BY pinned DESC, updated_at DESC`,
      )
      .all() as unknown as WorkspaceRow[];

    const tabStmt = this.db.prepare(
      `SELECT id, workspace_id, url, title, domain, favicon_url, pinned, group_id,
              group_title, group_color, position, note, excerpt,
              ${includeContent ? 'content_text' : "'' AS content_text"}, saved_at
       FROM tabs WHERE workspace_id = ? ORDER BY position ASC, saved_at ASC`,
    );

    const filterTag = options?.tag?.trim().toLowerCase();
    const result: Workspace[] = [];

    for (const row of rows) {
      const tabRows = tabStmt.all(row.id) as unknown as TabRow[];
      const ws = this.mapWorkspaceRow(
        row,
        tabRows.map((t) => this.mapTabRow(t)),
      );
      if (filterTag && !ws.tags.includes(filterTag)) {
        continue;
      }
      result.push(ws);
    }
    return result;
  }

  getWorkspace(id: string): Workspace | null {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(id) as unknown as WorkspaceRow | undefined;
    if (!row) return null;
    const tabRows = this.db
      .prepare('SELECT * FROM tabs WHERE workspace_id = ? ORDER BY position ASC, saved_at ASC')
      .all(id) as unknown as TabRow[];
    return this.mapWorkspaceRow(
      row,
      tabRows.map((t) => this.mapTabRow(t)),
    );
  }

  upsertWorkspace(
    input: Partial<Workspace> & { name: string },
    options?: { deduplicate?: boolean },
  ): Workspace {
    let ws = normalizeWorkspace(input);
    if (options?.deduplicate) {
      ws = deduplicateWorkspaceTabs(ws);
    }

    const upsertWs = this.db.prepare(`
      INSERT INTO workspaces (
        id, name, description, icon, color, tags_json, notes, pinned,
        source_device, groups_json, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        icon = excluded.icon,
        color = excluded.color,
        tags_json = excluded.tags_json,
        notes = excluded.notes,
        pinned = excluded.pinned,
        source_device = excluded.source_device,
        groups_json = excluded.groups_json,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at
    `);

    const deleteOldTabs = this.db.prepare('DELETE FROM tabs WHERE workspace_id = ?');
    const deleteOldFts = this.db.prepare('DELETE FROM tabs_fts WHERE workspace_id = ?');

    const insertTab = this.db.prepare(`
      INSERT INTO tabs (
        id, workspace_id, url, title, domain, favicon_url, pinned, group_id,
        group_title, group_color, position, note, excerpt, content_text, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertFts = this.db.prepare(`
      INSERT INTO tabs_fts (
        tab_id, workspace_id, title, url, domain, note, content_text, tags, workspace_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tagsFlat = ws.tags.join(' ');

    this.db.exec('BEGIN');
    try {
      upsertWs.run(
        ws.id,
        ws.name,
        ws.description ?? '',
        ws.icon ?? '🗂️',
        ws.color ?? '#6366f1',
        JSON.stringify(ws.tags),
        ws.notes ?? '',
        ws.pinned ? 1 : 0,
        ws.sourceDevice ?? '',
        JSON.stringify(ws.groups),
        ws.createdAt,
        ws.updatedAt,
        ws.deletedAt ?? null,
      );

      deleteOldTabs.run(ws.id);
      deleteOldFts.run(ws.id);

      if (!ws.deletedAt) {
        for (let i = 0; i < ws.tabs.length; i++) {
          const tab = ws.tabs[i];
          const contentText = stripSentinels(truncateText(tab.contentText, 24_000));
          const excerpt = stripSentinels(tab.excerpt || buildExcerpt(contentText));
          insertTab.run(
            tab.id,
            ws.id,
            tab.url,
            stripSentinels(tab.title),
            tab.domain || extractDomain(tab.url),
            tab.favIconUrl ?? '',
            tab.pinned ? 1 : 0,
            tab.groupId ?? null,
            tab.groupTitle ?? null,
            sanitizeGroupColor(tab.groupColor),
            i,
            stripSentinels(tab.note ?? ''),
            excerpt,
            contentText,
            tab.savedAt,
          );
          insertFts.run(
            tab.id,
            ws.id,
            stripSentinels(tab.title),
            tab.url,
            tab.domain || extractDomain(tab.url),
            stripSentinels(tab.note ?? ''),
            contentText,
            tagsFlat,
            stripSentinels(ws.name),
          );
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getWorkspace(ws.id)!;
  }

  patchWorkspace(id: string, patch: Partial<Workspace>): Workspace | null {
    const existing = this.getWorkspace(id);
    if (!existing) return null;

    const merged: Workspace = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      description: patch.description !== undefined ? patch.description : existing.description,
      icon: patch.icon !== undefined ? patch.icon : existing.icon,
      color: patch.color !== undefined ? patch.color : existing.color,
      tags: patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned,
      groups: patch.groups !== undefined ? patch.groups : existing.groups,
      tabs: patch.tabs !== undefined ? patch.tabs : existing.tabs,
      updatedAt: new Date().toISOString(),
    };

    return this.upsertWorkspace(merged);
  }

  appendTabs(
    workspaceId: string,
    newTabs: Array<Partial<SavedTab> & { url: string }>,
    deduplicate = true,
  ): Workspace | null {
    const existing = this.getWorkspace(workspaceId);
    if (!existing || existing.deletedAt) return null;

    const validTabs = newTabs.filter((t) => Boolean(t && typeof t.url === 'string' && isSafeHttpUrl(t.url)));
    if (validTabs.length === 0) {
      throw Object.assign(new Error('All supplied tab URLs must use http:// or https://.'), {
        statusCode: 400,
      });
    }

    const combined = [
      ...existing.tabs,
      ...validTabs.map((t, idx) => ({
        ...t,
        id: t.id || createId('tab'),
        position: existing.tabs.length + idx,
      })),
    ];

    return this.upsertWorkspace(
      {
        ...existing,
        tabs: combined as SavedTab[],
        updatedAt: new Date().toISOString(),
      },
      { deduplicate },
    );
  }

  updateTab(
    workspaceId: string,
    tabId: string,
    patch: Partial<Pick<SavedTab, 'title' | 'note' | 'pinned' | 'groupTitle' | 'groupColor' | 'contentText'>>,
  ): Workspace | null {
    const existing = this.getWorkspace(workspaceId);
    if (!existing) return null;

    const idx = existing.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return null;

    const target = existing.tabs[idx];
    const nextContent =
      patch.contentText !== undefined ? truncateText(patch.contentText, 24_000) : target.contentText;

    existing.tabs[idx] = {
      ...target,
      title: patch.title !== undefined ? patch.title.trim() || target.title : target.title,
      note: patch.note !== undefined ? patch.note : target.note,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : target.pinned,
      groupTitle: patch.groupTitle !== undefined ? patch.groupTitle : target.groupTitle,
      groupColor: patch.groupColor !== undefined ? patch.groupColor : target.groupColor,
      contentText: nextContent,
      excerpt: patch.contentText !== undefined ? buildExcerpt(nextContent) : target.excerpt,
    };

    return this.upsertWorkspace({
      ...existing,
      updatedAt: new Date().toISOString(),
    });
  }

  deleteTab(workspaceId: string, tabId: string): Workspace | null {
    const existing = this.getWorkspace(workspaceId);
    if (!existing) return null;
    const nextTabs = existing.tabs.filter((t) => t.id !== tabId);
    if (nextTabs.length === existing.tabs.length) return null;

    return this.upsertWorkspace({
      ...existing,
      tabs: nextTabs,
      updatedAt: new Date().toISOString(),
    });
  }

  deleteWorkspace(id: string, options?: { hard?: boolean }): boolean {
    const existing = this.getWorkspace(id);
    if (!existing) return false;

    if (options?.hard) {
      this.db.exec('BEGIN');
      try {
        this.db.prepare('DELETE FROM tabs_fts WHERE workspace_id = ?').run(id);
        this.db.prepare('DELETE FROM tabs WHERE workspace_id = ?').run(id);
        this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
        this.db.exec('COMMIT');
        return true;
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }

    const now = new Date().toISOString();
    this.upsertWorkspace({
      ...existing,
      updatedAt: now,
      deletedAt: now,
    });
    return true;
  }

  exportBundle(options?: { includeDeleted?: boolean }): VaultBundle {
    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      workspaces: this.listWorkspaces({
        includeDeleted: Boolean(options?.includeDeleted),
        includeContent: true,
      }),
    };
  }

  mergeBundle(incoming: VaultBundle): {
    bundle: VaultBundle;
    stats: ReturnType<typeof mergeVaultBundles>['stats'];
  } {
    const current = this.exportBundle({ includeDeleted: true });
    const { merged, stats } = mergeVaultBundles(current, incoming);

    for (const ws of merged.workspaces) {
      this.upsertWorkspace(ws);
    }

    return {
      bundle: this.exportBundle({ includeDeleted: true }),
      stats,
    };
  }

  search(options: SearchOptions): SearchHit[] {
    const query = (options.q || '').trim();
    const limit = Math.min(Math.max(options.limit ?? 40, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    const terms = tokenizeQuery(query);

    const whereClauses: string[] = ['w.deleted_at IS NULL'];
    const params: Array<string | number> = [];

    if (options.workspaceId) {
      whereClauses.push('t.workspace_id = ?');
      params.push(options.workspaceId);
    }
    if (options.domain) {
      whereClauses.push('LOWER(t.domain) LIKE ?');
      params.push(`%${options.domain.trim().toLowerCase()}%`);
    }
    if (options.hasNotes) {
      whereClauses.push("LENGTH(TRIM(t.note)) > 0");
    }

    const tagFilter = options.tag?.trim().toLowerCase();
    if (tagFilter) {
      whereClauses.push('EXISTS (SELECT 1 FROM json_each(w.tags_json) WHERE value = ?)');
      params.push(tagFilter);
    }

    // If no search query, return recent filtered tabs
    if (terms.length === 0) {
      const rows = this.db
        .prepare(
          `SELECT t.*, w.name AS workspace_name, w.color AS workspace_color,
                  w.icon AS workspace_icon, w.tags_json
           FROM tabs t
           JOIN workspaces w ON w.id = t.workspace_id
           WHERE ${whereClauses.join(' AND ')}
           ORDER BY t.saved_at DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as unknown as Array<
        TabRow & {
          workspace_name: string;
          workspace_color: string;
          workspace_icon: string;
          tags_json: string;
        }
      >;

      return this.finalizeHits(rows, [], limit);
    }

    // Use FTS5 trigram when every token is >= 3 chars (optimal speed & BM25 ranking)
    const canUseTrigram = terms.every((t) => t.length >= 3);

    if (canUseTrigram) {
      const ftsQuery = terms
        .map((t) => `"${t.replace(/"/g, '""')}"`)
        .join(' AND ');

      try {
        const rows = this.db
          .prepare(
            `SELECT t.*, w.name AS workspace_name, w.color AS workspace_color,
                    w.icon AS workspace_icon, w.tags_json,
                    bm25(tabs_fts, 0.0, 0.0, 5.0, 2.5, 2.0, 4.0, 1.5, 3.0, 3.5) AS rank_score,
                    snippet(tabs_fts, 6, '${MARK_START}', '${MARK_END}', '…', 64) AS fts_snippet
             FROM tabs_fts
             JOIN tabs t ON t.id = tabs_fts.tab_id AND t.workspace_id = tabs_fts.workspace_id
             JOIN workspaces w ON w.id = t.workspace_id
             WHERE tabs_fts MATCH ? AND ${whereClauses.join(' AND ')}
             ORDER BY rank_score ASC
             LIMIT ? OFFSET ?`,
          )
          .all(ftsQuery, ...params, limit, offset) as unknown as Array<
          TabRow & {
            workspace_name: string;
            workspace_color: string;
            workspace_icon: string;
            tags_json: string;
            rank_score: number;
            fts_snippet: string;
          }
        >;

        return this.finalizeHits(rows, terms, limit);
      } catch {
        // Gracefully fall back to LIKE search on any unexpected FTS expression edge case
      }
    }

    // Short-token (1-2 char CJK/English) fallback using parameterized LIKE across indexed columns
    const likeClauses: string[] = [];
    const likeParams: string[] = [];
    for (const term of terms) {
      const pattern = `%${term.toLowerCase()}%`;
      likeClauses.push(
        `(LOWER(t.title) LIKE ? OR LOWER(t.url) LIKE ? OR LOWER(t.domain) LIKE ? OR LOWER(t.note) LIKE ? OR LOWER(t.content_text) LIKE ? OR LOWER(w.name) LIKE ? OR LOWER(w.tags_json) LIKE ?)`,
      );
      likeParams.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const rows = this.db
      .prepare(
        `SELECT t.*, w.name AS workspace_name, w.color AS workspace_color,
                w.icon AS workspace_icon, w.tags_json,
                0 AS rank_score,
                '' AS fts_snippet
         FROM tabs t
         JOIN workspaces w ON w.id = t.workspace_id
         WHERE ${whereClauses.join(' AND ')} AND ${likeClauses.join(' AND ')}
         ORDER BY t.saved_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, ...likeParams, limit, offset) as unknown as Array<
      TabRow & {
        workspace_name: string;
        workspace_color: string;
        workspace_icon: string;
        tags_json: string;
        rank_score: number;
        fts_snippet: string;
      }
    >;

    return this.finalizeHits(rows, terms, limit);
  }

  private finalizeHits(
    rows: Array<
      TabRow & {
        workspace_name: string;
        workspace_color: string;
        workspace_icon: string;
        tags_json: string;
        rank_score?: number;
        fts_snippet?: string;
      }
    >,
    terms: string[],
    limit: number,
  ): SearchHit[] {
    const hits: SearchHit[] = [];

    for (const row of rows) {
      let tags: string[] = [];
      try {
        tags = JSON.parse(row.tags_json);
      } catch {
        tags = [];
      }

      let snippet = '';
      if (terms.length > 0) {
        if (row.note && terms.some((t) => row.note.toLowerCase().includes(t.toLowerCase()))) {
          snippet = highlightMatch(row.note, terms);
        } else if (
          row.content_text &&
          terms.some((t) => row.content_text.toLowerCase().includes(t.toLowerCase()))
        ) {
          snippet = highlightMatch(row.content_text, terms);
        } else if (row.fts_snippet && row.fts_snippet.includes(MARK_START)) {
          snippet = renderEscapedFtsSnippet(row.fts_snippet);
        } else {
          snippet = highlightMatch(row.excerpt || row.content_text || row.url, terms);
        }
      } else {
        snippet = escapeHtmlSnippet(row.excerpt || row.note || row.url);
      }

      hits.push({
        tabId: row.id,
        workspaceId: row.workspace_id,
        workspaceName: row.workspace_name,
        workspaceColor: row.workspace_color,
        workspaceIcon: row.workspace_icon,
        title: row.title,
        url: row.url,
        domain: row.domain,
        favIconUrl: row.favicon_url || undefined,
        groupTitle: row.group_title,
        groupColor: (row.group_color as TabGroupColor | null) ?? null,
        note: row.note,
        snippet,
        tags,
        savedAt: row.saved_at,
        score: typeof row.rank_score === 'number' ? -row.rank_score : 1,
      });

      if (hits.length >= limit) break;
    }

    return hits;
  }

  getStats(): VaultStats {
    const wsCount = (
      this.db.prepare('SELECT COUNT(*) AS c FROM workspaces WHERE deleted_at IS NULL').get() as {
        c: number;
      }
    ).c;

    const tabAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS totalTabs,
                COALESCE(SUM(LENGTH(t.content_text)), 0) AS totalIndexedChars,
                COUNT(DISTINCT t.domain) AS uniqueDomains
         FROM tabs t
         JOIN workspaces w ON w.id = t.workspace_id
         WHERE w.deleted_at IS NULL`,
      )
      .get() as {
      totalTabs: number;
      totalIndexedChars: number;
      uniqueDomains: number;
    };

    const topDomains = this.db
      .prepare(
        `SELECT t.domain AS domain, COUNT(*) AS count
         FROM tabs t
         JOIN workspaces w ON w.id = t.workspace_id
         WHERE w.deleted_at IS NULL
         GROUP BY t.domain
         ORDER BY count DESC
         LIMIT 10`,
      )
      .all() as Array<{ domain: string; count: number }>;

    const wsTags = this.db
      .prepare('SELECT tags_json, updated_at FROM workspaces WHERE deleted_at IS NULL ORDER BY updated_at DESC')
      .all() as Array<{ tags_json: string; updated_at: string }>;

    const tagCounts = new Map<string, number>();
    for (const row of wsTags) {
      try {
        const parsed = JSON.parse(row.tags_json) as string[];
        for (const tag of parsed) {
          tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
      } catch {
        // ignore invalid tag json
      }
    }

    const topTags = Array.from(tagCounts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);

    return {
      totalWorkspaces: wsCount,
      totalTabs: tabAgg.totalTabs,
      totalIndexedChars: tabAgg.totalIndexedChars,
      uniqueDomains: tabAgg.uniqueDomains,
      topDomains,
      topTags,
      lastUpdatedAt: wsTags[0]?.updated_at ?? null,
    };
  }
}
