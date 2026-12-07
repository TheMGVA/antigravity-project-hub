import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildInitialModeMeta,
  buildThreadModesProtocolText,
  hasGoalCancelledMarker,
  hasGoalCompleteMarker,
  resolveThreadModesAndSkills,
  stripGoalMarkers
} from "../src/core/modes.mjs";
import { bindCoordinator, initProject, registerThreadConversation } from "../src/core/registry.mjs";
import { createThreadRecord, getThreadByConversationId, updateThreadRecord } from "../src/core/db.mjs";
import { listPendingEventFiles } from "../src/core/queue.mjs";
import { readJsonSafe } from "../src/core/paths.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-modes-test-"));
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

function writeTranscript(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map((o) => JSON.stringify(o)).join("\n") + "\n", "utf8");
}

function clearQueue() {
  for (const f of listPendingEventFiles(globalDir)) {
    try { fs.unlinkSync(f); } catch {}
  }
}

try {
  // Setup custom workspace skill
  const customSkillMd = path.join(projDir, ".agents", "skills", "my-audit", "SKILL.md");
  fs.mkdirSync(path.dirname(customSkillMd), { recursive: true });
  fs.writeFileSync(customSkillMd, "---\nname: my-audit\ndescription: Custom audit skill\n---\n# Audit\n", "utf8");

  // 1. Slash token extraction & safety against file paths
  const r1 = resolveThreadModesAndSkills({
    text: "/goal /swarm /boost 重构核心引擎",
    projectDefaultDir: projDir
  });
  assert.deepEqual(r1.modes, ["goal", "swarm", "boost"]);
  assert.equal(r1.cleanText, "重构核心引擎");
  assert.equal(r1.warnings.length, 0);

  const rPath = resolveThreadModesAndSkills({
    text: "/src/ui/app.js 修复按钮布局",
    projectDefaultDir: projDir
  });
  assert.deepEqual(rPath.modes, []);
  assert.equal(rPath.cleanText, "/src/ui/app.js 修复按钮布局");

  const rCompact = resolveThreadModesAndSkills({
    text: "/compact /plan 先出方案",
    projectDefaultDir: projDir
  });
  assert.deepEqual(rCompact.modes, ["plan"]);
  assert.equal(rCompact.cleanText, "先出方案");
  assert.equal(rCompact.warnings.length, 1);
  assert.match(rCompact.warnings[0], /\/compact/);

  // 2. Custom workspace skill resolution via both leading /skill and explicit skills[]
  const rSkill1 = resolveThreadModesAndSkills({
    text: "/my-audit /goal 检查边界",
    projectDefaultDir: projDir
  });
  assert.deepEqual(rSkill1.modes, ["goal"]);
  assert.equal(rSkill1.skills.length, 1);
  assert.equal(rSkill1.skills[0].name, "my-audit");
  assert.equal(rSkill1.skills[0].path, customSkillMd);
  assert.equal(rSkill1.cleanText, "检查边界");

  const rSkill2 = resolveThreadModesAndSkills({
    text: "按规范执行",
    modes: ["plan"],
    skills: ["my-audit"],
    projectDefaultDir: projDir
  });
  assert.deepEqual(rSkill2.modes, ["plan"]);
  assert.equal(rSkill2.skills[0].name, "my-audit");

  // 3. Protocol text & marker helpers
  const protoText = buildThreadModesProtocolText({
    modes: ["goal", "swarm"],
    modeMeta: buildInitialModeMeta({
      modes: ["goal", "swarm"],
      skills: [{ name: "my-audit", path: customSkillMd }],
      goalMaxRounds: 4,
      resetGoal: true
    })
  });
  assert.match(protoText, /<!-- GOAL_COMPLETE -->/);
  assert.match(protoText, /native_swarm|swarm/);
  assert.match(protoText, /my-audit/);
  assert.equal(hasGoalCompleteMarker("Done!\n<!-- GOAL_COMPLETE -->"), true);
  assert.equal(hasGoalCancelledMarker("Stopped <!-- GOAL_CANCELLED -->"), true);
  assert.equal(stripGoalMarkers("完成 <!-- GOAL_COMPLETE -->"), "完成");

  // 4. DB + SessionStart + PreInvocation mode injection & mid-thread upgrade
  const { config } = initProject({ name: "Modes Test Project", defaultDir: projDir }, globalDir);
  bindCoordinator(config.key, "conv-coord-modes", null, globalDir);

  const meta1 = buildInitialModeMeta({
    modes: ["goal", "swarm"],
    skills: [{ name: "my-audit", path: customSkillMd }],
    goalMaxRounds: 2,
    resetGoal: true
  });
  const th1 = createThreadRecord(projDir, {
    conversationId: "conv-goal-1",
    title: "Goal+Swarm 重构",
    modes: ["goal", "swarm"],
    modeMeta: meta1
  });
  registerThreadConversation(config.key, th1.id, "conv-goal-1", th1.title, globalDir);
  assert.deepEqual(th1.modes, ["goal", "swarm"]);
  assert.equal(th1.modeMeta.goal.active, true);
  assert.equal(th1.modeMeta.goal.maxRounds, 2);

  // SessionStart injects mode protocol once
  const ss1 = runHook({ hookEventName: "SessionStart", conversationId: "conv-goal-1", workspacePaths: [projDir] });
  const ssMsg = ss1.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(ssMsg, /Project Hub 执行模式指令/);
  assert.match(ssMsg, /<!-- GOAL_COMPLETE -->/);
  assert.match(ssMsg, /my-audit/);

  // PreInvocation does NOT duplicate same mode signature
  const pre1 = runHook({ hookEventName: "PreInvocation", conversationId: "conv-goal-1", workspacePaths: [projDir] });
  assert.deepEqual(pre1, {});

  // Mid-thread follow-up bumps modesRev (adds boost) -> PreInvocation injects once
  const meta2 = buildInitialModeMeta({
    modes: ["goal", "swarm", "boost"],
    prevMeta: th1.modeMeta
  });
  updateThreadRecord(projDir, th1.id, { modes: ["goal", "swarm", "boost"], modeMeta: meta2 });
  const pre2 = runHook({ hookEventName: "PreInvocation", conversationId: "conv-goal-1", workspacePaths: [projDir] });
  const pre2Msg = pre2.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(pre2Msg, /\/boost/);
  const pre3 = runHook({ hookEventName: "PreInvocation", conversationId: "conv-goal-1", workspacePaths: [projDir] });
  assert.deepEqual(pre3, {});

  // 5. Stop hook: real engine-enforced /goal loop + fullyIdle=false Swarm compatibility + safety cap
  const tp1 = path.join(tmpRoot, "t1.jsonl");
  writeTranscript(tp1, [
    { step_index: 0, type: "USER_INPUT", content: "重构模块" },
    { step_index: 1, type: "PLANNER_RESPONSE", content: "已初步修改，待进一步确认。\n[HUB_SUMMARY: 初步修改]" }
  ]);

  // 5a. Mid-run pause (Swarm workers running, fullyIdle=false) must NOT trigger Goal continuation or wake Coordinator!
  clearQueue();
  const stopPark = runHook({
    hookEventName: "Stop",
    conversationId: "conv-goal-1",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: false,
    transcriptPath: tp1
  });
  assert.deepEqual(stopPark, {});
  assert.equal(getThreadByConversationId(projDir, "conv-goal-1").modeMeta.goal.count, 0);
  assert.equal(listPendingEventFiles(globalDir).length, 0);

  // 5b. Normal stop WITHOUT <!-- GOAL_COMPLETE --> -> Round 1/2 forced continue!
  const stopR1 = runHook({
    hookEventName: "Stop",
    conversationId: "conv-goal-1",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
    transcriptPath: tp1
  });
  assert.equal(stopR1.decision, "continue");
  assert.match(stopR1.reason, /第 1\/2 轮/);
  const afterR1 = getThreadByConversationId(projDir, "conv-goal-1");
  assert.equal(afterR1.status, "working");
  assert.equal(afterR1.modeMeta.goal.count, 1);
  assert.equal(afterR1.modeMeta.goal.active, true);
  assert.equal(listPendingEventFiles(globalDir).length, 0);

  // 5c. Normal stop WITHOUT marker again -> Round 2/2 forced continue!
  const stopR2 = runHook({
    hookEventName: "Stop",
    conversationId: "conv-goal-1",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
    transcriptPath: tp1
  });
  assert.equal(stopR2.decision, "continue");
  assert.match(stopR2.reason, /第 2\/2 轮/);
  assert.equal(getThreadByConversationId(projDir, "conv-goal-1").modeMeta.goal.count, 2);

  // 5d. Cap reached (2/2) -> allows clean stop, deactivates Goal, wakes Coordinator!
  const stopCap = runHook({
    hookEventName: "Stop",
    conversationId: "conv-goal-1",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
    transcriptPath: tp1
  });
  assert.deepEqual(stopCap, {});
  const afterCap = getThreadByConversationId(projDir, "conv-goal-1");
  assert.equal(afterCap.status, "ready_for_review");
  assert.equal(afterCap.modeMeta.goal.active, false);
  assert.equal(afterCap.modeMeta.goal.capReached, true);
  const capEvents = listPendingEventFiles(globalDir).map((f) => readJsonSafe(f));
  assert.equal(capEvents.some((e) => e?.type === "wake_coordinator"), true);

  // 6. Stop hook with <!-- GOAL_COMPLETE --> completes immediately & strips HTML comment from summary
  clearQueue();
  const th2 = createThreadRecord(projDir, {
    conversationId: "conv-goal-2",
    title: "Goal 达标收尾",
    modes: ["goal"],
    modeMeta: buildInitialModeMeta({ modes: ["goal"], goalMaxRounds: 5, resetGoal: true })
  });
  registerThreadConversation(config.key, th2.id, "conv-goal-2", th2.title, globalDir);
  const tp2 = path.join(tmpRoot, "t2.jsonl");
  writeTranscript(tp2, [
    { step_index: 0, type: "USER_INPUT", content: "修复 bug" },
    { step_index: 1, type: "PLANNER_RESPONSE", content: "全部测试通过！\n[HUB_SUMMARY: 修复完成并全部通过 <!-- GOAL_COMPLETE -->]\n<!-- GOAL_COMPLETE -->" }
  ]);
  const stopDone = runHook({
    hookEventName: "Stop",
    conversationId: "conv-goal-2",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
    transcriptPath: tp2
  });
  assert.deepEqual(stopDone, {});
  const afterDone = getThreadByConversationId(projDir, "conv-goal-2");
  assert.equal(afterDone.status, "ready_for_review");
  assert.equal(afterDone.modeMeta.goal.active, false);
  assert.equal(afterDone.modeMeta.goal.completed, true);
  assert.equal(afterDone.statusSummary.includes("GOAL_COMPLETE"), false);
  const doneWake = listPendingEventFiles(globalDir).map((f) => readJsonSafe(f)).find((e) => e?.type === "wake_coordinator");
  assert.ok(doneWake);
  assert.match(doneWake.message, /Goal 闭环已完成/);

  // 7. Stop hook with [HUB_WAITING] escalates immediately even when Goal is active
  clearQueue();
  const th3 = createThreadRecord(projDir, {
    conversationId: "conv-goal-3",
    title: "Goal 遇到阻塞",
    modes: ["goal"],
    modeMeta: buildInitialModeMeta({ modes: ["goal"], goalMaxRounds: 5, resetGoal: true })
  });
  registerThreadConversation(config.key, th3.id, "conv-goal-3", th3.title, globalDir);
  const tp3 = path.join(tmpRoot, "t3.jsonl");
  writeTranscript(tp3, [
    { step_index: 0, type: "USER_INPUT", content: "部署到云端" },
    { step_index: 1, type: "PLANNER_RESPONSE", content: "缺少云端 API Token。\n[HUB_WAITING: 请提供云端部署 Token]" }
  ]);
  const stopWait = runHook({
    hookEventName: "Stop",
    conversationId: "conv-goal-3",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
    transcriptPath: tp3
  });
  assert.deepEqual(stopWait, {});
  const afterWait = getThreadByConversationId(projDir, "conv-goal-3");
  assert.equal(afterWait.status, "waiting_on_you");
  assert.equal(afterWait.modeMeta.goal.active, true); // still active once user unblocks!

  console.log("ALL modes_and_goal TESTS PASSED (7/7 suites)!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
