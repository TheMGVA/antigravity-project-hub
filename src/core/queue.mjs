import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDir, nowIso, readJsonSafe, resolveGlobalDataDir, writeJsonAtomic } from "./paths.mjs";

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

function unlinkRetrySync(filePath) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.unlinkSync(filePath);
      return true;
    } catch (e) {
      if (e && e.code === "ENOENT") return true;
      if (e && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES")) {
        sleepSync(15 * (attempt + 1));
        continue;
      }
      return false;
    }
  }
  return false;
}

export function getQueuePaths(globalDataDir, { createDirs = true } = {}) {
  const root = resolveGlobalDataDir(globalDataDir);
  const pending = path.join(root, "queue", "pending");
  const done = path.join(root, "queue", "done");
  const failed = path.join(root, "queue", "failed");
  if (createDirs) {
    ensureDir(pending);
    ensureDir(done);
    ensureDir(failed);
  }
  return {
    root,
    pending,
    done,
    failed,
    daemonStatus: path.join(root, "daemon-status.json")
  };
}

export function enqueueEvent(event, globalDataDir) {
  const q = getQueuePaths(globalDataDir, { createDirs: true });
  const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const record = {
    ...event,
    id,
    createdAt: nowIso(),
    attempts: 0
  };
  const filePath = path.join(q.pending, `${id}.json`);
  writeJsonAtomic(filePath, record);
  return { id, filePath, record };
}

export async function callDaemonEvent(event, timeoutMs = 10000, globalDataDir) {
  const { id, filePath: pendingPath } = enqueueEvent(
    { ...event, expiresAt: Date.now() + timeoutMs + 5000 },
    globalDataDir
  );
  const q = getQueuePaths(globalDataDir, { createDirs: false });
  const donePath = path.join(q.done, `${id}.json`);
  const failPath = path.join(q.failed, `${id}.json`);
  const deadline = Date.now() + timeoutMs;

  const checkResult = () => {
    if (fs.existsSync(donePath)) {
      const data = readJsonSafe(donePath, null);
      if (data && typeof data === "object") {
        return { done: true, ok: true, id, result: data.result };
      }
    }
    if (fs.existsSync(failPath)) {
      const data = readJsonSafe(failPath, null);
      if (data && typeof data === "object") {
        return { done: true, ok: false, error: data?.result?.error || `Daemon failed event ${event.type}` };
      }
    }
    return null;
  };

  while (Date.now() < deadline) {
    const r = checkResult();
    if (r) {
      if (r.ok) return { ok: true, id: r.id, result: r.result };
      throw new Error(r.error);
    }
    await new Promise((res) => setTimeout(res, 60));
  }

  // Final check after loop exit before declaring timeout
  const finalCheck = checkResult();
  if (finalCheck) {
    if (finalCheck.ok) return { ok: true, id: finalCheck.id, result: finalCheck.result };
    throw new Error(finalCheck.error);
  }

  // Cancel unpicked pending event on timeout so a retry won't cause duplicate execution
  unlinkRetrySync(pendingPath);
  throw new Error(`Timed out waiting for hub-daemon on ${event.type}`);
}

export function listPendingEventFiles(globalDataDir) {
  const q = getQueuePaths(globalDataDir, { createDirs: false });
  if (!fs.existsSync(q.pending)) return [];
  return fs
    .readdirSync(q.pending)
    .filter((f) => f.endsWith(".json") && !f.includes(".tmp."))
    .sort()
    .map((f) => path.join(q.pending, f));
}

export function archiveEventFile(filePath, ok, result = {}, globalDataDir) {
  const q = getQueuePaths(globalDataDir, { createDirs: true });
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
  unlinkRetrySync(filePath);
}

export function writeDaemonStatus(status, globalDataDir) {
  const q = getQueuePaths(globalDataDir, { createDirs: false });
  writeJsonAtomic(q.daemonStatus, {
    ...status,
    heartbeatAt: nowIso()
  });
}

export function readDaemonStatus(globalDataDir) {
  const q = getQueuePaths(globalDataDir, { createDirs: false });
  const st = readJsonSafe(q.daemonStatus, null);
  if (!st) return { alive: false, status: null };
  const ageMs = Date.now() - new Date(st.heartbeatAt || 0).getTime();
  return {
    alive: Number.isFinite(ageMs) && ageMs >= -5000 && ageMs < 15000,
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
