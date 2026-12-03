import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readThreadTranscript } from "../src/core/transcript.mjs";
import { computeProjectUsageSummary } from "../src/core/usage.mjs";
import { stageThreadAttachment } from "../src/core/composer.mjs";
import { readDaemonStatus } from "../src/core/queue.mjs";
import { deleteConversation, getConversation } from "../src/core/conversation_client.mjs";
import { unregisterProject } from "../src/core/registry.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

async function waitFor(label, fn, timeoutMs = 75000, intervalMs = 1500) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? ` (last err: ${lastErr.message})` : ""}`);
}

// ============================================================================
// 1. Pure Unit Tests for readThreadTranscript()
// ============================================================================
console.log("[1/2] Running unit tests for src/core/transcript.mjs...");

// Invalid / traversal IDs must be rejected safely
assert.equal(readThreadTranscript("../etc/passwd").exists, false);
assert.equal(readThreadTranscript("").exists, false);

const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "ph-transcript-test-"));
const fakeCid = "conv_test_12345678";
const logsDir = path.join(tmpBrain, fakeCid, ".system_generated", "logs");
fs.mkdirSync(logsDir, { recursive: true });

const compactLines = [
  JSON.stringify({
    step_index: 0,
    source: "USER_EXPLICIT",
    type: "USER_INPUT",
    created_at: "2026-12-04T01:00:00Z",
    content:
      "<USER_REQUEST>\n[Project Hub 讨论串任务] 项目：Demo (demo)\n任务标题：测试任务\n工作目录：/tmp/demo\n---\n### 项目指令\n很多指令\n---\n### 本讨论串具体任务\n请检查 src/auth.ts 的过期时间逻辑。\n---\n### 完工汇报规范\n附带 [HUB_SUMMARY]\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>"
  }),
  JSON.stringify({
    step_index: 1,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-04T01:00:02Z",
    model: "gemini-4-hydrogen-medium",
    input_tokens: 1200,
    cache_read_tokens: 300,
    output_tokens: 80,
    tool_calls: [
      { name: "update_focus", args: {} },
      { name: "read_file", args: { Path: "src/auth.ts" } },
      { name: "read_file", args: { Path: "src/config.ts" } }
    ]
  }),
  JSON.stringify({
    step_index: 2,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-04T01:00:04Z",
    model: "gemini-4-hydrogen-medium",
    input_tokens: 400,
    cache_read_tokens: 1000,
    output_tokens: 120,
    tool_calls: [{ name: "edit_file", args: {} }]
  }),
  JSON.stringify({
    step_index: 3,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-04T01:00:08Z",
    model: "gemini-4-hydrogen-medium",
    input_tokens: 300,
    cache_read_tokens: 1200,
    output_tokens: 240,
    content: "TRUNCATED_PREVIEW...",
    truncated_fields: ["content"]
  }),
  // Internal background task notification should be ignored
  JSON.stringify({
    step_index: 4,
    source: "SYSTEM",
    type: "SYSTEM_MESSAGE",
    created_at: "2026-12-04T01:00:09Z",
    content: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T01:00:09Z sender=abc/task-99 content=noise\n</SYSTEM_MESSAGE>"
  }),
  // Panel follow-up delivered via SYSTEM_MESSAGE [Message] with real Antigravity prose prefix
  JSON.stringify({
    step_index: 5,
    source: "SYSTEM",
    type: "SYSTEM_MESSAGE",
    created_at: "2026-12-04T01:01:00Z",
    content:
      "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T01:01:00Z sender=system priority=MESSAGE_PRIORITY_HIGH content=[Project Hub 面板追问]\n顺便把刷新令牌改成 7 天。\n</SYSTEM_MESSAGE>"
  }),
  // ask_question tool call
  JSON.stringify({
    step_index: 6,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-04T01:01:05Z",
    model: "gemini-4-hydrogen-medium",
    input_tokens: 500,
    cache_read_tokens: 1400,
    output_tokens: 90,
    tool_calls: [
      {
        name: "ask_question",
        args: {
          questions: JSON.stringify([
            { question: "是否同步更新旧会话的 refresh token？", options: ["立即更新", "仅影响新登录"] }
          ])
        }
      }
    ]
  }),
  // Error record
  JSON.stringify({
    step_index: 7,
    source: "SYSTEM",
    type: "ERROR_MESSAGE",
    created_at: "2026-12-04T01:02:00Z",
    error: "Simulated transient network error"
  })
];

const fullLines = [
  JSON.stringify({
    step_index: 3,
    type: "PLANNER_RESPONSE",
    content: "已完成 `src/auth.ts` 过期时间修复，并跑通全部单元测试。\n[HUB_SUMMARY: 修复 token 过期时间并跑通单测]"
  })
];

fs.writeFileSync(path.join(logsDir, "transcript.jsonl"), compactLines.join("\n") + "\n", "utf8");
fs.writeFileSync(path.join(logsDir, "transcript_full.jsonl"), fullLines.join("\n") + "\n", "utf8");

const tr = readThreadTranscript(fakeCid, { brainRoot: tmpBrain });
assert.equal(tr.exists, true);
assert.equal(tr.lastModel, "gemini-4-hydrogen-medium");
assert.equal(tr.tokenUsage.outputTokens, 80 + 120 + 240 + 90);
assert.equal(tr.items[0].kind, "user");
assert.equal(tr.items[0].injectedContext, true);
assert.equal(tr.items[0].text, "请检查 src/auth.ts 的过期时间逻辑。");
assert.equal(tr.items[1].kind, "tool_group");
assert.equal(tr.items[1].count, 3);
assert.equal(tr.items[1].summary, "read_file ×2, edit_file");
assert.equal(tr.items[2].kind, "assistant");
assert.match(tr.items[2].text, /已完成 `src\/auth\.ts` 过期时间修复/);
assert.equal(tr.items[2].hubSummary, "修复 token 过期时间并跑通单测");
assert.equal(tr.items[3].kind, "user");
assert.equal(tr.items[3].viaPanelFollowup, true);
assert.equal(tr.items[3].text, "顺便把刷新令牌改成 7 天。");
assert.equal(tr.items[4].kind, "waiting_question");
assert.equal(tr.pendingAskQuestion.questions[0].question, "是否同步更新旧会话的 refresh token？");
assert.deepEqual(tr.pendingAskQuestion.questions[0].options, ["立即更新", "仅影响新登录"]);
assert.equal(tr.items[5].kind, "error");
assert.match(tr.items[5].text, /Simulated transient network error/);

fs.rmSync(tmpBrain, { recursive: true, force: true });
console.log("  PASS: transcript parser unit tests (clean prompt unwrap, full-line hydrate, tool grouping, panel followup, ask_question, error)");

// ============================================================================
// 2. Live E2E: Dispatch Thread -> Read In-Panel Transcript -> Resolve/Archive
//    -> Panel Follow-Up (auto-unarchive + daemon send_thread_message) -> Turn 2
// ============================================================================
const daemon = readDaemonStatus();
if (!daemon.alive || !daemon.status?.agentapiFound) {
  console.log("[2/2] SKIP live E2E (hub-daemon or agentapi offline)");
  process.exit(0);
}

console.log(`[2/2] Running live E2E against hub-daemon pid=${daemon.status.pid}...`);
const tmpProjDir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-tv-e2e-"));
const projKey = `tv-e2e-${Date.now().toString(36)}`;
const createdConvIds = [];

const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(repoRoot, "dist", "server.mjs")]
});
const client = new Client({ name: "thread-viewer-e2e", version: "1.2.0" });

async function callMcp(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    throw new Error(`MCP ${name} failed: ${res.content?.[0]?.text || JSON.stringify(res)}`);
  }
  return res.structuredContent || JSON.parse(res.content?.[0]?.text || "{}");
}

try {
  await client.connect(transport);

  // Verify 63 tools including thread viewer, usage, composer & UI prefs tools
  const { tools } = await client.listTools();
  const names = new Set(tools.map((t) => t.name));
  assert.equal(tools.length, 63, `Expected 63 MCP tools, got ${tools.length}`);
  assert.ok(names.has("app_get_thread_transcript"), "Missing app_get_thread_transcript");
  assert.ok(names.has("app_send_thread_message"), "Missing app_send_thread_message");
  assert.ok(names.has("app_set_ui_prefs"), "Missing app_set_ui_prefs");
  assert.ok(names.has("app_get_project_usage"), "Missing app_get_project_usage");
  assert.ok(names.has("app_get_composer_completions"), "Missing app_get_composer_completions");
  assert.ok(names.has("app_stage_thread_attachment"), "Missing app_stage_thread_attachment");

  // Verify usage graceful fallback when usage-monitor is NOT installed (tokens computed, cost hidden cleanly!)
  const fakeNoUmUsage = computeProjectUsageSummary(
    { key: "sim", name: "Sim", defaultDir: tmpProjDir, coordinatorConversationId: null },
    { umDataDir: path.join(tmpProjDir, "nonexistent-um-data"), umPluginDir: path.join(tmpProjDir, "nonexistent-um-plugin") }
  );
  assert.equal(fakeNoUmUsage.usageMonitorInstalled, false);
  assert.equal(fakeNoUmUsage.totals.costUsd, null);
  assert.equal(fakeNoUmUsage.totals.displayCost, null);
  console.log("  PASS: usage-monitor absent graceful degradation verified (costUsd=null, no crash)");

  // Verify UI prefs persistence (collapsible sidebar)
  const prefRes = await callMcp("app_set_ui_prefs", { railCollapsed: true });
  assert.equal(prefRes.uiPrefs?.railCollapsed, true);
  const snapWithCollapsed = await callMcp("app_snapshot", {});
  assert.equal(snapWithCollapsed.uiPrefs?.railCollapsed, true);
  assert.ok(snapWithCollapsed.daemon?.platform, "Expected daemon.platform in snapshot");
  await callMcp("app_set_ui_prefs", { railCollapsed: false });

  // Init temp project
  await callMcp("hub_project_init", {
    name: "Thread Viewer E2E",
    key: projKey,
    defaultDir: tmpProjDir,
    threadDefaultModel: "gemini-4-hydrogen-low"
  });

  // Dispatch live thread
  const disp = await callMcp("hub_dispatch_thread", {
    projectKey: projKey,
    title: "E2E 面板对话与追问验证",
    prompt: "这是一次简短的自动化测试。不要调用任何工具，直接回复：已收到第一轮任务，并附带 [HUB_SUMMARY: 第一轮测试完成]。",
    model: "gemini-4-hydrogen-low"
  });
  const threadId = disp.thread.id;
  const convId = disp.thread.conversationId;
  assert.ok(convId, "Expected live conversationId");
  createdConvIds.push(convId);
  console.log(`  Dispatched live thread=${threadId} conv=${convId}`);

  // Wait for Turn 1 completion and verify app_get_thread_transcript sees clean task + assistant reply
  const turn1 = await waitFor("Turn 1 transcript reply", async () => {
    const res = await callMcp("app_get_thread_transcript", { projectKey: projKey, threadId });
    const hasAssistant = (res.transcript?.items || []).some((i) => i.kind === "assistant" && /第一轮/.test(i.text));
    if (hasAssistant && res.liveRunState !== "RUN_STATE_RUNNING") return res;
    return null;
  });
  assert.equal(turn1.transcript.exists, true);
  assert.ok(turn1.transcript.items.some((i) => i.kind === "user" && i.injectedContext === true));
  console.log(`  Turn 1 verified in panel transcript (${turn1.transcript.items.length} items)`);

  // Resolve thread (triggers auto-archive)
  await callMcp("app_update_thread", { projectKey: projKey, threadId, status: "resolved" });
  const convArchived = await getConversation(convId);
  assert.equal(Boolean(convArchived?.annotations?.archived), true, "Expected native conv to be archived on resolve");

  // Send follow-up directly from Project Hub panel!
  const sendRes = await callMcp("app_send_thread_message", {
    projectKey: projKey,
    threadId,
    message: "第二轮面板追问：请不要调用工具，直接回复暗号 PINE-99。"
  });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.thread.status, "working");

  // Confirm auto-unarchive worked
  const convUnarchived = await getConversation(convId);
  assert.equal(Boolean(convUnarchived?.annotations?.archived), false, "Expected auto-unarchive on panel follow-up");

  // Wait for Turn 2 reply PINE-99 in app_get_thread_transcript!
  const turn2 = await waitFor("Turn 2 PINE-99 reply in panel transcript", async () => {
    const res = await callMcp("app_get_thread_transcript", { projectKey: projKey, threadId });
    const hasPine = (res.transcript?.items || []).some((i) => i.kind === "assistant" && /PINE-99/.test(i.text));
    if (hasPine) return res;
    return null;
  }, 75000, 1500);

  // Inspect raw transcript entries for Turn 2 user message to confirm clean rendering
  const hasFollowupBubble = turn2.transcript.items.some(
    (i) => (i.kind === "user" || i.kind === "system_message") && /PINE-99/.test(i.text)
  );
  if (!hasFollowupBubble) {
    const rawPath = path.join(os.homedir(), ".gemini", "antigravity", "brain", convId, ".system_generated", "logs", "transcript.jsonl");
    if (fs.existsSync(rawPath)) {
      console.log("  RAW TRANSCRIPT LINES:\n" + fs.readFileSync(rawPath, "utf8"));
    }
  }
  console.log(
    "  Turn 2 timeline items:",
    turn2.transcript.items.map((i) => `${i.kind}${i.viaPanelFollowup ? "(panel)" : ""}:${(i.text || i.summary || "").slice(0, 32)}`)
  );
  assert.equal(hasFollowupBubble, true, "Expected panel follow-up bubble to render in transcript timeline");
  // Verify composer completions (@ mentions & / commands) + attachment staging + project usage endpoint
  const compRes = await callMcp("app_get_composer_completions", { projectKey: projKey });
  assert.ok(Array.isArray(compRes.slashCommands) && compRes.slashCommands.some((c) => c.cmd === "/plan"));
  const stageRes = await callMcp("app_stage_thread_attachment", {
    projectKey: projKey,
    filename: "note.txt",
    base64Data: Buffer.from("hello attachment").toString("base64")
  });
  assert.equal(stageRes.ok, true);
  assert.equal(fs.existsSync(stageRes.attachment.path), true);

  const usageRes = await callMcp("app_get_project_usage", { projectKey: projKey });
  assert.equal(usageRes.ok, true);
  assert.ok(usageRes.usage.totals.totalTokens > 0, "Expected non-zero project tokens after Turn 2");
  console.log(
    `  PASS: Project usage computed (${usageRes.usage.totals.totalTokens} tokens, usageMonitor=${usageRes.usage.usageMonitorInstalled}, cost=${usageRes.usage.totals.displayCost})`
  );

  // Verify custom project icon & color persistence
  const iconRes = await callMcp("app_update_project", { projectKey: projKey, patch: { icon: "🚀", color: "#7c3aed" } });
  assert.equal(iconRes.snapshot.activeProject.config.icon, "🚀");
  assert.equal(iconRes.snapshot.activeProject.config.color, "#7c3aed");

  console.log("  PASS: Live E2E panel thread viewer + auto-unarchive + daemon follow-up -> Turn 2 PINE-99!");
} finally {
  try { await client.close(); } catch {}
  for (const cid of createdConvIds) {
    try { await deleteConversation(cid); } catch {}
  }
  try { unregisterProject(projKey); } catch {}
  try { fs.rmSync(tmpProjDir, { recursive: true, force: true }); } catch {}
}
