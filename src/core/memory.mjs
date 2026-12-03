import fs from "node:fs";
import path from "node:path";
import { ensureDir, getProjectHubPaths, readJsonSafe, writeFileAtomic } from "./paths.mjs";

function sanitizeTopicFilename(topicName) {
  let clean = String(topicName || "").trim();
  if (!clean) throw new Error("topicName is required");
  clean = clean.replace(/\\/g, "/").split("/").pop();
  clean = clean.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, "-");
  if (!clean.toLowerCase().endsWith(".md")) clean += ".md";
  if (clean === ".md" || clean.startsWith("..")) {
    throw new Error(`Invalid topic filename: ${topicName}`);
  }
  return clean;
}

export function getMemoryStatus(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  const cfg = readJsonSafe(paths.projectJson, {});
  const warnBytes = cfg?.memoryConfig?.warnBytes ?? 12288;
  const softLimitBytes = cfg?.memoryConfig?.softLimitBytes ?? 16384;

  const indexContent = fs.existsSync(paths.memoryIndexMd)
    ? fs.readFileSync(paths.memoryIndexMd, "utf8")
    : "";
  const indexBytes = Buffer.byteLength(indexContent, "utf8");
  const indexStat = fs.existsSync(paths.memoryIndexMd) ? fs.statSync(paths.memoryIndexMd) : null;

  let level = "ok";
  if (indexBytes >= softLimitBytes) level = "over_limit";
  else if (indexBytes >= warnBytes) level = "almost_full";

  ensureDir(paths.memoryTopicsDir);
  const topics = fs
    .readdirSync(paths.memoryTopicsDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".md"))
    .map((d) => {
      const full = path.join(paths.memoryTopicsDir, d.name);
      const st = fs.statSync(full);
      const raw = fs.readFileSync(full, "utf8");
      const firstLine =
        raw
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0) || "";
      return {
        filename: d.name,
        bytes: st.size,
        updatedAt: st.mtime.toISOString(),
        preview: firstLine.slice(0, 120)
      };
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  return {
    index: {
      path: paths.memoryIndexMd,
      bytes: indexBytes,
      warnBytes,
      softLimitBytes,
      level,
      updatedAt: indexStat ? indexStat.mtime.toISOString() : null,
      content: indexContent
    },
    topics
  };
}

export function readMemory(defaultDir, topicName = null) {
  const paths = getProjectHubPaths(defaultDir);
  if (!topicName || topicName === "MEMORY.md") {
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

  let filePath = paths.memoryIndexMd;
  let filename = "MEMORY.md";
  if (target === "topic" || (topicName && topicName !== "MEMORY.md")) {
    filename = sanitizeTopicFilename(topicName);
    filePath = path.join(paths.memoryTopicsDir, filename);
  }

  let nextContent = String(content ?? "");
  if (mode === "append" && fs.existsSync(filePath)) {
    const prev = fs.readFileSync(filePath, "utf8");
    const sep = prev.endsWith("\n") ? "\n" : "\n\n";
    nextContent = prev + sep + nextContent;
  }

  writeFileAtomic(filePath, nextContent);
  const bytes = Buffer.byteLength(nextContent, "utf8");
  const status = getMemoryStatus(defaultDir);

  return {
    target: filename === "MEMORY.md" ? "index" : "topic",
    filename,
    path: filePath,
    bytes,
    indexLevel: status.index.level,
    indexBytes: status.index.bytes,
    warnBytes: status.index.warnBytes,
    softLimitBytes: status.index.softLimitBytes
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
