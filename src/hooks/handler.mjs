import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findProjectByConversation,
  findProjectByDir
} from "../core/registry.mjs";
import {
  addActivityLog,
  getThreadByConversationId,
  listThreads,
  updateThreadRecord
} from "../core/db.mjs";
import {
  getMemoryStatus,
  readInstructions
} from "../core/memory.mjs";
import { computeMemoryDelta } from "../core/diff.mjs";
import { enqueueEvent } from "../core/queue.mjs";
import {
  ensureDir,
  readJsonSafe,
  resolveGlobalDataDir,
  writeJsonAtomic
} from "../core/paths.mjs";

const globalDataDir = resolveGlobalDataDir();
const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), ".gemini", "antigravity", "brain");
const COORDINATOR_PROTOCOL_VERSION = "1.4.0-v3";

const COORDINATOR_PROTOCOL_TEXT = [
  `## 协调者行为协议（Claude Projects 风格参谋长 · 严格遵守）`,
  `1. **默认极简回复**：像精干的参谋长一样说话，直给结论、不写小作文、不铺陈客套话、不复述用户刚说过的话、不替未展开的任务写长篇方案。`,
  `2. **先辨别「对话」还是「派活」**：用户在探讨思路、核对进展、提问或闲聊时，简洁直接回应并结合 MEMORY.md 给 1–3 条克制建议，**禁止自作主张派发讨论串**；只在用户明确要执行任务或确认拆分时才调用 \`hub_dispatch_thread\`。`,
  `3. **不确定先 1–2 句对齐，绝不盲猜硬派**：若需求宽泛、指代不明、存在多种理解或改动代价高，**先用 2–3 行反问确认方向与边界**，确认后再派发，严禁自行脑补需求。`,
  `4. **派发 \`prompt\` 的黄金分寸（传 What + Context + Redlines，不越权定 How）**：`,
  `   - 用户已给出明确指令/原稿 Prompt：忠实原样透传核心要求，绝不擅自改写、缩水或加戏；仅补充最小必要锚点（准确文件路径、相关 \`memory/topics/*.md\` 文件名、禁改/验收边界）；多路并行时可传 \`scopePaths\` 标明负责目录防冲突。`,
  `   - 用户给的是目标/问题：写清目标（What）、现状/已知坑点（Context）与验收约束（Constraints），**把具体做法与代码细节（How）留给读完源码的讨论串自主决策**，未读源码时禁止微观指挥。`,
  `5. **派发确认 ≤ 3 行**：仅汇报已派发 \`[讨论串标题](conversation://<id>)\`、一句话目标与选用模型，不要长篇预测讨论串将如何执行。`,
  `6. **自动回调验收 ≤ 5 行 & 主动维护记忆与看板**：收到 \`[讨论串自动汇报]\` 时，执行讨论串通常不会主动调懒加载的 \`hub_memory_write\`，因此**协调者负责在里程碑/新模块/重要修复标为 \`resolved\` 时顺手调用 \`hub_memory_write\` 与 \`hub_dashboard_upsert\` 做精炼增量更新**；随后仅用 **3–5 行**向用户输出核心结论、产出物/直达链接及是否需拍板，禁止复述全文或擅自续派新串。`,
  `7. **双层记忆与直达链接**：长明细写入 \`memory/topics/*.md\`，\`MEMORY.md\` 只留精炼索引；提及讨论串时附 \`[标题](conversation://<conversationId>)\` 链接。`
].join("\n");

const COORDINATOR_PROTOCOL_COMPACT_REMINDER = [
  `[Project Hub 上下文压缩后协议保鲜提醒]`,
  `- 继续保持极简参谋长风格：回复简洁直给、派发确认 ≤ 3 行、完工汇报 ≤ 5 行、禁止复述讨论串全文。`,
  `- 区分闲聊/讨论与派活，有歧义先 1–2 句对齐；派发 \`prompt\` 忠实透传用户意图并只补路径/记忆/约束（不越权定 How）。`,
  `- 重要讨论串验收标为 \`resolved\` 时，由协调者顺手更新 \`MEMORY.md\` / \`memory/topics/\` 与总览看板，未经用户确认禁止自动续派新串。`
].join("\n");

function countTranscriptCheckpoints(convId, explicitTranscriptPath = "") {
  const candidates = [];
  if (explicitTranscriptPath) candidates.push(explicitTranscriptPath);
  if (convId && /^[a-zA-Z0-9_-]{6,128}$/.test(convId)) {
    candidates.push(path.join(DEFAULT_BRAIN_ROOT, convId, ".system_generated", "logs", "transcript.jsonl"));
  }
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = fs.readFileSync(p, "utf8");
      const matches = raw.match(/"type"\s*:\s*"CHECKPOINT"/g);
      return matches ? matches.length : 0;
    } catch {}
  }
  return 0;
}

function countUnsyncedResolvedThreads(defaultDir, memoryUpdatedAt) {
  try {
    const resolved = listThreads(defaultDir, { status: "resolved", includeResolved: true });
    if (!resolved.length) return 0;
    if (!memoryUpdatedAt) return resolved.length;
    const memMs = new Date(memoryUpdatedAt).getTime() || 0;
    return resolved.filter((t) => (new Date(t.updatedAt || 0).getTime() || 0) > memMs).length;
  } catch {
    return 0;
  }
}

function formatDualEndExcerpt(rawText, headLen = 700, tailLen = 500) {
  const text = String(rawText || "").trim();
  if (!text) return "(无文本输出)";
  if (text.length <= headLen + tailLen) return text;
  const omitted = text.length - headLen - tailLen;
  return `${text.slice(0, headLen)}\n\n…(中间省略 ${omitted} 字，完整内容见讨论串)…\n\n${text.slice(-tailLen)}`;
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function getSessionStatePath(convId) {
  const dir = ensureDir(path.join(globalDataDir, "sessions"));
  const safe = String(convId || "unknown").replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(dir, `${safe}.json`);
}

function resolveProjectContext(payload) {
  const convId = payload.conversationId || "";
  if (convId) {
    const byConv = findProjectByConversation(convId, globalDataDir);
    if (byConv) {
      return {
        project: byConv.project,
        role: byConv.mapping.role || "thread",
        threadId: byConv.mapping.threadId || null
      };
    }
  }
  const candidates = [
    ...(Array.isArray(payload.workspacePaths) ? payload.workspacePaths : []),
    payload.cwd
  ].filter(Boolean);

  for (const dir of candidates) {
    const proj = findProjectByDir(dir, globalDataDir);
    if (proj) {
      return { project: proj, role: "project_chat", threadId: null };
    }
  }
  return null;
}

function parseTranscriptFinalReply(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { text: "", model: null, tokenUsage: {}, lastAskQuestion: "", userTurnCount: 0 };
  }
  try {
    const raw = fs.readFileSync(transcriptPath, "utf8");
    const lines = raw.trim().split("\n");
    let lastText = "";
    let lastModel = null;
    let totalIn = 0;
    let totalCache = 0;
    let totalOut = 0;
    let lastAskQuestion = "";
    let userTurnCount = 0;

    for (const line of lines) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        obj.type === "USER_INPUT" ||
        (obj.type === "SYSTEM_MESSAGE" && /<SYSTEM_MESSAGE>/.test(String(obj.content || "")))
      ) {
        // User or agentapi send-message started a new turn; clear any prior turn's ask_question flag
        lastAskQuestion = "";
        userTurnCount += 1;
      } else if (obj.type === "GENERIC" && lastAskQuestion) {
        // If ask_question succeeded (not ERROR / cancelled), user already answered it
        const contentStr = typeof obj.content === "string" ? obj.content : JSON.stringify(obj.content || "");
        if (obj.status !== "ERROR" && !/cancel|error|denied/i.test(contentStr)) {
          lastAskQuestion = "";
        }
      } else if (obj.type === "PLANNER_RESPONSE") {
        if (typeof obj.input_tokens === "number") totalIn += obj.input_tokens;
        if (typeof obj.cache_read_tokens === "number") totalCache += obj.cache_read_tokens;
        if (typeof obj.output_tokens === "number") totalOut += obj.output_tokens;
        if (obj.model) lastModel = obj.model;
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            if (tc && /ask_question|ask_user_question/i.test(tc.name || "")) {
              const argsObj =
                typeof tc.args === "string"
                  ? (() => { try { return JSON.parse(tc.args); } catch { return {}; } })()
                  : tc.args || tc.arguments || {};
              const qText =
                argsObj?.questions?.[0]?.question ||
                argsObj?.question ||
                argsObj?.prompt ||
                "讨论串发起提问，等待您选择或确认";
              lastAskQuestion = String(qText).trim();
            }
          }
        }
        if (typeof obj.content === "string" && obj.content.trim()) {
          lastText = obj.content.trim();
        }
      }
    }

    return {
      text: lastText,
      model: lastModel,
      lastAskQuestion,
      userTurnCount,
      tokenUsage: {
        inputTokens: totalIn,
        cacheReadTokens: totalCache,
        outputTokens: totalOut
      }
    };
  } catch {
    return { text: "", model: null, tokenUsage: {}, lastAskQuestion: "", userTurnCount: 0 };
  }
}

function extractSummaryAndWaiting(replyText) {
  const summaryMatch = replyText.match(/\[HUB_SUMMARY:\s*([^\]]+)\]/i);
  const waitingMatch = replyText.match(/\[HUB_WAITING:\s*([^\]]+)\]/i);

  let summary = summaryMatch ? summaryMatch[1].trim() : "";
  const waitingReason = waitingMatch ? waitingMatch[1].trim() : "";

  if (!summary && replyText) {
    const firstLine = replyText
      .replace(/\[HUB_(?:SUMMARY|WAITING):[^\]]*\]/gi, "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").replace(/[*`]/g, "").trim())
      .find((l) => l.length > 0);
    summary = (firstLine || "本轮执行已完成").slice(0, 120);
  }
  return {
    summary: summary || "本轮执行已完成",
    waitingReason
  };
}

function recordLastActiveSession(payload) {
  if (!payload?.conversationId) return;
  try {
    writeJsonAtomic(path.join(globalDataDir, "last-active-session.json"), {
      conversationId: payload.conversationId,
      workspacePaths: Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [],
      cwd: payload.cwd || "",
      modelName: payload.modelName || "",
      updatedAt: new Date().toISOString()
    });
  } catch {}
}

function handleSessionStart(payload) {
  recordLastActiveSession(payload);
  const ctx = resolveProjectContext(payload);
  if (!ctx) return {};

  const { project, role, threadId } = ctx;
  const instr = readInstructions(project.defaultDir);
  const mem = getMemoryStatus(project.defaultDir);
  const activeThreads = listThreads(project.defaultDir, { includeResolved: false });

  // Cache MEMORY.md mtime + content snapshot for token-saving Diff hot-sync
  const indexMtime = mem.index.updatedAt || "";
  const initCheckpoints = role === "coordinator" ? countTranscriptCheckpoints(payload.conversationId, payload.transcriptPath) : 0;
  writeJsonAtomic(getSessionStatePath(payload.conversationId), {
    projectKey: project.key,
    role,
    threadId,
    memoryUpdatedAt: indexMtime,
    memoryContent: mem.index.content,
    ...(role === "coordinator"
      ? {
          coordinatorProtocolVersion: COORDINATOR_PROTOCOL_VERSION,
          seenCheckpointCount: initCheckpoints,
          lastMemoryNudgeCount: 0
        }
      : {})
  });

  const linkedText = (project.linkedDirs || [])
    .map((d) => `- ${d.label}${d.isDefault ? " (默认主目录)" : ""}: ${d.path}`)
    .join("\n");

  const topicText =
    mem.topics.length > 0
      ? mem.topics.map((t) => `- \`${t.filename}\` (${t.bytes}B): ${t.preview}`).join("\n")
      : "- （暂无专题记忆文件）";

  const watermarkNote =
    mem.index.level === "over_limit"
      ? `⚠️ 注意：MEMORY.md 当前 ${mem.index.bytes}B 已超过建议上限 ${mem.index.softLimitBytes}B，请尽快将详细内容拆出到 memory/topics/ 瘦身。`
      : mem.index.level === "almost_full"
        ? `⚠️ 提醒：MEMORY.md 当前 ${mem.index.bytes}B 即将写满（上限 ${mem.index.softLimitBytes}B），新增明细建议写进 memory/topics/。`
        : "";

  const parts = [
    `[Project Hub 自动上下文注入] 项目：${project.name} (\`${project.key}\`) | 角色：${role}`,
    `项目默认目录：${project.defaultDir}`,
    linkedText ? `关联目录：\n${linkedText}` : "",
    instr.content.trim() ? `## 项目指令 (.project-hub/instructions.md)\n${instr.content.trim()}` : "",
    `## 共享项目记忆 (MEMORY.md · ${mem.index.bytes}/${mem.index.softLimitBytes}B)\n${watermarkNote ? watermarkNote + "\n" : ""}${mem.index.content.trim()}`,
    `## 按需专题记忆目录 (.project-hub/memory/topics/)\n${topicText}`
  ];

  if (role === "coordinator") {
    const waiting = activeThreads.filter((t) => t.status === "waiting_on_you" || t.status === "error");
    const working = activeThreads.filter((t) => t.status === "working");
    const ready = activeThreads.filter((t) => t.status === "ready_for_review");
    parts.push(
      `## 当前讨论串概览\n- 等待用户处理：${waiting.length} | 运行中：${working.length} | 待验收：${ready.length}\n` +
        activeThreads
          .slice(0, 12)
          .map((t) => `- [${t.status}] ${t.title} (${t.id}): ${t.statusSummary || ""}`)
          .join("\n")
    );
    parts.push(COORDINATOR_PROTOCOL_TEXT);
  } else if (role === "thread") {
    parts.push(
      `## 讨论串汇报协议\n- 发现重要决策、踩坑或状态变化时，请调用 \`hub_memory_write\` 更新记忆（明细写到 topic 文件，索引写到 MEMORY.md）。\n- 本轮结束时，在回复末尾附上一行 \`[HUB_SUMMARY: 一句话概括结果或当前卡点]\`；如需要用户人工操作/拍板，另附一行 \`[HUB_WAITING: 需要用户做的具体事项]\`。`
    );
  }

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: parts.filter(Boolean).join("\n\n")
        }
      }
    ]
  };
}

function handlePreInvocation(payload) {
  recordLastActiveSession(payload);
  const convId = payload.conversationId || "";
  if (!convId) return {};

  const ctx = resolveProjectContext(payload);
  if (!ctx || ctx.project?.missing) return {};

  const statePath = getSessionStatePath(convId);
  let sess = readJsonSafe(statePath, null);
  const mem = getMemoryStatus(ctx.project.defaultDir);
  const currentUpdatedAt = mem.index.updatedAt || "";
  const injectMsgs = [];
  let stateDirty = false;

  // Bootstrap session memory snapshot if conversation was bound to a project mid-session (e.g. hub_attach_current_project in Turn 1!)
  if (!sess?.projectKey || sess.projectKey !== ctx.project.key) {
    sess = {
      projectKey: ctx.project.key,
      role: ctx.role,
      threadId: ctx.threadId,
      memoryUpdatedAt: currentUpdatedAt,
      memoryContent: mem.index.content
    };
    stateDirty = true;
  }

  // One-shot zero-migration hot-upgrade for existing Coordinator conversations after plugin upgrade
  let injectedFullProtocol = false;
  if (ctx.role === "coordinator" && sess.coordinatorProtocolVersion !== COORDINATOR_PROTOCOL_VERSION) {
    sess.role = "coordinator";
    sess.coordinatorProtocolVersion = COORDINATOR_PROTOCOL_VERSION;
    sess.seenCheckpointCount = countTranscriptCheckpoints(convId, payload.transcriptPath);
    stateDirty = true;
    injectedFullProtocol = true;
    injectMsgs.push(
      `[Project Hub 协调者协议热升级 · ${COORDINATOR_PROTOCOL_VERSION}] 本插件已升级，从本轮起请按以下最新协调者行为规范执行（覆盖此前较宽松的旧协议，仅本次一次性同步）：\n\n${COORDINATOR_PROTOCOL_TEXT}`
    );
  }

  // P2: Post-CHECKPOINT protocol freshness reminder for long-running Coordinators
  if (ctx.role === "coordinator" && !injectedFullProtocol) {
    const cpCount = countTranscriptCheckpoints(convId, payload.transcriptPath);
    const prevCp = typeof sess.seenCheckpointCount === "number" ? sess.seenCheckpointCount : 0;
    if (cpCount > prevCp) {
      sess.seenCheckpointCount = cpCount;
      stateDirty = true;
      injectMsgs.push(COORDINATOR_PROTOCOL_COMPACT_REMINDER);
    }
  }

  // P1: Gentle memory/dashboard lag nudge when >= 3 threads were resolved since last MEMORY.md update
  if (ctx.role === "coordinator") {
    const unsynced = countUnsyncedResolvedThreads(ctx.project.defaultDir, currentUpdatedAt);
    if (unsynced >= 3 && sess.lastMemoryNudgeCount !== unsynced) {
      sess.lastMemoryNudgeCount = unsynced;
      stateDirty = true;
      injectMsgs.push(
        `💡 [Project Hub 记忆同步提醒] 自上次更新 MEMORY.md 以来已有 ${unsynced} 条新完工讨论串，建议在本轮处理完后顺手调用 \`hub_memory_write\` 与 \`hub_dashboard_upsert\` 做一次精炼增量同步。`
      );
    } else if (unsynced < 3 && sess.lastMemoryNudgeCount) {
      sess.lastMemoryNudgeCount = 0;
      stateDirty = true;
    }
  }

  // MEMORY.md changed by another thread mid-conversation -> compute token-saving diff!
  if (currentUpdatedAt && currentUpdatedAt !== sess.memoryUpdatedAt) {
    const delta = computeMemoryDelta(sess.memoryContent ?? "", mem.index.content);
    sess.memoryUpdatedAt = currentUpdatedAt;
    sess.memoryContent = mem.index.content;
    stateDirty = true;

    if (delta.changed) {
      const msg =
        delta.mode === "diff"
          ? `[Project Hub 记忆热同步 · 增量 Diff] 项目「${ctx.project.name}」的 MEMORY.md 刚有更新（本次仅注入变更片段，节省约 ${delta.savedChars} 字符）：\n\n\`\`\`diff\n${delta.text}\n\`\`\``
          : `[Project Hub 记忆热同步 · 全量刷新] 项目「${ctx.project.name}」的 MEMORY.md 已大幅改写（${mem.index.bytes}B），最新内容如下：\n\n${delta.text}`;
      injectMsgs.push(msg);
    }
  }

  if (stateDirty) {
    writeJsonAtomic(statePath, sess);
  }

  if (injectMsgs.length === 0) {
    return {};
  }

  return {
    injectSteps: injectMsgs.map((m) => ({
      systemMessage: {
        systemMessage: m
      }
    }))
  };
}

function handlePreToolUse(payload) {
  const toolName = payload?.toolCall?.name || "";
  if (!/ask_question|ask_user_question|notify_user/i.test(toolName)) {
    return { decision: "allow" };
  }

  const ctx = resolveProjectContext(payload);
  if (!ctx || ctx.project?.missing) return { decision: "allow" };

  const { project, role } = ctx;
  const convId = payload.conversationId || "";
  const rawArgs = payload?.toolCall?.args;
  const args =
    typeof rawArgs === "string"
      ? (() => { try { return JSON.parse(rawArgs); } catch { return {}; } })()
      : rawArgs || {};
  const questions = args.questions || [];
  const firstQ = questions[0]?.question || args.question || args.message || "需要你做出选择或确认";
  const allQuestions = questions.map((q) => q.question).filter(Boolean).join(" / ") || firstQ;

  let threadTitle = role === "coordinator" ? `[协调者] ${project.name}` : project.name;
  let threadId = ctx.threadId;

  if (role === "thread" && convId) {
    const updated = updateThreadRecord(project.defaultDir, convId, {
      status: "waiting_on_you",
      statusSummary: `等待回答：${firstQ.slice(0, 100)}`,
      waitingReason: allQuestions.slice(0, 240),
      unread: true
    });
    if (updated) {
      threadTitle = updated.title;
      threadId = updated.id;
    }
  }

  addActivityLog(project.defaultDir, {
    eventType: "waiting_ask_question",
    threadId,
    conversationId: convId,
    summary: firstQ
  });

  if (project.notifications?.toast !== false) {
    enqueueEvent(
      {
        type: "notify_user",
        level: "waiting",
        projectKey: project.key,
        projectName: project.name,
        threadId,
        threadTitle,
        conversationId: convId,
        title: `等待您处理 · ${project.name}`,
        body: `${threadTitle}：${firstQ}`,
        silent: project.notifications?.sound === false,
        flash: project.notifications?.taskbarFlash !== false
      },
      globalDataDir
    );
  }

  return { decision: "allow" };
}

function handleStop(payload) {
  const convId = payload.conversationId || "";
  if (!convId) return {};

  const ctx = resolveProjectContext(payload);
  // Only auto-report from tracked worker threads (never recurse on Coordinator Stop!)
  if (!ctx || ctx.role !== "thread") return {};

  const { project } = ctx;
  const thread = getThreadByConversationId(project.defaultDir, convId);
  if (!thread) return {};

  const reason = payload.terminationReason || "NO_TOOL_CALL";
  const errMsg = payload.error || "";
  const parsed = parseTranscriptFinalReply(payload.transcriptPath);
  const { summary, waitingReason } = extractSummaryAndWaiting(parsed.text);

  const hasHardEscalation =
    reason === "ERROR" ||
    Boolean(errMsg) ||
    reason === "USER_CANCELED" ||
    reason === "MAX_INVOCATIONS" ||
    reason === "MAX_FORCED_INVOCATIONS" ||
    reason === "MAX_TOKEN_BUDGET_EXCEEDED" ||
    Boolean(waitingReason) ||
    Boolean(parsed.lastAskQuestion);

  // P0 Gate 1: Mid-run pauses (waiting on background commands, timers, subagents, or Swarm workers)
  // NEVER mark ready_for_review, NEVER fire "done" toast, NEVER wake Coordinator!
  const isMidRunPause =
    !hasHardEscalation && (payload.fullyIdle === false || reason === "TERMINAL_CUSTOM_HOOK");

  if (isMidRunPause) {
    updateThreadRecord(project.defaultDir, thread.id, {
      status: "working",
      statusSummary: summary || thread.statusSummary || "仍在后台执行中…",
      waitingReason: "",
      unread: false,
      model: parsed.model || thread.model,
      tokenUsage: parsed.tokenUsage
    });
    addActivityLog(project.defaultDir, {
      eventType: "thread_mid_turn_pause",
      threadId: thread.id,
      conversationId: convId,
      summary: `[working · ${reason}${payload.fullyIdle === false ? " · fullyIdle=false" : ""}] ${summary}`,
      payload: { terminationReason: reason, fullyIdle: payload.fullyIdle ?? null }
    });
    return {};
  }

  let nextStatus = "ready_for_review";
  let nextWaiting = "";
  let notifyLevel = "done";

  if (reason === "ERROR" || errMsg) {
    nextStatus = "error";
    nextWaiting = errMsg || "讨论串执行出错";
    notifyLevel = "error";
  } else if (reason === "MAX_INVOCATIONS" || reason === "MAX_FORCED_INVOCATIONS" || reason === "MAX_TOKEN_BUDGET_EXCEEDED") {
    nextStatus = "waiting_on_you";
    nextWaiting = `已触发暂停原因：${reason}`;
    notifyLevel = "waiting";
  } else if (reason === "USER_CANCELED") {
    nextStatus = "idle";
    nextWaiting = "";
    notifyLevel = "info";
  } else if (waitingReason) {
    nextStatus = "waiting_on_you";
    nextWaiting = waitingReason;
    notifyLevel = "waiting";
  } else if (parsed.lastAskQuestion) {
    // Background ask_question may auto-cancel in unopened tabs -> still escalate cleanly to Waiting on You!
    nextStatus = "waiting_on_you";
    nextWaiting = `等待回答：${parsed.lastAskQuestion}`;
    notifyLevel = "waiting";
  }

  // P0 Gate 2: Duplicate-summary anti-spam debounce (prevents Swarm/repeated Stop from flooding Coordinator with identical summary within 2 min)
  const threadSessPath = getSessionStatePath(convId);
  const threadSess = readJsonSafe(threadSessPath, {}) || {};
  const isDuplicateWake =
    !hasHardEscalation &&
    threadSess.lastWakeSummary === summary &&
    threadSess.lastWakeUserTurnCount === parsed.userTurnCount &&
    Date.now() - Number(threadSess.lastWakeAtMs || 0) < 120_000;

  const updated = updateThreadRecord(project.defaultDir, thread.id, {
    status: nextStatus,
    statusSummary: nextWaiting ? nextWaiting.slice(0, 120) : summary,
    waitingReason: nextWaiting,
    unread: isDuplicateWake ? thread.unread : true,
    model: parsed.model || thread.model,
    tokenUsage: parsed.tokenUsage
  });

  addActivityLog(project.defaultDir, {
    eventType: isDuplicateWake ? "thread_stop_deduped" : "thread_stopped",
    threadId: thread.id,
    conversationId: convId,
    summary: `[${nextStatus}${isDuplicateWake ? " · deduped" : ""}] ${updated?.statusSummary || summary}`,
    payload: { terminationReason: reason, error: errMsg, fullyIdle: payload.fullyIdle ?? null }
  });

  if (isDuplicateWake) {
    return {};
  }

  // Notify user via Toast + Floating Widget + Flash when waiting/error (or done if enabled)
  if (
    project.notifications?.toast !== false &&
    (notifyLevel === "waiting" || notifyLevel === "error" || notifyLevel === "done")
  ) {
    const prefix =
      notifyLevel === "error"
        ? "讨论串出错"
        : notifyLevel === "waiting"
          ? "等待您处理"
          : "讨论串已完成";
    enqueueEvent(
      {
        type: "notify_user",
        level: notifyLevel,
        projectKey: project.key,
        projectName: project.name,
        threadId: thread.id,
        threadTitle: thread.title,
        conversationId: convId,
        title: `${prefix} · ${project.name}`,
        body: `${thread.title}：${nextWaiting || summary}`,
        silent: project.notifications?.sound === false,
        flash: (notifyLevel === "waiting" || notifyLevel === "error") && project.notifications?.taskbarFlash !== false
      },
      globalDataDir
    );
  }

  // Wake up Coordinator automatically unless project is paused or canceled by user
  if (project.coordinatorConversationId && !project.paused && reason !== "USER_CANCELED") {
    writeJsonAtomic(threadSessPath, {
      ...threadSess,
      projectKey: project.key,
      role: "thread",
      threadId: thread.id,
      lastWakeSummary: summary,
      lastWakeUserTurnCount: parsed.userTurnCount,
      lastWakeAtMs: Date.now()
    });

    // P2: Dual-end truncation (head 700 + tail 500) so trailing risks, errors & decision options are never cut off
    const excerpt = formatDualEndExcerpt(parsed.text, 700, 500);
    const mem = getMemoryStatus(project.defaultDir);
    const unsyncedResolved = countUnsyncedResolvedThreads(project.defaultDir, mem.index.updatedAt || "");
    const lagNote =
      unsyncedResolved >= 3
        ? `\n💡 提示：已有 ${unsyncedResolved} 条已解决讨论串尚未同步到 \`MEMORY.md\` / 总览看板，验收本轮时请顺手做一次精炼增量更新。`
        : "";

    const wakeMsg = [
      `[讨论串自动汇报] 项目：${project.name}`,
      `- 讨论串：[${thread.title}](conversation://${convId}) (\`${thread.id}\`)`,
      `- 状态：\`${nextStatus}\`${nextWaiting ? ` | 需用户处理：${nextWaiting}` : ""}`,
      `- 一句话摘要：${summary}`,
      ``,
      `### 讨论串最终输出节选`,
      excerpt,
      ``,
      `请作为协调者按极简参谋长原则验收以上汇报：执行线程通常不会主动写共享记忆，若本串交付了重要里程碑/决策/修复并准备标为 \`resolved\`，请由协调者顺手调用 \`hub_memory_write\` 与 \`hub_dashboard_upsert\` 做精炼增量更新，并按需调用 \`hub_thread_update\`；随后仅用 **3–5 行**向用户输出核心结论、产出物/直达链接与是否需拍板（禁止复述全文；未经用户明确指示禁止自动续派新讨论串）。${lagNote}`
    ].join("\n");

    enqueueEvent(
      {
        type: "wake_coordinator",
        projectKey: project.key,
        projectName: project.name,
        coordinatorConversationId: project.coordinatorConversationId,
        threadId: thread.id,
        threadConversationId: convId,
        title: `讨论串汇报 · ${thread.title}`,
        message: wakeMsg
      },
      globalDataDir
    );
  }

  return {};
}

try {
  const raw = readStdin().trim();
  const payload = raw ? JSON.parse(raw) : {};
  const ev = payload.hookEventName || "";
  let out = {};
  if (ev === "SessionStart") out = handleSessionStart(payload);
  else if (ev === "PreInvocation") out = handlePreInvocation(payload);
  else if (ev === "PreToolUse") out = handlePreToolUse(payload);
  else if (ev === "Stop") out = handleStop(payload);
  process.stdout.write(JSON.stringify(out) + "\n");
} catch (e) {
  console.error("[project-hub hook error]", e?.message || e);
  process.stdout.write("{}\n");
}
