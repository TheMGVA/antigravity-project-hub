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
  getThreadById,
  listThreads,
  updateThreadRecord
} from "../core/db.mjs";
import {
  buildGoalContinuationReason,
  buildThreadModesProtocolText,
  clampGoalMaxRounds,
  computeModesSignature,
  hasGoalCancelledMarker,
  hasGoalCompleteMarker,
  stripGoalMarkers
} from "../core/modes.mjs";
import {
  getMemoryIndexStatus,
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
const COORDINATOR_PROTOCOL_VERSION = "1.5.1-v5";

const COORDINATOR_PROTOCOL_TEXT = [
  `## 协调者行为协议（Claude Projects 风格参谋长 · 严格遵守）`,
  `1. **默认极简回复**：像精干的参谋长一样说话，直给结论、不写小作文、不铺陈客套话、不复述用户刚说过的话、不替未展开的任务写长篇方案。`,
  `2. **先辨别「对话」还是「派活」**：用户在探讨思路、核对进展、提问或闲聊时，简洁直接回应（可快速读 1–2 个轻量文档或 \`MEMORY.md\` 核对事实）并给 1–3 条克制建议，**禁止自作主张派发讨论串**；只在用户明确要执行任务或确认拆分时才派发。`,
  `3. **不确定先 1–2 句对齐，绝不盲猜硬派**：若需求宽泛、指代不明、存在多种理解或改动代价高，**先用 2–3 行反问确认方向与边界**，确认后再派发，严禁自行脑补需求。`,
  `4. **追问旧串 vs 新开串 & 派发 \`prompt\` 黄金分寸**：`,
  `   - **同主题补充/修正**：优先用 \`hub_send_thread_message\` 向原讨论串追加指令（自动保留原上下文与取消归档），不要每次小追问都新开讨论串；验收需要查看完整对话细节时调用 \`hub_thread_read\`。`,
  `   - **新开独立任务（\`hub_dispatch_thread\`）**：用户已给出明确指令/原稿 Prompt 时忠实原样透传核心要求，仅补最小必要锚点（文件路径、\`memory/topics/*.md\` 文件名、约束红线、多路并行时的 \`scopePaths\`）；用户给的是目标/问题时只写清 What + Context + Constraints，**把具体实现（How）留给读完源码的讨论串自主决策**。`,
  `5. **Antigravity 斜杠模式透传（\`modes\` / \`skills\`）**：`,
  `   - 用户要求讨论串开启 \`goal\` / \`swarm\` / \`plan\` / \`boost\` / \`grill-me\` / \`teamwork\` / \`browser\` / \`learn\` / \`schedule\` 或某自定义技能时，必须通过 \`hub_dispatch_thread\` / \`hub_send_thread_message\` 的 \`modes\` / \`skills\` 参数结构化传达（不要只把 \`/goal\` \`/swarm\` 当纯文本塞进 prompt，因为 API 纯文本不会触发原生解析）。`,
  `   - **严格限制 \`swarm\`**：仅在用户明确要求为该任务开启 Swarm 时才传 \`"swarm"\`，禁止自作主张开启。`,
  `   - **防协调者自锁**：若用户不小心在协调者聊天框直接敲了原生 \`/goal\` 而意图只是派发一个 Goal 讨论串，派发时传 \`modes: ["goal"]\` 并在协调者简短回复末尾附 \`<!-- GOAL_CANCELLED -->\` 立即解除协调者自身的循环。`,
  `   - \`/compact\` 为原生客户端专属指令，无法远程透传，需提示用户点击讨论串链接进入原生框输入。`,
  `6. **派发/追问确认 ≤ 3 行**：仅汇报 \`[讨论串标题](conversation://<id>)\`、一句话目标、模型与激活模式（如有），不写长篇预测。`,
  `7. **自动回调验收 ≤ 5 行 & 主动维护记忆与看板**：收到 \`[讨论串自动汇报]\`（或批量汇报）时，若含「待沉淀记忆」或里程碑/重要修复标为 \`resolved\`，由协调者顺手调用 \`hub_memory_write\` 与 \`hub_dashboard_upsert\` 做精炼增量更新；随后仅用 **3–5 行**向用户输出核心结论、产出物/直达链接及是否需拍板，禁止复述全文或未经确认擅自续派新串。`,
  `8. **双层记忆与直达链接**：长明细写入 \`memory/topics/*.md\`，\`MEMORY.md\` 只留精炼索引；提及讨论串时附 \`[标题](conversation://<conversationId>)\` 链接。`
].join("\n");

const COORDINATOR_PROTOCOL_COMPACT_REMINDER = [
  `[Project Hub 上下文压缩后协议保鲜提醒]`,
  `- 继续保持极简参谋长风格：回复简洁直给、派发确认 ≤ 3 行、完工汇报 ≤ 5 行、禁止复述讨论串全文。`,
  `- 区分闲聊/讨论与派活，有歧义先 1–2 句对齐；同主题追问优先 \`hub_send_thread_message\`，新开串忠实透传用户意图并只补路径/记忆/约束（不越权定 How）。`,
  `- 用户要求讨论串启用 \`goal\`/\`swarm\`/\`plan\`/\`boost\` 等模式时通过 \`modes\`/\`skills\` 透传（\`swarm\` 仅用户明确要求时开启；误触发协调者自身 \`/goal\` 时附 \`<!-- GOAL_CANCELLED -->\` 脱困）。`,
  `- 验收标为 \`resolved\` 或收到 \`[HUB_MEMORY]\` 建议时，由协调者顺手更新 \`MEMORY.md\` / \`memory/topics/\` 与总览看板，未经用户确认禁止自动续派新串。`
].join("\n");

const THREAD_PROTOCOL_TEXT = [
  `## 讨论串执行与汇报协议（Worker Thread）`,
  `1. **身份边界**：你是独立的**执行讨论串**，不是项目协调者——请专注亲自完成任务（需要并行子任务时使用原生 \`invoke_subagent\` 或 \`/swarm\`），**不要调用 \`hub_dispatch_thread\` 套娃派发新讨论串**，也不要把 \`.project-hub/instructions.md\` 中写给协调者的路由规则套用到自己身上。`,
  `2. **并行防冲突**：若任务指定了 \`scopePaths\`（负责范围），仅修改范围内文件；如发现必须改动范围外文件，不要擅自修改，通过 \`[HUB_WAITING: ...]\` 说明原因交由协调者协调。`,
  `3. **自主闭环，克制打断**：拿到明确目标后自主读码、实现并验证，不要为小细节反复中途停下反问；仅在遇到真实架构歧义、缺凭证/外部权限或不可逆高风险变更时才暂停提问。`,
  `4. **免工具收尾标签**：无需专门调用懒加载的 \`hub_memory_write\`；完工回复末尾请附 \`[HUB_SUMMARY: 一句话概括结果、验证情况或卡点]\`，如有值得沉淀到项目记忆的关键架构决策或踩坑，顺手附 1–2 行 \`[HUB_MEMORY: 一句话关键决策/踩坑]\` 交由协调者统一落盘；如需用户人工操作/拍板，另附 \`[HUB_WAITING: 具体事项]\`。`
].join("\n");

function didSelfJustWriteMemory(convId, explicitTranscriptPath = "") {
  const candidates = [];
  if (explicitTranscriptPath) candidates.push(explicitTranscriptPath);
  if (convId && /^[a-zA-Z0-9_-]{6,128}$/.test(convId)) {
    candidates.push(path.join(DEFAULT_BRAIN_ROOT, convId, ".system_generated", "logs", "transcript.jsonl"));
  }
  for (const p of candidates) {
    let fd = -1;
    try {
      if (!fs.existsSync(p)) continue;
      const st = fs.statSync(p);
      if (st.size === 0) continue;
      const readLen = Math.min(st.size, 65536);
      const buf = Buffer.alloc(readLen);
      fd = fs.openSync(p, "r");
      fs.readSync(fd, buf, 0, readLen, st.size - readLen);
      const lines = buf.toString("utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
      // Scan backward through the current turn (until USER_INPUT) to catch hub_memory_write on MEMORY.md (not topic files)
      for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
        let obj;
        try {
          obj = JSON.parse(lines[i]);
        } catch {
          continue;
        }
        if (obj.type === "USER_INPUT") break;
        if (obj.type === "PLANNER_RESPONSE" && Array.isArray(obj.tool_calls)) {
          const wroteIndex = obj.tool_calls.some((tc) => {
            if (!/hub_memory_write|app_save_memory/i.test(String(tc?.name || ""))) return false;
            const argsObj =
              typeof tc.args === "string"
                ? (() => { try { return JSON.parse(tc.args); } catch { return {}; } })()
                : tc.args || tc.arguments || {};
            return argsObj?.target !== "topic";
          });
          if (wroteIndex) return true;
        }
      }
    } catch {
      continue;
    } finally {
      if (fd >= 0) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }
  return false;
}

function isInternalSystemMessage(raw) {
  if (!raw || typeof raw !== "string") return true;
  const blockMatch = raw.match(/<SYSTEM_MESSAGE>\s*(\[Message\][\s\S]*?)\s*<\/SYSTEM_MESSAGE>/i);
  let inner = blockMatch ? blockMatch[1].trim() : "";
  if (!inner) {
    const lastOpen = raw.lastIndexOf("<SYSTEM_MESSAGE>");
    const lastClose = raw.lastIndexOf("</SYSTEM_MESSAGE>");
    inner = (
      lastOpen >= 0 && lastClose > lastOpen
        ? raw.slice(lastOpen + "<SYSTEM_MESSAGE>".length, lastClose)
        : raw
    ).trim();
  }
  if (!inner) return true;
  if (/sender=[^\s]+\/task-\d+/i.test(inner)) return true;
  if (
    /\[Project Hub (?:自动上下文注入|记忆热同步|共享记忆增量同步|协调者协议热升级|上下文压缩后协议保鲜提醒|记忆同步提醒|执行模式指令|\/goal 强制闭环审校)/.test(
      inner
    )
  ) {
    return true;
  }
  return false;
}

function countTranscriptCheckpointsIncremental(convId, explicitTranscriptPath = "", prevOffset = 0, prevCount = 0) {
  const candidates = [];
  if (explicitTranscriptPath) candidates.push(explicitTranscriptPath);
  if (convId && /^[a-zA-Z0-9_-]{6,128}$/.test(convId)) {
    candidates.push(path.join(DEFAULT_BRAIN_ROOT, convId, ".system_generated", "logs", "transcript.jsonl"));
  }
  for (const p of candidates) {
    let fd = -1;
    try {
      if (!fs.existsSync(p)) continue;
      const st = fs.statSync(p);
      let startOffset = Number(prevOffset) || 0;
      let count = Number(prevCount) || 0;
      if (st.size < startOffset) {
        startOffset = 0;
        count = 0;
      }
      if (st.size === startOffset) {
        return { count, offset: startOffset };
      }
      const deltaLen = st.size - startOffset;
      const buf = Buffer.alloc(deltaLen);
      fd = fs.openSync(p, "r");
      let totalRead = 0;
      while (totalRead < deltaLen) {
        const n = fs.readSync(fd, buf, totalRead, deltaLen - totalRead, startOffset + totalRead);
        if (n <= 0) break;
        totalRead += n;
      }
      const chunk = buf.subarray(0, totalRead).toString("utf8");
      // Only advance offset past the last complete newline so partial lines aren't missed
      const lastNl = chunk.lastIndexOf("\n");
      const complete = lastNl >= 0 ? chunk.slice(0, lastNl) : chunk;
      const consumedBytes = lastNl >= 0 ? Buffer.byteLength(chunk.slice(0, lastNl + 1), "utf8") : totalRead;
      for (const line of complete.split(/\r?\n/)) {
        if (!line.includes('"CHECKPOINT"')) continue;
        try {
          const obj = JSON.parse(line);
          if (obj?.type === "CHECKPOINT") count += 1;
        } catch {}
      }
      return { count, offset: startOffset + consumedBytes };
    } catch {
      continue;
    } finally {
      if (fd >= 0) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }
  return { count: Number(prevCount) || 0, offset: Number(prevOffset) || 0 };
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

function loadFullStepContent(compactPath, stepIndex) {
  if (typeof stepIndex !== "number") return null;
  const fullPath = path.join(path.dirname(compactPath), "transcript_full.jsonl");
  if (!fs.existsSync(fullPath)) return null;
  try {
    const raw = fs.readFileSync(fullPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line || !line.includes(`"step_index":${stepIndex}`) && !line.includes(`"step_index": ${stepIndex}`)) {
        continue;
      }
      try {
        const obj = JSON.parse(line);
        if (obj && obj.step_index === stepIndex && typeof obj.content === "string") {
          return obj.content;
        }
      } catch {}
    }
  } catch {}
  return null;
}

function parseTranscriptFinalReply(transcriptPath, convId = "") {
  let effectivePath = transcriptPath;
  if ((!effectivePath || !fs.existsSync(effectivePath)) && convId && /^[a-zA-Z0-9_-]{6,128}$/.test(convId)) {
    const fallback = path.join(DEFAULT_BRAIN_ROOT, convId, ".system_generated", "logs", "transcript.jsonl");
    if (fs.existsSync(fallback)) effectivePath = fallback;
  }
  if (!effectivePath || !fs.existsSync(effectivePath)) {
    return { text: "", model: null, tokenUsage: {}, lastAskQuestion: "", userTurnCount: 0 };
  }
  try {
    const raw = fs.readFileSync(effectivePath, "utf8");
    const lines = raw.trim().split(/\r?\n/);
    let lastText = "";
    let lastTextStepIndex = null;
    let lastTextTruncated = false;
    let lastModel = null;
    let totalIn = 0;
    let totalCache = 0;
    let totalOut = 0;
    let lastAskQuestion = "";
    let lastAskCallId = "";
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
        (obj.type === "SYSTEM_MESSAGE" &&
          /<SYSTEM_MESSAGE>/.test(String(obj.content || "")) &&
          !isInternalSystemMessage(obj.content))
      ) {
        // User or external agentapi send-message started a new turn; clear prior turn's ask_question & reply state
        lastAskQuestion = "";
        lastAskCallId = "";
        lastText = "";
        lastTextStepIndex = null;
        lastTextTruncated = false;
        userTurnCount += 1;
      } else if ((obj.type === "GENERIC" || obj.type === "TOOL_RESULT") && lastAskQuestion) {
        const resCallId = String(obj.tool_call_id || obj.call_id || obj.id || "").trim();
        const tName = String(obj.tool_name || obj.name || "").toLowerCase();
        const matchesAsk =
          !lastAskCallId ||
          resCallId === lastAskCallId ||
          tName === "ask_question" ||
          tName === "ask_user_question";
        if (matchesAsk) {
          const contentStr = typeof obj.content === "string" ? obj.content : JSON.stringify(obj.content || obj.output || "");
          const isToolError =
            obj.status === "ERROR" ||
            obj.is_error === true ||
            /^(?:Error:|Cancelled|Canceled|User denied)/i.test(contentStr.trim());
          if (!isToolError) {
            lastAskQuestion = "";
            lastAskCallId = "";
          }
        }
      } else if (obj.type === "CHECKPOINT") {
        if (typeof obj.input_tokens === "number") totalIn += obj.input_tokens;
        if (typeof obj.cache_read_tokens === "number") totalCache += obj.cache_read_tokens;
        if (typeof obj.output_tokens === "number") totalOut += obj.output_tokens;
      } else if (obj.type === "PLANNER_RESPONSE") {
        if (typeof obj.input_tokens === "number") totalIn += obj.input_tokens;
        if (typeof obj.cache_read_tokens === "number") totalCache += obj.cache_read_tokens;
        if (typeof obj.output_tokens === "number") totalOut += obj.output_tokens;
        if (obj.model) lastModel = obj.model;
        let sawAskInStep = false;
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            if (tc && /ask_question|ask_user_question/i.test(tc.name || "")) {
              sawAskInStep = true;
              const argsObj =
                typeof tc.args === "string"
                  ? (() => { try { return JSON.parse(tc.args); } catch { return {}; } })()
                  : tc.args || tc.arguments || {};
              const rawQs =
                typeof argsObj?.questions === "string"
                  ? (() => { try { return JSON.parse(argsObj.questions); } catch { return []; } })()
                  : argsObj?.questions;
              const qText =
                (Array.isArray(rawQs) ? rawQs[0]?.question : null) ||
                argsObj?.question ||
                argsObj?.prompt ||
                "讨论串发起提问，等待您选择或确认";
              lastAskQuestion = String(qText).trim();
              lastAskCallId = String(tc.id || tc.call_id || tc.tool_call_id || "").trim();
            }
          }
        }
        if (!sawAskInStep && lastAskQuestion) {
          lastAskQuestion = "";
          lastAskCallId = "";
        }
        if (typeof obj.content === "string" && obj.content.trim()) {
          lastText = obj.content.trim();
          lastTextStepIndex = typeof obj.step_index === "number" ? obj.step_index : null;
          lastTextTruncated =
            Array.isArray(obj.truncated_fields) && obj.truncated_fields.includes("content");
        }
      }
    }

    if (lastTextTruncated && lastTextStepIndex !== null) {
      const fullContent = loadFullStepContent(effectivePath, lastTextStepIndex);
      if (fullContent && fullContent.trim()) {
        lastText = fullContent.trim();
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
  const src = String(replyText || "");
  const sumLines = [...src.matchAll(/^\s*\[HUB_SUMMARY:\s*(.+?)\]\s*$/gim)];
  const summaryMatch =
    sumLines.length > 0 ? sumLines[sumLines.length - 1] : src.match(/\[HUB_SUMMARY:\s*([^\]]+)\]/i);
  const waitLines = [...src.matchAll(/^\s*\[HUB_WAITING:\s*(.+?)\]\s*$/gim)];
  const waitingMatch =
    waitLines.length > 0 ? waitLines[waitLines.length - 1] : src.match(/\[HUB_WAITING:\s*([^\]]+)\]/i);

  const memoryNotes = [];
  const memLineRe = /^\s*\[HUB_MEMORY:\s*(.+?)\]\s*$/gim;
  let mm;
  while ((mm = memLineRe.exec(src)) !== null && memoryNotes.length < 5) {
    const clean = mm[1].trim().slice(0, 220);
    if (clean && !memoryNotes.includes(clean)) memoryNotes.push(clean);
  }
  if (memoryNotes.length === 0) {
    const memRe = /\[HUB_MEMORY:\s*([^\]]+)\]/gi;
    while ((mm = memRe.exec(src)) !== null && memoryNotes.length < 5) {
      const clean = mm[1].trim().slice(0, 220);
      if (clean && !memoryNotes.includes(clean)) memoryNotes.push(clean);
    }
  }

  let summary = summaryMatch ? stripGoalMarkers(summaryMatch[1]).trim() : "";
  const waitingReason = waitingMatch ? stripGoalMarkers(waitingMatch[1]).trim() : "";

  if (!summary && src) {
    const firstLine = stripGoalMarkers(src)
      .replace(/^\s*\[HUB_(?:SUMMARY|WAITING|MEMORY):\s*.+?\]\s*$/gim, "")
      .replace(/\[HUB_(?:SUMMARY|WAITING|MEMORY):[^\]]*\]/gi, "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").replace(/[*`]/g, "").trim())
      .find((l) => l.length > 0);
    summary = (firstLine || "本轮执行已完成").slice(0, 120);
  }
  return {
    summary: summary || "本轮执行已完成",
    waitingReason,
    memoryNotes
  };
}

function buildProjectContextMessage(project, role, instr, mem, activeThreads = [], threadRecord = null) {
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
    parts.push(THREAD_PROTOCOL_TEXT);
    const modeProtocol = threadRecord
      ? buildThreadModesProtocolText({ modes: threadRecord.modes, modeMeta: threadRecord.modeMeta })
      : "";
    if (modeProtocol) parts.push(modeProtocol);
  }

  return parts.filter(Boolean).join("\n\n");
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

function isSubagentPayload(payload) {
  return Boolean(payload?.parentConversationId || payload?.isSubagent);
}

function handleSessionStart(payload) {
  if (!payload?.conversationId || isSubagentPayload(payload)) return {};
  const ctx = resolveProjectContext(payload);
  // Never let background worker threads overwrite last-active-session.json (prevents Coordinator hijacking)
  if (!ctx || ctx.role !== "thread") {
    recordLastActiveSession(payload);
  }
  if (!ctx) return {};

  const { project, role, threadId } = ctx;
  const instr = readInstructions(project.defaultDir);
  const mem = getMemoryStatus(project.defaultDir);
  const activeThreads = role === "coordinator" ? listThreads(project.defaultDir, { includeResolved: false }) : [];
  const threadRec =
    role === "thread"
      ? getThreadByConversationId(project.defaultDir, payload.conversationId) ||
        (threadId ? getThreadById(project.defaultDir, threadId) : null)
      : null;
  const initialModesSig =
    threadRec && (threadRec.modes?.length > 0 || threadRec.modeMeta?.skills?.length > 0)
      ? computeModesSignature(threadRec.modes, threadRec.modeMeta)
      : "";

  // Cache MEMORY.md mtime + size + content snapshot for token-saving Diff hot-sync
  const indexMtime = mem.index.updatedAt || "";
  const indexSig = `${mem.index.mtimeMs || 0}:${mem.index.bytes || 0}`;
  const cpState =
    role === "coordinator"
      ? countTranscriptCheckpointsIncremental(payload.conversationId, payload.transcriptPath, 0, 0)
      : { count: 0, offset: 0 };
  writeJsonAtomic(getSessionStatePath(payload.conversationId), {
    projectKey: project.key,
    role,
    threadId,
    contextInjected: true,
    threadProtocolInjected: role === "thread",
    injectedModesSig: initialModesSig,
    memoryUpdatedAt: indexMtime,
    memorySig: indexSig,
    memoryContent: mem.index.content,
    ...(role === "coordinator"
      ? {
          coordinatorProtocolVersion: COORDINATOR_PROTOCOL_VERSION,
          seenCheckpointCount: cpState.count,
          checkpointOffset: cpState.offset,
          lastMemoryNudgeCount: 0
        }
      : {})
  });

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: buildProjectContextMessage(project, role, instr, mem, activeThreads, threadRec)
        }
      }
    ]
  };
}

function handlePreInvocation(payload) {
  const convId = payload.conversationId || "";
  if (!convId || isSubagentPayload(payload)) return {};

  const ctx = resolveProjectContext(payload);
  if (!ctx || ctx.role !== "thread") {
    recordLastActiveSession(payload);
  }
  if (!ctx || ctx.project?.missing) return {};

  const statePath = getSessionStatePath(convId);
  let sess = readJsonSafe(statePath, null);
  // Fast path: only read MEMORY.md index (skip reading all memory/topics/*.md unless full context injection is needed!)
  const memIdx = getMemoryIndexStatus(ctx.project.defaultDir);
  const currentUpdatedAt = memIdx.updatedAt || "";
  const currentMemSig = `${memIdx.mtimeMs || 0}:${memIdx.bytes || 0}`;
  const injectMsgs = [];
  let stateDirty = false;

  // Bootstrap session memory snapshot if conversation was bound to a project mid-session or missed SessionStart race
  if (!sess?.projectKey || sess.projectKey !== ctx.project.key) {
    sess = {
      projectKey: ctx.project.key,
      role: ctx.role,
      threadId: ctx.threadId,
      contextInjected: false,
      threadProtocolInjected: false,
      memoryUpdatedAt: currentUpdatedAt,
      memorySig: currentMemSig,
      memoryContent: memIdx.content
    };
    stateDirty = true;
  }

  // Race-proof fallback & mid-thread mode activation for worker threads:
  // - If SessionStart missed completely (!contextInjected), inject full project context + Thread Protocol + active Modes once.
  // - If SessionStart fired as project_chat (10ms race before registerThreadConversation), inject Thread Protocol once.
  // - If modes/skills were persisted after SessionStart OR added via follow-up, inject Modes Protocol once per signature.
  if (ctx.role === "thread") {
    const threadRec =
      getThreadByConversationId(ctx.project.defaultDir, convId) ||
      (ctx.threadId ? getThreadById(ctx.project.defaultDir, ctx.threadId) : null);
    const hasModesOrSkills = Boolean(
      threadRec && (threadRec.modes?.length > 0 || threadRec.modeMeta?.skills?.length > 0)
    );
    const curModesSig = hasModesOrSkills
      ? computeModesSignature(threadRec.modes, threadRec.modeMeta)
      : "";

    if (!sess.contextInjected) {
      const instr = readInstructions(ctx.project.defaultDir);
      const fullMem = getMemoryStatus(ctx.project.defaultDir);
      sess.role = "thread";
      sess.threadId = ctx.threadId;
      sess.contextInjected = true;
      sess.threadProtocolInjected = true;
      if (curModesSig) sess.injectedModesSig = curModesSig;
      stateDirty = true;
      injectMsgs.push(buildProjectContextMessage(ctx.project, "thread", instr, fullMem, [], threadRec));
    } else {
      if (!sess.threadProtocolInjected) {
        sess.role = "thread";
        sess.threadId = ctx.threadId;
        sess.threadProtocolInjected = true;
        stateDirty = true;
        injectMsgs.push(THREAD_PROTOCOL_TEXT);
      }
      if (hasModesOrSkills && sess.injectedModesSig !== curModesSig) {
        const modeProtocol = buildThreadModesProtocolText({
          modes: threadRec.modes,
          modeMeta: threadRec.modeMeta
        });
        sess.injectedModesSig = curModesSig;
        stateDirty = true;
        if (modeProtocol) injectMsgs.push(modeProtocol);
      }
    }
  }

  // One-shot zero-migration hot-upgrade for existing Coordinator conversations after plugin upgrade
  // (also supplies full instructions/MEMORY/topics context if SessionStart never ran for this Coordinator!)
  let injectedFullProtocol = false;
  if (ctx.role === "coordinator" && sess.coordinatorProtocolVersion !== COORDINATOR_PROTOCOL_VERSION) {
    const hadContext = Boolean(sess.contextInjected);
    sess.role = "coordinator";
    sess.contextInjected = true;
    sess.coordinatorProtocolVersion = COORDINATOR_PROTOCOL_VERSION;
    const cpState = countTranscriptCheckpointsIncremental(convId, payload.transcriptPath, 0, 0);
    sess.seenCheckpointCount = cpState.count;
    sess.checkpointOffset = cpState.offset;
    stateDirty = true;
    injectedFullProtocol = true;
    if (!hadContext) {
      const instr = readInstructions(ctx.project.defaultDir);
      const fullMem = getMemoryStatus(ctx.project.defaultDir);
      const activeThreads = listThreads(ctx.project.defaultDir, { includeResolved: false });
      injectMsgs.push(
        `[Project Hub 协调者协议热升级 · ${COORDINATOR_PROTOCOL_VERSION}] 本会话已同步最新项目上下文与协调者行为规范（仅本次一次性同步）：\n\n` +
          buildProjectContextMessage(ctx.project, "coordinator", instr, fullMem, activeThreads)
      );
    } else {
      injectMsgs.push(
        `[Project Hub 协调者协议热升级 · ${COORDINATOR_PROTOCOL_VERSION}] 本插件已升级，从本轮起请按以下最新协调者行为规范执行（覆盖此前较宽松的旧协议，仅本次一次性同步）：\n\n${COORDINATOR_PROTOCOL_TEXT}`
      );
    }
  }

  // P2: Post-CHECKPOINT protocol freshness reminder for long-running Coordinators (incremental byte-offset scan!)
  if (ctx.role === "coordinator" && !injectedFullProtocol) {
    const prevCp = typeof sess.seenCheckpointCount === "number" ? sess.seenCheckpointCount : 0;
    const prevOff = typeof sess.checkpointOffset === "number" ? sess.checkpointOffset : 0;
    const cpState = countTranscriptCheckpointsIncremental(convId, payload.transcriptPath, prevOff, prevCp);
    if (cpState.offset !== prevOff) {
      sess.checkpointOffset = cpState.offset;
      stateDirty = true;
    }
    if (cpState.count > prevCp) {
      sess.seenCheckpointCount = cpState.count;
      stateDirty = true;
      injectMsgs.push(COORDINATOR_PROTOCOL_COMPACT_REMINDER);
    }
  }

  // P1: Gentle memory/dashboard lag nudge (single source of truth here — never duplicated in handleStop)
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

  // MEMORY.md changed mid-conversation -> compute token-saving diff (skip self-echo if THIS conversation just called hub_memory_write!)
  const memChanged =
    (currentUpdatedAt && currentUpdatedAt !== sess.memoryUpdatedAt) ||
    (sess.memorySig && currentMemSig !== sess.memorySig);
  if (memChanged) {
    const delta = computeMemoryDelta(sess.memoryContent ?? "", memIdx.content);
    sess.memoryUpdatedAt = currentUpdatedAt;
    sess.memorySig = currentMemSig;
    sess.memoryContent = memIdx.content;
    stateDirty = true;

    const selfWrote = didSelfJustWriteMemory(convId, payload.transcriptPath);
    if (delta.changed && !selfWrote) {
      const msg =
        delta.mode === "diff"
          ? `[Project Hub 记忆热同步 · 增量 Diff] 项目「${ctx.project.name}」的 MEMORY.md 刚有更新（本次仅注入变更片段，节省约 ${delta.savedChars} 字符）：\n\n\`\`\`diff\n${delta.text}\n\`\`\``
          : `[Project Hub 记忆热同步 · 全量刷新] 项目「${ctx.project.name}」的 MEMORY.md 已大幅改写（${memIdx.bytes}B），最新内容如下：\n\n${delta.text}`;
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
  const toolName = String(payload?.toolCall?.name || "").trim();
  // Explicitly reject hub_notify_user and require exact/namespaced match on ask_question / ask_user_question / notify_user
  if (
    /hub_notify_user/i.test(toolName) ||
    !/(?:^|[:/]|__)(?:ask_question|ask_user_question|notify_user)$/i.test(toolName)
  ) {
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
      : rawArgs && typeof rawArgs === "object"
        ? rawArgs
        : {};
  let rawQuestions = args.questions;
  if (typeof rawQuestions === "string") {
    try { rawQuestions = JSON.parse(rawQuestions); } catch { rawQuestions = []; }
  }
  const questions = Array.isArray(rawQuestions) ? rawQuestions : [];
  const firstQ = String(questions[0]?.question || args.question || args.message || "需要你做出选择或确认");
  const allQuestions =
    questions
      .map((q) => (q && typeof q === "object" ? q.question : ""))
      .filter(Boolean)
      .join(" / ") || firstQ;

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
    // Stamp recent PreToolUse ask_question notify time so immediate auto-cancel Stop won't fire a duplicate toast
    try {
      const sPath = getSessionStatePath(convId);
      const prevS = readJsonSafe(sPath, {}) || {};
      writeJsonAtomic(sPath, { ...prevS, lastAskNotifyAtMs: Date.now() });
    } catch {}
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
  const errMsg =
    typeof payload.error === "string"
      ? payload.error
      : payload.error && typeof payload.error === "object"
        ? String(payload.error.message || JSON.stringify(payload.error))
        : "";
  const parsed = parseTranscriptFinalReply(payload.transcriptPath, convId);
  const { summary, waitingReason, memoryNotes } = extractSummaryAndWaiting(parsed.text);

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

  // P0 Gate 1.5: Engine-enforced /goal forced-continuation audit loop!
  // Fires ONLY on normal NO_TOOL_CALL completion when fullyIdle !== false and no hard escalation/waiting occurred.
  const goalState = thread.modeMeta?.goal;
  const goalActive = Boolean(thread.modes?.includes("goal") && goalState?.active === true);
  let nextModeMeta = null;
  let goalCompletionNote = "";

  if (goalActive) {
    const markedComplete = hasGoalCompleteMarker(parsed.text);
    const markedCancelled = hasGoalCancelledMarker(parsed.text);
    const maxRounds = clampGoalMaxRounds(goalState.maxRounds);
    const curCount = Number(goalState.count || 0);

    if (markedComplete) {
      nextModeMeta = {
        ...thread.modeMeta,
        goal: { ...goalState, active: false, completed: true, cancelled: false, maxRounds }
      };
      goalCompletionNote = `Goal 闭环已完成${curCount > 0 ? `（共经历 ${curCount} 轮审校续跑）` : ""}`;
    } else if (markedCancelled || reason === "USER_CANCELED") {
      nextModeMeta = {
        ...thread.modeMeta,
        goal: { ...goalState, active: false, cancelled: true, maxRounds }
      };
      goalCompletionNote = "Goal 闭环已中止";
    } else if (!hasHardEscalation && reason === "NO_TOOL_CALL") {
      if (curCount < maxRounds) {
        const nextRound = curCount + 1;
        const contMeta = {
          ...thread.modeMeta,
          goal: { ...goalState, active: true, count: nextRound, maxRounds, completed: false, cancelled: false }
        };
        updateThreadRecord(project.defaultDir, thread.id, {
          status: "working",
          statusSummary: `Goal 闭环审校第 ${nextRound}/${maxRounds} 轮…`,
          waitingReason: "",
          unread: false,
          model: parsed.model || thread.model,
          tokenUsage: parsed.tokenUsage,
          modeMeta: contMeta
        });
        addActivityLog(project.defaultDir, {
          eventType: "goal_continuation",
          threadId: thread.id,
          conversationId: convId,
          summary: `[goal · round ${nextRound}/${maxRounds}] Forced audit continuation`,
          payload: { round: nextRound, maxRounds, terminationReason: reason }
        });
        return {
          decision: "continue",
          reason: buildGoalContinuationReason({ round: nextRound, maxRounds, threadTitle: thread.title })
        };
      }
      // Safety cap reached -> allow clean stop & wake Coordinator with explicit cap note
      nextModeMeta = {
        ...thread.modeMeta,
        goal: { ...goalState, active: false, capReached: true, maxRounds }
      };
      goalCompletionNote = `Goal 审校续跑已达上限 ${maxRounds} 轮`;
    } else if (
      reason === "ERROR" ||
      errMsg ||
      reason === "MAX_INVOCATIONS" ||
      reason === "MAX_FORCED_INVOCATIONS" ||
      reason === "MAX_TOKEN_BUDGET_EXCEEDED"
    ) {
      nextModeMeta = {
        ...thread.modeMeta,
        goal: { ...goalState, active: false, maxRounds }
      };
    }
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

  // P0 Gate 2: Duplicate-summary anti-spam debounce (prevents Swarm/repeated Stop from flooding Coordinator within 2 min)
  const threadSessPath = getSessionStatePath(convId);
  const threadSess = readJsonSafe(threadSessPath, {}) || {};
  const dedupSummaryKey = nextWaiting || summary;
  const isDuplicateWake =
    (!hasHardEscalation || Boolean(waitingReason)) &&
    threadSess.lastWakeSummary === dedupSummaryKey &&
    threadSess.lastWakeUserTurnCount === parsed.userTurnCount &&
    Date.now() - Number(threadSess.lastWakeAtMs || 0) < 120_000;

  const updated = updateThreadRecord(project.defaultDir, thread.id, {
    status: nextStatus,
    statusSummary: nextWaiting ? nextWaiting.slice(0, 120) : summary,
    waitingReason: nextWaiting,
    unread: reason === "USER_CANCELED" ? false : isDuplicateWake ? thread.unread : true,
    model: parsed.model || thread.model,
    tokenUsage: parsed.tokenUsage,
    ...(nextModeMeta ? { modeMeta: nextModeMeta } : {})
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

  // Persist dedup state for all non-canceled stops (even on projects without a bound Coordinator)
  if (reason !== "USER_CANCELED") {
    writeJsonAtomic(threadSessPath, {
      ...threadSess,
      projectKey: project.key,
      role: "thread",
      threadId: thread.id,
      lastWakeSummary: dedupSummaryKey,
      lastWakeUserTurnCount: parsed.userTurnCount,
      lastWakeAtMs: Date.now()
    });
  }

  // Notify user via Toast + Tray + Flash when waiting/error/done (skip duplicate ask_question alert if PreToolUse just fired <15s ago)
  const recentAskToast =
    Boolean(parsed.lastAskQuestion) &&
    notifyLevel === "waiting" &&
    Date.now() - Number(threadSess.lastAskNotifyAtMs || 0) < 15_000;

  if (
    !recentAskToast &&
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
    // P2: Dual-end truncation (head 700 + tail 500) so trailing risks, errors & decision options are never cut off
    const excerpt = formatDualEndExcerpt(stripGoalMarkers(parsed.text), 700, 500);
    const memoryBlock =
      memoryNotes.length > 0
        ? `- 讨论串提炼的待沉淀记忆（\`[HUB_MEMORY]\`）：\n${memoryNotes.map((n) => `  - ${n}`).join("\n")}`
        : null;
    const modeLine =
      thread.modes?.length > 0 || goalCompletionNote
        ? `- 执行模式：${(thread.modes || []).map((m) => `/${m}`).join(" + ") || "普通"}${goalCompletionNote ? `（${goalCompletionNote}）` : ""}`
        : null;

    const wakeMsg = [
      `[讨论串自动汇报] 项目：${project.name}`,
      `- 讨论串：[${thread.title}](conversation://${convId}) (\`${thread.id}\`)`,
      `- 状态：\`${nextStatus}\`${nextWaiting ? ` | 需用户处理：${nextWaiting}` : ""}`,
      modeLine,
      `- 一句话摘要：${summary}`,
      memoryBlock,
      ``,
      `### 讨论串最终输出节选`,
      excerpt,
      ``,
      `请作为协调者按极简参谋长原则验收以上汇报：如有待沉淀记忆或重要里程碑/修复准备标为 \`resolved\`，请由协调者顺手调用 \`hub_memory_write\` 与 \`hub_dashboard_upsert\` 做精炼增量更新，并按需调用 \`hub_thread_update\`（需看细节可调 \`hub_thread_read\`）；随后仅用 **3–5 行**向用户输出核心结论、产出物/直达链接与是否需拍板（禁止复述全文；未经用户明确指示禁止自动续派新讨论串）。`
    ]
      .filter((l) => l !== null)
      .join("\n");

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

let parsedEventName = "";
try {
  const raw = readStdin().trim();
  const payload = raw ? JSON.parse(raw) : {};
  parsedEventName = payload.hookEventName || "";
  let out = {};
  if (parsedEventName === "SessionStart") out = handleSessionStart(payload);
  else if (parsedEventName === "PreInvocation") out = handlePreInvocation(payload);
  else if (parsedEventName === "PreToolUse") out = handlePreToolUse(payload);
  else if (parsedEventName === "Stop") out = handleStop(payload);
  process.stdout.write(JSON.stringify(out) + "\n");
} catch (e) {
  console.error("[project-hub hook error]", e?.message || e);
  process.stdout.write(parsedEventName === "PreToolUse" ? '{"decision":"allow"}\n' : "{}\n");
}
