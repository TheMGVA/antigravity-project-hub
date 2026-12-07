import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPathWithin, readJsonSafe, resolveGlobalDataDir, writeJsonAtomic } from "./paths.mjs";

const UPDATING_STALE_MS = 3 * 60 * 1000;

function psQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Safely identify plugin root by verifying plugin.json has name === "project-hub" (never fall back to parent plugins dir!)
function detectDefaultPluginRoot() {
  const candidates = [path.resolve(__dirname, ".."), path.resolve(__dirname, "..", "..")];
  for (const cand of candidates) {
    try {
      const mf = path.join(cand, "plugin.json");
      if (!fs.existsSync(mf)) continue;
      const parsed = JSON.parse(fs.readFileSync(mf, "utf8").replace(/^\uFEFF/, ""));
      if (parsed?.name === "project-hub") return cand;
    } catch {}
  }
  return fs.existsSync(path.join(__dirname, "app.html"))
    ? path.resolve(__dirname, "..")
    : path.resolve(__dirname, "..", "..");
}
const DEFAULT_PLUGIN_ROOT = detectDefaultPluginRoot();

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
  source: "",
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
  const persistedUpdating =
    Boolean(saved?.updating) &&
    Number(saved?.updatingStartedAtMs || 0) > 0 &&
    Date.now() - Number(saved.updatingStartedAtMs) < UPDATING_STALE_MS;
  return {
    currentVersion,
    latestVersion,
    hasUpdate,
    updating: Boolean(activeUpdatePromise || persistedUpdating),
    checkedAtMs: saved ? saved.checkedAtMs || 0 : updateMemo.checkedAtMs || 0,
    releaseUrl: (saved ? saved.releaseUrl : updateMemo.releaseUrl) || `https://github.com/${repo}/releases/latest`,
    releaseNotes: saved ? saved.releaseNotes || "" : updateMemo.releaseNotes || "",
    lastUpdateResult: saved ? saved.lastUpdateResult ?? lastUpdateResult : lastUpdateResult,
    error: saved ? saved.error ?? null : updateMemo.error || null,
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
    if (!res.ok) {
      const httpErr = new Error(`HTTP ${res.status}`);
      httpErr.httpStatus = res.status;
      throw httpErr;
    }
    return await res.json();
  } catch (fetchErr) {
    // Do NOT spawn OS proxy fallback if server already replied with an HTTP status (e.g. 403 rate-limit / 404)
    if (fetchErr?.httpStatus) throw fetchErr;
    // Fallback honoring OS system proxy & native root CA store (critical behind Windows/macOS local proxies!)
    if (process.platform === "win32") {
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
        "$wc = New-Object System.Net.WebClient",
        "$wc.Encoding = [System.Text.Encoding]::UTF8",
        "$wc.Headers.Add('User-Agent', 'antigravity-project-hub-updater')",
        ...(headers.Accept ? [`$wc.Headers.Add('Accept', ${psQuote(headers.Accept)})`] : []),
        `$wc.DownloadString(${psQuote(url)})`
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
          `$wc.DownloadFile(${psQuote(url)}, ${psQuote(tmpFile)})`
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

async function waitForQuietQueue(globalDataDir, maxWaitMs = 600) {
  const pendingDir = path.join(resolveGlobalDataDir(globalDataDir), "queue", "pending");
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      if (!fs.existsSync(pendingDir)) return true;
      const pendingFiles = fs.readdirSync(pendingDir).filter((f) => f.endsWith(".json"));
      if (pendingFiles.length === 0) return true;
      // Only wait for active RPC/updater calls; never block MCP reload on background wake_coordinator retries
      let hasBlocking = false;
      for (const f of pendingFiles) {
        const ev = readJsonSafe(path.join(pendingDir, f), null);
        if (!ev || ev.type === "updater_action" || ev.type === "conv_rpc") {
          hasBlocking = true;
          break;
        }
      }
      if (!hasBlocking) return true;
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  return false;
}

export function markPostUpdateMcpRefreshed({
  ok = true,
  globalDataDir = null,
  rootDir = DEFAULT_PLUGIN_ROOT
} = {}) {
  try {
    const dir = resolveGlobalDataDir(globalDataDir);
    const saved = readJsonSafe(path.join(dir, "update-status.json"), null) || {};
    const prevResult = saved.lastUpdateResult || lastUpdateResult || {};
    const nextResult = {
      ...prevResult,
      ok: prevResult.ok !== false,
      mcpServerRefreshed: Boolean(ok),
      mcpReloadScheduled: false,
      mcpRefreshedAtMs: Date.now()
    };
    lastUpdateResult = nextResult;
    const base = getUpdateSnapshot(dir, rootDir);
    persistUpdateStatus(
      {
        ...saved,
        ...base,
        updating: false,
        lastUpdateResult: nextResult
      },
      dir
    );
    return nextResult;
  } catch {
    return null;
  }
}

export async function refreshProjectHubMcpServer({
  serverName = "project-hub_hub",
  timeoutMs = 6000,
  globalDataDir = null,
  waitQuietMs = 0,
  retries = 1
} = {}) {
  const lsAddr = String(process.env.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const csrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (!lsAddr || !csrf) {
    return { ok: false, skipped: true, reason: "missing_ls_env" };
  }
  if (waitQuietMs > 0) {
    await waitForQuietQueue(globalDataDir, waitQuietMs);
  }
  const url = `http://${lsAddr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`;
  const maxAttempts = Math.max(1, Math.min(3, Number(retries) || 1));
  let lastFail = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-codeium-csrf-token": csrf
        },
        body: JSON.stringify({ serverName }),
        signal: ctrl.signal
      });
      if (res.ok) {
        return { ok: true, status: res.status, serverName, attempt };
      }
      const txt = await res.text().catch(() => "");
      lastFail = { ok: false, status: res.status, error: txt.slice(0, 200) || `HTTP ${res.status}`, attempt };
    } catch (e) {
      lastFail = { ok: false, error: e?.message || "RefreshMcpServers failed", attempt };
    } finally {
      clearTimeout(timer);
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 450));
    }
  }
  return lastFail || { ok: false, error: "RefreshMcpServers failed" };
}

function parseVersionFromReleaseLocation(locationHeader, repo) {
  const loc = String(locationHeader || "").trim();
  if (!loc) return null;
  const m = loc.match(/\/releases\/tag\/v?([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i);
  if (!m) return null;
  const ver = m[1];
  if (!parseSemverTuple(ver)) return null;
  const tagName = loc.match(/\/releases\/tag\/([^/?#]+)/i)?.[1] || `v${ver}`;
  return {
    version: ver,
    tagName,
    releaseUrl: `https://github.com/${repo}/releases/tag/${tagName}`,
    downloadUrl: `https://github.com/${repo}/releases/download/${tagName}/project-hub-${tagName}.zip`
  };
}

export async function fetchLatestReleaseTagByRedirect(repo = getTargetRepo(), timeoutMs = HTTP_TIMEOUT_MS) {
  const latestUrl = `https://github.com/${repo}/releases/latest`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(latestUrl, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": "antigravity-project-hub-updater" },
      cache: "no-store",
      signal: ctrl.signal
    });
    const loc = res.headers.get("location") || res.url || "";
    const parsed = parseVersionFromReleaseLocation(loc, repo);
    if (parsed) return parsed;
    throw new Error(`No release tag redirect (HTTP ${res.status})`);
  } catch (fetchErr) {
    // OS proxy & native CA fallback (Windows HttpWebRequest / POSIX curl)
    if (process.platform === "win32") {
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
        `$req = [System.Net.HttpWebRequest]::Create(${psQuote(latestUrl)})`,
        "$req.Method = 'HEAD'",
        "$req.AllowAutoRedirect = $false",
        "$req.UserAgent = 'antigravity-project-hub-updater'",
        `$req.Timeout = ${Math.max(timeoutMs, 7000)}`,
        "$resp = $req.GetResponse()",
        "try { Write-Output $resp.Headers['Location'] } finally { $resp.Close() }"
      ].join("; ");
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        { timeout: Math.max(timeoutMs + 3000, 12000) }
      );
      const parsed = parseVersionFromReleaseLocation(stdout, repo);
      if (parsed) return parsed;
      throw fetchErr;
    }
    try {
      const { stdout } = await execFileAsync(
        "curl",
        ["-fsSI", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", "antigravity-project-hub-updater", latestUrl],
        { timeout: timeoutMs + 3000 }
      );
      const locLine = stdout
        .split(/\r?\n/)
        .find((l) => /^location:/i.test(l.trim()));
      const locVal = locLine ? locLine.replace(/^location:\s*/i, "").trim() : "";
      const parsed = parseVersionFromReleaseLocation(locVal, repo);
      if (parsed) return parsed;
      throw fetchErr;
    } catch {
      throw fetchErr;
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function probeLatestVersionViaGit(rootDir = DEFAULT_PLUGIN_ROOT, { fetchMain = false } = {}) {
  if (!rootDir || !fs.existsSync(path.join(rootDir, ".git"))) return null;
  let bestVersion = "";
  let bestTag = "";

  // 1. Lightweight read-only ls-remote on v* tags (zero API rate-limit, zero CDN cache, ~200ms)
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-remote", "--tags", "--refs", "origin", "v*"],
      { cwd: rootDir, timeout: 8000 }
    );
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/refs\/tags\/(v?([0-9]+\.[0-9]+(?:\.[0-9]+)?))$/i);
      if (!m) continue;
      const tag = m[1];
      const ver = m[2];
      if (!parseSemverTuple(ver)) continue;
      if (!bestVersion || compareSemver(ver, bestVersion) > 0) {
        bestVersion = ver;
        bestTag = tag;
      }
    }
  } catch {}

  // 2. On explicit manual force-check, also inspect origin/main:plugin.json via git fetch
  if (fetchMain) {
    try {
      await execFileAsync("git", ["fetch", "--quiet", "origin", "main"], { cwd: rootDir, timeout: 12000 });
      const { stdout } = await execFileAsync("git", ["show", "origin/main:plugin.json"], { cwd: rootDir, timeout: 5000 });
      const remoteManifest = JSON.parse(stdout);
      const mainVer = String(remoteManifest?.version || "").trim();
      if (parseSemverTuple(mainVer) && (!bestVersion || compareSemver(mainVer, bestVersion) > 0)) {
        bestVersion = mainVer;
        bestTag = `v${mainVer}`;
      }
    } catch {}
  }

  if (!bestVersion) return null;
  const repo = getTargetRepo();
  return {
    version: bestVersion,
    tagName: bestTag || `v${bestVersion}`,
    releaseUrl: `https://github.com/${repo}/releases/tag/${bestTag || `v${bestVersion}`}`,
    downloadUrl: `https://github.com/${repo}/releases/download/${bestTag || `v${bestVersion}`}/project-hub-${bestTag || `v${bestVersion}`}.zip`
  };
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

  // Run 4 independent probes concurrently:
  // 1) github.com/<repo>/releases/latest 302 Location redirect (zero API rate-limit, zero Fastly CDN cache!)
  // 2) git ls-remote / origin/main:plugin.json when installed via git clone (zero rate-limit, instant!)
  // 3) GitHub Releases REST API (provides releaseNotes + exact asset URL when not rate-limited)
  // 4) raw.githubusercontent.com/main/plugin.json (final fallback)
  const [redirectSettled, gitSettled, relSettled, rawSettled] = await Promise.allSettled([
    fetchLatestReleaseTagByRedirect(repo),
    probeLatestVersionViaGit(rootDir, { fetchMain: Boolean(force) }),
    fetchJsonWithTimeout(releaseApiUrl, { Accept: "application/vnd.github+json" }),
    fetchJsonWithTimeout(rawManifestUrl)
  ]);

  let bestVersion = "";
  let bestSource = "";
  let releaseUrl = defaultReleasePage;
  let releaseNotes = "";
  let downloadUrl = "";
  let lastErr = null;

  const considerCandidate = ({ version, source, url, notes, dlUrl }) => {
    const clean = String(version || "").trim().replace(/^v/i, "");
    if (!parseSemverTuple(clean)) return;
    const cmp = bestVersion ? compareSemver(clean, bestVersion) : 1;
    if (cmp > 0) {
      bestVersion = clean;
      bestSource = source;
      releaseUrl = url || defaultReleasePage;
      downloadUrl = dlUrl || "";
      releaseNotes = notes || "";
    } else if (cmp === 0) {
      // Enrich equal-version result with releaseNotes or explicit API asset URL if available
      if (notes && !releaseNotes) releaseNotes = notes;
      if (dlUrl && source === "release_api") downloadUrl = dlUrl;
      if (url && releaseUrl === defaultReleasePage) releaseUrl = url;
    }
  };

  if (relSettled.status === "fulfilled" && relSettled.value) {
    const rel = relSettled.value;
    const tagVer = String(rel.tag_name || "").trim().replace(/^v/i, "");
    const zipAsset = (Array.isArray(rel.assets) ? rel.assets : []).find(
      (a) => typeof a?.browser_download_url === "string" && /\.zip$/i.test(a.name || "")
    );
    considerCandidate({
      version: tagVer,
      source: "release_api",
      url: typeof rel.html_url === "string" && rel.html_url.startsWith("https://") ? rel.html_url : "",
      notes: typeof rel.body === "string" ? rel.body.trim().slice(0, 500) : "",
      dlUrl: zipAsset?.browser_download_url || ""
    });
  } else if (relSettled.status === "rejected") {
    lastErr = relSettled.reason?.message || "GitHub Release 查询失败";
  }

  if (redirectSettled.status === "fulfilled" && redirectSettled.value) {
    const red = redirectSettled.value;
    considerCandidate({
      version: red.version,
      source: "release_redirect",
      url: red.releaseUrl,
      dlUrl: red.downloadUrl
    });
  } else if (redirectSettled.status === "rejected" && !bestVersion) {
    lastErr = redirectSettled.reason?.message || lastErr;
  }

  if (gitSettled.status === "fulfilled" && gitSettled.value) {
    const g = gitSettled.value;
    considerCandidate({
      version: g.version,
      source: "git_remote",
      url: g.releaseUrl,
      dlUrl: g.downloadUrl
    });
  }

  if (rawSettled.status === "fulfilled" && rawSettled.value) {
    const rawVer = String(rawSettled.value?.version || "").trim();
    considerCandidate({
      version: rawVer,
      source: "raw_manifest",
      url: defaultReleasePage,
      dlUrl: rawVer ? `https://github.com/${repo}/releases/download/v${rawVer}/project-hub-v${rawVer}.zip` : ""
    });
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
      downloadUrl: downloadUrl || `https://github.com/${repo}/releases/download/v${bestVersion}/project-hub-v${bestVersion}.zip`,
      source: bestSource,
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
    // Validate every ZIP entry path before extracting to prevent Zip-Slip traversal
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `$root = [System.IO.Path]::GetFullPath(${psQuote(extractDir)})`,
      `$rootPrefix = $root.TrimEnd('\\', '/') + [System.IO.Path]::DirectorySeparatorChar`,
      `$zip = [System.IO.Compression.ZipFile]::OpenRead(${psQuote(zipPath)})`,
      "try {",
      "  foreach ($entry in $zip.Entries) {",
      "    $rel = $entry.FullName.Replace('/', [System.IO.Path]::DirectorySeparatorChar)",
      "    if ([System.IO.Path]::IsPathRooted($rel) -or $rel -match '(^|[\\\\/])\\.\\.([\\\\/]|$)') { throw \"Unsafe ZIP entry: $($entry.FullName)\" }",
      "    $dest = [System.IO.Path]::GetFullPath((Join-Path $root $rel))",
      "    if (-not $dest.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and -not $dest.Equals($root, [System.StringComparison]::OrdinalIgnoreCase)) { throw \"ZIP path escape: $($entry.FullName)\" }",
      "    if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\\')) { [System.IO.Directory]::CreateDirectory($dest) | Out-Null; continue }",
      "    [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($dest)) | Out-Null",
      "    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)",
      "  }",
      "} finally { $zip.Dispose() }"
    ].join("\n");
    await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript]);
    return;
  }

  // POSIX: pre-validate entry names before unzipping
  try {
    const { stdout } = await execFileAsync("unzip", ["-Z1", zipPath]);
    for (const entry of stdout.split(/\r?\n/).filter(Boolean)) {
      if (entry.startsWith("/") || entry.startsWith("\\") || /(^|[\\/])\.\.([\\/]|$)/.test(entry)) {
        throw new Error(`更新包包含不安全路径: ${entry}`);
      }
    }
    await execFileAsync("unzip", ["-oq", zipPath, "-d", extractDir]);
  } catch (e) {
    if (/不安全路径/.test(String(e?.message || ""))) throw e;
    const pyCheck =
      "import os, sys, zipfile\n" +
      "z, d = sys.argv[1], os.path.realpath(sys.argv[2])\n" +
      "with zipfile.ZipFile(z) as f:\n" +
      "  for n in f.namelist():\n" +
      "    t = os.path.realpath(os.path.join(d, n))\n" +
      "    if t != d and not t.startswith(d + os.sep): raise ValueError('Unsafe ZIP entry: ' + n)\n" +
      "  f.extractall(d)\n";
    await execFileAsync("python3", ["-c", pyCheck, zipPath, extractDir]);
  }
}

function assertSafeExtractedTree(rootDir) {
  const realRoot = fs.realpathSync(rootDir);
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) {
        throw new Error(`更新包包含不受支持的符号链接: ${entry.name}`);
      }
      if (!isPathWithin(full, realRoot)) {
        throw new Error(`更新包路径越界: ${entry.name}`);
      }
      if (lstat.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(realRoot);
}

async function validateExtractedCandidate(candidateRoot) {
  assertSafeExtractedTree(candidateRoot);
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

function copyFileAtomic(srcFile, dstFile) {
  fs.mkdirSync(path.dirname(dstFile), { recursive: true });
  const tmpFile = `${dstFile}.tmp.${process.pid}.${Date.now()}`;
  fs.copyFileSync(srcFile, tmpFile);
  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.renameSync(tmpFile, dstFile);
      return;
    } catch (e) {
      lastErr = e;
      if (e && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES")) {
        sleepSync(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try {
    fs.copyFileSync(srcFile, dstFile);
    try { fs.unlinkSync(tmpFile); } catch {}
    return;
  } catch (e2) {
    try { fs.unlinkSync(tmpFile); } catch {}
    throw lastErr || e2;
  }
}

const ATOMIC_CRITICAL_FILES = new Set([
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "dist/server.mjs",
  "dist/app.html"
]);

function copySidecarJsonPreservingRev(srcPath, dstPath) {
  try {
    const incoming = JSON.parse(fs.readFileSync(srcPath, "utf8").replace(/^\uFEFF/, ""));
    if (fs.existsSync(dstPath)) {
      const existing = JSON.parse(fs.readFileSync(dstPath, "utf8").replace(/^\uFEFF/, ""));
      const prevRev = existing?.env?.PROJECT_HUB_DAEMON_REV;
      if (prevRev) {
        incoming.env = { ...(incoming.env || {}), PROJECT_HUB_DAEMON_REV: prevRev };
      }
    }
    writeJsonAtomic(dstPath, incoming);
    return;
  } catch {}
  copyFileAtomic(srcPath, dstPath);
}

function copyPluginTree(srcRoot, dstRoot) {
  const deferredCritical = [];
  const walkCopy = (curSrc, curDst, relPrefix = "") => {
    fs.mkdirSync(curDst, { recursive: true });
    for (const entry of fs.readdirSync(curSrc, { withFileTypes: true })) {
      if (!relPrefix && PRESERVED_TOP_NAMES.has(entry.name)) continue;
      if (entry.name === ".DS_Store") continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const srcPath = path.join(curSrc, entry.name);
      const dstPath = path.join(curDst, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walkCopy(srcPath, dstPath, rel);
      } else if (ATOMIC_CRITICAL_FILES.has(rel)) {
        deferredCritical.push([srcPath, dstPath]);
      } else if (rel === "sidecars/hub-daemon/sidecar.json") {
        // Preserve existing PROJECT_HUB_DAEMON_REV during file copy so macOS FSEvents does NOT
        // restart hub-daemon prematurely before deferred RefreshMcpServers finishes!
        copySidecarJsonPreservingRev(srcPath, dstPath);
      } else if (/\.(?:mjs|js|json)$/i.test(entry.name)) {
        copyFileAtomic(srcPath, dstPath);
      } else {
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  };
  walkCopy(srcRoot, dstRoot);
  // Swap critical manifests & single-file bundles atomically last so watchers never see half-written code
  for (const [srcPath, dstPath] of deferredCritical) {
    copyFileAtomic(srcPath, dstPath);
  }
}

function stampSidecarRev(targetRoot) {
  try {
    const scPath = path.join(targetRoot, "sidecars", "hub-daemon", "sidecar.json");
    if (!fs.existsSync(scPath)) return;
    const parsed = JSON.parse(fs.readFileSync(scPath, "utf8").replace(/^\uFEFF/, ""));
    parsed.env = { ...(parsed.env || {}), PROJECT_HUB_DAEMON_REV: String(Date.now()) };
    writeJsonAtomic(scPath, parsed);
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

function schedulePostUpdateReload({
  globalDataDir,
  targetRoot = DEFAULT_PLUGIN_ROOT,
  delayMs = 500,
  restartDaemon = true,
  stampRev = false
} = {}) {
  // Always return the RPC reply FIRST before restarting project-hub_hub MCP server,
  // so the in-flight app_updater_action tool call completes cleanly with ZERO broken-pipe / MCP error!
  const timer = setTimeout(async () => {
    try {
      await waitForQuietQueue(globalDataDir, 600);
      const mcpRes = await refreshProjectHubMcpServer({ globalDataDir, retries: 2 });
      markPostUpdateMcpRefreshed({
        ok: Boolean(mcpRes?.ok),
        globalDataDir,
        rootDir: targetRoot
      });
      if (stampRev) {
        stampSidecarRev(targetRoot);
      }
    } catch {}
    if (restartDaemon && typeof hotRestartCallback === "function") {
      setTimeout(() => {
        try {
          hotRestartCallback();
        } catch {}
      }, 450).unref?.();
    }
  }, delayMs);
  timer.unref?.();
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

    persistUpdateStatus(
      {
        ...getUpdateSnapshot(globalDataDir, targetRoot),
        updating: true,
        updatingStartedAtMs: Date.now(),
        updatingFromVersion: previousVersion
      },
      globalDataDir
    );

    try {
      // Channel 1: clean git clone fast-forward
      if (!customZipBuffer && isLiveRoot) {
        const gitRes = await tryGitFastForwardUpdate(targetRoot, previousVersion);
        if (gitRes) {
          if (!gitRes.updated) {
            const snap = getUpdateSnapshot(globalDataDir, targetRoot);
            persistUpdateStatus({ ...snap, updating: false }, globalDataDir);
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
          const canRefreshMcp = Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
          lastUpdateResult = {
            ok: true,
            fromVersion: previousVersion,
            toVersion: gitRes.version,
            channel: "git",
            mcpServerRefreshed: false,
            mcpReloadScheduled: canRefreshMcp,
            finishedAtMs: Date.now()
          };
          const snap = getUpdateSnapshot(globalDataDir, targetRoot);
          persistUpdateStatus({ ...snap, updating: false }, globalDataDir);
          schedulePostUpdateReload({
            globalDataDir,
            targetRoot,
            delayMs: 500,
            restartDaemon: true,
            stampRev: false
          });
          return {
            ok: true,
            updated: true,
            channel: "git",
            restarting: true,
            mcpReloadScheduled: canRefreshMcp,
            mcpServerRefreshed: false,
            previousVersion,
            currentVersion: gitRes.version,
            message: canRefreshMcp
              ? `已通过 Git 更新至 v${gitRes.version}！MCP 服务端与后台守护进程将在约 2 秒内平滑热重载，稍后重开面板即可使用全部新功能。`
              : `已通过 Git 更新至 v${gitRes.version}！守护进程正在热重启，关掉再重开面板即可加载新界面。`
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

        // Guard: refuse mutating/pruning a non-empty directory that is not project-hub
        const existingManifestPath = path.join(targetRoot, "plugin.json");
        if (fs.existsSync(existingManifestPath)) {
          const existingManifest = JSON.parse(fs.readFileSync(existingManifestPath, "utf8").replace(/^\uFEFF/, ""));
          if (existingManifest?.name && existingManifest.name !== "project-hub") {
            throw new Error(`目标安装目录不是 project-hub（检测到 ${existingManifest.name}），已中止更新`);
          }
        }

        // Full backup before mutating installed plugin directory
        fs.mkdirSync(backupDir, { recursive: true });
        if (fs.existsSync(targetRoot)) {
          copyPluginTree(targetRoot, backupDir);
        } else {
          fs.mkdirSync(targetRoot, { recursive: true });
        }

        const oldRelFiles = fs.existsSync(targetRoot) ? collectRelativeFiles(targetRoot) : [];
        const oldRelSet = new Set(oldRelFiles);
        const newRelFiles = collectRelativeFiles(candidateRoot);
        const newRelSet = new Set(newRelFiles);

        try {
          copyPluginTree(candidateRoot, targetRoot);
          for (const oldRel of oldRelFiles) {
            if (!newRelSet.has(oldRel)) {
              fs.rmSync(path.join(targetRoot, ...oldRel.split("/")), { force: true });
            }
          }
        } catch (applyErr) {
          try {
            copyPluginTree(backupDir, targetRoot);
            // Also delete any brand-new files added by the failed candidate that didn't exist in backup
            for (const newRel of newRelFiles) {
              if (!oldRelSet.has(newRel)) {
                try { fs.rmSync(path.join(targetRoot, ...newRel.split("/")), { force: true }); } catch {}
              }
            }
          } catch {}
          throw new Error(`写入更新文件失败，已自动回滚: ${applyErr.message}`);
        }

        const installedNow = getInstalledPluginVersion(targetRoot);
        updateMemo.latestVersion = installedNow;
        updateMemo.error = null;
        const canRefreshMcp = Boolean(
          isLiveRoot && process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN
        );
        lastUpdateResult = {
          ok: true,
          fromVersion: previousVersion,
          toVersion: installedNow,
          channel: "zip",
          mcpServerRefreshed: false,
          mcpReloadScheduled: canRefreshMcp,
          finishedAtMs: Date.now()
        };

        const snap = getUpdateSnapshot(globalDataDir, targetRoot);
        persistUpdateStatus({ ...snap, updating: false }, globalDataDir);

        if (isLiveRoot) {
          schedulePostUpdateReload({
            globalDataDir,
            targetRoot,
            delayMs: 500,
            restartDaemon: true,
            stampRev: true
          });
        }

        return {
          ok: true,
          updated: true,
          channel: "zip",
          restarting: isLiveRoot,
          mcpReloadScheduled: canRefreshMcp,
          mcpServerRefreshed: false,
          previousVersion,
          currentVersion: installedNow,
          message: canRefreshMcp
            ? `已安全更新至 v${installedNow}！MCP 服务端与守护进程将在约 2 秒内平滑热重载（无断连报错），稍后重开面板即可使用全部新功能。`
            : `已安全更新至 v${installedNow}！守护进程与 Hooks 已热重载，重开面板即可加载新界面。`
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
  if (action === "refresh_mcp") {
    const canRefresh = Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
    if (!canRefresh) {
      return { ok: false, skipped: true, reason: "missing_ls_env", ...readPersistedUpdateStatus(globalDataDir, rootDir) };
    }
    // Defer RefreshMcpServers by 450ms so this MCP tool call returns cleanly before project-hub_hub restarts
    schedulePostUpdateReload({
      globalDataDir,
      targetRoot: rootDir,
      delayMs: 450,
      restartDaemon: false,
      stampRev: false
    });
    return {
      ok: true,
      scheduled: true,
      serverName: "project-hub_hub",
      ...readPersistedUpdateStatus(globalDataDir, rootDir)
    };
  }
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
