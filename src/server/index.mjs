import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  bindCoordinator,
  findProjectByConversation,
  findProjectByDir,
  getProject,
  getRegistryPath,
  initProject,
  listProjects,
  registerThreadConversation,
  unregisterProject,
  updateProjectSettings
} from "../core/registry.mjs";
import {
  addActivityLog,
  createThreadRecord,
  deleteRoutine,
  getProjectDbSnapshot,
  getProjectThreadCounts,
  getRoutineById,
  getThreadByConversationId,
  getThreadById,
  listRoutines,
  listThreads,
  THREAD_STATUSES,
  updateThreadRecord,
  upsertRoutine
} from "../core/db.mjs";
import {
  deleteMemoryTopic,
  getMemoryStatus,
  readInstructions,
  readMemory,
  writeInstructions,
  writeMemory
} from "../core/memory.mjs";
import {
  browseProjectFolder,
  isPathAllowedInProject,
  listLibraryArtifacts,
  readPinnedFiles,
  readProjectTextPreview,
  registerArtifact,
  togglePinnedFile
} from "../core/library.mjs";
import {
  createStarterDashboard,
  getDashboard,
  listDashboards,
  setDashboardPinned,
  toggleDashboardCheck,
  upsertDashboard
} from "../core/dashboards.mjs";
import {
  callDaemonEvent,
  enqueueEvent,
  getQueuePaths,
  readDaemonStatus
} from "../core/queue.mjs";
import {
  createConversation,
  getConversation,
  getConversationServiceConfig,
  isConversationApiAvailable,
  updateConversation
} from "../core/conversation_client.mjs";
import {
  getFileSig,
  getProjectHubPaths,
  isPathWithin,
  normalizePathWin,
  readJsonSafe,
  resolveGlobalDataDir,
  writeJsonAtomic
} from "../core/paths.mjs";
import { reconcileResolvedThreadArchives, syncExistingProjectConversations } from "../core/upgrade.mjs";
import { getInstalledPluginVersion, handleUpdaterAction, readPersistedUpdateStatus } from "../core/updater.mjs";
import { readThreadTranscript } from "../core/transcript.mjs";
import { computeProjectUsageSummary, invalidateProjectUsageCache } from "../core/usage.mjs";
import { getThreadComposerCompletions, stageThreadAttachment } from "../core/composer.mjs";
import { pickLocalFolder } from "../core/os_picker.mjs";
import {
  buildInitialModeMeta,
  formatModesSummaryLine,
  normalizeModesList,
  resolveThreadModesAndSkills
} from "../core/modes.mjs";
import {
  createThreadWorktree,
  getWorktreesRoot,
  getWorktreeStatusAndDiff,
  isGitRepo,
  mergeThreadWorktree,
  removeThreadWorktree
} from "../core/worktree.mjs";
import {
  listProjectCustomizations,
  readProjectCustomization,
  saveProjectCustomization
} from "../core/rules_skills.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = fs.existsSync(path.join(__dirname, "app.html"))
  ? path.resolve(__dirname, "..")
  : path.resolve(__dirname, "..", "..");
const globalDataDir = resolveGlobalDataDir();
const uiPrefsPath = path.join(globalDataDir, "ui-prefs.json");
const SERVER_VERSION = (() => {
  const v = getInstalledPluginVersion(pluginRoot);
  return v && v !== "0.0.0" ? v : "1.5.0";
})();

function loadUiPrefs() {
  const raw = readJsonSafe(uiPrefsPath, null);
  return {
    railCollapsed: Boolean(raw?.railCollapsed),
    inspectorCollapsed: Boolean(raw?.inspectorCollapsed)
  };
}

function saveUiPrefs(patch = {}) {
  const next = { ...loadUiPrefs(), ...patch };
  writeJsonAtomic(uiPrefsPath, next);
  return next;
}

const APP_URI = "ui://project-hub/app.html";
const APP_MIME = "text/html;profile=mcp-app";
const APP_ONLY_META = { ui: { visibility: ["app"] } };

const server = new McpServer({
  name: "project-hub",
  version: SERVER_VERSION
});

function okJson(summaryText, structured) {
  return {
    content: [
      {
        type: "text",
        text: summaryText + (structured !== undefined ? "\n\n" + JSON.stringify(structured, null, 2) : "")
      }
    ],
    structuredContent: structured
  };
}

function appOk(structured) {
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured
  };
}

function errText(message) {
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${message}` }]
  };
}

const PROJECT_PATCH_SCHEMA = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(4000).optional(),
  icon: z.string().max(40).optional(),
  color: z.string().max(32).optional(),
  antigravityProjectId: z.string().nullable().optional(),
  coordinatorConversationId: z.string().nullable().optional(),
  linkedDirs: z
    .array(
      z.union([
        z.string().min(1),
        z.object({
          path: z.string().min(1),
          label: z.string().optional(),
          isDefault: z.boolean().optional()
        })
      ])
    )
    .optional(),
  models: z
    .object({
      coordinator: z.string().optional(),
      threadDefault: z.string().optional(),
      customPresets: z.array(z.string()).optional()
    })
    .passthrough()
    .optional(),
  memoryConfig: z
    .object({
      warnBytes: z.number().int().min(1024).optional(),
      softLimitBytes: z.number().int().min(2048).optional()
    })
    .passthrough()
    .optional(),
  paused: z.boolean().optional(),
  archiveResolvedThreads: z.boolean().optional(),
  crossProjectReadAllowlist: z.array(z.string()).optional(),
  notifications: z
    .object({
      toast: z.boolean().optional(),
      sound: z.boolean().optional(),
      overlay: z.boolean().optional(),
      taskbarFlash: z.boolean().optional()
    })
    .passthrough()
    .optional(),
  guardrails: z
    .object({
      enforceScopeLock: z.boolean().optional(),
      confirmDangerousCommands: z.boolean().optional(),
      blockedPaths: z.union([z.array(z.string()), z.string()]).optional()
    })
    .passthrough()
    .optional(),
  qualityGate: z
    .object({
      enabled: z.boolean().optional(),
      command: z.string().max(500).optional(),
      timeoutSec: z.number().int().min(5).max(75).optional(),
      maxRetries: z.number().int().min(1).max(5).optional()
    })
    .passthrough()
    .optional()
});

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isDirMatchingSession(targetDir, sessLike) {
  if (!targetDir || !sessLike) return false;
  const dirs = [
    sessLike.defaultDir,
    ...(Array.isArray(sessLike.linkedDirs) ? sessLike.linkedDirs : []),
    ...(Array.isArray(sessLike.workspacePaths) ? sessLike.workspacePaths : []),
    sessLike.cwd
  ].filter(Boolean);
  return dirs.some((d) => isPathWithin(targetDir, d) || isPathWithin(d, targetDir));
}

async function detectCurrentNativeSession() {
  const sess = readJsonSafe(path.join(globalDataDir, "last-active-session.json"), null);
  if (!sess?.conversationId) return null;
  // Never propose a tracked worker thread as a new project's Coordinator
  const convMatch = findProjectByConversation(sess.conversationId, globalDataDir);
  if (convMatch?.mapping?.role === "thread") return null;

  let antigravityProjectId = null;
  let convTitle = "";
  if (isConversationApiAvailable(globalDataDir)) {
    try {
      const conv = await getConversation(sess.conversationId, globalDataDir);
      const pid = conv?.metadata?.projectId;
      if (pid && pid !== "outside-of-project") antigravityProjectId = pid;
      convTitle = conv?.annotations?.title || conv?.state?.summary || "";
    } catch {}
  }
  const workspaces = Array.isArray(sess.workspacePaths) ? sess.workspacePaths.filter(Boolean) : [];
  const defaultDir = workspaces[0] || sess.cwd || "";
  const linkedDirs = workspaces.slice(1);

  const allProjects = listProjects(globalDataDir).filter((p) => !p.missing);
  const normDefault = defaultDir ? normalizePathWin(defaultDir) : "";
  const dirOwner = normDefault
    ? allProjects.find((p) => p.defaultDir && normalizePathWin(p.defaultDir) === normDefault) || null
    : null;
  const nativeOwner = antigravityProjectId
    ? allProjects.find((p) => p.antigravityProjectId === antigravityProjectId) || null
    : null;
  const convOwner = convMatch?.project || null;
  const existingOwner = dirOwner || nativeOwner || convOwner || null;

  return {
    conversationId: sess.conversationId,
    antigravityProjectId,
    convTitle,
    defaultDir,
    linkedDirs,
    suggestedName: defaultDir ? path.basename(defaultDir) : convTitle || "新协调者项目",
    updatedAt: sess.updatedAt,
    alreadyRegisteredProject: existingOwner
      ? {
          key: existingOwner.key,
          name: existingOwner.name,
          defaultDir: existingOwner.defaultDir
        }
      : null,
    isCurrentDirRegistered: Boolean(dirOwner)
  };
}

async function syncNativeArchiveOnStatusChange(proj, thread, prevStatus, newStatus) {
  if (!thread?.conversationId) return { attempted: false, synced: null, reason: "no_conversation_id" };
  if (proj.archiveResolvedThreads === false) return { attempted: false, synced: null, reason: "auto_archive_disabled" };
  const enteringResolved = newStatus === "resolved";
  const leavingResolved = prevStatus === "resolved" && newStatus !== "resolved";
  if (!enteringResolved && !leavingResolved) {
    return { attempted: false, synced: null, reason: "status_not_archive_mapped" };
  }
  if (!isConversationApiAvailable(globalDataDir)) {
    return { attempted: true, synced: false, error: "ConversationService unavailable" };
  }
  try {
    await updateConversation(
      thread.conversationId,
      { archived: enteringResolved },
      globalDataDir
    );
    return { attempted: true, synced: true, error: null };
  } catch (e) {
    console.error("[project-hub] archive sync warning:", e.message);
    return { attempted: true, synced: false, error: e.message || "UpdateConversation failed" };
  }
}

async function updateThreadWithRunStateGuard(proj, threadIdOrConvId, patch, { force = false } = {}) {
  const existing =
    getThreadById(proj.defaultDir, threadIdOrConvId) ||
    getThreadByConversationId(proj.defaultDir, threadIdOrConvId);
  if (!existing) {
    return { notFound: true };
  }

  const effectivePatch = { ...patch };
  let liveRunState = null;
  if (
    existing.conversationId &&
    (effectivePatch.status === "resolved" || (existing.status === "resolved" && effectivePatch.status && effectivePatch.status !== "resolved")) &&
    isConversationApiAvailable(globalDataDir)
  ) {
    try {
      const conv = await getConversation(existing.conversationId, globalDataDir);
      liveRunState = conv?.state?.runState || null;
    } catch {
      // Best-effort probe; never block offline local updates
    }
  }

  // P0 Guardrail A: Refuse resolving & archiving a thread that is still actively RUN_STATE_RUNNING unless force=true
  if (effectivePatch.status === "resolved" && liveRunState === "RUN_STATE_RUNNING" && !force) {
    const corrected = updateThreadRecord(proj.defaultDir, existing.id, {
      status: "working",
      waitingReason: ""
    });
    return {
      blockedRunning: true,
      liveRunState,
      archiveSynced: null,
      archiveError: null,
      thread: corrected || existing,
      message: `讨论串「${existing.title}」当前仍在后台运行中（RUN_STATE_RUNNING），已自动校正状态为 working，禁止标为已解决并归档。如需强制归档请传 force=true。`
    };
  }

  // P0 Guardrail B: Reopening a resolved thread that is still RUN_STATE_RUNNING restores "working" instead of forcing "idle"
  if (existing.status === "resolved" && effectivePatch.status === "idle" && liveRunState === "RUN_STATE_RUNNING") {
    effectivePatch.status = "working";
  }

  // Handle explicit Goal cancellation or modes update cleanly
  if (effectivePatch.cancelGoal === true) {
    const prevMeta = existing.modeMeta && typeof existing.modeMeta === "object" ? existing.modeMeta : {};
    const prevGoal = prevMeta.goal && typeof prevMeta.goal === "object" ? prevMeta.goal : {};
    effectivePatch.modeMeta = {
      ...prevMeta,
      goal: {
        ...prevGoal,
        active: false,
        cancelled: true
      }
    };
    delete effectivePatch.cancelGoal;
  } else if (Array.isArray(effectivePatch.modes)) {
    const nextModes = normalizeModesList(effectivePatch.modes);
    effectivePatch.modes = nextModes;
    effectivePatch.modeMeta = buildInitialModeMeta({
      modes: nextModes,
      prevMeta: existing.modeMeta,
      resetGoal: nextModes.includes("goal") && !existing.modes?.includes("goal")
    });
  }

  // Auto-clear stale waitingReason, unread, and active Goal loop when resolving unless explicitly overridden
  if (effectivePatch.status === "resolved") {
    if (effectivePatch.waitingReason === undefined) effectivePatch.waitingReason = "";
    if (effectivePatch.unread === undefined) effectivePatch.unread = false;
    if (existing.modeMeta?.goal?.active && !effectivePatch.modeMeta) {
      effectivePatch.modeMeta = {
        ...existing.modeMeta,
        goal: {
          ...existing.modeMeta.goal,
          active: false
        }
      };
    }
  }

  const updated = updateThreadRecord(proj.defaultDir, existing.id, effectivePatch);
  if (patch.cancelGoal === true && updated) {
    addActivityLog(proj.defaultDir, {
      eventType: "goal_cancelled",
      threadId: updated.id,
      conversationId: updated.conversationId,
      summary: `Goal loop cancelled for '${updated.title}'`
    });
  }
  let archiveSynced = null;
  let archiveError = null;
  if (updated && effectivePatch.status) {
    const archRes = await syncNativeArchiveOnStatusChange(proj, updated, existing.status, effectivePatch.status);
    archiveSynced = archRes.synced;
    archiveError = archRes.error || null;
  }
  if (
    updated &&
    typeof effectivePatch.title === "string" &&
    effectivePatch.title.trim() &&
    updated.title !== existing.title &&
    updated.conversationId &&
    isConversationApiAvailable(globalDataDir)
  ) {
    try {
      await updateConversation(updated.conversationId, { title: updated.title }, globalDataDir);
    } catch (e) {
      console.error("[project-hub] rename sync warning:", e.message);
    }
  }
  return {
    blockedRunning: false,
    liveRunState,
    archiveSynced,
    archiveError,
    thread: updated
  };
}

async function attachNativeProjectCore({
  name,
  defaultDir,
  linkedDirs = [],
  antigravityProjectId = null,
  coordinatorConversationId = null,
  bindAsCoordinator = true,
  coordinatorModel = "inherit",
  threadDefaultModel = "inherit"
}) {
  const { config, paths } = initProject(
    {
      name,
      defaultDir,
      linkedDirs,
      antigravityProjectId: antigravityProjectId || null,
      coordinatorConversationId: bindAsCoordinator ? coordinatorConversationId : null,
      models: { coordinator: coordinatorModel, threadDefault: threadDefaultModel }
    },
    globalDataDir
  );

  let pinned = false;
  if (bindAsCoordinator && coordinatorConversationId) {
    bindCoordinator(config.key, coordinatorConversationId, antigravityProjectId || null, globalDataDir);
    if (isConversationApiAvailable(globalDataDir)) {
      try {
        await updateConversation(
          coordinatorConversationId,
          {
            title: `[协调者] ${config.name}`,
            pinned: true,
            tags: ["project-hub", "coordinator", config.key]
          },
          globalDataDir
        );
        pinned = true;
      } catch (e) {
        console.error("[project-hub] pin coordinator warning:", e.message);
      }
    }
  }
  return { config: requireProject(config.key), hubDir: paths.hubDir, pinned };
}

function requireProject(projectKey) {
  const proj = getProject(projectKey, globalDataDir);
  if (!proj) throw new Error(`Project not found: ${projectKey}`);
  if (proj.missing) throw new Error(`Project folder is missing on disk: ${proj.defaultDir}`);
  return proj;
}

const snapshotFastCache = new Map();
const SNAPSHOT_FAST_TTL_MS = 6000;
const UM_SQLITE_PATH = path.join(
  os.homedir(),
  ".gemini",
  "antigravity",
  "sidecar_data",
  "usage-monitor",
  "panel",
  "data",
  "trajectory_store.sqlite"
);

function computeFastSnapshotPreKey(watchMeta) {
  if (!watchMeta) return "";
  const daemon = readDaemonStatus(globalDataDir);
  const parts = [
    getFileSig(getRegistryPath(globalDataDir)),
    getFileSig(uiPrefsPath),
    getFileSig(path.join(globalDataDir, "update-status.json")),
    daemon.alive ? "1" : "0",
    String(daemon.status?.pid || ""),
    daemon.status?.agentapiFound ? "1" : "0",
    daemon.status?.conversationServiceAvailable ? "1" : "0",
    JSON.stringify(daemon.status?.overlayPrefs || {}),
    getFileSig(UM_SQLITE_PATH),
    getFileSig(`${UM_SQLITE_PATH}-wal`)
  ];

  for (const dir of watchMeta.allProjectDirs || []) {
    const hp = getProjectHubPaths(dir);
    parts.push(getFileSig(hp.projectJson), getFileSig(hp.stateDb), getFileSig(`${hp.stateDb}-wal`));
  }

  if (watchMeta.activeDir) {
    const hp = getProjectHubPaths(watchMeta.activeDir);
    parts.push(
      getFileSig(hp.instructionsMd),
      getFileSig(hp.memoryIndexMd),
      getFileSig(hp.memoryTopicsDir),
      getFileSig(hp.pinnedJson),
      getFileSig(hp.artifactsDir),
      getFileSig(path.join(hp.libraryDir, "artifacts-index.json")),
      getFileSig(hp.dashboardsDir),
      getFileSig(path.join(watchMeta.activeDir, "AGENTS.md")),
      getFileSig(path.join(watchMeta.activeDir, "GEMINI.md")),
      getFileSig(path.join(watchMeta.activeDir, ".agents", "rules")),
      getFileSig(path.join(watchMeta.activeDir, ".agents", "skills")),
      getFileSig(path.join(watchMeta.activeDir, ".gemini", "rules")),
      getFileSig(path.join(watchMeta.activeDir, ".gemini", "skills"))
    );
    for (const extraPath of watchMeta.extraFiles || []) {
      parts.push(getFileSig(extraPath));
    }
  }
  return parts.join("|");
}

function tryFastSnapshotUnchanged(selectedKey, ifNoneMatch) {
  if (!ifNoneMatch) return null;
  const cacheSlot = selectedKey || "__default__";
  const cached = snapshotFastCache.get(cacheSlot);
  if (!cached || cached.snapshotRev !== ifNoneMatch) return null;
  if (Date.now() - cached.ts >= SNAPSHOT_FAST_TTL_MS) return null;
  const curPreKey = computeFastSnapshotPreKey(cached.watchMeta);
  if (curPreKey && curPreKey === cached.preKey) {
    return { unchanged: true, snapshotRev: cached.snapshotRev };
  }
  return null;
}

function buildAppSnapshot(
  selectedKey = null,
  requestedTab = null,
  { requestedThreadId = null, requestedDashboardId = null } = {}
) {
  const daemon = readDaemonStatus(globalDataDir);
  const allProjects = listProjects(globalDataDir).filter((p) => !p.missing);
  const activeProjRaw =
    (selectedKey ? allProjects.find((p) => p.key === selectedKey) : null) ||
    allProjects[0] ||
    null;
  const activeKey = activeProjRaw?.key || null;

  let activeProject = null;
  let activeCounts = null;
  const extraFiles = [];
  if (activeProjRaw) {
    const p = { ...activeProjRaw, missing: false };
    const { threads, routines } = getProjectDbSnapshot(p.defaultDir);
    const mem = getMemoryStatus(p.defaultDir);
    const instr = readInstructions(p.defaultDir);
    const artifacts = listLibraryArtifacts(p.defaultDir, { threads });
    const pinned = readPinnedFiles(p.defaultDir);
    const dashboards = listDashboards(p.defaultDir);
    const gitRepo = isGitRepo(p.defaultDir);
    const customizations = listProjectCustomizations(p);

    // Track individual dashboard & customization files in fast-poll watch list so edits never appear stale
    const hp = getProjectHubPaths(p.defaultDir);
    for (const d of dashboards) {
      if (d?.id) extraFiles.push(path.join(hp.dashboardsDir, `${d.id}.json`));
    }
    for (const r of customizations.rules || []) {
      if (r?.path) extraFiles.push(r.path);
    }
    for (const s of customizations.skills || []) {
      if (s?.path) extraFiles.push(s.path);
    }

    let waitingCount = 0;
    let workingCount = 0;
    let readyCount = 0;
    for (const t of threads) {
      if (t.status === "waiting_on_you" || t.status === "error") waitingCount++;
      else if (t.status === "working") workingCount++;
      else if (t.status === "ready_for_review") readyCount++;
    }
    activeCounts = { waitingCount, workingCount, readyCount };

    let usagePreview = null;
    const subagentByThreadId = new Map();
    try {
      const u = computeProjectUsageSummary(p, { threads, artifacts, pinned });
      usagePreview = {
        inputTokens: u.totals.inputTokens,
        cacheReadTokens: u.totals.cacheReadTokens,
        cacheWriteTokens: u.totals.cacheWriteTokens || 0,
        outputTokens: u.totals.outputTokens,
        totalTokens: u.totals.totalTokens,
        displayCost: u.totals.displayCost,
        currencySymbol: u.currencySymbol,
        usageMonitorInstalled: u.usageMonitorInstalled,
        sqliteBacked: Boolean(u.sqliteBacked),
        subagentCount: u.totals.subagentCount || 0,
        hasUnpricedTokens: Boolean(u.totals.hasUnpricedTokens),
        conversationCount: u.totals.conversationCount
      };
      for (const it of u.items || []) {
        if (it.threadId && it.subagentCount > 0) {
          subagentByThreadId.set(it.threadId, it.subagentCount);
        }
      }
    } catch {}
    const enrichedThreads = threads.map((t) => ({
      ...t,
      subagentCount: subagentByThreadId.get(t.id) || 0
    }));
    activeProject = {
      config: p,
      isGitRepo: gitRepo,
      customizations,
      threads: enrichedThreads,
      instructions: instr,
      memory: mem,
      artifacts,
      pinned,
      dashboards,
      routines,
      usagePreview
    };
  }

  const projectSummaries = allProjects.map((p) => {
    const counts = p.key === activeKey && activeCounts ? activeCounts : getProjectThreadCounts(p.defaultDir);
    return {
      key: p.key,
      name: p.name,
      description: p.description || "",
      icon: p.icon || "folder",
      color: p.color || "#2563eb",
      defaultDir: p.defaultDir,
      coordinatorConversationId: p.coordinatorConversationId || null,
      paused: Boolean(p.paused),
      updatedAt: p.updatedAt || null,
      waitingCount: counts.waitingCount,
      workingCount: counts.workingCount,
      readyCount: counts.readyCount
    };
  });

  const snapCore = {
    version: SERVER_VERSION,
    requestedTab: requestedTab || null,
    requestedThreadId: requestedThreadId || null,
    requestedDashboardId: requestedDashboardId || null,
    pluginUpdate: readPersistedUpdateStatus(globalDataDir, pluginRoot),
    uiPrefs: loadUiPrefs(),
    daemon: {
      alive: daemon.alive,
      pid: daemon.status?.pid || null,
      platform: daemon.status?.platform || process.platform,
      agentapiFound: Boolean(daemon.status?.agentapiFound),
      overlayPrefs: daemon.status?.overlayPrefs || { visible: true, muted: false }
    },
    conversationServiceAvailable: isConversationApiAvailable(globalDataDir),
    projects: projectSummaries,
    activeKey,
    activeProject
  };
  const snapshotRev = crypto
    .createHash("sha1")
    .update(JSON.stringify(snapCore))
    .digest("hex")
    .slice(0, 16);

  if (!requestedTab && !requestedThreadId && !requestedDashboardId) {
    const watchMeta = {
      allProjectDirs: allProjects.map((p) => p.defaultDir).filter(Boolean),
      activeDir: activeProjRaw?.defaultDir || null,
      extraFiles
    };
    const cacheSlot = selectedKey || "__default__";
    if (snapshotFastCache.size > 16) snapshotFastCache.clear();
    snapshotFastCache.set(cacheSlot, {
      preKey: computeFastSnapshotPreKey(watchMeta),
      watchMeta,
      snapshotRev,
      ts: Date.now()
    });
  }

  return {
    snapshotRev,
    ...snapCore
  };
}

async function dispatchThreadCore({
  projectKey,
  title,
  prompt,
  model,
  workDir,
  existingConversationId,
  scopePaths = [],
  modes = [],
  skills = [],
  goalMaxRounds,
  useWorktree = false,
  worktreeBranch = "",
  environmentId = ""
}) {
  const proj = requireProject(projectKey);
  const chosenModel = model || proj.models?.threadDefault || "inherit";
  let chosenDir = workDir || proj.defaultDir;
  let createdBranch = "";
  let createdWorktree = null;
  const cleanScopes = Array.isArray(scopePaths)
    ? scopePaths.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12)
    : [];

  const resolvedModes = resolveThreadModesAndSkills({
    text: prompt,
    modes,
    skills,
    goalMaxRounds,
    projectDefaultDir: proj.defaultDir
  });
  const modeMeta =
    resolvedModes.modes.length > 0 || resolvedModes.skills.length > 0
      ? buildInitialModeMeta({
          modes: resolvedModes.modes,
          skills: resolvedModes.skills,
          goalMaxRounds: resolvedModes.goalMaxRounds,
          resetGoal: true
        })
      : {};
  const modesSummaryLine = formatModesSummaryLine(resolvedModes.modes, resolvedModes.skills);

  const preThreadId = `th_${crypto.randomBytes(5).toString("hex")}`;
  let convId = existingConversationId || null;
  let dispatchMode = "existing";

  // Pre-validate existingConversationId ownership BEFORE creating worktrees or inserting into SQLite
  if (convId) {
    const ownerCheck = findProjectByConversation(convId, globalDataDir);
    if (ownerCheck && ownerCheck.project.key !== proj.key) {
      throw new Error(
        `跨项目会话冲突：对话 ${convId} 已归属项目「${ownerCheck.project.name}」(${ownerCheck.project.key})，禁止纳管至「${proj.key}」。`
      );
    }
    if (ownerCheck?.mapping?.role === "coordinator" || proj.coordinatorConversationId === convId) {
      throw new Error(`会话 ${convId} 是项目「${proj.name}」的协调者主对话，不能作为普通讨论串派发。`);
    }
    const dup = getThreadByConversationId(proj.defaultDir, convId);
    if (dup) {
      throw new Error(`该原生会话已在当前项目中纳管为讨论串「${dup.title}」(${dup.id})`);
    }
  }

  // Feature #3: Optional Git Worktree isolation
  if (useWorktree) {
    createdWorktree = createThreadWorktree(proj.defaultDir, {
      threadId: preThreadId,
      title,
      branchName: worktreeBranch
    });
    chosenDir = createdWorktree.worktreePath;
    createdBranch = createdWorktree.branch;
  }

  // Keep Turn-0 USER_INPUT clean and concise — SessionStart (with PreInvocation race-proof fallback)
  // injects instructions.md, MEMORY.md, topic index, Thread Execution Protocol, and active Execution Modes ONCE.
  const fullPrompt = [
    `[Project Hub 讨论串任务] 项目：${proj.name} (${proj.key})`,
    `任务标题：${title}`,
    `工作目录：${chosenDir}`,
    createdBranch ? `Git Worktree 隔离分支：${createdBranch}（请在上述独立 Worktree 目录内修改与提交，勿改动主目录）` : "",
    modesSummaryLine ? `执行模式：${modesSummaryLine}` : "",
    cleanScopes.length > 0 ? `负责范围（防并行修改冲突）：${cleanScopes.join(", ")}` : "",
    `---\n### 本讨论串具体任务\n${resolvedModes.cleanText}`
  ]
    .filter(Boolean)
    .join("\n\n");

  if (!convId) {
    if (isConversationApiAvailable(globalDataDir)) {
      try {
        const conv = await createConversation({
          projectId: proj.antigravityProjectId || undefined,
          environmentId: environmentId || undefined,
          title,
          model: chosenModel,
          tags: ["project-hub", "thread", proj.key],
          promptText: fullPrompt,
          registerThread: {
            projectKey: proj.key,
            threadId: preThreadId,
            title
          },
          globalDataDir
        });
        convId = conv.id;
        dispatchMode = "conversation_service";
      } catch (err) {
        // Roll back newly created worktree if conversation creation fails so no orphan branches linger
        if (createdWorktree) {
          try {
            removeThreadWorktree(proj.defaultDir, {
              worktreePath: createdWorktree.worktreePath,
              branch: createdWorktree.branch
            });
          } catch {}
        }
        throw err;
      }
    } else {
      dispatchMode = "sidecar_fallback";
    }
  }

  const thread = createThreadRecord(proj.defaultDir, {
    id: preThreadId,
    conversationId: convId,
    title,
    brief: resolvedModes.cleanText,
    model: chosenModel,
    workDir: chosenDir,
    worktreeBranch: createdBranch,
    status: "working",
    statusSummary: resolvedModes.modes.includes("goal") ? "Goal 闭环执行中…" : "已派发，正在执行…",
    scopePaths: cleanScopes,
    modes: resolvedModes.modes,
    modeMeta
  });

  if (convId) {
    registerThreadConversation(proj.key, thread.id, convId, title, globalDataDir);
  } else {
    enqueueEvent(
      {
        type: "create_thread",
        projectKey: proj.key,
        threadId: thread.id,
        title,
        model: chosenModel,
        prompt: fullPrompt
      },
      globalDataDir
    );
  }

  addActivityLog(proj.defaultDir, {
    eventType: "thread_dispatched",
    threadId: thread.id,
    conversationId: convId,
    summary: `Dispatched thread '${title}' (${chosenModel}${createdBranch ? ` | wt:${createdBranch}` : ""}${modesSummaryLine ? ` | ${modesSummaryLine}` : ""})`
  });

  return {
    thread,
    dispatchMode,
    worktree: createdWorktree,
    appliedModes: resolvedModes.modes,
    appliedSkills: resolvedModes.skills.map((s) => s.name),
    modeWarnings: resolvedModes.warnings,
    link: convId ? `conversation://${convId}` : null
  };
}

function handleWorktreeActionCore(proj, threadIdOrConvId, action, { removeAfter = false } = {}) {
  const thread =
    getThreadById(proj.defaultDir, threadIdOrConvId) ||
    getThreadByConversationId(proj.defaultDir, threadIdOrConvId);
  if (!thread) {
    throw new Error(`Thread not found: ${threadIdOrConvId}`);
  }
  const hasWtPath = Boolean(thread.workDir && isPathWithin(thread.workDir, getWorktreesRoot(proj.defaultDir)));
  if (!thread.worktreeBranch && !hasWtPath) {
    throw new Error(`讨论串「${thread.title}」未启用 Git Worktree 隔离。`);
  }

  if (action === "status" || action === "diff") {
    const info = getWorktreeStatusAndDiff(proj.defaultDir, thread.workDir, thread.worktreeBranch);
    return {
      ok: true,
      action,
      threadId: thread.id,
      ...info
    };
  }

  if (action === "merge") {
    const res = mergeThreadWorktree(proj.defaultDir, {
      worktreePath: thread.workDir,
      branch: thread.worktreeBranch,
      removeAfter: Boolean(removeAfter)
    });
    if (res.removed) {
      updateThreadRecord(proj.defaultDir, thread.id, {
        worktreeBranch: "",
        workDir: proj.defaultDir
      });
    }
    addActivityLog(proj.defaultDir, {
      eventType: "worktree_merged",
      threadId: thread.id,
      conversationId: thread.conversationId,
      summary: `Merged worktree branch '${res.branch}' into '${res.baseBranch}'${res.removed ? " (cleaned up)" : ""}`
    });
    return {
      ok: true,
      action: "merge",
      threadId: thread.id,
      ...res
    };
  }

  if (action === "remove") {
    const prevBranch = thread.worktreeBranch;
    const res = removeThreadWorktree(proj.defaultDir, {
      worktreePath: thread.workDir,
      branch: thread.worktreeBranch
    });
    updateThreadRecord(proj.defaultDir, thread.id, {
      worktreeBranch: "",
      workDir: proj.defaultDir
    });
    addActivityLog(proj.defaultDir, {
      eventType: "worktree_removed",
      threadId: thread.id,
      conversationId: thread.conversationId,
      summary: `Removed worktree '${prevBranch || thread.workDir}'`
    });
    return {
      ok: true,
      action: "remove",
      threadId: thread.id,
      ...res
    };
  }

  throw new Error(`Unsupported worktree action: ${action}`);
}

async function sendThreadFollowupCore(
  proj,
  threadIdOrConvId,
  { message, attachments = [], modes = [], skills = [], goalMaxRounds, senderTag = "Project Hub 面板追问" } = {}
) {
  const thread =
    getThreadById(proj.defaultDir, threadIdOrConvId) ||
    getThreadByConversationId(proj.defaultDir, threadIdOrConvId);
  if (!thread) {
    throw new Error(`Thread not found: ${threadIdOrConvId}`);
  }
  if (!thread.conversationId) {
    throw new Error("该讨论串尚未关联原生会话 ID，无法发送追问。");
  }

  const rawMsg = String(message || "").trim();
  if (!rawMsg) {
    throw new Error("追问内容不能为空。");
  }

  const resolvedModes = resolveThreadModesAndSkills({
    text: rawMsg,
    modes,
    skills,
    goalMaxRounds,
    projectDefaultDir: proj.defaultDir
  });
  const cleanMsg = resolvedModes.cleanText;
  const hasNewModesOrSkills = resolvedModes.modes.length > 0 || resolvedModes.skills.length > 0;

  // Automatically unarchive native conversation if thread was resolved & auto-archived
  if (thread.status === "resolved" && isConversationApiAvailable(globalDataDir)) {
    try {
      await updateConversation(thread.conversationId, { archived: false }, globalDataDir);
    } catch {
      // Best-effort
    }
  }

  const patch = {
    status: "working",
    statusSummary: resolvedModes.modes.includes("goal") ? "已激活 Goal 闭环并继续执行…" : "已发送追问，正在处理…",
    waitingReason: "",
    unread: false
  };
  if (hasNewModesOrSkills) {
    const mergedModes = normalizeModesList([...(thread.modes || []), ...resolvedModes.modes]);
    patch.modes = mergedModes;
    patch.modeMeta = {
      ...buildInitialModeMeta({
        modes: mergedModes,
        skills: resolvedModes.skills,
        goalMaxRounds: resolvedModes.goalMaxRounds,
        prevMeta: thread.modeMeta,
        resetGoal: resolvedModes.modes.includes("goal")
      }),
      qualityGateRetries: 0,
      qualityGatePassed: false,
      qualityGateCapReached: false
    };
  } else if (thread.modeMeta?.qualityGateRetries || thread.modeMeta?.qualityGatePassed || thread.modeMeta?.qualityGateCapReached) {
    patch.modeMeta = {
      ...(thread.modeMeta || {}),
      qualityGateRetries: 0,
      qualityGatePassed: false,
      qualityGateCapReached: false
    };
  }

  const updatedThread = updateThreadRecord(proj.defaultDir, thread.id, patch);

  const attachedDirs = Array.isArray(attachments) ? attachments.filter((a) => a.isDir) : [];
  const attachedFiles = Array.isArray(attachments) ? attachments.filter((a) => !a.isDir) : [];
  const attachParts = [];
  if (attachedDirs.length > 0) {
    attachParts.push(
      `[引用文件夹（请用 list_dir / find_by_name 查看）]\n${attachedDirs
        .map((a) => `- ${a.label}: ${a.path}`)
        .join("\n")}`
    );
  }
  if (attachedFiles.length > 0) {
    attachParts.push(
      `[附加/提及文件（请用 read_file 查看）]\n${attachedFiles
        .map((a) => `- ${a.label}: ${a.path}`)
        .join("\n")}`
    );
  }
  const attachBlock = attachParts.length > 0 ? `\n\n${attachParts.join("\n\n")}` : "";
  const modeHeaderLine = hasNewModesOrSkills
    ? `[激活执行模式：${formatModesSummaryLine(resolvedModes.modes, resolvedModes.skills)}]\n`
    : "";

  const { id } = enqueueEvent(
    {
      type: "send_thread_message",
      projectKey: proj.key,
      projectName: proj.name,
      threadId: thread.id,
      conversationId: thread.conversationId,
      title: `追问 · ${thread.title}`,
      message: `[${senderTag}]\n${modeHeaderLine}${cleanMsg}${attachBlock}`
    },
    globalDataDir
  );

  addActivityLog(proj.defaultDir, {
    eventType: "thread_followup_sent",
    threadId: thread.id,
    conversationId: thread.conversationId,
    summary: `Follow-up sent to '${thread.title}'${hasNewModesOrSkills ? ` [${resolvedModes.modes.join(",")}]` : ""}: ${cleanMsg.slice(0, 80)}`
  });

  return {
    eventId: id,
    thread: updatedThread || thread,
    appliedModes: resolvedModes.modes,
    appliedSkills: resolvedModes.skills.map((s) => s.name),
    modeWarnings: resolvedModes.warnings,
    link: `conversation://${thread.conversationId}`
  };
}

// ============================================================================
// MCP APP UI RESOURCE & ENTRYPOINT TOOL (aux_pane + global)
// ============================================================================

server.registerResource(
  "project-hub-app",
  APP_URI,
  {
    title: "Project Hub Workspace UI",
    description: "Claude-style Coordinator Project multi-tab workspace panel",
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
        permissions: {
          clipboardWrite: {}
        }
      }
    }
  },
  async () => {
    const htmlPath = process.env.PROJECT_HUB_APP_HTML || path.join(pluginRoot, "dist", "app.html");
    const html = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, "utf8")
      : `<!doctype html><html><body><h3>Project Hub UI bundle missing</h3><p>Expected: ${escapeHtml(htmlPath)}</p></body></html>`;
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
              permissions: {
                clipboardWrite: {}
              }
            }
          }
        }
      ]
    };
  }
);

server.registerTool(
  "open_project_hub",
  {
    title: "Project Hub",
    description:
      "Open the Project Hub interactive multi-tab control center (Threads, Context, Memory & Settings, and Pinned Live Dashboards) in the side panel or full page. Pass optional threadId or dashboardId to jump the panel directly to a thread or dashboard.",
    inputSchema: {
      projectKey: z.string().optional(),
      tab: z.string().optional(),
      threadId: z.string().optional(),
      dashboardId: z.string().optional()
    },
    _meta: {
      ui: {
        resourceUri: APP_URI
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Project Hub" },
          { type: "global", title: "Project Hub" }
        ]
      }
    }
  },
  async ({ projectKey, tab, threadId, dashboardId } = {}) => {
    try {
      const snap = buildAppSnapshot(projectKey || null, tab || null, {
        requestedThreadId: threadId || null,
        requestedDashboardId: dashboardId || null
      });
      const summary = snap.activeProject
        ? `Opened Project Hub on '${snap.activeProject.config.name}' (${snap.activeProject.threads.length} threads).`
        : `Opened Project Hub (${snap.projects.length} project(s)).`;
      return {
        content: [{ type: "text", text: summary }],
        structuredContent: snap
      };
    } catch (e) {
      return errText(e.message);
    }
  }
);

// ============================================================================
// MODEL-VISIBLE TOOLS
// ============================================================================

server.registerTool(
  "hub_status",
  {
    title: "Project Hub Status",
    description:
      "Inspect Project Hub plugin health: sidecar daemon heartbeat, agentapi availability, ConversationService reachability, and registered projects.",
    inputSchema: {}
  },
  async () => {
    try {
      const daemon = readDaemonStatus(globalDataDir);
      const convCfg = getConversationServiceConfig();
      const projects = listProjects(globalDataDir);
      const payload = {
        globalDataDir,
        daemon,
        conversationService: {
          address: convCfg.address,
          available: isConversationApiAvailable(globalDataDir),
          directEnv: convCfg.available
        },
        projectCount: projects.length,
        projects: projects.map((p) => ({
          key: p.key,
          name: p.name,
          defaultDir: p.defaultDir,
          coordinatorConversationId: p.coordinatorConversationId,
          paused: Boolean(p.paused),
          missing: Boolean(p.missing)
        }))
      };
      return okJson(
        `Project Hub status: daemon=${daemon.alive ? "alive" : "offline"}, projects=${projects.length}`,
        payload
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_ping_daemon",
  {
    title: "Ping Project Hub Daemon",
    description:
      "Send a live ping event through the file queue to the hub-daemon sidecar and wait up to 5 seconds for confirmation.",
    inputSchema: {
      timeoutMs: z.number().int().min(500).max(15000).optional()
    }
  },
  async ({ timeoutMs = 5000 }) => {
    try {
      const { id, filePath: pendingPath } = enqueueEvent(
        { type: "ping_daemon", expiresAt: Date.now() + timeoutMs + 3000 },
        globalDataDir
      );
      const q = getQueuePaths(globalDataDir, { createDirs: false });
      const donePath = path.join(q.done, `${id}.json`);
      const failPath = path.join(q.failed, `${id}.json`);
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        if (fs.existsSync(donePath)) {
          const res = readJsonSafe(donePath, null);
          if (res) {
            return okJson(`hub-daemon responded to ping ${id}.`, {
              ok: true,
              eventId: id,
              result: res.result,
              daemon: readDaemonStatus(globalDataDir)
            });
          }
        }
        if (fs.existsSync(failPath)) {
          const res = readJsonSafe(failPath, null);
          if (res) {
            return errText(`hub-daemon failed ping ${id}: ${JSON.stringify(res.result)}`);
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      try { fs.unlinkSync(pendingPath); } catch {}
      return okJson(`Timed out waiting ${timeoutMs}ms for hub-daemon.`, {
        ok: false,
        eventId: id,
        daemon: readDaemonStatus(globalDataDir)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_attach_current_project",
  {
    title: "Attach Current Native Antigravity Project",
    description:
      "One-step setup: auto-detect the current native Antigravity project (projectId + mounted workspace folders + current conversationId), initialize .project-hub/ inside its default folder, and pin/bind the current conversation as Coordinator.",
    inputSchema: {
      name: z.string().optional(),
      defaultDir: z.string().optional(),
      coordinatorModel: z.string().optional(),
      threadDefaultModel: z.string().optional()
    }
  },
  async ({ name, defaultDir, coordinatorModel = "inherit", threadDefaultModel = "inherit" } = {}) => {
    try {
      const detected = await detectCurrentNativeSession();
      const targetDir = defaultDir || detected?.defaultDir;
      if (!targetDir) {
        return errText(
          "Could not auto-detect a local workspace folder. Open a conversation inside a native Antigravity Project or pass defaultDir explicitly."
        );
      }
      const matchesDetected = Boolean(detected && (!defaultDir || isDirMatchingSession(targetDir, detected)));
      const res = await attachNativeProjectCore({
        name: name || (matchesDetected ? detected?.suggestedName : null) || path.basename(targetDir),
        defaultDir: targetDir,
        linkedDirs: matchesDetected ? detected?.linkedDirs || [] : [],
        antigravityProjectId: matchesDetected ? detected?.antigravityProjectId || null : null,
        coordinatorConversationId: matchesDetected ? detected?.conversationId || null : null,
        bindAsCoordinator: Boolean(matchesDetected && detected?.conversationId),
        coordinatorModel,
        threadDefaultModel
      });
      return okJson(
        `Attached native project '${res.config.name}' (${res.config.key}), antigravityProjectId=${res.config.antigravityProjectId || "none"}, coordinator=${res.config.coordinatorConversationId || "none"}, pinned=${res.pinned}.`,
        res
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_upgrade_project",
  {
    title: "Upgrade Existing Native Project to Coordinator Project",
    description:
      "Claude-style one-step upgrade for an existing Antigravity project: attaches the current native project (if not already attached), binds/pins the current conversation as Coordinator, imports all existing historical conversations in that native project as tracked Project Hub threads, scans existing README/AGENTS docs read-only, writes memory/topics/legacy-history.md, and returns a digest so the Coordinator can initialize MEMORY.md, instructions.md, and the overview dashboard.",
    inputSchema: {
      name: z.string().optional(),
      defaultDir: z.string().optional(),
      coordinatorModel: z.string().optional(),
      threadDefaultModel: z.string().optional(),
      includeArchived: z.boolean().optional(),
      archiveOlderThanDays: z.number().int().min(0).max(3650).optional()
    }
  },
  async ({
    name,
    defaultDir,
    coordinatorModel = "inherit",
    threadDefaultModel = "inherit",
    includeArchived = false,
    archiveOlderThanDays = 14
  } = {}) => {
    try {
      const detected = await detectCurrentNativeSession();
      const targetDir = defaultDir || detected?.defaultDir;
      if (!targetDir) {
        return errText(
          "Could not auto-detect a local workspace folder. Open a conversation inside the existing Antigravity project or pass defaultDir explicitly."
        );
      }
      const matchesDetected = Boolean(detected && (!defaultDir || isDirMatchingSession(targetDir, detected)));
      const attached = await attachNativeProjectCore({
        name: name || (matchesDetected ? detected?.suggestedName : null) || path.basename(targetDir),
        defaultDir: targetDir,
        linkedDirs: matchesDetected ? detected?.linkedDirs || [] : [],
        antigravityProjectId: matchesDetected ? detected?.antigravityProjectId || null : null,
        coordinatorConversationId: matchesDetected ? detected?.conversationId || null : null,
        bindAsCoordinator: Boolean(matchesDetected && detected?.conversationId),
        coordinatorModel,
        threadDefaultModel
      });

      let syncRes = null;
      if (attached.config.antigravityProjectId && attached.config.antigravityProjectId !== "outside-of-project") {
        syncRes = await syncExistingProjectConversations(
          {
            projectKey: attached.config.key,
            includeArchived,
            archiveOlderThanDays,
            writeLegacyDigestTopic: true
          },
          globalDataDir
        );
      }

      const summaryText = syncRes
        ? `Upgraded existing project '${attached.config.name}' (${attached.config.key}): imported ${syncRes.importedCount} legacy conversation(s) (skipped ${syncRes.skippedExistingCount} already tracked), detected ${syncRes.detectedDocs.length} local doc(s).\n\n${syncRes.coordinatorBootstrapPrompt}`
        : `Attached project '${attached.config.name}' (${attached.config.key}), but no native antigravityProjectId was detected to import historical conversations.`;

      return okJson(summaryText, {
        project: attached.config,
        pinned: attached.pinned,
        upgrade: syncRes
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_sync_native_threads",
  {
    title: "Sync Existing Native Project Conversations",
    description:
      "Idempotently import any untracked historical or manually created Antigravity conversations belonging to a linked project into Project Hub threads.",
    inputSchema: {
      projectKey: z.string().min(1),
      includeArchived: z.boolean().optional(),
      archiveOlderThanDays: z.number().int().min(0).max(3650).optional(),
      archiveImportedResolved: z.boolean().optional(),
      writeLegacyDigestTopic: z.boolean().optional()
    }
  },
  async ({
    projectKey,
    includeArchived = false,
    archiveOlderThanDays = 14,
    archiveImportedResolved = true,
    writeLegacyDigestTopic = true
  }) => {
    try {
      const res = await syncExistingProjectConversations(
        { projectKey, includeArchived, archiveOlderThanDays, archiveImportedResolved, writeLegacyDigestTopic },
        globalDataDir
      );
      return okJson(
        `Synced native project '${res.projectName}': imported ${res.importedCount} conversation(s), skipped ${res.skippedExistingCount} already tracked${res.archivedNativeCount > 0 ? `, archived ${res.archivedNativeCount} overdue native conversation(s)` : ""}.`,
        res
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_project_init",
  {
    title: "Initialize Coordinator Project",
    description:
      "Create or register a Coordinator Project backed by a .project-hub hidden directory inside its default local folder.",
    inputSchema: {
      name: z.string().min(1),
      defaultDir: z.string().min(1),
      key: z.string().optional(),
      description: z.string().optional(),
      antigravityProjectId: z.string().optional(),
      coordinatorConversationId: z.string().optional(),
      linkedDirs: z.array(z.string()).optional(),
      coordinatorModel: z.string().optional(),
      threadDefaultModel: z.string().optional()
    }
  },
  async (args) => {
    try {
      const { config, paths } = initProject(
        {
          name: args.name,
          defaultDir: args.defaultDir,
          key: args.key,
          description: args.description,
          antigravityProjectId: args.antigravityProjectId || null,
          coordinatorConversationId: args.coordinatorConversationId || null,
          linkedDirs: args.linkedDirs || [],
          models: {
            coordinator: args.coordinatorModel || "inherit",
            threadDefault: args.threadDefaultModel || "inherit"
          }
        },
        globalDataDir
      );
      return okJson(`Initialized project '${config.name}' (${config.key}) at ${paths.hubDir}`, {
        project: config,
        hubDir: paths.hubDir
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_project_list",
  {
    title: "List Coordinator Projects",
    description: "List all registered Coordinator Projects with active thread counts and memory status.",
    inputSchema: {}
  },
  async () => {
    try {
      const projects = listProjects(globalDataDir).map((p) => {
        if (p.missing) return p;
        const counts = getProjectThreadCounts(p.defaultDir);
        const mem = getMemoryStatus(p.defaultDir);
        return {
          key: p.key,
          name: p.name,
          description: p.description,
          defaultDir: p.defaultDir,
          linkedDirCount: (p.linkedDirs || []).length,
          coordinatorConversationId: p.coordinatorConversationId,
          antigravityProjectId: p.antigravityProjectId,
          paused: Boolean(p.paused),
          models: p.models,
          counts: {
            waiting: counts.waitingCount,
            working: counts.workingCount,
            ready: counts.readyCount,
            idle: counts.idleCount
          },
          memory: {
            indexBytes: mem.index.bytes,
            level: mem.index.level,
            topicCount: mem.topics.length
          }
        };
      });
      return okJson(`Found ${projects.length} project(s).`, { projects });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_project_get",
  {
    title: "Get Coordinator Project Details",
    description: "Retrieve full details of a project by projectKey, folder path, or conversationId.",
    inputSchema: {
      projectKey: z.string().optional(),
      dirPath: z.string().optional(),
      conversationId: z.string().optional()
    }
  },
  async ({ projectKey, dirPath, conversationId }) => {
    try {
      let proj = null;
      if (projectKey) proj = getProject(projectKey, globalDataDir);
      else if (conversationId) proj = findProjectByConversation(conversationId, globalDataDir)?.project;
      else if (dirPath) proj = findProjectByDir(dirPath, globalDataDir);

      if (!proj) return errText("Project not found for given selector.");
      if (proj.missing) return errText(`Project folder is missing on disk: ${proj.defaultDir}`);
      const threads = listThreads(proj.defaultDir, { includeResolved: true });
      const memory = getMemoryStatus(proj.defaultDir);
      const instructions = readInstructions(proj.defaultDir);
      const dashboards = listDashboards(proj.defaultDir);
      return okJson(`Project '${proj.name}' (${proj.key})`, {
        project: proj,
        instructions: { chars: instructions.chars, limitChars: instructions.limitChars },
        memory: {
          indexBytes: memory.index.bytes,
          warnBytes: memory.index.warnBytes,
          softLimitBytes: memory.index.softLimitBytes,
          level: memory.index.level,
          topics: memory.topics
        },
        dashboards,
        threads
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_bind_coordinator",
  {
    title: "Bind Coordinator Conversation",
    description:
      "Bind an Antigravity conversation ID as the project's persistent Coordinator conversation and pin it if ConversationService is available.",
    inputSchema: {
      projectKey: z.string().min(1),
      coordinatorConversationId: z.string().min(1),
      antigravityProjectId: z.string().optional()
    }
  },
  async ({ projectKey, coordinatorConversationId, antigravityProjectId }) => {
    try {
      const cfg = bindCoordinator(
        projectKey,
        coordinatorConversationId,
        antigravityProjectId || null,
        globalDataDir
      );
      let pinned = false;
      if (isConversationApiAvailable(globalDataDir)) {
        try {
          await updateConversation(
            coordinatorConversationId,
            {
              title: `[协调者] ${cfg.name}`,
              pinned: true,
              tags: ["project-hub", "coordinator", projectKey]
            },
            globalDataDir
          );
          pinned = true;
        } catch (e) {
          console.error("[project-hub] pin coordinator failed:", e.message);
        }
      }
      return okJson(`Bound coordinator ${coordinatorConversationId} to project '${cfg.name}'.`, {
        project: cfg,
        pinned
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_project_update",
  {
    title: "Update Project Settings",
    description:
      "Update project metadata, linked local folders, model routing defaults, paused flag, cross-project read allowlist, or notification preferences.",
    inputSchema: {
      projectKey: z.string().min(1),
      patch: PROJECT_PATCH_SCHEMA
    }
  },
  async ({ projectKey, patch }) => {
    try {
      const updated = updateProjectSettings(projectKey, patch, globalDataDir);
      return okJson(`Updated settings for project '${projectKey}'.`, { project: updated });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_instructions_read",
  {
    title: "Read Project Instructions",
    description: "Read the project's standing instructions (.project-hub/instructions.md).",
    inputSchema: { projectKey: z.string().min(1) }
  },
  async ({ projectKey }) => {
    try {
      const proj = requireProject(projectKey);
      const data = readInstructions(proj.defaultDir);
      return okJson(`Instructions for '${proj.name}' (${data.chars}/${data.limitChars} chars):`, data);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_instructions_write",
  {
    title: "Write Project Instructions",
    description: "Replace the project's standing instructions (.project-hub/instructions.md).",
    inputSchema: {
      projectKey: z.string().min(1),
      content: z.string()
    }
  },
  async ({ projectKey, content }) => {
    try {
      const proj = requireProject(projectKey);
      const res = writeInstructions(proj.defaultDir, content);
      return okJson(`Saved instructions for '${proj.name}' (${res.chars}/${res.limitChars} chars).`, res);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_memory_status",
  {
    title: "Get Dual-Tier Project Memory Status",
    description:
      "Get MEMORY.md byte capacity status (ok / almost_full / over_limit) and the full index of topic memory files under memory/topics/.",
    inputSchema: { projectKey: z.string().min(1) }
  },
  async ({ projectKey }) => {
    try {
      const proj = requireProject(projectKey);
      const status = getMemoryStatus(proj.defaultDir);
      return okJson(
        `Memory status for '${proj.name}': MEMORY.md ${status.index.bytes}/${status.index.softLimitBytes} bytes (${status.index.level}), ${status.topics.length} topic file(s).`,
        status
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_memory_read",
  {
    title: "Read Project Memory",
    description: "Read MEMORY.md (omit topicName) or a specific topic memory file from memory/topics/.",
    inputSchema: {
      projectKey: z.string().min(1),
      topicName: z.string().optional()
    }
  },
  async ({ projectKey, topicName }) => {
    try {
      const proj = requireProject(projectKey);
      const data = readMemory(proj.defaultDir, topicName || null);
      if (!data) return errText(`Memory file not found: ${topicName}`);
      return okJson(`Read ${data.filename} (${data.bytes} bytes).`, data);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_memory_write",
  {
    title: "Write Project Memory",
    description:
      "Write or append to MEMORY.md (target='index') or a topic file under memory/topics/ (target='topic', with topicName). Returns updated byte level.",
    inputSchema: {
      projectKey: z.string().min(1),
      target: z.enum(["index", "topic"]).default("index"),
      topicName: z.string().optional(),
      content: z.string(),
      mode: z.enum(["replace", "append"]).default("replace")
    }
  },
  async ({ projectKey, target, topicName, content, mode }) => {
    try {
      const proj = requireProject(projectKey);
      const res = writeMemory(proj.defaultDir, { target, topicName, content, mode });
      addActivityLog(proj.defaultDir, {
        eventType: "memory_updated",
        summary: `Updated ${res.filename} (${res.bytes} bytes)`
      });
      return okJson(
        `Saved ${res.filename} (${res.bytes} bytes). MEMORY.md level: ${res.indexLevel} (${res.indexBytes}/${res.softLimitBytes} bytes).`,
        res
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_memory_delete_topic",
  {
    title: "Delete Memory Topic File",
    description: "Delete a topic markdown file from .project-hub/memory/topics/.",
    inputSchema: {
      projectKey: z.string().min(1),
      topicName: z.string().min(1)
    }
  },
  async ({ projectKey, topicName }) => {
    try {
      const proj = requireProject(projectKey);
      const deleted = deleteMemoryTopic(proj.defaultDir, topicName);
      return okJson(deleted ? `Deleted topic '${topicName}'.` : `Topic '${topicName}' did not exist.`, {
        deleted
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_library_register",
  {
    title: "Register Project Artifact",
    description:
      "Register a produced document/report in the project Library and optionally attach it to a thread card.",
    inputSchema: {
      projectKey: z.string().min(1),
      title: z.string().min(1),
      filePath: z.string().min(1),
      threadId: z.string().optional(),
      copyToLibrary: z.boolean().optional()
    }
  },
  async ({ projectKey, title, filePath, threadId, copyToLibrary = false }) => {
    try {
      const proj = requireProject(projectKey);
      const entry = registerArtifact(proj.defaultDir, {
        title,
        filePath,
        threadId,
        copyToLibrary,
        project: proj
      });
      return okJson(`Registered artifact '${entry.title}' -> ${entry.path}`, { artifact: entry });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_dashboard_list",
  {
    title: "List Project Dashboards",
    description: "List live interactive dashboards in .project-hub/dashboards/.",
    inputSchema: { projectKey: z.string().min(1) }
  },
  async ({ projectKey }) => {
    try {
      const proj = requireProject(projectKey);
      const dashboards = listDashboards(proj.defaultDir);
      return okJson(`Found ${dashboards.length} dashboard(s).`, { dashboards });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_dashboard_get",
  {
    title: "Get Project Dashboard Data",
    description: "Read full JSON data of a live interactive project dashboard.",
    inputSchema: {
      projectKey: z.string().min(1),
      dashboardId: z.string().default("overview")
    }
  },
  async ({ projectKey, dashboardId }) => {
    try {
      const proj = requireProject(projectKey);
      const dash = getDashboard(proj.defaultDir, dashboardId);
      if (!dash) return errText(`Dashboard not found: ${dashboardId}`);
      return okJson(`Dashboard '${dash.title}' v${dash.version}`, { dashboard: dash });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_dashboard_upsert",
  {
    title: "Create or Update Live Project Dashboard",
    description:
      "Create or update a live interactive overview dashboard JSON (milestones, sections, cards, checklists) that auto-refreshes inside the Project Hub panel.",
    inputSchema: {
      projectKey: z.string().min(1),
      dashboardId: z.string().default("overview"),
      data: z.record(z.string(), z.any())
    }
  },
  async ({ projectKey, dashboardId, data }) => {
    try {
      const proj = requireProject(projectKey);
      const saved = upsertDashboard(proj.defaultDir, dashboardId, data);
      return okJson(`Saved dashboard '${saved.title}' (v${saved.version}).`, { dashboard: saved });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_cross_project_read",
  {
    title: "Read Authorized Cross-Project Status & Memory",
    description:
      "Read another project's MEMORY.md, active thread summaries, and dashboards if the target project has granted read access in crossProjectReadAllowlist.",
    inputSchema: {
      callerProjectKey: z.string().min(1),
      targetProjectKey: z.string().min(1),
      topicName: z.string().optional()
    }
  },
  async ({ callerProjectKey, targetProjectKey, topicName }) => {
    try {
      const target = requireProject(targetProjectKey);
      const allow = target.crossProjectReadAllowlist || [];
      if (!allow.includes(callerProjectKey) && !allow.includes("*")) {
        return errText(
          `Cross-project read denied: '${targetProjectKey}' has not allowed '${callerProjectKey}' in crossProjectReadAllowlist.`
        );
      }
      const mem = topicName
        ? readMemory(target.defaultDir, topicName)
        : getMemoryStatus(target.defaultDir);
      const threads = listThreads(target.defaultDir, { includeResolved: false }).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        statusSummary: t.statusSummary,
        updatedAt: t.updatedAt
      }));
      const dashboards = listDashboards(target.defaultDir);
      return okJson(`Cross-project read from '${target.name}' granted.`, {
        targetProject: { key: target.key, name: target.name, defaultDir: target.defaultDir },
        memory: mem,
        activeThreads: threads,
        dashboards
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_dispatch_thread",
  {
    title: "Dispatch Parallel Project Thread",
    description:
      "Create and track an independent persistent worker thread conversation for a project. Automatically inherits project instructions/memory context and registers it for coordinator wakeup. Only dispatch when the user clearly wants task execution (never on casual brainstorming or ambiguous requests without clarifying in 1-2 short lines first).",
    inputSchema: {
      projectKey: z.string().min(1),
      title: z.string().min(1).describe("Concise thread title summarizing the goal."),
      prompt: z
        .string()
        .min(1)
        .describe(
          "Task brief for the worker thread. Faithfully preserve the user's explicit requirements/wording without rewriting or inventing scope; add only minimal essential pointers (file paths, relevant memory/topics/*.md filenames, known pitfalls, and acceptance/redline constraints — What & Constraints). Leave implementation details (How) to the worker after it reads the actual codebase."
        ),
      model: z.string().optional(),
      workDir: z.string().optional(),
      scopePaths: z
        .array(z.string().min(1).max(260))
        .max(12)
        .optional()
        .describe("Optional list of directory/file paths owned by this thread to prevent edit conflicts across parallel threads."),
      modes: z
        .array(z.string().min(1).max(40))
        .max(8)
        .optional()
        .describe(
          "Optional Antigravity execution modes to activate on the worker thread: 'goal' (Stop-hook forced completion audit loop), 'swarm' (ONLY when user explicitly requested Swarm!), 'workflow' (run_workflow deterministic Python orchestration), 'plan', 'boost', 'grill-me', 'teamwork', 'browser', 'learn', 'schedule'. Leading /goal /swarm /workflow /plan tokens in prompt are also auto-extracted."
        ),
      skills: z
        .array(z.string().min(1).max(80))
        .max(6)
        .optional()
        .describe("Optional installed skill names (resolved to SKILL.md paths automatically) for the worker thread to read and follow."),
      goalMaxRounds: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Max Stop-hook forced audit rounds when 'goal' mode is active (default 6)."),
      useWorktree: z
        .boolean()
        .optional()
        .describe("If true, create an isolated Git Worktree branch under .project-hub/worktrees/ for this thread."),
      worktreeBranch: z
        .string()
        .max(120)
        .optional()
        .describe("Optional custom Git branch name when useWorktree=true (defaults to hub/<slug>)."),
      environmentId: z
        .string()
        .max(120)
        .optional()
        .describe("Optional Antigravity native environmentId to pass to CreateConversation."),
      existingConversationId: z.string().optional()
    }
  },
  async (args) => {
    try {
      const res = await dispatchThreadCore(args);
      const modeTag = res.appliedModes?.length ? ` [modes: ${res.appliedModes.join("+")}]` : "";
      const wtTag = res.thread.worktreeBranch ? ` [worktree: ${res.thread.worktreeBranch}]` : "";
      const warnTag = res.modeWarnings?.length ? ` (note: ${res.modeWarnings.join("; ")})` : "";
      return okJson(
        `Dispatched thread '${res.thread.title}' (${res.thread.id})${modeTag}${wtTag}${res.link ? ` -> [${res.thread.title}](${res.link})` : " (queued via sidecar)"}${warnTag}. (Stop hook will auto-wake Coordinator on completion/block — do NOT set polling/schedule timers.)`,
        res
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_worktree_action",
  {
    title: "Inspect, Merge, or Remove Thread Git Worktree",
    description:
      "Check status/diff, merge a thread's isolated Git Worktree branch back into the project's main branch, or remove/cleanup the worktree.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadId: z.string().min(1),
      action: z.enum(["status", "diff", "merge", "remove"]),
      removeAfter: z.boolean().optional()
    }
  },
  async ({ projectKey, threadId, action, removeAfter = false }) => {
    try {
      const proj = requireProject(projectKey);
      const res = handleWorktreeActionCore(proj, threadId, action, { removeAfter });
      return okJson(`Worktree ${action} succeeded for thread ${threadId}.`, res);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_thread_list",
  {
    title: "List Project Threads",
    description: "List threads in a project, optionally filtered by status.",
    inputSchema: {
      projectKey: z.string().min(1),
      status: z.enum(THREAD_STATUSES).optional(),
      includeResolved: z.boolean().optional()
    }
  },
  async ({ projectKey, status, includeResolved = true }) => {
    try {
      const proj = requireProject(projectKey);
      const threads = listThreads(proj.defaultDir, { status, includeResolved });
      return okJson(`Found ${threads.length} thread(s) in '${proj.name}'.`, { threads });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_thread_update",
  {
    title: "Update Thread State",
    description:
      "Update a thread's status, 1-line statusSummary, waitingReason, unread flag, scopePaths, or linked artifacts. Refuses resolving/archiving a thread that is still actively RUN_STATE_RUNNING unless force=true.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadIdOrConversationId: z.string().min(1),
      title: z.string().min(1).max(200).optional(),
      status: z.enum(THREAD_STATUSES).optional(),
      statusSummary: z.string().optional(),
      waitingReason: z.string().optional(),
      unread: z.boolean().optional(),
      pinned: z.boolean().optional(),
      scopePaths: z.array(z.string().min(1).max(260)).max(12).optional(),
      modes: z.array(z.string().min(1).max(40)).max(8).optional(),
      cancelGoal: z.boolean().optional().describe("Set true to cancel an active /goal forced-continuation loop on this thread."),
      force: z.boolean().optional(),
      artifacts: z
        .array(
          z.object({
            title: z.string(),
            path: z.string()
          })
        )
        .optional()
    }
  },
  async ({ projectKey, threadIdOrConversationId, force = false, ...patch }) => {
    try {
      const proj = requireProject(projectKey);
      const res = await updateThreadWithRunStateGuard(proj, threadIdOrConversationId, patch, { force });
      if (res.notFound) return errText(`Thread not found: ${threadIdOrConversationId}`);
      if (res.blockedRunning) return errText(res.message);
      const archNote =
        res.archiveSynced === false
          ? ` (warning: native sidebar archive sync failed: ${res.archiveError || "unknown"})`
          : "";
      return okJson(`Updated thread '${res.thread.title}' -> ${res.thread.status}${archNote}`, {
        thread: res.thread,
        archiveSynced: res.archiveSynced,
        archiveError: res.archiveError
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_send_thread_message",
  {
    title: "Send Follow-Up Message to Existing Project Thread",
    description:
      "Send a follow-up instruction, clarification, or refinement to an EXISTING tracked worker thread (automatically unarchiving if previously resolved and marking it 'working'). Prefer this over hub_dispatch_thread whenever continuing or adjusting an existing thread's topic.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadIdOrConversationId: z.string().min(1).describe("Thread ID (th_...) or native conversationId UUID."),
      message: z
        .string()
        .min(1)
        .max(16000)
        .describe("Concise follow-up instruction preserving the user's intent without micromanaging implementation steps."),
      attachments: z
        .array(
          z.object({
            label: z.string().min(1).max(200),
            path: z.string().min(1).max(1000),
            isDir: z.boolean().optional()
          })
        )
        .max(10)
        .optional(),
      modes: z
        .array(z.string().min(1).max(40))
        .max(8)
        .optional()
        .describe("Optional execution modes to activate on this follow-up ('goal', 'swarm' [only if user explicitly asked], 'plan', 'boost', 'grill-me', 'teamwork', 'browser', 'learn', 'schedule')."),
      skills: z.array(z.string().min(1).max(80)).max(6).optional(),
      goalMaxRounds: z.number().int().min(1).max(20).optional()
    }
  },
  async ({ projectKey, threadIdOrConversationId, message, attachments = [], modes = [], skills = [], goalMaxRounds }) => {
    try {
      const proj = requireProject(projectKey);
      const res = await sendThreadFollowupCore(proj, threadIdOrConversationId, {
        message,
        attachments,
        modes,
        skills,
        goalMaxRounds,
        senderTag: "Project Hub 协调者追加指令"
      });
      const modeTag = res.appliedModes?.length ? ` [modes: ${res.appliedModes.join("+")}]` : "";
      const warnTag = res.modeWarnings?.length ? ` (note: ${res.modeWarnings.join("; ")})` : "";
      return okJson(
        `Queued follow-up to thread '${res.thread.title}' (${res.thread.id})${modeTag} -> [${res.thread.title}](${res.link})${warnTag}.`,
        { ok: true, ...res }
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_thread_read",
  {
    title: "Read Cleaned Thread Transcript",
    description:
      "Read recent cleaned user/assistant turns, compact tool summaries, ask_question alerts, and live runState of a tracked project thread when the callback excerpt is not enough for review.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadIdOrConversationId: z.string().min(1),
      limit: z.number().int().min(5).max(100).optional()
    }
  },
  async ({ projectKey, threadIdOrConversationId, limit = 24 }) => {
    try {
      const proj = requireProject(projectKey);
      const thread =
        getThreadById(proj.defaultDir, threadIdOrConversationId) ||
        getThreadByConversationId(proj.defaultDir, threadIdOrConversationId);
      if (!thread) return errText(`Thread not found: ${threadIdOrConversationId}`);
      const transcript = readThreadTranscript(thread.conversationId, { limit });
      let liveRunState = null;
      if (thread.conversationId && isConversationApiAvailable(globalDataDir)) {
        try {
          const conv = await getConversation(thread.conversationId, globalDataDir);
          liveRunState = conv?.state?.runState || null;
        } catch {}
      }
      return okJson(
        `Read ${transcript.items.length} item(s) from thread '${thread.title}' (status=${thread.status}, liveRunState=${liveRunState || "unknown"}).`,
        { thread, liveRunState, transcript }
      );
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_wake_coordinator",
  {
    title: "Wake Coordinator Conversation via Sidecar",
    description:
      "Queue an automatic cross-conversation callback message for hub-daemon to deliver via `agentapi send-message` to the project's Coordinator (or an explicit targetConversationId).",
    inputSchema: {
      projectKey: z.string().optional(),
      targetConversationId: z.string().optional(),
      title: z.string().optional(),
      message: z.string().min(1),
      force: z.boolean().optional()
    }
  },
  async ({ projectKey, targetConversationId, title, message, force = false }) => {
    try {
      let convId = targetConversationId || null;
      let projName = projectKey || "direct";
      if (projectKey) {
        const proj = requireProject(projectKey);
        projName = proj.name;
        if (!convId) convId = proj.coordinatorConversationId;
      }
      if (!convId) {
        return errText("No targetConversationId or bound coordinatorConversationId found.");
      }
      const { id } = enqueueEvent(
        {
          type: "wake_coordinator",
          projectKey: projectKey || null,
          projectName: projName,
          coordinatorConversationId: convId,
          title: title || `Project Hub · ${projName}`,
          message,
          force
        },
        globalDataDir
      );
      return okJson(`Queued wake_coordinator event ${id} for conversation://${convId}.`, {
        eventId: id,
        coordinatorConversationId: convId
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_notify_user",
  {
    title: "Send Cross-Platform Desktop Alert",
    description:
      "Enqueue a cross-platform desktop notification (Windows Toast + Tray badge/flash, macOS System Notification + Menu Bar status dot, Linux notify-send) through hub-daemon.",
    inputSchema: {
      title: z.string().min(1),
      body: z.string().min(1),
      level: z.enum(["waiting", "done", "error", "info"]).default("waiting"),
      flash: z.boolean().optional(),
      silent: z.boolean().optional()
    }
  },
  async ({ title, body, level, flash, silent }) => {
    try {
      const { id } = enqueueEvent(
        {
          type: "notify_user",
          level,
          title,
          body,
          flash: flash ?? (level === "waiting" || level === "error"),
          silent: Boolean(silent)
        },
        globalDataDir
      );
      return okJson(`Queued desktop alert ${id}: ${title}`, { eventId: id });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_routine_list",
  {
    title: "List Project Scheduled Routines",
    description: "List all cron scheduled routines configured for a project.",
    inputSchema: { projectKey: z.string().min(1) }
  },
  async ({ projectKey }) => {
    try {
      const proj = requireProject(projectKey);
      const routines = listRoutines(proj.defaultDir);
      return okJson(`Found ${routines.length} routine(s) in '${proj.name}'.`, { routines });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_routine_upsert",
  {
    title: "Create or Update Project Routine",
    description:
      "Create or update a 5-field local-timezone cron routine for a project (target='coordinator' wakes the Coordinator; target='new_thread' spawns a tracked thread with optional model).",
    inputSchema: {
      projectKey: z.string().min(1),
      id: z.string().optional(),
      name: z.string().min(1),
      cron: z.string().min(5),
      target: z.enum(["coordinator", "new_thread"]).default("coordinator"),
      model: z.string().optional(),
      prompt: z.string().min(1),
      enabled: z.boolean().optional()
    }
  },
  async ({ projectKey, id, name, cron, target, model, prompt, enabled = true }) => {
    try {
      const proj = requireProject(projectKey);
      const routine = upsertRoutine(proj.defaultDir, { id, name, cron, target, model, prompt, enabled });
      return okJson(`Saved routine '${routine.name}' (${routine.cron} -> ${routine.target}).`, { routine });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_routine_delete",
  {
    title: "Delete Project Routine",
    description: "Delete a scheduled routine by ID.",
    inputSchema: {
      projectKey: z.string().min(1),
      routineId: z.string().min(1)
    }
  },
  async ({ projectKey, routineId }) => {
    try {
      const proj = requireProject(projectKey);
      const deleted = deleteRoutine(proj.defaultDir, routineId);
      return okJson(deleted ? `Deleted routine ${routineId}.` : `Routine ${routineId} not found.`, { deleted });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_routine_run_now",
  {
    title: "Run Project Routine Immediately",
    description: "Manually trigger a project routine immediately via hub-daemon.",
    inputSchema: {
      projectKey: z.string().min(1),
      routineId: z.string().min(1)
    }
  },
  async ({ projectKey, routineId }) => {
    try {
      const proj = requireProject(projectKey);
      const r = getRoutineById(proj.defaultDir, routineId);
      if (!r) return errText(`Routine not found: ${routineId}`);
      const { id } = enqueueEvent({ type: "run_routine_now", projectKey, routineId }, globalDataDir);
      return okJson(`Queued immediate run of routine '${r.name}' (event ${id}).`, { eventId: id, routine: r });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "hub_overlay_control",
  {
    title: "Control Taskbar Tray Icon",
    description: "Show, hide, mute, unmute, or inspect the Windows taskbar notification area icon.",
    inputSchema: {
      action: z.enum(["show", "hide", "mute", "unmute", "status"])
    }
  },
  async ({ action }) => {
    try {
      if (action === "status") {
        const daemon = readDaemonStatus(globalDataDir);
        const state = readJsonSafe(path.join(globalDataDir, "overlay-state.json"), null);
        return okJson("Taskbar tray status", { overlayPrefs: daemon.status?.overlayPrefs, state });
      }
      const { id } = enqueueEvent({ type: "overlay_control", action }, globalDataDir);
      return okJson(`Queued overlay_control(${action}) event ${id}.`, { eventId: id, action });
    } catch (e) {
      return errText(e.message);
    }
  }
);

// ============================================================================
// APP-ONLY TOOLS (visibility: ["app"] — hidden from model context)
// ============================================================================

server.registerTool(
  "app_snapshot",
  {
    title: "App Snapshot",
    description: "Fetch live snapshot for Project Hub UI (pass optional ifNoneMatch=snapshotRev for fast unchanged check).",
    inputSchema: {
      projectKey: z.string().optional(),
      ifNoneMatch: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, ifNoneMatch } = {}) => {
    try {
      const fastHit = tryFastSnapshotUnchanged(projectKey || null, ifNoneMatch);
      if (fastHit) {
        return appOk(fastHit);
      }
      const snap = buildAppSnapshot(projectKey || null);
      if (ifNoneMatch && ifNoneMatch === snap.snapshotRev) {
        return appOk({ unchanged: true, snapshotRev: snap.snapshotRev });
      }
      return appOk(snap);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_detect_current_session",
  {
    title: "App Detect Current Native Session",
    description: "Detect active native Antigravity project folders, projectId, and conversationId.",
    inputSchema: {},
    _meta: APP_ONLY_META
  },
  async () => {
    try {
      const detected = await detectCurrentNativeSession();
      return appOk({ detected });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_init_project",
  {
    title: "App Init Project",
    description: "Initialize a new Coordinator Project from the UI (optionally binding native projectId & Coordinator).",
    inputSchema: {
      name: z.string().min(1),
      defaultDir: z.string().min(1),
      description: z.string().optional(),
      linkedDirs: z.array(z.string()).optional(),
      antigravityProjectId: z.string().optional(),
      coordinatorConversationId: z.string().optional(),
      bindAsCoordinator: z.boolean().optional(),
      importExistingThreads: z.boolean().optional(),
      coordinatorModel: z.string().optional(),
      threadDefaultModel: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async (args) => {
    try {
      // Backend directory-consistency guardrail against stale frontend native-session caches (Issue #9)
      if (args.coordinatorConversationId || args.antigravityProjectId) {
        const lastSess = readJsonSafe(path.join(globalDataDir, "last-active-session.json"), null);
        const lastSessDirs = [
          ...(Array.isArray(lastSess?.workspacePaths) ? lastSess.workspacePaths : []),
          lastSess?.cwd
        ].filter(Boolean);
        if (lastSessDirs.length > 0 && !isDirMatchingSession(args.defaultDir, lastSess)) {
          const sameConv = Boolean(
            args.coordinatorConversationId && lastSess?.conversationId === args.coordinatorConversationId
          );
          let sameNativeProj = false;
          if (!sameConv && args.antigravityProjectId) {
            try {
              const det = await detectCurrentNativeSession();
              sameNativeProj = Boolean(det?.antigravityProjectId && det.antigravityProjectId === args.antigravityProjectId);
            } catch {}
          }
          if (sameConv || sameNativeProj) {
            return errText(
              `目录不一致，已拦截跨项目绑定：传入的原生项目/协调者会话属于「${lastSessDirs[0]}」，与目标目录「${args.defaultDir}」不匹配。请取消关联旧会话后独立创建，或在左侧切换至目标原生项目。`
            );
          }
        }
      }

      const res = await attachNativeProjectCore({
        name: args.name,
        defaultDir: args.defaultDir,
        linkedDirs: args.linkedDirs || [],
        antigravityProjectId: args.antigravityProjectId || null,
        coordinatorConversationId: args.coordinatorConversationId || null,
        bindAsCoordinator: Boolean(args.bindAsCoordinator && args.coordinatorConversationId),
        coordinatorModel: args.coordinatorModel || "inherit",
        threadDefaultModel: args.threadDefaultModel || "inherit"
      });
      if (args.description) {
        updateProjectSettings(res.config.key, { description: args.description }, globalDataDir);
      }
      let importedCount = 0;
      if (args.importExistingThreads && res.config.antigravityProjectId) {
        try {
          const synced = await syncExistingProjectConversations(
            { projectKey: res.config.key, includeArchived: false, archiveOlderThanDays: 14, writeLegacyDigestTopic: true },
            globalDataDir
          );
          importedCount = synced.importedCount;
        } catch (syncErr) {
          console.error("[project-hub] importExistingThreads warning:", syncErr.message);
        }
      }
      return appOk({
        ok: true,
        projectKey: res.config.key,
        pinned: res.pinned,
        importedCount,
        snapshot: buildAppSnapshot(res.config.key)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_update_project",
  {
    title: "App Update Project",
    description: "Update project settings from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      patch: PROJECT_PATCH_SCHEMA
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, patch }) => {
    try {
      updateProjectSettings(projectKey, patch, globalDataDir);
      return appOk({ ok: true, snapshot: buildAppSnapshot(projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_dispatch_thread",
  {
    title: "App Dispatch Thread",
    description: "Dispatch a new thread from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      title: z.string().min(1),
      prompt: z.string().min(1),
      model: z.string().optional(),
      workDir: z.string().optional(),
      scopePaths: z.array(z.string().min(1).max(260)).max(12).optional(),
      modes: z.array(z.string().min(1).max(40)).max(8).optional(),
      skills: z.array(z.string().min(1).max(80)).max(6).optional(),
      goalMaxRounds: z.number().int().min(1).max(20).optional(),
      useWorktree: z.boolean().optional(),
      worktreeBranch: z.string().max(120).optional(),
      environmentId: z.string().max(120).optional()
    },
    _meta: APP_ONLY_META
  },
  async (args) => {
    try {
      const res = await dispatchThreadCore(args);
      return appOk({ ok: true, ...res, snapshot: buildAppSnapshot(args.projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_worktree_action",
  {
    title: "App Git Worktree Action",
    description: "Inspect status/diff, merge, or remove a thread's Git Worktree from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadId: z.string().min(1),
      action: z.enum(["status", "diff", "merge", "remove"]),
      removeAfter: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, threadId, action, removeAfter = false }) => {
    try {
      const proj = requireProject(projectKey);
      const res = handleWorktreeActionCore(proj, threadId, action, { removeAfter });
      if (action === "merge" || action === "remove") {
        return appOk({ ...res, snapshot: buildAppSnapshot(projectKey) });
      }
      return appOk(res);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_read_customization",
  {
    title: "App Read Project Rule or Skill",
    description: "Read a project-scoped rule (AGENTS.md, GEMINI.md, .agents/rules/*, .gemini/rules/*) or skill (.agents/skills/*/SKILL.md) file.",
    inputSchema: {
      projectKey: z.string().min(1),
      filePath: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, filePath }) => {
    try {
      const proj = requireProject(projectKey);
      const item = readProjectCustomization(proj, filePath);
      return appOk({ ok: true, ...item });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_save_customization",
  {
    title: "App Save Project Rule or Skill",
    description: "Create or update a project-scoped rule or skill strictly within AGENTS.md, GEMINI.md, .agents/, or .gemini/.",
    inputSchema: {
      projectKey: z.string().min(1),
      filePath: z.string().optional(),
      kind: z.enum(["rule", "skill"]).optional(),
      name: z.string().optional(),
      content: z.string()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, filePath, kind, name, content }) => {
    try {
      const proj = requireProject(projectKey);
      const item = saveProjectCustomization(proj, { filePath, kind, name, content });
      const customizations = listProjectCustomizations(proj);
      return appOk({ ok: true, item, customizations, snapshot: buildAppSnapshot(projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_update_thread",
  {
    title: "App Update Thread",
    description: "Update thread status / title / pinned / read flag / summary from the UI (guards against archiving RUN_STATE_RUNNING threads).",
    inputSchema: {
      projectKey: z.string().min(1),
      threadId: z.string().min(1),
      title: z.string().min(1).max(200).optional(),
      status: z.enum(THREAD_STATUSES).optional(),
      unread: z.boolean().optional(),
      pinned: z.boolean().optional(),
      statusSummary: z.string().optional(),
      waitingReason: z.string().optional(),
      modes: z.array(z.string().min(1).max(40)).max(8).optional(),
      cancelGoal: z.boolean().optional(),
      force: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, threadId, force = false, ...patch }) => {
    try {
      const proj = requireProject(projectKey);
      const res = await updateThreadWithRunStateGuard(proj, threadId, patch, { force });
      if (res.notFound) return errText(`Thread not found: ${threadId}`);
      if (res.blockedRunning) {
        return appOk({
          ok: false,
          blockedRunning: true,
          message: res.message,
          thread: res.thread,
          snapshot: buildAppSnapshot(projectKey)
        });
      }
      return appOk({
        ok: true,
        thread: res.thread,
        archiveSynced: res.archiveSynced,
        archiveError: res.archiveError,
        snapshot: buildAppSnapshot(projectKey)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_browse_folder",
  {
    title: "App Browse Folder",
    description: "List directory entries inside a project's authorized local folders.",
    inputSchema: {
      projectKey: z.string().min(1),
      dirPath: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, dirPath }) => {
    try {
      const proj = requireProject(projectKey);
      return appOk(browseProjectFolder(proj, dirPath || proj.defaultDir));
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_read_file_preview",
  {
    title: "App Read File Preview",
    description: "Read a text file preview inside a project's authorized folders.",
    inputSchema: {
      projectKey: z.string().min(1),
      filePath: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, filePath }) => {
    try {
      const proj = requireProject(projectKey);
      return appOk(readProjectTextPreview(proj, filePath));
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_toggle_pin",
  {
    title: "App Toggle Pinned Context File",
    description: "Pin or unpin a file/folder in Context tab.",
    inputSchema: {
      projectKey: z.string().min(1),
      filePath: z.string().min(1),
      label: z.string().optional(),
      isDir: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, filePath, label, isDir }) => {
    try {
      const proj = requireProject(projectKey);
      const normTarget = normalizePathWin(filePath);
      const alreadyPinned = readPinnedFiles(proj.defaultDir).some(
        (item) => item?.path && normalizePathWin(item.path) === normTarget
      );
      if (!alreadyPinned && !isPathAllowedInProject(proj, filePath)) {
        const isRegisteredArtifact = listLibraryArtifacts(proj.defaultDir).some(
          (a) => a?.path && normalizePathWin(a.path) === normTarget
        );
        if (!isRegisteredArtifact) {
          return errText("Path is outside this project's authorized folders.");
        }
      }
      const res = togglePinnedFile(proj.defaultDir, { filePath, label, isDir });
      return appOk({ ok: true, ...res });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_save_instructions",
  {
    title: "App Save Instructions",
    description: "Save project instructions.md from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      content: z.string()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, content }) => {
    try {
      const proj = requireProject(projectKey);
      const res = writeInstructions(proj.defaultDir, content);
      return appOk({ ok: true, instructions: res });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_read_memory",
  {
    title: "App Read Memory File",
    description: "Read MEMORY.md or a topic file from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      topicName: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, topicName }) => {
    try {
      const proj = requireProject(projectKey);
      const res = readMemory(proj.defaultDir, topicName || null);
      if (!res) return errText("Memory file not found");
      return appOk(res);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_save_memory",
  {
    title: "App Save Memory File",
    description: "Write MEMORY.md or a topic file from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      target: z.enum(["index", "topic"]),
      topicName: z.string().optional(),
      content: z.string()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, target, topicName, content }) => {
    try {
      const proj = requireProject(projectKey);
      const res = writeMemory(proj.defaultDir, { target, topicName, content, mode: "replace" });
      return appOk({ ok: true, result: res, memory: getMemoryStatus(proj.defaultDir) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_delete_memory_topic",
  {
    title: "App Delete Memory Topic",
    description: "Delete a memory topic file from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      topicName: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, topicName }) => {
    try {
      const proj = requireProject(projectKey);
      deleteMemoryTopic(proj.defaultDir, topicName);
      return appOk({ ok: true, memory: getMemoryStatus(proj.defaultDir) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_get_dashboard",
  {
    title: "App Get Dashboard",
    description: "Load a live interactive dashboard JSON.",
    inputSchema: {
      projectKey: z.string().min(1),
      dashboardId: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, dashboardId }) => {
    try {
      const proj = requireProject(projectKey);
      const dash = getDashboard(proj.defaultDir, dashboardId);
      if (!dash) return errText(`Dashboard not found: ${dashboardId}`);
      return appOk({ dashboard: dash });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_set_dashboard_pinned",
  {
    title: "App Pin or Close Dashboard Tab",
    description: "Pin (open) or unpin (close ×) a dashboard tab in the top tab bar without deleting its data.",
    inputSchema: {
      projectKey: z.string().min(1),
      dashboardId: z.string().min(1),
      pinned: z.boolean()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, dashboardId, pinned }) => {
    try {
      const proj = requireProject(projectKey);
      const dash = setDashboardPinned(proj.defaultDir, dashboardId, pinned);
      return appOk({ ok: true, dashboard: dash, snapshot: buildAppSnapshot(projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_create_dashboard",
  {
    title: "App Create Starter Dashboard",
    description: "Create a starter live interactive project overview dashboard.",
    inputSchema: {
      projectKey: z.string().min(1),
      id: z.string().optional(),
      title: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, id, title }) => {
    try {
      const proj = requireProject(projectKey);
      const dash = createStarterDashboard(proj.defaultDir, {
        projectName: proj.name,
        id: id || "overview",
        title: title || `${proj.name} · 进度总览`
      });
      return appOk({ ok: true, dashboard: dash, snapshot: buildAppSnapshot(projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_toggle_dashboard_check",
  {
    title: "App Toggle Dashboard Checkbox",
    description:
      "Toggle a checklist item inside a live dashboard, persist it, and optionally wake the Coordinator.",
    inputSchema: {
      projectKey: z.string().min(1),
      dashboardId: z.string().min(1),
      cardId: z.string().min(1),
      checkId: z.string().min(1),
      done: z.boolean(),
      alsoWakeDaemon: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, dashboardId, cardId, checkId, done, alsoWakeDaemon = false }) => {
    try {
      const proj = requireProject(projectKey);
      const res = toggleDashboardCheck(proj.defaultDir, { dashboardId, cardId, checkId, done });
      let notifiedDaemon = false;
      if (alsoWakeDaemon && proj.coordinatorConversationId) {
        enqueueEvent(
          {
            type: "wake_coordinator",
            projectKey: proj.key,
            projectName: proj.name,
            coordinatorConversationId: proj.coordinatorConversationId,
            title: `总览打勾 · ${proj.name}`,
            message: res.notifyText,
            force: true
          },
          globalDataDir
        );
        notifiedDaemon = true;
      }
      return appOk({ ok: true, dashboard: res.dashboard, notifyText: res.notifyText, notifiedDaemon });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_wake_coordinator",
  {
    title: "App Wake Coordinator",
    description: "Send a message to the project's Coordinator via hub-daemon (used from global full-page view).",
    inputSchema: {
      projectKey: z.string().min(1),
      title: z.string().optional(),
      message: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, title, message }) => {
    try {
      const proj = requireProject(projectKey);
      if (!proj.coordinatorConversationId) {
        return errText("本项目尚未绑定协调者对话，请先在项目主对话中绑定协调者。");
      }
      const { id } = enqueueEvent(
        {
          type: "wake_coordinator",
          projectKey: proj.key,
          projectName: proj.name,
          coordinatorConversationId: proj.coordinatorConversationId,
          title: title || `Project Hub · ${proj.name}`,
          message,
          force: true
        },
        globalDataDir
      );
      return appOk({ ok: true, eventId: id });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_upsert_routine",
  {
    title: "App Upsert Routine",
    description: "Create or update a scheduled routine from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      id: z.string().optional(),
      name: z.string().min(1),
      cron: z.string().min(5),
      target: z.enum(["coordinator", "new_thread"]).default("coordinator"),
      model: z.string().optional(),
      prompt: z.string().min(1),
      enabled: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, ...args }) => {
    try {
      const proj = requireProject(projectKey);
      const routine = upsertRoutine(proj.defaultDir, args);
      return appOk({ ok: true, routine, snapshot: buildAppSnapshot(projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_delete_routine",
  {
    title: "App Delete Routine",
    description: "Delete a scheduled routine from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      routineId: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, routineId }) => {
    try {
      const proj = requireProject(projectKey);
      deleteRoutine(proj.defaultDir, routineId);
      return appOk({ ok: true, snapshot: buildAppSnapshot(projectKey) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_run_routine_now",
  {
    title: "App Run Routine Now",
    description: "Trigger a scheduled routine immediately from the UI.",
    inputSchema: {
      projectKey: z.string().min(1),
      routineId: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, routineId }) => {
    try {
      const proj = requireProject(projectKey);
      const r = getRoutineById(proj.defaultDir, routineId);
      if (!r) return errText(`Routine not found: ${routineId}`);
      const { id } = enqueueEvent({ type: "run_routine_now", projectKey, routineId }, globalDataDir);
      return appOk({ ok: true, eventId: id });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_tray_control",
  {
    title: "App Control Taskbar Tray & Alerts",
    description: "Control the taskbar tray icon or fire a test notification from UI.",
    inputSchema: {
      action: z.enum(["show", "hide", "mute", "unmute", "test_alert"])
    },
    _meta: APP_ONLY_META
  },
  async ({ action }) => {
    try {
      if (action === "test_alert") {
        const testBody =
          process.platform === "darwin"
            ? "macOS 顶部菜单栏脉冲徽标、系统横幅通知与 Glass 提示音均已触发！"
            : process.platform === "win32"
              ? "任务栏托盘脉冲、窗口闪烁、提示音与 Windows 通知均已触发！"
              : "桌面系统通知与状态刷新均已触发！";
        enqueueEvent(
          {
            type: "notify_user",
            level: "waiting",
            title: "Project Hub · 提醒测试",
            body: testBody,
            flash: true,
            forceFlash: true,
            isTest: true
          },
          globalDataDir
        );
        return appOk({ ok: true });
      }
      enqueueEvent({ type: "overlay_control", action }, globalDataDir);
      return appOk({ ok: true });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_unregister_project",
  {
    title: "App Unregister Project",
    description: "Remove a project from Project Hub's global registry without deleting any local files.",
    inputSchema: {
      projectKey: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey }) => {
    try {
      const res = unregisterProject(projectKey, globalDataDir);
      return appOk({ ...res, snapshot: buildAppSnapshot(null) });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_sync_native_threads",
  {
    title: "App Sync Existing Native Conversations",
    description: "Import existing native Antigravity conversations of a project into Project Hub threads and optionally wake the Coordinator to summarize history into MEMORY.md.",
    inputSchema: {
      projectKey: z.string().min(1),
      includeArchived: z.boolean().optional(),
      archiveOlderThanDays: z.number().int().min(0).max(3650).optional(),
      archiveImportedResolved: z.boolean().optional(),
      wakeCoordinatorToSummarize: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({
    projectKey,
    includeArchived = false,
    archiveOlderThanDays = 14,
    archiveImportedResolved = true,
    wakeCoordinatorToSummarize = false
  }) => {
    try {
      const proj = requireProject(projectKey);
      const res = await syncExistingProjectConversations(
        { projectKey, includeArchived, archiveOlderThanDays, archiveImportedResolved, writeLegacyDigestTopic: true },
        globalDataDir
      );
      if (wakeCoordinatorToSummarize && proj.coordinatorConversationId && (res.importedCount > 0 || res.detectedDocs.length > 0)) {
        enqueueEvent(
          {
            type: "wake_coordinator",
            projectKey: proj.key,
            projectName: proj.name,
            coordinatorConversationId: proj.coordinatorConversationId,
            title: `旧项目升级汇总 · ${proj.name}`,
            message: res.coordinatorBootstrapPrompt,
            force: true
          },
          globalDataDir
        );
      }
      return appOk({
        ok: true,
        ...res,
        snapshot: buildAppSnapshot(projectKey)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_reconcile_resolved_archives",
  {
    title: "App Reconcile Native Sidebar Archives for Resolved Threads",
    description:
      "Scan all resolved threads of a project and archive any that are still unarchived in the native Antigravity sidebar (preserving running threads).",
    inputSchema: {
      projectKey: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey }) => {
    try {
      const res = await reconcileResolvedThreadArchives({ projectKey }, globalDataDir);
      return appOk({
        ...res,
        snapshot: buildAppSnapshot(projectKey)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_get_thread_transcript",
  {
    title: "App Read Thread Conversation Transcript",
    description:
      "Read a tracked thread's local conversation transcript (cleaned user/assistant turns, compact tool summaries, ask_question alerts, and live run state) for the in-panel thread viewer.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadId: z.string().min(1),
      limit: z.number().int().min(5).max(200).optional(),
      lastSignature: z.string().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, threadId, limit = 80, lastSignature }) => {
    try {
      const proj = requireProject(projectKey);
      const thread = getThreadById(proj.defaultDir, threadId);
      if (!thread) return errText(`Thread not found: ${threadId}`);

      const transcript = readThreadTranscript(thread.conversationId, { limit });

      // Clear unread badge automatically once opened in panel
      let currentThread = thread;
      if (thread.unread) {
        currentThread = updateThreadRecord(proj.defaultDir, thread.id, { unread: false }) || thread;
      }

      // Fast short-circuit: skip daemon-proxied GetConversation RPC when unchanged and thread is not actively working!
      if (lastSignature && transcript.signature && lastSignature === transcript.signature && currentThread.status !== "working") {
        return appOk({
          unchanged: true,
          thread: currentThread,
          liveRunState: null,
          transcript: {
            exists: transcript.exists,
            conversationId: transcript.conversationId,
            signature: transcript.signature
          }
        });
      }

      let liveRunState = null;
      if (thread.conversationId && isConversationApiAvailable(globalDataDir)) {
        try {
          const conv = await getConversation(thread.conversationId, globalDataDir);
          liveRunState = conv?.state?.runState || null;
        } catch {
          // Best-effort only
        }
      }

      if (lastSignature && transcript.signature && lastSignature === transcript.signature) {
        return appOk({
          unchanged: true,
          thread: currentThread,
          liveRunState,
          transcript: {
            exists: transcript.exists,
            conversationId: transcript.conversationId,
            signature: transcript.signature
          }
        });
      }

      return appOk({
        thread: currentThread,
        liveRunState,
        transcript
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_send_thread_message",
  {
    title: "App Send Follow-Up Message to Thread",
    description:
      "Send a user follow-up message (with optional attached/mentioned file references) directly into a tracked thread conversation from the Project Hub panel via hub-daemon, automatically unarchiving if previously resolved.",
    inputSchema: {
      projectKey: z.string().min(1),
      threadId: z.string().min(1),
      message: z.string().min(1).max(16000),
      attachments: z
        .array(
          z.object({
            label: z.string().min(1).max(200),
            path: z.string().min(1).max(1000),
            isDir: z.boolean().optional()
          })
        )
        .max(10)
        .optional(),
      modes: z.array(z.string().min(1).max(40)).max(8).optional(),
      skills: z.array(z.string().min(1).max(80)).max(6).optional(),
      goalMaxRounds: z.number().int().min(1).max(20).optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, threadId, message, attachments = [], modes = [], skills = [], goalMaxRounds }) => {
    try {
      const proj = requireProject(projectKey);
      const res = await sendThreadFollowupCore(proj, threadId, {
        message,
        attachments,
        modes,
        skills,
        goalMaxRounds,
        senderTag: "Project Hub 面板追问"
      });

      return appOk({
        ok: true,
        eventId: res.eventId,
        thread: res.thread,
        appliedModes: res.appliedModes,
        appliedSkills: res.appliedSkills,
        modeWarnings: res.modeWarnings,
        snapshot: buildAppSnapshot(projectKey)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_get_project_usage",
  {
    title: "App Get Project Token & Optional Cost Usage",
    description:
      "Compute project-wide and per-thread token usage (Coordinator + all threads) and optional equivalent cost using usage-monitor pricing if installed.",
    inputSchema: {
      projectKey: z.string().min(1),
      refresh: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, refresh = false }) => {
    try {
      const proj = requireProject(projectKey);
      if (refresh) invalidateProjectUsageCache(projectKey);
      const usage = computeProjectUsageSummary(proj, { refresh });
      return appOk({ ok: true, usage });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_get_composer_completions",
  {
    title: "App Get Thread Composer @Mentions & /Commands",
    description:
      "Return project files, memory topics, sibling threads (for @ mentions) and installed skills + built-in prompt commands (for / slash commands) in the in-panel thread composer.",
    inputSchema: {
      projectKey: z.string().min(1)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey }) => {
    try {
      const proj = requireProject(projectKey);
      const data = getThreadComposerCompletions(proj);
      return appOk({ ok: true, ...data });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_stage_thread_attachment",
  {
    title: "App Stage Uploaded File Attachment for Thread",
    description:
      "Save a file or pasted image from the in-panel thread composer into .project-hub/uploads/ so the thread agent can read it cleanly via read_file.",
    inputSchema: {
      projectKey: z.string().min(1),
      filename: z.string().min(1).max(240),
      base64Data: z.string().min(1).max(11_500_000)
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, filename, base64Data }) => {
    try {
      const proj = requireProject(projectKey);
      const staged = stageThreadAttachment(proj.defaultDir, { filename, base64Data });
      return appOk({ ok: true, attachment: staged });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_pick_local_folder",
  {
    title: "App Pick Arbitrary Local Folder via OS Dialog",
    description:
      "Open the native OS folder picker (Windows Explorer IFileOpenDialog / macOS Finder choose folder / Linux zenity) so the user can select any directory on their computer to attach to a thread or link to a project.",
    inputSchema: {
      projectKey: z.string().optional(),
      title: z.string().max(120).optional(),
      initialDir: z.string().max(1000).optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ projectKey, title, initialDir } = {}) => {
    try {
      let initPath = initialDir || "";
      if (!initPath && projectKey) {
        const proj = getProject(projectKey, globalDataDir);
        if (proj?.defaultDir) initPath = proj.defaultDir;
      }
      const res = await pickLocalFolder({
        title: title || "选择要附加的文件夹",
        initialDir: initPath,
        pluginRoot
      });
      return appOk(res);
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_set_ui_prefs",
  {
    title: "App Save UI Preferences",
    description: "Persist UI preferences such as collapsible left sidebar and right inspector state across panel reopens.",
    inputSchema: {
      railCollapsed: z.boolean().optional(),
      inspectorCollapsed: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ railCollapsed, inspectorCollapsed } = {}) => {
    try {
      const patch = {};
      if (railCollapsed !== undefined) patch.railCollapsed = Boolean(railCollapsed);
      if (inspectorCollapsed !== undefined) patch.inspectorCollapsed = Boolean(inspectorCollapsed);
      const uiPrefs = saveUiPrefs(patch);
      return appOk({ ok: true, uiPrefs });
    } catch (e) {
      return errText(e.message);
    }
  }
);

server.registerTool(
  "app_updater_action",
  {
    title: "App Check or Install Plugin Updates",
    description: "Check GitHub for newer Project Hub releases, toggle auto-update preference, trigger a safe one-click hot update, or reload the MCP server.",
    inputSchema: {
      action: z.enum(["check", "install", "set_prefs", "refresh_mcp"]),
      force: z.boolean().optional(),
      autoInstallUpdates: z.boolean().optional()
    },
    _meta: APP_ONLY_META
  },
  async ({ action, force = true, autoInstallUpdates }) => {
    try {
      const daemon = readDaemonStatus(globalDataDir);
      let result;
      if (daemon.alive) {
        const timeoutMs = action === "install" ? 120000 : 25000;
        const rpc = await callDaemonEvent(
          { type: "updater_action", action, force, autoInstallUpdates },
          timeoutMs,
          globalDataDir
        );
        result = rpc.result || {};
      } else {
        result = await handleUpdaterAction(
          { action, force, autoInstallUpdates },
          { globalDataDir, rootDir: pluginRoot }
        );
      }
      return appOk({
        ...result,
        pluginUpdate: readPersistedUpdateStatus(globalDataDir, pluginRoot)
      });
    } catch (e) {
      return errText(e.message);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[project-hub] MCP server v${SERVER_VERSION} ready (globalDataDir=${globalDataDir})`);
