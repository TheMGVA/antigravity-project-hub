import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ensureDir, getProjectHubPaths, nowIso } from "./paths.mjs";
import { parseCron } from "./cron.mjs";

const initializedDbPaths = new Set();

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
  const needsInit = !initializedDbPaths.has(dbPath) || !fs.existsSync(dbPath);
  const db = new DatabaseSync(dbPath);
  // Set busy_timeout FIRST so any concurrent writer/WAL check waits cleanly instead of throwing SQLITE_BUSY
  db.exec("PRAGMA busy_timeout = 8000;");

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
    `);

    // Safe schema migrations for existing state.db files
    const threadCols = db.prepare("PRAGMA table_info(threads)").all().map((c) => c.name);
    if (!threadCols.includes("scope_paths_json")) {
      db.exec("ALTER TABLE threads ADD COLUMN scope_paths_json TEXT NOT NULL DEFAULT '[]'");
    }
    const cols = db.prepare("PRAGMA table_info(routines)").all().map((c) => c.name);
    if (!cols.includes("model")) {
      db.exec("ALTER TABLE routines ADD COLUMN model TEXT NOT NULL DEFAULT 'inherit'");
    }
    if (!cols.includes("last_slot")) {
      db.exec("ALTER TABLE routines ADD COLUMN last_slot TEXT DEFAULT ''");
    }
    initializedDbPaths.add(dbPath);
  }

  return db;
}

function hydrateThread(row) {
  if (!row) return null;
  let artifacts = [];
  let tokenUsage = {};
  let scopePaths = [];
  try { artifacts = JSON.parse(row.artifacts_json || "[]"); } catch {}
  try { tokenUsage = JSON.parse(row.token_usage_json || "{}"); } catch {}
  try {
    const parsed = JSON.parse(row.scope_paths_json || "[]");
    if (Array.isArray(parsed)) scopePaths = parsed.map((s) => String(s || "").trim()).filter(Boolean);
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
    artifacts,
    tokenUsage,
    scopePaths,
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
  scopePaths = []
}) {
  const threadId = id || `th_${crypto.randomBytes(5).toString("hex")}`;
  const now = nowIso();
  const cleanScopes = Array.isArray(scopePaths)
    ? scopePaths.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12)
    : [];
  return withProjectDb(defaultDir, (db) => {
    db.prepare(`
      INSERT INTO threads (
        id, conversation_id, title, brief, model, work_dir, worktree_branch,
        status, status_summary, waiting_reason, unread, artifacts_json, token_usage_json,
        scope_paths_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, '[]', '{}', ?, ?, ?)
    `).run(
      threadId,
      conversationId || null,
      title,
      brief,
      model,
      workDir,
      worktreeBranch,
      status,
      statusSummary,
      JSON.stringify(cleanScopes),
      now,
      now
    );
    const row = db.prepare("SELECT * FROM threads WHERE id = ?").get(threadId);
    return hydrateThread(row);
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
    sql += " ORDER BY updated_at DESC";
    return db.prepare(sql).all(...params).map(hydrateThread);
  });
}

export function updateThreadRecord(defaultDir, threadIdOrConvId, patch) {
  return withProjectDb(defaultDir, (db) => {
    const row = db
      .prepare("SELECT * FROM threads WHERE id = ? OR conversation_id = ?")
      .get(threadIdOrConvId, threadIdOrConvId);
    if (!row) return null;

    const current = hydrateThread(row);
    const nextScopes = Array.isArray(patch.scopePaths)
      ? patch.scopePaths.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12)
      : current.scopePaths || [];
    const next = {
      title: patch.title ?? current.title,
      model: patch.model ?? current.model,
      status: patch.status ?? current.status,
      statusSummary: patch.statusSummary ?? current.statusSummary,
      waitingReason: patch.waitingReason !== undefined ? patch.waitingReason : current.waitingReason,
      unread: patch.unread !== undefined ? (patch.unread ? 1 : 0) : (current.unread ? 1 : 0),
      artifactsJson: JSON.stringify(patch.artifacts ?? current.artifacts),
      tokenUsageJson: JSON.stringify(patch.tokenUsage ?? current.tokenUsage),
      scopePathsJson: JSON.stringify(nextScopes),
      updatedAt: nowIso()
    };

    db.prepare(`
      UPDATE threads
      SET title = ?, model = ?, status = ?, status_summary = ?, waiting_reason = ?,
          unread = ?, artifacts_json = ?, token_usage_json = ?, scope_paths_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      next.title,
      next.model,
      next.status,
      next.statusSummary,
      next.waitingReason,
      next.unread,
      next.artifactsJson,
      next.tokenUsageJson,
      next.scopePathsJson,
      next.updatedAt,
      current.id
    );

    return hydrateThread(db.prepare("SELECT * FROM threads WHERE id = ?").get(current.id));
  });
}

export function addActivityLog(defaultDir, { eventType, threadId = null, conversationId = null, summary = "", payload = {} }) {
  return withProjectDb(defaultDir, (db) => {
    db.prepare(`
      INSERT INTO activity_log (event_type, thread_id, conversation_id, summary, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(eventType, threadId, conversationId, summary, JSON.stringify(payload), nowIso());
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
    const existing = id ? db.prepare("SELECT * FROM routines WHERE id = ?").get(id) : null;
    if (existing) {
      db.prepare(`
        UPDATE routines
        SET name = ?, cron = ?, target = ?, model = ?, prompt = ?, enabled = ?
        WHERE id = ?
      `).run(
        String(name).trim(),
        parsed.raw,
        normalizedTarget,
        model || "inherit",
        String(prompt).trim(),
        enabled ? 1 : 0,
        id
      );
      return hydrateRoutine(db.prepare("SELECT * FROM routines WHERE id = ?").get(id));
    }

    const newId = id || `rt_${crypto.randomBytes(4).toString("hex")}`;
    db.prepare(`
      INSERT INTO routines (id, name, cron, target, model, prompt, enabled, last_run_at, last_slot, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '', ?)
    `).run(
      newId,
      String(name).trim(),
      parsed.raw,
      normalizedTarget,
      model || "inherit",
      String(prompt).trim(),
      enabled ? 1 : 0,
      now
    );
    return hydrateRoutine(db.prepare("SELECT * FROM routines WHERE id = ?").get(newId));
  });
}

export function deleteRoutine(defaultDir, routineId) {
  return withProjectDb(defaultDir, (db) => {
    const res = db.prepare("DELETE FROM routines WHERE id = ?").run(routineId);
    return res.changes > 0;
  });
}

export function markRoutineRan(defaultDir, routineId, slotKey) {
  return withProjectDb(defaultDir, (db) => {
    db.prepare("UPDATE routines SET last_run_at = ?, last_slot = ? WHERE id = ?").run(
      nowIso(),
      slotKey || "",
      routineId
    );
    return hydrateRoutine(db.prepare("SELECT * FROM routines WHERE id = ?").get(routineId));
  });
}
