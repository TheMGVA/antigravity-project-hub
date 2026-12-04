import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bindCoordinator, initProject, registerThreadConversation } from "../src/core/registry.mjs";
import { createThreadRecord, getThreadByConversationId } from "../src/core/db.mjs";
import { writeInstructions, writeMemory } from "../src/core/memory.mjs";
import { listPendingEventFiles } from "../src/core/queue.mjs";
import { readJsonSafe } from "../src/core/paths.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-hooks-test-"));
const globalDir = path.join(tmpRoot, "global-data");
const projDir = path.join(tmpRoot, "demo-proj");
const handlerPath = path.resolve("src/hooks/handler.mjs");

function runHook(payload) {
  const res = spawnSync(process.execPath, [handlerPath], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, PROJECT_HUB_DATA_DIR: globalDir }
  });
  if (res.status !== 0) {
    throw new Error(`Hook exited ${res.status}: ${res.stderr}`);
  }
  return JSON.parse(res.stdout.trim());
}

try {
  // Setup project, instructions, memory, coordinator, and 1 thread
  const { config } = initProject({ name: "Workspace Demo", defaultDir: projDir }, globalDir);
  bindCoordinator(config.key, "conv-coord-99", null, globalDir);
  writeInstructions(projDir, "RULE_ALPHA: Always validate units.");
  writeMemory(projDir, { target: "index", content: "# Memory\n- Baseline latency = 42ms p95." });
  writeMemory(projDir, { target: "topic", topicName: "deploy-notes", content: "# Deploy\n- Migration done." });

  const th = createThreadRecord(projDir, {
    conversationId: "conv-th-88",
    title: "Verify API Schema",
    model: "gemini-4-hydrogen-medium"
  });
  registerThreadConversation(config.key, th.id, "conv-th-88", th.title, globalDir);

  // 1. Unrelated conversation -> fast no-op
  const noop = runHook({ hookEventName: "SessionStart", conversationId: "unrelated-1", workspacePaths: [os.tmpdir()] });
  assert.deepEqual(noop, {});

  // 2. SessionStart on thread -> injects instructions + MEMORY.md + topics + reporting protocol
  const ss = runHook({
    hookEventName: "SessionStart",
    conversationId: "conv-th-88",
    workspacePaths: [projDir]
  });
  const injected = ss.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(injected.includes("RULE_ALPHA"), true);
  assert.equal(injected.includes("42ms p95"), true);
  assert.equal(injected.includes("deploy-notes.md"), true);
  assert.equal(injected.includes("[HUB_SUMMARY:"), true);

  // 3. PreInvocation with unchanged memory -> no-op
  const preSame = runHook({ hookEventName: "PreInvocation", conversationId: "conv-th-88", workspacePaths: [projDir] });
  assert.deepEqual(preSame, {});

  // 4. Another thread updates MEMORY.md -> PreInvocation hot-syncs!
  await new Promise((r) => setTimeout(r, 30));
  writeMemory(projDir, { target: "index", content: "# Memory\n- Baseline latency = 42ms p95.\n- NEW_FACT: Release v2 started." });
  const preHot = runHook({ hookEventName: "PreInvocation", conversationId: "conv-th-88", workspacePaths: [projDir] });
  const hotMsg = preHot.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(hotMsg.includes("记忆热同步"), true);
  assert.equal(hotMsg.includes("NEW_FACT: Release v2 started"), true);

  // 5. PreToolUse on ask_question -> marks waiting_on_you + queues notify_user
  const preAsk = runHook({
    hookEventName: "PreToolUse",
    conversationId: "conv-th-88",
    toolCall: {
      id: "tc1",
      name: "ask_question",
      args: { questions: [{ question: "Approve deploying v2 to staging now?", options: ["Yes", "No"] }] }
    }
  });
  assert.equal(preAsk.decision, "allow");
  const thWaiting = getThreadByConversationId(projDir, "conv-th-88");
  assert.equal(thWaiting.status, "waiting_on_you");
  assert.equal(thWaiting.waitingReason.includes("Approve deploying v2"), true);
  assert.equal(listPendingEventFiles(globalDir).length, 1);

  // 6. Stop hook with transcript -> parses summary + queues wake_coordinator + notify_user
  const fakeTranscript = path.join(tmpRoot, "transcript.jsonl");
  fs.writeFileSync(
    fakeTranscript,
    [
      JSON.stringify({ type: "USER_INPUT", content: "Check API schema" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-xhigh",
        input_tokens: 1200,
        cache_read_tokens: 800,
        output_tokens: 150,
        content: "Schema verification passed 10/10 checks.\n\n[HUB_SUMMARY: API schema passed 10/10 checks; ready for staging]"
      })
    ].join("\n") + "\n",
    "utf8"
  );

  const stopOut = runHook({
    hookEventName: "Stop",
    conversationId: "conv-th-88",
    terminationReason: "NO_TOOL_CALL",
    transcriptPath: fakeTranscript,
    fullyIdle: true
  });
  assert.deepEqual(stopOut, {});

  const thDone = getThreadByConversationId(projDir, "conv-th-88");
  assert.equal(thDone.status, "ready_for_review");
  assert.equal(thDone.statusSummary, "API schema passed 10/10 checks; ready for staging");
  assert.equal(thDone.tokenUsage.outputTokens, 150);

  const pendingEvents = listPendingEventFiles(globalDir).map((f) => readJsonSafe(f));
  const wakeEv = pendingEvents.find((e) => e.type === "wake_coordinator");
  assert.ok(wakeEv, "Expected wake_coordinator event");
  assert.equal(wakeEv.coordinatorConversationId, "conv-coord-99");
  assert.equal(wakeEv.message.includes("conversation://conv-th-88"), true);
  assert.equal(wakeEv.message.includes("3–5 行"), true);
  assert.equal(wakeEv.message.includes("未经用户明确指示禁止自动续派新讨论串"), true);

  // 7. Stop hook on Coordinator itself must NOT wake itself (no infinite loop!)
  const beforeCount = listPendingEventFiles(globalDir).length;
  runHook({
    hookEventName: "Stop",
    conversationId: "conv-coord-99",
    terminationReason: "NO_TOOL_CALL",
    transcriptPath: fakeTranscript,
    fullyIdle: true
  });
  assert.equal(listPendingEventFiles(globalDir).length, beforeCount);

  // 8. Existing (pre-v1.3.3) Coordinator conversation auto-receives ONE-SHOT protocol hot-upgrade on next PreInvocation!
  const coordUpgrade1 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-99",
    workspacePaths: [projDir]
  });
  const coordUpMsg = coordUpgrade1.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(coordUpMsg.includes("协调者协议热升级"), true, "Expected one-shot protocol hot-upgrade for existing Coordinator");
  assert.equal(coordUpMsg.includes("默认极简回复"), true);
  assert.equal(coordUpMsg.includes("传 What + Context + Redlines"), true);

  // 9. Subsequent PreInvocation on the upgraded Coordinator with unchanged MEMORY.md MUST be a clean no-op (never repeats!)
  const coordUpgrade2 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-99",
    workspacePaths: [projDir]
  });
  assert.deepEqual(coordUpgrade2, {}, "Coordinator protocol hot-upgrade must only inject ONCE");

  // 10. Brand-new Coordinator SessionStart injects v2 protocol & stamps version so immediate PreInvocation is a no-op
  bindCoordinator(config.key, "conv-coord-new", null, globalDir);
  const newCoordSs = runHook({
    hookEventName: "SessionStart",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir]
  });
  const newCoordText = newCoordSs.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(newCoordText.includes("协调者行为协议"), true);
  const newCoordPre = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir]
  });
  assert.deepEqual(newCoordPre, {}, "Fresh Coordinator already got v2 in SessionStart; PreInvocation must be no-op");

  console.log("ALL 10 PHASE 2 HOOK TESTS PASSED!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
