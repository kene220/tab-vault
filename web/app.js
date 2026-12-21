const state = {
  workspaces: [],
  stats: null,
  selectedWorkspaceId: null,
  activeTag: null,
  searchQuery: '',
  filterHasNotes: false,
  filterCurrentWs: false,
  searchHits: [],
  readerTarget: null, // { workspaceId, tab }
  token: localStorage.getItem('tabvault_token') || '',
};

const $ = (id) => document.getElementById(id);

const ALLOWED_GROUP_COLORS = new Set([
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange',
]);

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHref(url) {
  if (!url || typeof url !== 'string') return '#';
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '#';
  } catch {
    return '#';
  }
}

function safeHexColor(color, fallback = '#6366f1') {
  return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color.trim())
    ? color.trim()
    : fallback;
}

function safeGroupColor(color) {
  return typeof color === 'string' && ALLOWED_GROUP_COLORS.has(color) ? color : 'grey';
}

function safeSnippetHtml(raw = '') {
  // Defense-in-depth: allow ONLY literal <mark> and </mark> tags
  const OPEN = '\u0001MARK\u0001';
  const CLOSE = '\u0002MARK\u0002';
  const normalized = String(raw)
    .replaceAll('<mark>', OPEN)
    .replaceAll('</mark>', CLOSE);
  return escapeHtml(normalized)
    .replaceAll(OPEN, '<mark>')
    .replaceAll(CLOSE, '</mark>');
}

function formatSize(chars) {
  if (!chars) return '0 KB';
  if (chars < 1000) return `${chars} B`;
  if (chars < 1_000_000) return `${(chars / 1024).toFixed(1)} KB`;
  return `${(chars / 1_048_576).toFixed(2)} MB`;
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) {
    headers['Authorization'] = `Bearer ${state.token}`;
  }
  if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    openModal('settingsModal');
    throw new Error('Authentication required. Please enter your TabVault API token.');
  }
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data.error || data.message || `Request failed (${res.status})`);
  }
  return data;
}

function openModal(id) {
  $(id).classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
}

async function refreshAll() {
  try {
    const [wsData, statsData] = await Promise.all([
      api(`/api/workspaces${state.activeTag ? `?tag=${encodeURIComponent(state.activeTag)}` : ''}`),
      api('/api/stats'),
    ]);
    state.workspaces = wsData.workspaces || [];
    state.stats = statsData;

    if (
      !state.selectedWorkspaceId ||
      !state.workspaces.some((w) => w.id === state.selectedWorkspaceId)
    ) {
      state.selectedWorkspaceId = state.workspaces[0]?.id || null;
    }

    renderSidebar();
    if (state.searchQuery.trim() || state.filterHasNotes) {
      await runSearch();
    } else {
      renderWorkspaceView();
    }
  } catch (err) {
    $('contentArea').innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🔒</div>
        <h2>Unable to load TabVault</h2>
        <p class="muted">${escapeHtml(err.message)}</p>
        <button class="btn btn-primary" id="retryLoadBtn">Configure Token / Retry</button>
      </div>
    `;
    $('retryLoadBtn')?.addEventListener('click', () => openModal('settingsModal'));
  }
}

function renderSidebar() {
  if (state.stats) {
    $('statWorkspaces').textContent = state.stats.totalWorkspaces;
    $('statTabs').textContent = state.stats.totalTabs;
    $('statIndexed').textContent = formatSize(state.stats.totalIndexedChars);
  }

  const nav = $('workspaceNav');
  if (state.workspaces.length === 0) {
    nav.innerHTML = '<div class="muted small" style="padding:6px 4px;">No workspaces yet.</div>';
  } else {
    nav.innerHTML = state.workspaces
      .map((ws) => {
        const isActive = !state.searchQuery.trim() && ws.id === state.selectedWorkspaceId;
        return `
          <button class="ws-item ${isActive ? 'active' : ''}" data-ws-id="${escapeHtml(ws.id)}">
            <span class="ws-dot" style="background:${safeHexColor(ws.color)}"></span>
            <span>${escapeHtml(ws.icon || '🗂️')}</span>
            <span class="ws-item-name">${ws.pinned ? '📌 ' : ''}${escapeHtml(ws.name)}</span>
            <span class="ws-count">${ws.tabs.length}</span>
          </button>
        `;
      })
      .join('');
    nav.querySelectorAll('.ws-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedWorkspaceId = btn.dataset.wsId;
        state.searchQuery = '';
        $('globalSearchInput').value = '';
        renderSidebar();
        renderWorkspaceView();
      });
    });
  }

  const tagCloud = $('tagCloud');
  const tags = state.stats?.topTags || [];
  $('clearTagFilterBtn').classList.toggle('hidden', !state.activeTag);
  if (tags.length === 0) {
    tagCloud.innerHTML = '<span class="muted small">No tags yet</span>';
  } else {
    tagCloud.innerHTML = tags
      .map(
        ({ tag, count }) => `
        <button class="tag-pill ${state.activeTag === tag ? 'active' : ''}" data-tag="${escapeHtml(tag)}">
          #${escapeHtml(tag)} <span class="muted">${count}</span>
        </button>
      `,
      )
      .join('');
    tagCloud.querySelectorAll('.tag-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.tag;
        state.activeTag = state.activeTag === t ? null : t;
        refreshAll();
      });
    });
  }
}

function renderWorkspaceView() {
  const container = $('contentArea');
  const ws = state.workspaces.find((w) => w.id === state.selectedWorkspaceId);

  if (!ws) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🗂️</div>
        <h2>Your TabVault is ready</h2>
        <p class="muted">
          Archive browser tab groups with the TabVault MV3 extension, import bookmarks, or load sample research workspaces to try instant SQLite FTS5 full-text search.
        </p>
        <div style="display:flex;gap:10px;justify-content:center;margin-top:16px;">
          <button class="btn btn-primary" id="emptyNewWsBtn">+ New Workspace</button>
          <button class="btn btn-ghost" id="emptySeedBtn">✨ Load Demo Workspaces</button>
        </div>
      </div>
    `;
    $('emptyNewWsBtn')?.addEventListener('click', () => openWorkspaceModal());
    $('emptySeedBtn')?.addEventListener('click', seedDemo);
    return;
  }

  // Group tabs by groupTitle
  const groups = new Map();
  for (const tab of ws.tabs) {
    const key = tab.groupTitle || '__ungrouped__';
    if (!groups.has(key)) {
      groups.set(key, {
        title: tab.groupTitle || 'Tabs',
        color: tab.groupColor || 'grey',
        tabs: [],
      });
    }
    groups.get(key).tabs.push(tab);
  }

  const groupBlocksHtml =
    ws.tabs.length === 0
      ? `<div class="empty-state"><p class="muted">No tabs in this workspace yet.</p><button class="btn btn-primary btn-sm" id="inlineAddTabBtn">+ Add Tab</button></div>`
      : Array.from(groups.values())
          .map(
            (grp) => `
          <div class="group-block">
            <div class="group-header">
              <span class="group-badge group-${safeGroupColor(grp.color)}">● ${escapeHtml(grp.title)}</span>
              <span class="muted small">${grp.tabs.length} tab${grp.tabs.length === 1 ? '' : 's'}</span>
            </div>
            <div class="tab-list">
              ${grp.tabs.map((tab) => renderTabCard(ws.id, tab)).join('')}
            </div>
          </div>
        `,
          )
          .join('');

  container.innerHTML = `
    <div class="ws-hero">
      <div class="ws-hero-left">
        <div class="ws-hero-icon" style="background:${safeHexColor(ws.color)}22;border:1px solid ${safeHexColor(ws.color)}55;">
          ${escapeHtml(ws.icon || '🗂️')}
        </div>
        <div>
          <h1 class="ws-hero-title">${escapeHtml(ws.name)}</h1>
          ${ws.description ? `<p class="ws-hero-desc">${escapeHtml(ws.description)}</p>` : ''}
          <div class="ws-hero-meta">
            <span>${ws.tabs.length} tabs</span>
            ${ws.sourceDevice ? `<span>· Device: ${escapeHtml(ws.sourceDevice)}</span>` : ''}
            <span>· Updated ${escapeHtml(formatDate(ws.updatedAt))}</span>
            ${ws.tags.map((t) => `<span class="tag-pill" style="cursor:default;">#${escapeHtml(t)}</span>`).join('')}
          </div>
        </div>
      </div>
      <div class="ws-hero-actions">
        <button class="btn btn-primary btn-sm" id="addTabBtn">+ Add Tab</button>
        <button class="btn btn-ghost btn-sm" id="openAllTabsBtn">↗ Open All</button>
        <button class="btn btn-ghost btn-sm" id="editWsBtn">✎ Edit</button>
        <button class="btn btn-ghost btn-sm" id="exportWsMdBtn">↓ MD</button>
        <button class="btn btn-danger btn-sm" id="deleteWsBtn">Delete</button>
      </div>
    </div>

    <div class="notes-panel">
      <div class="notes-panel-header">
        <span>WORKSPACE RESEARCH NOTES</span>
        <button class="btn btn-ghost btn-sm" id="saveWsNotesBtn">Save Notes</button>
      </div>
      <textarea class="notes-textarea" id="wsNotesInline" rows="3" placeholder="Jot down context, architecture decisions, or TODOs for this workspace…">${escapeHtml(ws.notes || '')}</textarea>
    </div>

    ${groupBlocksHtml}
  `;

  $('addTabBtn')?.addEventListener('click', () => openModal('addTabModal'));
  $('inlineAddTabBtn')?.addEventListener('click', () => openModal('addTabModal'));
  $('editWsBtn')?.addEventListener('click', () => openWorkspaceModal(ws));
  $('exportWsMdBtn')?.addEventListener('click', () => downloadExport('markdown', ws.id));
  $('openAllTabsBtn')?.addEventListener('click', () => {
    if (ws.tabs.length > 8 && !confirm(`Open all ${ws.tabs.length} tabs in new browser tabs?`)) {
      return;
    }
    ws.tabs.forEach((t) => {
      const target = safeHref(t.url);
      if (target !== '#') window.open(target, '_blank', 'noopener,noreferrer');
    });
  });
  $('deleteWsBtn')?.addEventListener('click', async () => {
    if (!confirm(`Delete workspace "${ws.name}"?`)) return;
    try {
      await api(`/api/workspaces/${encodeURIComponent(ws.id)}`, { method: 'DELETE' });
      showToast('Workspace deleted');
      await refreshAll();
    } catch (err) {
      showToast(err.message);
    }
  });
  $('saveWsNotesBtn')?.addEventListener('click', async () => {
    try {
      const notes = $('wsNotesInline').value;
      await api(`/api/workspaces/${encodeURIComponent(ws.id)}`, {
        method: 'PATCH',
        body: { notes },
      });
      showToast('Workspace notes saved');
      await refreshAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  bindTabCardEvents(ws);
}

function renderTabCard(workspaceId, tab) {
  const initial = (tab.domain || '?').slice(0, 1).toUpperCase();
  const safeIcon = safeHref(tab.favIconUrl);
  const faviconHtml = safeIcon !== '#'
    ? `<img src="${escapeHtml(safeIcon)}" alt="" data-fallback-initial="${escapeHtml(initial)}" />`
    : escapeHtml(initial);
  const safeUrl = safeHref(tab.url);

  return `
    <div class="tab-card" data-tab-id="${escapeHtml(tab.id)}">
      <div class="tab-card-top">
        <div class="favicon">${faviconHtml}</div>
        <div class="tab-title-wrap">
          <a class="tab-title" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
            ${tab.pinned ? '📌 ' : ''}${escapeHtml(tab.title)}
          </a>
          <div class="tab-domain">
            <span>${escapeHtml(tab.domain)}</span>
            ${tab.contentText ? '<span>· 📄 Snapshot</span>' : ''}
          </div>
        </div>
      </div>
      ${tab.note ? `<div class="tab-note">${escapeHtml(tab.note)}</div>` : ''}
      ${tab.excerpt ? `<div class="tab-excerpt">${escapeHtml(tab.excerpt)}</div>` : ''}
      <div class="tab-card-footer">
        <span>${escapeHtml(formatDate(tab.savedAt))}</span>
        <div class="tab-card-actions">
          <button class="btn btn-ghost btn-sm" data-read-tab="${escapeHtml(tab.id)}">
            ${tab.contentText ? 'Read & Note' : 'Note'}
          </button>
          <button class="btn btn-ghost btn-sm" data-delete-tab="${escapeHtml(tab.id)}" title="Remove tab">✕</button>
        </div>
      </div>
    </div>
  `;
}

function bindTabCardEvents(ws) {
  document.querySelectorAll('.favicon img[data-fallback-initial]').forEach((img) => {
    img.addEventListener('error', () => {
      const parent = img.parentElement;
      if (parent) parent.textContent = img.dataset.fallbackInitial || '?';
    });
  });
  document.querySelectorAll('[data-read-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = ws.tabs.find((t) => t.id === btn.dataset.readTab);
      if (tab) openReaderDrawer(ws.id, tab);
    });
  });
  document.querySelectorAll('[data-delete-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const tabId = btn.dataset.deleteTab;
        await api(`/api/workspaces/${encodeURIComponent(ws.id)}/tabs/${encodeURIComponent(tabId)}`, {
          method: 'DELETE',
        });
        showToast('Tab removed');
        await refreshAll();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

async function runSearch() {
  const params = new URLSearchParams();
  if (state.searchQuery.trim()) params.set('q', state.searchQuery.trim());
  if (state.activeTag) params.set('tag', state.activeTag);
  if (state.filterHasNotes) params.set('hasNotes', '1');
  if (state.filterCurrentWs && state.selectedWorkspaceId) {
    params.set('workspaceId', state.selectedWorkspaceId);
  }

  const data = await api(`/api/search?${params.toString()}`);
  state.searchHits = data.hits || [];
  renderSearchResults();
}

function renderSearchResults() {
  const container = $('contentArea');
  const count = state.searchHits.length;
  const queryLabel = state.searchQuery.trim()
    ? `Search results for “${escapeHtml(state.searchQuery.trim())}”`
    : 'Filtered Tabs';

  if (count === 0) {
    container.innerHTML = `
      <div class="search-header">
        <h2>${queryLabel}</h2>
        <span class="muted">0 matches</span>
      </div>
      <div class="empty-state">
        <div class="empty-icon">🔍</div>
        <h3>No matching tabs or archived text</h3>
        <p class="muted">Try another keyword, domain, tag, or clear filters.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="search-header">
      <h2>${queryLabel}</h2>
      <span class="muted">${count} match${count === 1 ? '' : 'es'} (SQLite FTS5)</span>
    </div>
    <div class="search-results-list">
      ${state.searchHits
        .map(
          (hit) => `
        <div class="hit-card">
          <div class="hit-top">
            <a class="tab-title" href="${escapeHtml(safeHref(hit.url))}" target="_blank" rel="noopener noreferrer">
              ${escapeHtml(hit.title)}
            </a>
            <button class="hit-ws-badge" data-jump-ws="${escapeHtml(hit.workspaceId)}">
              ${escapeHtml(hit.workspaceIcon)} ${escapeHtml(hit.workspaceName)}
            </button>
          </div>
          <div class="tab-domain">
            <span>${escapeHtml(hit.domain)}</span>
            ${hit.groupTitle ? `<span>· Group: ${escapeHtml(hit.groupTitle)}</span>` : ''}
            <span>· ${escapeHtml(formatDate(hit.savedAt))}</span>
          </div>
          ${hit.note ? `<div class="tab-note">${escapeHtml(hit.note)}</div>` : ''}
          <div class="hit-snippet">${safeSnippetHtml(hit.snippet)}</div>
        </div>
      `,
        )
        .join('')}
    </div>
  `;

  container.querySelectorAll('[data-jump-ws]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedWorkspaceId = btn.dataset.jumpWs;
      state.searchQuery = '';
      state.filterHasNotes = false;
      $('globalSearchInput').value = '';
      $('filterHasNotes').checked = false;
      renderSidebar();
      renderWorkspaceView();
    });
  });
}

function openReaderDrawer(workspaceId, tab) {
  state.readerTarget = { workspaceId, tab };
  $('readerTitle').textContent = tab.title;
  $('readerUrl').textContent = tab.url;
  $('readerUrl').href = safeHref(tab.url);
  $('readerNoteInput').value = tab.note || '';
  $('readerMeta').textContent = `${tab.domain} · Saved ${formatDate(tab.savedAt)}`;
  $('readerText').textContent =
    tab.contentText ||
    'No full-text snapshot was extracted for this tab. Enable "Extract page text" in the TabVault browser extension when saving tabs to make offline page content searchable.';
  $('drawerBackdrop').classList.remove('hidden');
  $('readerDrawer').classList.remove('hidden');
}

function closeReaderDrawer() {
  $('drawerBackdrop').classList.add('hidden');
  $('readerDrawer').classList.add('hidden');
  state.readerTarget = null;
}

function openWorkspaceModal(existing = null) {
  $('wsModalTitle').textContent = existing ? 'Edit Workspace' : 'New Workspace';
  $('wsEditId').value = existing?.id || '';
  $('wsIcon').value = existing?.icon || '🗂️';
  $('wsName').value = existing?.name || '';
  $('wsDesc').value = existing?.description || '';
  $('wsTags').value = existing?.tags?.join(', ') || '';
  $('wsColor').value = existing?.color || '#6366f1';
  $('wsNotes').value = existing?.notes || '';
  openModal('workspaceModal');
  setTimeout(() => $('wsName').focus(), 20);
}

async function downloadExport(format, workspaceId = null) {
  try {
    const params = new URLSearchParams({ format });
    if (workspaceId) params.set('workspaceId', workspaceId);
    const headers = {};
    if (state.token) {
      headers['Authorization'] = `Bearer ${state.token}`;
    }
    const res = await fetch(`/api/export?${params.toString()}`, { headers });
    if (res.status === 401) {
      openModal('settingsModal');
      throw new Error('Authentication required.');
    }
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const extMap = { markdown: 'md', md: 'md', html: 'html', bookmarks: 'html', json: 'json' };
    const ext = extMap[format] || 'json';
    const filename = `tabvault-export.${ext}`;
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch (err) {
    showToast(err.message);
  }
}

async function seedDemo() {
  try {
    await api('/api/demo/seed', { method: 'POST' });
    showToast('Demo workspaces loaded — try searching "SQLite" or "自托管"!');
    await refreshAll();
  } catch (err) {
    showToast(err.message);
  }
}

function initTheme() {
  const saved = localStorage.getItem('tabvault_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  $('themeToggleBtn').addEventListener('click', () => {
    const next =
      document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('tabvault_theme', next);
  });
}

function initEvents() {
  initTheme();

  // Search input debounce
  let searchTimer = null;
  $('globalSearchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      renderSidebar();
      if (state.searchQuery.trim() || state.filterHasNotes) {
        await runSearch();
      } else {
        renderWorkspaceView();
      }
    }, 140);
  });

  $('filterHasNotes').addEventListener('change', (e) => {
    state.filterHasNotes = e.target.checked;
    if (state.searchQuery.trim() || state.filterHasNotes) runSearch();
    else renderWorkspaceView();
  });

  $('filterCurrentWs').addEventListener('change', (e) => {
    state.filterCurrentWs = e.target.checked;
    if (state.searchQuery.trim() || state.filterHasNotes) runSearch();
  });

  $('clearTagFilterBtn').addEventListener('click', () => {
    state.activeTag = null;
    refreshAll();
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('globalSearchInput').focus();
      $('globalSearchInput').select();
    } else if (e.key === 'Escape') {
      closeReaderDrawer();
      ['workspaceModal', 'addTabModal', 'importModal', 'settingsModal'].forEach(closeModal);
    }
  });

  // Modals close buttons
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  $('drawerBackdrop').addEventListener('click', closeReaderDrawer);
  $('closeDrawerBtn').addEventListener('click', closeReaderDrawer);

  // Save tab note from reader drawer
  $('saveTabNoteBtn').addEventListener('click', async () => {
    if (!state.readerTarget) return;
    try {
      const { workspaceId, tab } = state.readerTarget;
      const note = $('readerNoteInput').value;
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tab.id)}`,
        { method: 'PATCH', body: { note } },
      );
      showToast('Tab note saved');
      closeReaderDrawer();
      await refreshAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  // New workspace
  $('newWorkspaceBtn').addEventListener('click', () => openWorkspaceModal());

  $('workspaceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const editId = $('wsEditId').value.trim();
      const body = {
        icon: $('wsIcon').value.trim() || '🗂️',
        name: $('wsName').value.trim(),
        description: $('wsDesc').value.trim(),
        tags: $('wsTags')
          .value.split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        color: $('wsColor').value,
        notes: $('wsNotes').value,
      };

      if (editId) {
        await api(`/api/workspaces/${encodeURIComponent(editId)}`, { method: 'PATCH', body });
        showToast('Workspace updated');
      } else {
        const res = await api('/api/workspaces', { method: 'POST', body });
        state.selectedWorkspaceId = res.workspace.id;
        showToast('Workspace created');
      }
      closeModal('workspaceModal');
      await refreshAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  // Add tab form
  $('addTabForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedWorkspaceId) return;
    try {
      const tab = {
        url: $('tabUrl').value.trim(),
        title: $('tabTitle').value.trim() || $('tabUrl').value.trim(),
        groupTitle: $('tabGroupTitle').value.trim() || null,
        groupColor: $('tabGroupTitle').value.trim() ? $('tabGroupColor').value : null,
        note: $('tabNote').value.trim(),
        contentText: $('tabContentText').value.trim(),
      };
      await api(`/api/workspaces/${encodeURIComponent(state.selectedWorkspaceId)}/tabs`, {
        method: 'POST',
        body: { tab },
      });
      $('addTabForm').reset();
      closeModal('addTabModal');
      showToast('Tab added & indexed');
      await refreshAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  // Export dropdown
  $('exportMenuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('exportMenu').classList.toggle('hidden');
  });
  document.addEventListener('click', () => $('exportMenu').classList.add('hidden'));
  $('exportMenu').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => downloadExport(btn.dataset.export));
  });

  // Import
  $('importBtn').addEventListener('click', () => openModal('importModal'));
  $('runImportBtn').addEventListener('click', async () => {
    const file = $('importFileInput').files?.[0];
    if (!file) {
      showToast('Please select a .json or .html file');
      return;
    }
    try {
      const text = await file.text();
      const isHtml = file.name.toLowerCase().endsWith('.html') || file.name.toLowerCase().endsWith('.htm');
      const res = await api('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'application/json' },
        body: text,
      });
      closeModal('importModal');
      showToast(`Imported ${res.importedWorkspaces} workspace(s)`);
      await refreshAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  // Demo seed
  $('seedDemoBtn').addEventListener('click', seedDemo);

  // Settings modal
  $('settingsBtn').addEventListener('click', () => {
    $('serverOriginDisplay').value = window.location.origin;
    $('authTokenInput').value = state.token;
    openModal('settingsModal');
  });
  $('copyOriginBtn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(window.location.origin);
    showToast('Server URL copied');
  });
  $('saveSettingsBtn').addEventListener('click', async () => {
    state.token = $('authTokenInput').value.trim();
    localStorage.setItem('tabvault_token', state.token);
    closeModal('settingsModal');
    showToast('Token saved');
    await refreshAll();
  });
}

initEvents();
refreshAll();
