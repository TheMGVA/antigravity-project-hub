import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listThreads } from "./db.mjs";
import { readPinnedFiles } from "./library.mjs";
import { getMemoryStatus } from "./memory.mjs";
import { ensureDir, getProjectHubPaths, readJsonSafe } from "./paths.mjs";

const IGNORE_DIRS = new Set([
  ".git",
  ".project-hub",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "release",
  "out",
  ".idea",
  ".vscode"
]);

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MiB safety cap

function collectProjectEntries(rootDir, { maxFiles = 120, maxDirs = 60, maxDepth = 4 } = {}) {
  const files = [];
  const dirs = [];
  if (!rootDir || !fs.existsSync(rootDir)) return { files, dirs };

  const walk = (dir, depth) => {
    if (depth > maxDepth || (files.length >= maxFiles && dirs.length >= maxDirs)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // Sort directories before files alphabetically for predictable completion order
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const ent of entries) {
      if (files.length >= maxFiles && dirs.length >= maxDirs) break;
      if (ent.name.startsWith(".") && ent.name !== ".env.example" && ent.name !== ".gemini") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        if (dirs.length < maxDirs && depth < 3 && ent.name !== ".gemini") {
          dirs.push({ name: `${ent.name}/`, rel: `${rel}/`, path: full });
        }
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (files.length >= maxFiles) continue;
        if (dir.endsWith(".gemini") || dir.includes(`${path.sep}.gemini${path.sep}`)) continue;
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        files.push({ name: ent.name, rel, path: full });
      }
    }
  };

  walk(rootDir, 0);
  return { files, dirs };
}

function discoverRuleFiles(proj) {
  const rules = [];
  const seen = new Set();
  const addRule = (filePath, label, rel) => {
    if (!filePath || seen.has(filePath) || !fs.existsSync(filePath)) return;
    try {
      if (!fs.statSync(filePath).isFile()) return;
    } catch {
      return;
    }
    seen.add(filePath);
    rules.push({ kind: "rule", label, rel, path: filePath });
  };

  // Project Hub instructions
  addRule(
    path.join(proj.defaultDir, ".project-hub", "instructions.md"),
    "instructions.md",
    "项目指令规范"
  );

  // Project & linked directory rules (AGENTS.md, GEMINI.md, .gemini/rules/*.md)
  const roots = proj.linkedDirs?.length
    ? proj.linkedDirs
    : [{ path: proj.defaultDir, label: path.basename(proj.defaultDir), isDefault: true }];

  for (const dirObj of roots) {
    const base = dirObj.path;
    const prefix = dirObj.isDefault ? "" : `${dirObj.label}/`;
    addRule(path.join(base, "AGENTS.md"), `${prefix}AGENTS.md`, "项目 Agent 规则");
    addRule(path.join(base, "GEMINI.md"), `${prefix}GEMINI.md`, "项目 Gemini 规则");
    const rulesDir = path.join(base, ".gemini", "rules");
    if (fs.existsSync(rulesDir)) {
      try {
        for (const ent of fs.readdirSync(rulesDir, { withFileTypes: true })) {
          if (ent.isFile() && /\.(md|txt)$/i.test(ent.name)) {
            addRule(path.join(rulesDir, ent.name), ent.name, `${prefix}.gemini/rules/${ent.name}`);
          }
        }
      } catch {}
    }
  }

  // Global user rules (~/.gemini/config/rules/*.md)
  const globalRulesDir = path.join(os.homedir(), ".gemini", "config", "rules");
  if (fs.existsSync(globalRulesDir)) {
    try {
      for (const ent of fs.readdirSync(globalRulesDir, { withFileTypes: true })) {
        if (ent.isFile() && /\.(md|txt)$/i.test(ent.name)) {
          addRule(path.join(globalRulesDir, ent.name), ent.name, `全局规则 · ${ent.name}`);
        }
      }
    } catch {}
  }

  return rules.slice(0, 20);
}

function discoverMcpServers() {
  const servers = [];
  const seen = new Set();
  const addFromConfig = (cfgPath, sourceLabel) => {
    const raw = readJsonSafe(cfgPath, null);
    const map = raw?.mcpServers;
    if (!map || typeof map !== "object") return;
    for (const [name, cfg] of Object.entries(map)) {
      if (!name || cfg?.disabled === true || seen.has(name)) continue;
      seen.add(name);
      servers.push({
        kind: "mcp",
        label: name,
        rel: `MCP 服务器 · ${sourceLabel}`,
        serverName: name
      });
    }
  };

  addFromConfig(path.join(os.homedir(), ".gemini", "config", "mcp_config.json"), "用户配置");
  const pluginsDir = path.join(os.homedir(), ".gemini", "config", "plugins");
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        addFromConfig(path.join(pluginsDir, ent.name, "mcp_config.json"), `插件 ${ent.name}`);
      }
    } catch {}
  }

  return servers.slice(0, 25);
}

function readSkillHeader(skillMdPath, sourceTag) {
  try {
    const raw = fs.readFileSync(skillMdPath, "utf8").slice(0, 1400);
    const nameMatch = raw.match(/^name:\s*(.+)$/m);
    const descMatch = raw.match(/^description:\s*(?:>-?\s*\n\s*)?(.+)$/m);
    const folderName = path.basename(path.dirname(skillMdPath));
    return {
      name: (nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, "") : folderName),
      description: (descMatch ? descMatch[1].trim().replace(/^["']|["']$/g, "") : "技能指令").slice(0, 90),
      sourceTag,
      path: skillMdPath
    };
  } catch {
    return null;
  }
}

function discoverInstalledSkills(projectDefaultDir) {
  const seen = new Set();
  const skills = [];
  const addFromSkillsDir = (skillsDir, sourceTag) => {
    if (!skillsDir || !fs.existsSync(skillsDir)) return;
    try {
      for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const md = path.join(skillsDir, ent.name, "SKILL.md");
        if (!fs.existsSync(md)) continue;
        const info = readSkillHeader(md, sourceTag);
        if (!info || seen.has(info.name)) continue;
        seen.add(info.name);
        skills.push(info);
      }
    } catch {}
  };

  // Workspace skills
  if (projectDefaultDir) {
    addFromSkillsDir(path.join(projectDefaultDir, ".gemini", "skills"), "工作区技能");
  }
  // Global user skills
  addFromSkillsDir(path.join(os.homedir(), ".gemini", "config", "skills"), "用户技能");
  // Installed plugin skills
  const pluginsDir = path.join(os.homedir(), ".gemini", "config", "plugins");
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        addFromSkillsDir(path.join(pluginsDir, ent.name, "skills"), `插件 ${ent.name}`);
      }
    } catch {}
  }
  // Builtin Antigravity skills (skip internal swarm helper skills)
  const builtinSkillsDir = path.join(os.homedir(), ".gemini", "antigravity", "builtin", "skills");
  if (fs.existsSync(builtinSkillsDir)) {
    try {
      for (const ent of fs.readdirSync(builtinSkillsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (ent.name === "swarm_monitor" || ent.name === "swarm_pane") continue;
        const md = path.join(builtinSkillsDir, ent.name, "SKILL.md");
        if (!fs.existsSync(md)) continue;
        const info = readSkillHeader(md, "内置技能");
        if (!info || seen.has(info.name)) continue;
        seen.add(info.name);
        skills.push(info);
      }
    } catch {}
  }

  return skills.slice(0, 40);
}

// Aligned with Antigravity built-in slash commands + Project Hub thread commands
const BUILTIN_PANEL_COMMANDS = [
  {
    cmd: "/plan",
    label: "/plan",
    kind: "prompt",
    category: "Antigravity",
    description: "先给出分步实施方案待确认，暂不直接改动代码",
    template: "请先分析需求并输出清晰的分步实施方案（含涉及文件、核心设计与风险点），等我确认后再动手修改代码："
  },
  {
    cmd: "/grill-me",
    label: "/grill-me",
    kind: "prompt",
    category: "Antigravity",
    description: "先就关键设计决策与边界条件向我追问对齐，再执行",
    template: "在开始实现之前，请像资深架构师一样逐项向我追问关键设计决策、边界条件与取舍点，等我们全部对齐后再动手："
  },
  {
    cmd: "/boost",
    label: "/boost",
    kind: "prompt",
    category: "Antigravity",
    description: "启用深度思考、多视角方案权衡与严格验证模式",
    template: "请启用深度思考与严格验证模式处理以下复杂任务：先多角度评估技术方案与潜在风险，实现后务必执行完整验证与边界自查："
  },
  {
    cmd: "/goal",
    label: "/goal",
    kind: "prompt",
    category: "Antigravity",
    description: "目标闭环模式：持续推进并彻底验证，直至目标完全达成",
    template: "请以端到端目标闭环模式彻底完成以下任务（不要半途停止，遇到报错自行排查修复，直至全部验收标准通过）："
  },
  {
    cmd: "/learn",
    label: "/learn",
    kind: "prompt",
    category: "Antigravity",
    description: "总结本轮纠偏经验与最佳实践，并沉淀到项目记忆或规则中",
    template: "请总结刚才我们解决复杂问题/纠偏的关键经验与避坑规范，并通过 hub_memory_write 沉淀到本项目的 memory/topics/ 专题记忆与 MEMORY.md 索引中："
  },
  {
    cmd: "/browser",
    label: "/browser",
    kind: "prompt",
    category: "Antigravity",
    description: "委派浏览器子代理访问网页或交互式验证前端页面",
    template: "请使用内置浏览器子代理（browser subagent）打开并实际操作/验证以下网页或本地前端界面："
  },
  {
    cmd: "/teamwork",
    label: "/teamwork",
    kind: "prompt",
    category: "Antigravity",
    description: "拆分并行子任务并调用多个子代理协同完成",
    template: "请将以下任务合理拆分为多个独立的并行子任务，委派子代理协同完成并最终汇总校验："
  },
  {
    cmd: "/schedule",
    label: "/schedule",
    kind: "prompt",
    category: "Antigravity",
    description: "为当前任务设计定时巡查例程或周期提醒",
    template: "请为以下需求设计定时执行方案（可通过 Project Hub 的 hub_routine_upsert 或 schedule 工具配置）："
  },
  {
    cmd: "/summary",
    label: "/summary",
    kind: "prompt",
    category: "Project Hub",
    description: "总结当前讨论串全部结论并附 [HUB_SUMMARY] 汇报协调者",
    template: "请总结本讨论串目前的所有进展、修改文件、测试结果与遗留项，并在末尾附上一行 [HUB_SUMMARY: ...] 以便汇报给项目协调者。"
  },
  {
    cmd: "/memory",
    label: "/memory",
    kind: "prompt",
    category: "Project Hub",
    description: "将本讨论串的关键架构决策沉淀到项目双层共享记忆",
    template: "请调用 hub_memory_write 将本讨论串的关键结论与踩坑明细写入 memory/topics/ 专题文件，并在 MEMORY.md 留一行精炼索引。"
  },
  {
    cmd: "/review",
    label: "/review",
    kind: "prompt",
    category: "Project Hub",
    description: "严格代码审查本轮改动的边界情况、回归风险与测试覆盖",
    template: "请严格代码审查本讨论串中涉及的所有改动，重点检查边界条件、错误处理、并发安全与单元测试覆盖，并汇报发现的问题。"
  },
  {
    cmd: "/compact",
    label: "/compact",
    kind: "native_only",
    category: "原生专属",
    description: "压缩上下文窗口（需在 Antigravity 原生聊天框输入）",
    template: ""
  },
  {
    cmd: "/swarm",
    label: "/swarm",
    kind: "native_only",
    category: "原生专属",
    description: "启动原生 Swarm 协作面板（需在 Antigravity 原生聊天框输入）",
    template: ""
  }
];

export function getThreadComposerCompletions(proj) {
  const pinned = readPinnedFiles(proj.defaultDir) || [];
  const pinnedMentions = [];
  const rootFolders = [];
  const subFolders = [];
  const files = [];
  const seenPaths = new Set();

  for (const p of pinned) {
    if (!p?.path || seenPaths.has(p.path)) continue;
    seenPaths.add(p.path);
    pinnedMentions.push({
      kind: p.isDir ? "dir" : "file",
      pinned: true,
      label: p.isDir ? `${String(p.label || path.basename(p.path)).replace(/\/+$/, "")}/` : (p.label || path.basename(p.path)),
      rel: p.isDir ? `置顶文件夹 · ${p.path}` : (p.label || path.basename(p.path)),
      path: p.path
    });
  }

  const dirRoots = proj.linkedDirs?.length
    ? proj.linkedDirs
    : [{ path: proj.defaultDir, label: path.basename(proj.defaultDir), isDefault: true }];

  for (const dirObj of dirRoots) {
    if (!dirObj?.path || !fs.existsSync(dirObj.path)) continue;
    const baseLabel = dirObj.label || path.basename(dirObj.path) || dirObj.path;
    if (!seenPaths.has(dirObj.path)) {
      seenPaths.add(dirObj.path);
      rootFolders.push({
        kind: "dir",
        pinned: false,
        label: `${baseLabel}/`,
        rel: dirObj.isDefault ? `项目根目录 · ${dirObj.path}` : `关联目录 · ${dirObj.path}`,
        path: dirObj.path
      });
    }

    const collected = collectProjectEntries(dirObj.path, { maxFiles: 120, maxDirs: 60, maxDepth: 4 });
    for (const d of collected.dirs) {
      if (seenPaths.has(d.path) || subFolders.length >= 70) continue;
      seenPaths.add(d.path);
      subFolders.push({
        kind: "dir",
        pinned: false,
        label: dirObj.isDefault ? d.rel : `${baseLabel}/${d.rel}`,
        rel: `文件夹 · ${d.path}`,
        path: d.path
      });
    }
    for (const f of collected.files) {
      if (seenPaths.has(f.path) || files.length >= 160) continue;
      seenPaths.add(f.path);
      files.push({
        kind: "file",
        pinned: false,
        label: f.name,
        rel: dirObj.isDefault ? f.rel : `${baseLabel}/${f.rel}`,
        path: f.path
      });
    }
  }

  const mem = getMemoryStatus(proj.defaultDir);
  const topics = [
    {
      kind: "memory",
      label: "MEMORY.md",
      rel: "项目共享记忆索引",
      path: path.join(proj.defaultDir, ".project-hub", "memory", "MEMORY.md")
    },
    ...(mem.topics || []).map((t) => ({
      kind: "memory",
      label: t.filename,
      rel: t.preview || "专题记忆",
      path: path.join(proj.defaultDir, ".project-hub", "memory", "topics", t.filename)
    }))
  ];

  const rules = discoverRuleFiles(proj);

  const threads = [];
  if (proj.coordinatorConversationId) {
    threads.push({
      kind: "thread",
      label: "项目协调者 (Coordinator)",
      rel: "主控对话",
      conversationId: proj.coordinatorConversationId
    });
  }
  for (const t of listThreads(proj.defaultDir, { includeResolved: true })) {
    if (!t.conversationId) continue;
    threads.push({
      kind: "thread",
      label: t.title,
      rel: t.statusSummary || t.status,
      conversationId: t.conversationId,
      threadId: t.id
    });
    if (threads.length >= 30) break;
  }

  const mcpServers = discoverMcpServers();

  const builtinCmdNames = new Set(BUILTIN_PANEL_COMMANDS.map((c) => c.cmd.toLowerCase()));
  const skills = discoverInstalledSkills(proj.defaultDir)
    .filter((s) => !builtinCmdNames.has(`/${s.name}`.toLowerCase()))
    .map((s) => ({
      cmd: `/${s.name}`,
      label: `/${s.name}`,
      kind: "skill",
      category: s.sourceTag || "技能",
      description: `${s.sourceTag || "技能"} · ${s.description}`,
      template: `请先使用 read_file 阅读技能文档 \`${s.path}\` 并严格遵循其指引完成以下任务：`
    }));

  return {
    mentions: [...pinnedMentions, ...rootFolders, ...subFolders, ...topics, ...rules, ...threads, ...files, ...mcpServers],
    slashCommands: [...BUILTIN_PANEL_COMMANDS, ...skills]
  };
}

export function stageThreadAttachment(defaultDir, { filename, base64Data }) {
  const rawName = path.basename(String(filename || "attachment.bin")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  const safeName = rawName || "attachment.bin";
  const cleanB64 = String(base64Data || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanB64) {
    throw new Error("附件内容为空");
  }
  const buf = Buffer.from(cleanB64, "base64");
  if (buf.length === 0) {
    throw new Error("附件解码后为空");
  }
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`单个附件超过 ${(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)} MB 上限`);
  }

  const paths = getProjectHubPaths(defaultDir);
  const uploadsDir = path.join(paths.hubDir, "uploads");
  ensureDir(uploadsDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const finalName = `${stamp}-${safeName}`;
  const outPath = path.join(uploadsDir, finalName);
  fs.writeFileSync(outPath, buf);

  return {
    filename: safeName,
    storedName: finalName,
    path: outPath,
    bytes: buf.length
  };
}
