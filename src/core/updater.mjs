import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonSafe, resolveGlobalDataDir, writeJsonAtomic } from "./paths.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Supports both src/core/updater.mjs (../../) and bundled dist/server.mjs (../)
const DEFAULT_PLUGIN_ROOT = fs.existsSync(path.join(__dirname, "app.html"))
  ? path.resolve(__dirname, "..")
  : path.resolve(__dirname, "..", "..");

const DEFAULT_GITHUB_REPO = "TheMGVA/antigravity-project-hub";
const AUTO_CHECK_TTL_MS = 15 * 60 * 1000;
const MANUAL_CHECK_COOLDOWN_MS = 8_000;
const HTTP_TIMEOUT_MS = 7_000;
const DOWNLOAD_TIMEOUT_MS = 45_000;

const PRESERVED_TOP_NAMES = new Set([".git", ".github", "node_modules", "release", ".DS_Store"]);

let updateMemo = {
  checkedAtMs: 0,
  lastManualForceMs: 0,
  latestVersion: "",
  releaseUrl: "",
  releaseNotes: "",
  downloadUrl: "",
  error: null
};

let activeUpdatePromise = null;
let lastUpdateResult = null;
let autoAttemptedVersion = "";
let hotRestartCallback = null;

export function registerHotRestartHandler(fn) {
  hotRestartCallback = typeof fn === "function" ? fn : null;
}

export function getTargetRepo() {
  const envRepo = String(process.env.PROJECT_HUB_REPO || "").trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(envRepo)) return envRepo;
  return DEFAULT_GITHUB_REPO;
}

export function resolvePluginRoot(overrideRoot) {
  if (overrideRoot) return path.resolve(overrideRoot);
  return DEFAULT_PLUGIN_ROOT;
}

export function getInstalledPluginVersion(rootDir = DEFAULT_PLUGIN_ROOT) {
  try {
    const mf = path.join(rootDir, "plugin.json");
    if (!fs.existsSync(mf)) return "0.0.0";
    const parsed = JSON.parse(fs.readFileSync(mf, "utf8"));
    return String(parsed?.version || "0.0.0").trim() || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function parseSemverTuple(raw) {
  const clean = String(raw || "").trim().replace(/^v/i, "").split(/[-+]/)[0];
  const parts = clean.split(".");
  if (parts.length < 2 || parts.length > 4) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  while (nums.length < 3) nums.push(0);
  return nums;
}

export function compareSemver(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return 0;
  for (let i = 0; i < 3; i++) {
    if (ta[i] !== tb[i]) return ta[i] > tb[i] ? 1 : -1;
  }
  return 0;
}

export function loadUpdaterPrefs(globalDataDir) {
  const dir = resolveGlobalDataDir(globalDataDir);
  const raw = readJsonSafe(path.join(dir, "updater-prefs.json"), null);
  return {
    autoInstallUpdates: raw?.autoInstallUpdates === true
  };
}

export function saveUpdaterPrefs(patch, globalDataDir) {
  const dir = resolveGlobalDataDir(globalDataDir);
  const next = { ...loadUpdaterPrefs(dir), ...patch };
  writeJsonAtomic(path.join(dir, "updater-prefs.json"), next);
  return next;
}

export function readPersistedUpdateStatus(globalDataDir, rootDir = DEFAULT_PLUGIN_ROOT) {
  const dir = resolveGlobalDataDir(globalDataDir);
  const prefs = loadUpdaterPrefs(dir);
  const saved = readJsonSafe(path.join(dir, "update-status.json"), null);
  const currentVersion = getInstalledPluginVersion(rootDir);
  const latestVersion = saved?.latestVersion || updateMemo.latestVersion || currentVersion;
  const hasUpdate = Boolean(
    parseSemverTuple(latestVersion) && compareSemver(latestVersion, currentVersion) > 0
  );
  const repo = getTargetRepo();
  return {
    currentVersion,
    latestVersion,
    hasUpdate,
    updating: Boolean(activeUpdatePromise || saved?.updating),
    checkedAtMs: saved?.checkedAtMs || updateMemo.checkedAtMs || 0,
    releaseUrl: saved?.releaseUrl || updateMemo.releaseUrl || `https://github.com/${repo}/releases/latest`,
    releaseNotes: saved?.releaseNotes || updateMemo.releaseNotes || "",
    lastUpdateResult: saved?.lastUpdateResult || lastUpdateResult,
    error: saved?.error || updateMemo.error || null,
    autoInstallUpdates: prefs.autoInstallUpdates
  };
}

function persistUpdateStatus(snap, globalDataDir) {
  try {
    const dir = resolveGlobalDataDir(globalDataDir);
    writeJsonAtomic(path.join(dir, "update-status.json"), snap);
  } catch {}
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 30_000, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message || "").trim();
        reject(new Error(detail || err.message));
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "antigravity-project-hub-updater",
        ...headers
      },
      cache: "no-store",
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (fetchErr) {
    // Fallback honoring OS system proxy & native root CA store (critical behind Windows/macOS local proxies!)
    if (process.platform === "win32") {
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
        "$wc = New-Object System.Net.WebClient",
        "$wc.Encoding = [System.Text.Encoding]::UTF8",
        "$wc.Headers.Add('User-Agent', 'antigravity-project-hub-updater')",
        ...(headers.Accept ? [`$wc.Headers.Add('Accept', ${JSON.stringify(headers.Accept)})`] : []),
        `$wc.DownloadString(${JSON.stringify(url)})`
      ].join("; ");
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        { timeout: Math.max(timeoutMs + 3000, 12000) }
      );
      return JSON.parse(stdout);
    }
    try {
      const curlArgs = ["-fsSL", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", "antigravity-project-hub-updater"];
      if (headers.Accept) curlArgs.push("-H", `Accept: ${headers.Accept}`);
      curlArgs.push(url);
      const { stdout } = await execFileAsync("curl", curlArgs, { timeout: timeoutMs + 3000 });
      return JSON.parse(stdout);
    } catch {
      throw fetchErr;
    }
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBufferWithTimeout(url, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "antigravity-project-hub-updater" },
      redirect: "follow",
      cache: "no-store",
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  } catch (fetchErr) {
    const tmpFile = path.join(os.tmpdir(), `hub-dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.bin`);
    try {
      if (process.platform === "win32") {
        const ps = [
          "$ErrorActionPreference = 'Stop'",
          "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
          "$wc = New-Object System.Net.WebClient",
          "$wc.Headers.Add('User-Agent', 'antigravity-project-hub-updater')",
          `$wc.DownloadFile(${JSON.stringify(url)}, ${JSON.stringify(tmpFile)})`
        ].join("; ");
        await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", ps],
          { timeout: Math.max(timeoutMs + 5000, 45000) }
        );
      } else {
        await execFileAsync(
          "curl",
          ["-fsSL", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", "antigravity-project-hub-updater", "-o", tmpFile, url],
          { timeout: timeoutMs + 5000 }
        );
      }
      return fs.readFileSync(tmpFile);
    } catch {
      throw fetchErr;
    } finally {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    }
  } finally {
    clearTimeout(timer);
  }
}

export function getUpdateSnapshot(globalDataDir, rootDir = DEFAULT_PLUGIN_ROOT) {
  const repo = getTargetRepo();
  const currentVersion = getInstalledPluginVersion(rootDir);
  const latestVersion = updateMemo.latestVersion || currentVersion;
  const hasUpdate = Boolean(
    parseSemverTuple(latestVersion) && compareSemver(latestVersion, currentVersion) > 0
  );
  const prefs = loadUpdaterPrefs(globalDataDir);
  return {
    currentVersion,
    latestVersion,
    hasUpdate,
    updating: Boolean(activeUpdatePromise),
    checkedAtMs: updateMemo.checkedAtMs || 0,
    releaseUrl: updateMemo.releaseUrl || `https://github.com/${repo}/releases/latest`,
    releaseNotes: updateMemo.releaseNotes || "",
    lastUpdateResult,
    error: updateMemo.error || null,
    autoInstallUpdates: prefs.autoInstallUpdates
  };
}

export async function checkPluginUpdate({ force = false, globalDataDir, rootDir = DEFAULT_PLUGIN_ROOT } = {}) {
  const nowMs = Date.now();
  const currentVersion = getInstalledPluginVersion(rootDir);
  const repo = getTargetRepo();

  if (
    !force &&
    updateMemo.checkedAtMs > 0 &&
    nowMs - updateMemo.checkedAtMs < AUTO_CHECK_TTL_MS &&
    !updateMemo.error
  ) {
    const snap = getUpdateSnapshot(globalDataDir, rootDir);
    persistUpdateStatus(snap, globalDataDir);
    return snap;
  }

  if (
    force &&
    updateMemo.lastManualForceMs > 0 &&
    nowMs - updateMemo.lastManualForceMs < MANUAL_CHECK_COOLDOWN_MS &&
    updateMemo.checkedAtMs > 0 &&
    !updateMemo.error
  ) {
    return getUpdateSnapshot(globalDataDir, rootDir);
  }
  if (force) updateMemo.lastManualForceMs = nowMs;

  const rawManifestUrl = `https://raw.githubusercontent.com/${repo}/main/plugin.json?t=${nowMs}`;
  const releaseApiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const defaultReleasePage = `https://github.com/${repo}/releases/latest`;

  const [rawSettled, relSettled] = await Promise.allSettled([
    fetchJsonWithTimeout(rawManifestUrl),
    fetchJsonWithTimeout(releaseApiUrl, { Accept: "application/vnd.github+json" })
  ]);

  let bestVersion = "";
  let releaseUrl = defaultReleasePage;
  let releaseNotes = "";
  let downloadUrl = "";
  let lastErr = null;

  if (relSettled.status === "fulfilled" && relSettled.value) {
    const rel = relSettled.value;
    const tagVer = String(rel.tag_name || "").trim().replace(/^v/i, "");
    if (parseSemverTuple(tagVer)) {
      bestVersion = tagVer;
    }
    if (typeof rel.html_url === "string" && rel.html_url.startsWith("https://")) {
      releaseUrl = rel.html_url;
    }
    if (typeof rel.body === "string" && rel.body.trim()) {
      releaseNotes = rel.body.trim().slice(0, 500);
    }
    const zipAsset = (Array.isArray(rel.assets) ? rel.assets : []).find(
      (a) => typeof a?.browser_download_url === "string" && /\.zip$/i.test(a.name || "")
    );
    if (zipAsset?.browser_download_url) {
      downloadUrl = zipAsset.browser_download_url;
    }
  } else if (relSettled.status === "rejected") {
    lastErr = relSettled.reason?.message || "GitHub Release 查询失败";
  }

  if (rawSettled.status === "fulfilled" && rawSettled.value) {
    const rawVer = String(rawSettled.value?.version || "").trim();
    if (parseSemverTuple(rawVer)) {
      if (!bestVersion || compareSemver(rawVer, bestVersion) > 0) {
        bestVersion = rawVer;
      }
    }
  } else if (rawSettled.status === "rejected" && !bestVersion) {
    lastErr = rawSettled.reason?.message || lastErr || "无法连接 GitHub 检查更新";
  }

  if (bestVersion) {
    updateMemo = {
      checkedAtMs: nowMs,
      lastManualForceMs: updateMemo.lastManualForceMs,
      latestVersion: bestVersion,
      releaseUrl,
      releaseNotes,
      downloadUrl,
      error: null
    };
  } else {
    updateMemo = {
      ...updateMemo,
      checkedAtMs: nowMs,
      latestVersion: updateMemo.latestVersion || currentVersion,
      error: lastErr || "检查更新失败"
    };
  }

  const snap = getUpdateSnapshot(globalDataDir, rootDir);
  persistUpdateStatus(snap, globalDataDir);
  return snap;
}

function locateExtractedPluginRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, "plugin.json"))) {
    return extractDir;
  }
  const entries = fs
    .readdirSync(extractDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "__MACOSX");
  for (const sub of entries) {
    const candidate = path.join(extractDir, sub.name);
    if (fs.existsSync(path.join(candidate, "plugin.json"))) {
      return candidate;
    }
  }
  throw new Error("更新包内未找到 plugin.json");
}

async function extractZipCrossPlatform(zipPath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  if (process.platform === "win32") {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `[System.IO.Compression.ZipFile]::ExtractToDirectory(${JSON.stringify(zipPath)}, ${JSON.stringify(extractDir)})`
    ].join("; ");
    try {
      await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript]);
      return;
    } catch {
      await execFileAsync("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath ${JSON.stringify(zipPath)} -DestinationPath ${JSON.stringify(extractDir)} -Force`
      ]);
      return;
    }
  }

  try {
    await execFileAsync("unzip", ["-oq", zipPath, "-d", extractDir]);
  } catch {
    await execFileAsync("python3", ["-m", "zipfile", "-e", zipPath, extractDir]);
  }
}

async function validateExtractedCandidate(candidateRoot) {
  const manifestPath = path.join(candidateRoot, "plugin.json");
  if (!fs.existsSync(manifestPath)) throw new Error("更新包缺少 plugin.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest?.name !== "project-hub") {
    throw new Error(`插件标识不匹配 (${manifest?.name || "unknown"})`);
  }
  const nextVer = String(manifest?.version || "").trim();
  if (!parseSemverTuple(nextVer)) {
    throw new Error(`无效的目标版本号: ${nextVer}`);
  }

  const requiredFiles = [
    "mcp_config.json",
    "hooks.json",
    "dist/app.html",
    "dist/server.mjs",
    "sidecars/hub-daemon/sidecar.json",
    "sidecars/hub-daemon/entry.mjs",
    "src/hooks/handler.mjs",
    "src/sidecar/daemon.mjs"
  ];
  for (const rel of requiredFiles) {
    if (!fs.existsSync(path.join(candidateRoot, ...rel.split("/")))) {
      throw new Error(`更新包缺少关键文件: ${rel}`);
    }
  }

  // Syntax-verify critical JS entrypoints before touching installed plugin!
  for (const relJs of ["dist/server.mjs", "src/hooks/handler.mjs", "src/sidecar/daemon.mjs"]) {
    await execFileAsync(process.execPath, ["--check", path.join(candidateRoot, ...relJs.split("/"))]);
  }

  return nextVer;
}

function collectRelativeFiles(rootDir, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!prefix && PRESERVED_TOP_NAMES.has(entry.name)) continue;
    if (entry.name === ".DS_Store") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(abs, rel));
    } else {
      out.push(rel);
    }
  }
  return out;
}

function copyPluginTree(srcRoot, dstRoot) {
  for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (PRESERVED_TOP_NAMES.has(entry.name)) continue;
    const srcPath = path.join(srcRoot, entry.name);
    const dstPath = path.join(dstRoot, entry.name);
    fs.cpSync(srcPath, dstPath, { recursive: true, force: true });
  }
}

function stampSidecarRev(targetRoot) {
  try {
    const scPath = path.join(targetRoot, "sidecars", "hub-daemon", "sidecar.json");
    if (!fs.existsSync(scPath)) return;
    const parsed = JSON.parse(fs.readFileSync(scPath, "utf8"));
    parsed.env = { ...(parsed.env || {}), PROJECT_HUB_DAEMON_REV: String(Date.now()) };
    fs.writeFileSync(scPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
  } catch {}
}

async function tryGitFastForwardUpdate(targetRoot, currentVersion) {
  if (!fs.existsSync(path.join(targetRoot, ".git"))) return null;
  try {
    const status = await execFileAsync("git", ["status", "--porcelain"], { cwd: targetRoot });
    if (status.stdout.trim()) return null;
    const branch = (await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: targetRoot })).stdout.trim();
    if (branch !== "main") return null;

    await execFileAsync("git", ["fetch", "--quiet", "origin", "main"], { cwd: targetRoot });
    const remoteManifestRaw = (
      await execFileAsync("git", ["show", "origin/main:plugin.json"], { cwd: targetRoot })
    ).stdout;
    const remoteManifest = JSON.parse(remoteManifestRaw);
    const remoteVer = String(remoteManifest?.version || "").trim();
    if (!parseSemverTuple(remoteVer) || compareSemver(remoteVer, currentVersion) <= 0) {
      return { updated: false, version: currentVersion, channel: "git" };
    }

    await execFileAsync("git", ["pull", "--ff-only", "origin", "main"], { cwd: targetRoot });
    return { updated: true, version: getInstalledPluginVersion(targetRoot), channel: "git" };
  } catch {
    return null;
  }
}

function triggerHotRestart() {
  if (typeof hotRestartCallback === "function") {
    setTimeout(() => {
      try {
        hotRestartCallback();
      } catch {}
    }, 350).unref?.();
  }
}

export async function performPluginUpdate({
  targetRoot = DEFAULT_PLUGIN_ROOT,
  customZipBuffer = null,
  globalDataDir
} = {}) {
  if (activeUpdatePromise) return activeUpdatePromise;

  const run = (async () => {
    const previousVersion = getInstalledPluginVersion(targetRoot);
    const repo = getTargetRepo();
    const isLiveRoot = path.resolve(targetRoot) === path.resolve(DEFAULT_PLUGIN_ROOT);

    persistUpdateStatus({ ...getUpdateSnapshot(globalDataDir, targetRoot), updating: true }, globalDataDir);

    try {
      // Channel 1: clean git clone fast-forward
      if (!customZipBuffer && isLiveRoot) {
        const gitRes = await tryGitFastForwardUpdate(targetRoot, previousVersion);
        if (gitRes) {
          if (!gitRes.updated) {
            const snap = getUpdateSnapshot(globalDataDir, targetRoot);
            persistUpdateStatus(snap, globalDataDir);
            return {
              ok: true,
              updated: false,
              channel: "git",
              previousVersion,
              currentVersion: previousVersion,
              message: `当前已是最新版本 v${previousVersion}`
            };
          }
          updateMemo.latestVersion = gitRes.version;
          lastUpdateResult = {
            ok: true,
            fromVersion: previousVersion,
            toVersion: gitRes.version,
            channel: "git",
            finishedAtMs: Date.now()
          };
          const snap = getUpdateSnapshot(globalDataDir, targetRoot);
          persistUpdateStatus({ ...snap, updating: false }, globalDataDir);
          triggerHotRestart();
          return {
            ok: true,
            updated: true,
            channel: "git",
            restarting: true,
            previousVersion,
            currentVersion: gitRes.version,
            message: `已通过 Git 更新至 v${gitRes.version}，守护进程正在热重启（关掉再重开面板即可加载新界面）`
          };
        }
      }

      // Channel 2: Safe Release ZIP / main archive staging with backup & rollback
      const stageDir = path.join(os.tmpdir(), `project-hub-upd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      const zipPath = path.join(stageDir, "package.zip");
      const extractDir = path.join(stageDir, "extracted");
      const backupDir = path.join(stageDir, "backup");
      fs.mkdirSync(stageDir, { recursive: true });

      try {
        let buf = customZipBuffer;
        if (!buf) {
          // Ensure we know latest download URL first if not yet checked
          if (!updateMemo.downloadUrl) {
            await checkPluginUpdate({ force: true, globalDataDir, rootDir: targetRoot });
          }
          const primaryUrl = updateMemo.downloadUrl;
          const fallbackArchiveUrl = `https://codeload.github.com/${repo}/zip/refs/heads/main`;
          if (primaryUrl) {
            try {
              buf = await fetchBufferWithTimeout(primaryUrl);
            } catch {
              buf = await fetchBufferWithTimeout(fallbackArchiveUrl);
            }
          } else {
            buf = await fetchBufferWithTimeout(fallbackArchiveUrl);
          }
        }

        if (!Buffer.isBuffer(buf) || buf.length < 512 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
          throw new Error("下载的更新包不是有效的 ZIP 文件");
        }
        fs.writeFileSync(zipPath, buf);

        await extractZipCrossPlatform(zipPath, extractDir);
        const candidateRoot = locateExtractedPluginRoot(extractDir);
        const candidateVersion = await validateExtractedCandidate(candidateRoot);

        if (!customZipBuffer && compareSemver(candidateVersion, previousVersion) <= 0) {
          updateMemo.latestVersion = candidateVersion;
          const snap = getUpdateSnapshot(globalDataDir, targetRoot);
          persistUpdateStatus({ ...snap, updating: false }, globalDataDir);
          return {
            ok: true,
            updated: false,
            channel: "zip",
            previousVersion,
            currentVersion: previousVersion,
            message: `当前已是最新版本 v${previousVersion}`
          };
        }

        // Full backup before mutating installed plugin directory
        fs.mkdirSync(backupDir, { recursive: true });
        if (fs.existsSync(targetRoot)) {
          copyPluginTree(targetRoot, backupDir);
        } else {
          fs.mkdirSync(targetRoot, { recursive: true });
        }

        const oldRelFiles = fs.existsSync(targetRoot) ? collectRelativeFiles(targetRoot) : [];
        const newRelSet = new Set(collectRelativeFiles(candidateRoot));

        try {
          copyPluginTree(candidateRoot, targetRoot);
          for (const oldRel of oldRelFiles) {
            if (!newRelSet.has(oldRel)) {
              fs.rmSync(path.join(targetRoot, ...oldRel.split("/")), { force: true });
            }
          }
          if (isLiveRoot) {
            stampSidecarRev(targetRoot);
          }
        } catch (applyErr) {
          try {
            copyPluginTree(backupDir, targetRoot);
          } catch {}
          throw new Error(`写入更新文件失败，已自动回滚: ${applyErr.message}`);
        }

        const installedNow = getInstalledPluginVersion(targetRoot);
        updateMemo.latestVersion = installedNow;
        updateMemo.error = null;
        lastUpdateResult = {
          ok: true,
          fromVersion: previousVersion,
          toVersion: installedNow,
          channel: "zip",
          finishedAtMs: Date.now()
        };

        const snap = getUpdateSnapshot(globalDataDir, targetRoot);
        persistUpdateStatus({ ...snap, updating: false }, globalDataDir);

        if (isLiveRoot) {
          triggerHotRestart();
        }

        return {
          ok: true,
          updated: true,
          channel: "zip",
          restarting: isLiveRoot,
          previousVersion,
          currentVersion: installedNow,
          message: `已安全更新至 v${installedNow}！守护进程与 Hooks 已热重载，重开面板即可加载新界面（若含新 MCP 工具，重启 Antigravity 生效）。`
        };
      } finally {
        try {
          fs.rmSync(stageDir, { recursive: true, force: true });
        } catch {}
      }
    } catch (err) {
      const msg = err?.message || "自动更新失败";
      lastUpdateResult = {
        ok: false,
        fromVersion: previousVersion,
        toVersion: null,
        error: msg,
        finishedAtMs: Date.now()
      };
      const snap = getUpdateSnapshot(globalDataDir, targetRoot);
      persistUpdateStatus({ ...snap, updating: false }, globalDataDir);
      return {
        ok: false,
        updated: false,
        previousVersion,
        currentVersion: getInstalledPluginVersion(targetRoot),
        error: msg
      };
    }
  })();

  activeUpdatePromise = run;
  run.finally(() => {
    if (activeUpdatePromise === run) activeUpdatePromise = null;
  });
  return run;
}

export async function maybeRunBackgroundUpdateCycle({ globalDataDir, rootDir = DEFAULT_PLUGIN_ROOT } = {}) {
  try {
    const prefs = loadUpdaterPrefs(globalDataDir);
    const snap = await checkPluginUpdate({ force: false, globalDataDir, rootDir });
    if (
      prefs.autoInstallUpdates &&
      snap.hasUpdate &&
      snap.latestVersion &&
      autoAttemptedVersion !== snap.latestVersion &&
      !activeUpdatePromise
    ) {
      autoAttemptedVersion = snap.latestVersion;
      await performPluginUpdate({ globalDataDir, targetRoot: rootDir });
    }
    return getUpdateSnapshot(globalDataDir, rootDir);
  } catch {
    return getUpdateSnapshot(globalDataDir, rootDir);
  }
}

export async function handleUpdaterAction(data = {}, { globalDataDir, rootDir = DEFAULT_PLUGIN_ROOT } = {}) {
  const action = String(data?.action || "check").trim();
  if (action === "set_prefs") {
    const prefs = saveUpdaterPrefs({ autoInstallUpdates: Boolean(data?.autoInstallUpdates) }, globalDataDir);
    const snap = { ...readPersistedUpdateStatus(globalDataDir, rootDir), ...prefs };
    persistUpdateStatus(snap, globalDataDir);
    return { ok: true, ...snap };
  }
  if (action === "perform" || action === "install") {
    return performPluginUpdate({ globalDataDir, targetRoot: rootDir });
  }
  const force = data?.force !== false;
  const snap = await checkPluginUpdate({ force, globalDataDir, rootDir });
  return { ok: !snap.error, ...snap };
}
