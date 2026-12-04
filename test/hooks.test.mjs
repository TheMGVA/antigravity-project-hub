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
  assert.equal(coordUpMsg.includes("What + Context + Constraints"), true);
  assert.equal(coordUpMsg.includes("hub_send_thread_message"), true);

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

  // 11. Issue #8 P0: Stop with fullyIdle: false -> keep status=working, unread=false, ZERO wake/notify events!
  const thActive = createThreadRecord(projDir, {
    conversationId: "conv-th-active",
    title: "Long Running Test Thread",
    model: "gemini-4-neon-xhigh"
  });
  registerThreadConversation(config.key, thActive.id, "conv-th-active", thActive.title, globalDir);
  const eventsBeforeMidPause = listPendingEventFiles(globalDir).length;
  runHook({
    hookEventName: "Stop",
    conversationId: "conv-th-active",
    terminationReason: "NO_TOOL_CALL",
    transcriptPath: fakeTranscript,
    fullyIdle: false
  });
  const thAfterFalseIdle = getThreadByConversationId(projDir, "conv-th-active");
  assert.equal(thAfterFalseIdle.status, "working", "fullyIdle=false must keep thread status=working");
  assert.equal(thAfterFalseIdle.unread, false, "fullyIdle=false must keep unread=false");
  assert.equal(listPendingEventFiles(globalDir).length, eventsBeforeMidPause, "fullyIdle=false must queue 0 wake/notify events");

  // 12. Issue #8 P0: Stop with TERMINAL_CUSTOM_HOOK (Swarm internal pause) -> keep status=working, 0 wake/notify events!
  runHook({
    hookEventName: "Stop",
    conversationId: "conv-th-active",
    terminationReason: "TERMINAL_CUSTOM_HOOK",
    transcriptPath: fakeTranscript,
    fullyIdle: true
  });
  const thAfterSwarmHook = getThreadByConversationId(projDir, "conv-th-active");
  assert.equal(thAfterSwarmHook.status, "working", "TERMINAL_CUSTOM_HOOK must keep thread status=working");
  assert.equal(listPendingEventFiles(globalDir).length, eventsBeforeMidPause, "TERMINAL_CUSTOM_HOOK must queue 0 wake/notify events");

  // 13. Issue #8 P0 + P2: Genuine final Stop (with 2500-char text) -> wakes ONCE with dual-end excerpt (head + tail),
  //     and immediate duplicate Stop with identical summary & userTurnCount is DEDUPED!
  const longTranscript = path.join(tmpRoot, "long-transcript.jsonl");
  const longReply = "HEAD_MARKER_ALPHA " + "A".repeat(2000) + " TAIL_RISK_DECISION_OMEGA\n[HUB_SUMMARY: Long run finished cleanly]";
  fs.writeFileSync(
    longTranscript,
    [
      JSON.stringify({ type: "USER_INPUT", content: "Run full benchmark" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-neon-xhigh", input_tokens: 100, output_tokens: 50, content: longReply })
    ].join("\n") + "\n",
    "utf8"
  );
  runHook({
    hookEventName: "Stop",
    conversationId: "conv-th-active",
    terminationReason: "NO_TOOL_CALL",
    transcriptPath: longTranscript,
    fullyIdle: true
  });
  const eventsAfterRealDone = listPendingEventFiles(globalDir);
  assert.ok(eventsAfterRealDone.length > eventsBeforeMidPause, "Real completion must queue wake + notify");
  const longWake = eventsAfterRealDone
    .map((f) => readJsonSafe(f))
    .reverse()
    .find((e) => e.type === "wake_coordinator" && e.threadConversationId === "conv-th-active");
  assert.ok(longWake, "Expected wake_coordinator for conv-th-active");
  assert.equal(longWake.message.includes("HEAD_MARKER_ALPHA"), true, "Dual-end excerpt must keep head");
  assert.equal(longWake.message.includes("TAIL_RISK_DECISION_OMEGA"), true, "Dual-end excerpt must keep tail");
  assert.equal(longWake.message.includes("中间省略"), true, "Dual-end excerpt must note omitted chars");

  // Duplicate Stop firing immediately with identical summary -> deduped (0 new events!)
  const countBeforeDup = listPendingEventFiles(globalDir).length;
  runHook({
    hookEventName: "Stop",
    conversationId: "conv-th-active",
    terminationReason: "NO_TOOL_CALL",
    transcriptPath: longTranscript,
    fullyIdle: true
  });
  assert.equal(listPendingEventFiles(globalDir).length, countBeforeDup, "Duplicate identical Stop within 2 min must be deduped");

  // 14. Issue #8 P2: Coordinator CHECKPOINT compaction triggers compact protocol refresh ONCE
  const coordTranscript = path.join(tmpRoot, "coord-transcript.jsonl");
  fs.writeFileSync(
    coordTranscript,
    JSON.stringify({ type: "CHECKPOINT", step_index: 50 }) + "\n",
    "utf8"
  );
  const cpRefresh1 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir],
    transcriptPath: coordTranscript
  });
  const cpText1 = (cpRefresh1.injectSteps || []).map((s) => s.systemMessage?.systemMessage || "").join("\n");
  assert.equal(cpText1.includes("上下文压缩后协议保鲜提醒"), true, "CHECKPOINT increase must inject compact protocol reminder");
  const cpRefresh2 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir],
    transcriptPath: coordTranscript
  });
  assert.deepEqual(cpRefresh2, {}, "Same CHECKPOINT count must not re-inject reminder");

  // 15. Issue #8 P1: >= 3 resolved threads newer than MEMORY.md triggers ONE-SHOT memory lag nudge
  await new Promise((r) => setTimeout(r, 30));
  for (let i = 1; i <= 3; i++) {
    createThreadRecord(projDir, {
      conversationId: `conv-res-${i}`,
      title: `Resolved Thread ${i}`,
      status: "resolved",
      statusSummary: `Done ${i}`,
      scopePaths: [`src/mod${i}`]
    });
  }
  const nudge1 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir],
    transcriptPath: coordTranscript
  });
  const nudgeText1 = (nudge1.injectSteps || []).map((s) => s.systemMessage?.systemMessage || "").join("\n");
  assert.equal(nudgeText1.includes("记忆同步提醒"), true, "Expected memory lag nudge when >= 3 resolved threads unsynced");
  const nudge2 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir],
    transcriptPath: coordTranscript
  });
  assert.deepEqual(nudge2, {}, "Memory lag nudge must not repeat for the same unsynced count");

  // 16. v1.4.1: [HUB_MEMORY: ...] tag extracted in Stop hook & forwarded to Coordinator callback
  const memThread = createThreadRecord(projDir, {
    conversationId: "conv-th-memnote",
    title: "SQLite WAL Tuning",
    model: "gemini-4-neon-xhigh"
  });
  registerThreadConversation(config.key, memThread.id, "conv-th-memnote", memThread.title, globalDir);
  const memNoteTranscript = path.join(tmpRoot, "memnote-transcript.jsonl");
  fs.writeFileSync(
    memNoteTranscript,
    [
      JSON.stringify({ type: "USER_INPUT", content: "Tune SQLite lock timeout" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-xhigh",
        input_tokens: 200,
        output_tokens: 80,
        content: "Updated busy_timeout to 8000ms.\n[HUB_MEMORY: state.db 必须先执行 PRAGMA busy_timeout=8000 再建表]\n[HUB_SUMMARY: 完成 SQLite 锁超时优化]"
      })
    ].join("\n") + "\n",
    "utf8"
  );
  runHook({
    hookEventName: "Stop",
    conversationId: "conv-th-memnote",
    terminationReason: "NO_TOOL_CALL",
    transcriptPath: memNoteTranscript,
    fullyIdle: true
  });
  const memWake = listPendingEventFiles(globalDir)
    .map((f) => readJsonSafe(f))
    .reverse()
    .find((e) => e.type === "wake_coordinator" && e.threadConversationId === "conv-th-memnote");
  assert.ok(memWake, "Expected wake_coordinator with HUB_MEMORY note");
  assert.equal(memWake.message.includes("state.db 必须先执行 PRAGMA busy_timeout=8000 再建表"), true);

  // 17. v1.4.1: Self-echo suppression when Coordinator itself just called hub_memory_write
  await new Promise((r) => setTimeout(r, 30));
  writeMemory(projDir, { target: "index", content: "# Memory\n- Baseline latency = 42ms p95.\n- SELF_EDIT: Updated by coordinator." });
  const selfWriteTranscript = path.join(tmpRoot, "coord-self-write.jsonl");
  fs.writeFileSync(
    selfWriteTranscript,
    [
      JSON.stringify({ type: "CHECKPOINT", step_index: 50 }),
      JSON.stringify({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "hub_memory_write", args: {} }] })
    ].join("\n") + "\n",
    "utf8"
  );
  const selfEchoRes = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-coord-new",
    workspacePaths: [projDir],
    transcriptPath: selfWriteTranscript
  });
  assert.deepEqual(selfEchoRes, {}, "Coordinator's own hub_memory_write must NOT self-echo MEMORY.md diff");

  // 18. v1.4.1: Race-proof PreInvocation injects full context + Thread Protocol ONCE if SessionStart was missed
  const thMissedSs = createThreadRecord(projDir, {
    conversationId: "conv-th-missed-ss",
    title: "Missed SessionStart Sim",
    model: "gemini-4-hydrogen-medium"
  });
  registerThreadConversation(config.key, thMissedSs.id, "conv-th-missed-ss", thMissedSs.title, globalDir);
  const raceFull1 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-th-missed-ss",
    workspacePaths: [projDir]
  });
  const raceFullText = (raceFull1.injectSteps || []).map((s) => s.systemMessage?.systemMessage || "").join("\n");
  assert.equal(raceFullText.includes("RULE_ALPHA"), true, "Missed SessionStart fallback must inject instructions");
  assert.equal(raceFullText.includes("讨论串执行与汇报协议"), true, "Missed SessionStart fallback must inject Thread Protocol");
  const raceFull2 = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-th-missed-ss",
    workspacePaths: [projDir]
  });
  assert.deepEqual(raceFull2, {}, "Race-proof fallback must only inject ONCE");

  // 19. v1.4.1: Race-proof project_chat -> thread upgrade injects ONLY Thread Protocol (no duplicate MEMORY.md!)
  runHook({
    hookEventName: "SessionStart",
    conversationId: "conv-th-race-upgrade",
    workspacePaths: [projDir]
  });
  const thRaceUpg = createThreadRecord(projDir, {
    conversationId: "conv-th-race-upgrade",
    title: "Race Upgrade Thread",
    model: "gemini-4-hydrogen-medium"
  });
  registerThreadConversation(config.key, thRaceUpg.id, "conv-th-race-upgrade", thRaceUpg.title, globalDir);
  const raceProto = runHook({
    hookEventName: "PreInvocation",
    conversationId: "conv-th-race-upgrade",
    workspacePaths: [projDir]
  });
  const raceProtoText = (raceProto.injectSteps || []).map((s) => s.systemMessage?.systemMessage || "").join("\n");
  assert.equal(raceProtoText.includes("讨论串执行与汇报协议"), true, "Must inject Thread Protocol after project_chat -> thread race");
  assert.equal(raceProtoText.includes("RULE_ALPHA"), false, "Must NOT duplicate instructions/MEMORY.md already injected in SessionStart");

  console.log("ALL 19 PHASE 2 HOOK TESTS PASSED!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
