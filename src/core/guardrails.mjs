import path from "node:path";
import { spawnSync } from "node:child_process";
import { isPathWithin, normalizePathWin, resolveRealpathOrNearest } from "./paths.mjs";

export const DEFAULT_GUARDRAILS = Object.freeze({
  enforceScopeLock: true,
  confirmDangerousCommands: false,
  blockedPaths: []
});

export const DEFAULT_QUALITY_GATE = Object.freeze({
  enabled: false,
  command: "",
  timeoutSec: 60,
  maxRetries: 2
});

export const ASK_OR_NOTIFY_TOOL_RE = /(?:^|[:/]|__)(?:ask_question|ask_user_question|notify_user)$/i;
export const FILE_MUTATION_TOOL_RE =
  /(?:^|[:/]|__)(?:edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content|delete_file)$/i;
export const RUN_COMMAND_TOOL_RE = /(?:^|[:/]|__)(?:run_command|run_terminal_command)$/i;

const DANGEROUS_COMMAND_RULES = [
  {
    label: "递归强制删除 (rm -rf)",
    re: /(?:^|[\s;&|`(])rm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\b[^\n;|&]*--force|--force\b[^\n;|&]*--recursive)(?=\s|$)/i
  },
  {
    label: "Git 强制推送 (git push --force)",
    re: /\bgit\s+push\b[^\n;|&]*(?:--force(?:-with-lease)?|\s-f(?=\s|$))/i
  },
  {
    label: "Git 硬重置 (git reset --hard)",
    re: /\bgit\s+reset\b[^\n;|&]*--hard\b/i
  },
  {
    label: "Git 强制清理未跟踪文件 (git clean -f)",
    re: /\bgit\s+clean\b[^\n;|&]*-[a-zA-Z]*f/i
  },
  {
    label: "PowerShell 递归强删 (Remove-Item -Recurse -Force)",
    re: /\bRemove-Item\b[^\n;|&]*(?:-Recurse[^\n;|&]*-Force|-Force[^\n;|&]*-Recurse)/i
  },
  {
    label: "Windows 静默递归删除 (del /s /q)",
    re: /(?:^|[\s;&|(])(?:del|erase)\b[^\n;|&]*(?:\/s[^\n;|&]*\/q|\/q[^\n;|&]*\/s)/i
  },
  {
    label: "Windows 静默删除目录 (rmdir /s /q)",
    re: /(?:^|[\s;&|(])(?:rd|rmdir)\b[^\n;|&]*(?:\/s[^\n;|&]*\/q|\/q[^\n;|&]*\/s)/i
  },
  {
    label: "数据库删表/删库 (DROP TABLE/DATABASE)",
    re: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i
  },
  {
    label: "清空数据表 (TRUNCATE TABLE)",
    re: /\bTRUNCATE\s+TABLE\b/i
  },
  {
    label: "底层磁盘写入/格式化 (dd/mkfs/format)",
    re: /(?:^|[\s;&|(])(?:mkfs(?:\.[a-z0-9]+)?\b|dd\s+if=|format\s+[a-zA-Z]:)/i
  },
  {
    label: "递归开放全部权限 (chmod -R 777)",
    re: /\bchmod\s+-R\s+777\b/i
  }
];

export function normalizeGuardrails(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  let blockedPaths = [];
  if (Array.isArray(src.blockedPaths)) {
    blockedPaths = src.blockedPaths
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .slice(0, 40)
      .map((s) => s.slice(0, 260));
  } else if (typeof src.blockedPaths === "string") {
    blockedPaths = src.blockedPaths
      .split(/[,;\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 40)
      .map((s) => s.slice(0, 260));
  }
  return {
    enforceScopeLock: src.enforceScopeLock !== false,
    confirmDangerousCommands: Boolean(src.confirmDangerousCommands),
    blockedPaths
  };
}

export function normalizeQualityGate(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rawTimeout = Number(src.timeoutSec);
  // Cap <= 75s so Stop hook (90s timeout in hooks.json) always has headroom to update SQLite & wake Coordinator
  const timeoutSec = Number.isFinite(rawTimeout) ? Math.max(5, Math.min(75, Math.round(rawTimeout))) : 60;
  const rawRetries = Number(src.maxRetries);
  const maxRetries = Number.isFinite(rawRetries) ? Math.max(1, Math.min(5, Math.round(rawRetries))) : 2;
  return {
    enabled: Boolean(src.enabled),
    command: String(src.command || "").trim().slice(0, 500),
    timeoutSec,
    maxRetries
  };
}

export function isAskOrNotifyTool(toolName) {
  const name = String(toolName || "").trim();
  if (!name || /hub_notify_user/i.test(name)) return false;
  return ASK_OR_NOTIFY_TOOL_RE.test(name);
}

export function isFileMutationTool(toolName) {
  const name = String(toolName || "").trim();
  return Boolean(name && FILE_MUTATION_TOOL_RE.test(name));
}

export function isRunCommandTool(toolName) {
  const name = String(toolName || "").trim();
  return Boolean(name && RUN_COMMAND_TOOL_RE.test(name));
}

export function extractTargetFilePath(toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return "";
  const candidates = [
    toolArgs.Path,
    toolArgs.path,
    toolArgs.TargetFile,
    toolArgs.file_path,
    toolArgs.AbsolutePath,
    toolArgs.target_file,
    toolArgs.filePath
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

export function extractCommandString(toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return "";
  const candidates = [toolArgs.CommandLine, toolArgs.command, toolArgs.cmd, toolArgs.command_line];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

function globToRegExp(globPattern, caseInsensitive) {
  let out = "^";
  let i = 0;
  while (i < globPattern.length) {
    const ch = globPattern[i];
    if (ch === "*") {
      if (globPattern[i + 1] === "*") {
        if (globPattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i += 1;
      continue;
    }
    if (/[\\^$.|+()[\]{}]/.test(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
    i += 1;
  }
  out += "$";
  return new RegExp(out, caseInsensitive ? "i" : "");
}

function isAbsoluteAnyPlatform(p) {
  return path.isAbsolute(p) || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

function matchesPathPatternSingle(targetAbs, patTrim, resolvedBase, { matchBasenameSegment = false } = {}) {
  const normTargetAbs = normalizePathWin(targetAbs);
  const caseInsensitive = process.platform === "win32";

  const withinBase = isPathWithin(targetAbs, resolvedBase);
  const rawRel = withinBase ? path.relative(resolvedBase, targetAbs).replace(/\\/g, "/") : "";
  const normRel = caseInsensitive ? rawRel.toLowerCase() : rawRel;
  const baseName = caseInsensitive ? path.basename(targetAbs).toLowerCase() : path.basename(targetAbs);

  let pat = patTrim.replace(/\\/g, "/");
  if (pat.startsWith("./")) pat = pat.slice(2);
  if (pat.length > 1 && !/^[a-zA-Z]:\/$/.test(pat)) pat = pat.replace(/\/+$/, "");

  const hasGlob = /[*?]/.test(pat);

  // Subtree shorthand like "src/core/*" or "src/core/**" -> treat as directory prefix match
  if (hasGlob && /\/\*\*?$/.test(pat) && !/[*?]/.test(pat.replace(/\/\*\*?$/, ""))) {
    const dirPart = pat.replace(/\/\*\*?$/, "");
    const patAbs = isAbsoluteAnyPlatform(dirPart) ? path.resolve(dirPart) : path.resolve(resolvedBase, dirPart);
    return isPathWithin(targetAbs, patAbs);
  }

  if (hasGlob) {
    const patTest = caseInsensitive ? pat.toLowerCase() : pat;
    const re = globToRegExp(patTest, caseInsensitive);
    if (isAbsoluteAnyPlatform(pat)) {
      return re.test(normTargetAbs);
    }
    if (!pat.includes("/")) {
      if (re.test(baseName)) return true;
      if (withinBase && re.test(normRel)) return true;
      return false;
    }
    if (withinBase && re.test(normRel)) return true;
    const absGlob = normalizePathWin(path.resolve(resolvedBase, ".")) + "/" + patTest;
    return globToRegExp(absGlob, caseInsensitive).test(normTargetAbs);
  }

  // Exact file or directory prefix match
  const patAbs = isAbsoluteAnyPlatform(pat) ? path.resolve(pat) : path.resolve(resolvedBase, pat);
  if (isPathWithin(targetAbs, patAbs)) return true;

  // For blockedPaths, bare filenames like ".env" or "secrets" also match nested segments
  if (matchBasenameSegment && !pat.includes("/")) {
    const patLow = caseInsensitive ? pat.toLowerCase() : pat;
    if (baseName === patLow) return true;
    if (withinBase && normRel.split("/").includes(patLow)) return true;
  }

  return false;
}

export function matchesPathPattern(
  targetPath,
  rawPattern,
  baseDir,
  { matchBasenameSegment = false, symlinkMode = "both" } = {}
) {
  const patTrim = String(rawPattern || "").trim();
  const targetTrim = String(targetPath || "").trim();
  if (!patTrim || !targetTrim) return false;

  const resolvedBase = baseDir ? path.resolve(baseDir) : process.cwd();
  const targetAbs = isAbsoluteAnyPlatform(targetTrim)
    ? path.resolve(targetTrim)
    : path.resolve(resolvedBase, targetTrim);
  const lexHit = matchesPathPatternSingle(targetAbs, patTrim, resolvedBase, { matchBasenameSegment });

  const realTarget = resolveRealpathOrNearest(targetAbs);
  const realBase = resolveRealpathOrNearest(resolvedBase);
  const sameReal = normalizePathWin(realTarget) === normalizePathWin(targetAbs) && normalizePathWin(realBase) === normalizePathWin(resolvedBase);
  if (sameReal) return lexHit;

  const realHit = matchesPathPatternSingle(realTarget, patTrim, realBase, { matchBasenameSegment });
  // For deny-lists (blockedPaths): "either" blocks symlinks pointing into OR named as blocked files.
  // For allow-lists (scopePaths): "both" prevents a symlink inside scope from escaping outside scope.
  return symlinkMode === "either" ? lexHit || realHit : lexHit && realHit;
}

export function detectDangerousCommand(commandStr) {
  const cmd = String(commandStr || "").trim();
  if (!cmd) return { dangerous: false };
  for (const rule of DANGEROUS_COMMAND_RULES) {
    if (rule.re.test(cmd)) {
      return { dangerous: true, label: rule.label };
    }
  }
  return { dangerous: false };
}

export function evaluateThreadPreToolGuardrails({
  project,
  thread,
  allThreads = [],
  toolName,
  toolArgs = {}
}) {
  const guardrails = normalizeGuardrails(project?.guardrails);
  const baseDir = thread?.workDir || project?.defaultDir || "";

  if (isFileMutationTool(toolName)) {
    const targetPath = extractTargetFilePath(toolArgs);
    if (!targetPath) return { decision: "allow" };

    // 1. Project-level blockedPaths check (deny if either lexical path or symlink realpath matches!)
    for (const bp of guardrails.blockedPaths) {
      if (
        matchesPathPattern(targetPath, bp, project?.defaultDir || baseDir, {
          matchBasenameSegment: true,
          symlinkMode: "either"
        })
      ) {
        return {
          decision: "deny",
          code: "blocked_path",
          targetPath,
          matchedPattern: bp,
          reason: `[Project Hub 路径保护锁] 目标文件「${targetPath}」命中项目禁止改动路径「${bp}」，已拦截本次修改。`
        };
      }
      if (baseDir && baseDir !== project?.defaultDir) {
        if (
          matchesPathPattern(targetPath, bp, baseDir, {
            matchBasenameSegment: true,
            symlinkMode: "either"
          })
        ) {
          return {
            decision: "deny",
            code: "blocked_path",
            targetPath,
            matchedPattern: bp,
            reason: `[Project Hub 路径保护锁] 目标文件「${targetPath}」命中项目禁止改动路径「${bp}」，已拦截本次修改。`
          };
        }
      }
    }

    // 2. Own thread scopePaths lock (requires both lexical path & symlink realpath inside scope)
    const ownScopes = Array.isArray(thread?.scopePaths)
      ? thread.scopePaths.map((s) => String(s || "").trim()).filter(Boolean)
      : [];
    const ownMatched =
      ownScopes.length > 0 && ownScopes.some((sp) => matchesPathPattern(targetPath, sp, baseDir, { symlinkMode: "both" }));

    if (guardrails.enforceScopeLock && ownScopes.length > 0 && !ownMatched) {
      return {
        decision: "deny",
        code: "scope_lock",
        targetPath,
        reason: `[Project Hub scopePaths 防冲突锁] 该讨论串仅限修改范围：${ownScopes.join(", ")}（当前尝试修改：${targetPath}）。如需修改范围外文件，请附 [HUB_WAITING: 说明原因与目标文件] 交由协调者协调。`
      };
    }

    // 3. Cross-thread collision check against other actively working threads sharing the same workspace dir
    // (Skip when threads live in separate Git worktree workDirs, since they are physically isolated on disk!)
    if (guardrails.enforceScopeLock && !ownMatched) {
      const normSelfBase = baseDir ? normalizePathWin(baseDir) : "";
      for (const other of allThreads) {
        if (!other || other.id === thread?.id || other.status !== "working") continue;
        const otherScopes = Array.isArray(other.scopePaths)
          ? other.scopePaths.map((s) => String(s || "").trim()).filter(Boolean)
          : [];
        if (otherScopes.length === 0) continue;
        const otherBase = other.workDir || project?.defaultDir || "";
        const normOtherBase = otherBase ? normalizePathWin(otherBase) : "";
        if (normSelfBase && normOtherBase && normSelfBase !== normOtherBase) continue;
        if (otherScopes.some((sp) => matchesPathPattern(targetPath, sp, otherBase, { symlinkMode: "either" }))) {
          return {
            decision: "deny",
            code: "cross_thread_collision",
            targetPath,
            conflictThreadId: other.id,
            conflictThreadTitle: other.title,
            reason: `[Project Hub 并行防冲突锁] 目标文件「${targetPath}」正由运行中的讨论串「${other.title}」(${other.id}) 的 scopePaths (${otherScopes.join(", ")}) 独占锁定。请勿跨串修改，如需协同请附 [HUB_WAITING: ...] 交由协调者协调。`
          };
        }
      }
    }

    return { decision: "allow" };
  }

  if (isRunCommandTool(toolName) && guardrails.confirmDangerousCommands) {
    const cmd = extractCommandString(toolArgs);
    const hit = detectDangerousCommand(cmd);
    if (hit.dangerous) {
      const preview = cmd.length > 140 ? `${cmd.slice(0, 140)}…` : cmd;
      return {
        decision: "force_ask",
        code: "dangerous_command",
        command: cmd,
        label: hit.label,
        reason: `[Project Hub 安全护栏] 检测到高危命令（${hit.label}）：\`${preview}\`。请确认是否允许执行。`
      };
    }
  }

  return { decision: "allow" };
}

export function runQualityGateCommand(command, cwd, timeoutSec = 60) {
  const cmd = String(command || "").trim();
  const safeTimeoutSec = Math.max(5, Math.min(75, Number(timeoutSec) || 60));
  const startedAt = Date.now();
  const res = spawnSync(cmd, {
    cwd: cwd || process.cwd(),
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: safeTimeoutSec * 1000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      CI: "true",
      FORCE_COLOR: "0"
    }
  });

  const durationMs = Date.now() - startedAt;
  const timedOut = Boolean(res.error && res.error.code === "ETIMEDOUT");
  const combinedParts = [];
  if (res.stdout && res.stdout.trim()) combinedParts.push(res.stdout.trim());
  if (res.stderr && res.stderr.trim()) combinedParts.push(res.stderr.trim());
  if (timedOut) combinedParts.push(`[TIMEOUT] 命令执行超过 ${safeTimeoutSec}s 已强制中止`);
  else if (res.error) combinedParts.push(`[SPAWN ERROR] ${res.error.message}`);

  const fullOutput = combinedParts.join("\n").trim();
  const MAX_OUT = 2400;
  const output =
    fullOutput.length > MAX_OUT
      ? `…(前略 ${fullOutput.length - MAX_OUT} 字符)…\n${fullOutput.slice(-MAX_OUT)}`
      : fullOutput;

  const passed = res.status === 0 && !res.error;
  return {
    passed,
    exitCode: typeof res.status === "number" ? res.status : 1,
    timedOut,
    output,
    durationMs
  };
}
