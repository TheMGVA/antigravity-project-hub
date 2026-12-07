# Project Hub (`antigravity-project-hub`)

[![Release](https://img.shields.io/github/v/release/TheMGVA/antigravity-project-hub?style=flat-square&color=18181b)](https://github.com/TheMGVA/antigravity-project-hub/releases/latest)
[![MCP Tools](https://img.shields.io/badge/MCP_Tools-71-257de0?style=flat-square)](https://github.com/TheMGVA/antigravity-project-hub)
[![Zero Dependencies](https://img.shields.io/badge/Runtime-Zero_Dependencies-0d7a5f?style=flat-square)](#安装步骤零依赖安装即用)
[![Platforms](https://img.shields.io/badge/OS-Windows_%7C_macOS_%7C_Linux-626269?style=flat-square)](#核心特性)
[![License: MIT](https://img.shields.io/badge/License-MIT-94949c?style=flat-square)](LICENSE)

适用于 **Google Antigravity** 的 **Claude Desktop 风格协调者项目工作台（Coordinator Project Workspace）** 插件——在本地完整复刻并深度扩展「常驻协调者 + 并行独立讨论串 + 引擎级防冲突锁与自动质检门禁 + Git Worktree 沙箱隔离 + Goal/Swarm/Workflow 多模式编排 + 双层共享记忆与 Rules/Skills 统一管理 + 富媒体预览 + 实时交互看板 + 4 色用量与费用分析」一体化长期项目协作体验。

**零外部依赖、开箱即用**：内置极简预编译的单文件 MCP App（`dist/app.html`，零依赖原生 SEP-1865 Bridge）与单文件 MCP Server（`dist/server.mjs`），Hook 与守护进程完全基于 Antigravity 自带的 Node.js 运行时（`node:sqlite` 等内置模块），**安装后无需 `npm install`**，原生支持 **Windows / macOS / Linux**（Windows 提供原生任务栏动态托盘徽标、任务栏闪烁与 Toast 通知；macOS 提供零依赖原生 `NSStatusBar` 顶部菜单栏图标与系统通知）。

[最新版本亮点](#最新版本亮点) · [界面预览](#界面预览) · [核心特性](#核心特性) · [架构概览](#架构概览) · [安装步骤](#安装步骤零依赖安装即用) · [**📖 详细使用教程**](docs/GUIDE.md) · [English Overview](#english-overview)

---

## 最新版本亮点

- **6 大核心工作流新特性**：
  1. **`PreToolUse` 引擎级 `scopePaths` 防冲突锁与安全护栏**：硬拦截讨论串修改负责范围外文件、跨运行中讨论串的文件碰撞与 `blockedPaths` 敏感路径写入，并可选开启高危终端命令（`rm -rf`、`git push --force`、`DROP TABLE` 等）强制二次确认。
  2. **项目级完工自动质检门禁（Quality Gate）**：在「记忆与设置 → 高级与提醒」开启并配置验收命令（如 `npm test` / `npm run build`），改动代码的讨论串在 `Stop` Hook 收尾前自动运行验收；失败自动携带报错续跑修复（支持配置 1–5 次重试上限），并与 `/goal` 强制闭环无缝联动。
  3. **Git Worktree 独立分支沙箱隔离**：Git 仓库派发讨论串时可一键勾选 **「独立 Git Worktree 分支隔离」**（或由协调者传 `useWorktree: true`），在 `.project-hub/worktrees/<slug>` 独立目录和分支中并行修改代码；面板内直接查看彩色 Diff，安全确认后一键合并或清理。
  4. **原生 `Workflow` 动态编排模式（`/workflow`）**：在讨论串执行模式胶囊新增 **Workflow**（指向原生 `run_workflow` Python 编排脚本），与 **Goal**（强制闭环审校）、**Swarm**（多 Worker 看板协作）、**Plan**、**Boost**、**Grill-me**、**Teamwork**、**Browser** 组成完整编排矩阵。
  5. **富媒体 Artifact 预览 & 协调者主动深链跳转**：文件预览弹窗全面升级，支持**图片原生居中预览（含分辨率/体积）**、**HTML 沙箱渲染预览（`sandbox="allow-scripts"`，可切换渲染/源码）**、**Markdown 渲染/源码切换**；`open_project_hub` 支持传入 `threadId` / `dashboardId`，协调者可主动驱动面板跳往目标讨论串或看板。
  6. **统一项目 Rules & Skills 管理 + 0-Token 内联状态胶囊 + 内置 30 秒交互指南**：在「记忆与设置 → 记忆与指令」一站式查看、编辑项目 `AGENTS.md` / `GEMINI.md` / `.agents/rules/*.md` / `.agents/skills/*/SKILL.md` 并一键新建规则；`PreInvocation` Hook 附带 0-Token `metadata.user_markdown` 内联进度提示；顶栏新增 **`?` 快速上手与特色指南**弹窗（含 30 秒工作流、避坑提示、6 大能力卡片与 7 条一键复制协调者常用口令）。
- **100× 响应速度与体积大瘦身 + 协议防骚扰加固**：
  - 前端换装零依赖原生 SEP-1865 `mcp_bridge.js`（彻底移除 `zod` 与重型 SDK 依赖）并启用 CSS/JS 深度压缩，服务端同步启用全量压缩与裁剪闲置 Zod 多语言包，大幅缩减打包体积与首次打开耗时；
  - `app_snapshot` 新增纯 `statSync` `ifNoneMatch` 毫秒级快路径 + 6 秒用量内存缓存 + 增量字节偏移日志解析；前端启用 **3s（活跃/运行中）↔ 8s（全空闲）自适应轮询**、Markdown 渲染缓存以及 `.thread-row` / `.tv-msg` `content-visibility: auto` 60fps 滚动优化；
  - 升级协调者协议至 **`1.6.0-v6`**，坚持纯事件驱动（`Stop` Hook + `hub-daemon` 自动唤醒，严禁协调者私设后台定时轮询提醒；周期巡检仅由用户在「定时巡查」显式配置）。

> **使用避坑提示**：切勿在**协调者**原生输入框里直接裸敲 `/goal` 或 `/swarm`（那会作用于协调者自身对话）；应直接用自然语言告诉协调者「派发一条开启 Goal / Swarm / Workflow 模式的讨论串」，或在面板派发/追问栏勾选对应模式胶囊！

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

1. **Claude 参谋长式常驻协调者 + 并行独立讨论串 + 引擎级护栏与质检门禁**
   - 每个原生 Antigravity 项目可绑定并置顶 1 条**常驻协调者（Coordinator）**对话（`1.6.0-v6` 协议，现有项目零迁移自动热升级，纯事件驱动自动唤醒、不私设轮询定时器）：区分闲聊与派活、同主题优先 `hub_send_thread_message` 原串追问、新独立任务用 `hub_dispatch_thread` 并行派发并可选启用 `scopePaths` 防冲突锁、**独立 Git Worktree 分支隔离（`useWorktree`）**及 **Goal / Swarm / Workflow / Plan / Boost / Grill-me / Teamwork / Browser** 执行模式。
   - **`PreToolUse` 引擎级安全护栏**：自动硬拦截讨论串修改 `scopePaths` 范围外文件、其他运行中讨论串已声明占用的文件以及项目 `blockedPaths` 敏感路径；可选对高危终端命令强制二次确认。
   - **`Stop` Hook 自动质检门禁（Quality Gate）**：对改动代码的讨论串在收尾前自动运行项目配置的验收命令（如 `npm test` / `npm run build`），失败自动带报错强制续跑修复直至通过或达到重试上限；同时保留 `fullyIdle` 防假完工门控、`[HUB_MEMORY]` 免工具记忆回传与多回调批量合并唤醒。

2. **60fps 极速双主题工作台 + 富媒体预览 + 内置上手指南**
   - **零依赖原生 MCP Bridge & 自适应轮询**：`dist/app.html` 彻底去除重型外部依赖，配合纯 `statSync` `ifNoneMatch` 毫秒级未变更快路径、3s/8s 自适应轮询、Markdown 渲染缓存与 `content-visibility: auto` 滚动优化，上百条讨论串/消息依旧丝滑流畅。
   - **宽屏三栏（`>= 1040px`）& 窄侧栏（`360px`）双形态**：可折叠左侧项目栏 + 居中阅读主列 + 可折叠 `300px` 右侧知识检视器；顶栏新增 **`?` 快速上手与特色指南**弹窗（30 秒四步入门、6 大特色卡片、7 条一键复制协调者常用口令），并支持 `open_project_hub(threadId / dashboardId)` 主动深链跳转。
   - **富媒体预览与内嵌对话视图**：原生支持**图片预览**、**沙箱 HTML 预览（渲染/源码切换）**、**Markdown 渲染/源码切换**与 **Git Worktree 彩色 Diff 审阅 + 一键安全合并/清理**；内嵌对话视图支持拖拽/粘贴截图、系统文件夹选择器、`@` 补全、`/` 技能与模式胶囊、按串隔离草稿与中文 IME 完整保护。

3. **双层共享记忆（`MEMORY.md` + `memory/topics/`）+ 项目 Rules & Skills 统一管理**
   - **常驻索引层（`MEMORY.md`）+ 按需专题层（`memory/topics/*.md`）**：12 KB 提醒 / 16 KB 软上限水位监测与一键「让协调者瘦身」。
   - **跨轮增量 Diff 热同步 + 0-Token 内联状态胶囊（`PreInvocation` Hook）**：自动注入行级变更 Diff（防自回声）并附带 `metadata.user_markdown` 轻提示，不污染对话上下文。
   - **项目 Rules & Skills 一站式管理**：在「记忆与设置 → 记忆与指令」直接查看、编辑项目 `AGENTS.md` / `GEMINI.md` / `.agents/rules/*.md` / `.agents/skills/*/SKILL.md` 并一键新建规则。

4. **精确模型路由 + 项目用量与成本分析**
   - 完整支持 Antigravity 原生模型分组（`Gemini 4 Neon / Carbon / Hydrogen`、`Claude Opus / Sonnet 5.5`、讨论串专用编排器及自定义模型 ID），协调者默认屏蔽重型编排器。
   - 设置页独立 **「使用情况」** 面板与顶栏用量浮层同步展示：活动 KPI（已完成讨论串 / Artifacts / 置顶与专题文件 / 等效价格）、**4 色堆叠 Token 条**（输入 / 输出 / 缓存写入 / 缓存读取）以及按串占比明细表；本机装有 `usage-monitor` 时自动只读直连其 `trajectory_store.sqlite` 批量对账（含多级 Subagent / Swarm / CHECKPOINT / 图像步精准去重归因），未安装时优雅降级隐藏价格列。

5. **一键升级旧项目、跨项目防串线与本地 5 字段 Cron 巡查**
   - 对 Antigravity 左侧既有老项目，支持一键无损升级（`hub_upgrade_project`）：幂等分页收编历史对话（超期旧对话同步归档原生侧边栏）、只读扫描 `README.md` / `AGENTS.md` 生成 `memory/topics/legacy-history.md` 并冷启动记忆与看板。
   - 新建项目内置 5 层跨项目防串线防线（会话归属预检、切换文件夹联动解绑、后端归属唯一性校验、同名目录 Key 自动去重、取消接入映射自愈）。
   - 本地 5 字段 Cron 定时巡查（唤醒协调者或按指定模型拉起新讨论串 + 原子 `last_slot` 防重 + 一键试跑）与默认隔离的跨项目只读授权白名单。

6. **跨平台原生桌面强提醒 & 零报错平滑热更新**
   - **Windows**：常驻任务栏极简 2×2 模块网格托盘图标（Per-Monitor-V2 高分屏锐利绘制、自动适配 Windows 11 浅/深色任务栏、活跃态叠加右下角彩色数字徽标 + 优雅退场无残留图标）+ 原生 WinRT Toast（遵循勿扰模式、清洗 ANSI 控制符）+ 任务栏闪烁。
   - **macOS**：零外部依赖（无需 Xcode CLT）遵循 HIG 规范的原生顶部菜单栏图标（`NSStatusBar` 模板 SF Symbol + 彩色圆点与等宽数字 + POSIX `$.kill` 零子进程开销 + 下拉摘要菜单与一键切回 Antigravity）+ 系统横幅与 Glass 提示音。
   - **Linux**：自动使用 `notify-send` 推送桌面通知。
   - **零限流在线热更新**：并行结合 `/releases/latest` 302 探测、`git ls-remote` 与 GitHub API；支持 Git fast-forward 或 POSIX 正斜杠 Release ZIP 校验安装（`node --check` 自检 + 全量备份 + 异常自动回滚）+ **响应后延迟触发 `RefreshMcpServers` 零报错平滑热重载**。

---

## 架构概览

```text
Antigravity App
├── Project Hub MCP App UI (dist/app.html) ──▶ MCP Server (dist/server.mjs, 71 tools)
│   • 零依赖 SEP-1865 Bridge + Keyed DOM Morpher    • statSync <2ms ifNoneMatch + 6s 用量缓存
│   • 自适应 3s/8s 轮询 + content-visibility 60fps  • Git Worktree / 富媒体预览 / Rules&Skills API
│   • 富媒体预览 + 内置 30s 指南 + 深链跳转          • 跨项目唯一性防线 + 严格 Schema 校验
│                                                    │
│                                     (no-CSRF proxy via atomic file queue)
│                                                    ▼
├── Lifecycle Hooks (src/hooks/handler.mjs) ──▶ Sidecar Daemon (src/sidecar/daemon.mjs)
│   • SessionStart: 单次注入指令/记忆/1.6.0-v6协议  • 异步非阻塞并行事件管线 + 退避重试
│   • PreInvocation: Diff 热同步 + user_markdown    • ConversationService CRUD 代理（带超时）
│   • PreToolUse: scopePaths锁/高危确认/ask_question • 批量合并唤醒协调者 + 讨论串追问投递
│   • Stop: Quality Gate 质检门禁/Goal闭环/记忆抽取 • 15s 本地 Cron 巡查 + Win/macOS/Linux 提醒
│                                                • 零限流 GitHub 版本检测 + 延迟无报错热更新
│
└── 项目本地隐藏目录 (<defaultDir>/.project-hub/)
    ├── project.json          # 项目配置、关联目录、模型路由、guardrails、qualityGate
    ├── instructions.md       # 常驻项目指令（不修改项目根 AGENTS.md）
    ├── state.db              # SQLite WAL（讨论串含 pinned/scopePaths/modes/worktreeBranch）
    ├── worktrees/            # Git Worktree 隔离沙箱工作区（按需创建/合并/清理）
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

# 运行全部 11 套测试套件
npm run test:core
npm run test:hooks
npm run test:smoke
node test/modes_and_goal.test.mjs
node test/v16_features.test.mjs
node test/routines_and_diff.test.mjs
node test/daemon_proxy.test.mjs
node test/upgrade_and_updater.test.mjs
node test/thread_viewer.test.mjs
node test/edge_cases.test.mjs
node test/v15_regressions.test.mjs
```

---

## English Overview

**Project Hub** brings a **Claude Desktop-grade Coordinator Project Workspace** natively to **Google Antigravity** (71 MCP tools, zero runtime dependencies) — featuring:

- **Ultra-Fast Zero-Dep MCP App UI**: Built on a lightweight zero-dependency SEP-1865 `mcp_bridge.js` (dropping `zod` & heavy SDK bloat from the UI bundle), persistent shell + keyed DOM morpher, adaptive `3s / 8s` polling, `content-visibility: auto` 60fps scrolling, memoized Markdown rendering, calibrated Light & Dark themes, collapsible `300px` Right Knowledge Inspector, 360px zero-overflow aux pane, **Rich Artifact Preview** (base64 images with dimensions, sandboxed HTML iframe with rendered/source toggle, Markdown rendered/source toggle), Coordinator deep-link jumps (`open_project_hub(threadId / dashboardId)`), **Unified Project Rules & Skills Manager**, and a built-in **`?` 30-Second Quick-Start Guide** with 7 one-click copyable Coordinator prompts.
- **Engine-Level Guardrails, Auto Quality Gate, Git Worktree Isolation & Multi-Mode Orchestration**:
  - `PreToolUse` engine-level **`scopePaths` conflict lock**, cross-thread active scope collision prevention, `blockedPaths` protection, and optional dangerous-command `force_ask` confirmation;
  - `Stop`-hook **Project Auto Quality Gate** running your verification command (e.g. `npm test` / `npm run build`) before worker completion with bounded auto-fix retry loops, seamlessly integrated with `/goal` forced completion loops;
  - **Real Git Worktree Isolation** (`useWorktree` / `hub_worktree_action` / `app_worktree_action`) with in-panel colored Diff viewer and safe-confirmed Merge & Remove;
  - Full worker mode matrix: **Goal**, **Swarm**, **Workflow** (native `run_workflow` Python orchestration), **Plan**, **Boost**, **Grill-me**, **Teamwork**, and **Browser**;
  - Event-driven Chief-of-Staff Coordinator protocol (`1.6.0-v6`, auto-wakeup on completion with no unsolicited polling timers), zero-token `metadata.user_markdown` inline progress pills, sub-2ms `ifNoneMatch` snapshot fast path, dual-tier `MEMORY.md` + topics diff hot-sync, 4-color token/cost analytics (`usage-monitor` SQLite reconciliation), cross-platform native alerts (**Windows 11 DPI-aware adaptive tray + WinRT toast**, **zero-dep macOS `NSStatusBar`**, **Linux `notify-send`**), and zero-rate-limit GitHub hot-updates.

### Zero-Dependency Install
No `npm install` needed — `dist/app.html` and `dist/server.mjs` are pre-bundled and hooks/sidecars run directly on Antigravity's built-in Node.js runtime:

- **macOS / Linux**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub`
- **Windows (PowerShell)**: `git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"`
- Or download `project-hub-v*.zip` from [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest), extract into your Antigravity plugins directory, and restart Antigravity.

Open any Antigravity project conversation and ask: *"Attach this project to Project Hub as Coordinator and open the Project Hub panel."* (Or for an existing project with prior chats: *"Upgrade this existing project with Project Hub, import legacy conversations, and bootstrap MEMORY.md and a live dashboard."*) See [`docs/GUIDE.md`](docs/GUIDE.md) for the complete walkthrough.

---

## License

Released under the [MIT License](LICENSE).
