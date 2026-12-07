import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  archiveEventFile,
  enqueueEvent,
  listPendingEventFiles,
  pruneRuntimeStorage,
  writeDaemonStatus
} from "../core/queue.mjs";
import {
  callConversationRpcDirect,
  createConversation,
  getConversation,
  getConversationServiceConfig
} from "../core/conversation_client.mjs";
import { getProject, getRegistryPath, listProjects, registerThreadConversation } from "../core/registry.mjs";
import {
  addActivityLog,
  claimRoutineSlot,
  createThreadRecord,
  getRoutineById,
  listRoutines,
  listThreads,
  markRoutineRan,
  updateThreadRecord
} from "../core/db.mjs";
import { matchesCron, minuteSlotKey } from "../core/cron.mjs";
import { getFileSig, getProjectHubPaths, nowIso, readJsonSafe, resolveGlobalDataDir, writeJsonAtomic } from "../core/paths.mjs";
import {
  compareSemver,
  handleUpdaterAction,
  markPostUpdateMcpRefreshed,
  maybeRunBackgroundUpdateCycle,
  readPersistedUpdateStatus,
  refreshProjectHubMcpServer,
  registerHotRestartHandler
} from "../core/updater.mjs";

const UUID_EXTRACT_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MAX_WIN_CMD_MSG_CHARS = 22000;
const MAX_WIN_BATCH_CMD_MSG_CHARS = 6500;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const globalDataDir = resolveGlobalDataDir();
const toastScript = path.join(__dirname, "toast.ps1");
const flashScript = path.join(__dirname, "flash.ps1");
const overlayScript = path.join(__dirname, "overlay.ps1");
const macosMenubarScript = path.join(__dirname, "macos", "menubar.jxa");
const overlayStatePath = path.join(globalDataDir, "overlay-state.json");
const overlayPrefsPath = path.join(globalDataDir, "overlay-prefs.json");

function findAgentApi() {
  if (process.env.ANTIGRAVITY_AGENTAPI_EXE && fs.existsSync(process.env.ANTIGRAVITY_AGENTAPI_EXE)) {
    return { found: true, path: process.env.ANTIGRAVITY_AGENTAPI_EXE, prefixArgs: ["agentapi"] };
  }
  const cmd = process.platform === "win32" ? "where.exe" : "which";
  const res = spawnSync(cmd, ["agentapi"], { encoding: "utf8", timeout: 5000 });
  if (res.status === 0 && res.stdout.trim()) {
    const candidates = res.stdout
      .trim()
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const preferred =
      process.platform === "win32"
        ? candidates.find((p) => /\.exe$/i.test(p)) || candidates[0]
        : candidates[0];
    if (preferred) {
      return { found: true, path: preferred, prefixArgs: [] };
    }
  }
  return { found: false, path: null, prefixArgs: [] };
}

function runAgentApiSync(apiInfo, args, timeoutMs = 5000) {
  const exe = apiInfo.path || "agentapi";
  const fullArgs = [...(apiInfo.prefixArgs || []), ...args];
  const isBatch = /\.(cmd|bat)$/i.test(exe);
  const res = spawnSync(exe, fullArgs, {
    encoding: "utf8",
    timeout: timeoutMs,
    shell: isBatch,
    windowsHide: true
  });
  return {
    status: res.status,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    error: res.error ? res.error.message : null
  };
}

function runAgentApiAsync(apiInfo, args, timeoutMs = 45000) {
  return new Promise((resolve) => {
    const exe = apiInfo.path || "agentapi";
    const fullArgs = [...(apiInfo.prefixArgs || []), ...args];
    const isBatch = /\.(cmd|bat)$/i.test(exe);
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    // Never pass untrusted multiline message strings through cmd.exe shell interpolation:
    // if exe is a .cmd/.bat wrapper, sanitize control/shell metacharacters and flatten newlines defensively.
    const spawnExe = isBatch && process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : exe;
    const spawnArgs =
      isBatch && process.platform === "win32"
        ? [
            "/d",
            "/s",
            "/c",
            `"${exe}" ${fullArgs
              .map((a) => `"${String(a).replace(/[\r\n]+/g, " ").replace(/["%^&|<>!]/g, " ")}"`)
              .join(" ")}`
          ]
        : fullArgs;

    const child = spawn(spawnExe, spawnArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      windowsHide: true
    });

    const finish = (status, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
      finish(null, `agentapi timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 65536) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 65536) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(null, err?.message || "spawn error"));
    child.on("close", (code) => {
      if (!timedOut) finish(code, null);
    });
  });
}

function loadOverlayPrefs() {
  const raw = readJsonSafe(overlayPrefsPath, null);
  return {
    visible: raw?.visible !== false,
    muted: Boolean(raw?.muted)
  };
}

function saveOverlayPrefs(patch) {
  const next = { ...loadOverlayPrefs(), ...patch };
  writeJsonAtomic(overlayPrefsPath, next);
  return next;
}

const powershellExe = path.join(
  process.env.SystemRoot || "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe"
);

function fireOsNotification(title, body, silent = false, level = "waiting") {
  const prefs = loadOverlayPrefs();
  const isSilent = Boolean(silent || prefs.muted);
  const safeTitle = String(title || "Project Hub").slice(0, 120);
  const safeBody = String(body || "").slice(0, 300);

  if (process.platform === "win32") {
    if (!fs.existsSync(toastScript)) return;
    const scenario = level === "waiting" || level === "error" ? "reminder" : "default";
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      toastScript,
      "-Title",
      safeTitle,
      "-Body",
      safeBody,
      "-Scenario",
      scenario
    ];
    if (isSilent) args.push("-Silent");
    const child = spawn(powershellExe, args, {
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true
    });
    child.stderr?.on("data", (d) => console.error(`[hub-daemon] toast stderr: ${d.toString().trim()}`));
    child.on("error", (e) => console.error(`[hub-daemon] toast spawn err: ${e.message}`));
    child.unref();
    return;
  }

  if (process.platform === "darwin") {
    const appleScript = isSilent
      ? [
          "on run argv",
          "  display notification (item 2 of argv) with title (item 1 of argv)",
          "end run"
        ].join("\n")
      : [
          "on run argv",
          '  display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"',
          "end run"
        ].join("\n");
    const child = spawn(
      "/usr/bin/osascript",
      ["-e", appleScript, "--", safeTitle, safeBody.replace(/\r?\n/g, " ")],
      { detached: true, stdio: "ignore" }
    );
    child.on("error", () => {});
    child.unref();
    return;
  }

  // Linux desktop notification fallback (best-effort notify-send with "--" option terminator)
  const child = spawn("notify-send", ["--", safeTitle, safeBody], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

function fireTaskbarFlash(count = 6) {
  if (process.platform !== "win32" || !fs.existsSync(flashScript)) return;
  const child = spawn(
    powershellExe,
    [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      flashScript,
      "-Count",
      String(count)
    ],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    }
  );
  child.on("error", (e) => console.error(`[hub-daemon] flash spawn err: ${e.message}`));
  child.unref();
}

let overlayChild = null;
let lastOverlaySpawnAt = 0;

function ensureOverlayRunning(force = false) {
  const isWin = process.platform === "win32" && fs.existsSync(overlayScript);
  const isMac = process.platform === "darwin" && fs.existsSync(macosMenubarScript);
  if (!isWin && !isMac) return;

  const prefs = loadOverlayPrefs();
  if (!prefs.visible && !force) return;
  if (overlayChild && !overlayChild.killed && overlayChild.exitCode === null) return;
  if (!force && Date.now() - lastOverlaySpawnAt < 10000) return;
  lastOverlaySpawnAt = Date.now();

  let child;
  if (isWin) {
    child = spawn(
      powershellExe,
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        overlayScript,
        "-DataDir",
        globalDataDir,
        "-ParentPid",
        String(process.pid)
      ],
      {
        detached: false,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true
      }
    );
  } else {
    child = spawn(
      "/usr/bin/osascript",
      ["-l", "JavaScript", macosMenubarScript, globalDataDir, String(process.pid)],
      {
        detached: false,
        stdio: ["ignore", "ignore", "pipe"]
      }
    );
  }

  overlayChild = child;
  console.log(`[hub-daemon] spawned ${isWin ? "win32 tray" : "macos menubar"} pid=${child.pid}`);
  child.stderr?.on("data", (d) => console.error(`[overlay stderr] ${d.toString().trim()}`));
  child.on("error", (e) => console.error(`[hub-daemon] overlay spawn err: ${e.message}`));
  child.on("exit", (code) => {
    console.log(`[hub-daemon] overlay exited code=${code}`);
    if (overlayChild === child) overlayChild = null;
  });
}

function stopOverlayGracefully() {
  if (!overlayChild || overlayChild.killed) return;
  const child = overlayChild;
  // On Windows/macOS, overlay watches visible=false / parentPid and disposes NotifyIcon cleanly;
  // wait 1.5s before falling back to SIGTERM/TerminateProcess to avoid ghost tray icons.
  setTimeout(() => {
    if (child && !child.killed && child.exitCode === null) {
      try { child.kill(); } catch {}
    }
    if (overlayChild === child) overlayChild = null;
  }, 1500).unref?.();
}

process.on("exit", () => {
  if (overlayChild && !overlayChild.killed) {
    try { overlayChild.kill(); } catch {}
  }
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (overlayChild && !overlayChild.killed) {
      try { overlayChild.kill(); } catch {}
    }
    process.exit(0);
  });
}

const prevOverlayState = readJsonSafe(overlayStatePath, {}) || {};
let flashSeq = prevOverlayState.flashSeq || 0;
let balloonSeq = prevOverlayState.balloonSeq || 0;
let lastForceFlash = false;
let testAlertUntilMs = 0;
let lastOverlayPayloadSig = "";
let lastOverlayFsSig = "";
let cachedOverlayProjectDirs = [];
let lastBalloon = {
  title: prevOverlayState.balloonTitle || "",
  body: prevOverlayState.balloonBody || "",
  level: prevOverlayState.balloonLevel || "info"
};

function computeOverlayFsSig() {
  const regSig = getFileSig(getRegistryPath(globalDataDir));
  const parts = [regSig];
  for (const dir of cachedOverlayProjectDirs) {
    const p = getProjectHubPaths(dir);
    parts.push(getFileSig(p.stateDb), getFileSig(`${p.stateDb}-wal`));
  }
  return parts.join("|");
}

function syncOverlayState(bumpFlash = false, overrideHighlight = null, opts = {}) {
  try {
    // Fast statSync short-circuit when idle so 3s timer never opens SQLite DBs needlessly
    if (
      !bumpFlash &&
      !opts.balloonTitle &&
      !opts.isTest &&
      !overrideHighlight &&
      testAlertUntilMs <= Date.now() &&
      lastOverlayFsSig &&
      fs.existsSync(overlayStatePath)
    ) {
      const fastSig = computeOverlayFsSig();
      if (fastSig === lastOverlayFsSig) return;
    }

    const projects = listProjects(globalDataDir).filter((p) => !p.missing);
    cachedOverlayProjectDirs = projects.map((p) => p.defaultDir).filter(Boolean);
    lastOverlayFsSig = computeOverlayFsSig();
    const waitingItems = [];
    const workingItems = [];
    const readyItems = [];

    for (const p of projects) {
      const threads = listThreads(p.defaultDir, { includeResolved: false });
      for (const t of threads) {
        if (t.status === "waiting_on_you" || t.status === "error") {
          waitingItems.push({ project: p.name, title: t.title, reason: t.waitingReason || t.statusSummary });
        } else if (t.status === "working") {
          workingItems.push({ project: p.name, title: t.title, summary: t.statusSummary });
        } else if (t.status === "ready_for_review") {
          readyItems.push({ project: p.name, title: t.title, summary: t.statusSummary });
        }
      }
    }

    if (bumpFlash) {
      flashSeq += 1;
      lastForceFlash = Boolean(opts.forceFlash);
    }
    if (opts.balloonTitle) {
      balloonSeq += 1;
      lastBalloon = {
        title: String(opts.balloonTitle).slice(0, 64),
        body: String(opts.balloonBody || "").slice(0, 200),
        level: opts.balloonLevel || "info"
      };
    }
    if (opts.isTest) {
      testAlertUntilMs = Date.now() + 6500;
    }

    const firstWaiting = waitingItems[0];
    const highlightText =
      overrideHighlight ||
      (testAlertUntilMs > Date.now() ? lastBalloon.body || "测试提醒" : "") ||
      (firstWaiting
        ? `${firstWaiting.project}: ${firstWaiting.reason || firstWaiting.title}`
        : "");

    const lines = [];
    if (waitingItems.length > 0) {
      lines.push(`【等待您处理 · ${waitingItems.length}】`);
      for (const w of waitingItems.slice(0, 5)) {
        lines.push(`• [${w.project}] ${w.title} — ${w.reason || "需关注"}`);
      }
    }
    if (workingItems.length > 0) {
      lines.push(`【运行中 · ${workingItems.length}】`);
      for (const w of workingItems.slice(0, 5)) {
        lines.push(`• [${w.project}] ${w.title}`);
      }
    }
    if (readyItems.length > 0) {
      lines.push(`【待查收 · ${readyItems.length}】`);
      for (const r of readyItems.slice(0, 5)) {
        lines.push(`• [${r.project}] ${r.title}`);
      }
    }
    if (lines.length === 0) {
      lines.push(
        process.platform === "darwin"
          ? "Project Hub 运行正常，当前无活跃讨论串。\n点击菜单可打开 Antigravity、静音或隐藏图标。"
          : "Project Hub 运行正常，当前无活跃讨论串。\n左键点击打开 Antigravity，右键可静音或隐藏托盘图标。"
      );
    }

    const payloadCore = {
      waitingCount: waitingItems.length,
      workingCount: workingItems.length,
      readyCount: readyItems.length,
      highlightText: highlightText.slice(0, 80),
      tooltipText: lines.join("\n"),
      flashSeq,
      forceFlash: lastForceFlash,
      balloonSeq,
      balloonTitle: lastBalloon.title,
      balloonBody: lastBalloon.body,
      balloonLevel: lastBalloon.level,
      testAlertUntilMs
    };
    const nextSig = JSON.stringify(payloadCore);
    if (!bumpFlash && !opts.balloonTitle && !opts.isTest && nextSig === lastOverlayPayloadSig && fs.existsSync(overlayStatePath)) {
      return;
    }
    lastOverlayPayloadSig = nextSig;

    writeJsonAtomic(overlayStatePath, {
      ...payloadCore,
      updatedAt: nowIso()
    });
  } catch (e) {
    console.error(`[hub-daemon] syncOverlayState error: ${e.message}`);
  }
}

// Startup diagnostics (never log secret token values); probe --help asynchronously so first heartbeat is immediate
const agentApi = findAgentApi();
let agentApiHelp = null;
if (agentApi.found) {
  Promise.all([
    runAgentApiAsync(agentApi, ["--help"], 5000),
    runAgentApiAsync(agentApi, ["send-message", "--help"], 5000),
    runAgentApiAsync(agentApi, ["new-conversation", "--help"], 5000)
  ])
    .then(([root, sendMessage, newConv]) => {
      agentApiHelp = {
        root: root.stdout.slice(0, 600),
        sendMessage: sendMessage.stdout.slice(0, 600),
        newConv: newConv.stdout.slice(0, 600)
      };
      publishHeartbeat();
    })
    .catch(() => {});
}

const safeEnvKeys = Object.keys(process.env)
  .filter((k) => /^(ANTIGRAVITY_|PLUGIN_|PROJECT_HUB_)/i.test(k))
  .sort();

const convCfg = getConversationServiceConfig();
const startedAt = nowIso();
let lastEventAt = null;
let processedCount = 0;

function publishHeartbeat() {
  writeDaemonStatus(
    {
      pid: process.pid,
      platform: process.platform,
      startedAt,
      globalDataDir,
      agentapiFound: agentApi.found,
      agentapiPath: agentApi.path,
      agentapiHelp: agentApiHelp,
      conversationServiceAvailable: convCfg.available,
      safeEnvKeys,
      overlayPrefs: loadOverlayPrefs(),
      processedCount,
      lastEventAt
    },
    globalDataDir
  );
}

console.log(`[hub-daemon] started pid=${process.pid} platform=${process.platform} dataDir=${globalDataDir}`);
console.log(`[hub-daemon] agentapiFound=${agentApi.found} path=${agentApi.path}`);
registerHotRestartHandler(() => {
  console.log("[hub-daemon] exiting cleanly for hot restart after plugin update...");
  if (overlayChild && !overlayChild.killed) {
    try { overlayChild.kill(); } catch {}
  }
  process.exit(0);
});

// Safety net for fast OS-watcher restarts (especially macOS FSEvents):
// If hub-daemon restarted right after files were updated — BEFORE the previous daemon's deferred
// RefreshMcpServers timer could fire — immediately finish refreshing project-hub_hub and persist the flag!
try {
  const persistedUpd = readPersistedUpdateStatus(globalDataDir);
  const rawUpd = readJsonSafe(path.join(globalDataDir, "update-status.json"), null);
  const lr = persistedUpd?.lastUpdateResult;
  const finishAgeMs = lr?.finishedAtMs ? Date.now() - lr.finishedAtMs : Infinity;
  const needsFinishedRefresh = Boolean(lr?.ok && !lr?.mcpServerRefreshed && finishAgeMs >= 0 && finishAgeMs < 120_000);
  // Also catch the rare millisecond window where git pull / copyPluginTree triggered an instant FSEvents kill
  // right before persistUpdateStatus({ updating: false, lastUpdateResult }) completed
  const startAgeMs = rawUpd?.updatingStartedAtMs ? Date.now() - Number(rawUpd.updatingStartedAtMs) : Infinity;
  const killedMidUpdateAfterBump = Boolean(
    rawUpd?.updating &&
      rawUpd?.updatingFromVersion &&
      persistedUpd?.currentVersion &&
      compareSemver(persistedUpd.currentVersion, rawUpd.updatingFromVersion) > 0 &&
      startAgeMs >= 0 &&
      startAgeMs < 120_000
  );
  if (needsFinishedRefresh || killedMidUpdateAfterBump) {
    const elapsedMs = needsFinishedRefresh ? finishAgeMs : startAgeMs;
    const graceMs = Math.max(300, 900 - elapsedMs);
    setTimeout(async () => {
      try {
        const latest = readPersistedUpdateStatus(globalDataDir);
        if (latest?.lastUpdateResult?.mcpServerRefreshed) return;
        const r = await refreshProjectHubMcpServer({ globalDataDir, waitQuietMs: 600, retries: 2 });
        console.log(`[hub-daemon] post-update fallback MCP refresh result:`, JSON.stringify(r));
        if (r?.ok) {
          markPostUpdateMcpRefreshed({ ok: true, globalDataDir });
        }
      } catch {}
    }, graceMs).unref?.();
  }
} catch {}
const prunedInit = pruneRuntimeStorage(globalDataDir);
if (prunedInit.removed > 0) {
  console.log(`[hub-daemon] startup pruned ${prunedInit.removed} stale runtime file(s)`);
}
syncOverlayState(false);
publishHeartbeat();
ensureOverlayRunning(false);

const lastWakeSentAt = new Map();
const WAKE_COOLDOWN_MS = 4000;
const WAKE_MAX_ATTEMPTS = 360;

async function executeRoutine(proj, routine, slotKey = "", { force = false } = {}) {
  markRoutineRan(proj.defaultDir, routine.id, slotKey);
  addActivityLog(proj.defaultDir, {
    eventType: "routine_triggered",
    summary: `Routine '${routine.name}' (${routine.target}) triggered`
  });

  if (routine.target === "coordinator") {
    if (!proj.coordinatorConversationId) {
      return { ok: false, error: "Project has no bound coordinatorConversationId" };
    }
    const { id } = enqueueEvent(
      {
        type: "wake_coordinator",
        projectKey: proj.key,
        projectName: proj.name,
        coordinatorConversationId: proj.coordinatorConversationId,
        title: `定时巡查 · ${routine.name}`,
        message: `[Project Hub 定时巡查触发] 项目：${proj.name} | 例程：${routine.name} (${routine.cron})\n\n${routine.prompt}`,
        force: Boolean(force)
      },
      globalDataDir
    );
    return { ok: true, mode: "wake_coordinator", eventId: id };
  }

  // target === "new_thread": spawn a tracked worker thread directly
  const chosenModel =
    routine.model && routine.model !== "inherit"
      ? routine.model
      : proj.models?.threadDefault || "inherit";
  // SessionStart / PreInvocation hooks inject instructions.md + MEMORY.md + Thread Protocol once (avoid 2x duplication)
  const fullPrompt = [
    `[Project Hub 定时例程讨论串] 项目：${proj.name} (${proj.key})`,
    `例程名称：${routine.name} (${routine.cron})`,
    `工作目录：${proj.defaultDir}`,
    `---\n### 例程任务\n${routine.prompt}`
  ]
    .filter(Boolean)
    .join("\n\n");

  const title = `[例程] ${routine.name}`;
  const preThreadId = `th_${crypto.randomBytes(5).toString("hex")}`;
  if (convCfg.available) {
    const conv = await createConversation({
      projectId: proj.antigravityProjectId || undefined,
      title,
      model: chosenModel,
      tags: ["project-hub", "thread", "routine", proj.key],
      promptText: fullPrompt,
      globalDataDir
    });
    // Register conversation IMMEDIATELY before DB insert to win the SessionStart hook race
    if (conv?.id) {
      try {
        registerThreadConversation(proj.key, preThreadId, conv.id, title, globalDataDir);
      } catch {}
    }
    const th = createThreadRecord(proj.defaultDir, {
      id: preThreadId,
      conversationId: conv.id,
      title,
      brief: routine.prompt,
      model: chosenModel,
      workDir: proj.defaultDir,
      status: "working",
      statusSummary: `定时例程已触发 (${routine.cron})`
    });
    syncOverlayState(false);
    return { ok: true, mode: "new_thread", threadId: th.id, conversationId: conv.id };
  }

  if (agentApi.found) {
    const args = ["new-conversation", `--title=${title}`];
    if (chosenModel && chosenModel !== "inherit") args.push(`--model=${chosenModel}`);
    args.push("--", fullPrompt);
    const res = await runAgentApiAsync(agentApi, args, 45000);
    const ok = res.status === 0 && !res.error;
    const convIdMatch = res.stdout.match(UUID_EXTRACT_RE);
    if (ok && convIdMatch) {
      const createdCid = convIdMatch[0];
      try {
        const th = createThreadRecord(proj.defaultDir, {
          id: preThreadId,
          conversationId: createdCid,
          title,
          brief: routine.prompt,
          model: chosenModel,
          workDir: proj.defaultDir,
          status: "working",
          statusSummary: `定时例程已触发 (${routine.cron})`
        });
        registerThreadConversation(proj.key, th.id, createdCid, title, globalDataDir);
        syncOverlayState(false);
      } catch {}
    }
    return { ok, mode: "agentapi_new_conversation", res };
  }

  return { ok: false, error: "Neither ConversationService nor agentapi available" };
}

let routinesTicking = false;
async function checkRoutinesTick() {
  if (routinesTicking) return;
  routinesTicking = true;
  const now = new Date();
  const slot = minuteSlotKey(now);
  try {
    const projects = listProjects(globalDataDir).filter((p) => !p.missing && !p.paused);
    for (const proj of projects) {
      const routines = listRoutines(proj.defaultDir);
      for (const r of routines) {
        if (!r.enabled) continue;
        if (r.lastSlot === slot) continue;
        let due = false;
        try {
          due = matchesCron(r.cron, now);
        } catch (e) {
          console.error(`[hub-daemon] invalid cron for routine ${r.id}: ${e.message}`);
          continue;
        }
        if (due) {
          // Atomically claim the minute slot so overlapping restarts can never double-fire
          if (!claimRoutineSlot(proj.defaultDir, r.id, slot)) continue;
          console.log(`[hub-daemon] routine due: project=${proj.key} routine=${r.name} (${r.cron})`);
          try {
            const res = await executeRoutine(proj, r, slot);
            console.log(`[hub-daemon] routine executed:`, JSON.stringify(res));
          } catch (e) {
            console.error(`[hub-daemon] routine execution failed: ${e.message}`);
          }
        }
      }
    }
  } catch (e) {
    console.error(`[hub-daemon] checkRoutinesTick error: ${e.message}`);
  } finally {
    routinesTicking = false;
  }
}

async function handleEvent(filePath, preloadedEv = null) {
  if (!fs.existsSync(filePath)) return;
  const ev = preloadedEv || readJsonSafe(filePath, null);
  if (!ev) {
    // Grace retry for files <500ms old in case a Windows writer just hit non-atomic fallback
    try {
      const st = fs.statSync(filePath);
      if (Date.now() - st.mtimeMs < 500) return;
    } catch {
      return;
    }
    archiveEventFile(filePath, false, { error: "Unreadable JSON event" }, globalDataDir);
    return;
  }

  if (ev.expiresAt && Date.now() > Number(ev.expiresAt)) {
    archiveEventFile(filePath, false, { error: `Expired queued event ${ev.type}` }, globalDataDir);
    return;
  }

  if (ev.nextRetryAt && Date.now() < ev.nextRetryAt) {
    return;
  }

  console.log(`[hub-daemon] handling event id=${ev.id} type=${ev.type}`);

  if (ev.type === "conv_rpc") {
    const allowedMethods = new Set([
      "CreateConversation",
      "GetConversation",
      "ListConversations",
      "UpdateConversation",
      "DeleteConversation"
    ]);
    if (!allowedMethods.has(ev.method)) {
      archiveEventFile(filePath, false, { error: `Disallowed ConversationService method: ${ev.method}` }, globalDataDir);
      return;
    }
    // Fail fast if daemon itself lacks ANTIGRAVITY_CSRF_TOKEN — NEVER call proxied callConversationRpc (prevents recursive conv_rpc fork bomb!)
    if (!getConversationServiceConfig().available) {
      archiveEventFile(
        filePath,
        false,
        { error: "ConversationService unavailable in hub-daemon (ANTIGRAVITY_CSRF_TOKEN not set)" },
        globalDataDir
      );
      return;
    }
    try {
      const data = await callConversationRpcDirect(ev.method, ev.body || {});
      // Immediately register thread conversation inside daemon to eliminate IPC race before SessionStart hook
      if (ev.method === "CreateConversation" && ev.registerThread?.projectKey && ev.registerThread?.threadId) {
        const createdId = data?.conversation?.id || data?.id;
        if (createdId) {
          try {
            registerThreadConversation(
              ev.registerThread.projectKey,
              ev.registerThread.threadId,
              createdId,
              ev.registerThread.title || "",
              globalDataDir
            );
          } catch (regErr) {
            console.error(`[hub-daemon] pre-register thread warning: ${regErr.message}`);
          }
        }
      }
      lastEventAt = nowIso();
      processedCount++;
      archiveEventFile(filePath, true, data, globalDataDir);
    } catch (e) {
      archiveEventFile(filePath, false, { error: e.message }, globalDataDir);
    }
    return;
  }

  if (ev.type === "ping_daemon") {
    lastEventAt = nowIso();
    processedCount++;
    archiveEventFile(
      filePath,
      true,
      {
        pong: true,
        pid: process.pid,
        agentapiFound: agentApi.found,
        agentapiPath: agentApi.path,
        conversationServiceAvailable: convCfg.available
      },
      globalDataDir
    );
    publishHeartbeat();
    return;
  }

  if (ev.type === "overlay_control") {
    const act = ev.action || "show";
    if (act === "show") {
      saveOverlayPrefs({ visible: true });
      syncOverlayState(false);
      ensureOverlayRunning(true);
    } else if (act === "hide") {
      saveOverlayPrefs({ visible: false });
      stopOverlayGracefully();
    } else if (act === "mute") {
      saveOverlayPrefs({ muted: true });
    } else if (act === "unmute") {
      saveOverlayPrefs({ muted: false });
    }
    lastEventAt = nowIso();
    processedCount++;
    archiveEventFile(filePath, true, { overlayPrefs: loadOverlayPrefs() }, globalDataDir);
    publishHeartbeat();
    return;
  }

  if (ev.type === "notify_user") {
    const shouldFlash =
      ev.flash !== undefined
        ? Boolean(ev.flash)
        : ev.level === "waiting" || ev.level === "error";
    const isTest = Boolean(ev.isTest) || /提醒测试/.test(String(ev.title || ""));
    const prefs = loadOverlayPrefs();
    const trayActive = prefs.visible !== false;
    fireOsNotification(ev.title || "Project Hub", ev.body || "", Boolean(ev.silent), ev.level || "waiting");
    syncOverlayState(
      shouldFlash,
      ev.level === "waiting" || ev.level === "error" ? ev.body : null,
      {
        forceFlash: Boolean(ev.forceFlash || isTest),
        isTest,
        balloonTitle:
          trayActive && !prefs.muted && (isTest || ev.level === "waiting" || ev.level === "error")
            ? ev.title || "Project Hub · 提醒"
            : "",
        balloonBody:
          trayActive && !prefs.muted && (isTest || ev.level === "waiting" || ev.level === "error")
            ? ev.body || ""
            : "",
        balloonLevel: ev.level || "info"
      }
    );
    if (shouldFlash) {
      if (!trayActive) {
        fireTaskbarFlash(6);
      } else {
        ensureOverlayRunning(false);
      }
    }
    lastEventAt = nowIso();
    processedCount++;
    archiveEventFile(filePath, true, { notified: true, flashed: shouldFlash }, globalDataDir);
    publishHeartbeat();
    return;
  }

  if (ev.type === "wake_coordinator" || ev.type === "send_thread_message") {
    const isThreadFollowup = ev.type === "send_thread_message";
    const proj = ev.projectKey ? getProject(ev.projectKey, globalDataDir) : null;
    if (!isThreadFollowup && proj?.paused && !ev.force) {
      archiveEventFile(filePath, true, { skipped: "project_paused" }, globalDataDir);
      return;
    }

    const convId = isThreadFollowup ? ev.conversationId : ev.coordinatorConversationId;
    if (!convId) {
      archiveEventFile(
        filePath,
        false,
        { error: isThreadFollowup ? "Missing conversationId" : "Missing coordinatorConversationId" },
        globalDataDir
      );
      return;
    }

    // Enforce post-send cooldown per conversation so Antigravity flips RUN_STATE_RUNNING before the next send checks idle
    const lastSent = lastWakeSentAt.get(convId) || 0;
    const sinceLast = Date.now() - lastSent;
    if (lastSent > 0 && sinceLast < WAKE_COOLDOWN_MS && !ev.skipIdleCheck) {
      ev.nextRetryAt = lastSent + WAKE_COOLDOWN_MS;
      writeJsonAtomic(filePath, ev);
      return;
    }

    const markFollowupFailed = (reasonText) => {
      if (!isThreadFollowup || !proj || !ev.threadId) return;
      try {
        updateThreadRecord(proj.defaultDir, ev.threadId, {
          status: "error",
          statusSummary: `追问投递失败：${String(reasonText || "").slice(0, 90)}`,
          waitingReason: `追问未能投递：${String(reasonText || "").slice(0, 200)}`,
          unread: true
        });
        syncOverlayState(false);
      } catch {}
    };

    if (convCfg.available && !ev.skipIdleCheck) {
      try {
        const conv = await getConversation(convId, globalDataDir);
        const runState = conv?.state?.runState;
        if (runState === "RUN_STATE_RUNNING") {
          const attempts = (ev.attempts || 0) + 1;
          if (attempts <= WAKE_MAX_ATTEMPTS) {
            const delayMs = attempts <= 20 ? 3000 : 5000;
            ev.attempts = attempts;
            ev.nextRetryAt = Date.now() + delayMs;
            writeJsonAtomic(filePath, ev);
            console.log(
              `[hub-daemon] ${isThreadFollowup ? "thread" : "coordinator"} ${convId} busy, deferred attempt=${attempts} (+${delayMs}ms)`
            );
            return;
          }
          const errStr = `Target conversation stayed RUN_STATE_RUNNING after ${WAKE_MAX_ATTEMPTS} retries`;
          markFollowupFailed(errStr);
          archiveEventFile(filePath, false, { error: errStr }, globalDataDir);
          return;
        }
      } catch (e) {
        if (/HTTP 404|not_found/i.test(String(e.message || ""))) {
          const errStr = `Target conversation ${convId} not found (possibly deleted): ${e.message}`;
          markFollowupFailed(errStr);
          archiveEventFile(filePath, false, { error: errStr }, globalDataDir);
          return;
        }
        // Defer transient LS connection/timeout errors instead of blindly firing agentapi
        const transientAttempts = (ev.transientAttempts || 0) + 1;
        if (transientAttempts <= 5) {
          ev.transientAttempts = transientAttempts;
          ev.nextRetryAt = Date.now() + 2000 * transientAttempts;
          writeJsonAtomic(filePath, ev);
          console.error(`[hub-daemon] GetConversation transient error (retry ${transientAttempts}/5): ${e.message}`);
          return;
        }
        console.error(`[hub-daemon] GetConversation check warning: ${e.message}`);
      }
    }

    if (!agentApi.found) {
      markFollowupFailed("agentapi executable not found on PATH");
      archiveEventFile(filePath, false, { error: "agentapi executable not found on PATH" }, globalDataDir);
      return;
    }

    // Coalesce multiple queued wake_coordinator callbacks for the SAME Coordinator once it turns idle
    // Respect each otherEv's own project paused/expired state and cap total message size under Win32 CreateProcess / cmd.exe limits!
    const isWinBatchApi = process.platform === "win32" && /\.(cmd|bat)$/i.test(agentApi.path || "");
    const maxCmdMsgChars = isWinBatchApi ? MAX_WIN_BATCH_CMD_MSG_CHARS : MAX_WIN_CMD_MSG_CHARS;
    const coalesced = [];
    let batchCharBudget = String(ev.message || "").length;
    if (!isThreadFollowup && !ev.skipIdleCheck) {
      const otherPending = listPendingEventFiles(globalDataDir);
      const nowMs = Date.now();
      for (const otherPath of otherPending) {
        if (otherPath === filePath || inFlightFiles.has(otherPath) || coalesced.length >= 5) continue;
        const otherEv = readJsonSafe(otherPath, null);
        if (
          otherEv &&
          otherEv.type === "wake_coordinator" &&
          otherEv.coordinatorConversationId === convId &&
          !otherEv.skipIdleCheck &&
          !(otherEv.expiresAt && nowMs > Number(otherEv.expiresAt)) &&
          !(otherEv.nextRetryAt && nowMs < Number(otherEv.nextRetryAt))
        ) {
          const otherProj = otherEv.projectKey ? getProject(otherEv.projectKey, globalDataDir) : null;
          if (otherProj?.paused && !otherEv.force) continue;
          const addLen = String(otherEv.message || "").length + 120;
          if (batchCharBudget + addLen > maxCmdMsgChars) continue;
          batchCharBudget += addLen;
          inFlightFiles.add(otherPath);
          coalesced.push({ filePath: otherPath, ev: otherEv });
        }
      }
    }

    let finalTitle = ev.title || "";
    let finalMessage = String(ev.message || "");
    if (coalesced.length > 0) {
      const allBatch = [ev, ...coalesced.map((c) => c.ev)];
      finalTitle = `批量讨论串汇报 (${allBatch.length} 条) · ${ev.projectName || proj?.name || "Project Hub"}`;
      finalMessage = [
        `[Project Hub 批量自动汇报 · 共 ${allBatch.length} 条更新] 项目：${ev.projectName || proj?.name || ""}`,
        ``,
        ...allBatch.map(
          (item, idx) =>
            `---\n### (${idx + 1}/${allBatch.length}) ${item.title || "讨论串回报"}\n${item.message}`
        ),
        ``,
        `---`,
        `请一次性合并验收以上 ${allBatch.length} 条汇报：统一按需更新 \`MEMORY.md\` / \`memory/topics/\`（\`hub_memory_write\`）、各讨论串状态（\`hub_thread_update\`）与总览看板（\`hub_dashboard_upsert\`），然后仅用一份精炼总览汇报给用户（无需逐条重复；未经用户明确指示禁止自动续派新串）。`
      ].join("\n");
    }
    const hardCap = isWinBatchApi ? MAX_WIN_BATCH_CMD_MSG_CHARS : MAX_WIN_CMD_MSG_CHARS + 2000;
    if (finalMessage.length > hardCap) {
      finalMessage = finalMessage.slice(0, Math.max(500, hardCap - 80)) + "\n\n…(消息过长已截断，详见对应讨论串)…";
    }

    const cmdArgs = ["send-message"];
    if (finalTitle) {
      cmdArgs.push(`--title=${finalTitle}`);
    }
    cmdArgs.push("--", convId, finalMessage);

    let finalRes;
    try {
      finalRes = await runAgentApiAsync(agentApi, cmdArgs, 45000);
      const ok = finalRes.status === 0 && !finalRes.error;
      if (!ok) {
        // Retry transient agentapi failures up to 4 times with backoff across primary + ALL coalesced peers!
        const sendAttempts = (ev.sendAttempts || 0) + 1;
        if (sendAttempts <= 4) {
          const backoffMs = Math.min(20_000, 3000 * sendAttempts);
          const retryAt = Date.now() + backoffMs;
          ev.sendAttempts = sendAttempts;
          ev.nextRetryAt = retryAt;
          writeJsonAtomic(filePath, ev);
          for (const c of coalesced) {
            c.ev.sendAttempts = (c.ev.sendAttempts || 0) + 1;
            c.ev.nextRetryAt = retryAt;
            try { writeJsonAtomic(c.filePath, c.ev); } catch {}
          }
          console.error(
            `[hub-daemon] ${ev.type} id=${ev.id} send failed (retry ${sendAttempts}/4 in ${backoffMs}ms): status=${finalRes.status} err=${finalRes.error || finalRes.stderr.slice(0, 160)}`
          );
          return;
        }
        markFollowupFailed(finalRes.error || finalRes.stderr || `exit ${finalRes.status}`);
      }

      lastEventAt = nowIso();
      processedCount += 1 + coalesced.length;
      if (ok) {
        lastWakeSentAt.set(convId, Date.now());
      }
      console.log(
        `[hub-daemon] ${ev.type} id=${ev.id} batch=${1 + coalesced.length} ok=${ok} status=${finalRes.status} stderr=${finalRes.stderr.slice(0, 200)}`
      );
      archiveEventFile(filePath, ok, finalRes, globalDataDir);
      for (const c of coalesced) {
        archiveEventFile(c.filePath, ok, { ...finalRes, coalescedInto: ev.id }, globalDataDir);
      }
      syncOverlayState(false);
      publishHeartbeat();
    } finally {
      for (const c of coalesced) {
        inFlightFiles.delete(c.filePath);
      }
    }
    return;
  }

  if (ev.type === "run_routine_now") {
    const proj = ev.projectKey ? getProject(ev.projectKey, globalDataDir) : null;
    if (!proj) {
      archiveEventFile(filePath, false, { error: `Unknown project: ${ev.projectKey}` }, globalDataDir);
      return;
    }
    const routine = getRoutineById(proj.defaultDir, ev.routineId);
    if (!routine) {
      archiveEventFile(filePath, false, { error: `Unknown routine: ${ev.routineId}` }, globalDataDir);
      return;
    }
    try {
      const res = await executeRoutine(proj, routine, "", { force: true });
      lastEventAt = nowIso();
      processedCount++;
      archiveEventFile(filePath, Boolean(res.ok), res, globalDataDir);
      publishHeartbeat();
    } catch (e) {
      archiveEventFile(filePath, false, { error: e.message }, globalDataDir);
    }
    return;
  }

  if (ev.type === "updater_action") {
    try {
      const res = await handleUpdaterAction(
        {
          action: ev.action || "check",
          force: ev.force !== false,
          autoInstallUpdates: ev.autoInstallUpdates
        },
        { globalDataDir }
      );
      lastEventAt = nowIso();
      processedCount++;
      archiveEventFile(filePath, Boolean(res?.ok !== false), res, globalDataDir);
      publishHeartbeat();
    } catch (e) {
      archiveEventFile(filePath, false, { error: e.message }, globalDataDir);
    }
    return;
  }

  if (ev.type === "create_thread") {
    const proj = ev.projectKey ? getProject(ev.projectKey, globalDataDir) : null;
    if (!agentApi.found) {
      if (proj && ev.threadId) {
        try {
          updateThreadRecord(proj.defaultDir, ev.threadId, {
            status: "error",
            statusSummary: "创建失败：未找到 agentapi",
            waitingReason: "agentapi executable not found on PATH",
            unread: true
          });
        } catch {}
      }
      archiveEventFile(filePath, false, { error: "agentapi executable not found on PATH" }, globalDataDir);
      return;
    }
    const createArgs = ["new-conversation"];
    if (ev.title) createArgs.push(`--title=${ev.title}`);
    if (ev.model && ev.model !== "inherit") createArgs.push(`--model=${ev.model}`);
    createArgs.push("--", ev.prompt);

    const res = await runAgentApiAsync(agentApi, createArgs, 45000);
    const ok = res.status === 0 && !res.error;
    const convMatch = ok ? res.stdout.match(UUID_EXTRACT_RE) : null;
    if (proj && ev.threadId) {
      try {
        if (ok && convMatch) {
          const createdCid = convMatch[0];
          updateThreadRecord(proj.defaultDir, ev.threadId, { conversationId: createdCid });
          registerThreadConversation(proj.key, ev.threadId, createdCid, ev.title || "", globalDataDir);
        } else if (!ok) {
          updateThreadRecord(proj.defaultDir, ev.threadId, {
            status: "error",
            statusSummary: `创建讨论串失败：${(res.error || res.stderr || "exit " + res.status).slice(0, 90)}`,
            waitingReason: (res.error || res.stderr || "agentapi new-conversation failed").slice(0, 200),
            unread: true
          });
        }
      } catch (e) {
        console.error(`[hub-daemon] create_thread post-update warning: ${e.message}`);
      }
    }
    lastEventAt = nowIso();
    processedCount++;
    archiveEventFile(filePath, ok, { ...res, conversationId: convMatch?.[0] || null }, globalDataDir);
    syncOverlayState(false);
    publishHeartbeat();
    return;
  }

  archiveEventFile(filePath, false, { error: `Unknown event type: ${ev.type}` }, globalDataDir);
}

const inFlightFiles = new Set();
const activeConvLocks = new Set();
let updaterBusy = false;
let activeFastWorkers = 0;
const MAX_FAST_WORKERS = 8;

function getEventLaneKey(ev) {
  if (!ev) return { kind: "fast", key: null };
  if (ev.type === "wake_coordinator") {
    return { kind: "conv", key: `conv:${ev.coordinatorConversationId || "none"}` };
  }
  if (ev.type === "send_thread_message") {
    return { kind: "conv", key: `conv:${ev.conversationId || "none"}` };
  }
  if (ev.type === "updater_action") {
    return { kind: "updater", key: "updater" };
  }
  return { kind: "fast", key: null };
}

function pollLoop() {
  try {
    const files = listPendingEventFiles(globalDataDir);
    for (const f of files) {
      if (inFlightFiles.has(f)) continue;
      const ev = readJsonSafe(f, null);
      if (ev?.nextRetryAt && Date.now() < ev.nextRetryAt) continue;

      const lane = getEventLaneKey(ev);
      if (lane.kind === "conv") {
        if (activeConvLocks.has(lane.key)) continue;
        activeConvLocks.add(lane.key);
      } else if (lane.kind === "updater") {
        if (updaterBusy) continue;
        updaterBusy = true;
      } else {
        if (activeFastWorkers >= MAX_FAST_WORKERS) continue;
        activeFastWorkers++;
      }

      inFlightFiles.add(f);
      handleEvent(f, ev)
        .catch((e) => console.error(`[hub-daemon] handleEvent error (${path.basename(f)}): ${e?.message || e}`))
        .finally(() => {
          inFlightFiles.delete(f);
          if (lane.kind === "conv") activeConvLocks.delete(lane.key);
          else if (lane.kind === "updater") updaterBusy = false;
          else activeFastWorkers = Math.max(0, activeFastWorkers - 1);
        });
    }
  } catch (e) {
    console.error(`[hub-daemon] poll error: ${e.message}`);
  }
}

setInterval(pollLoop, 150);
setInterval(checkRoutinesTick, 15000);
setInterval(() => {
  syncOverlayState(false);
  publishHeartbeat();
}, 3000);
setInterval(() => {
  ensureOverlayRunning(false);
}, 30000);
setInterval(() => {
  const { removed } = pruneRuntimeStorage(globalDataDir);
  if (removed > 0) {
    console.log(`[hub-daemon] periodic pruned ${removed} stale runtime file(s)`);
  }
  // Evict stale lastWakeSentAt timestamps (> 1 hour)
  const cutoff = Date.now() - 3600_000;
  for (const [k, ts] of lastWakeSentAt.entries()) {
    if (ts < cutoff) lastWakeSentAt.delete(k);
  }
}, 600000);

// Background GitHub version check (+ optional auto-install) 15s after startup and every 30 min
setTimeout(() => {
  maybeRunBackgroundUpdateCycle({ globalDataDir }).catch(() => {});
}, 15000).unref?.();
setInterval(() => {
  maybeRunBackgroundUpdateCycle({ globalDataDir }).catch(() => {});
}, 30 * 60 * 1000).unref?.();
