import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const HUB_DIR_NAME = ".project-hub";

export function resolveGlobalDataDir(overrideDir) {
  if (overrideDir && String(overrideDir).trim()) return path.resolve(overrideDir);
  const arg = process.argv.find((a) => a.startsWith("--data-dir="));
  if (arg) {
    const val = arg.slice("--data-dir=".length).trim();
    if (val) return path.resolve(val);
  }
  if (process.env.PROJECT_HUB_DATA_DIR && process.env.PROJECT_HUB_DATA_DIR.trim()) {
    return path.resolve(process.env.PROJECT_HUB_DATA_DIR.trim());
  }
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
  try {
    fs.writeFileSync(tmp, content, "utf8");
  } catch (writeErr) {
    try { fs.unlinkSync(tmp); } catch {}
    throw writeErr;
  }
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

export function readJsonStrict(filePath, missingFallback = null) {
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
      return JSON.parse(raw);
    } catch (e) {
      if (e && e.code === "ENOENT") return missingFallback;
      lastErr = e;
      if (e && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES" || e instanceof SyntaxError)) {
        sleepSync(15 * (attempt + 1));
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error(`Failed to read JSON file: ${filePath}`);
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    return readJsonStrict(filePath, fallback);
  } catch {
    return fallback;
  }
}

export function getFileSig(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return "";
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return "";
  }
}

export function withFileLockSync(lockPath, fn, { timeoutMs = 6000, staleMs = 15000 } = {}) {
  ensureDir(path.dirname(lockPath));
  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeSync(fd, `${process.pid}\n`);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (e) {
      if (e && e.code === "EEXIST") {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > staleMs) {
            // Atomic rename-then-unlink prevents two waiters from deleting a fresh lock acquired by the winner
            const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
            try {
              fs.renameSync(lockPath, staleTmp);
              try { fs.unlinkSync(staleTmp); } catch {}
            } catch {}
            continue;
          }
        } catch {
          // Lock vanished between openSync and statSync -> retry immediately
          continue;
        }
        sleepSync(12 + (process.pid % 11));
        continue;
      }
      throw e;
    }
  }

  if (!acquired) {
    throw new Error(`Lock timeout after ${timeoutMs}ms: ${lockPath}`);
  }

  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

export function slugifyKey(name) {
  const raw = String(name || "project").trim();
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (base) return base;
  const hash = crypto.createHash("sha256").update(raw || "project").digest("hex").slice(0, 6);
  return `proj-${hash}`;
}

export function normalizePathWin(p) {
  const norm = path.resolve(p).replace(/\\/g, "/");
  const stripped = norm.length > 1 && !/^[A-Za-z]:\/$/.test(norm) ? norm.replace(/\/+$/, "") : norm;
  return process.platform === "win32" ? stripped.toLowerCase() : stripped;
}

export function isPathWithin(targetPath, rootPath) {
  if (!targetPath || !rootPath) return false;
  const target = normalizePathWin(targetPath);
  const root = normalizePathWin(rootPath);
  if (target === root) return true;
  const prefix = root.endsWith("/") ? root : root + "/";
  return target.startsWith(prefix);
}

export function resolveRealpathOrNearest(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(fs.realpathSync(cur), ...tail);
      } catch {}
    }
  }
}

export function nowIso() {
  return new Date().toISOString();
}
