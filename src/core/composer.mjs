import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listThreads } from "./db.mjs";
import { readPinnedFiles } from "./library.mjs";
import { getMemoryStatus } from "./memory.mjs";
import { ensureDir, getProjectHubPaths, normalizePathWin, readJsonSafe, writeFileAtomic } from "./paths.mjs";

const completionsCache = new Map();
const COMPLETIONS_TTL_MS = 12_000;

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

function collectProjectEntries(rootDir, { maxFiles = 120, maxDirs = 60, maxDepth = 4, maxVisited = 1500 } = {}) {
  const files = [];
  const dirs = [];
  if (!rootDir || !fs.existsSync(rootDir)) return { files, dirs };
  let visited = 0;

  // Breadth-first traversal so root files and top-level directories are always collected before deep subdirectories
  const queue = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0 && visited < maxVisited && (files.length < maxFiles || dirs.length < maxDirs)) {
    const { dir, depth } = queue.shift();
    if (depth > maxDepth) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const ent of entries) {
      visited++;
      if (visited >= maxVisited || (files.length >= maxFiles && dirs.length >= maxDirs)) break;
      if (ent.name.startsWith(".") && ent.name !== ".env.example") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        if (dirs.length < maxDirs && depth < 3) {
          dirs.push({ name: `${ent.name}/`, rel: `${rel}/`, path: full });
        }
        if (depth < maxDepth) {
          queue.push({ dir: full, depth: depth + 1 });
        }
      } else if (ent.isFile()) {
        if (files.length >= maxFiles) continue;
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        files.push({ name: ent.name, rel, path: full });
      }
    }
  }

  return { files, dirs };
}

function discoverRuleFiles(proj) {
  const rules = [];
  const seen = new Set();
  const addRule = (filePath, label, rel) => {
    if (!filePath || !fs.existsSync(filePath)) return;
    const norm = normalizePathWin(filePath);
    if (seen.has(norm)) return;
    try {
      if (!fs.statSync(filePath).isFile()) return;
    } catch {
      return;
    }
    seen.add(norm);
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
    if (!dirObj?.path) continue;
    const base = dirObj.path;
    const prefix = dirObj.isDefault ? "" : `${dirObj.label || path.basename(base)}/`;
    addRule(path.join(base, "AGENTS.md"), `${prefix}AGENTS.md`, "项目 Agent 规则");
    addRule(path.join(base, "GEMINI.md"), `${prefix}GEMINI.md`, "项目 Gemini 规则");
    for (const cfgDir of [".agents", ".agent", ".gemini"]) {
      const rulesDir = path.join(base, cfgDir, "rules");
      if (fs.existsSync(rulesDir)) {
        try {
          for (const ent of fs.readdirSync(rulesDir, { withFileTypes: true })) {
            if (ent.isFile() && /\.(md|txt)$/i.test(ent.name)) {
              addRule(path.join(rulesDir, ent.name), ent.name, `${prefix}${cfgDir}/rules/${ent.name}`);
            }
          }
        } catch {}
      }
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
    const raw = fs.readFileSync(skillMdPath, "utf8").slice(0, 1800);
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const fm = fmMatch ? fmMatch[1] : "";
    const nameMatch = fm.match(/^name:\s*(.+)$/m);
    const descMatch = fm.match(/^description:\s*(?:[>|][-+]?\s*\r?\n\s*)?(.+)$/m);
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

  // Workspace skills (.agents, .agent, .gemini)
  if (projectDefaultDir) {
    addFromSkillsDir(path.join(projectDefaultDir, ".agents", "skills"), "工作区技能");
    addFromSkillsDir(path.join(projectDefaultDir, ".agent", "skills"), "工作区技能");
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
// Commands starting with /<mode> are automatically promoted by sendThreadFollowupCore into structured Hook-enforced modes!
const BUILTIN_PANEL_COMMANDS = [
  {
    cmd: "/goal",
    label: "/goal",
    kind: "mode",
    category: "Antigravity 模式",
    description: "真·强制目标闭环（Stop Hook 自动续跑审校，直至验收完全通过）",
    template: "/goal"
  },
  {
    cmd: "/swarm",
    label: "/swarm",
    kind: "mode",
    category: "Antigravity 模式",
    description: "授权本讨论串开启原生 Swarm 多代理蜂群协作（配额消耗较高）",
    template: "/swarm"
  },
  {
    cmd: "/workflow",
    label: "/workflow",
    kind: "mode",
    category: "Antigravity 模式",
    description: "使用原生 run_workflow Python 脚本确定性编排 parallel/pipeline 批量子代理",
    template: "/workflow"
  },
  {
    cmd: "/plan",
    label: "/plan",
    kind: "mode",
    category: "Antigravity 模式",
    description: "先给出分步实施方案待确认，暂不直接改动代码",
    template: "/plan"
  },
  {
    cmd: "/grill-me",
    label: "/grill-me",
    kind: "mode",
    category: "Antigravity 模式",
    description: "先就关键设计决策与边界条件向我追问对齐，再执行",
    template: "/grill-me"
  },
  {
    cmd: "/boost",
    label: "/boost",
    kind: "mode",
    category: "Antigravity 模式",
    description: "启用深度思考、多视角方案权衡与严格验证模式",
    template: "/boost"
  },
  {
    cmd: "/teamwork",
    label: "/teamwork",
    kind: "mode",
    category: "Antigravity 模式",
    description: "拆分并行子任务并调用多个子代理协同完成",
    template: "/teamwork"
  },
  {
    cmd: "/browser",
    label: "/browser",
    kind: "mode",
    category: "Antigravity 模式",
    description: "委派浏览器子代理访问网页或交互式验证前端页面",
    template: "/browser"
  },
  {
    cmd: "/learn",
    label: "/learn",
    kind: "mode",
    category: "Antigravity 模式",
    description: "总结本轮纠偏经验与最佳实践，输出 [HUB_MEMORY] 沉淀到项目记忆",
    template: "/learn"
  },
  {
    cmd: "/schedule",
    label: "/schedule",
    kind: "mode",
    category: "Antigravity 模式",
    description: "为当前任务设计定时巡查例程或周期提醒",
    template: "/schedule"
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
    template: "请总结本讨论串的关键结论与踩坑明细，输出 [HUB_MEMORY: ...] 交由协调者写入 memory/topics/ 专题文件与 MEMORY.md 索引。"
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
  }
];

export function getThreadComposerCompletions(proj, { bypassCache = false } = {}) {
  const cacheKey = `${proj.key}|${proj.defaultDir}|${(proj.linkedDirs || []).map((d) => d?.path || "").join(",")}`;
  if (!bypassCache) {
    const cached = completionsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < COMPLETIONS_TTL_MS) {
      return cached.data;
    }
  }
  const pinned = readPinnedFiles(proj.defaultDir) || [];
  const pinnedMentions = [];
  const rootFolders = [];
  const subFolders = [];
  const files = [];
  const seenPaths = new Set();

  for (const p of pinned) {
    if (!p?.path) continue;
    const norm = normalizePathWin(p.path);
    if (seenPaths.has(norm)) continue;
    seenPaths.add(norm);
    const baseLbl = String(p.label || path.basename(p.path) || p.path).replace(/[\\/]+$/, "");
    pinnedMentions.push({
      kind: p.isDir ? "dir" : "file",
      pinned: true,
      label: p.isDir ? `${baseLbl}/` : (p.label || path.basename(p.path)),
      rel: p.isDir ? `置顶文件夹 · ${p.path}` : (p.label || path.basename(p.path)),
      path: p.path
    });
  }

  const dirRoots = proj.linkedDirs?.length
    ? proj.linkedDirs
    : [{ path: proj.defaultDir, label: path.basename(proj.defaultDir), isDefault: true }];

  for (const dirObj of dirRoots) {
    if (!dirObj?.path || !fs.existsSync(dirObj.path)) continue;
    const baseLabel = String(dirObj.label || path.basename(dirObj.path) || dirObj.path).replace(/[\\/]+$/, "");
    const rootNorm = normalizePathWin(dirObj.path);
    if (!seenPaths.has(rootNorm)) {
      seenPaths.add(rootNorm);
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
      const dn = normalizePathWin(d.path);
      if (seenPaths.has(dn) || subFolders.length >= 70) continue;
      seenPaths.add(dn);
      subFolders.push({
        kind: "dir",
        pinned: false,
        label: dirObj.isDefault ? d.rel : `${baseLabel}/${d.rel}`,
        rel: `文件夹 · ${d.path}`,
        path: d.path
      });
    }
    for (const f of collected.files) {
      const fn = normalizePathWin(f.path);
      if (seenPaths.has(fn) || files.length >= 160) continue;
      seenPaths.add(fn);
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

  const result = {
    mentions: [...pinnedMentions, ...rootFolders, ...subFolders, ...topics, ...rules, ...threads, ...files, ...mcpServers],
    slashCommands: [...BUILTIN_PANEL_COMMANDS, ...skills]
  };
  if (completionsCache.size > 24) completionsCache.clear();
  completionsCache.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}

export function stageThreadAttachment(defaultDir, { filename, base64Data }) {
  let rawName = path
    .basename(String(filename || "attachment.bin"))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  if (!rawName || rawName === "." || rawName === "..") rawName = "attachment.bin";
  // Cap filename length (preserving extension) to avoid ENAMETOOLONG on Windows
  if (rawName.length > 120) {
    const ext = path.extname(rawName).slice(0, 20);
    const stem = rawName.slice(0, Math.max(1, 120 - ext.length));
    rawName = stem + ext;
  }
  const safeName = rawName;
  const cleanB64 = String(base64Data || "").replace(/^data:[^,]*;base64,/i, "").trim();
  if (!cleanB64) {
    throw new Error("附件内容为空");
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(cleanB64)) {
    throw new Error("附件 Base64 数据格式无效");
  }
  const maxB64Len = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 64;
  if (cleanB64.length > maxB64Len) {
    throw new Error(`单个附件超过 ${(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)} MB 上限`);
  }
  const buf = Buffer.from(cleanB64, "base64");
  if (buf.length === 0) {
    throw new Error("附件解码后为空");
  }
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`单个附件超过 ${(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)} MB 上限`);
  }

  const paths = getProjectHubPaths(defaultDir);
  const uploadsDir = paths.uploadsDir;
  ensureDir(uploadsDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const suffix = crypto.randomBytes(4).toString("hex");
  const finalName = `${stamp}-${suffix}-${safeName}`;
  const outPath = path.join(uploadsDir, finalName);
  const tmpPath = `${outPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, outPath);
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch {}
    fs.writeFileSync(outPath, buf);
  }

  return {
    filename: safeName,
    storedName: finalName,
    path: outPath,
    bytes: buf.length
  };
}
