import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

// In-memory cache keyed by conversationId -> { sig, stats }
const transcriptStatsCache = new Map();

function readJsonQuiet(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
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

  if (!pricing || Object.keys(pricing).length === 0) {
    return {
      available: false,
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
    pricing,
    placeholders,
    currency,
    fxRate,
    currencySymbol,
    catalogVersion: remoteCache?.catalogVersion || catalog?.catalogVersion || ""
  };
}

function resolveModelRate(modelId, createdAtIso, umInfo) {
  if (!umInfo?.available || !umInfo.pricing || !modelId) return null;
  let key = String(modelId).trim();
  if (umInfo.placeholders?.[key]?.modelId) {
    key = umInfo.placeholders[key].modelId;
  }

  let entry = umInfo.pricing[key] || umInfo.pricing[key.toLowerCase()];
  if (!entry) {
    // Prefix fallback (e.g. gemini-4-neon-xhigh -> gemini-4-neon)
    const lower = key.toLowerCase();
    const matchedKey = Object.keys(umInfo.pricing).find((k) => lower.startsWith(k.toLowerCase()));
    if (matchedKey) entry = umInfo.pricing[matchedKey];
  }
  if (!entry) return null;

  if (Array.isArray(entry.phases) && entry.phases.length > 0 && createdAtIso) {
    const ts = new Date(createdAtIso).getTime();
    if (!Number.isNaN(ts)) {
      for (const ph of entry.phases) {
        const fromOk = !ph.from || ts >= new Date(ph.from).getTime();
        const untilOk = !ph.until || ts < new Date(ph.until).getTime();
        if (fromOk && untilOk) {
          return {
            input: Number(ph.input ?? entry.input) || 0,
            cache: Number(ph.cache ?? entry.cache) || 0,
            output: Number(ph.output ?? entry.output) || 0
          };
        }
      }
    }
  }

  return {
    input: Number(entry.input) || 0,
    cache: Number(entry.cache) || 0,
    output: Number(entry.output) || 0
  };
}

export function computeConversationUsage(conversationId, umInfo, { brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const cid = String(conversationId || "").trim();
  if (!cid || !/^[a-zA-Z0-9_-]{6,128}$/.test(cid)) {
    return {
      conversationId: cid,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      turns: 0,
      lastModel: null,
      costUsd: umInfo?.available ? 0 : null
    };
  }

  const tPath = path.join(brainRoot, cid, ".system_generated", "logs", "transcript.jsonl");
  if (!fs.existsSync(tPath)) {
    return {
      conversationId: cid,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      turns: 0,
      lastModel: null,
      costUsd: umInfo?.available ? 0 : null
    };
  }

  let stat;
  try {
    stat = fs.statSync(tPath);
  } catch {
    return {
      conversationId: cid,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      turns: 0,
      lastModel: null,
      costUsd: umInfo?.available ? 0 : null
    };
  }

  const cacheKey = `${cid}|${umInfo?.available ? umInfo.catalogVersion || "um" : "no-um"}`;
  const sig = `${Math.trunc(stat.mtimeMs)}:${stat.size}`;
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
  let anyPriced = false;

  try {
    const raw = fs.readFileSync(tPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line || !line.includes('"PLANNER_RESPONSE"')) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.type !== "PLANNER_RESPONSE") continue;
      const inTok = typeof obj.input_tokens === "number" ? obj.input_tokens : 0;
      const cacheTok = typeof obj.cache_read_tokens === "number" ? obj.cache_read_tokens : 0;
      const outTok = typeof obj.output_tokens === "number" ? obj.output_tokens : 0;
      if (obj.model) lastModel = obj.model;
      inputTokens += inTok;
      cacheReadTokens += cacheTok;
      outputTokens += outTok;
      turns += 1;

      if (umInfo?.available) {
        const rate = resolveModelRate(obj.model || lastModel, obj.created_at, umInfo);
        if (rate) {
          anyPriced = true;
          costUsd += (inTok * rate.input + cacheTok * rate.cache + outTok * rate.output) / 1_000_000;
        }
      }
    }
  } catch {}

  const stats = {
    conversationId: cid,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + outputTokens,
    turns,
    lastModel,
    costUsd: umInfo?.available ? (anyPriced || turns === 0 ? costUsd : 0) : null
  };

  if (transcriptStatsCache.size > 400) {
    transcriptStatsCache.clear();
  }
  transcriptStatsCache.set(cacheKey, { sig, stats });
  return stats;
}

export function computeProjectUsageSummary(proj, opts = {}) {
  const umInfo = loadOptionalUsageMonitorPricing(opts);
  const threads = listThreads(proj.defaultDir, { includeResolved: true });
  const entries = [];
  const seenCids = new Set();

  if (proj.coordinatorConversationId) {
    seenCids.add(proj.coordinatorConversationId);
    const st = computeConversationUsage(proj.coordinatorConversationId, umInfo, opts);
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
    if (th.conversationId && seenCids.has(th.conversationId)) continue;
    if (th.conversationId) seenCids.add(th.conversationId);

    const live = th.conversationId
      ? computeConversationUsage(th.conversationId, umInfo, opts)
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
    if (umInfo.available) {
      if (useLive && typeof live.costUsd === "number") {
        costUsd = live.costUsd;
      } else if (totalTokens > 0) {
        const rate = resolveModelRate(th.model, th.updatedAt, umInfo);
        costUsd = rate
          ? (inputTokens * rate.input + cacheReadTokens * rate.cache + outputTokens * rate.output) / 1_000_000
          : 0;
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
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalTokens,
      costUsd
    });
  }

  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;

  for (const e of entries) {
    totalInputTokens += e.inputTokens;
    totalCacheReadTokens += e.cacheReadTokens;
    totalOutputTokens += e.outputTokens;
    totalTokens += e.totalTokens;
    if (umInfo.available && typeof e.costUsd === "number") {
      totalCostUsd += e.costUsd;
    }
  }

  // Sort by totalTokens descending and calculate percentage share (Claude-style top threads list)
  const items = entries
    .map((e) => ({
      ...e,
      sharePct: totalTokens > 0 ? Math.round((e.totalTokens / totalTokens) * 1000) / 10 : 0,
      displayCost:
        umInfo.available && typeof e.costUsd === "number"
          ? Math.round(e.costUsd * umInfo.fxRate * 10000) / 10000
          : null
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  return {
    projectKey: proj.key,
    projectName: proj.name,
    usageMonitorInstalled: umInfo.available,
    currency: umInfo.currency,
    currencySymbol: umInfo.currencySymbol,
    fxRate: umInfo.fxRate,
    totals: {
      inputTokens: totalInputTokens,
      cacheReadTokens: totalCacheReadTokens,
      outputTokens: totalOutputTokens,
      totalTokens,
      costUsd: umInfo.available ? Math.round(totalCostUsd * 10000) / 10000 : null,
      displayCost: umInfo.available ? Math.round(totalCostUsd * umInfo.fxRate * 10000) / 10000 : null,
      conversationCount: items.length
    },
    items
  };
}
