import fs from "node:fs";
import path from "node:path";
import { ensureDir, isPathWithin, normalizePathWin, resolveRealpathOrNearest, writeFileAtomic } from "./paths.mjs";

const MAX_CUSTOMIZATION_BYTES = 256 * 1024;
const ALLOWED_EXTS = new Set([".md", ".txt", ".json", ".yaml", ".yml"]);

function getProjectRoots(proj) {
  if (!proj?.defaultDir) return [];
  const roots = [{ path: path.resolve(proj.defaultDir), scope: "project", label: "" }];
  const seen = new Set([normalizePathWin(proj.defaultDir)]);
  for (const d of proj.linkedDirs || []) {
    const p = typeof d === "string" ? d : d?.path;
    if (!p) continue;
    const abs = path.resolve(p);
    const n = normalizePathWin(abs);
    if (seen.has(n)) continue;
    seen.add(n);
    roots.push({ path: abs, scope: "linked", label: (typeof d === "object" && d?.label) || path.basename(abs) });
  }
  return roots;
}

function isAllowedCustomizationRelPath(relForward) {
  if (!relForward || relForward.includes("\0")) return false;
  const parts = relForward.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return false;

  const lower = relForward.toLowerCase();
  if (lower === "agents.md" || lower === "gemini.md") return true;
  if (lower.startsWith(".agents/") || lower.startsWith(".gemini/")) {
    const ext = path.extname(lower);
    return ALLOWED_EXTS.has(ext);
  }
  return false;
}

function resolveAndValidateCustomizationPath(proj, rawFilePath) {
  if (!proj?.defaultDir) throw new Error("Project defaultDir is missing.");
  const raw = String(rawFilePath || "").trim();
  if (!raw || raw.includes("\0")) {
    throw new Error("Invalid customization file path.");
  }

  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(proj.defaultDir, raw);
  const realCandidate = resolveRealpathOrNearest(candidate);

  for (const root of getProjectRoots(proj)) {
    if (!isPathWithin(candidate, root.path)) continue;
    const realRoot = resolveRealpathOrNearest(root.path);
    if (!isPathWithin(realCandidate, realRoot)) continue;

    const relLex = path.relative(root.path, candidate).replace(/\\/g, "/");
    const relReal = path.relative(realRoot, realCandidate).replace(/\\/g, "/");
    if (!isAllowedCustomizationRelPath(relLex) || !isAllowedCustomizationRelPath(relReal)) {
      continue;
    }

    const lowerRel = relLex.toLowerCase();
    const kind =
      lowerRel.includes("/skills/") || path.basename(candidate).toLowerCase() === "skill.md" ? "skill" : "rule";
    return {
      path: candidate,
      relPath: root.scope === "linked" && root.label ? `${root.label}/${relLex}` : relLex,
      scope: root.scope,
      kind,
      rootPath: root.path
    };
  }

  throw new Error(
    "安全拦截：仅允许读写项目目录内的 AGENTS.md、GEMINI.md、.agents/ 或 .gemini/ 自定义规则与技能文件。"
  );
}

function parseSkillFrontmatter(filePath) {
  const fallbackName = path.basename(path.dirname(filePath));
  try {
    const raw = fs.readFileSync(filePath, "utf8").slice(0, 2400);
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) return { name: fallbackName, description: "" };
    const fm = fmMatch[1];
    const nameMatch = fm.match(/^name:\s*(.+)$/m);
    const descMatch = fm.match(/^description:\s*(?:[>|][-+]?\s*\r?\n\s*)?(.+)$/m);
    return {
      name: (nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, "") : fallbackName) || fallbackName,
      description: descMatch ? descMatch[1].trim().replace(/^["']|["']$/g, "").slice(0, 180) : ""
    };
  } catch {
    return { name: fallbackName, description: "" };
  }
}

export function listProjectCustomizations(proj) {
  const rules = [];
  const skills = [];
  const seen = new Set();
  if (!proj?.defaultDir) return { rules, skills };

  const roots = getProjectRoots(proj);

  const pushRule = (fullPath, relPath, scope, displayName = null) => {
    const norm = normalizePathWin(fullPath);
    if (seen.has(norm)) return;
    let st;
    try {
      st = fs.statSync(fullPath);
      if (!st.isFile()) return;
    } catch {
      return;
    }
    seen.add(norm);
    rules.push({
      name: displayName || path.basename(fullPath),
      relPath,
      path: fullPath,
      scope,
      bytes: st.size,
      updatedAt: st.mtime.toISOString()
    });
  };

  const pushSkill = (fullPath, relPath, scope) => {
    const norm = normalizePathWin(fullPath);
    if (seen.has(norm)) return;
    let st;
    try {
      st = fs.statSync(fullPath);
      if (!st.isFile()) return;
    } catch {
      return;
    }
    seen.add(norm);
    const meta = parseSkillFrontmatter(fullPath);
    skills.push({
      name: meta.name,
      description: meta.description,
      relPath,
      path: fullPath,
      scope,
      bytes: st.size,
      updatedAt: st.mtime.toISOString()
    });
  };

  for (const root of roots) {
    if (!fs.existsSync(root.path)) continue;
    const prefix = root.scope === "linked" && root.label ? `${root.label}/` : "";

    // Top-level AGENTS.md & GEMINI.md
    for (const topFile of ["AGENTS.md", "GEMINI.md"]) {
      const p = path.join(root.path, topFile);
      if (fs.existsSync(p)) {
        pushRule(p, `${prefix}${topFile}`, root.scope, topFile);
      }
    }

    // Rules directories: .agents/rules/*.md|txt & .gemini/rules/*.md|txt
    for (const cfgDir of [".agents", ".gemini"]) {
      const rulesDir = path.join(root.path, cfgDir, "rules");
      if (fs.existsSync(rulesDir)) {
        try {
          for (const ent of fs.readdirSync(rulesDir, { withFileTypes: true })) {
            if (ent.isFile() && /\.(md|txt)$/i.test(ent.name)) {
              pushRule(
                path.join(rulesDir, ent.name),
                `${prefix}${cfgDir}/rules/${ent.name}`,
                root.scope,
                ent.name
              );
            }
          }
        } catch {}
      }

      // Skills directories: .agents/skills/*/SKILL.md & .gemini/skills/*/SKILL.md
      const skillsDir = path.join(root.path, cfgDir, "skills");
      if (fs.existsSync(skillsDir)) {
        try {
          for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const skillMd = path.join(skillsDir, ent.name, "SKILL.md");
            if (fs.existsSync(skillMd)) {
              pushSkill(skillMd, `${prefix}${cfgDir}/skills/${ent.name}/SKILL.md`, root.scope);
            }
          }
        } catch {}
      }
    }
  }

  rules.sort((a, b) => a.relPath.localeCompare(b.relPath));
  skills.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { rules, skills };
}

export function readProjectCustomization(proj, filePath) {
  const info = resolveAndValidateCustomizationPath(proj, filePath);
  if (!fs.existsSync(info.path)) {
    throw new Error(`Customization file not found: ${info.relPath}`);
  }
  const st = fs.statSync(info.path);
  if (!st.isFile()) {
    throw new Error(`Not a file: ${info.relPath}`);
  }
  if (st.size > MAX_CUSTOMIZATION_BYTES) {
    throw new Error(`Customization file exceeds 256 KB limit (${st.size} bytes).`);
  }
  const content = fs.readFileSync(info.path, "utf8");
  const name =
    info.kind === "skill" ? parseSkillFrontmatter(info.path).name : path.basename(info.path);

  return {
    path: info.path,
    relPath: info.relPath,
    name,
    kind: info.kind,
    scope: info.scope,
    content,
    bytes: st.size,
    updatedAt: st.mtime.toISOString()
  };
}

function sanitizeCustomizationSlug(rawName) {
  const s = String(rawName || "").trim();
  if (!s || /[\\/]/.test(s) || s.includes("..")) {
    throw new Error("名称不能包含路径分隔符或 '..'。");
  }
  const stem = s.replace(/\.(md|txt)$/i, "");
  const slug = stem
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!slug) {
    throw new Error("名称无效，请使用字母、数字、中文或连字符。");
  }
  return slug;
}

export function saveProjectCustomization(proj, { filePath = "", kind = "rule", name = "", content = "" } = {}) {
  if (!proj?.defaultDir) throw new Error("Project defaultDir is missing.");
  if (typeof content !== "string") throw new Error("content must be a string.");
  const contentBytes = Buffer.byteLength(content, "utf8");
  if (contentBytes > MAX_CUSTOMIZATION_BYTES) {
    throw new Error(`内容超过 256 KB 上限（当前 ${contentBytes} 字节）。`);
  }

  let targetPath = "";
  if (filePath && String(filePath).trim()) {
    targetPath = String(filePath).trim();
  } else {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("创建新规则或技能时必须提供 name。");
    if (kind === "skill") {
      const slug = sanitizeCustomizationSlug(cleanName);
      targetPath = path.join(proj.defaultDir, ".agents", "skills", slug, "SKILL.md");
    } else {
      const upper = cleanName.toUpperCase();
      if (upper === "AGENTS.MD" || upper === "AGENTS") {
        targetPath = path.join(proj.defaultDir, "AGENTS.md");
      } else if (upper === "GEMINI.MD" || upper === "GEMINI") {
        targetPath = path.join(proj.defaultDir, "GEMINI.md");
      } else {
        const slug = sanitizeCustomizationSlug(cleanName);
        targetPath = path.join(proj.defaultDir, ".agents", "rules", `${slug}.md`);
      }
    }
  }

  const info = resolveAndValidateCustomizationPath(proj, targetPath);
  ensureDir(path.dirname(info.path));
  writeFileAtomic(info.path, content);
  const st = fs.statSync(info.path);
  const finalName =
    info.kind === "skill" ? parseSkillFrontmatter(info.path).name : path.basename(info.path);

  return {
    path: info.path,
    relPath: info.relPath,
    name: finalName,
    kind: info.kind,
    scope: info.scope,
    bytes: st.size,
    updatedAt: st.mtime.toISOString()
  };
}
