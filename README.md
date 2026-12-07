# Project Hub (`antigravity-project-hub`)

[![Release](https://img.shields.io/github/v/release/TheMGVA/antigravity-project-hub?style=flat-square&color=18181b)](https://github.com/TheMGVA/antigravity-project-hub/releases/latest)
[![MCP Tools](https://img.shields.io/badge/MCP_Tools-67-257de0?style=flat-square)](https://github.com/TheMGVA/antigravity-project-hub)
[![Zero Dependencies](https://img.shields.io/badge/Runtime-Zero_Dependencies-0d7a5f?style=flat-square)](#安装步骤零依赖安装即用)
[![Platforms](https://img.shields.io/badge/OS-Windows_%7C_macOS_%7C_Linux-626269?style=flat-square)](#核心特性)
[![License: MIT](https://img.shields.io/badge/License-MIT-94949c?style=flat-square)](LICENSE)

适用于 **Google Antigravity** 的 **Claude Desktop 风格协调者项目工作台（Coordinator Project Workspace）** 插件——在本地完整复刻并扩展「常驻协调者 + 并行独立讨论串 + 自动唤醒回调 + 双层共享记忆 + 多目录上下文 + 本地定时巡查 + 实时交互总览看板 + 4 色用量与费用分析」一体化长期项目协作体验。

**零外部依赖、开箱即用**：内置预编译的单文件 MCP App（`dist/app.html`）与单文件 MCP Server（`dist/server.mjs`），Hook 与守护进程完全基于 Antigravity 自带的 Node.js 运行时（`node:sqlite` 等内置模块），**安装后无需 `npm install`**，原生支持 **Windows / macOS / Linux**（Windows 提供原生任务栏动态托盘徽标、任务栏闪烁与 Toast 通知；macOS 提供零依赖原生 `NSStatusBar` 顶部菜单栏图标与系统通知）。

[v1.5.0 重大更新](#v150-重大更新) · [界面预览](#界面预览) · [核心特性](#核心特性) · [架构概览](#架构概览) · [安装步骤](#安装步骤零依赖安装即用) · [**📖 详细使用教程**](docs/GUIDE.md) · [English Overview](#english-overview)

---

## v1.5.0 重大更新

- **60fps 零抖动渲染架构**：持久化壳层骨架 + 无依赖 Keyed DOM Morpher（滚动位置、焦点、中文 IME 输入与未保存草稿 100% 保留），配合 `snapshotRev` / `ifNoneMatch` 增量轮询、`lastSignature` 对话缓存与 MCP App 最大 3 并发队列限流，彻底告别闪烁、卡顿与旧快照闪回。
- **Claude Desktop 级双主题视觉与三栏工作台**：
  - 完整校准浅色 / 深色双主题与 Antigravity 原生宿主 CSS 变量，换装统一 1.5px 单色 SVG 图标与柔和马卡龙项目头像；
  - 宽屏（`>= 1040px`）新增可折叠 **`300px` 右侧知识检视器**（纸槽渐隐指令卡 + `MEMORY.md` 水位 + 置顶资料 + 4 色用量概览），窄侧栏（`360px`）标题零截断、浮层严格视口钳制；
  - 讨论串列表静止态零冗余按钮（Hover 浮现快捷解决与 `…` 菜单，支持**置顶排序 / 行内重命名**与 `L` 形产物预览）；详情页精简为 **44px 单行面包屑 + 无框编辑体正文 + 淡蓝用户胶囊 + 悬浮圆角输入框**；新增 **2 列项目目录页**与设置页**「使用情况」4 色堆叠 Token 表**。
- **协调者与讨论串双端深度精修 + 40+ 项底层加固**：
  - 新增 `hub_send_thread_message`（同主题直接追问旧串）、`hub_thread_read`（按需读全串）、`[HUB_MEMORY]` 零工具记忆回传、守护进程多回调批量合并唤醒、`scopePaths` 并行文件隔离与「对齐已解决原生归档」一键工具；
  - 跨项目绑定 5 层防串线 + 取消接入自愈；`hub-daemon` 异步非阻塞并行事件管线 + 失败退避重试；`registry.json` 跨进程文件锁 + `db.mjs` 事务局部更新；`usage.mjs` 批量 SQLite 缓存；Windows 托盘无 BOM 写入与看门狗、macOS `menubar.jxa` POSIX `$.kill` 零进程派生、以及 `.NET ZipArchive` 100% POSIX `/` 路径跨平台 Release 打包。

---

## 界面预览

> 以下均为 **Project Hub `v1.5.0`** 真实界面截图（使用脱敏示例数据，涵盖宽屏浅色/深色主题与 360px 窄侧栏模式）。

### 1. 宽屏三栏讨论串主控台（浅色 & 深色主题 · 可折叠左侧项目栏与右侧知识检视器）
![讨论串主控台 - 浅色模式](docs/screenshots/01-threads-overview.png)
![讨论串主控台 - 深色模式](docs/screenshots/01b-threads-dark-mode.png)

### 2. 面板内嵌讨论串对话视图（44px 单行面包屑 / 无框正文 / 悬浮圆角输入框 / 浅色 & 深色）
![讨论串对话视图 - 浅色](docs/screenshots/08-thread-viewer.png)
![讨论串对话视图 - 深色](docs/screenshots/08b-thread-viewer-dark.png)

### 3. 项目用量与成本分析（3 项活动 KPI / 4 色堆叠 Token 条 / 子代理与 `usage-monitor` SQLite 精准对账）
![项目用量与成本分析](docs/screenshots/09-usage-and-cost.png)

### 4. 实时交互式总览看板（临近里程碑高亮 / 下划线分组 / 卡片打勾自动回调协调者）
![实时交互式总览看板](docs/screenshots/02-live-dashboard.png)

### 5. 上下文与资料库（纸槽渐隐项目指令卡 / 置顶文件 / 多本地文件夹 / Artifacts）
![多目录上下文与资料库](docs/screenshots/03-context-library.png)

### 6. 双层共享记忆与项目指令（左导轨设置页 / `MEMORY.md` 水位条 / 专题列表 / 浮动自然语言记事栏）
![双层共享记忆与项目指令](docs/screenshots/04-memory-and-instructions.png)

### 7. 本地 5 字段 Cron 定时巡查（iOS 开关 / 唤醒协调者或新开讨论串 / 一键试跑）
![定时巡查例程](docs/screenshots/05-routines.png)

### 8. 通用设置与精确模型路由（协调者轻量高速 + 讨论串专用编排器）
![通用设置与精确模型路由](docs/screenshots/06-models-routing.png)

### 9. 高级与提醒（自动归档与一键对齐 / 跨项目授权 / 一键升级旧项目 / 内置热更新）
![高级与提醒设置](docs/screenshots/07-upgrade-and-updater.png)

### 10. 全局项目目录（2 列马卡龙图标卡片）与 360px 窄侧栏自适配
![全局项目目录](docs/screenshots/10-projects-directory.png)

<p align="center">
  <img src="docs/screenshots/11-narrow-aux-pane.png" alt="360px 窄侧栏自适配" width="360" />
</p>

---

## 核心特性

1. **Claude 参谋长式常驻协调者 + 并行独立讨论串（防上下文膨胀）**
   - 每个原生 Antigravity 项目可绑定并置顶 1 条**常驻协调者（Coordinator）**对话（`1.4.1-v4` 协议，现有项目零迁移自动热升级）：区分闲聊与派活、不确定的先 1–2 句对齐、同主题补充优先用 `hub_send_thread_message` 原串追问、新独立任务用 `hub_dispatch_thread` 并行派发并可选声明 `scopePaths` 防文件冲突；验收时支持 `hub_thread_read` 按需拉取清洗后的多轮详情。
   - 讨论串首轮上下文零重复注入（`SessionStart` 单次注入 + `PreInvocation` 双标志零竞态兜底），内置 4 条轻量 Worker 执行协议；完工时只需在末尾附 1–2 行 `[HUB_MEMORY: ...]` 即可免工具将关键决策/踩坑置顶回传协调者统一落盘。
   - `Stop` Hook 带 `fullyIdle` / `TERMINAL_CUSTOM_HOOK` 防假完工门控与 2 分钟防抖，经 `hub-daemon` 串行排队并支持多条积压回调**批量合并唤醒**（最多 6 条合为 1 条），避免并发波次下的唤醒风暴。
   - 标记「已解决」时自动校验实时 `RUN_STATE_RUNNING`（运行中禁止误归档），并显式回传原生归档同步状态；设置页提供**「对齐归档」**一键补齐历史遗留项。

2. **60fps 零抖动双主题工作台（宽屏全页 + 窄侧栏双形态）**
   - **宽屏三栏（`>= 1040px`）**：可收起左侧项目栏（含「所有项目」2 列总览）+ 居中阅读主列 + 可折叠 `300px` 右侧知识检视器（状态跨重开持久化）。
   - **窄侧栏（`360px` `aux_pane`）**：单行可点击项目名切换器（零截断）、横向可滚标签栏、所有浮层与弹窗自动视口边界钳制。
   - **讨论串列表与内嵌对话视图**：静止态清爽无按钮，Hover 浮现快捷「解决」与 `…` 菜单（置顶、行内重命名、复制直达链接、标为已读）；点击进入 44px 单行面包屑对话视图，支持无框编辑体 Markdown 与外链直开、悬浮圆角输入框（拖拽/粘贴截图、本机任意文件与系统文件夹选择器、`@` 文件/规则/记忆/讨论串/MCP 补全、`/` 技能与命令补全、按串隔离草稿与中文 IME 完整保护）。

3. **双层共享记忆（`MEMORY.md` + `memory/topics/`）与增量 Diff 热同步**
   - **常驻索引层（`MEMORY.md`）**：新建讨论串自动单次注入；内置 12 KB 提醒 / 16 KB 软上限水位监测与一键「让协调者瘦身」。
   - **按需专题层（`memory/topics/*.md`）**：长明细、排障日志与历史摘要拆至专题文件，索引层仅留精炼索引。
   - **跨轮增量 Diff 热同步（`PreInvocation` Hook）**：自动计算行级增量 Diff 注入变更片段（自带协调者自写防回声抑制），并追踪 `CHECKPOINT` 压缩自动补注协议保鲜提醒。

4. **精确模型路由 + 项目用量与成本分析**
   - 完整支持 Antigravity 原生模型分组（`Gemini 4 Neon / Carbon / Hydrogen`、`Claude Opus / Sonnet 5.5`、讨论串专用编排器及自定义模型 ID），协调者默认屏蔽重型编排器。
   - 设置页独立 **「使用情况」** 面板与顶栏用量浮层同步展示：活动 KPI（已完成讨论串 / Artifacts / 置顶与专题文件 / 等效价格）、**4 色堆叠 Token 条**（输入 / 输出 / 缓存写入 / 缓存读取）以及按串占比明细表；本机装有 `usage-monitor` 时自动只读直连其 `trajectory_store.sqlite` 批量对账（含多级 Subagent / Swarm / CHECKPOINT / 图像步精准去重归因），未安装时优雅降级隐藏价格列。

5. **一键升级旧项目、跨项目防串线与本地 5 字段 Cron 巡查**
   - 对 Antigravity 左侧既有老项目，支持一键无损升级（`hub_upgrade_project`）：幂等分页收编历史对话（超期旧对话同步归档原生侧边栏）、只读扫描 `README.md` / `AGENTS.md` 生成 `memory/topics/legacy-history.md` 并冷启动记忆与看板。
   - 新建项目内置 5 层跨项目防串线防线（会话归属预检、切换文件夹联动解绑、后端归属唯一性校验、同名目录 Key 自动去重、取消接入映射自愈）。
   - 本地 5 字段 Cron 定时巡查（唤醒协调者或按指定模型拉起新讨论串 + 原子 `last_slot` 防重 + 一键试跑）与默认隔离的跨项目只读授权白名单。

6. **跨平台原生桌面强提醒 & 零报错平滑热更新**
   - **Windows**：常驻任务栏动态数字托盘图标（无 BOM 原子配置 + 父进程看门狗 + 优雅退场无残留图标）+ 原生 WinRT Toast（遵循勿扰模式、清洗 ANSI 控制符）+ 任务栏闪烁。
   - **macOS**：零外部依赖（无需 Xcode CLT）遵循 HIG 规范的原生顶部菜单栏图标（`NSStatusBar` 模板 SF Symbol + 彩色圆点与等宽数字 + POSIX `$.kill` 零子进程开销 + 下拉摘要菜单与一键切回 Antigravity）+ 系统横幅与 Glass 提示音。
   - **Linux**：自动使用 `notify-send` 推送桌面通知。
   - **零限流在线热更新**：并行结合 `/releases/latest` 302 探测、`git ls-remote` 与 GitHub API；支持 Git fast-forward 或 POSIX 正斜杠 Release ZIP 校验安装（`node --check` 自检 + 全量备份 + 异常自动回滚）+ **响应后延迟触发 `RefreshMcpServers` 零报错平滑热重载**。

---

## 架构概览

```text
Antigravity App
├── Project Hub MCP App UI (dist/app.html) ──▶ MCP Server (dist/server.mjs, 67 tools)
│   • 60fps 持久壳层 + Keyed DOM Morpher             • snapshotRev/ifNoneMatch + SQLite 批量缓存
│   • 浅色/深色宿主 Token + 360px/1280px 响应式      • 跨项目唯一性防线 + 严格 Schema 校验
│                                                    │
│                                     (no-CSRF proxy via atomic file queue)
│                                                    ▼
├── Lifecycle Hooks (src/hooks/handler.mjs) ──▶ Sidecar Daemon (src/sidecar/daemon.mjs)
│   • SessionStart: 单次注入指令/记忆/协议          • 异步非阻塞并行事件管线 + 退避重试
│   • PreInvocation: Diff 热同步/防自回声/保鲜      • ConversationService CRUD 代理（带超时）
│   • PreToolUse: 精准锚定 ask_question 强提醒      • 批量合并唤醒协调者 + 讨论串追问投递
│   • Stop: 假完工门控/[HUB_MEMORY] 抽取/防抖       • 15s 本地 Cron 巡查 + Win/macOS/Linux 提醒
│                                                • 零限流 GitHub 版本检测 + 延迟无报错热更新
│
└── 项目本地隐藏目录 (<defaultDir>/.project-hub/)
    ├── project.json          # 项目配置、关联目录、模型路由、白名单
    ├── instructions.md       # 常驻项目指令（不修改项目根 AGENTS.md）
    ├── state.db              # SQLite WAL（讨论串含 pinned/scopePaths、定时巡查、日志）
    ├── memory/               # MEMORY.md + topics/*.md（含 legacy-history.md）
    ├── library/              # pinned.json + artifacts-index.json + artifacts/ + uploads/
    └── dashboards/*.json     # 实时交互式总览看板数据
```

---

## 安装步骤（零依赖，安装即用）

> **前置要求**：Google Antigravity 桌面端（内置 Node.js 24+ 运行时，无需本机额外安装 Node 或运行 `npm install`）。

### 方式 A：命令行克隆安装（推荐，后续可在面板一键热更新或 `git pull`）

**Windows (PowerShell)**：
```powershell
git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"
```

**macOS / Linux**：
```bash
git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub
```

### 方式 B：下载 Release ZIP 解压安装

前往 [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest) 下载最新版 `project-hub-v*.zip`（100% POSIX 正斜杠路径，全平台通用），解压出 `project-hub` 文件夹（确保 `plugin.json` 直接位于 `project-hub/` 根目录下），放入对应目录后重启 Antigravity 即可自动发现加载：
- **Windows**：`%USERPROFILE%\.gemini\config\plugins\project-hub`
- **macOS / Linux**：`~/.gemini/config/plugins/project-hub`

---

## 快速上手与详细教程

> 📘 **完整从零到高阶图文教程请阅读**：[**Project Hub 详细使用教程 (`docs/GUIDE.md`)**](docs/GUIDE.md)
> （包含：与原生 Antigravity 及 Usage Monitor 的关系、新项目接入与**旧项目一键升级**、协调者参谋长协议与讨论串分工、模型与编排器最佳实践、双层记忆与 `[HUB_MEMORY]`、右侧知识检视器与上下文、总览看板互动、定时巡查 Cron 速查表、**在线热更新与对齐归档**、跨项目隔离与 FAQ。）

**新项目 3 步极速体验**：
1. 在 Antigravity 左侧新建或打开一个本地项目，开启一条新对话作为**项目协调者**（建议选用 `Gemini 4 Neon · Low` 或 `Gemini 4 Hydrogen · Medium`）。
2. 发送一句话即可一键接入：
   > 请用 Project Hub 接入当前项目并绑定为协调者，然后打开右侧 Project Hub 面板。
3. 随后直接向协调者布置目标、并行派发讨论串，并在右侧面板（或宽屏全页三栏视图）实时查看进展、勾选看板、查看用量与管理记忆。

**已有旧项目：一句话无损升级**：
1. 在 Antigravity 左侧已有历史对话的旧项目中，新开 1 条对话作为协调者并发送：
   > 请用 Project Hub 升级当前旧项目，收编已有历史对话并提炼初始 MEMORY.md 与总览看板。
2. 协调者会自动分页幂等收编既有历史对话（超期旧对话同步归档原生侧边栏）、只读扫描 `README.md` / `AGENTS.md` 写入 `memory/topics/legacy-history.md`，并冷启动 `MEMORY.md` 与总览看板；日后随时可在「高级与提醒」补录新对话或点击**「对齐归档」**。

---

## 数据与隐私说明

- **100% 本地存储**：项目数据保存在各自工作目录的 `.project-hub/` 中；轻量全局索引、更新缓存与事件队列位于 `~/.gemini/antigravity/project-hub-data/`（自动定时清理过期队列与会话快照）。
- **零业务数据上传**：所有对话、代码、记忆与看板仅在本机 Antigravity `ConversationService` 与本地文件系统流转；仅「版本检测与热更新」功能会按需请求公开的 GitHub Releases 接口检查新版本（无任何账号上报或使用遥测）。
- **严格安全边界**：文件浏览、预览、置顶与 Artifacts 登记均执行 `realpathSync` 符号链接真实路径校验，彻底阻止越权路径遍历；跨项目绑定默认 5 层隔离拦截，跨项目只读查询默认关闭，需显式白名单授权。

---

## 本地开发与测试

```bash
npm install
npm run build        # 编译 dist/app.html 与零依赖 dist/server.mjs
npm run deploy       # 原子构建并部署到 ~/.gemini/config/plugins/project-hub
npm run package      # 打包跨平台 POSIX 正斜杠 Release ZIP -> release/project-hub-v<version>.zip

# 运行全部 9 套测试套件
npm run test:core
npm run test:hooks
npm run test:smoke
node test/routines_and_diff.test.mjs
node test/daemon_proxy.test.mjs
node test/upgrade_and_updater.test.mjs
node test/thread_viewer.test.mjs
node test/edge_cases.test.mjs
node test/v15_regressions.test.mjs
```

---

## English Overview

**Project Hub (`v1.5.0`)** brings a **Claude Desktop-grade Coordinator Project Workspace** natively to **Google Antigravity** (67 MCP tools, zero runtime dependencies) — featuring:

- **60fps Zero-Jank Dual-Theme MCP App**: Persistent shell + zero-dependency keyed DOM morpher (preserving scroll, focus, CJK IME composition & unsaved drafts), calibrated Light & Dark Antigravity host CSS tokens, collapsible `300px` Right Knowledge Inspector on wide screens (`>= 1040px`), 2-column Projects Directory, zero-truncation `360px` aux side pane, calm resting thread rows with hover quick-actions (`…` menu for inline Rename / Pin / Resolve), 44px single-line breadcrumb thread drill-in with borderless editorial prose & floating rounded composer (`📎` files/paste/drop, OS folder picker, `@` mentions, `/` commands), paper-in-well fade-masked Instructions card, 2-pane Settings with CSS iOS toggles, and a full **Usage tab** with 3-KPI summary, 4-color stacked token bar (Input / Output / Cache Write / Cache Read) & optional `usage-monitor` SQLite cost/subagent attribution.
- **Hardened Coordinator & Worker Thread Engine**: Chief-of-Staff Coordinator protocol (`1.4.1-v4`) with `hub_send_thread_message` & `hub_thread_read`, single-injection Turn-0 worker context + zero-tool `[HUB_MEMORY]` relay, `scopePaths` parallel isolation, `fullyIdle` Stop-hook gating, non-blocking async `hub-daemon` with batch wake coalescing & transient retry, cross-project 5-layer isolation with self-healing unregister, cross-process `registry.json` locking + transactional SQLite partial updates, `realpathSync` symlink containment, one-click legacy project upgrade with overdue auto-archiving & archive reconciliation, cross-platform native desktop alerts (**Windows taskbar tray + WinRT toast**, **zero-dependency macOS native `NSStatusBar`**, **Linux `notify-send`**), and a **zero-rate-limit GitHub hot-updater** with deferred non-blocking `RefreshMcpServers` reload and 100% POSIX `/` release ZIPs.

### Zero-Dependency Install
No `npm install` needed — `dist/app.html` and `dist/server.mjs` are pre-bundled and hooks/sidecars run directly on Antigravity's built-in Node.js runtime:

- **macOS / Linux**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub`
- **Windows (PowerShell)**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"`
- Or download `project-hub-v*.zip` from [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest), extract into your Antigravity plugins directory, and restart Antigravity.

Open any Antigravity project conversation and ask: *"Attach this project to Project Hub as Coordinator and open the Project Hub panel."* (Or for an existing project with prior chats: *"Upgrade this existing project with Project Hub, import legacy conversations, and bootstrap MEMORY.md and a live dashboard."*) See [`docs/GUIDE.md`](docs/GUIDE.md) for the complete walkthrough.

---

## License

Released under the [MIT License](LICENSE).
