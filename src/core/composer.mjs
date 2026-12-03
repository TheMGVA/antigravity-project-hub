import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listThreads } from "./db.mjs";
import { readPinnedFiles } from "./library.mjs";
import { getMemoryStatus } from "./memory.mjs";
import { ensureDir, getProjectHubPaths } from "./paths.mjs";

const IGNORE_DIRS = new Set([
  ".git",
  ".project-hub",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "release"
]);

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MiB safety cap

function collectProjectFiles(rootDir, maxFiles = 140, maxDepth = 4) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;

  const walk = (dir, depth) => {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      if (ent.name.startsWith(".") && ent.name !== ".env.example") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        results.push({ name: ent.name, rel, path: full });
      }
    }
  };

  walk(rootDir, 0);
  return results;
}

function readSkillHeader(skillMdPath) {
  try {
    const raw = fs.readFileSync(skillMdPath, "utf8").slice(0, 1200);
    const nameMatch = raw.match(/^name:\s*(.+)$/m);
    const descMatch = raw.match(/^description:\s*(?:>-?\s*\n\s*)?(.+)$/m);
    const folderName = path.basename(path.dirname(skillMdPath));
    return {
      name: (nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, "") : folderName),
      description: (descMatch ? descMatch[1].trim().replace(/^["']|["']$/g, "") : "技能指令").slice(0, 90),
      path: skillMdPath
    };
  } catch {
    return null;
  }
}

function discoverInstalledSkills(projectDefaultDir) {
  const seen = new Set();
  const skills = [];
  const addFromSkillsDir = (skillsDir) => {
    if (!skillsDir || !fs.existsSync(skillsDir)) return;
    try {
      for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const md = path.join(skillsDir, ent.name, "SKILL.md");
        if (!fs.existsSync(md)) continue;
        const info = readSkillHeader(md);
        if (!info || seen.has(info.name)) continue;
        seen.add(info.name);
        skills.push(info);
      }
    } catch {}
  };

  // Workspace skills
  if (projectDefaultDir) {
    addFromSkillsDir(path.join(projectDefaultDir, ".gemini", "skills"));
  }
  // Global user skills
  addFromSkillsDir(path.join(os.homedir(), ".gemini", "config", "skills"));
  // Installed plugin skills
  const pluginsDir = path.join(os.homedir(), ".gemini", "config", "plugins");
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        addFromSkillsDir(path.join(pluginsDir, ent.name, "skills"));
      }
    } catch {}
  }

  return skills.slice(0, 30);
}

const BUILTIN_PANEL_COMMANDS = [
  {
    cmd: "/plan",
    label: "/plan",
    kind: "prompt",
    description: "先给出分步实施方案待确认，暂不直接改动代码",
    template: "请先分析需求并输出清晰的分步实施方案（含修改文件与风险点），等我确认后再动手修改代码："
  },
  {
    cmd: "/summary",
    label: "/summary",
    kind: "prompt",
    description: "总结当前讨论串全部结论并附 [HUB_SUMMARY] 汇报协调者",
    template: "请总结本讨论串目前的所有进展、修改文件、测试结果与遗留项，并在末尾附上一行 [HUB_SUMMARY: ...] 以便汇报给项目协调者。"
  },
  {
    cmd: "/memory",
    label: "/memory",
    kind: "prompt",
    description: "将本讨论串的关键架构决策沉淀到项目双层共享记忆",
    template: "请调用 hub_memory_write 将本讨论串的关键结论与踩坑明细写入 memory/topics/ 专题文件，并在 MEMORY.md 留一行精炼索引。"
  },
  {
    cmd: "/review",
    label: "/review",
    kind: "prompt",
    description: "自查本轮修改的边界情况、回归风险与单测覆盖",
    template: "请严格代码审查本讨论串中涉及的所有改动，重点检查边界条件、错误处理、并发安全与单元测试覆盖，并汇报发现的问题。"
  },
  {
    cmd: "/compact",
    label: "/compact",
    kind: "native_only",
    description: "原生界面专属指令（需在 Antigravity 原生聊天框输入）",
    template: ""
  },
  {
    cmd: "/swarm",
    label: "/swarm",
    kind: "native_only",
    description: "原生界面专属指令（需在 Antigravity 原生聊天框输入）",
    template: ""
  }
];

export function getThreadComposerCompletions(proj) {
  const pinned = readPinnedFiles(proj.defaultDir) || [];
  const files = [];
  const seenPaths = new Set();

  for (const p of pinned) {
    if (!p?.path || seenPaths.has(p.path)) continue;
    seenPaths.add(p.path);
    files.push({
      kind: p.isDir ? "dir" : "file",
      pinned: true,
      label: p.label || path.basename(p.path),
      rel: p.label || path.basename(p.path),
      path: p.path
    });
  }

  for (const dirObj of proj.linkedDirs || [{ path: proj.defaultDir, label: path.basename(proj.defaultDir) }]) {
    const dirFiles = collectProjectFiles(dirObj.path, 120, 4);
    for (const f of dirFiles) {
      if (seenPaths.has(f.path)) continue;
      seenPaths.add(f.path);
      files.push({
        kind: "file",
        pinned: false,
        label: f.name,
        rel: dirObj.isDefault ? f.rel : `${dirObj.label}/${f.rel}`,
        path: f.path
      });
      if (files.length >= 160) break;
    }
    if (files.length >= 160) break;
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

  const threads = listThreads(proj.defaultDir, { includeResolved: true })
    .filter((t) => t.conversationId)
    .slice(0, 30)
    .map((t) => ({
      kind: "thread",
      label: t.title,
      rel: t.statusSummary || t.status,
      conversationId: t.conversationId,
      threadId: t.id
    }));

  const skills = discoverInstalledSkills(proj.defaultDir).map((s) => ({
    cmd: `/${s.name}`,
    label: `/${s.name}`,
    kind: "skill",
    description: `技能 · ${s.description}`,
    template: `请先使用 read_file 阅读技能文档 \`${s.path}\` 并严格遵循其指引完成以下任务：`
  }));

  return {
    mentions: [...files, ...topics, ...threads],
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
