<div align="center">

# 🗂️ TabVault

**极简自托管 / Git & WebDAV 同步的跨浏览器研究工作区与标签页全文检索库**

*一键按项目归档几十个标签页（保留原生标签分组与网页正文快照），立刻关闭标签释放数 GB 内存；毫秒级中英文全文检索历史网页内容，零商业云锁定。*

[![MIT License](https://img.shields.io/badge/license-MIT-6366f1.svg)](LICENSE)
[![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-339933.svg)](https://nodejs.org)
[![零运行时依赖](https://img.shields.io/badge/服务端运行时依赖-0-10b981.svg)](#架构设计)

[English](README.md) · [简体中文](README.zh-CN.md)

</div>

---

## 为什么做 TabVault？

重度开发者和研究者经常围绕一个课题同时开 50～100 个标签页，却始终面临三个痛点：
1. **浏览器自带云同步**绑定商业账号，且一旦关闭标签页就无法搜到网页正文内容。
2. **传统会话管理插件**只存标题和 URL，两周后想找*“之前看过的那篇讲 SQLite WAL checkpoint 的文章”*根本搜不到。
3. **重型自托管书签系统**动辄要起 Postgres + Redis + 独立搜索引擎容器，维护成本太高。

**TabVault** 采用极简设计：
- **零外部数据库、零 `node-gyp` 编译、零服务端第三方运行时依赖**：直接使用 Node.js 内置 `node:sqlite`（WAL 模式 + **FTS5 `trigram` 中英文全文检索**）。
- **无服务器也能跨设备同步**：除了自托管模式，浏览器插件还原生支持 **GitHub 私有仓库同步** 和 **WebDAV 同步**（适配 Nextcloud / Alist / 坚果云 / 群晖 NAS），并支持客户端 **AES-256-GCM 端到端加密（E2EE）**。

---

## 核心特性

- **🗂️ 项目工作区模型**：一键保存当前窗口 / 全部窗口 / 当前标签页到指定工作区，支持图标、主题色、标签与 Markdown 研究笔记。
- **🎨 无损保留原生标签分组与固定标签**：自动捕获 Chrome / Edge 的 Tab Groups 标题与颜色，一键在新窗口或当前窗口原样恢复。
- **📄 网页正文快照 & 释放内存**：保存前可选自动提取网页可读正文并关闭未固定标签页；即使原网页 404 或离线，也能在 Web 看板右侧阅读抽屉里查阅全文与笔记。
- **⚡ 毫秒级中英文全文检索**：基于 SQLite FTS5 `trigram` 分词 + 1–2 字短词精准回退，支持 `Ctrl+K` 瞬搜标题、URL、域名、笔记、标签与归档正文，带 `<mark>` 片段高亮。
- **🔄 4 种同步模式（冲突安全的 LWW 合并）**：
  1. **纯本地离线**（`chrome.storage.local`）
  2. **自托管 TabVault 服务端**（Docker 一键部署 + 现代 Web 看板）
  3. **GitHub 私有仓库同步**（零 VPS 成本，自带 Git 历史记录 + 可选 AES-256-GCM 加密）
  4. **WebDAV 同步**（适配 Nextcloud / Alist / 坚果云 + 可选 AES-256-GCM 加密）
- **📦 零锁定导入导出**：支持导入 Chrome / Edge / Firefox 导出的标准 `bookmarks.html` 与 TabVault JSON；支持一键导出 JSON、Markdown 研究档案与标准书签 HTML。

---

## 快速开始

### 方式一：Docker Compose 一键自托管（推荐）

```bash
git clone https://github.com/kene220/tab-vault.git
cd tab-vault
docker compose up -d
```

浏览器打开 **`http://localhost:8787`** 即可使用，SQLite 数据持久化在 `tabvault_data` 卷中。
如需公网访问，请在 `docker-compose.yml` 中取消 `TABVAULT_TOKEN` 注释以开启 Bearer Token 鉴权。

### 方式二：本地 Node.js 直接启动（Node ≥ 22.13）

```bash
git clone https://github.com/kene220/tab-vault.git
cd tab-vault
npm install
npm run build
npm run seed   # 载入内置中英文演示工作区并启动 http://127.0.0.1:8787
```

---

## 安装浏览器插件

执行 `npm run build` 后（或直接下载 Release 中的 zip 压缩包）：

- **Chrome / Edge / Brave / Arc**：打开 `chrome://extensions`（或 `edge://extensions`）→ 开启“开发者模式” → 点击“加载已解压的扩展程序” → 选择 `packages/extension/dist/chrome`。默认快捷键 `Alt+Shift+S`。
- **Firefox（≥ 121）**：打开 `about:debugging#/runtime/this-firefox` → “临时载入附加组件” → 选择 `packages/extension/dist/firefox/manifest.json`。

---

## 架构设计

```text
tab-vault/
├── packages/
│   ├── shared/      # 共享类型、LWW 冲突合并、WebCrypto AES-256-GCM 加密、MD/书签导入导出
│   ├── server/      # 零依赖 Node.js 服务端（node:sqlite FTS5 + node:http + CLI）
│   └── extension/   # Chrome/Edge & Firefox 跨浏览器 MV3 插件与 4 种同步适配器
├── web/             # 零构建依赖的现代暗/亮双色 Web 看板
├── scripts/         # 跨平台插件 ZIP 打包脚本
└── docker-compose.yml
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎提 Issue 和 PR！
