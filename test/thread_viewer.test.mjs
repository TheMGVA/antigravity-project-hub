import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { DatabaseSync } from "node:sqlite";
import { readThreadTranscript } from "../src/core/transcript.mjs";
import { computeProjectUsageSummary } from "../src/core/usage.mjs";
import { getThreadComposerCompletions, stageThreadAttachment } from "../src/core/composer.mjs";
import { createThreadRecord } from "../src/core/db.mjs";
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
    content: "已完成 `src/auth.ts` 过期时间修复，并跑通全部单元测试。\n[HUB_MEMORY: Refresh token TTL 统一收口在 src/auth.ts]\n[HUB_SUMMARY: 修复 token 过期时间并跑通单测]"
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
assert.deepEqual(tr.items[2].hubMemories, ["Refresh token TTL 统一收口在 src/auth.ts"]);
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
// 1b. Pure Unit Tests for Issue #4 (Usage SQLite Lineage Rollup + CHECKPOINT
//     + Missing-Model Warning + Fallback Subagent Recursion) & Upgraded @ / Composer
// ============================================================================
console.log("[1b/2] Running unit tests for Issue #4 usage alignment & upgraded @ / composer...");
{
  const uTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ph-usage-issue4-"));
  const uProjDir = path.join(uTmp, "proj");
  const uBrain = path.join(uTmp, "brain");
  const uUmData = path.join(uTmp, "um-data");
  const uUmPlugin = path.join(uTmp, "um-plugin");
  fs.mkdirSync(path.join(uProjDir, ".project-hub", "memory", "topics"), { recursive: true });
  fs.mkdirSync(path.join(uProjDir, "src", "core"), { recursive: true });
  fs.writeFileSync(path.join(uProjDir, "AGENTS.md"), "# Project Rules\n", "utf8");
  fs.writeFileSync(path.join(uProjDir, "src", "core", "engine.mjs"), "export const x = 1;\n", "utf8");
  fs.mkdirSync(uUmData, { recursive: true });
  fs.mkdirSync(uUmPlugin, { recursive: true });

  // Synthetic pricing catalog matching usage-monitor schema (remote_pricing_cache.json directly inside panel/data/)
  fs.writeFileSync(
    path.join(uUmData, "remote_pricing_cache.json"),
    JSON.stringify({
      catalogVersion: "test-1.0",
      pricing: {
        "gemini-4-neon-xhigh": {
          input: 2.0,
          cache: 0.2,
          output: 12.0,
          imageOutput: 40.0
        }
      },
      placeholders: {
        MODEL_PLACEHOLDER_M535: { modelId: "gemini-4-neon-xhigh" }
      }
    }),
    "utf8"
  );
  fs.writeFileSync(path.join(uUmData, "settings.json"), JSON.stringify({ displayCurrency: "USD" }), "utf8");

  const rootCid = "11111111-1111-4111-8111-111111111111";
  const subCid = "22222222-2222-4222-8222-222222222222";
  const nestedCid = "33333333-3333-4333-8333-333333333333";

  // Build synthetic trajectory_store.sqlite directly inside umDataDir (panel/data/trajectory_store.sqlite)
  const dbPath = path.join(uUmData, "trajectory_store.sqlite");
  const sq = new DatabaseSync(dbPath);
  sq.exec(`
    CREATE TABLE conversations (
      cascade_id TEXT PRIMARY KEY,
      lower_id TEXT,
      step_count INTEGER,
      meta_json TEXT
    );
    CREATE TABLE steps (
      cascade_id TEXT,
      pos INTEGER,
      accounting_json TEXT,
      detail_json TEXT
    );
  `);
  const insConv = sq.prepare("INSERT INTO conversations (cascade_id, lower_id, step_count, meta_json) VALUES (?, ?, ?, ?)");
  const insStep = sq.prepare("INSERT INTO steps (cascade_id, pos, accounting_json, detail_json) VALUES (?, ?, ?, ?)");

  insConv.run(rootCid, rootCid, 2, JSON.stringify({ title: "Root Thread", subagentRefs: [subCid] }));
  insConv.run(subCid, subCid, 1, JSON.stringify({ parentConversationId: rootCid, rootConversationId: rootCid, subagentRefs: [nestedCid] }));
  insConv.run(nestedCid, nestedCid, 1, JSON.stringify({ parentConversationId: subCid, rootConversationId: rootCid }));

  // Root step 0 (normal planner: 1M input = $2.00, 1M cacheRead = $0.20, 0.1M output = $1.20 -> $3.40)
  insStep.run(rootCid, 0, JSON.stringify([0, 1796000000000, 4, "MODEL_PLACEHOLDER_M535", "", 0, 0, 0, 0, 1000000, 1000000, 100000]), "{}");
  // Subagent step 0 (500k input = $1.00, 0 cache, 0.1M output = $1.20 -> $2.20)
  insStep.run(subCid, 0, JSON.stringify([0, 1796000001000, 4, "MODEL_PLACEHOLDER_M535", "", 0, 0, 0, 0, 500000, 0, 100000]), "{}");
  // Nested subagent step 0 (image gen flag = 2|4 = 6: 0 input, 0 cache, 0.1M imageOutput @ $40/M = $4.00)
  insStep.run(nestedCid, 0, JSON.stringify([0, 1796000002000, 6, "MODEL_PLACEHOLDER_M535", "", 0, 0, 0, 0, 0, 0, 100000]), "{}");
  sq.close();

  // Also write a live delta step (step_index=5 > maxStepIndex=0) in root transcript.jsonl (CHECKPOINT: 0.5M input = $1.00)
  const rootLogDir = path.join(uBrain, rootCid, ".system_generated", "logs");
  fs.mkdirSync(rootLogDir, { recursive: true });
  fs.writeFileSync(
    path.join(rootLogDir, "transcript.jsonl"),
    JSON.stringify({
      step_index: 5,
      type: "CHECKPOINT",
      model: "gemini-4-neon-xhigh",
      input_tokens: 500000,
      cache_read_tokens: 0,
      output_tokens: 0
    }) + "\n",
    "utf8"
  );

  // Test 1b-1: SQLite-backed computation aligns 100% with root + 2 nested subagents + imageGen + live delta CHECKPOINT ($3.40 + $2.20 + $4.00 + $1.00 = $10.60)
  const sqlUsage = computeProjectUsageSummary(
    { key: "u-test", name: "Usage Test", defaultDir: uProjDir, coordinatorConversationId: rootCid },
    { brainRoot: uBrain, umDataDir: uUmData, umPluginDir: uUmPlugin }
  );
  assert.equal(sqlUsage.usageMonitorInstalled, true);
  assert.equal(sqlUsage.sqliteBacked, true);
  assert.equal(sqlUsage.totals.subagentCount, 2, `Expected 2 rolled-up subagents, got ${sqlUsage.totals.subagentCount}`);
  assert.equal(sqlUsage.totals.totalTokens, 3300000);
  assert.ok(Math.abs(sqlUsage.totals.costUsd - 10.6) < 1e-6, `Expected $10.60 exact SQLite cost, got ${sqlUsage.totals.costUsd}`);
  assert.equal(sqlUsage.totals.hasUnpricedTokens, false);

  // Test 1b-2: Fallback mode (no SQLite) -> CHECKPOINT + recursive subagent UUID discovery + missing-model hasUnpricedTokens!
  const fbRootCid = "44444444-4444-4444-8444-444444444444";
  const fbSubCid = "55555555-5555-4555-8555-555555555555";
  const fbRootDir = path.join(uBrain, fbRootCid, ".system_generated", "logs");
  const fbSubDir = path.join(uBrain, fbSubCid, ".system_generated", "logs");
  fs.mkdirSync(fbRootDir, { recursive: true });
  fs.mkdirSync(fbSubDir, { recursive: true });
  fs.writeFileSync(
    path.join(fbRootDir, "transcript.jsonl"),
    [
      // Legacy step missing `model` -> must flag hasUnpricedTokens instead of silently billing $0
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 100000, cache_read_tokens: 0, output_tokens: 20000 }),
      // Reference child subagent UUID
      JSON.stringify({ step_index: 2, type: "TOOL_RESULT", content: `Subagent started conversationId=${fbSubCid}` }),
      // CHECKPOINT step with model
      JSON.stringify({ step_index: 3, type: "CHECKPOINT", model: "gemini-4-neon-xhigh", input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0 })
    ].join("\n") + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(fbSubDir, "transcript.jsonl"),
    JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-neon-xhigh", input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0 }) + "\n",
    "utf8"
  );

  // Remove sqlite so fallback path executes with pricing catalog still present
  fs.unlinkSync(dbPath);
  const fbUsage = computeProjectUsageSummary(
    { key: "u-fb", name: "Fallback Test", defaultDir: uProjDir, coordinatorConversationId: fbRootCid },
    { brainRoot: uBrain, umDataDir: uUmData, umPluginDir: uUmPlugin }
  );
  assert.equal(fbUsage.sqliteBacked, false);
  assert.equal(fbUsage.totals.subagentCount, 1, "Fallback mode must recursively roll up child subagent transcript");
  assert.equal(fbUsage.totals.totalTokens, 1120000);
  assert.equal(fbUsage.totals.hasUnpricedTokens, true, "Missing-model step must set hasUnpricedTokens=true");
  assert.equal(fbUsage.totals.unpricedTokens, 120000);
  assert.ok(Math.abs(fbUsage.totals.costUsd - 2.0) < 1e-6, `Expected $2.00 priced steps (CHECKPOINT + child subagent), got ${fbUsage.totals.costUsd}`);

  // Test 1b-2b (Issue #6): Coordinator referencing sibling threads via hub_dispatch_thread / hub_thread_list
  // + sibling thread referencing Coordinator back MUST NEVER double-count or contaminate subagentCount (both SQLite & fallback!)
  const i6ProjDir = path.join(uTmp, "issue6-proj");
  fs.mkdirSync(path.join(i6ProjDir, ".project-hub"), { recursive: true });
  const i6Coord = "aaaa1111-1111-4111-8111-111111111111";
  const i6Th1 = "bbbb2222-2222-4222-8222-222222222222";
  const i6Th1Sub = "cccc3333-3333-4333-8333-333333333333";
  const i6Th2 = "dddd4444-4444-4444-8444-444444444444";

  createThreadRecord(i6ProjDir, { conversationId: i6Th1, title: "Independent Thread 1", model: "gemini-4-neon-xhigh" });
  createThreadRecord(i6ProjDir, { conversationId: i6Th2, title: "Independent Thread 2", model: "gemini-4-neon-xhigh" });

  // Write transcripts with nasty cross-references (hub_dispatch_thread, hub_thread_list, conversation:// links)
  for (const [cid, lines] of [
    [
      i6Coord,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-neon-xhigh", input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0 }),
        JSON.stringify({ step_index: 2, type: "TOOL_RESULT", tool_name: "hub_dispatch_thread", content: JSON.stringify({ conversationId: i6Th1, threadId: "th_1", link: `conversation://${i6Th1}` }) }),
        JSON.stringify({ step_index: 3, type: "TOOL_RESULT", tool_name: "hub_thread_list", content: JSON.stringify([{ conversationId: i6Th1 }, { conversationId: i6Th2 }]) })
      ]
    ],
    [
      i6Th1,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-neon-xhigh", input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0, tool_calls: [{ id: "tc_sub1", name: "invoke_subagent", args: {} }] }),
        JSON.stringify({ step_index: 2, type: "TOOL_RESULT", tool_call_id: "tc_sub1", tool_name: "invoke_subagent", content: JSON.stringify({ conversationId: i6Th1Sub }) }),
        // Thread 1 also mentions Coordinator UUID in text/link -> must NEVER loop back into Coordinator!
        JSON.stringify({ step_index: 3, type: "TOOL_RESULT", content: `hub_wake_coordinator conversationId=${i6Coord} conversation://${i6Coord}` })
      ]
    ],
    [
      i6Th1Sub,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-neon-xhigh", input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0 })
      ]
    ],
    [
      i6Th2,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-neon-xhigh", input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0 })
      ]
    ]
  ]) {
    const dir = path.join(uBrain, cid, ".system_generated", "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "transcript.jsonl"), lines.join("\n") + "\n", "utf8");
  }

  // Case A: Fallback (no SQLite) -> exact $1.00 each (4 x 500k input = 2.0M tokens, $4.00 total, 1 real subagent!)
  const i6Fb = computeProjectUsageSummary(
    { key: "i6", name: "Issue 6 Sim", defaultDir: i6ProjDir, coordinatorConversationId: i6Coord },
    { brainRoot: uBrain, umDataDir: uUmData, umPluginDir: uUmPlugin }
  );
  const i6FbCoord = i6Fb.items.find((x) => x.role === "coordinator");
  const i6FbTh1 = i6Fb.items.find((x) => x.conversationId === i6Th1);
  assert.equal(i6FbCoord.subagentCount, 0, `Fallback Coordinator must have 0 subagents, got ${i6FbCoord.subagentCount}`);
  assert.equal(i6FbCoord.totalTokens, 500000);
  assert.equal(i6FbTh1.subagentCount, 1, `Fallback Thread 1 must have 1 subagent, got ${i6FbTh1.subagentCount}`);
  assert.equal(i6FbTh1.totalTokens, 1000000);
  assert.equal(i6Fb.totals.subagentCount, 1);
  assert.equal(i6Fb.totals.totalTokens, 2000000);
  assert.ok(Math.abs(i6Fb.totals.costUsd - 4.0) < 1e-6, `Expected exact $4.00 without double-counting, got ${i6Fb.totals.costUsd}`);

  // Case B: SQLite-backed (Coordinator has 0 subagentRefs, Thread 1 has [i6Th1Sub], plus Thread 1's transcript still references Coordinator)
  const sq2 = new DatabaseSync(dbPath);
  sq2.exec(`
    CREATE TABLE conversations (cascade_id TEXT PRIMARY KEY, lower_id TEXT, step_count INTEGER, meta_json TEXT);
    CREATE TABLE steps (cascade_id TEXT, pos INTEGER, accounting_json TEXT, detail_json TEXT);
  `);
  const insC2 = sq2.prepare("INSERT INTO conversations VALUES (?, ?, ?, ?)");
  const insS2 = sq2.prepare("INSERT INTO steps VALUES (?, ?, ?, ?)");
  insC2.run(i6Coord, i6Coord, 1, JSON.stringify({ title: "Coordinator", subagentRefs: [] }));
  insC2.run(i6Th1, i6Th1, 1, JSON.stringify({ title: "Thread 1", subagentRefs: [i6Th1Sub] }));
  insC2.run(i6Th1Sub, i6Th1Sub, 1, JSON.stringify({ parentConversationId: i6Th1, rootConversationId: i6Th1 }));
  insC2.run(i6Th2, i6Th2, 1, JSON.stringify({ title: "Thread 2", subagentRefs: [] }));
  for (const cid of [i6Coord, i6Th1, i6Th1Sub, i6Th2]) {
    insS2.run(cid, 0, JSON.stringify([1, 1796000000000, 4, "MODEL_PLACEHOLDER_M535", "", 0, 0, 0, 0, 500000, 0, 0]), "{}");
  }
  sq2.close();

  const i6Sq = computeProjectUsageSummary(
    { key: "i6", name: "Issue 6 Sim", defaultDir: i6ProjDir, coordinatorConversationId: i6Coord },
    { brainRoot: uBrain, umDataDir: uUmData, umPluginDir: uUmPlugin }
  );
  const i6SqCoord = i6Sq.items.find((x) => x.role === "coordinator");
  const i6SqTh1 = i6Sq.items.find((x) => x.conversationId === i6Th1);
  assert.equal(i6Sq.sqliteBacked, true);
  assert.equal(i6SqCoord.subagentCount, 0, `SQLite Coordinator must have 0 subagents, got ${i6SqCoord.subagentCount}`);
  assert.equal(i6SqCoord.totalTokens, 500000);
  assert.equal(i6SqTh1.subagentCount, 1);
  assert.equal(i6SqTh1.totalTokens, 1000000);
  assert.equal(i6Sq.totals.subagentCount, 1);
  assert.equal(i6Sq.totals.totalTokens, 2000000);
  assert.ok(Math.abs(i6Sq.totals.costUsd - 4.0) < 1e-6, `Expected exact $4.00 SQLite total, got ${i6Sq.totals.costUsd}`);

  // Test 1b-3: Upgraded @ / Composer returns folders (dir), rules (AGENTS.md), files, and Antigravity built-in / commands
  const comp = getThreadComposerCompletions({
    key: "u-test",
    name: "Usage Test",
    defaultDir: uProjDir,
    linkedDirs: [{ path: uProjDir, label: "proj", isDefault: true }],
    coordinatorConversationId: rootCid
  });
  assert.ok(comp.mentions.some((m) => m.kind === "dir" && m.label.includes("src/")), "Expected subdirectory in @ mentions");
  assert.ok(comp.mentions.some((m) => m.kind === "rule" && m.label.includes("AGENTS.md")), "Expected AGENTS.md rule in @ mentions");
  assert.ok(comp.mentions.some((m) => m.kind === "file" && m.label === "engine.mjs"), "Expected project file in @ mentions");
  for (const cmd of ["/plan", "/grill-me", "/boost", "/goal", "/learn", "/browser", "/teamwork", "/schedule", "/summary", "/memory", "/review", "/compact", "/swarm"]) {
    assert.ok(comp.slashCommands.some((c) => c.cmd === cmd), `Missing expected slash command ${cmd}`);
  }
  fs.rmSync(uTmp, { recursive: true, force: true });
  console.log("  PASS: Issue #4 (SQLite 3-level subagent rollup + imageGen + CHECKPOINT + missing-model flag + fallback recursion) & upgraded @ / composer verified!");
}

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

  // Verify 71 tools including thread viewer, Coordinator follow-up/read, usage, composer, native OS folder picker, archive reconcile, UI prefs, worktree & customizations tools
  const { tools } = await client.listTools();
  const names = new Set(tools.map((t) => t.name));
  assert.equal(tools.length, 71, `Expected 71 MCP tools, got ${tools.length}`);
  assert.ok(names.has("hub_worktree_action"), "Missing hub_worktree_action");
  assert.ok(names.has("app_worktree_action"), "Missing app_worktree_action");
  assert.ok(names.has("app_read_customization"), "Missing app_read_customization");
  assert.ok(names.has("app_save_customization"), "Missing app_save_customization");
  assert.ok(names.has("app_reconcile_resolved_archives"), "Missing app_reconcile_resolved_archives");
  assert.ok(names.has("hub_send_thread_message"), "Missing hub_send_thread_message");
  assert.ok(names.has("hub_thread_read"), "Missing hub_thread_read");
  assert.ok(names.has("app_get_thread_transcript"), "Missing app_get_thread_transcript");
  assert.ok(names.has("app_send_thread_message"), "Missing app_send_thread_message");
  assert.ok(names.has("app_set_ui_prefs"), "Missing app_set_ui_prefs");
  assert.ok(names.has("app_get_project_usage"), "Missing app_get_project_usage");
  assert.ok(names.has("app_get_composer_completions"), "Missing app_get_composer_completions");
  assert.ok(names.has("app_stage_thread_attachment"), "Missing app_stage_thread_attachment");
  assert.ok(names.has("app_pick_local_folder"), "Missing app_pick_local_folder");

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

  // Dispatch live thread with optional scopePaths (Issue #8 P2)
  const disp = await callMcp("hub_dispatch_thread", {
    projectKey: projKey,
    title: "E2E 面板对话与追问验证",
    prompt: "这是一次简短的自动化测试。不要调用任何工具，直接回复：已收到第一轮任务，并附带 [HUB_SUMMARY: 第一轮测试完成]。",
    model: "gemini-4-hydrogen-low",
    scopePaths: ["src/core", "test/"]
  });
  const threadId = disp.thread.id;
  const convId = disp.thread.conversationId;
  assert.ok(convId, "Expected live conversationId");
  assert.deepEqual(disp.thread.scopePaths, ["src/core", "test/"]);
  createdConvIds.push(convId);
  console.log(`  Dispatched live thread=${threadId} conv=${convId} scopePaths=${JSON.stringify(disp.thread.scopePaths)}`);

  // Wait for Turn 1 completion and verify app_get_thread_transcript sees clean task + assistant reply
  const turn1 = await waitFor("Turn 1 transcript reply", async () => {
    const res = await callMcp("app_get_thread_transcript", { projectKey: projKey, threadId });
    const hasAssistant = (res.transcript?.items || []).some((i) => i.kind === "assistant" && /第一轮/.test(i.text));
    if (hasAssistant && res.liveRunState !== "RUN_STATE_RUNNING") return res;
    return null;
  });
  assert.equal(turn1.transcript.exists, true);
  assert.ok(turn1.transcript.items.some((i) => i.kind === "user" && i.injectedContext === true));
  const coordReadRes = await callMcp("hub_thread_read", { projectKey: projKey, threadIdOrConversationId: threadId });
  assert.equal(coordReadRes.transcript.exists, true);
  console.log(`  Turn 1 verified in panel transcript & hub_thread_read (${turn1.transcript.items.length} items)`);

  // Resolve thread (triggers auto-archive and surfaces archiveSynced=true)
  const resolveRes = await callMcp("app_update_thread", { projectKey: projKey, threadId, status: "resolved" });
  assert.equal(resolveRes?.archiveSynced, true, "Expected archiveSynced=true on live resolve");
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
