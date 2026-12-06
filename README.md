# Project Hub (`antigravity-project-hub`)

适用于 **Google Antigravity** 的 **Claude 风格协调者项目工作台（Coordinator Project Workspace）** 插件——在本地完整复刻「常驻协调者 + 并行独立讨论串 + 自动唤醒回调 + 双层共享记忆 + 多目录上下文 + 本地定时巡查 + 交互式总览看板」一体化协作体验。

**零外部依赖、开箱即用**：内置预编译的单文件 MCP App（`dist/app.html`）与单文件 MCP Server（`dist/server.mjs`），Hook 与守护进程完全基于 Antigravity 自带的 Node.js 运行时（`node:sqlite` 等内置模块），**安装后无需 `npm install`**，支持 **Windows / macOS / Linux**（Windows 提供原生任务栏托盘徽标、任务栏闪烁与 Toast 弹窗；macOS 提供零依赖原生顶部菜单栏动态状态图标与系统通知）。

[界面预览](#界面预览) · [v1.5.0 亮点](#v150-重大更新) · [核心特性](#核心特性) · [安装步骤](#安装步骤零依赖安装即用) · [**📖 详细使用教程**](docs/GUIDE.md) · [English Overview](#english-overview)

---

## v1.5.0 重大更新

- **60fps 零抖动渲染架构**：持久化壳层骨架 + 零依赖 Keyed DOM Morpher（滚动位置、中文 IME 输入与未保存草稿 100% 保留），配合 `snapshotRev` / `ifNoneMatch` 增量轮询与 `lastSignature` 局部刷新，彻底告别周期性全量重绘闪烁。
- **Claude Desktop 级双主题视觉与工作台布局**：完整明/暗色宿主 Token 校准、宽屏三栏布局（可折叠 300px 右侧知识检查器 `inspectorCollapsed`）、2 列「全部项目」目录视图、纸质淡出项目指令卡片、讨论串悬停快捷操作（行内重命名 / 置顶排序 / 解决）与 4 色堆叠用量分析页。
- **40+ 项底层 / Hook / 守护进程 / 跨平台加固**：`hub-daemon` 异步非阻塞并行事件管线、`usage.mjs` SQLite 批量查询缓存、`registry.mjs` 跨进程文件锁 + BOM 安全解析、`overlay.ps1` / `toast.ps1` / `menubar.jxa` 原生体验修复、以及基于 `.NET ZipArchive` 的 100% POSIX `/` 路径跨平台 Release 打包。

---

## 界面预览

> 以下均为插件真实界面截图（使用脱敏开源示例数据）。

### 1. 讨论串主控台（等待处理 / 并行运行 / 可收起左侧项目栏 / 自定义图标与配色）
![讨论串主控台](docs/screenshots/01-threads-overview.png)

### 2. 面板内嵌讨论串对话视图（`← 返回讨论串` / `📎 文件` & `📁 文件夹` / `@ 提及` / `/ 指令` / 直接追问）
![面板内嵌讨论串对话视图](docs/screenshots/08-thread-viewer.png)

### 3. 项目总览用量与成本排行（总 Token + 递归子代理 + `usage-monitor` SQLite 精准对账）
![项目用量与成本排行](docs/screenshots/09-usage-and-cost.png)

### 4. 实时交互式总览看板（里程碑倒计时 / 卡片打勾自动回调协调者 / `×` 关闭与 `＋` 重开标签）
![实时交互式总览看板](docs/screenshots/02-live-dashboard.png)

### 5. 多目录上下文、置顶文件与资料库 Artifacts
![多目录上下文与资料库](docs/screenshots/03-context-library.png)

### 6. 双层共享记忆（`MEMORY.md` 水位条 + `topics/` 专题）与常驻项目指令
![双层共享记忆与项目指令](docs/screenshots/04-memory-and-instructions.png)

### 7. 本地 5 字段 Cron 定时巡查（唤醒协调者 / 拉起新讨论串 / 一键试跑）
![定时巡查例程](docs/screenshots/05-routines.png)

### 8. 精确模型路由（协调者轻量高速 + 讨论串专用编排器）
![精确模型路由](docs/screenshots/06-models-routing.png)

### 9. 一键升级旧项目、内置版本检测与热更新、跨平台强提醒设置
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

4. **多标签控制面板（MCP App 侧边栏 + 全屏双视图，可收起左侧栏 + 丝滑微动画）**
   - **讨论串 + 内嵌对话视图（类 Claude 丝滑进入与秒回）**：按「等待您处理 / 运行中 / 待查收 / 已解决」分组追踪；**点击任意讨论串卡片或「查看对话 ›」直接在面板内切入完整对话流**，底部输入框支持 **`📎 文件`**（本机任意文件、拖拽与粘贴截图）、**`📁 文件夹`**（调用系统原生资源管理器 / Finder 选择电脑上任意目录）、**`@` 补全**（项目文件夹/文件/规则 `AGENTS.md`/专题记忆/讨论串/MCP 服务器）与 **`/` 补全**（对齐 Antigravity 内置 `/plan`、`/grill-me`、`/boost`、`/goal`、`/learn`、`/browser`、`/teamwork`、`/schedule`、项目快捷指令与已安装/内置技能），左上角 **`← 返回讨论串`**（或 `Esc`）一秒切回列表；同时协调者消息默认附带一键直达原生的 `[标题](conversation://...)` 链接。
   - **项目用量与可选价格消耗排行（与 `usage-monitor` SQLite 精准对账）**：顶栏常驻累计 Token；若本机安装 `usage-monitor`，自动只读直连其 `trajectory_store.sqlite` 与费率表，**递归汇总多级 Subagent / Swarm Worker、CHECKPOINT 与图像生成步**并显示总价与各子串等效价格；未安装时自动递归扫描 `transcript.jsonl` 子代理且干净隐藏价格列（遇缺少模型的历史步显式标记提示，绝不误报 `$0.00`）。
   - **自定义项目图标与可收起侧栏**：点击项目头像可任选 12 款 Lucide 规范极简 SVG 图标、18 款常用 Emoji 或自定义 Emoji 与 8 种主题色；宽屏支持一键平滑收起/展开左侧项目栏（状态跨重开持久化）。
   - **上下文**：支持挂载多个本地关联文件夹，浏览目录、固定（Pin）常用文件、安全预览并挂载至当前上下文（内置二进制文件防护与越权路径拦截）、以及持久化登记项目 Artifacts。
   - **记忆与设置**：内嵌 `MEMORY.md` / 专题 / `instructions.md` 编辑器、本地 5 字段 Cron **定时巡查**（支持唤醒协调者或按指定模型拉起新讨论串 + 同分钟 `last_slot` 防重 + 一键「立即试跑」）、项目暂停、跨项目只读授权白名单与安全取消接入（不删本地文件）。
   - **实时交互式总览看板**：可同时固定多个看板标签页，支持点 **`×`** 关闭标签页（不删数据）与 **`＋`** 菜单随时重开或新建；卡片勾选框点击即持久化并自动回传 `［总览打勾］` 通知协调者。

5. **一键升级已有旧项目（Claude 同款历史收编）**
   - 对 Antigravity 左侧已有的老项目，直接发送「用 Project Hub 升级当前旧项目」或在面板勾选/点击 **`🔄 同步旧对话`**：自动幂等收编该项目下既有历史对话为受追踪讨论串，只读扫描现有 `README.md` / `AGENTS.md` 并汇总至 `memory/topics/legacy-history.md`，由协调者自动提炼初始 `MEMORY.md` 与进度总览看板。

6. **跨平台强提醒系统、零限流版本检测与全自动热更新**
   - **Windows**：常驻系统任务栏通知区动态数字徽标图标（空闲灰 `P` / 运行蓝 / 待查绿 / 待处理橙色脉冲）+ 原生 Toast / 托盘气泡 + 提示音 + 任务栏闪烁（`FlashWindowEx`），点击托盘图标直切回 Antigravity；内置「发送测试提醒」一键自检。
   - **macOS**：零外部依赖（无需 Xcode CLT）遵循 macOS HIG 规范的原生顶部菜单栏图标（`NSStatusBar` 模板单色 SF Symbol `square.grid.2x2` 自动适配明/暗色菜单栏 + 彩色状态圆点 `●` 与等宽数字 `attributedTitle` + 下拉摘要菜单 + 一键聚焦 `Antigravity` + 静音/隐藏开关）+ 原生系统通知横幅与 Glass 提示音。
   - **Linux**：自动使用 `notify-send` 弹出原生系统通知。
   - **内置在线热更新（零限流 + 自动重载 MCP Server）**：并行结合 `/releases/latest` 302 重定向探测、`git ls-remote` 与 GitHub API，彻底绕开共享出口 IP 403 限流与 CDN 延迟；更新落盘后**自动触发 `RefreshMcpServers` 重载 `project-hub_hub` 与守护进程热重启**，支持 Git fast-forward 或 Release ZIP 安全下载校验（`node --check` 语法自检 + 全量备份 + 异常自动回滚）。

---

## 架构概览

```text
Antigravity App
├── Project Hub MCP App UI (dist/app.html) ──▶ MCP Server (dist/server.mjs, 67 tools)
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

**Project Hub** brings a Claude-style **Coordinator Project Workspace** natively to **Google Antigravity** (67 MCP tools) — featuring a persistent Project Coordinator, parallel persistent worker threads with an **in-panel conversation viewer (`📎` attachments/paste/drop, `@` file/memory/thread mentions, `/` prompt commands & skills, instant `← Back` navigation), 60fps zero-jank keyed DOM morphing with Light/Dark native host theme calibration, collapsible 300px Right Knowledge Inspector, 2-column Projects Directory, inline thread rename/pin, Claude-style 4-color stacked token usage & optional `usage-monitor` cost breakdown**, automatic serialized coordinator wakeup, **one-click existing project upgrade** (`hub_upgrade_project` / `🔄 Sync Legacy Threads`), dual-tier memory (`MEMORY.md` + `memory/topics/*.md`) with `PreInvocation` line-diff hot-sync, multi-folder context & artifacts, local 5-field cron routines, live interactive overview dashboards, cross-platform native desktop status icons (**Windows taskbar tray badge/flash/toast + zero-dependency macOS native `NSStatusBar` menu bar badge**), and a **zero-rate-limit GitHub hot-updater with automatic MCP server reload & POSIX-safe cross-platform release archives**.

### Zero-Dependency Install
No `npm install` needed — both `dist/app.html` and `dist/server.mjs` are pre-bundled and hooks/sidecars use Antigravity's built-in Node.js runtime (`node:sqlite`, etc.):

- **macOS / Linux**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub`
- **Windows (PowerShell)**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"`
- Or extract `project-hub-v*.zip` from [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest) into your Antigravity plugins directory and restart Antigravity.

Open any Antigravity project conversation and ask: *"Attach this project to Project Hub as Coordinator and open the Project Hub panel."* (Or for an existing project with prior chats: *"Upgrade this existing project with Project Hub, import legacy conversations, and bootstrap MEMORY.md and a live dashboard."*) See [`docs/GUIDE.md`](docs/GUIDE.md) for the complete walkthrough.

---

## License

Released under the [MIT License](LICENSE).
