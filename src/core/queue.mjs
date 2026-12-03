import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDir, nowIso, readJsonSafe, resolveGlobalDataDir, writeJsonAtomic } from "./paths.mjs";

export function getQueuePaths(globalDataDir) {
  const root = resolveGlobalDataDir(globalDataDir);
  return {
    root,
    pending: ensureDir(path.join(root, "queue", "pending")),
    done: ensureDir(path.join(root, "queue", "done")),
    failed: ensureDir(path.join(root, "queue", "failed")),
    daemonStatus: path.join(root, "daemon-status.json")
  };
}

export function enqueueEvent(event, globalDataDir) {
  const q = getQueuePaths(globalDataDir);
  const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const record = {
    id,
    createdAt: nowIso(),
    attempts: 0,
    ...event
  };
  const filePath = path.join(q.pending, `${id}.json`);
  writeJsonAtomic(filePath, record);
  return { id, filePath, record };
}

export async function callDaemonEvent(event, timeoutMs = 10000, globalDataDir) {
  const { id } = enqueueEvent(event, globalDataDir);
  const q = getQueuePaths(globalDataDir);
  const donePath = path.join(q.done, `${id}.json`);
  const failPath = path.join(q.failed, `${id}.json`);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (fs.existsSync(donePath)) {
      const data = readJsonSafe(donePath, {});
      return { ok: true, id, result: data.result };
    }
    if (fs.existsSync(failPath)) {
      const data = readJsonSafe(failPath, {});
      throw new Error(data?.result?.error || `Daemon failed event ${event.type}`);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for hub-daemon on ${event.type}`);
}

export function listPendingEventFiles(globalDataDir) {
  const q = getQueuePaths(globalDataDir);
  return fs
    .readdirSync(q.pending)
    .filter((f) => f.endsWith(".json") && !f.includes(".tmp."))
    .sort()
    .map((f) => path.join(q.pending, f));
}

export function archiveEventFile(filePath, ok, result = {}, globalDataDir) {
  const q = getQueuePaths(globalDataDir);
  const base = path.basename(filePath);
  const targetDir = ok ? q.done : q.failed;
  const record = readJsonSafe(filePath, { id: base });
  const enriched = {
    ...record,
    finishedAt: nowIso(),
    ok,
    result
  };
  writeJsonAtomic(path.join(targetDir, base), enriched);
  try {
    fs.unlinkSync(filePath);
  } catch {}
}

export function writeDaemonStatus(status, globalDataDir) {
  const q = getQueuePaths(globalDataDir);
  writeJsonAtomic(q.daemonStatus, {
    ...status,
    heartbeatAt: nowIso()
  });
}

export function readDaemonStatus(globalDataDir) {
  const q = getQueuePaths(globalDataDir);
  const st = readJsonSafe(q.daemonStatus, null);
  if (!st) return { alive: false, status: null };
  const ageMs = Date.now() - new Date(st.heartbeatAt || 0).getTime();
  return {
    alive: ageMs < 15000,
    ageMs,
    status: st
  };
}

export function pruneRuntimeStorage(globalDataDir, { maxDone = 250, maxFailed = 100, sessionMaxAgeDays = 14 } = {}) {
  const q = getQueuePaths(globalDataDir);
  let removed = 0;

  const pruneKeepNewest = (dir, maxKeep) => {
    try {
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json") && !f.includes(".tmp."))
        .sort(); // timestamp-prefixed filenames sort oldest -> newest
      if (files.length <= maxKeep) return;
      const toDelete = files.slice(0, files.length - maxKeep);
      for (const f of toDelete) {
        try {
          fs.unlinkSync(path.join(dir, f));
          removed++;
        } catch {}
      }
    } catch {}
  };

  pruneKeepNewest(q.done, maxDone);
  pruneKeepNewest(q.failed, maxFailed);

  // Prune old session memory snapshots (> sessionMaxAgeDays)
  const sessionsDir = path.join(q.root, "sessions");
  const sessionCutoff = Date.now() - sessionMaxAgeDays * 86400000;
  try {
    if (fs.existsSync(sessionsDir)) {
      for (const f of fs.readdirSync(sessionsDir)) {
        const full = path.join(sessionsDir, f);
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.mtimeMs < sessionCutoff) {
            fs.unlinkSync(full);
            removed++;
          }
        } catch {}
      }
    }
  } catch {}

  // Sweep stale orphan .tmp.* files older than 1 hour
  const tmpCutoff = Date.now() - 3600000;
  for (const dir of [q.root, q.pending, q.done, q.failed, sessionsDir]) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!f.includes(".tmp.")) continue;
        const full = path.join(dir, f);
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.mtimeMs < tmpCutoff) {
            fs.unlinkSync(full);
            removed++;
          }
        } catch {}
      }
    } catch {}
  }

  return { removed };
}
