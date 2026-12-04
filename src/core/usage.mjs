import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { listThreads } from "./db.mjs";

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

// In-memory caches keyed by file signature (mtimeMs:size)
const transcriptStatsCache = new Map();
const sqliteGraphCache = new Map();

function readJsonQuiet(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function getFileSig(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return "";
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return "";
  }
}

export function loadOptionalUsageMonitorPricing({
  umDataDir = DEFAULT_UM_DATA_DIR,
  umPluginDir = DEFAULT_UM_PLUGIN_DIR
} = {}) {
  const remoteCache = readJsonQuiet(path.join(umDataDir, "remote_pricing_cache.json"));
  const catalog = readJsonQuiet(path.join(umPluginDir, "pricing-catalog.json"));

  const pricing =
    remoteCache?.pricing && typeof remoteCache.pricing === "object"
      ? { ...(catalog?.pricing || {}), ...remoteCache.pricing }
      : catalog?.pricing && typeof catalog.pricing === "object"
        ? catalog.pricing
        : null;

  const sqlitePath = path.join(umDataDir, "trajectory_store.sqlite");
  const sqliteAvailable = fs.existsSync(sqlitePath);

  if (!pricing || Object.keys(pricing).length === 0) {
    return {
      available: false,
      sqliteAvailable: false,
      sqlitePath: "",
      pricing: null,
      placeholders: {},
      currency: "USD",
      fxRate: 1,
      currencySymbol: "$"
    };
  }

  const placeholders = {
    ...(catalog?.placeholders || {}),
    ...(remoteCache?.placeholders || {})
  };

  const settings = readJsonQuiet(path.join(umDataDir, "settings.json"));
  const fxCache = readJsonQuiet(path.join(umDataDir, "fx_rates_cache.json"));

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

  return {
    available: true,
    sqliteAvailable,
    sqlitePath,
    pricing,
    placeholders,
    currency,
    fxRate,
    currencySymbol,
    catalogVersion: remoteCache?.catalogVersion || catalog?.catalogVersion || ""
  };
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
    // Longest prefix match so gemini-4-neon-xhigh matches gemini-4-neon accurately
    let bestKey = "";
    for (const k of Object.keys(umInfo.pricing)) {
      const kl = k.toLowerCase();
      if (lower.startsWith(kl) && kl.length > bestKey.length) {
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
            typeof ph.imageOutput === "number" && ph.imageOutput > 0
              ? ph.imageOutput
              : typeof entry.imageOutput === "number" && entry.imageOutput > 0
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
    imageOutput: typeof entry.imageOutput === "number" && entry.imageOutput > 0 ? entry.imageOutput : null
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
        if (meta?.rootConversationId) addEdge(meta.rootConversationId, lower);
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
 */
function readSqliteStepsForIds(sqlitePath, lowerIds, graph, umInfo) {
  const byLower = new Map();
  if (!sqlitePath || !lowerIds.length) return byLower;

  const exactIds = [];
  for (const l of lowerIds) {
    const ex = graph?.exactIdByLower?.get(l) || l;
    exactIds.push(ex);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let db = null;
    try {
      db = new DatabaseSync(sqlitePath, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 3000;");
      const placeholdersSql = exactIds.map(() => "?").join(",");
      const rows = db
        .prepare(`SELECT cascade_id, accounting_json FROM steps WHERE cascade_id IN (${placeholdersSql}) ORDER BY cascade_id, pos ASC`)
        .all(...exactIds);

      for (const row of rows) {
        const lower = String(row.cascade_id || "").toLowerCase();
        let rec = byLower.get(lower);
        if (!rec) {
          rec = {
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            turns: 0,
            lastModel: null,
            maxStepIndex: -1,
            costUsd: 0,
            unpricedTokens: 0
          };
          byLower.set(lower, rec);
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
  const sig = getFileSig(tPath);
  if (!sig) return empty;

  const cacheKey = `${cid}|${afterStepIndex}|${umInfo?.available ? umInfo.catalogVersion || "um" : "no-um"}|${brainRoot}`;
  const cached = transcriptStatsCache.get(cacheKey);
  if (cached && cached.sig === sig) {
    return cached.stats;
  }

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let turns = 0;
  let lastModel = null;
  let costUsd = 0;
  let unpricedTokens = 0;
  const candidateChildUuids = new Set();
  const subagentToolCallIds = new Set();

  try {
    const raw = fs.readFileSync(tPath, "utf8");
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
      const outTok = typeof obj.output_tokens === "number" ? obj.output_tokens : 0;
      if (obj.model) lastModel = obj.model;
      inputTokens += inTok;
      cacheReadTokens += cacheTok;
      outputTokens += outTok;
      if (inTok + cacheTok + outTok > 0 || obj.type === "PLANNER_RESPONSE") {
        turns += 1;
      }

      if (umInfo?.available && inTok + cacheTok + outTok > 0) {
        const tsMs = obj.created_at ? new Date(obj.created_at).getTime() : 0;
        const rate = resolveModelRate([obj.model, lastModel], tsMs, umInfo);
        const usd = calcStepUsd({ inputTokens: inTok, cacheReadTokens: cacheTok, outputTokens: outTok }, rate);
        if (usd !== null) {
          costUsd += usd;
        } else {
          unpricedTokens += inTok + cacheTok + outTok;
        }
      }
    }
  } catch {}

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
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + outputTokens,
    turns,
    lastModel,
    costUsd: umInfo?.available ? costUsd : null,
    unpricedTokens,
    childConversationIds
  };

  if (transcriptStatsCache.size > 600) {
    transcriptStatsCache.clear();
  }
  transcriptStatsCache.set(cacheKey, { sig, stats });
  return stats;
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

  const graph = umInfo?.sqliteAvailable ? loadSqliteLineageGraph(umInfo.sqlitePath) : null;
  const lowerRoot = cid.toLowerCase();
  const inSqliteGraph = Boolean(graph && graph.exactIdByLower.has(lowerRoot));

  // Guardrail 1 & 2:
  // - When usage-monitor SQLite already tracks this conversation's lineage, trust SQLite strictly
  //   (NEVER mix transcript UUID regex BFS, which causes Coordinator <-> sibling thread contamination!).
  // - Always enforce stopAtRootIds so a conversation tree can NEVER absorb another top-level project thread.
  const visited = new Set(
    inSqliteGraph ? collectSqliteDescendants(lowerRoot, graph, stopAtRootIds) : [lowerRoot]
  );

  if (!inSqliteGraph) {
    const queue = [lowerRoot];
    while (queue.length > 0 && visited.size < 300) {
      const cur = queue.shift();
      const parsed = parseTranscriptUsage(cur, umInfo, { brainRoot, afterStepIndex: -1 });
      for (const childId of parsed.childConversationIds) {
        if (stopAtRootIds && stopAtRootIds.has(childId)) continue;
        if (!visited.has(childId)) {
          visited.add(childId);
          queue.push(childId);
        }
      }
    }
  }

  const allIds = Array.from(visited);
  const sqliteByLower = graph ? readSqliteStepsForIds(umInfo.sqlitePath, allIds, graph, umInfo) : new Map();

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let turns = 0;
  let lastModel = null;
  let costUsd = 0;
  let unpricedTokens = 0;
  let usedSqlite = false;
  const cascadeBreakdowns = [];

  for (const idLower of allIds) {
    let cIn = 0;
    let cCache = 0;
    let cOut = 0;
    let cTurns = 0;
    let cCost = 0;
    let cUnpriced = 0;

    const sq = sqliteByLower.get(idLower);
    if (sq && sq.turns > 0) {
      usedSqlite = true;
      cIn += sq.inputTokens;
      cCache += sq.cacheReadTokens;
      cOut += sq.outputTokens;
      cTurns += sq.turns;
      if (idLower === lowerRoot && sq.lastModel) lastModel = sq.lastModel;
      else if (!lastModel && sq.lastModel) lastModel = sq.lastModel;
      if (umInfo?.available) {
        cCost += sq.costUsd;
        cUnpriced += sq.unpricedTokens;
      }

      // Append any very recent in-flight steps from transcript.jsonl not yet flushed to SQLite
      const delta = parseTranscriptUsage(idLower, umInfo, {
        brainRoot,
        afterStepIndex: sq.maxStepIndex
      });
      if (delta.totalTokens > 0) {
        cIn += delta.inputTokens;
        cCache += delta.cacheReadTokens;
        cOut += delta.outputTokens;
        cTurns += delta.turns;
        if (idLower === lowerRoot && delta.lastModel) lastModel = delta.lastModel;
        if (umInfo?.available && typeof delta.costUsd === "number") {
          cCost += delta.costUsd;
          cUnpriced += delta.unpricedTokens;
        }
      }
    } else {
      const tr = parseTranscriptUsage(idLower, umInfo, { brainRoot, afterStepIndex: -1 });
      cIn += tr.inputTokens;
      cCache += tr.cacheReadTokens;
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
    outputTokens += cOut;
    turns += cTurns;
    costUsd += cCost;
    unpricedTokens += cUnpriced;

    cascadeBreakdowns.push({
      cascadeId: idLower,
      isSubagent: idLower !== lowerRoot,
      inputTokens: cIn,
      cacheReadTokens: cCache,
      outputTokens: cOut,
      costUsd: umInfo?.available ? cCost : null,
      unpricedTokens: umInfo?.available ? cUnpriced : 0
    });
  }

  return {
    conversationId: cid,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + outputTokens,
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
  const threads = listThreads(proj.defaultDir, { includeResolved: true });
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

  if (proj.coordinatorConversationId) {
    seenCids.add(proj.coordinatorConversationId.toLowerCase());
    const st = computeConversationUsage(proj.coordinatorConversationId, umInfo, {
      ...opts,
      stopAtRootIds: makeStopSet(proj.coordinatorConversationId)
    });
    entries.push({
      id: "coordinator",
      threadId: null,
      conversationId: proj.coordinatorConversationId,
      title: `项目协调者 · ${proj.name}`,
      role: "coordinator",
      status: "active",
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
          stopAtRootIds: makeStopSet(th.conversationId)
        })
      : null;

    const fallbackIn = Number(th.tokenUsage?.inputTokens) || 0;
    const fallbackCache = Number(th.tokenUsage?.cacheReadTokens) || 0;
    const fallbackOut = Number(th.tokenUsage?.outputTokens) || 0;
    const useLive = live && live.totalTokens > 0;

    const inputTokens = useLive ? live.inputTokens : fallbackIn;
    const cacheReadTokens = useLive ? live.cacheReadTokens : fallbackCache;
    const outputTokens = useLive ? live.outputTokens : fallbackOut;
    const totalTokens = inputTokens + cacheReadTokens + outputTokens;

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
      inputTokens,
      cacheReadTokens,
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
        totalInputTokens += b.inputTokens;
        totalCacheReadTokens += b.cacheReadTokens;
        totalOutputTokens += b.outputTokens;
        totalTokens += b.inputTokens + b.cacheReadTokens + b.outputTokens;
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

  return {
    projectKey: proj.key,
    projectName: proj.name,
    usageMonitorInstalled: umInfo.available,
    sqliteBacked: Boolean(umInfo.sqliteAvailable),
    currency: umInfo.currency,
    currencySymbol: umInfo.currencySymbol,
    fxRate: umInfo.fxRate,
    totals: {
      inputTokens: totalInputTokens,
      cacheReadTokens: totalCacheReadTokens,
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
}
