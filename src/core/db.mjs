import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ensureDir, getProjectHubPaths, normalizePathWin, nowIso } from "./paths.mjs";
import { parseCron } from "./cron.mjs";
import { normalizeModesList } from "./modes.mjs";

const initializedDbPaths = new Set();
const VALID_STATUS_SET = new Set([
  "working",
  "waiting_on_you",
  "ready_for_review",
  "idle",
  "resolved",
  "error"
]);

export const THREAD_STATUSES = [
  "working",
  "waiting_on_you",
  "ready_for_review",
  "idle",
  "resolved",
  "error"
];

export function initProjectDb(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  ensureDir(paths.hubDir);
  const dbPath = paths.stateDb;
  const normDbKey = normalizePathWin(dbPath);
  const needsInit = !initializedDbPaths.has(normDbKey) || !fs.existsSync(dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    // Set busy_timeout FIRST so any concurrent writer/WAL check waits cleanly instead of throwing SQLITE_BUSY
    db.exec("PRAGMA busy_timeout = 8000; PRAGMA synchronous = NORMAL;");

    if (needsInit) {
      db.exec(`
        PRAGMA journal_mode = WAL;

        CREATE TABLE IF NOT EXISTS threads (
          id TEXT PRIMARY KEY,
          conversation_id TEXT UNIQUE,
          title TEXT NOT NULL,
          brief TEXT DEFAULT '',
          model TEXT DEFAULT 'inherit',
          work_dir TEXT DEFAULT '',
          worktree_branch TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'working',
          status_summary TEXT DEFAULT '',
          waiting_reason TEXT DEFAULT '',
          unread INTEGER NOT NULL DEFAULT 0,
          artifacts_json TEXT NOT NULL DEFAULT '[]',
          token_usage_json TEXT NOT NULL DEFAULT '{}',
          scope_paths_json TEXT NOT NULL DEFAULT '[]',
          modes_json TEXT NOT NULL DEFAULT '[]',
          mode_meta_json TEXT NOT NULL DEFAULT '{}',
          pinned INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_threads_status ON threads(status);
        CREATE INDEX IF NOT EXISTS idx_threads_updated ON threads(updated_at DESC);

        CREATE TABLE IF NOT EXISTS routines (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          cron TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT 'coordinator',
          model TEXT NOT NULL DEFAULT 'inherit',
          prompt TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          last_run_at TEXT,
          last_slot TEXT DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS activity_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_type TEXT NOT NULL,
          thread_id TEXT,
          conversation_id TEXT,
          summary TEXT DEFAULT '',
          payload_json TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at DESC);
      `);

      // Safe schema migrations for existing state.db files
      const threadCols = db.prepare("PRAGMA table_info(threads)").all().map((c) => c.name);
      if (!threadCols.includes("scope_paths_json")) {
        db.exec("ALTER TABLE threads ADD COLUMN scope_paths_json TEXT NOT NULL DEFAULT '[]'");
      }
      if (!threadCols.includes("pinned")) {
        db.exec("ALTER TABLE threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
      }
      if (!threadCols.includes("modes_json")) {
        db.exec("ALTER TABLE threads ADD COLUMN modes_json TEXT NOT NULL DEFAULT '[]'");
      }
      if (!threadCols.includes("mode_meta_json")) {
        db.exec("ALTER TABLE threads ADD COLUMN mode_meta_json TEXT NOT NULL DEFAULT '{}'");
      }
      const cols = db.prepare("PRAGMA table_info(routines)").all().map((c) => c.name);
      if (!cols.includes("model")) {
        db.exec("ALTER TABLE routines ADD COLUMN model TEXT NOT NULL DEFAULT 'inherit'");
      }
      if (!cols.includes("last_slot")) {
        db.exec("ALTER TABLE routines ADD COLUMN last_slot TEXT DEFAULT ''");
      }
      initializedDbPaths.add(normDbKey);
    }

    return db;
  } catch (err) {
    try { db.close(); } catch {}
    throw err;
  }
}

function hydrateThread(row) {
  if (!row) return null;
  let artifacts = [];
  let tokenUsage = {};
  let scopePaths = [];
  let modes = [];
  let modeMeta = {};
  try { artifacts = JSON.parse(row.artifacts_json || "[]"); } catch {}
  try { tokenUsage = JSON.parse(row.token_usage_json || "{}"); } catch {}
  try {
    const parsed = JSON.parse(row.scope_paths_json || "[]");
    if (Array.isArray(parsed)) scopePaths = parsed.map((s) => String(s || "").trim()).filter(Boolean);
  } catch {}
  try {
    modes = normalizeModesList(JSON.parse(row.modes_json || "[]"));
  } catch {}
  try {
    const parsedMeta = JSON.parse(row.mode_meta_json || "{}");
    if (parsedMeta && typeof parsedMeta === "object" && !Array.isArray(parsedMeta)) {
      modeMeta = parsedMeta;
    }
  } catch {}
  return {
    id: row.id,
    conversationId: row.conversation_id,
    title: row.title,
    brief: row.brief,
    model: row.model,
    workDir: row.work_dir,
    worktreeBranch: row.worktree_branch,
    status: row.status,
    statusSummary: row.status_summary,
    waitingReason: row.waiting_reason,
    unread: Boolean(row.unread),
    pinned: Boolean(row.pinned),
    artifacts,
    tokenUsage,
    scopePaths,
    modes,
    modeMeta,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function withProjectDb(defaultDir, fn) {
  const db = initProjectDb(defaultDir);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export function createThreadRecord(defaultDir, {
  id,
  conversationId,
  title,
  brief = "",
  model = "inherit",
  workDir = "",
  worktreeBranch = "",
  status = "working",
  statusSummary = "已启动，正在执行任务…",
  unread = false,
  pinned = false,
  tokenUsage = {},
  scopePaths = [],
  modes = [],
  modeMeta = {}
}) {
  const threadId = id || `th_${crypto.randomBytes(5).toString("hex")}`;
  const now = nowIso();
  const cleanScopes = Array.isArray(scopePaths)
    ? scopePaths.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12)
    : [];
  const cleanModes = normalizeModesList(modes);
  const safeModeMeta = modeMeta && typeof modeMeta === "object" && !Array.isArray(modeMeta) ? modeMeta : {};
  const safeStatus = VALID_STATUS_SET.has(status) ? status : "working";
  const tokenUsageJson = JSON.stringify(tokenUsage && typeof tokenUsage === "object" ? tokenUsage : {});
  return withProjectDb(defaultDir, (db) => {
    if (conversationId) {
      const existing = db.prepare("SELECT id, title FROM threads WHERE conversation_id = ?").get(conversationId);
      if (existing) {
        throw new Error(`该原生会话已在当前项目中纳管为讨论串「${existing.title}」(${existing.id})`);
      }
    }
    db.prepare(`
      INSERT INTO threads (
        id, conversation_id, title, brief, model, work_dir, worktree_branch,
        status, status_summary, waiting_reason, unread, pinned, artifacts_json, token_usage_json,
        scope_paths_json, modes_json, mode_meta_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, '[]', ?, ?, ?, ?, ?, ?)
    `).run(
      threadId,
      conversationId || null,
      title,
      brief,
      model,
      workDir,
      worktreeBranch,
      safeStatus,
      statusSummary,
      unread ? 1 : 0,
      pinned ? 1 : 0,
      tokenUsageJson,
      JSON.stringify(cleanScopes),
      JSON.stringify(cleanModes),
      JSON.stringify(safeModeMeta),
      now,
      now
    );
    const row = db.prepare("SELECT * FROM threads WHERE id = ?").get(threadId);
    return hydrateThread(row);
  });
}

export function getProjectThreadCounts(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  if (!fs.existsSync(paths.stateDb)) {
    return { waitingCount: 0, workingCount: 0, readyCount: 0, idleCount: 0 };
  }
  return withProjectDb(defaultDir, (db) => {
    const rows = db
      .prepare("SELECT status, COUNT(*) AS cnt FROM threads WHERE status != 'resolved' GROUP BY status")
      .all();
    let waitingCount = 0;
    let workingCount = 0;
    let readyCount = 0;
    let idleCount = 0;
    for (const r of rows) {
      const n = Number(r.cnt || 0);
      if (r.status === "waiting_on_you" || r.status === "error") waitingCount += n;
      else if (r.status === "working") workingCount += n;
      else if (r.status === "ready_for_review") readyCount += n;
      else if (r.status === "idle") idleCount += n;
    }
    return { waitingCount, workingCount, readyCount, idleCount };
  });
}

export function getProjectDbSnapshot(defaultDir) {
  return withProjectDb(defaultDir, (db) => {
    const threads = db
      .prepare("SELECT * FROM threads ORDER BY pinned DESC, updated_at DESC")
      .all()
      .map(hydrateThread);
    const routines = db
      .prepare("SELECT * FROM routines ORDER BY created_at DESC")
      .all()
      .map(hydrateRoutine);
    return { threads, routines };
  });
}

export function getThreadById(defaultDir, threadId) {
  return withProjectDb(defaultDir, (db) => {
    const row = db.prepare("SELECT * FROM threads WHERE id = ?").get(threadId);
    return hydrateThread(row);
  });
}

export function getThreadByConversationId(defaultDir, conversationId) {
  return withProjectDb(defaultDir, (db) => {
    const row = db.prepare("SELECT * FROM threads WHERE conversation_id = ?").get(conversationId);
    return hydrateThread(row);
  });
}

export function listThreads(defaultDir, { status, includeResolved = true } = {}) {
  return withProjectDb(defaultDir, (db) => {
    let sql = "SELECT * FROM threads";
    const params = [];
    if (status) {
      sql += " WHERE status = ?";
      params.push(status);
    } else if (!includeResolved) {
      sql += " WHERE status != 'resolved'";
    }
    sql += " ORDER BY pinned DESC, updated_at DESC";
    return db.prepare(sql).all(...params).map(hydrateThread);
  });
}

export function updateThreadRecord(defaultDir, threadIdOrConvId, patch = {}) {
  return withProjectDb(defaultDir, (db) => {
    db.exec("BEGIN IMMEDIATE;");
    try {
      const row = db
        .prepare("SELECT id FROM threads WHERE id = ? OR conversation_id = ?")
        .get(threadIdOrConvId, threadIdOrConvId);
      if (!row) {
        db.exec("COMMIT;");
        return null;
      }

      const sets = [];
      const params = [];
      let isSubstantiveChange = patch.touchUpdatedAt === true;

      if (typeof patch.title === "string" && patch.title.trim()) {
        sets.push("title = ?");
        params.push(patch.title.trim().slice(0, 200));
        isSubstantiveChange = true;
      }
      if (patch.conversationId !== undefined) {
        sets.push("conversation_id = ?");
        params.push(patch.conversationId || null);
        isSubstantiveChange = true;
      }
      if (patch.model !== undefined) {
        sets.push("model = ?");
        params.push(String(patch.model || "inherit"));
        isSubstantiveChange = true;
      }
      if (patch.workDir !== undefined) {
        sets.push("work_dir = ?");
        params.push(String(patch.workDir ?? ""));
        isSubstantiveChange = true;
      }
      if (patch.worktreeBranch !== undefined) {
        sets.push("worktree_branch = ?");
        params.push(String(patch.worktreeBranch ?? ""));
        isSubstantiveChange = true;
      }
      if (patch.status !== undefined) {
        if (!VALID_STATUS_SET.has(patch.status)) {
          throw new Error(`Invalid thread status: ${patch.status}`);
        }
        sets.push("status = ?");
        params.push(patch.status);
        isSubstantiveChange = true;
      }
      if (patch.statusSummary !== undefined) {
        sets.push("status_summary = ?");
        params.push(String(patch.statusSummary ?? ""));
        isSubstantiveChange = true;
      }
      if (patch.waitingReason !== undefined) {
        sets.push("waiting_reason = ?");
        params.push(String(patch.waitingReason ?? ""));
        isSubstantiveChange = true;
      }
      if (patch.unread !== undefined) {
        sets.push("unread = ?");
        params.push(patch.unread ? 1 : 0);
      }
      if (patch.pinned !== undefined) {
        sets.push("pinned = ?");
        params.push(patch.pinned ? 1 : 0);
      }
      if (patch.artifacts !== undefined) {
        sets.push("artifacts_json = ?");
        params.push(JSON.stringify(Array.isArray(patch.artifacts) ? patch.artifacts : []));
        isSubstantiveChange = true;
      }
      if (patch.tokenUsage !== undefined) {
        sets.push("token_usage_json = ?");
        params.push(JSON.stringify(patch.tokenUsage && typeof patch.tokenUsage === "object" ? patch.tokenUsage : {}));
        isSubstantiveChange = true;
      }
      if (Array.isArray(patch.scopePaths)) {
        const cleanScopes = patch.scopePaths.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12);
        sets.push("scope_paths_json = ?");
        params.push(JSON.stringify(cleanScopes));
        isSubstantiveChange = true;
      }
      if (Array.isArray(patch.modes)) {
        sets.push("modes_json = ?");
        params.push(JSON.stringify(normalizeModesList(patch.modes)));
        isSubstantiveChange = true;
      }
      if (patch.modeMeta && typeof patch.modeMeta === "object" && !Array.isArray(patch.modeMeta)) {
        sets.push("mode_meta_json = ?");
        params.push(JSON.stringify(patch.modeMeta));
        isSubstantiveChange = true;
      }
      if (isSubstantiveChange) {
        sets.push("updated_at = ?");
        params.push(nowIso());
      }

      if (sets.length > 0) {
        params.push(row.id);
        db.prepare(`UPDATE threads SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      }

      const updated = hydrateThread(db.prepare("SELECT * FROM threads WHERE id = ?").get(row.id));
      db.exec("COMMIT;");
      return updated;
    } catch (err) {
      try { db.exec("ROLLBACK;"); } catch {}
      throw err;
    }
  });
}

export function addActivityLog(defaultDir, { eventType, threadId = null, conversationId = null, summary = "", payload = {} }) {
  return withProjectDb(defaultDir, (db) => {
    const info = db.prepare(`
      INSERT INTO activity_log (event_type, thread_id, conversation_id, summary, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(eventType, threadId, conversationId, summary, JSON.stringify(payload), nowIso());
    const lastId = Number(info?.lastInsertRowid || 0);
    if (lastId > 1000 && lastId % 100 === 0) {
      db.prepare("DELETE FROM activity_log WHERE id <= ?").run(lastId - 1000);
    }
  });
}

function hydrateRoutine(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    cron: row.cron,
    target: row.target || "coordinator",
    model: row.model || "inherit",
    prompt: row.prompt,
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at || null,
    lastSlot: row.last_slot || "",
    createdAt: row.created_at
  };
}

export function listRoutines(defaultDir) {
  return withProjectDb(defaultDir, (db) => {
    return db.prepare("SELECT * FROM routines ORDER BY created_at DESC").all().map(hydrateRoutine);
  });
}

export function getRoutineById(defaultDir, routineId) {
  return withProjectDb(defaultDir, (db) => {
    const row = db.prepare("SELECT * FROM routines WHERE id = ?").get(routineId);
    return hydrateRoutine(row);
  });
}

export function upsertRoutine(defaultDir, {
  id,
  name,
  cron,
  target = "coordinator",
  model = "inherit",
  prompt,
  enabled = true
}) {
  if (!name || !String(name).trim()) throw new Error("Routine name is required");
  if (!prompt || !String(prompt).trim()) throw new Error("Routine prompt is required");
  const parsed = parseCron(cron); // validates 5-field cron expression
  const normalizedTarget = target === "new_thread" ? "new_thread" : "coordinator";
  const now = nowIso();

  return withProjectDb(defaultDir, (db) => {
    const routineId = id || `rt_${crypto.randomBytes(4).toString("hex")}`;
    db.prepare(`
      INSERT INTO routines (id, name, cron, target, model, prompt, enabled, last_run_at, last_slot, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '', ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        cron = excluded.cron,
        target = excluded.target,
        model = excluded.model,
        prompt = excluded.prompt,
        enabled = excluded.enabled
    `).run(
      routineId,
      String(name).trim(),
      parsed.raw,
      normalizedTarget,
      model || "inherit",
      String(prompt).trim(),
      enabled ? 1 : 0,
      now
    );
    return hydrateRoutine(db.prepare("SELECT * FROM routines WHERE id = ?").get(routineId));
  });
}

export function deleteRoutine(defaultDir, routineId) {
  return withProjectDb(defaultDir, (db) => {
    const res = db.prepare("DELETE FROM routines WHERE id = ?").run(routineId);
    return res.changes > 0;
  });
}

export function claimRoutineSlot(defaultDir, routineId, slotKey) {
  if (!slotKey) return true;
  return withProjectDb(defaultDir, (db) => {
    const res = db
      .prepare("UPDATE routines SET last_run_at = ?, last_slot = ? WHERE id = ? AND COALESCE(last_slot, '') != ?")
      .run(nowIso(), slotKey, routineId, slotKey);
    return res.changes > 0;
  });
}

export function markRoutineRan(defaultDir, routineId, slotKey) {
  return withProjectDb(defaultDir, (db) => {
    if (slotKey) {
      db.prepare("UPDATE routines SET last_run_at = ?, last_slot = ? WHERE id = ?").run(
        nowIso(),
        slotKey,
        routineId
      );
    } else {
      // Preserve existing last_slot on manual run_routine_now so scheduled cron won't double-fire in the same minute
      db.prepare("UPDATE routines SET last_run_at = ? WHERE id = ?").run(nowIso(), routineId);
    }
    return hydrateRoutine(db.prepare("SELECT * FROM routines WHERE id = ?").get(routineId));
  });
}
