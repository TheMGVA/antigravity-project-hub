import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  getProjectHubPaths,
  normalizePathWin,
  nowIso,
  readJsonSafe,
  writeJsonAtomic
} from "./paths.mjs";
import { listThreads, updateThreadRecord } from "./db.mjs";

export function isPathAllowedInProject(project, targetPath) {
  if (!project || !targetPath) return false;
  const norm = normalizePathWin(targetPath);
  const allowedRoots = [
    project.defaultDir,
    ...(project.linkedDirs || []).map((d) => d.path)
  ].filter(Boolean);
  for (const root of allowedRoots) {
    const r = normalizePathWin(root);
    if (norm === r || norm.startsWith(r + "/")) return true;
  }
  return false;
}

export function readPinnedFiles(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  const raw = readJsonSafe(paths.pinnedJson, []);
  return Array.isArray(raw) ? raw : [];
}

export function togglePinnedFile(defaultDir, { filePath, label, isDir = false }) {
  const paths = getProjectHubPaths(defaultDir);
  const resolved = path.resolve(filePath);
  const norm = normalizePathWin(resolved);
  const list = readPinnedFiles(defaultDir);
  const idx = list.findIndex((item) => normalizePathWin(item.path) === norm);
  let pinned;
  if (idx >= 0) {
    list.splice(idx, 1);
    pinned = false;
  } else {
    list.unshift({
      path: resolved,
      label: label || path.basename(resolved),
      isDir: Boolean(isDir),
      pinnedAt: nowIso()
    });
    pinned = true;
  }
  writeJsonAtomic(paths.pinnedJson, list);
  return { pinned, items: list };
}

const BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svgz",
  ".pdf", ".zip", ".gz", ".tar", ".7z", ".rar",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".dat",
  ".mp3", ".mp4", ".wav", ".avi", ".mov", ".mkv",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".db", ".sqlite", ".sqlite3", ".woff", ".woff2", ".ttf", ".otf"
]);

function getArtifactsIndexPath(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  return path.join(paths.libraryDir, "artifacts-index.json");
}

function readArtifactsIndex(defaultDir) {
  const raw = readJsonSafe(getArtifactsIndexPath(defaultDir), []);
  return Array.isArray(raw) ? raw : [];
}

export function listLibraryArtifacts(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  ensureDir(paths.artifactsDir);
  const byPath = new Map();

  // 1. Files directly inside .project-hub/library/artifacts/
  for (const entry of fs.readdirSync(paths.artifactsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(paths.artifactsDir, entry.name);
    const st = fs.statSync(full);
    byPath.set(normalizePathWin(full), {
      title: entry.name.replace(/\.[^.]+$/, ""),
      filename: entry.name,
      path: full,
      bytes: st.size,
      updatedAt: st.mtime.toISOString(),
      source: "library"
    });
  }

  // 2. Standalone registered artifact pointers (.project-hub/library/artifacts-index.json)
  for (const art of readArtifactsIndex(defaultDir)) {
    if (!art?.path) continue;
    const resolved = path.isAbsolute(art.path) ? art.path : path.join(defaultDir, art.path);
    const norm = normalizePathWin(resolved);
    if (byPath.has(norm)) continue;
    const exists = fs.existsSync(resolved);
    const st = exists ? fs.statSync(resolved) : null;
    byPath.set(norm, {
      title: art.title || path.basename(resolved),
      filename: path.basename(resolved),
      path: resolved,
      bytes: st ? st.size : 0,
      missing: !exists,
      updatedAt: st ? st.mtime.toISOString() : art.registeredAt || nowIso(),
      source: "registered"
    });
  }

  // 3. Artifacts attached to threads
  for (const th of listThreads(defaultDir, { includeResolved: true })) {
    for (const art of th.artifacts || []) {
      if (!art?.path) continue;
      const resolved = path.isAbsolute(art.path) ? art.path : path.join(defaultDir, art.path);
      const norm = normalizePathWin(resolved);
      const exists = fs.existsSync(resolved);
      const st = exists ? fs.statSync(resolved) : null;
      if (!byPath.has(norm)) {
        byPath.set(norm, {
          title: art.title || path.basename(resolved),
          filename: path.basename(resolved),
          path: resolved,
          bytes: st ? st.size : 0,
          missing: !exists,
          updatedAt: st ? st.mtime.toISOString() : th.updatedAt,
          threadId: th.id,
          threadTitle: th.title,
          source: "thread"
        });
      }
    }
  }

  return [...byPath.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export function registerArtifact(defaultDir, { title, filePath, threadId = null, copyToLibrary = false }) {
  const paths = getProjectHubPaths(defaultDir);
  ensureDir(paths.artifactsDir);
  const srcPath = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(defaultDir, filePath);
  let finalPath = srcPath;

  if (copyToLibrary && fs.existsSync(srcPath) && fs.statSync(srcPath).isFile()) {
    const dest = path.join(paths.artifactsDir, path.basename(srcPath));
    if (normalizePathWin(dest) !== normalizePathWin(srcPath)) {
      fs.copyFileSync(srcPath, dest);
    }
    finalPath = dest;
  }

  const artEntry = { title: title || path.basename(finalPath), path: finalPath };

  // Always persist standalone pointer in library/artifacts-index.json so registered artifacts never disappear
  const idx = readArtifactsIndex(defaultDir);
  const normFinal = normalizePathWin(finalPath);
  const existingPos = idx.findIndex((a) => normalizePathWin(a.path || "") === normFinal);
  const stored = { ...artEntry, registeredAt: nowIso() };
  if (existingPos >= 0) {
    idx[existingPos] = stored;
  } else {
    idx.unshift(stored);
  }
  writeJsonAtomic(getArtifactsIndexPath(defaultDir), idx);

  if (threadId) {
    const threads = listThreads(defaultDir, { includeResolved: true });
    const th = threads.find((t) => t.id === threadId || t.conversationId === threadId);
    if (th) {
      const next = [...(th.artifacts || [])];
      if (!next.some((a) => normalizePathWin(a.path) === normFinal)) {
        next.push(artEntry);
        updateThreadRecord(defaultDir, th.id, { artifacts: next });
      }
    }
  }
  return artEntry;
}

export function browseProjectFolder(project, dirPath) {
  const target = path.resolve(dirPath || project.defaultDir);
  if (!isPathAllowedInProject(project, target)) {
    throw new Error("Path is outside this project's authorized folders.");
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    throw new Error(`Directory not found: ${target}`);
  }

  const entries = fs
    .readdirSync(target, { withFileTypes: true })
    .filter((d) => !d.name.startsWith("~$") && d.name !== "node_modules" && d.name !== ".git")
    .map((d) => {
      const full = path.join(target, d.name);
      let st = null;
      try {
        st = fs.statSync(full);
      } catch {}
      return {
        name: d.name,
        path: full,
        isDir: d.isDirectory(),
        size: st ? st.size : 0,
        updatedAt: st ? st.mtime.toISOString() : null,
        ext: d.isDirectory() ? "" : path.extname(d.name).toLowerCase()
      };
    })
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return (b.updatedAt || "").localeCompare(a.updatedAt || "");
    })
    .slice(0, 200);

  return { dir: target, entries };
}

export function readProjectTextPreview(project, filePath, maxBytes = 48000) {
  const target = path.resolve(filePath);
  if (!isPathAllowedInProject(project, target)) {
    throw new Error("File is outside this project's authorized folders.");
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error(`File not found: ${target}`);
  }
  const st = fs.statSync(target);
  const ext = path.extname(target).toLowerCase();
  if (BINARY_EXTS.has(ext)) {
    return {
      path: target,
      name: path.basename(target),
      bytes: st.size,
      binary: true,
      truncated: false,
      content: `[二进制文件 ${ext}，${st.size} 字节，无法作为纯文本预览或直接文本挂载]`
    };
  }
  const fd = fs.openSync(target, "r");
  try {
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    // Check first 4KB for NUL bytes indicating binary content
    const sample = buf.subarray(0, Math.min(len, 4096));
    if (sample.includes(0)) {
      return {
        path: target,
        name: path.basename(target),
        bytes: st.size,
        binary: true,
        truncated: false,
        content: `[检测到二进制内容，${st.size} 字节，无法作为纯文本预览或挂载]`
      };
    }
    return {
      path: target,
      name: path.basename(target),
      bytes: st.size,
      binary: false,
      truncated: st.size > maxBytes,
      content: buf.toString("utf8")
    };
  } finally {
    fs.closeSync(fd);
  }
}
