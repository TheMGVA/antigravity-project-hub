import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), ".gemini", "antigravity", "brain");
const VALID_CONV_ID_RE = /^[a-zA-Z0-9_-]{6,128}$/;
const MAX_ITEM_CHARS = 16000;

function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function cleanUserInputText(raw) {
  if (!raw || typeof raw !== "string") {
    return { text: "", injectedContext: false, viaPanelFollowup: false };
  }
  let text = raw;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch) {
    text = reqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "");
  }
  text = text.trim();

  // Strip optional panel or coordinator follow-up marker cleanly
  let viaPanelFollowup = false;
  if (/^\[Project Hub (?:面板追问|协调者追加指令)\]/.test(text)) {
    viaPanelFollowup = true;
    text = text.replace(/^\[Project Hub (?:面板追问|协调者追加指令)\]\s*/i, "").trim();
  }

  // Unwrap verbose Project Hub initial dispatch boilerplate so users see the clean task prompt
  let injectedContext = false;
  if (/^\[Project Hub (?:讨论串任务|定时例程讨论串)\]/.test(text)) {
    injectedContext = true;
    const taskMatch = text.match(/###\s*(?:本讨论串具体任务|例程任务)\s*\n+([\s\S]*?)(?:\n+---\n+###\s*完工汇报规范|$)/);
    if (taskMatch && taskMatch[1].trim()) {
      text = taskMatch[1].trim();
    }
  }

  return {
    text: text.slice(0, MAX_ITEM_CHARS),
    injectedContext,
    viaPanelFollowup
  };
}

function parseSystemMessage(raw) {
  if (!raw || typeof raw !== "string") return null;
  // Antigravity prepends prose containing `<SYSTEM_MESSAGE>` before the real `<SYSTEM_MESSAGE>...</SYSTEM_MESSAGE>` block
  const lastOpen = raw.lastIndexOf("<SYSTEM_MESSAGE>");
  const lastClose = raw.lastIndexOf("</SYSTEM_MESSAGE>");
  const inner = (
    lastOpen >= 0 && lastClose > lastOpen
      ? raw.slice(lastOpen + "<SYSTEM_MESSAGE>".length, lastClose)
      : raw
  ).trim();
  if (!inner) return null;

  // Ignore internal background task notifications & Project Hub hook injections
  if (/sender=[^\s]+\/task-\d+/i.test(inner)) return null;
  if (/\[Project Hub (?:自动上下文注入|记忆热同步|共享记忆增量同步|协调者协议热升级|上下文压缩后协议保鲜提醒|记忆同步提醒)/.test(inner)) {
    return null;
  }

  // Parse agentapi send-message payloads: [Message] timestamp=... sender=... content=...
  const msgMatch = inner.match(/^\[Message\][^\n]*?content=([\s\S]*)$/i);
  if (msgMatch) {
    let payload = msgMatch[1].trim();
    let viaPanelFollowup = false;
    if (/^\[Project Hub (?:面板追问|协调者追加指令)\]/.test(payload)) {
      viaPanelFollowup = true;
      payload = payload.replace(/^\[Project Hub (?:面板追问|协调者追加指令)\]\s*/i, "").trim();
    }
    if (!payload) return null;
    return {
      text: payload.slice(0, MAX_ITEM_CHARS),
      viaPanelFollowup
    };
  }
  return null;
}

function parseAskQuestionCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return null;
  const askCall = toolCalls.find((tc) => tc && tc.name === "ask_question");
  if (!askCall) return null;
  const rawQuestions = askCall.args?.questions;
  let parsed = null;
  if (Array.isArray(rawQuestions)) {
    parsed = rawQuestions;
  } else if (typeof rawQuestions === "string") {
    parsed = safeJsonParse(rawQuestions);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return [{ question: "讨论串正在等待你在原生界面做出选择", options: [] }];
  }
  return parsed.slice(0, 6).map((q) => ({
    question: String(q?.question || "请选择").slice(0, 400),
    options: Array.isArray(q?.options) ? q.options.slice(0, 8).map((o) => String(o).slice(0, 160)) : []
  }));
}

function summarizeToolCalls(toolNames) {
  const counts = new Map();
  for (const name of toolNames) {
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const parts = [];
  for (const [name, count] of counts.entries()) {
    parts.push(count > 1 ? `${name} ×${count}` : name);
  }
  return parts.join(", ");
}

function loadFullLinesMap(fullPath, neededSteps) {
  const map = new Map();
  if (!neededSteps.size || !fs.existsSync(fullPath)) return map;
  try {
    const raw = fs.readFileSync(fullPath, "utf8");
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      // Fast pre-check before JSON.parse on giant transcript_full.jsonl
      const stepMatch = line.match(/"step_index"\s*:\s*(\d+)/);
      if (!stepMatch) continue;
      const idx = Number(stepMatch[1]);
      if (!neededSteps.has(idx)) continue;
      const obj = safeJsonParse(line);
      if (obj && typeof obj.content === "string") {
        map.set(idx, obj.content);
      }
    }
  } catch {
    // Best-effort fallback to compact transcript
  }
  return map;
}

export function readThreadTranscript(conversationId, { limit = 80, brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const cid = String(conversationId || "").trim();
  if (!cid || !VALID_CONV_ID_RE.test(cid)) {
    return {
      exists: false,
      conversationId: cid,
      signature: "",
      items: [],
      totalItems: 0,
      hasMore: false,
      lastModel: null,
      tokenUsage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      pendingAskQuestion: null
    };
  }

  const logsDir = path.join(brainRoot, cid, ".system_generated", "logs");
  const compactPath = path.join(logsDir, "transcript.jsonl");
  const fullPath = path.join(logsDir, "transcript_full.jsonl");

  if (!fs.existsSync(compactPath)) {
    return {
      exists: false,
      conversationId: cid,
      signature: "",
      items: [],
      totalItems: 0,
      hasMore: false,
      lastModel: null,
      tokenUsage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      pendingAskQuestion: null
    };
  }

  let stat;
  try {
    stat = fs.statSync(compactPath);
  } catch {
    return {
      exists: false,
      conversationId: cid,
      signature: "",
      items: [],
      totalItems: 0,
      hasMore: false,
      lastModel: null,
      tokenUsage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      pendingAskQuestion: null
    };
  }

  const signature = `${Math.trunc(stat.mtimeMs)}:${stat.size}`;
  let raw = "";
  try {
    raw = fs.readFileSync(compactPath, "utf8");
  } catch {
    return {
      exists: false,
      conversationId: cid,
      signature,
      items: [],
      totalItems: 0,
      hasMore: false,
      lastModel: null,
      tokenUsage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      pendingAskQuestion: null
    };
  }

  const records = [];
  const truncatedSteps = new Set();
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const obj = safeJsonParse(line);
    if (!obj) continue;
    records.push(obj);
    if (
      (obj.type === "USER_INPUT" || obj.type === "PLANNER_RESPONSE" || obj.type === "SYSTEM_MESSAGE") &&
      Array.isArray(obj.truncated_fields) &&
      obj.truncated_fields.includes("content") &&
      typeof obj.step_index === "number"
    ) {
      truncatedSteps.add(obj.step_index);
    }
  }

  const fullMap = loadFullLinesMap(fullPath, truncatedSteps);

  const items = [];
  let lastModel = null;
  let totalIn = 0;
  let totalCache = 0;
  let totalOut = 0;
  let pendingToolNames = [];
  let pendingToolStart = null;
  let pendingAskQuestion = null;

  const flushTools = () => {
    if (pendingToolNames.length === 0) return;
    items.push({
      kind: "tool_group",
      count: pendingToolNames.length,
      summary: summarizeToolCalls(pendingToolNames),
      createdAt: pendingToolStart
    });
    pendingToolNames = [];
    pendingToolStart = null;
  };

  for (const obj of records) {
    const content =
      typeof obj.step_index === "number" && fullMap.has(obj.step_index)
        ? fullMap.get(obj.step_index)
        : obj.content;

    if (obj.type === "USER_INPUT") {
      flushTools();
      pendingAskQuestion = null;
      const cleaned = cleanUserInputText(content);
      if (!cleaned.text) continue;
      items.push({
        kind: "user",
        stepIndex: obj.step_index ?? null,
        text: cleaned.text,
        injectedContext: cleaned.injectedContext,
        viaPanelFollowup: cleaned.viaPanelFollowup,
        createdAt: obj.created_at || null
      });
      continue;
    }

    if (obj.type === "SYSTEM_MESSAGE") {
      const parsedSys = parseSystemMessage(content);
      if (!parsedSys) continue;
      flushTools();
      pendingAskQuestion = null;
      items.push({
        kind: parsedSys.viaPanelFollowup ? "user" : "system_message",
        stepIndex: obj.step_index ?? null,
        text: parsedSys.text,
        viaPanelFollowup: parsedSys.viaPanelFollowup,
        createdAt: obj.created_at || null
      });
      continue;
    }

    if (obj.type === "PLANNER_RESPONSE") {
      if (obj.model) lastModel = obj.model;
      if (typeof obj.input_tokens === "number") totalIn += obj.input_tokens;
      if (typeof obj.cache_read_tokens === "number") totalCache += obj.cache_read_tokens;
      if (typeof obj.output_tokens === "number") totalOut += obj.output_tokens;

      const askQuestions = parseAskQuestionCalls(obj.tool_calls);
      const visibleRaw = typeof content === "string" ? content.trim() : "";

      if (visibleRaw) {
        flushTools();
        let hubSummary = "";
        let hubWaiting = "";
        const hubMemories = [];
        const sumMatch = visibleRaw.match(/\[HUB_SUMMARY:\s*([^\]]+)\]/i);
        if (sumMatch) hubSummary = sumMatch[1].trim();
        const waitMatch = visibleRaw.match(/\[HUB_WAITING:\s*([^\]]+)\]/i);
        if (waitMatch) hubWaiting = waitMatch[1].trim();
        const memRe = /\[HUB_MEMORY:\s*([^\]]+)\]/gi;
        let mm;
        while ((mm = memRe.exec(visibleRaw)) !== null && hubMemories.length < 5) {
          const mTxt = mm[1].trim();
          if (mTxt && !hubMemories.includes(mTxt)) hubMemories.push(mTxt);
        }

        const cleanedReply = visibleRaw
          .replace(/\n?\s*\[HUB_SUMMARY:\s*[^\]]+\]\s*/gi, "\n")
          .replace(/\n?\s*\[HUB_WAITING:\s*[^\]]+\]\s*/gi, "\n")
          .replace(/\n?\s*\[HUB_MEMORY:\s*[^\]]+\]\s*/gi, "\n")
          .trim()
          .slice(0, MAX_ITEM_CHARS);

        items.push({
          kind: "assistant",
          stepIndex: obj.step_index ?? null,
          text: cleanedReply || hubSummary || visibleRaw.slice(0, MAX_ITEM_CHARS),
          model: obj.model || lastModel || null,
          hubSummary,
          hubWaiting,
          hubMemories,
          toolCount: Array.isArray(obj.tool_calls) ? obj.tool_calls.length : 0,
          createdAt: obj.created_at || null
        });
      } else if (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0 && !askQuestions) {
        if (!pendingToolStart) pendingToolStart = obj.created_at || null;
        for (const tc of obj.tool_calls) {
          if (tc?.name && tc.name !== "update_focus" && tc.name !== "update_steps") {
            pendingToolNames.push(tc.name);
          }
        }
      }

      if (askQuestions) {
        flushTools();
        pendingAskQuestion = {
          questions: askQuestions,
          createdAt: obj.created_at || null
        };
        items.push({
          kind: "waiting_question",
          stepIndex: obj.step_index ?? null,
          questions: askQuestions,
          createdAt: obj.created_at || null
        });
      }
      continue;
    }

    if (obj.type === "ERROR_MESSAGE") {
      flushTools();
      const errText = String(obj.error || obj.content || "执行发生错误").trim().slice(0, 2000);
      items.push({
        kind: "error",
        stepIndex: obj.step_index ?? null,
        text: errText,
        createdAt: obj.created_at || null
      });
    }
  }

  flushTools();

  const maxItems = Math.max(10, Math.min(200, Number(limit) || 80));
  const totalItems = items.length;
  const sliced = totalItems > maxItems ? items.slice(totalItems - maxItems) : items;

  return {
    exists: true,
    conversationId: cid,
    signature,
    items: sliced,
    totalItems,
    hasMore: totalItems > maxItems,
    lastModel,
    tokenUsage: {
      inputTokens: totalIn,
      cacheReadTokens: totalCache,
      outputTokens: totalOut
    },
    pendingAskQuestion
  };
}
