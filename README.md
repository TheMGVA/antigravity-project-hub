<p align="left">
  <img src="assets/logo.svg" alt="Project Hub" width="56" height="56" />
</p>

# Project Hub

[![Release](https://img.shields.io/github/v/release/TheMGVA/antigravity-project-hub?style=flat-square&color=18181b)](https://github.com/TheMGVA/antigravity-project-hub/releases/latest)
[![Platforms](https://img.shields.io/badge/OS-Windows_%7C_macOS_%7C_Linux-52525b?style=flat-square)](#安装)
[![LINUX DO](https://img.shields.io/badge/Community-LINUX_DO-1c1c1e?style=flat-square)](https://linux.do)
[![License: MIT](https://img.shields.io/badge/License-MIT-71717a?style=flat-square)](LICENSE)

仿照 **Claude Desktop 协调者项目（Projects）** 的工作方式，为 **Google Antigravity** 做的本地项目管理插件。

在一个长期项目里，如果你把聊天、改代码、跑测试、记结论全塞在一条对话里，上下文很快就会乱掉。Project Hub 的思路很简单：**每个项目只留 1 条轻量的「协调者」主对话当总控台，重活交给后台多条独立「讨论串」并行去干，所有对话共用同一份记忆、文件上下文和进度看板。**

> 零外部依赖，不需要 `npm install`，装完重启 Antigravity 就能直接用。支持 Windows、macOS、Linux。

[核心功能](#核心功能) · [界面预览](#界面预览) · [安装](#安装) · [快速上手](#快速上手) · [详细使用教程](docs/GUIDE.md) · [English](#english)

---

## 核心功能

1. **仿照 Claude Desktop 协调者项目的本地工作台**
   每个项目置顶 1 条轻量的「协调者」主对话负责聊需求、拆任务、管进度；写代码、查 Bug、做调研等重活交给后台多条独立「讨论串」并行执行。已解决的讨论串会自动归档，左侧列表始终清爽。

2. **多任务并行不打架（目录锁 + Git Worktree 隔离）**
   同时派发好几条讨论串改代码时，可以给每条讨论串划定负责目录，越界或撞车会自动拦住；Git 项目还能一键给任务开独立的 Worktree 分支和目录，互不干扰主工作区，做完在面板里看彩色 Diff 再决定合并或清理。

3. **完工自动验收，减少反复返工**
   可以给项目配一条验收命令（比如 `npm test` 或 `npm run build`），改动了代码的讨论串在收尾前会自动跑一遍，没过就带着报错自己接着修。复杂任务还可以开启 **Goal** 闭环模式让它多轮自查直到真正完成，或按需启用 **Swarm** / **Workflow** 批量协作。

4. **跨对话共享的项目记忆与规则管理**
   所有讨论串共用一份长期项目指令（`instructions.md`）和双层共享记忆（`MEMORY.md` + 专题笔记），任意对话敲定了方案，其他对话下一轮就能自动同步到变更，不用一遍遍复制背景。项目里的 `AGENTS.md`、Rules 和 Skills 也能直接在面板里查看和编辑。

5. **可视化进度看板、富媒体预览与面板内直接追问**
   支持宽屏三栏和 360px 窄侧栏两种布局，深浅色主题自动跟随。点开任意讨论串可以直接看完整记录、贴截图、继续追问；内置交互式进度看板（打勾会直接通知协调者）、图片 / HTML / Markdown 原地预览，以及按讨论串拆分的 Token 和费用统计。

6. **安静的桌面提醒与本地定时巡查**
   全程事件驱动：后台讨论串跑完了、报错了或停下来等你拍板时，Windows 任务栏图标 / macOS 菜单栏会自动提醒并亮出角标，平时不打扰。需要每日早晚报或周期性跑检查时，可以在面板里自己配本地 Cron 定时巡查。

---

## 界面预览

### 讨论串主控台（宽屏三栏 · 浅色 / 深色）

![讨论串主控台 - 浅色](docs/screenshots/01-threads-overview.png)
![讨论串主控台 - 深色](docs/screenshots/01b-threads-dark-mode.png)

### Git Worktree 彩色 Diff 审阅 & 安全护栏 / 自动验收设置

![Git Worktree Diff](docs/screenshots/12-worktree-diff.png)
![安全护栏与自动验收](docs/screenshots/13-guardrails-and-gate.png)

### 面板内嵌对话追问 & 实时进度看板

![面板内嵌对话视图](docs/screenshots/08-thread-viewer.png)
![实时进度看板](docs/screenshots/02-live-dashboard.png)

<details>
<summary>查看更多界面截图（内置指南、记忆与 Rules/Skills、用量统计、360px 窄侧栏等）</summary>

#### 面板内置 30 秒上手指南（点击右上角 `?` 随时打开）
![内置上手指南](docs/screenshots/14-quickstart-guide.png)

#### 共享记忆、项目指令与 Rules / Skills 管理
![记忆与 Rules/Skills](docs/screenshots/04-memory-and-instructions.png)

#### 按讨论串拆分的 Token 与费用统计
![用量与费用分析](docs/screenshots/09-usage-and-cost.png)

#### 多目录上下文与本地定时巡查
![上下文资料库](docs/screenshots/03-context-library.png)
![本地定时巡查](docs/screenshots/05-routines.png)

#### 模型路由、旧项目升级与 360px 窄侧栏
![模型路由](docs/screenshots/06-models-routing.png)
![旧项目升级与在线更新](docs/screenshots/07-upgrade-and-updater.png)

<p align="center">
  <img src="docs/screenshots/11-narrow-aux-pane.png" alt="360px 窄侧栏" width="360" />
</p>

</details>

---

## 安装

插件已经预打包好，直接运行在 Antigravity 内置的 Node.js 上，**不需要执行 `npm install`**。

### 方式一：Git Clone（推荐，后续可在面板内一键更新）

**Windows (PowerShell)**：
```powershell
git clone https://github.com/TheMGVA/antigravity-project-hub.git "$env:USERPROFILE\.gemini\config\plugins\project-hub"
```

**macOS / Linux**：
```bash
git clone https://github.com/TheMGVA/antigravity-project-hub.git ~/.gemini/config/plugins/project-hub
```

### 方式二：下载 Release ZIP

在 [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest) 下载最新版 `project-hub-v*.zip`，解压出 `project-hub` 文件夹（确保里面直接包含 `plugin.json`），放到对应目录后重启 Antigravity：
- **Windows**：`%USERPROFILE%\.gemini\config\plugins\project-hub`
- **macOS / Linux**：`~/.gemini/config/plugins/project-hub`

---

## 快速上手

### 新项目（3 步）
1. 在 Antigravity 左侧打开你的本地项目文件夹，新建一条对话作为**协调者**（推荐选一个响应快的轻量模型）。
2. 发送一句话：
   > 请用 Project Hub 接入当前项目并绑定为协调者，创建一个「项目进度总览」看板，然后打开右侧 Project Hub 面板。
3. 接下来直接像对项目经理一样布置任务就行；随时点面板右上角 **`?`** 可以查看内置的 30 秒上手指南和常用口令（支持一键复制）。

### 已有的老项目（一句话无损升级）
如果你的项目里之前已经聊过很多历史对话，新开一条对话发送：
> 请用 Project Hub 升级当前旧项目，收编已有历史对话并提炼初始 MEMORY.md 与总览看板。

插件不会改动你的源代码或根目录文件，只会把历史对话收编管理，并提炼出初始记忆和看板。

> 小提示：想让后台任务用 `/goal`、`/swarm` 或 `/workflow` 时，不要在协调者输入框里直接敲斜杠命令（那会作用于协调者自己）。直接用自然语言说「派发一条启用 Goal 模式的讨论串」，或在面板派发/追问栏勾选对应模式胶囊即可。

更多功能说明、模型搭配建议与 FAQ 请看 [**详细使用教程 (`docs/GUIDE.md`)**](docs/GUIDE.md)。

---

## 本地数据与隐私

- **全部存在本机**：每个项目的数据放在各自目录下的 `.project-hub/` 中（`project.json`、`instructions.md`、`state.db`、`memory/`、`dashboards/`、`worktrees/`）；全局索引和提醒队列在 `~/.gemini/antigravity/project-hub-data/`。
- **不上传业务数据**：对话、代码、记忆与看板只在本机流转；仅在检查更新时会访问公开的 GitHub Releases 页面，无任何遥测。
- **目录与安全边界**：文件浏览、预览和 Rules/Skills 编辑均限制在项目授权路径内；跨项目只读默认关闭，需手动加白名单。

---

## 本地开发与测试

```bash
npm install
npm run build      # 打包 dist/app.html 与 dist/server.mjs
npm run deploy     # 构建并部署到 ~/.gemini/config/plugins/project-hub
npm run package    # 生成跨平台 Release ZIP -> release/project-hub-v<version>.zip

# 运行全部 11 套测试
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

## 社区与致谢

感谢 [**LINUX DO**](https://linux.do) 社区 —— 真诚、友善、团结、专业，共建你我引以为荣之社区。欢迎前往 [**LINUX DO 讨论原帖**](https://linux.do/t/topic/3318146) 交流使用体验、反馈建议与分享玩法。

---

## English

**Project Hub** brings a **Claude Desktop Projects-style** coordinator workspace to **Google Antigravity** (Windows, macOS, Linux — zero runtime dependencies, no `npm install` needed).

- **One Coordinator, Parallel Worker Threads**: Pin one lightweight Coordinator chat to plan, track, and summarize; delegate coding, debugging, and research to background threads that auto-report on completion.
- **Safe Parallelism**: Scope-path write locks prevent colliding edits across active threads, and optional **Git Worktree isolation** lets workers branch in separate directories with in-panel colored Diff review, merge, and cleanup.
- **Auto Quality Gate & Execution Modes**: Run a project test/build command automatically before code-editing threads finish (retrying on failure), and optionally toggle **Goal**, **Swarm**, or **Workflow** modes per thread.
- **Shared Project Memory & Rules/Skills**: All threads share `instructions.md`, `MEMORY.md` + topic notes (incremental diff sync across turns), and an in-panel editor for `AGENTS.md` / Rules / Skills.
- **Interactive Panel & Quiet Native Alerts**: Light/Dark wide & 360px aux-pane UI with in-panel follow-up, live checkbox dashboards, image/HTML/Markdown preview, per-thread token/cost breakdown, local Cron routines, and native Windows 11 / macOS / Linux notifications.

Install by cloning into `~/.gemini/config/plugins/project-hub` (or extracting the ZIP from [Releases](https://github.com/TheMGVA/antigravity-project-hub/releases/latest)), restart Antigravity, and tell any project chat: *"Attach this project to Project Hub as Coordinator and open the Project Hub panel."*

Proudly shared with the [LINUX DO](https://linux.do) community ([discussion thread](https://linux.do/t/topic/3318146)).

## License

[MIT](LICENSE)
