import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ensureDir, getProjectHubPaths, isPathWithin, normalizePathWin } from "./paths.mjs";

let cachedGitExe = null;
const gitRepoCache = new Map();
const GIT_REPO_CACHE_TTL_MS = 10_000;

function resolveGitExe() {
  if (cachedGitExe) return cachedGitExe;
  const direct = spawnSync("git", ["--version"], {
    encoding: "utf8",
    timeout: 3000,
    windowsHide: true
  });
  if (direct.status === 0 && !direct.error) {
    cachedGitExe = "git";
    return cachedGitExe;
  }

  if (process.platform === "win32") {
    const candidates = [
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "cmd", "git.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Git", "cmd", "git.exe")
    ];
    // Also probe WinGet MinGit installations cleanly
    const wingetRoot = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Packages");
    if (wingetRoot && fs.existsSync(wingetRoot)) {
      try {
        for (const ent of fs.readdirSync(wingetRoot, { withFileTypes: true })) {
          if (ent.isDirectory() && /^Git\.(?:MinGit|Git)/i.test(ent.name)) {
            candidates.push(path.join(wingetRoot, ent.name, "cmd", "git.exe"));
          }
        }
      } catch {}
    }
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        cachedGitExe = c;
        return cachedGitExe;
      }
    }
  }
  return "git";
}

function runGit(cwd, args, { timeoutMs = 20_000 } = {}) {
  const gitExe = resolveGitExe();
  const res = spawnSync(gitExe, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true
  });
  return {
    ok: res.status === 0 && !res.error,
    status: typeof res.status === "number" ? res.status : 1,
    stdout: String(res.stdout || "").trim(),
    stderr: String(res.stderr || "").trim(),
    error: res.error ? res.error.message : ""
  };
}

export function isGitRepo(dir, { bypassCache = false } = {}) {
  if (!dir || !fs.existsSync(dir)) return false;
  const key = normalizePathWin(dir);
  if (!bypassCache) {
    const cached = gitRepoCache.get(key);
    if (cached && Date.now() - cached.ts < GIT_REPO_CACHE_TTL_MS) {
      return cached.val;
    }
  }
  const res = runGit(dir, ["rev-parse", "--is-inside-work-tree"], { timeoutMs: 3500 });
  const val = Boolean(res.ok && res.stdout === "true");
  if (gitRepoCache.size > 64) gitRepoCache.clear();
  gitRepoCache.set(key, { ts: Date.now(), val });
  return val;
}

function sanitizeWorktreeSlug(title, threadId) {
  const raw = String(title || "").trim();
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const tid = String(threadId || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "")
    .slice(-8);
  if (ascii && tid) return `${ascii}-${tid}`;
  if (ascii) return ascii;
  if (tid) return `thread-${tid}`;
  return `thread-${Date.now().toString(36)}`;
}

function sanitizeBranchName(rawName) {
  const cleaned = String(rawName || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\s+/g, "-")
    .replace(/[~^:?*[\]@{}\x00-\x1f\x7f]+/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/\/+/g, "/")
    .replace(/^[-/.]+|[-/.]+$/g, "")
    .replace(/\.lock$/i, "");
  return cleaned.slice(0, 96);
}

function branchExists(repoDir, branchName) {
  const r = runGit(repoDir, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`], { timeoutMs: 5000 });
  return r.ok;
}

export function getWorktreesRoot(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  return path.join(paths.hubDir, "worktrees");
}

export function createThreadWorktree(defaultDir, { threadId = "", title = "", branchName = "" } = {}) {
  if (!isGitRepo(defaultDir, { bypassCache: true })) {
    throw new Error("当前项目目录不是有效的 Git 仓库，无法创建 Git Worktree 隔离分支。");
  }
  const headCheck = runGit(defaultDir, ["rev-parse", "--verify", "HEAD"], { timeoutMs: 5000 });
  if (!headCheck.ok) {
    throw new Error("当前 Git 仓库尚未有任何提交（HEAD 不存在），请先创建初始 commit 后再启用 Git Worktree 隔离。");
  }
  const baseBranchRes = runGit(defaultDir, ["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 5000 });
  const baseBranch = baseBranchRes.ok && baseBranchRes.stdout ? baseBranchRes.stdout : "HEAD";

  const worktreesRoot = ensureDir(getWorktreesRoot(defaultDir));
  const baseSlug = sanitizeWorktreeSlug(title, threadId);
  let slug = baseSlug;
  let worktreePath = path.join(worktreesRoot, slug);
  let suffix = 2;
  while (fs.existsSync(worktreePath)) {
    slug = `${baseSlug}-${suffix}`;
    worktreePath = path.join(worktreesRoot, slug);
    suffix++;
  }
  if (!isPathWithin(worktreePath, worktreesRoot)) {
    throw new Error("Worktree 目标路径非法。");
  }

  let branch = "";
  if (branchName && String(branchName).trim()) {
    branch = sanitizeBranchName(branchName);
    if (!branch) {
      throw new Error(`无效的分支名称：${branchName}`);
    }
    if (branchExists(defaultDir, branch)) {
      throw new Error(`Git 分支「${branch}」已存在，请更换其他分支名称。`);
    }
  } else {
    branch = `hub/${slug}`;
    let bSuffix = 2;
    while (branchExists(defaultDir, branch)) {
      branch = `hub/${slug}-${bSuffix}`;
      bSuffix++;
    }
  }

  const addRes = runGit(defaultDir, ["worktree", "add", "-b", branch, worktreePath, "HEAD"], { timeoutMs: 30_000 });
  if (!addRes.ok) {
    throw new Error(`创建 Git Worktree 失败：${addRes.stderr || addRes.stdout || addRes.error}`);
  }

  return {
    worktreePath,
    branch,
    baseBranch,
    slug
  };
}

export function getWorktreeStatusAndDiff(defaultDir, worktreePath, branch = "") {
  const exists = Boolean(worktreePath && fs.existsSync(worktreePath));
  if (!exists) {
    return {
      exists: false,
      branch: branch || "",
      baseBranch: "",
      worktreePath: worktreePath || "",
      clean: true,
      dirtyCount: 0,
      aheadCount: 0,
      statusLines: [],
      diffStat: "",
      diff: "",
      truncated: false
    };
  }

  const baseRes = runGit(defaultDir, ["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 5000 });
  const baseBranch = baseRes.ok && baseRes.stdout && baseRes.stdout !== "HEAD" ? baseRes.stdout : "";

  const stRes = runGit(worktreePath, ["status", "--short"], { timeoutMs: 10_000 });
  const statusLines = stRes.ok && stRes.stdout ? stRes.stdout.split(/\r?\n/).filter(Boolean) : [];

  let aheadCount = 0;
  if (baseBranch && branch) {
    const revRes = runGit(defaultDir, ["rev-list", "--count", `${baseBranch}..${branch}`], { timeoutMs: 5000 });
    if (revRes.ok) aheadCount = Number.parseInt(revRes.stdout, 10) || 0;
  }

  const statParts = [];
  const diffParts = [];

  if (baseBranch && aheadCount > 0) {
    const cStat = runGit(worktreePath, ["diff", "--stat", `${baseBranch}...HEAD`], { timeoutMs: 12_000 });
    if (cStat.ok && cStat.stdout) statParts.push(`[已提交相对 ${baseBranch} (+${aheadCount})]\n${cStat.stdout}`);
    const cDiff = runGit(worktreePath, ["diff", `${baseBranch}...HEAD`], { timeoutMs: 15_000 });
    if (cDiff.ok && cDiff.stdout) diffParts.push(`# === Committed diff (${baseBranch}...${branch || "HEAD"}) ===\n${cDiff.stdout}`);
  }

  if (statusLines.length > 0) {
    const wStat = runGit(worktreePath, ["diff", "--stat", "HEAD"], { timeoutMs: 10_000 });
    if (wStat.ok && wStat.stdout) statParts.push(`[未提交工作区变更]\n${wStat.stdout}`);
    const wDiff = runGit(worktreePath, ["diff", "HEAD"], { timeoutMs: 15_000 });
    if (wDiff.ok && wDiff.stdout) diffParts.push(`# === Working tree diff (HEAD) ===\n${wDiff.stdout}`);
    const untracked = statusLines.filter((l) => l.startsWith("?? "));
    if (untracked.length > 0) {
      statParts.push(`[未跟踪新文件]\n${untracked.join("\n")}`);
      diffParts.push(`# === Untracked files ===\n${untracked.join("\n")}`);
    }
  }

  const fullDiff = diffParts.join("\n\n").trim();
  const MAX_DIFF_CHARS = 120_000;
  const truncated = fullDiff.length > MAX_DIFF_CHARS;
  const diff = truncated ? `${fullDiff.slice(0, MAX_DIFF_CHARS)}\n\n…(Diff 超过 120KB 已截断)…` : fullDiff;

  return {
    exists: true,
    branch: branch || "",
    baseBranch,
    worktreePath,
    clean: statusLines.length === 0,
    dirtyCount: statusLines.length,
    aheadCount,
    statusLines,
    diffStat: statParts.join("\n\n").trim(),
    diff,
    truncated
  };
}

function listNonHubDirtyLines(repoDir) {
  const st = runGit(repoDir, ["status", "--porcelain"], { timeoutMs: 8000 });
  if (!st.ok || !st.stdout) return [];
  return st.stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .filter((line) => {
      const filePart = line.slice(3).trim().replace(/^"|"$/g, "");
      return !(filePart === ".project-hub" || filePart.startsWith(".project-hub/"));
    });
}

export function mergeThreadWorktree(defaultDir, { worktreePath = "", branch = "", removeAfter = false } = {}) {
  if (!isGitRepo(defaultDir, { bypassCache: true })) {
    throw new Error("当前项目目录不是有效的 Git 仓库。");
  }
  if (!branch || !String(branch).trim()) {
    throw new Error("缺少 Worktree 分支名称，无法合并。");
  }
  if (!branchExists(defaultDir, branch)) {
    throw new Error(`未找到 Git 分支「${branch}」，可能已被删除。`);
  }

  // Ensure worktree has no uncommitted changes so nothing is silently lost
  if (worktreePath && fs.existsSync(worktreePath)) {
    const wtDirty = listNonHubDirtyLines(worktreePath);
    if (wtDirty.length > 0) {
      throw new Error(
        `Worktree 分支「${branch}」尚有 ${wtDirty.length} 项未提交改动，请先在该讨论串中完成 git commit 后再合并。`
      );
    }
  }

  // Ensure main repo working tree is clean (ignoring .project-hub/)
  const mainDirty = listNonHubDirtyLines(defaultDir);
  if (mainDirty.length > 0) {
    throw new Error(
      `主工作区存在 ${mainDirty.length} 项未提交改动，为防止冲突已拦截合并；请先提交或暂存主工作区变更。`
    );
  }

  const baseRes = runGit(defaultDir, ["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 5000 });
  const baseBranch = baseRes.ok && baseRes.stdout ? baseRes.stdout : "HEAD";
  if (baseBranch === branch) {
    throw new Error(`主目录当前正处于分支「${branch}」上，无需自我合并。`);
  }

  const mergeRes = runGit(defaultDir, ["merge", "--no-edit", branch], { timeoutMs: 30_000 });
  if (!mergeRes.ok) {
    // Roll back failed conflict cleanly so main repo never stays broken
    runGit(defaultDir, ["merge", "--abort"], { timeoutMs: 10_000 });
    throw new Error(
      `合并分支「${branch}」至「${baseBranch}」发生冲突（已自动中止合并，主目录保持干净）：\n${mergeRes.stderr || mergeRes.stdout || mergeRes.error}`
    );
  }

  let removed = false;
  if (removeAfter) {
    removeThreadWorktree(defaultDir, { worktreePath, branch });
    removed = true;
  }

  return {
    merged: true,
    branch,
    baseBranch,
    removed,
    output: mergeRes.stdout || `Successfully merged ${branch} into ${baseBranch}`
  };
}

export function removeThreadWorktree(defaultDir, { worktreePath = "", branch = "", force = true } = {}) {
  if (!isGitRepo(defaultDir, { bypassCache: true })) {
    throw new Error("当前项目目录不是有效的 Git 仓库。");
  }
  const worktreesRoot = getWorktreesRoot(defaultDir);
  if (worktreePath) {
    const resolvedWt = path.resolve(worktreePath);
    if (!isPathWithin(resolvedWt, worktreesRoot)) {
      throw new Error("安全拦截：仅允许清理 .project-hub/worktrees/ 目录下的 Worktree。");
    }
    if (fs.existsSync(resolvedWt)) {
      const rmRes = runGit(
        defaultDir,
        force ? ["worktree", "remove", "--force", resolvedWt] : ["worktree", "remove", resolvedWt],
        { timeoutMs: 20_000 }
      );
      if (!rmRes.ok && fs.existsSync(resolvedWt)) {
        try {
          fs.rmSync(resolvedWt, { recursive: true, force: true });
        } catch (err) {
          throw new Error(`移除 Worktree 目录失败：${rmRes.stderr || err.message}`);
        }
      }
    }
    runGit(defaultDir, ["worktree", "prune"], { timeoutMs: 10_000 });
  }

  if (branch && branchExists(defaultDir, branch)) {
    const baseRes = runGit(defaultDir, ["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 5000 });
    if (baseRes.stdout !== branch) {
      const delRes = runGit(defaultDir, ["branch", "-d", branch], { timeoutMs: 8000 });
      if (!delRes.ok && force) {
        runGit(defaultDir, ["branch", "-D", branch], { timeoutMs: 8000 });
      }
    }
  }

  return {
    removed: true,
    worktreePath: worktreePath || "",
    branch: branch || ""
  };
}
