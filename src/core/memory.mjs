import fs from "node:fs";
import path from "node:path";
import { ensureDir, getProjectHubPaths, readJsonSafe, withFileLockSync, writeFileAtomic } from "./paths.mjs";

const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function sanitizeTopicFilename(topicName) {
  let clean = String(topicName || "").trim().replace(/[\\/]+$/, "");
  if (!clean) throw new Error("topicName is required");
  clean = clean.replace(/\\/g, "/").split("/").pop();
  clean = clean.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, "-").replace(/[. ]+$/g, "");
  if (!clean || clean === "." || clean === "..") {
    throw new Error(`Invalid topic filename: ${topicName}`);
  }
  if (!clean.toLowerCase().endsWith(".md")) clean += ".md";
  if (clean === ".md" || clean.startsWith("..")) {
    throw new Error(`Invalid topic filename: ${topicName}`);
  }
  if (clean.toLowerCase() === "memory.md" || WIN_RESERVED_RE.test(clean)) {
    clean = `topic-${clean}`;
  }
  return clean;
}

function readFirstLineFast(filePath, maxBytes = 512) {
  let fd = -1;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return "";
    const chunk = buf.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "");
    return (
      chunk
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0) || ""
    );
  } catch {
    return "";
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function getMemoryIndexStatus(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  const cfg = readJsonSafe(paths.projectJson, {});
  const warnBytes = cfg?.memoryConfig?.warnBytes ?? 12288;
  const softLimitBytes = cfg?.memoryConfig?.softLimitBytes ?? 16384;

  let indexContent = "";
  let indexStat = null;
  try {
    if (fs.existsSync(paths.memoryIndexMd)) {
      indexStat = fs.statSync(paths.memoryIndexMd);
      indexContent = fs.readFileSync(paths.memoryIndexMd, "utf8");
    }
  } catch {}
  const indexBytes = Buffer.byteLength(indexContent, "utf8");

  let level = "ok";
  if (indexBytes >= softLimitBytes) level = "over_limit";
  else if (indexBytes >= warnBytes) level = "almost_full";

  return {
    path: paths.memoryIndexMd,
    bytes: indexBytes,
    warnBytes,
    softLimitBytes,
    level,
    updatedAt: indexStat ? indexStat.mtime.toISOString() : null,
    mtimeMs: indexStat ? Math.trunc(indexStat.mtimeMs) : 0,
    content: indexContent
  };
}

export function getMemoryStatus(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  const index = getMemoryIndexStatus(defaultDir);

  let topics = [];
  if (fs.existsSync(paths.memoryTopicsDir)) {
    topics = fs
      .readdirSync(paths.memoryTopicsDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".md"))
      .map((d) => {
        const full = path.join(paths.memoryTopicsDir, d.name);
        try {
          const st = fs.statSync(full);
          const firstLine = readFirstLineFast(full, 512);
          return {
            filename: d.name,
            bytes: st.size,
            updatedAt: st.mtime.toISOString(),
            preview: firstLine.slice(0, 120)
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  }

  return {
    index,
    topics
  };
}

export function readMemory(defaultDir, topicName = null) {
  const paths = getProjectHubPaths(defaultDir);
  if (!topicName || String(topicName).trim().toLowerCase() === "memory.md") {
    const content = fs.existsSync(paths.memoryIndexMd)
      ? fs.readFileSync(paths.memoryIndexMd, "utf8")
      : "";
    return {
      target: "index",
      filename: "MEMORY.md",
      path: paths.memoryIndexMd,
      bytes: Buffer.byteLength(content, "utf8"),
      content
    };
  }
  const fname = sanitizeTopicFilename(topicName);
  const full = path.join(paths.memoryTopicsDir, fname);
  if (!fs.existsSync(full)) return null;
  const content = fs.readFileSync(full, "utf8");
  return {
    target: "topic",
    filename: fname,
    path: full,
    bytes: Buffer.byteLength(content, "utf8"),
    content
  };
}

export function writeMemory(defaultDir, { target = "index", topicName = null, content, mode = "replace" }) {
  const paths = getProjectHubPaths(defaultDir);
  ensureDir(paths.memoryDir);
  ensureDir(paths.memoryTopicsDir);

  const isTopic =
    target === "topic" ||
    (target !== "index" && Boolean(topicName) && String(topicName).trim().toLowerCase() !== "memory.md");
  let filePath = paths.memoryIndexMd;
  let filename = "MEMORY.md";
  if (isTopic) {
    filename = sanitizeTopicFilename(topicName);
    filePath = path.join(paths.memoryTopicsDir, filename);
  }

  const doWrite = () => {
    let nextContent = String(content ?? "");
    if (mode === "append" && fs.existsSync(filePath)) {
      const prev = fs.readFileSync(filePath, "utf8");
      if (prev.length > 0) {
        const sep = prev.endsWith("\n") ? "\n" : "\n\n";
        nextContent = prev + sep + nextContent;
      }
    }
    writeFileAtomic(filePath, nextContent);
    return Buffer.byteLength(nextContent, "utf8");
  };

  const bytes =
    mode === "append" ? withFileLockSync(`${filePath}.lock`, doWrite) : doWrite();
  const idx = getMemoryIndexStatus(defaultDir);

  return {
    target: isTopic ? "topic" : "index",
    filename,
    path: filePath,
    bytes,
    indexLevel: idx.level,
    indexBytes: idx.bytes,
    warnBytes: idx.warnBytes,
    softLimitBytes: idx.softLimitBytes
  };
}

export function deleteMemoryTopic(defaultDir, topicName) {
  const paths = getProjectHubPaths(defaultDir);
  const fname = sanitizeTopicFilename(topicName);
  const full = path.join(paths.memoryTopicsDir, fname);
  if (fs.existsSync(full)) {
    fs.unlinkSync(full);
    return true;
  }
  return false;
}

export function readInstructions(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  const content = fs.existsSync(paths.instructionsMd)
    ? fs.readFileSync(paths.instructionsMd, "utf8")
    : "";
  return {
    path: paths.instructionsMd,
    chars: content.length,
    limitChars: 16000,
    content
  };
}

export function writeInstructions(defaultDir, content) {
  const paths = getProjectHubPaths(defaultDir);
  const text = String(content ?? "");
  writeFileAtomic(paths.instructionsMd, text);
  return {
    path: paths.instructionsMd,
    chars: text.length,
    limitChars: 16000
  };
}
