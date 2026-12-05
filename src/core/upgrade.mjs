import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getConversation,
  isConversationApiAvailable,
  listConversations,
  updateConversation
} from "./conversation_client.mjs";
import { createThreadRecord, listThreads, addActivityLog, updateThreadRecord } from "./db.mjs";
import { writeMemory } from "./memory.mjs";
import { getProject, loadRegistry, registerThreadConversation } from "./registry.mjs";
import { nowIso, resolveGlobalDataDir } from "./paths.mjs";

const BRAIN_ROOT = path.join(os.homedir(), ".gemini", "antigravity", "brain");

function extractTranscriptDigest(conversationId) {
  const tPath = path.join(BRAIN_ROOT, conversationId, ".system_generated", "logs", "transcript.jsonl");
  if (!fs.existsSync(tPath)) {
    return {
      hasTranscript: false,
      model: null,
      tokenUsage: {},
      firstUserText: "",
      lastReplyText: "",
      turnCount: 0
    };
  }
  try {
    const raw = fs.readFileSync(tPath, "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let model = null;
    let totalIn = 0;
    let totalCache = 0;
    let totalOut = 0;
    let firstUserText = "";
    let lastReplyText = "";
    let turnCount = 0;

    for (const line of lines) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.type === "USER_INPUT" && typeof obj.content === "string") {
        turnCount++;
        if (!firstUserText) {
          const cleaned = obj.content
            .replace(/<USER_REQUEST>\s*/gi, "")
            .replace(/\s*<\/USER_REQUEST>[\s\S]*/gi, "")
            .replace(/\s+/g, " ")
            .trim();
          if (cleaned) firstUserText = cleaned.slice(0, 220);
        }
      } else if (obj.type === "PLANNER_RESPONSE") {
        if (obj.model) model = obj.model;
        if (typeof obj.input_tokens === "number") totalIn += obj.input_tokens;
        if (typeof obj.cache_read_tokens === "number") totalCache += obj.cache_read_tokens;
        if (typeof obj.output_tokens === "number") totalOut += obj.output_tokens;
        if (typeof obj.content === "string" && obj.content.trim()) {
          lastReplyText = obj.content.trim();
        }
      }
    }

    return {
      hasTranscript: true,
      model,
      tokenUsage: {
        inputTokens: totalIn,
        cacheReadTokens: totalCache,
        outputTokens: totalOut
      },
      firstUserText,
      lastReplyText: lastReplyText.slice(0, 420),
      turnCount
    };
  } catch {
    return {
      hasTranscript: false,
      model: null,
      tokenUsage: {},
      firstUserText: "",
      lastReplyText: "",
      turnCount: 0
    };
  }
}

function summarizeLine(text, fallback = "历史对话已导入") {
  if (!text) return fallback;
  const first = String(text)
    .replace(/\[HUB_(?:SUMMARY|WAITING):[^\]]*\]/gi, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").replace(/[*`]/g, "").trim())
    .find((l) => l.length > 0);
  return (first || fallback).slice(0, 120);
}

export function scanExistingProjectDocs(defaultDir) {
  const candidates = ["AGENTS.md", "CLAUDE.md", "README.md", "CONTRIBUTING.md"];
  const docs = [];
  for (const name of candidates) {
    const full = path.join(defaultDir, name);
    try {
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
      const raw = fs.readFileSync(full, "utf8");
      docs.push({
        name,
        path: full,
        bytes: Buffer.byteLength(raw, "utf8"),
        excerpt: raw.slice(0, 2200)
      });
    } catch {}
  }
  return docs;
}

export async function listAllProjectNativeConversations(projectId, { includeArchived = false, maxItems = 100 } = {}) {
  const collected = [];
  let pageToken = undefined;
  let guard = 0;

  while (collected.length < maxItems && guard < 5) {
    guard++;
    const body = {
      projectId,
      includeArchived: Boolean(includeArchived),
      pageSize: Math.min(50, maxItems - collected.length)
    };
    if (pageToken) body.pageToken = pageToken;
    // listConversations in conversation_client returns array; call directly for first page
    const items = await listConversations({
      projectId,
      includeArchived: Boolean(includeArchived),
      pageSize: Math.min(100, maxItems)
    });
    for (const c of items || []) {
      if (c?.id && !collected.some((x) => x.id === c.id)) {
        collected.push(c);
      }
    }
    break;
  }
  return collected;
}

export async function syncExistingProjectConversations(
  {
    projectKey,
    includeArchived = false,
    archiveOlderThanDays = 14,
    archiveImportedResolved = true,
    writeLegacyDigestTopic = true,
    maxImport = 50,
    conversationApi = null
  },
  globalDataDir
) {
  const dataDir = resolveGlobalDataDir(globalDataDir);
  const proj = getProject(projectKey, dataDir);
  if (!proj || proj.missing) {
    throw new Error(`Project not found or missing on disk: ${projectKey}`);
  }
  if (!proj.antigravityProjectId || proj.antigravityProjectId === "outside-of-project") {
    throw new Error(
      `Project '${proj.name}' is not linked to a native Antigravity projectId yet. Run hub_attach_current_project from inside a conversation belonging to that native project first.`
    );
  }

  const listFn = conversationApi?.listConversations || listConversations;
  const updateFn = conversationApi?.updateConversation || updateConversation;
  const canArchiveNative = Boolean(
    archiveImportedResolved &&
      proj.archiveResolvedThreads !== false &&
      (conversationApi?.updateConversation || isConversationApiAvailable(dataDir))
  );

  const nativeConvs = conversationApi?.listConversations
    ? await listFn({
        projectId: proj.antigravityProjectId,
        includeArchived: Boolean(includeArchived),
        pageSize: Math.min(100, Math.max(1, maxImport))
      })
    : await listAllProjectNativeConversations(proj.antigravityProjectId, {
        includeArchived,
        maxItems: Math.min(100, Math.max(1, maxImport))
      });

  const existingThreads = listThreads(proj.defaultDir, { includeResolved: true });
  const existingConvIds = new Set(existingThreads.map((t) => t.conversationId).filter(Boolean));
  const coordId = proj.coordinatorConversationId || null;
  const registry = loadRegistry(dataDir);

  const cutoffMs =
    archiveOlderThanDays > 0 ? Date.now() - archiveOlderThanDays * 86400000 : 0;

  const imported = [];
  let skippedExisting = 0;
  let skippedCoordinator = 0;
  let skippedOtherProject = 0;
  let archivedNativeCount = 0;
  let archiveFailedCount = 0;

  for (const conv of nativeConvs || []) {
    const cid = conv?.id;
    if (!cid) continue;
    if (coordId && cid === coordId) {
      skippedCoordinator++;
      continue;
    }
    if (existingConvIds.has(cid)) {
      skippedExisting++;
      continue;
    }
    const existingOwner = registry.conversationMap?.[cid];
    if (
      existingOwner?.projectKey &&
      existingOwner.projectKey !== proj.key &&
      registry.projects?.[existingOwner.projectKey]
    ) {
      skippedOtherProject++;
      continue;
    }

    const title =
      (conv.annotations?.title || "").trim() ||
      (conv.state?.summary || "").trim().slice(0, 64) ||
      `历史对话 ${cid.slice(0, 8)}`;

    const digest = extractTranscriptDigest(cid);
    const updatedIso = conv.state?.updateTime || conv.metadata?.createTime || nowIso();
    const updatedMs = new Date(updatedIso).getTime() || Date.now();
    const runState = conv.state?.runState || "RUN_STATE_IDLE";
    const isArchived = Boolean(conv.annotations?.archived);

    let status = "idle";
    if (runState === "RUN_STATE_RUNNING") {
      status = "working";
    } else if (isArchived || (cutoffMs > 0 && updatedMs < cutoffMs)) {
      status = "resolved";
    }

    // Issue #10: Keep Antigravity native sidebar in sync when overdue unarchived threads are imported as resolved
    let nativeArchiveSynced = null;
    if (status === "resolved" && !isArchived && canArchiveNative) {
      try {
        await updateFn(cid, { archived: true });
        archivedNativeCount++;
        nativeArchiveSynced = true;
      } catch (archErr) {
        archiveFailedCount++;
        nativeArchiveSynced = false;
        console.error(`[project-hub] archive imported overdue thread ${cid} failed:`, archErr.message);
      }
    }

    const summary = summarizeLine(
      digest.lastReplyText || conv.state?.summary || digest.firstUserText,
      "从原生项目收编的历史讨论串"
    );

    const thread = createThreadRecord(proj.defaultDir, {
      conversationId: cid,
      title,
      brief: digest.firstUserText || conv.state?.summary || "",
      model: digest.model || "inherit",
      workDir: proj.defaultDir,
      status,
      statusSummary: summary,
      unread: false
    });
    if (digest.hasTranscript && (digest.tokenUsage.inputTokens || digest.tokenUsage.outputTokens)) {
      updateThreadRecord(proj.defaultDir, thread.id, { tokenUsage: digest.tokenUsage });
    }

    registerThreadConversation(proj.key, thread.id, cid, title, dataDir);
    existingConvIds.add(cid);

    imported.push({
      threadId: thread.id,
      conversationId: cid,
      title,
      status,
      nativeArchiveSynced,
      model: digest.model || "inherit",
      updatedAt: updatedIso,
      turnCount: digest.turnCount,
      summary,
      firstUserText: digest.firstUserText,
      lastReplyExcerpt: digest.lastReplyText
    });
  }

  const detectedDocs = scanExistingProjectDocs(proj.defaultDir);
  let legacyTopicPath = null;

  if (writeLegacyDigestTopic && (imported.length > 0 || detectedDocs.length > 0)) {
    const lines = [
      `# ${proj.name} — 历史项目升级摘要`,
      ``,
      `> 自动生成于 ${nowIso()}（共收编 ${imported.length} 条历史讨论串，检测到 ${detectedDocs.length} 个已有项目说明文档）。`,
      ``
    ];
    if (detectedDocs.length > 0) {
      lines.push(`## 已检测到的本地项目文档（只读引用，原文件未修改）`);
      for (const d of detectedDocs) {
        lines.push(`- \`${d.name}\` (${d.bytes}B): \`${d.path}\``);
      }
      lines.push(``);
    }
    if (imported.length > 0) {
      lines.push(`## 已收编的历史讨论串 (${imported.length})`);
      for (const item of imported) {
        lines.push(
          `### [${item.title}](conversation://${item.conversationId}) (\`${item.threadId}\`)`
        );
        lines.push(
          `- 状态：\`${item.status}\` | 模型：\`${item.model}\` | 更新：${item.updatedAt} | 轮次：${item.turnCount}`
        );
        if (item.firstUserText) lines.push(`- 初始主题：${item.firstUserText}`);
        if (item.lastReplyExcerpt) {
          lines.push(`- 最近结论节选：${item.lastReplyExcerpt.replace(/\r?\n/g, " ").slice(0, 280)}`);
        }
        lines.push(``);
      }
    }
    const wr = writeMemory(proj.defaultDir, {
      target: "topic",
      topicName: "legacy-history",
      content: lines.join("\n"),
      mode: "replace"
    });
    legacyTopicPath = wr.path;
  }

  addActivityLog(proj.defaultDir, {
    eventType: "project_upgraded_sync",
    summary: `Imported ${imported.length} native thread(s) (skipped ${skippedExisting} existing${archivedNativeCount > 0 ? `, archived ${archivedNativeCount} overdue` : ""})`
  });

  const digestForCoordinator = [
    `[Project Hub 旧项目升级完成] 项目「${proj.name}」已升级为协调者项目：`,
    `- 新收编历史讨论串：${imported.length} 条（跳过已纳管 ${skippedExisting} 条${archivedNativeCount > 0 ? `，同步归档超期旧对话 ${archivedNativeCount} 条` : ""}）`,
    `- 检测到本地文档：${detectedDocs.map((d) => d.name).join(", ") || "无"}`,
    legacyTopicPath ? `- 历史明细已写入专题记忆：\`memory/topics/legacy-history.md\`` : "",
    ``,
    imported.length > 0
      ? `### 收编的历史讨论串概览\n` +
        imported
          .slice(0, 15)
          .map(
            (x) =>
              `- [${x.title}](conversation://${x.conversationId}) [${x.status}]：${x.summary}`
          )
          .join("\n")
      : "",
    ``,
    `请作为协调者阅读以上历史摘要（及 \`memory/topics/legacy-history.md\` / 项目文档），立即：`,
    `1. 用 \`hub_memory_write\` 提炼出精炼的初始 \`MEMORY.md\`（保留指向 \`legacy-history.md\` 的索引行）；`,
    `2. 如有既有规范文档，用 \`hub_instructions_write\` 整理初始项目指令（不修改原 AGENTS.md）；`,
    `3. 用 \`hub_dashboard_upsert\` 创建第一版「项目进度总览」看板；`,
    `4. 调用 \`open_project_hub\` 并向用户输出精简汇总（≤ 8 行：收编数量、已初始化的记忆/看板及当前需关注的待办即可）。`
  ]
    .filter(Boolean)
    .join("\n");

  return {
    projectKey: proj.key,
    projectName: proj.name,
    antigravityProjectId: proj.antigravityProjectId,
    totalNativeCount: (nativeConvs || []).length,
    importedCount: imported.length,
    skippedExistingCount: skippedExisting,
    skippedCoordinatorCount: skippedCoordinator,
    skippedOtherProjectCount: skippedOtherProject,
    archivedNativeCount,
    archiveFailedCount,
    importedThreads: imported,
    detectedDocs: detectedDocs.map((d) => ({ name: d.name, path: d.path, bytes: d.bytes })),
    legacyTopicPath,
    coordinatorBootstrapPrompt: digestForCoordinator
  };
}

export async function reconcileResolvedThreadArchives(
  { projectKey, limit = 150, conversationApi = null },
  globalDataDir
) {
  const dataDir = resolveGlobalDataDir(globalDataDir);
  const proj = getProject(projectKey, dataDir);
  if (!proj || proj.missing) {
    throw new Error(`Project not found or missing on disk: ${projectKey}`);
  }
  if (proj.archiveResolvedThreads === false) {
    return {
      ok: false,
      skippedReason: "auto_archive_disabled",
      projectKey: proj.key,
      totalResolved: 0,
      archivedCount: 0,
      alreadyArchivedCount: 0,
      skippedRunningCount: 0,
      missingCount: 0,
      failedCount: 0,
      failedIds: [],
      message: "本项目已关闭「已解决讨论串自动归档」，请先开启后再执行对齐。"
    };
  }

  const hasCustomApi = Boolean(conversationApi);
  if (!hasCustomApi && !isConversationApiAvailable(dataDir)) {
    throw new Error("Antigravity ConversationService 当前不可用，请确认守护进程正常运行后重试。");
  }

  const listFn = conversationApi?.listConversations || listConversations;
  const getFn = conversationApi?.getConversation || getConversation;
  const updateFn = conversationApi?.updateConversation || updateConversation;

  const coordId = proj.coordinatorConversationId || null;
  const resolvedThreads = listThreads(proj.defaultDir, { status: "resolved", includeResolved: true })
    .filter((t) => t.conversationId && t.conversationId !== coordId)
    .slice(0, Math.max(1, limit));

  if (resolvedThreads.length === 0) {
    return {
      ok: true,
      projectKey: proj.key,
      totalResolved: 0,
      archivedCount: 0,
      alreadyArchivedCount: 0,
      skippedRunningCount: 0,
      missingCount: 0,
      failedCount: 0,
      failedIds: []
    };
  }

  // Fast-path: when linked to a native antigravityProjectId, fetch all currently unarchived conversations in 1 RPC
  let nativeUnarchivedMap = null;
  let nativeListComplete = false;
  if (proj.antigravityProjectId && proj.antigravityProjectId !== "outside-of-project") {
    try {
      const pageSize = 200;
      const items = await listFn({
        projectId: proj.antigravityProjectId,
        includeArchived: false,
        pageSize
      });
      if (Array.isArray(items)) {
        nativeUnarchivedMap = new Map();
        for (const c of items) {
          if (c?.id) nativeUnarchivedMap.set(c.id, c);
        }
        nativeListComplete = items.length < pageSize;
      }
    } catch {
      nativeUnarchivedMap = null;
    }
  }

  let archivedCount = 0;
  let alreadyArchivedCount = 0;
  let skippedRunningCount = 0;
  let missingCount = 0;
  let failedCount = 0;
  const failedIds = [];

  for (const th of resolvedThreads) {
    const cid = th.conversationId;
    let conv = null;

    if (nativeUnarchivedMap) {
      if (nativeUnarchivedMap.has(cid)) {
        conv = nativeUnarchivedMap.get(cid);
      } else if (nativeListComplete) {
        alreadyArchivedCount++;
        continue;
      }
    }

    if (!conv) {
      try {
        conv = await getFn(cid);
      } catch (e) {
        if (/HTTP 404|not_found/i.test(String(e?.message || ""))) {
          missingCount++;
          continue;
        }
        failedCount++;
        failedIds.push(cid);
        continue;
      }
    }

    if (conv?.annotations?.archived) {
      alreadyArchivedCount++;
      continue;
    }
    if (conv?.state?.runState === "RUN_STATE_RUNNING") {
      // Respect Issue #8 guardrail: restore still-running thread to working instead of archiving it
      updateThreadRecord(proj.defaultDir, th.id, { status: "working", waitingReason: "" });
      skippedRunningCount++;
      continue;
    }

    try {
      await updateFn(cid, { archived: true });
      archivedCount++;
    } catch (e) {
      console.error(`[project-hub] reconcile archive ${cid} failed:`, e.message);
      failedCount++;
      failedIds.push(cid);
    }
  }

  if (archivedCount > 0) {
    addActivityLog(proj.defaultDir, {
      eventType: "resolved_archives_reconciled",
      summary: `Reconciled native archive for ${archivedCount} resolved thread(s)`
    });
  }

  return {
    ok: true,
    projectKey: proj.key,
    totalResolved: resolvedThreads.length,
    archivedCount,
    alreadyArchivedCount,
    skippedRunningCount,
    missingCount,
    failedCount,
    failedIds
  };
}
