import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchesCron, minuteSlotKey, validateCron } from "../src/core/cron.mjs";
import { computeMemoryDelta } from "../src/core/diff.mjs";
import {
  deleteRoutine,
  listRoutines,
  markRoutineRan,
  upsertRoutine
} from "../src/core/db.mjs";
import { initProject } from "../src/core/registry.mjs";
import { writeMemory } from "../src/core/memory.mjs";
import { createConversation, deleteConversation } from "../src/core/conversation_client.mjs";

// 1. Cron tests
assert.equal(validateCron("0 9 * * 1-5").valid, true);
assert.equal(validateCron("*/15 * * * *").valid, true);
assert.equal(validateCron("0 9 * * 7").valid, true);
assert.equal(validateCron("bad cron").valid, false);
assert.equal(validateCron("61 9 * * *").valid, false);

const mon9 = new Date(2026, 11, 7, 9, 0, 0); // 2026-12-07 is Monday
assert.equal(matchesCron("0 9 * * 1-5", mon9), true);
assert.equal(matchesCron("0 9 * * 0", mon9), false);
assert.equal(matchesCron("*/15 9 * * *", mon9), true);
assert.equal(minuteSlotKey(mon9), "2026-12-07T09:00");

// 2. Diff tests
const bigBase = Array.from({ length: 40 }, (_, i) => `- Decision #${i + 1}: keep p95 latency below 120ms on service ${i + 1}`).join("\n");
const bigEdited = bigBase + "\n- Decision #41: Staging build started at 14:36";

const deltaSame = computeMemoryDelta(bigBase, bigBase);
assert.equal(deltaSame.changed, false);
assert.equal(deltaSame.mode, "none");

const deltaSmall = computeMemoryDelta(bigBase, bigEdited);
assert.equal(deltaSmall.changed, true);
assert.equal(deltaSmall.mode, "diff");
assert.equal(deltaSmall.text.includes("+ - Decision #41"), true);
assert.ok(deltaSmall.savedChars > bigBase.length * 0.7, `Expected >70% savings, saved ${deltaSmall.savedChars}`);

const deltaRewrite = computeMemoryDelta("short old", "completely different brand new text here");
assert.equal(deltaRewrite.mode, "full");

// 3. Routines CRUD + Hook Diff hot-sync integration
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-rt-test-"));
const globalDir = path.join(tmpRoot, "global");
const projDir = path.join(tmpRoot, "proj");
const handlerPath = path.resolve("src/hooks/handler.mjs");

function runHook(payload) {
  const res = spawnSync(process.execPath, [handlerPath], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, PROJECT_HUB_DATA_DIR: globalDir }
  });
  if (res.status !== 0) throw new Error(`Hook failed: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

try {
  initProject({ name: "Routine Test", defaultDir: projDir }, globalDir);
  const r = upsertRoutine(projDir, {
    name: "Morning Check",
    cron: "0 9 * * 1-5",
    target: "new_thread",
    model: "gemini-4-neon-xhigh",
    prompt: "Check CI pipeline status"
  });
  assert.equal(r.model, "gemini-4-neon-xhigh");
  assert.equal(listRoutines(projDir).length, 1);

  const ran = markRoutineRan(projDir, r.id, "2026-12-07T09:00");
  assert.equal(ran.lastSlot, "2026-12-07T09:00");
  assert.ok(ran.lastRunAt);

  assert.equal(deleteRoutine(projDir, r.id), true);
  assert.equal(listRoutines(projDir).length, 0);

  // Test Diff-mode PreInvocation hook
  writeMemory(projDir, { target: "index", content: bigBase });
  runHook({ hookEventName: "SessionStart", conversationId: "conv-diff-1", workspacePaths: [projDir] });

  // Touch identical content -> should NOT inject anything!
  await new Promise((r) => setTimeout(r, 30));
  writeMemory(projDir, { target: "index", content: bigBase });
  const noDiff = runHook({ hookEventName: "PreInvocation", conversationId: "conv-diff-1", workspacePaths: [projDir] });
  assert.deepEqual(noDiff, {});

  // Add 1 line -> should inject compact Diff (not full 40 lines!)
  await new Promise((r) => setTimeout(r, 30));
  writeMemory(projDir, { target: "index", content: bigEdited });
  const diffOut = runHook({ hookEventName: "PreInvocation", conversationId: "conv-diff-1", workspacePaths: [projDir] });
  const msg = diffOut.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(msg.includes("增量 Diff"), true);
  assert.equal(msg.includes("+ - Decision #41"), true);
  assert.equal(msg.includes("Decision #1:"), false, "Should not inject unrelated old lines");

  // 4. Live test exact model ID with CreateConversation (0 tokens, immediately deleted)
  if (process.env.ANTIGRAVITY_CSRF_TOKEN) {
    const conv = await createConversation({
      title: "[ModelID Probe] gemini-4-neon-xhigh",
      model: "gemini-4-neon-xhigh",
      tags: ["project-hub-probe"]
    });
    assert.ok(conv?.id, "CreateConversation with exact model ID must return id");
    await deleteConversation(conv.id);
    console.log("LIVE EXACT MODEL ID (gemini-4-neon-xhigh) ACCEPTED: HTTP 200!");
  }

  console.log("ALL ROUTINES + DIFF HOT-SYNC TESTS PASSED!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
