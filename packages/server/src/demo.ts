import type { Workspace } from '@tabvault/shared';

export function buildDemoWorkspaces(): Workspace[] {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

  return [
    {
      id: 'ws_demo_selfhost',
      name: 'Self-Hosting & Homelab Stack',
      description: 'Reverse proxies, SQLite WAL tuning, Docker Compose hardening, and zero-ops backup notes.',
      icon: '🏠',
      color: '#6366f1',
      tags: ['selfhosted', 'docker', 'sqlite', 'homelab'],
      notes:
        'Goal: keep every personal service under 150MB RAM with single-file SQLite + Litestream or restic backup. Avoid heavy Redis/Postgres stacks unless truly needed.',
      pinned: true,
      sourceDevice: 'Workstation',
      groups: [
        { id: 'grp_infra', title: 'Core Infra', color: 'blue' },
        { id: 'grp_sqlite', title: 'SQLite & Storage', color: 'green' },
      ],
      tabs: [
        {
          id: 'tab_demo_1',
          url: 'https://www.sqlite.org/wal.html',
          title: 'Write-Ahead Logging (WAL) — SQLite Official Docs',
          domain: 'sqlite.org',
          pinned: true,
          groupId: 'grp_sqlite',
          groupTitle: 'SQLite & Storage',
          groupColor: 'green',
          position: 0,
          note: 'Enable WAL mode + PRAGMA synchronous=NORMAL for concurrent readers and fast commits.',
          excerpt:
            'WAL provides more concurrency as readers do not block writers and a writer does not block readers. Reading and writing can proceed concurrently.',
          contentText:
            'Write-Ahead Logging (WAL) in SQLite provides significantly higher concurrency because readers do not block writers and writers do not block readers. Checkpointing transfers frames from the WAL file back into the main database file automatically at 1000 pages by default.',
          savedAt: hoursAgo(2),
        },
        {
          id: 'tab_demo_2',
          url: 'https://www.sqlite.org/fts5.html',
          title: 'SQLite FTS5 Extension — Full-Text Search & Trigram Tokenizer',
          domain: 'sqlite.org',
          pinned: false,
          groupId: 'grp_sqlite',
          groupTitle: 'SQLite & Storage',
          groupColor: 'green',
          position: 1,
          note: 'Trigram tokenizer enables substring matching and CJK full-text search without external plugins.',
          excerpt:
            'FTS5 is an SQLite virtual table module that provides full-text search functionality with BM25 ranking, snippet extraction, and trigram substring matching.',
          contentText:
            'SQLite FTS5 supports custom tokenizers including unicode61, porter, and trigram. The trigram tokenizer indexes every 3-character sequence, enabling fast substring queries and CJK Chinese/Japanese/Korean full-text search directly inside SQLite with zero external search engine like Elasticsearch or Meilisearch.',
          savedAt: hoursAgo(2),
        },
        {
          id: 'tab_demo_3',
          url: 'https://caddyserver.com/docs/automatic-https',
          title: 'Automatic HTTPS — Caddy Documentation',
          domain: 'caddyserver.com',
          pinned: false,
          groupId: 'grp_infra',
          groupTitle: 'Core Infra',
          groupColor: 'blue',
          position: 2,
          note: '2-line reverse proxy config with automatic Let’s Encrypt TLS renewal.',
          excerpt:
            'Caddy automatically obtains and renews TLS certificates for all your sites and redirects HTTP to HTTPS by default.',
          contentText:
            'Caddy reverse_proxy localhost:8787 handles automatic HTTPS certificates via ACME, HTTP/3 QUIC, and graceful reloads. Ideal front-end reverse proxy for self-hosted apps running in Docker Compose.',
          savedAt: hoursAgo(3),
        },
      ],
      createdAt: hoursAgo(48),
      updatedAt: hoursAgo(2),
      deletedAt: null,
    },
    {
      id: 'ws_demo_ai_agents',
      name: 'AI Coding Agents & MCP 调研笔记',
      description: 'Model Context Protocol 规范、上下文压缩技巧与本地 Agent 工作流参考。',
      icon: '🤖',
      color: '#10b981',
      tags: ['ai', 'mcp', 'agents', 'devtools'],
      notes:
        '重点关注：减少 MCP tools/list 的 Schema Token 膨胀，以及使用离线全文索引代替把大文件直接塞进上下文窗口。',
      pinned: true,
      sourceDevice: 'MacBook Pro',
      groups: [
        { id: 'grp_mcp', title: 'MCP Spec', color: 'purple' },
        { id: 'grp_eval', title: 'Context & Benchmarks', color: 'orange' },
      ],
      tabs: [
        {
          id: 'tab_demo_4',
          url: 'https://modelcontextprotocol.io/specification',
          title: 'Model Context Protocol (MCP) Architecture & Specification',
          domain: 'modelcontextprotocol.io',
          pinned: false,
          groupId: 'grp_mcp',
          groupTitle: 'MCP Spec',
          groupColor: 'purple',
          position: 0,
          note: '核心传输层支持 stdio 与 Streamable HTTP，注意能力协商与超时处理。',
          excerpt:
            'MCP standardizes how AI applications connect to external tools, data sources, and prompts over JSON-RPC 2.0.',
          contentText:
            'Model Context Protocol (MCP) 使用 JSON-RPC 2.0 连接宿主应用与工具服务端，支持 Resources、Tools 与 Prompts 三大原语。在自托管和本地优先架构中，可将本地 SQLite 知识库或浏览器标签快照直接暴露给 Agent 检索。',
          savedAt: hoursAgo(6),
        },
        {
          id: 'tab_demo_5',
          url: 'https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3',
          title: 'Chrome Extensions Manifest V3 & Tab Groups API Guide',
          domain: 'developer.chrome.com',
          pinned: false,
          groupId: 'grp_eval',
          groupTitle: 'Context & Benchmarks',
          groupColor: 'orange',
          position: 1,
          note: 'MV3 Service Worker + chrome.tabGroups + scripting API 用来提取页面正文并无损恢复标签分组。',
          excerpt:
            'Manifest V3 replaces persistent background pages with event-driven service workers and fine-grained activeTab/scripting permissions.',
          contentText:
            'Chrome Extensions Manifest V3 supports chrome.tabs, chrome.tabGroups, and chrome.scripting.executeScript to extract readable article text from open tabs before archiving and closing them to save gigabytes of browser RAM. 跨浏览器支持 Chrome、Edge、Brave 与 Firefox MV3。',
          savedAt: hoursAgo(8),
        },
      ],
      createdAt: hoursAgo(72),
      updatedAt: hoursAgo(6),
      deletedAt: null,
    },
    {
      id: 'ws_demo_crypto_sync',
      name: 'Zero-Server E2EE Sync Design',
      description: 'WebCrypto AES-256-GCM + GitHub Contents API + WebDAV conflict-free synchronization.',
      icon: '🔐',
      color: '#f59e0b',
      tags: ['security', 'webcrypto', 'git-sync', 'webdav'],
      notes:
        'Users without a VPS should still own 100% of their browser sessions by syncing AES-GCM encrypted JSON snapshots to a private GitHub repo or WebDAV drive (Nextcloud / Jianguoyun / Alist).',
      pinned: false,
      sourceDevice: 'Linux Laptop',
      groups: [],
      tabs: [
        {
          id: 'tab_demo_6',
          url: 'https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto',
          title: 'SubtleCrypto — MDN Web Docs (PBKDF2 + AES-GCM)',
          domain: 'developer.mozilla.org',
          pinned: false,
          groupId: null,
          groupTitle: null,
          groupColor: null,
          position: 0,
          note: '210,000 PBKDF2-SHA256 iterations + random 96-bit IV per sync write.',
          excerpt:
            'The SubtleCrypto interface of the Web Crypto API provides low-level cryptographic functions including PBKDF2 key derivation and AES-GCM authenticated encryption.',
          contentText:
            'WebCrypto SubtleCrypto works natively in Chrome/Firefox MV3 service workers and Node.js without third-party cryptographic dependencies. Authenticated encryption with AES-256-GCM protects both confidentiality and integrity of synced workspace bundles.',
          savedAt: hoursAgo(20),
        },
        {
          id: 'tab_demo_7',
          url: 'https://docs.github.com/en/rest/repos/contents',
          title: 'GitHub REST API — Repository Contents (Create/Update File)',
          domain: 'docs.github.com',
          pinned: false,
          groupId: null,
          groupTitle: null,
          groupColor: null,
          position: 1,
          note: 'Use file SHA optimistic locking when pushing vault.json to a private repo.',
          excerpt:
            'Create or update file contents in a GitHub repository using base64-encoded content and the blob SHA for conflict detection.',
          contentText:
            'By storing workspace bundles in a private GitHub repository via the REST Contents API, every sync automatically gains Git commit history, cross-device availability, and zero monthly hosting cost.',
          savedAt: hoursAgo(24),
        },
      ],
      createdAt: hoursAgo(96),
      updatedAt: hoursAgo(20),
      deletedAt: null,
    },
  ];
}
