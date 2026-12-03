import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const HUB_DIR_NAME = ".project-hub";

export function resolveGlobalDataDir(overrideDir) {
  if (overrideDir) return path.resolve(overrideDir);
  const arg = process.argv.find((a) => a.startsWith("--data-dir="));
  if (arg) return path.resolve(arg.slice("--data-dir=".length));
  if (process.env.PROJECT_HUB_DATA_DIR) return path.resolve(process.env.PROJECT_HUB_DATA_DIR);
  return path.join(os.homedir(), ".gemini", "antigravity", "project-hub-data");
}

export function getProjectHubPaths(defaultDir) {
  const root = path.resolve(defaultDir);
  const hubDir = path.join(root, HUB_DIR_NAME);
  return {
    root,
    hubDir,
    projectJson: path.join(hubDir, "project.json"),
    instructionsMd: path.join(hubDir, "instructions.md"),
    memoryDir: path.join(hubDir, "memory"),
    memoryIndexMd: path.join(hubDir, "memory", "MEMORY.md"),
    memoryTopicsDir: path.join(hubDir, "memory", "topics"),
    libraryDir: path.join(hubDir, "library"),
    pinnedJson: path.join(hubDir, "library", "pinned.json"),
    artifactsDir: path.join(hubDir, "library", "artifacts"),
    uploadsDir: path.join(hubDir, "library", "uploads"),
    dashboardsDir: path.join(hubDir, "dashboards"),
    stateDb: path.join(hubDir, "state.db")
  };
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

export function writeFileAtomic(filePath, content) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, content, "utf8");
  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (e) {
      lastErr = e;
      if (e && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES")) {
        sleepSync(15 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  // Fallback for stubborn Windows AV/reader handle lock: write in place and remove tmp
  try {
    fs.writeFileSync(filePath, content, "utf8");
    try { fs.unlinkSync(tmp); } catch {}
    return;
  } catch (e2) {
    try { fs.unlinkSync(tmp); } catch {}
    throw lastErr || e2;
  }
}

export function writeJsonAtomic(filePath, data) {
  writeFileAtomic(filePath, JSON.stringify(data, null, 2) + "\n");
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function slugifyKey(name) {
  const base = String(name || "project")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `proj-${crypto.randomBytes(3).toString("hex")}`;
}

export function normalizePathWin(p) {
  const norm = path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}

export function nowIso() {
  return new Date().toISOString();
}
