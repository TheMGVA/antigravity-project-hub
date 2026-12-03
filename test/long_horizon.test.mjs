import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  deleteConversation,
  getConversation
} from "../src/core/conversation_client.mjs";
import {
  getQueuePaths,
  callDaemonEvent,
  enqueueEvent,
  pruneRuntimeStorage,
  readDaemonStatus
} from "../src/core/queue.mjs";
import {
  loadRegistry,
  saveRegistry,
  initProject
} from "../src/core/registry.mjs";
import { listThreads } from "../src/core/db.mjs";
import { readJsonSafe, resolveGlobalDataDir } from "../src/core/paths.mjs";

const globalDataDir = resolveGlobalDataDir();
const brainRoot = path.join(os.homedir(), ".gemini", "antigravity", "brain");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-soak-"));
const alphaDir = path.join(tmpRoot, "alpha-main");
const alphaDataDir = path.join(tmpRoot, "alpha-data");
const betaDir = path.join(tmpRoot, "beta-main");
fs.mkdirSync(alphaDir, { recursive: true });
fs.mkdirSync(alphaDataDir, { recursive: true });
fs.mkdirSync(betaDir, { recursive: true });
fs.writeFileSync(path.join(alphaDataDir, "linked_note.txt"), "LINKED_DIR_OK_8848", "utf8");

const createdConvIds = new Set();
const createdProjectKeys = new Set();
const createdPendingGarbage = [];
const report = [];

function logStep(msg) {
  console.log(`[SOAK ${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

function recordResult(name, detail) {
  report.push({ name, status: "PASS", detail });
  logStep(`✅ PASS: ${name} — ${detail}`);
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, timeoutMs, intervalMs = 500, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function readTranscriptSteps(convId) {
  const tPath = path.join(brainRoot, convId, ".system_generated", "logs", "transcript.jsonl");
  if (!fs.existsSync(tPath)) return [];
  return fs
    .readFileSync(tPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    })
    .filter(Boolean);
}

function runAgentApiSendMessage(convId, title, message) {
  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  assert.ok(exe && fs.existsSync(exe), "ANTIGRAVITY_AGENTAPI_EXE must be set");
  const res = spawnSync(exe, ["agentapi", "send-message", `--title=${title}`, convId, message], {
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true
  });
  if (res.status !== 0) {
    throw new Error(`agentapi send-message failed: status=${res.status} stderr=${res.stderr}`);
  }
  return res;
}

async function callMcp(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    throw new Error(`MCP tool ${name} error: ${res.content?.[0]?.text || JSON.stringify(res)}`);
  }
  if (res.structuredContent) return res.structuredContent;
  const txt = res.content?.[0]?.text || "{}";
  try { return JSON.parse(txt); } catch { return { text: txt }; }
}

// Launch real MCP Server WITHOUT ANTIGRAVITY_CSRF_TOKEN (identical to live Antigravity MCP runtime!)
const cleanEnv = { ...process.env };
delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.resolve("src/server/index.mjs")],
  env: cleanEnv
});
const mcp = new Client({ name: "soak-test-client", version: "1.0.0" });

try {
  // Pre-check: live hub-daemon must be alive
  const ds = readDaemonStatus(globalDataDir);
  assert.equal(ds.alive, true, "Live hub-daemon sidecar must be alive before soak test");
  logStep(`Connected to live hub-daemon pid=${ds.status.pid}`);

  await mcp.connect(transport);
  logStep("Connected to real MCP Server (no-CSRF production mode)");

  // ==========================================================================
  // SETUP: Real Coordinator + Project Alpha (with secondary linkedDir)
  // ==========================================================================
  logStep("Setting up live Coordinator conversation (gemini-4-neon-low)...");
  const coordConvRes = await callDaemonEvent(
    {
      type: "conv_rpc",
      method: "CreateConversation",
      body: {
        title: "[SOAK] 协调者",
        model: "gemini-4-neon-low",
        tags: ["project-hub", "soak-test"],
        prompt: [
          {
            text: "你是本次自动化长线测试的协调者。收到任何消息或讨论串自动汇报时，请勿调用任何额外工具，只需用一句简短中文确认收到并列出汇报里的关键信息即可。现在请回复：COORD_READY"
          }
        ]
      }
    },
    20000,
    globalDataDir
  );
  const coordConvId = coordConvRes.result?.conversation?.id || coordConvRes.result?.id;
  assert.ok(coordConvId, "Coordinator conversationId must be created");
  createdConvIds.add(coordConvId);

  // Wait for Coordinator Turn 1 to finish so it is IDLE and ready to be woken
  await waitFor(
    async () => {
      const c = await getConversation(coordConvId);
      const steps = readTranscriptSteps(coordConvId);
      const hasReply = steps.some((s) => s.type === "PLANNER_RESPONSE" && (s.content || "").includes("COORD_READY"));
      return c?.state?.runState === "RUN_STATE_IDLE" && hasReply;
    },
    45000,
    700,
    "Coordinator Turn 1 COORD_READY"
  );
  logStep(`Coordinator ready: ${coordConvId}`);

  // Initialize soak-alpha via MCP Server
  const initRes = await callMcp(mcp, "hub_project_init", {
    name: "Soak Alpha Test",
    defaultDir: alphaDir,
    linkedDirs: [alphaDataDir],
    coordinatorModel: "gemini-4-neon-low",
    threadDefaultModel: "gemini-4-hydrogen-low"
  });
  const alphaKey = initRes.project?.key || initRes.config?.key;
  assert.ok(alphaKey, "alpha project key required");
  createdProjectKeys.add(alphaKey);

  // Disable toast sound during automated soak test so we don't spam the user's speakers
  await callMcp(mcp, "hub_project_update", {
    projectKey: alphaKey,
    patch: {
      notifications: { toast: false, sound: false, overlay: true, taskbarFlash: false },
      archiveResolvedThreads: true
    }
  });
  await callMcp(mcp, "hub_bind_coordinator", {
    projectKey: alphaKey,
    coordinatorConversationId: coordConvId
  });
  await callMcp(mcp, "hub_instructions_write", {
    projectKey: alphaKey,
    content: "# Soak Rules\n- 回复末尾务必按规范附带 [HUB_SUMMARY: ...]\n- 保持极简，不调用多余工具"
  });
  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "index",
    content: "# Soak Alpha Memory\n- CORE_SECRET: CODE-7788\n- 专题索引: `exp-notes.md` 记录实验补充暗号"
  });
  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "topic",
    topicName: "exp-notes",
    content: "# Experiment Notes\n- TOPIC_SECRET: TOPIC-SECRET-9911"
  });

  // ==========================================================================
  // SCENARIO 1: 3-Thread Concurrent Dispatch + Exact Models + Serialized Wakeup
  // ==========================================================================
  logStep("Scenario 1: Dispatching 3 parallel threads with 3 distinct exact native models...");
  const [d1, d2, d3] = await Promise.all([
    callMcp(mcp, "hub_dispatch_thread", {
      projectKey: alphaKey,
      title: "Soak T1: 记忆暗号验证",
      model: "gemini-4-hydrogen-low",
      prompt: "不要调用任何工具。请直接回复你在共享记忆 MEMORY.md 里看到的 CORE_SECRET 是什么，并在末尾附上一行 [HUB_SUMMARY: 已确认 CORE_SECRET=CODE-7788]"
    }),
    callMcp(mcp, "hub_dispatch_thread", {
      projectKey: alphaKey,
      title: "Soak T2: 专题记忆读取",
      model: "gemini-4-hydrogen-medium",
      prompt: `请用 read_file 读取 ${path.join(alphaDir, ".project-hub", "memory", "topics", "exp-notes.md")}，汇报其中的 TOPIC_SECRET，并在末尾附上一行 [HUB_SUMMARY: 已确认 TOPIC_SECRET=TOPIC-SECRET-9911]`
    }),
    callMcp(mcp, "hub_dispatch_thread", {
      projectKey: alphaKey,
      title: "Soak T3: 等待用户拍板升级",
      model: "gemini-4-carbon-low",
      prompt: "不要调用任何工具。请简短说明需要用户确认合并方案，并在末尾附上 [HUB_SUMMARY: 方案已就绪待拍板] 以及 [HUB_WAITING: 请确认是否合并到主分支]"
    })
  ]);

  const t1Id = d1.thread.id;
  const t2Id = d2.thread.id;
  const t3Id = d3.thread.id;
  const t1Conv = d1.thread.conversationId;
  const t2Conv = d2.thread.conversationId;
  const t3Conv = d3.thread.conversationId;
  assert.ok(t1Conv && t2Conv && t3Conv, "All 3 threads must have conversationIds");
  createdConvIds.add(t1Conv);
  createdConvIds.add(t2Conv);
  createdConvIds.add(t3Conv);

  // Wait for all 3 threads to leave "working" via real Stop hooks!
  const settledThreads = await waitFor(
    async () => {
      const list = listThreads(alphaDir, { includeResolved: true });
      const m = Object.fromEntries(list.map((t) => [t.id, t]));
      if (
        m[t1Id]?.status !== "working" &&
        m[t2Id]?.status !== "working" &&
        m[t3Id]?.status !== "working"
      ) {
        return m;
      }
      return null;
    },
    75000,
    1000,
    "3 parallel threads Stop hooks"
  );

  assert.equal(settledThreads[t1Id].status, "ready_for_review", `T1 expected ready_for_review, got ${settledThreads[t1Id].status}`);
  assert.equal(settledThreads[t2Id].status, "ready_for_review", `T2 expected ready_for_review, got ${settledThreads[t2Id].status}`);
  assert.equal(settledThreads[t3Id].status, "waiting_on_you", `T3 expected waiting_on_you, got ${settledThreads[t3Id].status}`);
  assert.equal(settledThreads[t1Id].model, "gemini-4-hydrogen-low", `T1 exact model mismatch: ${settledThreads[t1Id].model}`);
  assert.equal(settledThreads[t2Id].model, "gemini-4-hydrogen-medium", `T2 exact model mismatch: ${settledThreads[t2Id].model}`);
  assert.equal(settledThreads[t3Id].model, "gemini-4-carbon-low", `T3 exact model mismatch: ${settledThreads[t3Id].model}`);
  assert.ok(settledThreads[t3Id].waitingReason.includes("主分支"), `T3 waitingReason missing: ${settledThreads[t3Id].waitingReason}`);

  // Verify T2 actually read TOPIC-SECRET-9911 from Tier-2 topic file
  const t2ReplyText = readTranscriptSteps(t2Conv)
    .filter((s) => s.type === "PLANNER_RESPONSE" && s.content)
    .map((s) => s.content)
    .join("\n");
  assert.ok(t2ReplyText.includes("TOPIC-SECRET-9911"), "T2 must read TOPIC-SECRET-9911 from topic file");

  // Wait for Coordinator to receive ALL 3 serialized wakeup messages (cooldown + busy-wait serialization!)
  const coordWakeInfo = await waitFor(
    async () => {
      const steps = readTranscriptSteps(coordConvId);
      const inboundText = steps
        .filter((s) => s.type === "USER_INPUT" || s.type === "SYSTEM_MESSAGE")
        .map((s) => s.content || "")
        .join("\n");
      const gotAll3 =
        inboundText.includes(t1Id) &&
        inboundText.includes(t2Id) &&
        inboundText.includes(t3Id);
      const plannerTurns = steps.filter((s) => s.type === "PLANNER_RESPONSE").length;
      const c = await getConversation(coordConvId);
      if (gotAll3 && plannerTurns >= 4 && c?.state?.runState === "RUN_STATE_IDLE") {
        return {
          inboundTurns: steps.filter((s) => s.type === "USER_INPUT" || s.type === "SYSTEM_MESSAGE").length,
          plannerTurns
        };
      }
      return null;
    },
    90000,
    1200,
    "Coordinator receiving and replying to all 3 serialized thread wakeups"
  );

  // Verify overlay-state.json reflects live counts
  await sleep(3200);
  const overlayState = readJsonSafe(path.join(globalDataDir, "overlay-state.json"), {});
  assert.ok(overlayState.waitingCount >= 1, `Expected overlay waitingCount >= 1, got ${overlayState.waitingCount}`);
  assert.ok(overlayState.readyCount >= 2, `Expected overlay readyCount >= 2, got ${overlayState.readyCount}`);

  recordResult(
    "Scenario 1: 3-Thread Concurrent Dispatch + Exact Models + Serialized Wakeup",
    `3 exact models verified (hydrogen-low/hydrogen-medium/carbon-low), T2 read Tier-2 topic, T3 escalated waiting_on_you, Coordinator processed all 3 serialized wakeups (plannerTurns=${coordWakeInfo.plannerTurns}), tray synced (waiting=${overlayState.waitingCount}, ready=${overlayState.readyCount})`
  );

  // ==========================================================================
  // SCENARIO 2: Real Multi-Turn PreInvocation Memory Diff Hot-Sync
  // ==========================================================================
  logStep("Scenario 2: Mutating MEMORY.md and waking Thread 1 for Turn 2 PreInvocation diff hot-sync...");
  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "index",
    content: "# Soak Alpha Memory\n- CORE_SECRET: CODE-7788\n- 专题索引: `exp-notes.md` 记录实验补充暗号\n- HOT_SYNC_TOKEN: PHOENIX-42"
  });

  const t1BeforeTurns = readTranscriptSteps(t1Conv).filter((s) => s.type === "PLANNER_RESPONSE").length;
  runAgentApiSendMessage(
    t1Conv,
    "热同步验证",
    "不要调用任何工具或读取磁盘文件。请直接告诉我你系统上下文里刚刚通过记忆热同步收到的 HOT_SYNC_TOKEN 是什么，并附 [HUB_SUMMARY: 热同步收到 PHOENIX-42]"
  );

  const t1Turn2Reply = await waitFor(
    async () => {
      const steps = readTranscriptSteps(t1Conv);
      const replies = steps.filter((s) => s.type === "PLANNER_RESPONSE" && s.content);
      const c = await getConversation(t1Conv);
      if (replies.length > t1BeforeTurns && c?.state?.runState === "RUN_STATE_IDLE") {
        return replies[replies.length - 1].content;
      }
      return null;
    },
    45000,
    800,
    "T1 Turn 2 PreInvocation hot-sync reply"
  );
  assert.ok(
    t1Turn2Reply.includes("PHOENIX-42"),
    `T1 Turn 2 did not receive PHOENIX-42 via PreInvocation diff! Reply: ${t1Turn2Reply}`
  );
  recordResult(
    "Scenario 2: Multi-Turn PreInvocation Memory Diff Hot-Sync",
    "T1 Turn 2 received PHOENIX-42 purely from PreInvocation line-diff injection without disk read"
  );

  // ==========================================================================
  // SCENARIO 3: Resolve (Auto-Archive) -> Reopen (Unarchive) Round-Trip
  // ==========================================================================
  logStep("Scenario 3: Testing Resolve -> Auto-Archive -> Reopen -> Unarchive...");
  await callMcp(mcp, "hub_thread_update", {
    projectKey: alphaKey,
    threadIdOrConversationId: t1Id,
    status: "resolved",
    statusSummary: "Soak T1 verified & resolved"
  });
  const convArchived = await getConversation(t1Conv);
  assert.equal(convArchived?.annotations?.archived, true, "Resolved thread must be archived in Antigravity");

  await callMcp(mcp, "app_update_thread", {
    projectKey: alphaKey,
    threadId: t1Id,
    status: "idle"
  });
  const convReopened = await getConversation(t1Conv);
  assert.equal(Boolean(convReopened?.annotations?.archived), false, "Reopened thread must be unarchived in Antigravity");
  recordResult(
    "Scenario 3: Resolve Auto-Archive & Reopen Unarchive",
    "Native annotations.archived toggled false -> true -> false cleanly via MCP + daemon proxy"
  );

  // ==========================================================================
  // SCENARIO 4: Real Wall-Clock Cron Routine Trigger + Dedup + Pause Suppression
  // ==========================================================================
  logStep("Scenario 4: Scheduling real wall-clock cron routine for the next minute...");
  const now = new Date();
  // Pick next minute (if > 52s into current minute, pick +2 min so we don't miss boundary)
  const offsetMin = now.getSeconds() > 50 ? 2 : 1;
  const targetDate = new Date(now.getTime() + offsetMin * 60000);
  const cronExpr = `${targetDate.getMinutes()} ${targetDate.getHours()} * * *`;
  logStep(`Target wall-clock cron: "${cronExpr}" (fires at ${targetDate.toTimeString().slice(0, 5)})`);

  const rtRes = await callMcp(mcp, "hub_routine_upsert", {
    projectKey: alphaKey,
    name: "Soak Cron Live Trigger",
    cron: cronExpr,
    target: "new_thread",
    model: "gemini-4-hydrogen-low",
    prompt: "不要调用任何工具。只回复 CRON_TRIGGER_OK 并附 [HUB_SUMMARY: 定时例程自动触发成功]",
    enabled: true
  });
  const routineId = rtRes.routine?.id;
  assert.ok(routineId, "Routine ID must be created");

  // Wait for hub-daemon's 15s checkRoutinesTick to trigger it automatically!
  const cronThread = await waitFor(
    async () => {
      const threads = listThreads(alphaDir, { includeResolved: true });
      return threads.find((t) => t.title.includes("Soak Cron Live Trigger")) || null;
    },
    offsetMin * 60000 + 30000,
    1500,
    `Wall-clock cron routine (${cronExpr}) automatic trigger`
  );
  assert.ok(cronThread.conversationId, "Cron thread must have conversationId");
  createdConvIds.add(cronThread.conversationId);
  logStep(`Cron fired automatically! Created thread=${cronThread.id} conv=${cronThread.conversationId}`);

  // Wait 18 more seconds inside the same minute to verify last_slot deduplication prevents duplicate spawn!
  await sleep(18000);
  const cronThreadsAfterDedup = listThreads(alphaDir, { includeResolved: true }).filter((t) =>
    t.title.includes("Soak Cron Live Trigger")
  );
  assert.equal(
    cronThreadsAfterDedup.length,
    1,
    `Expected exactly 1 cron thread (dedup), found ${cronThreadsAfterDedup.length}`
  );

  // Wait for cron thread to finish via Stop hook
  const cronDone = await waitFor(
    async () => {
      const found = listThreads(alphaDir, { includeResolved: true }).find((t) => t.id === cronThread.id);
      return found && found.status !== "working" ? found : null;
    },
    45000,
    800,
    "Cron thread completion"
  );
  assert.equal(cronDone.model, "gemini-4-hydrogen-low", `Cron thread exact model mismatch: ${cronDone.model}`);

  // Test Pause Suppression: pause project -> non-forced wake_coordinator MUST skip with project_paused!
  await callMcp(mcp, "hub_project_update", { projectKey: alphaKey, patch: { paused: true } });
  const pausedWake = await callDaemonEvent(
    {
      type: "wake_coordinator",
      projectKey: alphaKey,
      coordinatorConversationId: coordConvId,
      title: "Paused Test",
      message: "Should be skipped",
      force: false
    },
    10000,
    globalDataDir
  );
  assert.equal(pausedWake.result?.skipped, "project_paused", `Expected project_paused skip, got ${JSON.stringify(pausedWake.result)}`);

  // Restore paused=false
  await callMcp(mcp, "hub_project_update", { projectKey: alphaKey, patch: { paused: false } });

  recordResult(
    "Scenario 4: Real Wall-Clock Cron + Dedup + Pause Suppression",
    `Cron "${cronExpr}" auto-fired once (last_slot dedup verified across +18s), exact model gemini-4-hydrogen-low, paused project suppressed auto-wakeup`
  );

  // ==========================================================================
  // SCENARIO 5: Dual-Tier Memory Soft Limits (12KB / 16KB) & Topic Split Recovery
  // ==========================================================================
  logStep("Scenario 5: Testing Dual-Tier Memory 12KB / 16KB watermarks & recovery...");
  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "index",
    content: "# Big Memory\n" + "A".repeat(13000)
  });
  const mAlmost = await callMcp(mcp, "hub_memory_status", { projectKey: alphaKey });
  assert.equal(mAlmost.index.level, "almost_full", `Expected almost_full, got ${mAlmost.index.level}`);

  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "index",
    content: "# Huge Memory\n" + "B".repeat(17000)
  });
  const mOver = await callMcp(mcp, "hub_memory_status", { projectKey: alphaKey });
  assert.equal(mOver.index.level, "over_limit", `Expected over_limit, got ${mOver.index.level}`);

  // Offload to topic and slim MEMORY.md
  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "topic",
    topicName: "archived-logs",
    content: "# Archived Logs\n" + "B".repeat(17000)
  });
  await callMcp(mcp, "hub_memory_write", {
    projectKey: alphaKey,
    target: "index",
    content: "# Slim Memory\n- Details offloaded to `archived-logs.md`"
  });
  const mOk = await callMcp(mcp, "hub_memory_status", { projectKey: alphaKey });
  assert.equal(mOk.index.level, "ok", `Expected ok after slimming, got ${mOk.index.level}`);
  assert.ok(mOk.topics.some((t) => t.filename === "archived-logs.md"), "archived-logs.md topic must exist");

  recordResult(
    "Scenario 5: Dual-Tier Memory Watermarks & Topic Slimming",
    "Verified ok -> almost_full (13KB) -> over_limit (17KB) -> topic offload -> ok"
  );

  // ==========================================================================
  // SCENARIO 6: Multi-Folder Context, Path-Traversal Defense & Cross-Project Auth
  // ==========================================================================
  logStep("Scenario 6: Testing linked-dir browsing, path-traversal defense, and cross-project allowlist...");
  const betaInit = await callMcp(mcp, "hub_project_init", {
    name: "Soak Beta Private",
    defaultDir: betaDir
  });
  const betaKey = betaInit.project?.key || betaInit.config?.key;
  createdProjectKeys.add(betaKey);
  await callMcp(mcp, "hub_memory_write", {
    projectKey: betaKey,
    target: "index",
    content: "# Beta Private\n- BETA_SECRET=OBSIDIAN-99"
  });

  // 6a. Cross-project read MUST fail without allowlist on target (beta)
  let deniedCross = false;
  try {
    await callMcp(mcp, "hub_cross_project_read", {
      callerProjectKey: alphaKey,
      targetProjectKey: betaKey
    });
  } catch (e) {
    deniedCross = /未授权|not allowed|allowlist|denied|授权/i.test(e.message);
  }
  assert.equal(deniedCross, true, "Cross-project read without allowlist MUST be denied");

  // 6b. Target (beta) grants alpha read access via crossProjectReadAllowlist -> MUST succeed!
  await callMcp(mcp, "hub_project_update", {
    projectKey: betaKey,
    patch: { crossProjectReadAllowlist: [alphaKey] }
  });
  const crossOk = await callMcp(mcp, "hub_cross_project_read", {
    callerProjectKey: alphaKey,
    targetProjectKey: betaKey
  });
  assert.ok(
    JSON.stringify(crossOk).includes("OBSIDIAN-99"),
    "Authorized cross-project read must return target project memory"
  );

  // 6c. Secondary linked dir read MUST succeed; unauthorized path traversal MUST fail!
  const linkedPreview = await callMcp(mcp, "app_read_file_preview", {
    projectKey: alphaKey,
    filePath: path.join(alphaDataDir, "linked_note.txt")
  });
  assert.ok(linkedPreview.content.includes("LINKED_DIR_OK_8848"), "Secondary linkedDir read must succeed");

  let traversalBlocked = false;
  try {
    await callMcp(mcp, "app_read_file_preview", {
      projectKey: alphaKey,
      filePath: path.resolve(alphaDir, "..", "beta-main", ".project-hub", "project.json")
    });
  } catch (e) {
    traversalBlocked = /未授权|outside|not authorized|不在/i.test(e.message);
  }
  assert.equal(traversalBlocked, true, "Path traversal outside linkedDirs MUST be blocked");

  recordResult(
    "Scenario 6: Multi-Folder Context, Traversal Defense & Cross-Project Auth",
    "Unauthorized cross-project read blocked, allowlisted read succeeded, secondary linkedDir allowed, sibling traversal blocked"
  );

  // ==========================================================================
  // SCENARIO 7: Dashboard Lifecycle (Create, Checkbox Toggle, Unpin × / Re-pin ＋)
  // ==========================================================================
  logStep("Scenario 7: Testing Live Dashboard CRUD, checkbox toggle, and pin/unpin...");
  await callMcp(mcp, "hub_dashboard_upsert", {
    projectKey: alphaKey,
    dashboardId: "overview",
    data: {
      title: "总览看板",
      pinned: true,
      sections: [
        {
          id: "tasks",
          title: "核心任务",
          cards: [
            {
              id: "c1",
              title: "长线稳定性验证",
              status: "active",
              checklist: [
                { id: "i1", label: "完成并发唤醒压测", done: false },
                { id: "i2", label: "完成定时例程验证", done: false }
              ]
            }
          ]
        }
      ]
    }
  });
  await callMcp(mcp, "hub_dashboard_upsert", {
    projectKey: alphaKey,
    dashboardId: "milestones",
    data: {
      title: "里程碑视图",
      pinned: true,
      sections: []
    }
  });

  // Unpin milestones (× button)
  const unpinRes = await callMcp(mcp, "app_set_dashboard_pinned", {
    projectKey: alphaKey,
    dashboardId: "milestones",
    pinned: false
  });
  const msClosed = unpinRes.snapshot?.activeProject?.dashboards?.find((d) => d.id === "milestones");
  assert.equal(msClosed?.pinned, false, "milestones should be unpinned (closed tab)");

  // Toggle checkbox -> verify callback text & persistence
  const tog = await callMcp(mcp, "app_toggle_dashboard_check", {
    projectKey: alphaKey,
    dashboardId: "overview",
    cardId: "c1",
    checkId: "i1",
    done: true,
    alsoWakeDaemon: false
  });
  assert.ok(tog.notifyText?.includes("［总览打勾］"), `Unexpected toggle notifyText: ${tog.notifyText}`);
  const chkAfter = tog.dashboard?.sections?.[0]?.cards?.[0]?.checklist?.find((x) => x.id === "i1");
  assert.equal(chkAfter?.done, true, "Item i1 should now be persisted as done=true");

  // Re-pin milestones (＋ menu)
  const repinRes = await callMcp(mcp, "app_set_dashboard_pinned", {
    projectKey: alphaKey,
    dashboardId: "milestones",
    pinned: true
  });
  assert.equal(
    repinRes.snapshot?.activeProject?.dashboards?.find((d) => d.id === "milestones")?.pinned,
    true,
    "milestones should be re-pinned"
  );

  recordResult(
    "Scenario 7: Dashboard Checkbox Toggle & Pin/Unpin (× / ＋)",
    "Verified multi-dashboard unpin/re-pin state + persisted checkbox toggle payload"
  );

  // ==========================================================================
  // SCENARIO 8: Chaos & Multi-Process Concurrency Stress (SQLite + Atomic I/O + Corrupted Queue + Prune)
  // ==========================================================================
  logStep("Scenario 8: Running 6-process SQLite + Windows Atomic Write contention & queue chaos...");
  const workerScript = path.join(tmpRoot, "stress_worker.mjs");
  const sharedJsonPath = path.join(tmpRoot, "shared-atomic.json");
  fs.writeFileSync(
    workerScript,
    `
import { createThreadRecord, listThreads, updateThreadRecord, addActivityLog } from "file:///${path
      .resolve("src/core/db.mjs")
      .replace(/\\/g, "/")}";
import { writeJsonAtomic, readJsonSafe } from "file:///${path
      .resolve("src/core/paths.mjs")
      .replace(/\\/g, "/")}";

const projDir = process.argv[2];
const workerIdx = Number(process.argv[3]);
const sharedJson = process.argv[4];

for (let i = 0; i < 20; i++) {
  const th = createThreadRecord(projDir, {
    title: \`stress-w\${workerIdx}-\${i}\`,
    model: "gemini-4-hydrogen-low",
    status: "working"
  });
  updateThreadRecord(projDir, th.id, { status: "ready_for_review", statusSummary: "ok-" + i });
  addActivityLog(projDir, { eventType: "stress", threadId: th.id, summary: "tick-" + i });
  listThreads(projDir, { includeResolved: true });
  writeJsonAtomic(sharedJson, { workerIdx, i, ts: Date.now() });
  readJsonSafe(sharedJson, {});
}
console.log("WORKER_OK_" + workerIdx);
`,
    "utf8"
  );

  const workers = Array.from({ length: 6 }, (_, idx) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [workerScript, alphaDir, String(idx), sharedJsonPath], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.stderr.on("data", (d) => (err += d.toString()));
      child.on("exit", (code) => {
        if (code === 0 && out.includes(`WORKER_OK_${idx}`)) resolve(out.trim());
        else reject(new Error(`Worker ${idx} failed code=${code}: ${err || out}`));
      });
    })
  );
  await Promise.all(workers);

  const allStressThreads = listThreads(alphaDir, { includeResolved: true }).filter((t) =>
    t.title.startsWith("stress-w")
  );
  assert.equal(allStressThreads.length, 120, `Expected 120 stress threads (6x20), got ${allStressThreads.length}`);
  const leftoverTmps = fs.readdirSync(tmpRoot).filter((f) => f.includes(".tmp."));
  assert.equal(leftoverTmps.length, 0, `Unexpected orphan tmp files: ${leftoverTmps.join(", ")}`);

  // Drop corrupted JSON event into live queue/pending -> daemon must isolate it into queue/failed without crashing!
  const qPaths = getQueuePaths(globalDataDir);
  const corruptName = `${Date.now()}-soakcorrupt.json`;
  const corruptPending = path.join(qPaths.pending, corruptName);
  const corruptFailed = path.join(qPaths.failed, corruptName);
  fs.writeFileSync(corruptPending, "{ this is intentionally corrupted json !!!", "utf8");
  createdPendingGarbage.push(corruptFailed);

  await waitFor(() => fs.existsSync(corruptFailed) && !fs.existsSync(corruptPending), 6000, 200, "Corrupt event quarantined to queue/failed");

  // Confirm live daemon STILL responds to ping_daemon immediately after corrupt event!
  const pingAfterChaos = await callDaemonEvent({ type: "ping_daemon" }, 5000, globalDataDir);
  assert.equal(pingAfterChaos.result?.pong, true, "Daemon must stay healthy after corrupt queue event");

  // Verify pruneRuntimeStorage trims excess queue/done files on an isolated temp data dir
  const pruneTestDir = path.join(tmpRoot, "prune-data");
  const pq = getQueuePaths(pruneTestDir);
  for (let i = 0; i < 15; i++) {
    fs.writeFileSync(path.join(pq.done, `${1700000000000 + i}-ev.json`), "{}", "utf8");
  }
  const pruned = pruneRuntimeStorage(pruneTestDir, { maxDone: 5, maxFailed: 5 });
  assert.equal(pruned.removed, 10, `Expected 10 pruned files, got ${pruned.removed}`);
  assert.equal(fs.readdirSync(pq.done).length, 5, "Expected 5 remaining done files");

  recordResult(
    "Scenario 8: 6-Process Concurrency Stress + Queue Chaos + Pruning",
    "6 OS processes x 20 ops (120 threads + 120 atomic writes) 0 SQLITE_BUSY/EPERM errors, 0 orphan tmps, corrupt queue event quarantined cleanly, storage pruning verified"
  );

  console.log("\n============================================================");
  console.log(`ALL ${report.length}/8 LONG-HORIZON LIVE SOAK SCENARIOS PASSED!`);
  console.log("============================================================");
  console.log(JSON.stringify(report, null, 2));
} finally {
  logStep("Cleaning up all temporary test conversations, registry entries, and temp directories...");
  try {
    await mcp.close();
  } catch {}

  // 1. Delete all temporary conversations created during soak test
  for (const cid of createdConvIds) {
    try {
      await deleteConversation(cid);
    } catch (e) {
      console.error(`[cleanup warn] deleteConversation(${cid}): ${e.message}`);
    }
  }

  // 2. Remove temporary test projects and conversationMap entries from global registry.json
  try {
    const reg = loadRegistry(globalDataDir);
    for (const key of createdProjectKeys) {
      delete reg.projects[key];
    }
    for (const [cid, meta] of Object.entries(reg.conversationMap || {})) {
      if (createdConvIds.has(cid) || createdProjectKeys.has(meta?.projectKey)) {
        delete reg.conversationMap[cid];
      }
    }
    saveRegistry(reg, globalDataDir);
  } catch (e) {
    console.error(`[cleanup warn] registry cleanup: ${e.message}`);
  }

  // 3. Remove intentionally injected corrupt failed artifact
  for (const f of createdPendingGarbage) {
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
  }

  // 4. Remove temp directories
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {}
  logStep("Cleanup complete.");
}
