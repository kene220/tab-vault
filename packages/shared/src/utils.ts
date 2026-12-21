import type { SavedTab, Workspace } from './types.js';

export function createId(prefix = ''): string {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return prefix ? `${prefix}_${hex}` : hex;
}

export function extractDomain(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname.replace(/^www\./i, '').toLowerCase();
    }
    return parsed.protocol.replace(/:$/, '').toLowerCase();
  } catch {
    return 'unknown';
  }
}

export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function sanitizeTag(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .slice(0, 40);
}

export function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const cleaned = sanitizeTag(raw);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

export function truncateText(text: string | undefined, maxChars = 24_000): string {
  if (!text) return '';
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return collapsed.slice(0, maxChars).trimEnd() + '…';
}

export function buildExcerpt(contentText: string | undefined, maxChars = 220): string {
  if (!contentText) return '';
  const collapsed = contentText.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return collapsed.slice(0, maxChars).trimEnd() + '…';
}

export function normalizeTab(input: Partial<SavedTab> & { url: string }, index: number): SavedTab {
  const now = new Date().toISOString();
  const url = input.url.trim();
  const contentText = truncateText(input.contentText, 24_000);
  return {
    id: input.id && input.id.trim() ? input.id.trim() : createId('tab'),
    url,
    title: (input.title || url).trim().slice(0, 300),
    domain: input.domain ? input.domain.toLowerCase() : extractDomain(url),
    favIconUrl: input.favIconUrl?.trim() || undefined,
    pinned: Boolean(input.pinned),
    groupId: input.groupId ?? null,
    groupTitle: input.groupTitle?.trim() || null,
    groupColor: input.groupColor ?? null,
    position: typeof input.position === 'number' && Number.isFinite(input.position) ? input.position : index,
    note: input.note?.trim() || '',
    excerpt: input.excerpt?.trim() || buildExcerpt(contentText),
    contentText,
    savedAt: input.savedAt || now,
  };
}

export function normalizeWorkspace(input: Partial<Workspace> & { name: string }): Workspace {
  const now = new Date().toISOString();
  const tabs = Array.isArray(input.tabs)
    ? input.tabs
        .filter((t): t is SavedTab => Boolean(t && typeof t.url === 'string' && t.url.trim()))
        .map((t, idx) => normalizeTab(t, idx))
    : [];

  return {
    id: input.id && input.id.trim() ? input.id.trim() : createId('ws'),
    name: input.name.trim().slice(0, 140) || 'Untitled Workspace',
    description: input.description?.trim() || '',
    icon: input.icon?.trim() || '🗂️',
    color: input.color?.trim() || '#6366f1',
    tags: normalizeTags(input.tags),
    notes: input.notes ?? '',
    pinned: Boolean(input.pinned),
    sourceDevice: input.sourceDevice?.trim() || '',
    groups: Array.isArray(input.groups) ? input.groups : [],
    tabs,
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now,
    deletedAt: input.deletedAt ?? null,
  };
}
