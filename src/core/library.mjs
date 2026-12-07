import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  ensureDir,
  getProjectHubPaths,
  isPathWithin,
  normalizePathWin,
  nowIso,
  readJsonSafe,
  resolveRealpathOrNearest,
  withFileLockSync,
  writeJsonAtomic
} from "./paths.mjs";
import { listThreads, updateThreadRecord } from "./db.mjs";

const BRAIN_ARTIFACTS_ROOT = path.join(os.homedir(), ".gemini", "antigravity", "brain");

export function isPathAllowedInProject(project, targetPath) {
  if (!project || !targetPath) return false;
  const allowedRoots = [
    project.defaultDir,
    ...(project.linkedDirs || []).map((d) => (typeof d === "string" ? d : d?.path))
  ].filter(Boolean);

  const realTarget = resolveRealpathOrNearest(targetPath);
  for (const root of allowedRoots) {
    if (!isPathWithin(targetPath, root)) continue;
    const realRoot = resolveRealpathOrNearest(root);
    if (isPathWithin(realTarget, realRoot)) return true;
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
  return withFileLockSync(`${paths.pinnedJson}.lock`, () => {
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
  });
}

const IMAGE_MIME_MAP = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

const MAX_IMAGE_PREVIEW_BYTES = 4 * 1024 * 1024; // 4 MiB
const MAX_HTML_PREVIEW_BYTES = 256 * 1024; // 256 KiB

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

export function listLibraryArtifacts(defaultDir, { threads = null } = {}) {
  const paths = getProjectHubPaths(defaultDir);
  const byPath = new Map();

  // 1. Files directly inside .project-hub/library/artifacts/
  if (fs.existsSync(paths.artifactsDir)) {
    for (const entry of fs.readdirSync(paths.artifactsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(paths.artifactsDir, entry.name);
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      byPath.set(normalizePathWin(full), {
        title: entry.name.replace(/\.[^.]+$/, ""),
        filename: entry.name,
        path: full,
        bytes: st.size,
        updatedAt: st.mtime.toISOString(),
        source: "library"
      });
    }
  }

  // 2. Standalone registered artifact pointers (.project-hub/library/artifacts-index.json)
  for (const art of readArtifactsIndex(defaultDir)) {
    if (!art?.path) continue;
    const resolved = path.isAbsolute(art.path) ? art.path : path.join(defaultDir, art.path);
    const norm = normalizePathWin(resolved);
    if (byPath.has(norm)) {
      // Preserve custom registered title on library-copied files instead of bare filename
      const existing = byPath.get(norm);
      if (art.title) existing.title = art.title;
      continue;
    }
    let st = null;
    try {
      if (fs.existsSync(resolved)) st = fs.statSync(resolved);
    } catch {}
    const exists = Boolean(st);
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

  // 3. Artifacts attached to threads (reuse caller's pre-fetched threads when provided)
  const threadList = Array.isArray(threads) ? threads : listThreads(defaultDir, { includeResolved: true });
  for (const th of threadList) {
    for (const art of th.artifacts || []) {
      if (!art?.path) continue;
      const resolved = path.isAbsolute(art.path) ? art.path : path.join(defaultDir, art.path);
      const norm = normalizePathWin(resolved);
      if (byPath.has(norm)) {
        const existing = byPath.get(norm);
        if (art.title && existing.source === "library") existing.title = art.title;
        if (!existing.threadId) {
          existing.threadId = th.id;
          existing.threadTitle = th.title;
        }
        continue;
      }
      let st = null;
      try {
        if (fs.existsSync(resolved)) st = fs.statSync(resolved);
      } catch {}
      const exists = Boolean(st);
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

  return [...byPath.values()].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

export function registerArtifact(
  defaultDir,
  { title, filePath, threadId = null, copyToLibrary = false, project = null }
) {
  if (!filePath || !String(filePath).trim()) {
    throw new Error("filePath is required");
  }
  const paths = getProjectHubPaths(defaultDir);
  ensureDir(paths.artifactsDir);
  const srcPath = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(defaultDir, filePath);
  const effectiveProject = project || { defaultDir, linkedDirs: [] };
  const allowedToCopy =
    isPathAllowedInProject(effectiveProject, srcPath) ||
    (fs.existsSync(BRAIN_ARTIFACTS_ROOT) &&
      isPathWithin(resolveRealpathOrNearest(srcPath), resolveRealpathOrNearest(BRAIN_ARTIFACTS_ROOT)));

  let finalPath = srcPath;
  if (copyToLibrary) {
    if (!allowedToCopy) {
      throw new Error("Artifact source path is outside this project's authorized folders.");
    }
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
      throw new Error(`Artifact source file not found: ${srcPath}`);
    }
    const safeBase =
      path.basename(srcPath).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "").trim() ||
      "artifact.dat";
    const ext = path.extname(safeBase);
    const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
    let dest = path.join(paths.artifactsDir, safeBase);
    if (normalizePathWin(dest) !== normalizePathWin(srcPath)) {
      let suffix = 2;
      while (fs.existsSync(dest)) {
        dest = path.join(paths.artifactsDir, `${stem}-${suffix}${ext}`);
        suffix++;
      }
      if (!isPathWithin(dest, paths.artifactsDir)) {
        throw new Error("Invalid artifact destination path.");
      }
      fs.copyFileSync(srcPath, dest);
    }
    finalPath = dest;
  }

  const artEntry = { title: title || path.basename(finalPath), path: finalPath };

  // Always persist standalone pointer in library/artifacts-index.json atomically under lock
  const idxPath = getArtifactsIndexPath(defaultDir);
  const normFinal = normalizePathWin(finalPath);
  withFileLockSync(`${idxPath}.lock`, () => {
    const idx = readArtifactsIndex(defaultDir);
    const existingPos = idx.findIndex((a) => normalizePathWin(a.path || "") === normFinal);
    const stored = { ...artEntry, registeredAt: nowIso() };
    if (existingPos >= 0) {
      idx[existingPos] = stored;
    } else {
      idx.unshift(stored);
    }
    writeJsonAtomic(idxPath, idx);
  });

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

  const allEntries = fs
    .readdirSync(target, { withFileTypes: true })
    .filter((d) => !d.name.startsWith("~$") && d.name !== "node_modules" && d.name !== ".git")
    .map((d) => {
      const full = path.join(target, d.name);
      let st = null;
      try {
        st = fs.statSync(full);
      } catch {}
      const isDir = st ? st.isDirectory() : d.isDirectory();
      return {
        name: d.name,
        path: full,
        isDir,
        size: st ? st.size : 0,
        updatedAt: st ? st.mtime.toISOString() : null,
        ext: isDir ? "" : path.extname(d.name).toLowerCase()
      };
    })
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return (b.updatedAt || "").localeCompare(a.updatedAt || "");
    });
  const totalCount = allEntries.length;
  const entries = allEntries.slice(0, 200);

  return { dir: target, entries, totalCount, truncated: totalCount > entries.length };
}

function isRegisteredBrainArtifact(project, targetPath) {
  if (!project?.defaultDir || !targetPath || !fs.existsSync(BRAIN_ARTIFACTS_ROOT)) return false;
  const realTarget = resolveRealpathOrNearest(targetPath);
  const realBrain = resolveRealpathOrNearest(BRAIN_ARTIFACTS_ROOT);
  if (!isPathWithin(realTarget, realBrain)) return false;
  const normTarget = normalizePathWin(realTarget);
  return listLibraryArtifacts(project.defaultDir).some((a) => {
    if (!a?.path) return false;
    return normalizePathWin(resolveRealpathOrNearest(a.path)) === normTarget;
  });
}

export function readProjectTextPreview(project, filePath, maxBytes = 48000) {
  const target = path.resolve(filePath);
  if (!isPathAllowedInProject(project, target) && !isRegisteredBrainArtifact(project, target)) {
    throw new Error("File is outside this project's authorized folders.");
  }
  const ext = path.extname(target).toLowerCase();
  const isHtml = ext === ".html" || ext === ".htm";
  const isMarkdown = ext === ".md" || ext === ".mdx";
  const imageMime = IMAGE_MIME_MAP[ext] || null;
  const requestedMax = Number(maxBytes) || 48000;
  const safeMax = isHtml
    ? Math.max(1024, Math.min(MAX_HTML_PREVIEW_BYTES, Math.max(requestedMax, MAX_HTML_PREVIEW_BYTES)))
    : Math.max(1024, Math.min(MAX_HTML_PREVIEW_BYTES, requestedMax));

  let fd;
  try {
    fd = fs.openSync(target, "r");
  } catch {
    throw new Error(`File not found: ${target}`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`File not found: ${target}`);
    }

    // Rich Image Preview (up to 4 MiB, base64 dataUrl; raster images keep binary: true for safe text-context guards)
    if (imageMime) {
      if (st.size > MAX_IMAGE_PREVIEW_BYTES) {
        return {
          path: target,
          name: path.basename(target),
          bytes: st.size,
          kind: "binary",
          mimeType: imageMime,
          dataUrl: null,
          binary: true,
          truncated: true,
          content: `[图片文件 ${ext}（${(st.size / (1024 * 1024)).toFixed(2)} MB）超过 4 MB 预览上限]`
        };
      }
      const imgBuf = Buffer.alloc(st.size);
      let imgRead = 0;
      while (imgRead < st.size) {
        const n = fs.readSync(fd, imgBuf, imgRead, st.size - imgRead, imgRead);
        if (n <= 0) break;
        imgRead += n;
      }
      const slice = imgBuf.subarray(0, imgRead);
      const isSvg = ext === ".svg";
      return {
        path: target,
        name: path.basename(target),
        bytes: st.size,
        kind: "image",
        mimeType: imageMime,
        dataUrl: `data:${imageMime};base64,${slice.toString("base64")}`,
        binary: !isSvg,
        truncated: false,
        content: isSvg && imgRead <= safeMax ? slice.toString("utf8") : ""
      };
    }

    if (BINARY_EXTS.has(ext)) {
      return {
        path: target,
        name: path.basename(target),
        bytes: st.size,
        kind: "binary",
        mimeType: "application/octet-stream",
        dataUrl: null,
        binary: true,
        truncated: false,
        content: `[二进制文件 ${ext}，${st.size} 字节，无法作为纯文本预览或直接文本挂载]`
      };
    }

    const len = Math.min(st.size, safeMax);
    const buf = Buffer.alloc(len);
    let totalRead = 0;
    while (totalRead < len) {
      const n = fs.readSync(fd, buf, totalRead, len - totalRead, totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    const actual = buf.subarray(0, totalRead);
    const sample = actual.subarray(0, Math.min(totalRead, 4096));
    if (sample.includes(0)) {
      return {
        path: target,
        name: path.basename(target),
        bytes: st.size,
        kind: "binary",
        mimeType: "application/octet-stream",
        dataUrl: null,
        binary: true,
        truncated: false,
        content: `[检测到二进制内容，${st.size} 字节，无法作为纯文本预览或挂载]`
      };
    }
    const truncated = st.size > totalRead;
    // Use StringDecoder.write() when truncated so a split multi-byte UTF-8 character at the boundary isn't turned into \uFFFD
    const decoder = new StringDecoder("utf8");
    const content = truncated ? decoder.write(actual) : actual.toString("utf8");
    const kind = isHtml ? "html" : isMarkdown ? "markdown" : "text";
    const mimeType = isHtml ? "text/html" : isMarkdown ? "text/markdown" : "text/plain";
    return {
      path: target,
      name: path.basename(target),
      bytes: st.size,
      kind,
      mimeType,
      dataUrl: null,
      binary: false,
      truncated,
      content
    };
  } finally {
    fs.closeSync(fd);
  }
}
