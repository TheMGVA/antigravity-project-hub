import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { listThreads } from "./db.mjs";
import { listLibraryArtifacts, readPinnedFiles } from "./library.mjs";
import { getFileSig, getProjectHubPaths } from "./paths.mjs";

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), ".gemini", "antigravity", "brain");
const DEFAULT_UM_DATA_DIR = path.join(
  os.homedir(),
  ".gemini",
  "antigravity",
  "sidecar_data",
  "usage-monitor",
  "panel",
  "data"
);
const DEFAULT_UM_PLUGIN_DIR = path.join(os.homedir(), ".gemini", "config", "plugins", "usage-monitor");

const TSL_FLAG_IMAGE_GEN = 1 << 1;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SQLITE_IN_CHUNK = 400;

// In-memory caches keyed by file signature (mtimeMs:size)
const pricingCache = new Map();
const transcriptStatsCache = new Map();
const sqliteGraphCache = new Map();
const sqliteStepsCache = new Map(); // sqlitePath -> { cacheKey, byLower: Map<lowerId, rec|null> }
const projectUsageSummaryCache = new Map(); // projectKey|defaultDir -> { cacheKey, ts, summary }
const PROJECT_USAGE_CACHE_TTL_MS = 6000;

export function invalidateProjectUsageCache(projectKey = null) {
  if (!projectKey) {
    projectUsageSummaryCache.clear();
    return;
  }
  const prefix = `${projectKey}|`;
  for (const k of projectUsageSummaryCache.keys()) {
    if (k.startsWith(prefix)) projectUsageSummaryCache.delete(k);
  }
}

function readJsonQuiet(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function loadOptionalUsageMonitorPricing({
  umDataDir = DEFAULT_UM_DATA_DIR,
  umPluginDir = DEFAULT_UM_PLUGIN_DIR
} = {}) {
  const remotePath = path.join(umDataDir, "remote_pricing_cache.json");
  const catalogPath = path.join(umPluginDir, "pricing-catalog.json");
  const settingsPath = path.join(umDataDir, "settings.json");
  const fxPath = path.join(umDataDir, "fx_rates_cache.json");
  const sqlitePath = path.join(umDataDir, "trajectory_store.sqlite");
  const sqliteAvailable = fs.existsSync(sqlitePath);

  const pricingSig = [
    getFileSig(remotePath),
    getFileSig(catalogPath),
    getFileSig(settingsPath),
    getFileSig(fxPath),
    sqliteAvailable ? "1" : "0"
  ].join("|");

  const cacheKey = `${umDataDir}|${umPluginDir}`;
  const cached = pricingCache.get(cacheKey);
  if (cached && cached.sig === pricingSig) {
    return cached.info;
  }

  const remoteCache = readJsonQuiet(remotePath);
  const catalog = readJsonQuiet(catalogPath);

  const pricing =
    remoteCache?.pricing && typeof remoteCache.pricing === "object"
      ? { ...(catalog?.pricing || {}), ...remoteCache.pricing }
      : catalog?.pricing && typeof catalog.pricing === "object"
        ? catalog.pricing
        : null;

  let info;
  if (!pricing || Object.keys(pricing).length === 0) {
    info = {
      available: false,
      sqliteAvailable,
      sqlitePath: sqliteAvailable ? sqlitePath : "",
      pricing: null,
      placeholders: {},
      currency: "USD",
      fxRate: 1,
      currencySymbol: "$",
      pricingSig
    };
  } else {
    const placeholders = {
      ...(catalog?.placeholders || {}),
      ...(remoteCache?.placeholders || {})
    };

    const settings = readJsonQuiet(settingsPath);
    const fxCache = readJsonQuiet(fxPath);

    let currency = "USD";
    let fxRate = 1;
    let currencySymbol = "$";
    const prefCur = String(settings?.displayCurrency || "USD").toUpperCase();
    const symbols = { USD: "$", CNY: "¥", EUR: "€", GBP: "£", JPY: "¥", HKD: "HK$", TWD: "NT$" };

    if (prefCur !== "USD" && prefCur !== "AUTO" && fxCache?.rates?.[prefCur] > 0) {
      currency = prefCur;
      fxRate = Number(fxCache.rates[prefCur]);
      currencySymbol = symbols[prefCur] || `${prefCur} `;
    }

    info = {
      available: true,
      sqliteAvailable,
      sqlitePath,
      pricing,
      placeholders,
      currency,
      fxRate,
      currencySymbol,
      catalogVersion: remoteCache?.catalogVersion || catalog?.catalogVersion || "",
      pricingSig
    };
  }

  if (pricingCache.size > 32) pricingCache.clear();
  pricingCache.set(cacheKey, { sig: pricingSig, info });
  return info;
}

function resolveModelRate(modelCandidates, timestampMs, umInfo) {
  if (!umInfo?.available || !umInfo.pricing) return null;
  const list = Array.isArray(modelCandidates) ? modelCandidates : [modelCandidates];
  let entry = null;

  for (const rawModel of list) {
    let key = String(rawModel || "").trim();
    if (!key) continue;
    if (umInfo.placeholders?.[key]?.modelId) {
      key = umInfo.placeholders[key].modelId;
    }
    entry = umInfo.pricing[key] || umInfo.pricing[key.toLowerCase()];
    if (entry) break;

    const lower = key.toLowerCase();
    // Longest boundary-safe prefix match so gemini-4-neon-xhigh matches gemini-4-neon (but gpt-40 never matches gpt-4)
    let bestKey = "";
    for (const k of Object.keys(umInfo.pricing)) {
      const kl = k.toLowerCase();
      const boundaryMatch =
        lower === kl ||
        (lower.startsWith(kl) && /^[-_.:/@ ]/.test(lower.charAt(kl.length)));
      if (boundaryMatch && kl.length > bestKey.length) {
        bestKey = k;
      }
    }
    if (bestKey) {
      entry = umInfo.pricing[bestKey];
      break;
    }
  }

  if (!entry) return null;

  if (Array.isArray(entry.phases) && entry.phases.length > 0 && Number.isFinite(timestampMs) && timestampMs > 0) {
    for (const ph of entry.phases) {
      const fromOk = !ph.from || timestampMs >= new Date(ph.from).getTime();
      const untilOk = !ph.until || timestampMs < new Date(ph.until).getTime();
      if (fromOk && untilOk) {
        return {
          input: Number(ph.input ?? entry.input) || 0,
          cache: Number(ph.cache ?? entry.cache) || 0,
          output: Number(ph.output ?? entry.output) || 0,
          imageOutput:
            typeof ph.imageOutput === "number" && ph.imageOutput >= 0
              ? ph.imageOutput
              : typeof entry.imageOutput === "number" && entry.imageOutput >= 0
                ? entry.imageOutput
                : null
        };
      }
    }
  }

  return {
    input: Number(entry.input) || 0,
    cache: Number(entry.cache) || 0,
    output: Number(entry.output) || 0,
    imageOutput: typeof entry.imageOutput === "number" && entry.imageOutput >= 0 ? entry.imageOutput : null
  };
}

function calcStepUsd({ inputTokens, cacheReadTokens, outputTokens, isImageGen = false }, rate) {
  if (!rate) return null;
  const outRate = isImageGen && rate.imageOutput ? rate.imageOutput : rate.output;
  return (inputTokens * rate.input + cacheReadTokens * rate.cache + outputTokens * outRate) / 1_000_000;
}

/**
 * Load lightweight conversation lineage map from usage-monitor's read-only trajectory_store.sqlite
 * (cached by sqlite + wal file signature so repeated calls take <1ms).
 */
function loadSqliteLineageGraph(sqlitePath) {
  if (!sqlitePath || !fs.existsSync(sqlitePath)) return null;
  const sig = `${getFileSig(sqlitePath)}|${getFileSig(`${sqlitePath}-wal`)}`;
  const cached = sqliteGraphCache.get(sqlitePath);
  if (cached && cached.sig === sig) {
    return cached.graph;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let db = null;
    try {
      db = new DatabaseSync(sqlitePath, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 3000;");
      const rows = db.prepare("SELECT cascade_id, lower_id, step_count, meta_json FROM conversations").all();
      const childrenByParent = new Map();
      const exactIdByLower = new Map();
      const stepCountByLower = new Map();

      const addEdge = (parentId, childId) => {
        const p = String(parentId || "").trim().toLowerCase();
        const c = String(childId || "").trim().toLowerCase();
        if (!p || !c || p === c) return;
        let set = childrenByParent.get(p);
        if (!set) {
          set = new Set();
          childrenByParent.set(p, set);
        }
        set.add(c);
      };

      for (const r of rows) {
        const cid = String(r.cascade_id || "").trim();
        const lower = String(r.lower_id || cid).toLowerCase();
        if (!lower) continue;
        exactIdByLower.set(lower, cid);
        stepCountByLower.set(lower, Number(r.step_count || 0));

        let meta = null;
        try {
          meta = JSON.parse(r.meta_json);
        } catch {
          continue;
        }
        if (meta?.parentConversationId) addEdge(meta.parentConversationId, lower);
        else if (meta?.rootConversationId) addEdge(meta.rootConversationId, lower);
        if (Array.isArray(meta?.subagentRefs)) {
          for (const ref of meta.subagentRefs) {
            const refId = typeof ref === "string" ? ref : ref?.cascadeId || ref?.conversationId || ref?.id;
            if (refId) addEdge(lower, refId);
          }
        }
      }

      const graph = { sqlitePath, sig, childrenByParent, exactIdByLower, stepCountByLower };
      sqliteGraphCache.set(sqlitePath, { sig, graph });
      return graph;
    } catch (err) {
      if (attempt === 0 && /SQLITE_BUSY|database is locked/i.test(String(err?.message || ""))) continue;
      return null;
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return null;
}

function collectSqliteDescendants(rootCid, graph, stopAtRootIds = null) {
  const start = String(rootCid || "").trim().toLowerCase();
  const visited = new Set([start]);
  if (!graph) return [start];
  const queue = [start];
  while (queue.length > 0 && visited.size < 400) {
    const cur = queue.shift();
    const kids = graph.childrenByParent.get(cur);
    if (!kids) continue;
    for (const k of kids) {
      if (stopAtRootIds && stopAtRootIds.has(k)) continue;
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(k);
      }
    }
  }
  return Array.from(visited);
}

/**
 * Batch-query usage-monitor's trajectory_store.sqlite for a set of cascade_ids (root + all subagents).
 * Uses a signature-validated per-cascade cache + chunked IN queries (<= 400 params) so repeated 3.5s
 * snapshots take <1ms with zero SQLite open/close churn.
 */
function readSqliteStepsForIds(sqlitePath, lowerIds, graph, umInfo) {
  const byLower = new Map();
  if (!sqlitePath || !lowerIds.length) return byLower;

  const uniqueLower = Array.from(new Set(lowerIds.map((l) => String(l || "").toLowerCase()).filter(Boolean)));
  const cacheSig = `${graph?.sig || getFileSig(sqlitePath)}|${umInfo?.pricingSig || ""}`;
  let slot = sqliteStepsCache.get(sqlitePath);
  if (!slot || slot.cacheSig !== cacheSig) {
    slot = { cacheSig, map: new Map() };
    if (sqliteStepsCache.size > 16) sqliteStepsCache.clear();
    sqliteStepsCache.set(sqlitePath, slot);
  }

  const missingLowers = [];
  for (const l of uniqueLower) {
    if (slot.map.has(l)) {
      const cached = slot.map.get(l);
      if (cached) byLower.set(l, cached);
    } else {
      missingLowers.push(l);
    }
  }
  if (missingLowers.length === 0) return byLower;

  const exactIds = missingLowers.map((l) => graph?.exactIdByLower?.get(l) || l);

  for (let attempt = 0; attempt < 2; attempt++) {
    let db = null;
    try {
      db = new DatabaseSync(sqlitePath, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 3000;");
      const fetched = new Map();

      for (let off = 0; off < exactIds.length; off += SQLITE_IN_CHUNK) {
        const chunk = exactIds.slice(off, off + SQLITE_IN_CHUNK);
        const placeholdersSql = chunk.map(() => "?").join(",");
        const rows = db
          .prepare(`SELECT cascade_id, accounting_json FROM steps WHERE cascade_id IN (${placeholdersSql}) ORDER BY cascade_id, pos ASC`)
          .all(...chunk);

        for (const row of rows) {
          const lower = String(row.cascade_id || "").toLowerCase();
          let rec = fetched.get(lower);
          if (!rec) {
            rec = {
              inputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              turns: 0,
              lastModel: null,
              maxStepIndex: -1,
              costUsd: 0,
              unpricedTokens: 0
            };
            fetched.set(lower, rec);
          }

          let t = null;
          try {
            t = JSON.parse(row.accounting_json);
          } catch {
            continue;
          }
          if (!Array.isArray(t)) continue;

          const stepIdx = typeof t[0] === "number" ? t[0] : -1;
          if (stepIdx > rec.maxStepIndex) rec.maxStepIndex = stepIdx;
          const createdAtMs = Number(t[1] || 0);
          const flags = Number(t[2] || 0);
          const isImageGen = Boolean(flags & TSL_FLAG_IMAGE_GEN);
          const modelKey = String(t[3] || "").trim();
          const responseModel = String(t[4] || "").trim();
          const inTok = Number(t[9] || 0);
          const cacheTok = Number(t[10] || 0);
          const outTok = Number(t[11] || 0);

          const resolvedModel =
            (modelKey && umInfo.placeholders?.[modelKey]?.modelId) || responseModel || modelKey || null;
          if (resolvedModel) rec.lastModel = resolvedModel;

          rec.inputTokens += inTok;
          rec.cacheReadTokens += cacheTok;
          rec.outputTokens += outTok;
          rec.turns += 1;

          if (umInfo?.available) {
            const rate = resolveModelRate([modelKey, responseModel, rec.lastModel], createdAtMs, umInfo);
            const usd = calcStepUsd(
              { inputTokens: inTok, cacheReadTokens: cacheTok, outputTokens: outTok, isImageGen },
              rate
            );
            if (usd !== null) {
              rec.costUsd += usd;
            } else if (inTok + cacheTok + outTok > 0) {
              rec.unpricedTokens += inTok + cacheTok + outTok;
            }
          }
        }
      }

      for (const l of missingLowers) {
        const rec = fetched.get(l) || null;
        slot.map.set(l, rec);
        if (rec) byLower.set(l, rec);
      }
      return byLower;
    } catch (err) {
      if (attempt === 0 && /SQLITE_BUSY|database is locked/i.test(String(err?.message || ""))) continue;
      return byLower;
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return byLower;
}

/**
 * Parse a single conversation's transcript.jsonl (PLANNER_RESPONSE + CHECKPOINT) and also extract
 * child subagent / swarm worker UUIDs whose own brain transcripts exist on disk.
 */
function parseTranscriptUsage(conversationId, umInfo, { brainRoot = DEFAULT_BRAIN_ROOT, afterStepIndex = -1 } = {}) {
  const cid = String(conversationId || "").trim();
  const empty = {
    conversationId: cid,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    turns: 0,
    lastModel: null,
    costUsd: umInfo?.available ? 0 : null,
    unpricedTokens: 0,
    childConversationIds: []
  };
  if (!cid || !/^[a-zA-Z0-9_-]{6,128}$/.test(cid)) return empty;

  const tPath = path.join(brainRoot, cid, ".system_generated", "logs", "transcript.jsonl");
  let st;
  try {
    st = fs.statSync(tPath);
  } catch {
    return empty;
  }
  const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;

  const cacheKey = `${cid}|${afterStepIndex}|${umInfo?.pricingSig || (umInfo?.available ? umInfo.catalogVersion || "um" : "no-um")}|${brainRoot}`;
  const cached = transcriptStatsCache.get(cacheKey);
  if (cached && cached.sig === sig) {
    return cached.stats;
  }

  // Incremental byte-offset read when transcript grew append-only (avoids O(N^2) re-reading multi-MB transcripts)
  const canResume = Boolean(cached && typeof cached.offset === "number" && st.size >= cached.offset && cached.offset > 0);
  let inputTokens = canResume ? cached.acc.inputTokens : 0;
  let cacheReadTokens = canResume ? cached.acc.cacheReadTokens : 0;
  let cacheWriteTokens = canResume ? cached.acc.cacheWriteTokens : 0;
  let outputTokens = canResume ? cached.acc.outputTokens : 0;
  let turns = canResume ? cached.acc.turns : 0;
  let lastModel = canResume ? cached.acc.lastModel : null;
  let costUsd = canResume ? cached.acc.costUsd : 0;
  let unpricedTokens = canResume ? cached.acc.unpricedTokens : 0;
  const candidateChildUuids = new Set(canResume ? cached.acc.candidateChildUuids : []);
  const subagentToolCallIds = new Set(canResume ? cached.acc.subagentToolCallIds : []);
  let nextOffset = canResume ? cached.offset : 0;

  let fd = -1;
  try {
    const startOff = nextOffset;
    const readLen = st.size - startOff;
    let raw = "";
    if (readLen > 0) {
      const buf = Buffer.alloc(readLen);
      fd = fs.openSync(tPath, "r");
      let got = 0;
      while (got < readLen) {
        const n = fs.readSync(fd, buf, got, readLen - got, startOff + got);
        if (n <= 0) break;
        got += n;
      }
      const chunk = buf.subarray(0, got).toString("utf8");
      const lastNl = chunk.lastIndexOf("\n");
      if (lastNl >= 0) {
        raw = chunk.slice(0, lastNl);
        nextOffset = startOff + Buffer.byteLength(chunk.slice(0, lastNl + 1), "utf8");
      } else {
        // Complete single line without trailing newline: parse it, keep nextOffset at startOff unless file is tiny
        raw = chunk;
        nextOffset = startOff;
      }
    }
    const selfLower = cid.toLowerCase();
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;

      const isTokenStep = line.includes('"PLANNER_RESPONSE"') || line.includes('"CHECKPOINT"');
      const maybeSubagentLine =
        afterStepIndex < 0 &&
        (line.includes("invoke_subagent") ||
          line.includes('"swarm"') ||
          /subagent\s+started|spawned\s+(?:subagent|worker)/i.test(line) ||
          (subagentToolCallIds.size > 0 && (line.includes('"TOOL_RESULT"') || line.includes('"GENERIC"'))));

      if (!isTokenStep && !maybeSubagentLine) continue;

      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }

      // Strictly discover real subagent / swarm child UUIDs (NEVER match generic hub_* MCP tool outputs!)
      if (afterStepIndex < 0) {
        if (obj.type === "PLANNER_RESPONSE" && Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            const tcName = String(tc?.name || "").toLowerCase();
            if (tcName === "invoke_subagent" || tcName === "swarm") {
              const callId = String(tc.id || tc.call_id || tc.tool_call_id || "").trim();
              if (callId) subagentToolCallIds.add(callId);
            }
          }
        } else if (obj.type === "TOOL_RESULT" || obj.type === "GENERIC") {
          const tName = String(obj.tool_name || obj.name || "").toLowerCase();
          const callId = String(obj.tool_call_id || obj.call_id || obj.id || "").trim();
          const contentStr = typeof obj.content === "string" ? obj.content : JSON.stringify(obj.content || obj.output || obj.result || "");
          const isProjectHubOutput = /hub_(?:dispatch_thread|thread_list|thread_update|project_|upgrade_|sync_native_threads|wake_coordinator|attach_current_project)|conversation:\/\//i.test(
            contentStr
          );
          const isRealSubagentResult =
            tName === "invoke_subagent" ||
            tName === "swarm" ||
            (callId && subagentToolCallIds.has(callId)) ||
            (!isProjectHubOutput && /invoke_subagent|subagent\s+started|spawned\s+(?:subagent|worker)/i.test(contentStr));

          if (isRealSubagentResult && !isProjectHubOutput) {
            const matches = contentStr.match(UUID_RE);
            if (matches) {
              for (const m of matches) {
                const ml = m.toLowerCase();
                if (ml !== selfLower) candidateChildUuids.add(ml);
              }
            }
          }
        }
      }

      if (obj.type !== "PLANNER_RESPONSE" && obj.type !== "CHECKPOINT") continue;
      const stepIdx = typeof obj.step_index === "number" ? obj.step_index : -1;
      if (afterStepIndex >= 0 && stepIdx <= afterStepIndex) continue;

      const inTok = typeof obj.input_tokens === "number" ? obj.input_tokens : 0;
      const cacheTok = typeof obj.cache_read_tokens === "number" ? obj.cache_read_tokens : 0;
      const cacheWriteTok =
        typeof obj.cache_write_tokens === "number"
          ? obj.cache_write_tokens
          : typeof obj.cache_creation_input_tokens === "number"
            ? obj.cache_creation_input_tokens
            : 0;
      const outTok = typeof obj.output_tokens === "number" ? obj.output_tokens : 0;
      if (obj.model) lastModel = obj.model;
      inputTokens += inTok;
      cacheReadTokens += cacheTok;
      cacheWriteTokens += cacheWriteTok;
      outputTokens += outTok;
      if (inTok + cacheTok + cacheWriteTok + outTok > 0 || obj.type === "PLANNER_RESPONSE") {
        turns += 1;
      }

      if (umInfo?.available && inTok + cacheTok + cacheWriteTok + outTok > 0) {
        const tsMs = obj.created_at ? new Date(obj.created_at).getTime() : 0;
        const rate = resolveModelRate([obj.model, lastModel], tsMs, umInfo);
        const usd = calcStepUsd(
          { inputTokens: inTok + cacheWriteTok, cacheReadTokens: cacheTok, outputTokens: outTok },
          rate
        );
        if (usd !== null) {
          costUsd += usd;
        } else {
          unpricedTokens += inTok + cacheTok + cacheWriteTok + outTok;
        }
      }
    }
  } catch {
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  const childConversationIds = [];
  for (const childId of candidateChildUuids) {
    const childTranscript = path.join(brainRoot, childId, ".system_generated", "logs", "transcript.jsonl");
    if (fs.existsSync(childTranscript)) {
      childConversationIds.push(childId);
    }
  }

  const stats = {
    conversationId: cid,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
    turns,
    lastModel,
    costUsd: umInfo?.available ? costUsd : null,
    unpricedTokens,
    childConversationIds
  };

  if (transcriptStatsCache.size > 600) {
    transcriptStatsCache.clear();
  }
  transcriptStatsCache.set(cacheKey, {
    sig,
    offset: nextOffset,
    acc: {
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      turns,
      lastModel,
      costUsd,
      unpricedTokens,
      candidateChildUuids: Array.from(candidateChildUuids),
      subagentToolCallIds: Array.from(subagentToolCallIds)
    },
    stats
  });
  return stats;
}

function discoverConversationTreeIds(cid, umInfo, { brainRoot, graph, stopAtRootIds }) {
  const lowerRoot = cid.toLowerCase();
  const inSqliteGraph = Boolean(graph && graph.exactIdByLower.has(lowerRoot));
  const visited = new Set(
    inSqliteGraph ? collectSqliteDescendants(lowerRoot, graph, stopAtRootIds) : [lowerRoot]
  );

  if (!inSqliteGraph) {
    const queue = [cid];
    while (queue.length > 0 && visited.size < 300) {
      const curExact = queue.shift();
      const parsed = parseTranscriptUsage(curExact, umInfo, { brainRoot, afterStepIndex: -1 });
      for (const childId of parsed.childConversationIds) {
        const childLower = childId.toLowerCase();
        if (stopAtRootIds && stopAtRootIds.has(childLower)) continue;
        if (!visited.has(childLower)) {
          visited.add(childLower);
          queue.push(childId);
        }
      }
    }
  }
  return Array.from(visited);
}

export function computeConversationUsage(conversationId, umInfo, opts = {}) {
  const brainRoot = opts.brainRoot || DEFAULT_BRAIN_ROOT;
  const stopAtRootIds = opts.stopAtRootIds instanceof Set ? opts.stopAtRootIds : null;
  const cid = String(conversationId || "").trim();
  if (!cid || !/^[a-zA-Z0-9_-]{6,128}$/.test(cid)) {
    return {
      conversationId: cid,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      turns: 0,
      subagentCount: 0,
      lastModel: null,
      costUsd: umInfo?.available ? 0 : null,
      unpricedTokens: 0,
      hasUnpricedTokens: false,
      source: "empty",
      cascadeBreakdowns: []
    };
  }

  const graph =
    opts.preloadedGraph !== undefined
      ? opts.preloadedGraph
      : umInfo?.sqliteAvailable
        ? loadSqliteLineageGraph(umInfo.sqlitePath)
        : null;
  const lowerRoot = cid.toLowerCase();
  const allIds = Array.isArray(opts.precomputedAllIds)
    ? opts.precomputedAllIds
    : discoverConversationTreeIds(cid, umInfo, { brainRoot, graph, stopAtRootIds });

  const sqliteByLower =
    opts.preloadedSqliteByLower instanceof Map
      ? opts.preloadedSqliteByLower
      : graph
        ? readSqliteStepsForIds(umInfo.sqlitePath, allIds, graph, umInfo)
        : new Map();

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let turns = 0;
  let lastModel = null;
  let costUsd = 0;
  let unpricedTokens = 0;
  let usedSqlite = false;
  const cascadeBreakdowns = [];

  for (const idLower of allIds) {
    const exactCid = graph?.exactIdByLower?.get(idLower) || (idLower === lowerRoot ? cid : idLower);
    let cIn = 0;
    let cCache = 0;
    let cCacheWrite = 0;
    let cOut = 0;
    let cTurns = 0;
    let cCost = 0;
    let cUnpriced = 0;

    const sq = sqliteByLower.get(idLower);
    if (sq && sq.turns > 0) {
      usedSqlite = true;
      cIn += sq.inputTokens;
      cCache += sq.cacheReadTokens;
      cCacheWrite += sq.cacheWriteTokens || 0;
      cOut += sq.outputTokens;
      cTurns += sq.turns;
      if (idLower === lowerRoot && sq.lastModel) lastModel = sq.lastModel;
      else if (!lastModel && sq.lastModel) lastModel = sq.lastModel;
      if (umInfo?.available) {
        cCost += sq.costUsd;
        cUnpriced += sq.unpricedTokens;
      }

      // Append any very recent in-flight steps from transcript.jsonl not yet flushed to SQLite
      // Guard sq.maxStepIndex >= 0 so missing numeric step indices never trigger 200% double-counting!
      if (sq.maxStepIndex >= 0) {
        const delta = parseTranscriptUsage(exactCid, umInfo, {
          brainRoot,
          afterStepIndex: sq.maxStepIndex
        });
        if (delta.totalTokens > 0) {
          cIn += delta.inputTokens;
          cCache += delta.cacheReadTokens;
          cCacheWrite += delta.cacheWriteTokens || 0;
          cOut += delta.outputTokens;
          cTurns += delta.turns;
          if (idLower === lowerRoot && delta.lastModel) lastModel = delta.lastModel;
          if (umInfo?.available && typeof delta.costUsd === "number") {
            cCost += delta.costUsd;
            cUnpriced += delta.unpricedTokens;
          }
        }
      }
    } else {
      const tr = parseTranscriptUsage(exactCid, umInfo, { brainRoot, afterStepIndex: -1 });
      cIn += tr.inputTokens;
      cCache += tr.cacheReadTokens;
      cCacheWrite += tr.cacheWriteTokens || 0;
      cOut += tr.outputTokens;
      cTurns += tr.turns;
      if (idLower === lowerRoot && tr.lastModel) lastModel = tr.lastModel;
      else if (!lastModel && tr.lastModel) lastModel = tr.lastModel;
      if (umInfo?.available && typeof tr.costUsd === "number") {
        cCost += tr.costUsd;
        cUnpriced += tr.unpricedTokens;
      }
    }

    inputTokens += cIn;
    cacheReadTokens += cCache;
    cacheWriteTokens += cCacheWrite;
    outputTokens += cOut;
    turns += cTurns;
    costUsd += cCost;
    unpricedTokens += cUnpriced;

    cascadeBreakdowns.push({
      cascadeId: idLower,
      isSubagent: idLower !== lowerRoot,
      inputTokens: cIn,
      cacheReadTokens: cCache,
      cacheWriteTokens: cCacheWrite,
      outputTokens: cOut,
      costUsd: umInfo?.available ? cCost : null,
      unpricedTokens: umInfo?.available ? cUnpriced : 0
    });
  }

  return {
    conversationId: cid,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
    turns,
    subagentCount: Math.max(0, allIds.length - 1),
    lastModel,
    costUsd: umInfo?.available ? costUsd : null,
    unpricedTokens: umInfo?.available ? unpricedTokens : 0,
    hasUnpricedTokens: Boolean(umInfo?.available && unpricedTokens > 0),
    source: usedSqlite ? "usage_monitor_sqlite" : "transcript",
    cascadeBreakdowns
  };
}

export function computeProjectUsageSummary(proj, opts = {}) {
  const umInfo = loadOptionalUsageMonitorPricing(opts);
  const brainRoot = opts.brainRoot || DEFAULT_BRAIN_ROOT;
  const hubPaths = getProjectHubPaths(proj.defaultDir);
  const dbSig = `${getFileSig(hubPaths.stateDb)}|${getFileSig(`${hubPaths.stateDb}-wal`)}`;
  const sqliteSig = umInfo?.sqliteAvailable
    ? `${getFileSig(umInfo.sqlitePath)}|${getFileSig(`${umInfo.sqlitePath}-wal`)}`
    : "no-sq";
  const summarySlotKey = `${proj.key}|${proj.defaultDir}`;
  const summaryCacheKey = [
    proj.coordinatorConversationId || "",
    dbSig,
    sqliteSig,
    umInfo?.pricingSig || "",
    brainRoot,
    opts.umDataDir || "",
    opts.umPluginDir || "",
    Array.isArray(opts.threads) ? `t:${opts.threads.length}:${opts.threads[0]?.updatedAt || ""}` : "",
    Array.isArray(opts.artifacts) ? `a:${opts.artifacts.length}` : "",
    Array.isArray(opts.pinned) ? `p:${opts.pinned.length}` : ""
  ].join("|");

  if (!opts.refresh) {
    const cached = projectUsageSummaryCache.get(summarySlotKey);
    if (cached && cached.cacheKey === summaryCacheKey && Date.now() - cached.ts < PROJECT_USAGE_CACHE_TTL_MS) {
      return cached.summary;
    }
  }

  const threads = Array.isArray(opts.threads)
    ? opts.threads
    : listThreads(proj.defaultDir, { includeResolved: true });
  const entries = [];
  const seenCids = new Set();

  // Pre-collect all top-level conversations in this project so no entry can ever absorb a sibling root
  const knownRootIds = new Set();
  if (proj.coordinatorConversationId) {
    knownRootIds.add(proj.coordinatorConversationId.toLowerCase());
  }
  for (const th of threads) {
    if (th.conversationId) knownRootIds.add(th.conversationId.toLowerCase());
  }
  const makeStopSet = (selfCid) => {
    const selfLower = String(selfCid || "").toLowerCase();
    const s = new Set(knownRootIds);
    s.delete(selfLower);
    return s;
  };

  // Single-pass SQLite lineage + single batched step query across ALL project conversations (0-1 DB opens total!)
  const graph = umInfo?.sqliteAvailable ? loadSqliteLineageGraph(umInfo.sqlitePath) : null;
  const treeIdsByRoot = new Map();
  const unionLowerIds = new Set();
  const collectRootTree = (cid) => {
    const clean = String(cid || "").trim();
    if (!clean || !/^[a-zA-Z0-9_-]{6,128}$/.test(clean)) return;
    const lower = clean.toLowerCase();
    if (treeIdsByRoot.has(lower)) return;
    const ids = discoverConversationTreeIds(clean, umInfo, {
      brainRoot,
      graph,
      stopAtRootIds: makeStopSet(clean)
    });
    treeIdsByRoot.set(lower, ids);
    for (const id of ids) unionLowerIds.add(id);
  };

  if (proj.coordinatorConversationId) collectRootTree(proj.coordinatorConversationId);
  for (const th of threads) {
    if (th.conversationId) collectRootTree(th.conversationId);
  }

  const sqliteByLower =
    graph && unionLowerIds.size > 0
      ? readSqliteStepsForIds(umInfo.sqlitePath, Array.from(unionLowerIds), graph, umInfo)
      : new Map();

  if (proj.coordinatorConversationId) {
    const coordLower = proj.coordinatorConversationId.toLowerCase();
    seenCids.add(coordLower);
    const st = computeConversationUsage(proj.coordinatorConversationId, umInfo, {
      ...opts,
      stopAtRootIds: makeStopSet(proj.coordinatorConversationId),
      preloadedGraph: graph,
      preloadedSqliteByLower: sqliteByLower,
      precomputedAllIds: treeIdsByRoot.get(coordLower)
    });
    entries.push({
      id: "coordinator",
      threadId: null,
      conversationId: proj.coordinatorConversationId,
      title: `项目协调者 · ${proj.name}`,
      role: "coordinator",
      status: "active",
      artifactCount: 0,
      model: st.lastModel || proj.models?.coordinator || "inherit",
      ...st
    });
  }

  for (const th of threads) {
    const cidLower = th.conversationId ? th.conversationId.toLowerCase() : "";
    if (cidLower && seenCids.has(cidLower)) continue;
    if (cidLower) seenCids.add(cidLower);

    const live = th.conversationId
      ? computeConversationUsage(th.conversationId, umInfo, {
          ...opts,
          stopAtRootIds: makeStopSet(th.conversationId),
          preloadedGraph: graph,
          preloadedSqliteByLower: sqliteByLower,
          precomputedAllIds: treeIdsByRoot.get(cidLower)
        })
      : null;

    const fallbackIn = Number(th.tokenUsage?.inputTokens) || 0;
    const fallbackCache = Number(th.tokenUsage?.cacheReadTokens) || 0;
    const fallbackCacheWrite = Number(th.tokenUsage?.cacheWriteTokens) || 0;
    const fallbackOut = Number(th.tokenUsage?.outputTokens) || 0;
    const useLive = live && live.totalTokens > 0;

    const inputTokens = useLive ? live.inputTokens : fallbackIn;
    const cacheReadTokens = useLive ? live.cacheReadTokens : fallbackCache;
    const cacheWriteTokens = useLive ? live.cacheWriteTokens || 0 : fallbackCacheWrite;
    const outputTokens = useLive ? live.outputTokens : fallbackOut;
    const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;

    let costUsd = null;
    let unpricedTokens = 0;
    if (umInfo.available) {
      if (useLive && typeof live.costUsd === "number") {
        costUsd = live.costUsd;
        unpricedTokens = live.unpricedTokens || 0;
      } else if (totalTokens > 0) {
        const tsMs = th.updatedAt ? new Date(th.updatedAt).getTime() : Date.now();
        const rate = resolveModelRate([th.model], tsMs, umInfo);
        const usd = calcStepUsd({ inputTokens, cacheReadTokens, outputTokens }, rate);
        if (usd !== null) {
          costUsd = usd;
        } else {
          costUsd = 0;
          unpricedTokens = totalTokens;
        }
      } else {
        costUsd = 0;
      }
    }

    entries.push({
      id: th.id,
      threadId: th.id,
      conversationId: th.conversationId || null,
      title: th.title,
      role: "thread",
      status: th.status,
      model: (useLive && live.lastModel) || th.model || "inherit",
      turns: useLive ? live.turns : 0,
      subagentCount: useLive ? live.subagentCount : 0,
      artifactCount: Array.isArray(th.artifacts) ? th.artifacts.length : 0,
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      totalTokens,
      costUsd,
      unpricedTokens,
      hasUnpricedTokens: Boolean(umInfo.available && unpricedTokens > 0),
      source: useLive ? live.source : "thread_db",
      cascadeBreakdowns: useLive ? live.cascadeBreakdowns : null
    });
  }

  // Global cascadeId deduplication across all entries guarantees zero double-counting in project totals
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let totalUnpricedTokens = 0;
  const countedCascadeIds = new Set();
  const countedSubagentIds = new Set();

  for (const e of entries) {
    if (Array.isArray(e.cascadeBreakdowns) && e.cascadeBreakdowns.length > 0) {
      for (const b of e.cascadeBreakdowns) {
        if (countedCascadeIds.has(b.cascadeId)) continue;
        countedCascadeIds.add(b.cascadeId);
        if (b.isSubagent) countedSubagentIds.add(b.cascadeId);
        const bCacheWrite = b.cacheWriteTokens || 0;
        totalInputTokens += b.inputTokens;
        totalCacheReadTokens += b.cacheReadTokens;
        totalCacheWriteTokens += bCacheWrite;
        totalOutputTokens += b.outputTokens;
        totalTokens += b.inputTokens + b.cacheReadTokens + bCacheWrite + b.outputTokens;
        if (umInfo.available && typeof b.costUsd === "number") {
          totalCostUsd += b.costUsd;
          totalUnpricedTokens += b.unpricedTokens || 0;
        }
      }
    } else {
      const syntheticKey = e.conversationId ? e.conversationId.toLowerCase() : `thread:${e.id}`;
      if (countedCascadeIds.has(syntheticKey)) continue;
      countedCascadeIds.add(syntheticKey);
      totalInputTokens += e.inputTokens;
      totalCacheReadTokens += e.cacheReadTokens;
      totalCacheWriteTokens += e.cacheWriteTokens || 0;
      totalOutputTokens += e.outputTokens;
      totalTokens += e.totalTokens;
      if (umInfo.available && typeof e.costUsd === "number") {
        totalCostUsd += e.costUsd;
        totalUnpricedTokens += e.unpricedTokens || 0;
      }
    }
  }
  const totalSubagents = countedSubagentIds.size;

  const items = entries
    .map((e) => {
      const { cascadeBreakdowns: _omit, ...publicEntry } = e;
      return {
        ...publicEntry,
        sharePct: totalTokens > 0 ? Math.round((e.totalTokens / totalTokens) * 1000) / 10 : 0,
        displayCost:
          umInfo.available && typeof e.costUsd === "number"
            ? Math.round(e.costUsd * umInfo.fxRate * 10000) / 10000
            : null
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const resolvedThreadsCount = threads.filter((t) => t.status === "resolved").length;
  const activeThreadsCount = threads.length - resolvedThreadsCount;
  let artifactsCount = 0;
  let pinnedFilesCount = 0;
  let topicsCount = 0;
  try {
    artifactsCount = Array.isArray(opts.artifacts)
      ? opts.artifacts.length
      : listLibraryArtifacts(proj.defaultDir, { threads }).length;
    pinnedFilesCount = Array.isArray(opts.pinned)
      ? opts.pinned.length
      : readPinnedFiles(proj.defaultDir).length;
    const topicsDir = getProjectHubPaths(proj.defaultDir).memoryTopicsDir;
    if (fs.existsSync(topicsDir)) {
      topicsCount = fs
        .readdirSync(topicsDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".md")).length;
    }
  } catch {}
  const filesCount = pinnedFilesCount + artifactsCount;

  const summary = {
    projectKey: proj.key,
    projectName: proj.name,
    usageMonitorInstalled: umInfo.available,
    sqliteBacked: Boolean(umInfo.sqliteAvailable),
    currency: umInfo.currency,
    currencySymbol: umInfo.currencySymbol,
    fxRate: umInfo.fxRate,
    artifactsCount,
    filesCount,
    pinnedFilesCount,
    topicsCount,
    threadsCount: threads.length,
    activeThreadsCount,
    resolvedThreadsCount,
    totals: {
      inputTokens: totalInputTokens,
      cacheReadTokens: totalCacheReadTokens,
      cacheWriteTokens: totalCacheWriteTokens,
      outputTokens: totalOutputTokens,
      totalTokens,
      subagentCount: totalSubagents,
      costUsd: umInfo.available ? Math.round(totalCostUsd * 10000) / 10000 : null,
      displayCost: umInfo.available ? Math.round(totalCostUsd * umInfo.fxRate * 10000) / 10000 : null,
      unpricedTokens: totalUnpricedTokens,
      hasUnpricedTokens: Boolean(umInfo.available && totalUnpricedTokens > 0),
      conversationCount: items.length
    },
    items
  };
  if (projectUsageSummaryCache.size > 32) projectUsageSummaryCache.clear();
  projectUsageSummaryCache.set(summarySlotKey, {
    cacheKey: summaryCacheKey,
    ts: Date.now(),
    summary
  });
  return summary;
}
