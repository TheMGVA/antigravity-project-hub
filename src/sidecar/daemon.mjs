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
  callConversationRpc,
  createConversation,
  getConversation,
  getConversationServiceConfig
} from "../core/conversation_client.mjs";
import { getProject, listProjects, registerThreadConversation } from "../core/registry.mjs";
import {
  addActivityLog,
  createThreadRecord,
  getRoutineById,
  listRoutines,
  listThreads,
  markRoutineRan
} from "../core/db.mjs";
import { getMemoryStatus, readInstructions } from "../core/memory.mjs";
import { matchesCron, minuteSlotKey } from "../core/cron.mjs";
import { nowIso, readJsonSafe, resolveGlobalDataDir, writeJsonAtomic } from "../core/paths.mjs";
import {
  handleUpdaterAction,
  maybeRunBackgroundUpdateCycle,
  readPersistedUpdateStatus,
  refreshProjectHubMcpServer,
  registerHotRestartHandler
} from "../core/updater.mjs";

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
    const first = res.stdout.trim().split(/\r?\n/)[0].trim();
    return { found: true, path: first, prefixArgs: [] };
  }
  return { found: false, path: null, prefixArgs: [] };
}

function runAgentApi(apiInfo, args, timeoutMs = 30000) {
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

function fireOsNotification(title, body, silent = false) {
  const prefs = loadOverlayPrefs();
  const isSilent = Boolean(silent || prefs.muted);
  const safeTitle = String(title || "Project Hub").slice(0, 120);
  const safeBody = String(body || "").slice(0, 300);

  if (process.platform === "win32") {
    if (!fs.existsSync(toastScript)) return;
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
      safeBody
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
    const escApple = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
    const soundPart = isSilent ? "" : ' sound name "Glass"';
    const script = `display notification "${escApple(safeBody)}" with title "${escApple(safeTitle)}"${soundPart}`;
    const child = spawn("osascript", ["-e", script], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return;
  }

  // Linux desktop notification fallback (best-effort notify-send)
  const child = spawn("notify-send", [safeTitle, safeBody], { detached: true, stdio: "ignore" });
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
        globalDataDir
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

process.on("exit", () => {
  if (overlayChild && !overlayChild.killed) {
    try { overlayChild.kill(); } catch {}
  }
});

const prevOverlayState = readJsonSafe(overlayStatePath, {}) || {};
let flashSeq = prevOverlayState.flashSeq || 0;
let balloonSeq = prevOverlayState.balloonSeq || 0;
let lastForceFlash = false;
let testAlertUntilMs = 0;
let lastBalloon = {
  title: prevOverlayState.balloonTitle || "",
  body: prevOverlayState.balloonBody || "",
  level: prevOverlayState.balloonLevel || "info"
};

function syncOverlayState(bumpFlash = false, overrideHighlight = null, opts = {}) {
  try {
    const projects = listProjects(globalDataDir).filter((p) => !p.missing);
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
      lines.push("Project Hub 运行正常，当前无活跃讨论串。\n左键点击打开 Antigravity，右键可静音或隐藏浮窗。");
    }

    writeJsonAtomic(overlayStatePath, {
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
      testAlertUntilMs,
      updatedAt: nowIso()
    });
  } catch (e) {
    console.error(`[hub-daemon] syncOverlayState error: ${e.message}`);
  }
}

// Startup diagnostics (never log secret token values)
const agentApi = findAgentApi();
const agentApiHelp = agentApi.found
  ? {
      root: runAgentApi(agentApi, ["--help"], 5000).stdout.slice(0, 600),
      sendMessage: runAgentApi(agentApi, ["send-message", "--help"], 5000).stdout.slice(0, 600),
      newConv: runAgentApi(agentApi, ["new-conversation", "--help"], 5000).stdout.slice(0, 600)
    }
  : null;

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

// Safety net for Issue #1: only refresh MCP on startup if a recent update did NOT finish its scheduled refresh
try {
  const persistedUpd = readPersistedUpdateStatus(globalDataDir);
  const lr = persistedUpd?.lastUpdateResult;
  const ageMs = Date.now() - (lr?.finishedAtMs || 0);
  if (lr?.ok && !lr?.mcpServerRefreshed && ageMs > 5000 && ageMs < 120_000) {
    refreshProjectHubMcpServer({ globalDataDir, waitQuietMs: 2500 })
      .then((r) => console.log(`[hub-daemon] post-update fallback MCP refresh result:`, JSON.stringify(r)))
      .catch(() => {});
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
  if (convCfg.available) {
    const conv = await createConversation({
      projectId: proj.antigravityProjectId || undefined,
      title,
      model: chosenModel,
      tags: ["project-hub", "thread", "routine", proj.key],
      promptText: fullPrompt
    });
    const th = createThreadRecord(proj.defaultDir, {
      conversationId: conv.id,
      title,
      brief: routine.prompt,
      model: chosenModel,
      workDir: proj.defaultDir,
      status: "working",
      statusSummary: `定时例程已触发 (${routine.cron})`
    });
    registerThreadConversation(proj.key, th.id, conv.id, title, globalDataDir);
    syncOverlayState(false);
    return { ok: true, mode: "new_thread", threadId: th.id, conversationId: conv.id };
  }

  if (agentApi.found) {
    const args = ["new-conversation", `--title=${title}`];
    if (chosenModel && chosenModel !== "inherit") args.push(`--model=${chosenModel}`);
    args.push(fullPrompt);
    const res = runAgentApi(agentApi, args, 45000);
    return { ok: res.status === 0 && !res.error, mode: "agentapi_new_conversation", res };
  }

  return { ok: false, error: "Neither ConversationService nor agentapi available" };
}

async function checkRoutinesTick() {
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
  }
}

async function handleEvent(filePath) {
  if (!fs.existsSync(filePath)) return;
  const ev = readJsonSafe(filePath, null);
  if (!ev) {
    archiveEventFile(filePath, false, { error: "Unreadable JSON event" }, globalDataDir);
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
    try {
      const data = await callConversationRpc(ev.method, ev.body || {}, globalDataDir);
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
      if (overlayChild && !overlayChild.killed) {
        try { overlayChild.kill(); } catch {}
        overlayChild = null;
      }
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
    const shouldFlash = Boolean(ev.flash) || ev.level === "waiting" || ev.level === "error";
    const isTest = Boolean(ev.isTest) || /提醒测试/.test(String(ev.title || ""));
    const prefs = loadOverlayPrefs();
    const trayActive = prefs.visible !== false;
    fireOsNotification(ev.title || "Project Hub", ev.body || "", Boolean(ev.silent));
    syncOverlayState(
      shouldFlash,
      ev.level === "waiting" || ev.level === "error" ? ev.body : null,
      {
        forceFlash: Boolean(ev.forceFlash || isTest),
        isTest,
        balloonTitle: trayActive && (isTest || ev.level === "waiting" || ev.level === "error") ? ev.title || "Project Hub · 提醒" : "",
        balloonBody: trayActive && (isTest || ev.level === "waiting" || ev.level === "error") ? ev.body || "" : "",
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

    if (convCfg.available && !ev.skipIdleCheck) {
      try {
        const conv = await getConversation(convId);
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
          archiveEventFile(
            filePath,
            false,
            { error: `Target conversation stayed RUN_STATE_RUNNING after ${WAKE_MAX_ATTEMPTS} retries` },
            globalDataDir
          );
          return;
        }
      } catch (e) {
        if (/HTTP 404|not_found/i.test(String(e.message || ""))) {
          archiveEventFile(
            filePath,
            false,
            { error: `Target conversation ${convId} not found (possibly deleted): ${e.message}` },
            globalDataDir
          );
          return;
        }
        console.error(`[hub-daemon] GetConversation check warning: ${e.message}`);
      }
    }

    if (!agentApi.found) {
      archiveEventFile(filePath, false, { error: "agentapi executable not found on PATH" }, globalDataDir);
      return;
    }

    // Coalesce multiple queued wake_coordinator callbacks for the SAME Coordinator once it turns idle
    // (cuts redundant Coordinator wakeups by 30–50% during high-concurrency Wave completions!)
    const coalesced = [];
    if (!isThreadFollowup && !ev.skipIdleCheck) {
      const otherPending = listPendingEventFiles(globalDataDir);
      for (const otherPath of otherPending) {
        if (otherPath === filePath || coalesced.length >= 5) continue;
        const otherEv = readJsonSafe(otherPath, null);
        if (
          otherEv &&
          otherEv.type === "wake_coordinator" &&
          otherEv.coordinatorConversationId === convId &&
          !otherEv.skipIdleCheck &&
          (!proj?.paused || otherEv.force)
        ) {
          coalesced.push({ filePath: otherPath, ev: otherEv });
        }
      }
    }

    let finalTitle = ev.title || "";
    let finalMessage = ev.message;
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

    const cmdArgs = ["send-message"];
    if (finalTitle) {
      cmdArgs.push(`--title=${finalTitle}`);
    }
    cmdArgs.push(convId, finalMessage);

    const finalRes = runAgentApi(agentApi, cmdArgs, 45000);
    lastEventAt = nowIso();
    processedCount += 1 + coalesced.length;
    const ok = finalRes.status === 0 && !finalRes.error;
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
    if (!agentApi.found) {
      archiveEventFile(filePath, false, { error: "agentapi executable not found on PATH" }, globalDataDir);
      return;
    }
    const res = runAgentApi(agentApi, ["new-conversation", "--", ev.prompt], 45000);
    lastEventAt = nowIso();
    processedCount++;
    archiveEventFile(filePath, res.status === 0 && !res.error, res, globalDataDir);
    syncOverlayState(false);
    publishHeartbeat();
    return;
  }

  archiveEventFile(filePath, false, { error: `Unknown event type: ${ev.type}` }, globalDataDir);
}

let ticking = false;
async function pollLoop() {
  if (ticking) return;
  ticking = true;
  try {
    const files = listPendingEventFiles(globalDataDir);
    for (const f of files) {
      await handleEvent(f);
    }
  } catch (e) {
    console.error(`[hub-daemon] poll error: ${e.message}`);
  } finally {
    ticking = false;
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
}, 600000);

// Background GitHub version check (+ optional auto-install) 15s after startup and every 30 min
setTimeout(() => {
  maybeRunBackgroundUpdateCycle({ globalDataDir }).catch(() => {});
}, 15000).unref?.();
setInterval(() => {
  maybeRunBackgroundUpdateCycle({ globalDataDir }).catch(() => {});
}, 30 * 60 * 1000).unref?.();
