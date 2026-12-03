# Project Hub (`antigravity-project-hub`)

适用于 **Google Antigravity** 的 **Claude 风格协调者项目工作台（Coordinator Project Workspace）** 插件——在本地完整复刻「常驻协调者 + 并行独立讨论串 + 自动唤醒回调 + 双层共享记忆 + 多目录上下文 + 本地定时巡查 + 交互式总览看板」一体化协作体验。

**零外部依赖、开箱即用**：内置预编译的单文件 MCP App（`dist/app.html`）与单文件 MCP Server（`dist/server.mjs`），Hook 与守护进程完全基于 Antigravity 自带的 Node.js 运行时（`node:sqlite` 等内置模块），**安装后无需 `npm install`**，支持 **Windows / macOS / Linux**（Windows 额外提供原生任务栏托盘徽标、任务栏闪烁与 Toast 弹窗）。

[界面预览](#界面预览) · [核心特性](#核心特性) · [安装步骤](#安装步骤零依赖安装即用) · [**📖 详细使用教程**](docs/GUIDE.md) · [English Overview](#english-overview)

---

## 界面预览

> 以下均为插件真实界面截图（使用脱敏开源示例数据）。

### 1. 讨论串主控台（等待处理 / 并行运行 / 待验收 / `🔄 同步旧对话` / 点击直进对话）
![讨论串主控台](docs/screenshots/01-threads-overview.png)

### 2. 面板内嵌讨论串对话视图（`← 返回讨论串` / 实时流式记录 / 待处理提问卡 / 底部直接追问）
![面板内嵌讨论串对话视图](docs/screenshots/08-thread-viewer.png)

### 3. 实时交互式总览看板（里程碑倒计时 / 卡片打勾自动回调协调者 / `×` 关闭与 `＋` 重开标签）
![实时交互式总览看板](docs/screenshots/02-live-dashboard.png)

### 4. 多目录上下文、置顶文件与资料库 Artifacts
![多目录上下文与资料库](docs/screenshots/03-context-library.png)

### 5. 双层共享记忆（`MEMORY.md` 水位条 + `topics/` 专题）与常驻项目指令
![双层共享记忆与项目指令](docs/screenshots/04-memory-and-instructions.png)

### 6. 本地 5 字段 Cron 定时巡查（唤醒协调者 / 拉起新讨论串 / 一键试跑）
![定时巡查例程](docs/screenshots/05-routines.png)

### 7. 精确模型路由（协调者轻量高速 + 讨论串专用编排器）
![精确模型路由](docs/screenshots/06-models-routing.png)

### 8. 一键升级旧项目、内置版本检测与热更新、强提醒设置
![升级旧项目、在线热更新与强提醒设置](docs/screenshots/07-upgrade-and-updater.png)

---

## 核心特性

1. **常驻协调者 + 并行独立讨论串（防上下文膨胀）**
   - 每个原生 Antigravity 项目可绑定并置顶 1 条**常驻协调者（Coordinator）**对话：轻量问答直接回复，重型编码/调研/文档/排障任务通过 `hub_dispatch_thread` 派发给独立持久化**讨论串（Thread）**并行执行。
   - 讨论串完工或卡住时，由生命周期 `Stop` Hook 自动解析结果摘要、Token 用量与等待项，经后台守护进程 `hub-daemon` **串行排队唤醒协调者**（内置防冲突冷却与长达 ~29 分钟自适应忙等待队列），无需人工复制粘贴。
   - 标记为「已解决」的讨论串支持自动归档原生会话，保持左侧列表清爽；在面板点击「重新打开」即可自动取消归档继续对话。

2. **精确模型路由（支持全部 Antigravity 原生模型 + 讨论串专用编排器）**
   - 按 Antigravity 原生模型菜单分组提供全部服务端实测精确命中的模型（`Gemini 4 Neon`、`Gemini 4 Carbon`、`Gemini 4 Hydrogen`、`Claude Opus 5.5`、`Claude Sonnet 5.5` 等），同时支持保存自定义模型 ID。
   - **协调者与讨论串分工**：协调者推荐轻量高速模型（默认屏蔽编排器，避免套娃拖慢路由），重型讨论串可选用 `编排器 · Gemini 4 Neon / Carbon / Argon`；已打开会话也可随时通过 Antigravity 底部原生选择器切换任意模型。

3. **双层共享记忆（`MEMORY.md` + `memory/topics/`）与行级 Diff 热同步**
   - **常驻索引层（`MEMORY.md`）**：新建讨论串自动注入；内置 12 KB 提醒 / 16 KB 软上限水位监测，防止记忆膨胀。
   - **按需专题层（`memory/topics/*.md`）**：长明细、排障日志与决策归档拆至专题文件，索引层只留一行摘要。
   - **跨轮增量 Diff 热同步（`PreInvocation` Hook）**：讨论串或协调者处于多轮对话中，若其他并行讨论串修改了 `MEMORY.md`，下一轮调用前仅自动注入行级增量 Diff，大幅节省 Token。

4. **多标签控制面板（MCP App 侧边栏 + 全屏双视图）**
   - **讨论串 + 内嵌对话视图（类 Claude 丝滑进入与秒回）**：按「等待您处理 / 运行中 / 待查收 / 已解决」分组追踪；**点击任意讨论串卡片或「查看对话 ›」直接在面板内切入完整对话流**（自动脱壳展示干净任务、合并工具调用摘要、渲染 Markdown/代码块/可点文件链接、高亮 `ask_question` 提问卡并自动刷新），底部可直接输入追问经守护进程投递（已解决讨论串追问时自动取消归档），左上角 **`← 返回讨论串`**（或按 `Esc`）一秒切回列表；同时协调者消息也默认附带一键直达原生的 `[标题](conversation://...)` 链接。
   - **上下文**：支持挂载多个本地关联文件夹，浏览目录、固定（Pin）常用文件、安全预览并挂载至当前上下文（内置二进制文件防护与越权路径拦截）、以及持久化登记项目 Artifacts。
   - **记忆与设置**：内嵌 `MEMORY.md` / 专题 / `instructions.md` 编辑器、本地 5 字段 Cron **定时巡查**（支持唤醒协调者或按指定模型拉起新讨论串 + 同分钟 `last_slot` 防重 + 一键「立即试跑」）、项目暂停、跨项目只读授权白名单与安全取消接入（不删本地文件）。
   - **实时交互式总览看板**：可同时固定多个看板标签页，支持点 **`×`** 关闭标签页（不删数据）与 **`＋`** 菜单随时重开或新建；卡片勾选框点击即持久化并自动回传 `［总览打勾］` 通知协调者。

5. **一键升级已有旧项目（Claude 同款历史收编）**
   - 对 Antigravity 左侧已有的老项目，直接发送「用 Project Hub 升级当前旧项目」或在面板勾选/点击 **`🔄 同步旧对话`**：自动幂等收编该项目下既有历史对话为受追踪讨论串，只读扫描现有 `README.md` / `AGENTS.md` 并汇总至 `memory/topics/legacy-history.md`，由协调者自动提炼初始 `MEMORY.md` 与进度总览看板。

6. **强提醒系统、内置版本检测与一键热更新**
   - **Windows**：常驻系统任务栏通知区动态数字徽标图标（空闲灰 `P` / 运行蓝 / 待查绿 / 待处理橙色脉冲）+ 原生 Toast / 托盘气泡 + 提示音 + 任务栏闪烁（`FlashWindowEx`），点击托盘图标直切回 Antigravity；内置「发送测试提醒」一键自检。
   - **macOS / Linux**：自动使用 `osascript` / `notify-send` 弹出原生系统通知。
   - **内置在线热更新**：自动检测 GitHub 最新 Release；发现新版时顶栏显示 **`⬆️ vX.Y.Z`**，支持 Git fast-forward 或 Release ZIP 安全下载校验（`node --check` 语法自检 + 全量备份 + 异常自动回滚）并一键热重载，也支持开启自动下载安装。

---

## 架构概览

```text
Antigravity App
├── Project Hub MCP App UI (dist/app.html) ──▶ MCP Server (dist/server.mjs, 59 tools)
│                                                    │
│                                     (no-CSRF proxy via atomic file queue)
│                                                    ▼
├── Lifecycle Hooks (src/hooks/handler.mjs) ──▶ Sidecar Daemon (src/sidecar/daemon.mjs)
│   • SessionStart: 注入指令 + 双层记忆           • 代理 ConversationService CRUD
│   • PreInvocation: MEMORY.md 增量 Diff 热同步    • 串行唤醒协调者与讨论串追问投递
│   • PreToolUse: 捕获 ask_question 强提醒         • 15s 轮询本地 5 字段 Cron 定时巡查
│   • Stop: 解析摘要/Token + 排队唤醒协调者        • OS 通知 + Windows 任务栏托盘/闪烁
│                                                • 后台 GitHub 版本检测 + 一键安全热更新
│
└── 项目本地隐藏目录 (<defaultDir>/.project-hub/)
    ├── project.json          # 项目配置、关联目录、模型默认路由、白名单
    ├── instructions.md       # 常驻项目指令（不修改项目根 AGENTS.md）
    ├── state.db              # SQLite WAL（讨论串、定时巡查、活动日志）
    ├── memory/               # MEMORY.md + topics/*.md（含 legacy-history.md）
    ├── library/              # pinned.json + artifacts-index.json + artifacts/
    └── dashboards/*.json     # 实时交互式总览看板数据
```

---

## 安装步骤（零依赖，安装即用）

> **前置要求**：Google Antigravity 桌面端（内置 Node.js 24+ 运行时，无需本机额外安装 Node 或运行 `npm install`）。

### 方式 A：命令行克隆安装（推荐，后续可 `git pull` 更新）

**Windows (PowerShell)**：
```powershell
git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"
```

**macOS / Linux**：
```bash
git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub
```

### 方式 B：下载 Release ZIP 解压安装

前往 [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest) 下载最新版 `project-hub-v*.zip`，解压出 `project-hub` 文件夹（确保 `plugin.json` 直接位于 `project-hub/` 根目录下），放入对应目录后重启 Antigravity 即可自动发现加载：
- **Windows**：`%USERPROFILE%\.gemini\config\plugins\project-hub`
- **macOS / Linux**：`~/.gemini/config/plugins/project-hub`

---

## 快速上手与详细教程

> 📘 **完整从零到高阶图文教程请阅读**：[**Project Hub 详细使用教程 (`docs/GUIDE.md`)**](docs/GUIDE.md)
> （包含：与原生 Antigravity 界面及 Usage Monitor 的关系、新项目接入与**旧项目一键升级**、协调者 vs 讨论串分工模板、模型与编排器最佳实践、双层记忆瘦身、总览看板互动、定时巡查 Cron 速查表、**内置版本检测与热更新**、跨项目授权与常见问题 FAQ。）

**新项目 3 步极速体验**：
1. 在 Antigravity 左侧新建或打开一个本地项目，开启一条新对话作为**项目协调者**（建议选用 `Gemini 4 Neon · Low` 或 `Gemini 4 Hydrogen · Medium`）。
2. 发送一句话即可一键接入：
   > 请用 Project Hub 接入当前项目并绑定为协调者，然后打开右侧 Project Hub 面板。
3. 随后直接向协调者布置目标、并行派发讨论串，并在右侧面板实时查看进展、勾选看板与管理记忆。

**已有旧项目：一句话无损升级**：
1. 在 Antigravity 左侧已有历史对话的旧项目中，新开 1 条对话作为协调者并发送：
   > 请用 Project Hub 升级当前旧项目，收编已有历史对话并提炼初始 MEMORY.md 与总览看板。
2. 协调者会自动幂等收编既有历史对话、只读扫描 `README.md` / `AGENTS.md` 写入 `memory/topics/legacy-history.md`，并冷启动 `MEMORY.md` 与总览看板；日后手开的新对话随时点 **`🔄 同步旧对话`** 即可补录。

---

## 数据与隐私说明

- **100% 本地存储**：项目数据保存在各自工作目录的 `.project-hub/` 中；轻量全局索引、更新缓存与事件队列位于 `~/.gemini/antigravity/project-hub-data/`（自动定时清理历史队列与过期会话快照）。
- **零业务数据上传**：所有对话、代码、记忆与看板仅在本机 Antigravity `ConversationService` 与本地文件系统流转；仅「版本检测与热更新」功能会按需请求公开的 GitHub Releases 接口检查新版本（无任何账号上报或使用遥测）。
- **权限边界保护**：文件浏览与预览严格限定在已授权的关联文件夹内，阻止越权路径遍历；跨项目只读查询默认关闭，需目标项目在白名单显式授权。

---

## 本地开发与测试

```bash
npm install
npm run build        # 编译 dist/app.html 与零依赖 dist/server.mjs
npm run deploy       # 构建并部署到 ~/.gemini/config/plugins/project-hub
npm run package      # 打包零依赖 Release ZIP -> release/project-hub-v<version>.zip

# 运行测试套件
npm run test:core
npm run test:hooks
npm run test:smoke
```

---

## English Overview

**Project Hub** brings a Claude-style **Coordinator Project Workspace** natively to **Google Antigravity** (59 MCP tools) — featuring a persistent Project Coordinator, parallel persistent worker threads with an **in-panel conversation viewer, inline follow-up composer, and instant `← Back` navigation**, automatic serialized coordinator wakeup, **one-click existing project upgrade** (`hub_upgrade_project` / `🔄 Sync Legacy Threads` to idempotently import prior native conversations and bootstrap memory), dual-tier memory (`MEMORY.md` + `memory/topics/*.md`) with `PreInvocation` line-diff hot-sync, multi-folder context & artifacts, local 5-field cron routines, live interactive overview dashboards, native OS alerts (including a dynamic Windows taskbar tray badge, flash, and toast notifications), and a **built-in GitHub version checker & safe hot-updater** (`git pull --ff-only` or Release ZIP with `node --check` syntax validation, backup, and automatic rollback).

### Zero-Dependency Install
No `npm install` needed — both `dist/app.html` and `dist/server.mjs` are pre-bundled and hooks/sidecars use Antigravity's built-in Node.js runtime (`node:sqlite`, etc.):

- **macOS / Linux**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub`
- **Windows (PowerShell)**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"`
- Or extract `project-hub-v*.zip` from [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest) into your Antigravity plugins directory and restart Antigravity.

Open any Antigravity project conversation and ask: *"Attach this project to Project Hub as Coordinator and open the Project Hub panel."* (Or for an existing project with prior chats: *"Upgrade this existing project with Project Hub, import legacy conversations, and bootstrap MEMORY.md and a live dashboard."*) See [`docs/GUIDE.md`](docs/GUIDE.md) for the complete walkthrough.

---

## License

Released under the [MIT License](LICENSE).
