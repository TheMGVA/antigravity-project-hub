import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  bindCoordinator,
  initProject,
  registerThreadConversation,
  updateProjectSettings
} from "../src/core/registry.mjs";
import {
  createThreadRecord,
  getThreadByConversationId,
  getThreadById,
  updateThreadRecord
} from "../src/core/db.mjs";
import {
  detectDangerousCommand,
  evaluateThreadPreToolGuardrails,
  matchesPathPattern,
  normalizeGuardrails,
  normalizeQualityGate
} from "../src/core/guardrails.mjs";
import {
  createThreadWorktree,
  getWorktreeStatusAndDiff,
  isGitRepo,
  mergeThreadWorktree,
  removeThreadWorktree
} from "../src/core/worktree.mjs";
import {
  buildInitialModeMeta,
  buildThreadModesProtocolText,
  hasGoalCompleteMarker,
  resolveThreadModesAndSkills
} from "../src/core/modes.mjs";
import { getThreadComposerCompletions } from "../src/core/composer.mjs";
import { readProjectTextPreview } from "../src/core/library.mjs";
import {
  listProjectCustomizations,
  readProjectCustomization,
  saveProjectCustomization
} from "../src/core/rules_skills.mjs";
import { writeMemory } from "../src/core/memory.mjs";
import { listPendingEventFiles } from "../src/core/queue.mjs";
import { readJsonSafe } from "../src/core/paths.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-v16-test-"));
const globalDir = path.join(tmpRoot, "global-data");
const handlerPath = path.resolve("src/hooks/handler.mjs");
fs.mkdirSync(globalDir, { recursive: true });

function runHook(payload, customGlobalDir = globalDir) {
  const res = spawnSync(process.execPath, [handlerPath], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, PROJECT_HUB_DATA_DIR: customGlobalDir }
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

function clearQueue(dir = globalDir) {
  for (const f of listPendingEventFiles(dir)) {
    try { fs.unlinkSync(f); } catch {}
  }
}

function resolveGitExe() {
  const direct = spawnSync("git", ["--version"], { encoding: "utf8", windowsHide: true });
  if (direct.status === 0 && !direct.error) return "git";
  if (process.platform === "win32") {
    const candidates = [
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "cmd", "git.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Git", "cmd", "git.exe")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return "git";
}

function runGit(cwd, args) {
  const r = spawnSync(resolveGitExe(), args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return String(r.stdout || "").trim();
}

try {
  // =========================================================================
  // 1. Feature #1: PreToolUse scopePaths Lock, Cross-Thread Collision,
  //    blockedPaths, confirmDangerousCommands & Fast Pass-Through
  // =========================================================================
  {
    const hooksJson = JSON.parse(fs.readFileSync(path.resolve("hooks.json"), "utf8"));
    const preRe = new RegExp(hooksJson["project-hub"].PreToolUse[0].matcher);
    for (const tool of [
      "edit_file",
      "write_file",
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
      "delete_file",
      "run_command",
      "run_terminal_command",
      "ask_question",
      "notify_user"
    ]) {
      assert.equal(preRe.test(tool), true, `hooks.json PreToolUse matcher must match ${tool}`);
    }
    assert.equal(preRe.test("hub_notify_user"), false, "PreToolUse matcher must NOT match hub_notify_user");
    assert.equal(preRe.test("read_file"), false, "PreToolUse matcher must NOT match read_file");

    // Unit helpers
    assert.deepEqual(normalizeGuardrails({ blockedPaths: ".env, secrets/** ; config/prod.json" }), {
      enforceScopeLock: true,
      confirmDangerousCommands: false,
      blockedPaths: [".env", "secrets/**", "config/prod.json"]
    });
    assert.equal(detectDangerousCommand("rm -rf ./build").dangerous, true);
    assert.equal(detectDangerousCommand("git push --force origin main").dangerous, true);
    assert.equal(detectDangerousCommand("git reset --hard HEAD~1").dangerous, true);
    assert.equal(detectDangerousCommand("Remove-Item -Recurse -Force C:\\temp\\x").dangerous, true);
    assert.equal(detectDangerousCommand("DROP TABLE users;").dangerous, true);
    assert.equal(detectDangerousCommand("del /s /q dist").dangerous, true);
    assert.equal(detectDangerousCommand("npm test").dangerous, false);

    const gGlobal = path.join(tmpRoot, "g1-global");
    const gProj = path.join(tmpRoot, "g1-proj");
    fs.mkdirSync(path.join(gProj, "src", "ui"), { recursive: true });
    fs.mkdirSync(path.join(gProj, "src", "core"), { recursive: true });
    fs.mkdirSync(path.join(gProj, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(gProj, "src", "ui", "app.js"), "// ui\n", "utf8");
    fs.writeFileSync(path.join(gProj, "src", "core", "db.mjs"), "// core\n", "utf8");
    fs.writeFileSync(path.join(gProj, ".env"), "SECRET=1\n", "utf8");

    const { config: gCfg } = initProject({ name: "Guardrails Proj", defaultDir: gProj }, gGlobal);
    bindCoordinator(gCfg.key, "conv-g-coord", null, gGlobal);
    updateProjectSettings(
      gCfg.key,
      {
        guardrails: {
          enforceScopeLock: true,
          confirmDangerousCommands: true,
          blockedPaths: [".env", "secrets/**"]
        }
      },
      gGlobal
    );

    const thUi = createThreadRecord(gProj, {
      conversationId: "conv-g-ui",
      title: "UI Thread",
      status: "working",
      workDir: gProj,
      scopePaths: ["src/ui/*"]
    });
    const thFree = createThreadRecord(gProj, {
      conversationId: "conv-g-free",
      title: "Unscoped Worker",
      status: "working",
      workDir: gProj,
      scopePaths: []
    });
    const thCore = createThreadRecord(gProj, {
      conversationId: "conv-g-core",
      title: "Core Thread",
      status: "working",
      workDir: gProj,
      scopePaths: ["src/core/db.mjs"]
    });
    const thWt = createThreadRecord(gProj, {
      conversationId: "conv-g-wt",
      title: "Worktree Isolated Worker",
      status: "working",
      workDir: path.join(gProj, ".project-hub", "worktrees", "iso-1"),
      scopePaths: []
    });
    registerThreadConversation(gCfg.key, thUi.id, thUi.conversationId, thUi.title, gGlobal);
    registerThreadConversation(gCfg.key, thFree.id, thFree.conversationId, thFree.title, gGlobal);
    registerThreadConversation(gCfg.key, thCore.id, thCore.conversationId, thCore.title, gGlobal);
    registerThreadConversation(gCfg.key, thWt.id, thWt.conversationId, thWt.title, gGlobal);

    // 1a. In-scope edit allowed (also test Windows uppercase drive/path insensitivity)
    const inScopePath = path.join(gProj, "src", "ui", "app.js");
    const allowInScope = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thUi.conversationId,
        toolCall: { name: "edit_file", args: { Path: inScopePath } }
      },
      gGlobal
    );
    assert.equal(allowInScope.decision, "allow", "In-scope edit must be allowed");

    if (process.platform === "win32") {
      assert.equal(
        matchesPathPattern(inScopePath.toUpperCase(), "src/ui/*", gProj),
        true,
        "Windows path matching must be case-insensitive"
      );
    }

    // 1b. Out-of-scope edit denied
    const denyOutOfScope = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thUi.conversationId,
        toolCall: { name: "edit_file", args: { Path: path.join(gProj, "package.json") } }
      },
      gGlobal
    );
    assert.equal(denyOutOfScope.decision, "deny", "Out-of-scope edit must be denied");
    assert.match(denyOutOfScope.reason, /scopePaths/);

    // 1c. Symlink inside scope pointing OUTSIDE scope must be denied!
    const outsideDir = path.join(tmpRoot, "outside-g1");
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideFile = path.join(outsideDir, "escaped.js");
    fs.writeFileSync(outsideFile, "secret", "utf8");
    const symDir = path.join(gProj, "src", "ui", "escape-dir");
    let symCreated = false;
    try {
      fs.symlinkSync(outsideDir, symDir, process.platform === "win32" ? "junction" : "dir");
      symCreated = true;
    } catch {}
    if (symCreated) {
      const denyEscape = runHook(
        {
          hookEventName: "PreToolUse",
          conversationId: thUi.conversationId,
          toolCall: { name: "write_file", args: { Path: path.join(symDir, "escaped.js") } }
        },
        gGlobal
      );
      assert.equal(denyEscape.decision, "deny", "Symlink escaping scopePaths must be denied");
    }

    // 1d. Cross-thread active scope collision denied for unscoped worker in same workDir
    const denyCollision = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thFree.conversationId,
        toolCall: { name: "replace_file_content", args: { TargetFile: path.join(gProj, "src", "core", "db.mjs") } }
      },
      gGlobal
    );
    assert.equal(denyCollision.decision, "deny", "Editing file owned by another working thread must be denied");
    assert.match(denyCollision.reason, /并行防冲突锁|独占锁定/);

    // 1e. Separate worktree workDir does NOT collide with main workspace thread scopePaths
    const wtFile = path.join(thWt.workDir, "src", "core", "db.mjs");
    fs.mkdirSync(path.dirname(wtFile), { recursive: true });
    const allowWorktree = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thWt.conversationId,
        toolCall: { name: "edit_file", args: { Path: wtFile } }
      },
      gGlobal
    );
    assert.equal(allowWorktree.decision, "allow", "Worktree-isolated thread must not collide with main workspace thread");

    // 1f. blockedPaths denies even an unscoped worker
    const denyBlockedEnv = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thFree.conversationId,
        toolCall: { name: "write_to_file", args: { TargetFile: path.join(gProj, ".env") } }
      },
      gGlobal
    );
    assert.equal(denyBlockedEnv.decision, "deny", "blockedPaths (.env) must deny edits");
    assert.match(denyBlockedEnv.reason, /路径保护锁/);

    const denyBlockedGlob = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thFree.conversationId,
        toolCall: { name: "delete_file", args: { file_path: path.join(gProj, "secrets", "keys.json") } }
      },
      gGlobal
    );
    assert.equal(denyBlockedGlob.decision, "deny", "blockedPaths (secrets/**) must deny edits");

    // 1g. confirmDangerousCommands -> force_ask on dangerous command, allow on safe command
    const forceAskRm = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thFree.conversationId,
        toolCall: { name: "run_command", args: { CommandLine: "rm -rf ./src" } }
      },
      gGlobal
    );
    assert.equal(forceAskRm.decision, "force_ask", "Dangerous rm -rf must trigger force_ask");
    assert.match(forceAskRm.reason, /高危命令/);

    const forceAskTerm = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thFree.conversationId,
        toolCall: { name: "run_terminal_command", args: { command: "git push --force origin main" } }
      },
      gGlobal
    );
    assert.equal(forceAskTerm.decision, "force_ask", "run_terminal_command git push --force must trigger force_ask");

    const allowSafeCmd = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: thFree.conversationId,
        toolCall: { name: "run_command", args: { CommandLine: "npm test" } }
      },
      gGlobal
    );
    assert.equal(allowSafeCmd.decision, "allow", "Safe command must pass through");

    // 1h. Fast allow pass-through for unrelated chat, coordinator, and subagent payload
    assert.equal(
      runHook(
        {
          hookEventName: "PreToolUse",
          conversationId: "conv-unrelated-chat-999",
          toolCall: { name: "edit_file", args: { Path: path.join(gProj, ".env") } }
        },
        gGlobal
      ).decision,
      "allow",
      "Unrelated chat must fast-pass allow"
    );
    assert.equal(
      runHook(
        {
          hookEventName: "PreToolUse",
          conversationId: "conv-g-coord",
          toolCall: { name: "edit_file", args: { Path: path.join(gProj, ".env") } }
        },
        gGlobal
      ).decision,
      "allow",
      "Coordinator role must pass allow (guardrails target worker threads)"
    );
    assert.equal(
      runHook(
        {
          hookEventName: "PreToolUse",
          conversationId: "conv-g-subagent",
          parentConversationId: thUi.conversationId,
          toolCall: { name: "edit_file", args: { Path: path.join(gProj, "package.json") } }
        },
        gGlobal
      ).decision,
      "allow",
      "Subagent payload must fast-pass allow"
    );

    // 1i. Unit check: confirmDangerousCommands=false allows dangerous command
    const vNoDanger = evaluateThreadPreToolGuardrails({
      project: { defaultDir: gProj, guardrails: { enforceScopeLock: true, confirmDangerousCommands: false, blockedPaths: [] } },
      thread: thFree,
      allThreads: [],
      toolName: "run_command",
      toolArgs: { CommandLine: "rm -rf ./tmp" }
    });
    assert.equal(vNoDanger.decision, "allow");

    console.log("PASS [1/7]: Feature #1 PreToolUse scopePaths lock, cross-thread collision, blockedPaths, force_ask & pass-through");
  }

  // =========================================================================
  // 2. Feature #2: Stop Hook Automatic Quality Gate + Goal Integration
  // =========================================================================
  {
    assert.equal(normalizeQualityGate({ enabled: true, command: "npm test", timeoutSec: 999, maxRetries: 99 }).timeoutSec, 75, "timeoutSec must be capped <= 75s");
    assert.equal(normalizeQualityGate({ enabled: true, command: "npm test", timeoutSec: 999, maxRetries: 99 }).maxRetries, 5, "maxRetries must be capped <= 5");

    // Fenced code block / inline backtick safety for Goal markers
    assert.equal(hasGoalCompleteMarker("Do not output `<!-- GOAL_COMPLETE -->` yet"), false);
    assert.equal(hasGoalCompleteMarker("```md\n<!-- GOAL_COMPLETE -->\n```"), false);
    assert.equal(hasGoalCompleteMarker("All tests pass!\n<!-- GOAL_COMPLETE -->"), true);

    const qGlobal = path.join(tmpRoot, "q2-global");
    const qProj = path.join(tmpRoot, "q2-proj");
    fs.mkdirSync(qProj, { recursive: true });
    // Script controlled by sentinel file: fails unless pass.flag exists!
    const gateScript = path.join(qProj, "check.mjs");
    const passFlag = path.join(qProj, "pass.flag");
    fs.writeFileSync(
      gateScript,
      [
        'import fs from "node:fs";',
        'if (!fs.existsSync("pass.flag")) {',
        '  console.error("QUALITY_GATE_ERR: missing pass.flag");',
        "  process.exit(1);",
        "}",
        'console.log("QUALITY_GATE_OK");'
      ].join("\n"),
      "utf8"
    );

    const { config: qCfg } = initProject({ name: "QualityGate Proj", defaultDir: qProj }, qGlobal);
    bindCoordinator(qCfg.key, "conv-q-coord", null, qGlobal);
    updateProjectSettings(
      qCfg.key,
      {
        qualityGate: {
          enabled: true,
          command: `"${process.execPath}" check.mjs`,
          timeoutSec: 30,
          maxRetries: 2
        }
      },
      qGlobal
    );

    const thQ = createThreadRecord(qProj, {
      conversationId: "conv-q-1",
      title: "QG Worker",
      status: "working",
      workDir: qProj
    });
    registerThreadConversation(qCfg.key, thQ.id, thQ.conversationId, thQ.title, qGlobal);

    const tpNoEdit = path.join(tmpRoot, "tp-no-edit.jsonl");
    writeTranscript(tpNoEdit, [
      { step_index: 0, type: "USER_INPUT", content: "Explain architecture" },
      { step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "read_file", args: { Path: "README.md" } }] },
      { step_index: 2, type: "PLANNER_RESPONSE", content: "Here is the explanation.\n[HUB_SUMMARY: Answered question]" }
    ]);

    // 2a. Pure read-only Q&A turn (no code edited/command run) -> skips Quality Gate!
    clearQueue(qGlobal);
    const stopReadOnly = runHook(
      {
        hookEventName: "Stop",
        conversationId: thQ.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpNoEdit
      },
      qGlobal
    );
    assert.deepEqual(stopReadOnly, {}, "Read-only turn with no edits must skip Quality Gate");
    assert.equal(getThreadById(qProj, thQ.id).status, "ready_for_review");

    // 2b. Turn 1 edited code, Turn 2 is pure Q&A -> turn-scoped didMutateOrRunCommand MUST reset on USER_INPUT!
    const tpTurn2NoEdit = path.join(tmpRoot, "tp-t2-no-edit.jsonl");
    writeTranscript(tpTurn2NoEdit, [
      { step_index: 0, type: "USER_INPUT", content: "Edit file" },
      { step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "edit_file", args: { Path: "a.js" } }] },
      { step_index: 2, type: "USER_INPUT", content: "Now explain what you changed" },
      { step_index: 3, type: "PLANNER_RESPONSE", content: "I changed a.js.\n[HUB_SUMMARY: Explained diff]" }
    ]);
    const stopT2ReadOnly = runHook(
      {
        hookEventName: "Stop",
        conversationId: thQ.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpTurn2NoEdit
      },
      qGlobal
    );
    assert.deepEqual(stopT2ReadOnly, {}, "Pure Q&A follow-up turn after earlier edit turn must skip Quality Gate");

    // 2c. Code edited + fullyIdle=false -> skips Quality Gate!
    const tpEdited = path.join(tmpRoot, "tp-edited.jsonl");
    writeTranscript(tpEdited, [
      { step_index: 0, type: "USER_INPUT", content: "Implement feature" },
      { step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "edit_file", args: { Path: "src/a.js" } }] },
      { step_index: 2, type: "PLANNER_RESPONSE", content: "Done editing.\n[HUB_SUMMARY: Implemented feature]" }
    ]);
    const stopNotIdle = runHook(
      {
        hookEventName: "Stop",
        conversationId: thQ.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: false,
        transcriptPath: tpEdited
      },
      qGlobal
    );
    assert.deepEqual(stopNotIdle, {}, "fullyIdle=false must skip Quality Gate");
    assert.equal(getThreadById(qProj, thQ.id).status, "working");

    // 2d. Failing Quality Gate -> retry 1/2 returns decision="continue" with stderr fed back
    clearQueue(qGlobal);
    const stopFail1 = runHook(
      {
        hookEventName: "Stop",
        conversationId: thQ.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpEdited
      },
      qGlobal
    );
    assert.equal(stopFail1.decision, "continue", "Failing Quality Gate must return decision: continue");
    assert.match(stopFail1.reason, /QUALITY_GATE_ERR: missing pass\.flag/, "Stderr must be fed back in reason");
    assert.match(stopFail1.reason, /第 1\/2 次/);
    const afterF1 = getThreadById(qProj, thQ.id);
    assert.equal(afterF1.status, "working");
    assert.equal(afterF1.modeMeta.qualityGateRetries, 1);
    assert.equal(afterF1.modeMeta.qualityGatePassed, false);
    assert.equal(listPendingEventFiles(qGlobal).length, 0, "Must NOT wake coordinator during retry");

    // 2e. Failing retry 2/2 -> decision="continue"
    const stopFail2 = runHook(
      {
        hookEventName: "Stop",
        conversationId: thQ.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpEdited
      },
      qGlobal
    );
    assert.equal(stopFail2.decision, "continue");
    assert.match(stopFail2.reason, /第 2\/2 次/);
    assert.equal(getThreadById(qProj, thQ.id).modeMeta.qualityGateRetries, 2);

    // 2f. Retry cap reached (3rd failure after maxRetries=2) -> allows completion & wakes Coordinator with warning
    const stopCap = runHook(
      {
        hookEventName: "Stop",
        conversationId: thQ.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpEdited
      },
      qGlobal
    );
    assert.deepEqual(stopCap, {}, "Retry cap reached must allow clean stop");
    const afterCap = getThreadById(qProj, thQ.id);
    assert.equal(afterCap.status, "ready_for_review");
    assert.equal(afterCap.modeMeta.qualityGatePassed, false);
    assert.equal(afterCap.modeMeta.qualityGateCapReached, true);
    const capEvents = listPendingEventFiles(qGlobal).map((f) => readJsonSafe(f));
    assert.equal(capEvents.some((e) => e?.type === "wake_coordinator" && /重试上限/.test(e.message)), true);

    // 2g. Goal + Quality Gate integration: <!-- GOAL_COMPLETE --> emitted while gate fails -> STILL continues!
    //     Then pass.flag created -> allows completion, sets qualityGatePassed=true AND goal.completed=true!
    const thGoalQg = createThreadRecord(qProj, {
      conversationId: "conv-q-goal",
      title: "Goal+QG Worker",
      status: "working",
      workDir: qProj,
      modes: ["goal"],
      modeMeta: buildInitialModeMeta({ modes: ["goal"], goalMaxRounds: 4, resetGoal: true })
    });
    registerThreadConversation(qCfg.key, thGoalQg.id, thGoalQg.conversationId, thGoalQg.title, qGlobal);
    const tpGoalEdited = path.join(tmpRoot, "tp-goal-edited.jsonl");
    writeTranscript(tpGoalEdited, [
      { step_index: 0, type: "USER_INPUT", content: "Fix and verify" },
      { step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "write_file", args: { Path: "src/b.js" } }] },
      { step_index: 2, type: "PLANNER_RESPONSE", content: "All done!\n[HUB_SUMMARY: Fixed b.js]\n<!-- GOAL_COMPLETE -->" }
    ]);

    const goalBlockedByQg = runHook(
      {
        hookEventName: "Stop",
        conversationId: thGoalQg.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpGoalEdited
      },
      qGlobal
    );
    assert.equal(goalBlockedByQg.decision, "continue", "Quality Gate must still block even when <!-- GOAL_COMPLETE --> was emitted");
    assert.equal(getThreadById(qProj, thGoalQg.id).modeMeta.goal.active, true, "Goal must remain active when Quality Gate fails");

    // Now make the command pass!
    fs.writeFileSync(passFlag, "ok", "utf8");
    clearQueue(qGlobal);
    const goalPassQg = runHook(
      {
        hookEventName: "Stop",
        conversationId: thGoalQg.conversationId,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        transcriptPath: tpGoalEdited
      },
      qGlobal
    );
    assert.deepEqual(goalPassQg, {}, "Passing Quality Gate must allow completion");
    const afterPass = getThreadById(qProj, thGoalQg.id);
    assert.equal(afterPass.status, "ready_for_review");
    assert.equal(afterPass.modeMeta.qualityGatePassed, true, "Passing Quality Gate must set qualityGatePassed=true");
    assert.equal(afterPass.modeMeta.qualityGateLastExitCode, 0);
    assert.equal(afterPass.modeMeta.goal.completed, true, "Goal should mark completed once Quality Gate passes");

    console.log("PASS [2/7]: Feature #2 Stop Hook Quality Gate retries, cap, passing, skip rules & /goal integration");
  }

  // =========================================================================
  // 3. Feature #3: Real Temp Git Repo Worktree Lifecycle
  // =========================================================================
  {
    const nonGitDir = path.join(tmpRoot, "not-a-git-repo");
    fs.mkdirSync(nonGitDir, { recursive: true });
    assert.equal(isGitRepo(nonGitDir, { bypassCache: true }), false);
    assert.throws(() => createThreadWorktree(nonGitDir, { threadId: "th_x", title: "X" }), /Git 仓库/);

    const repoDir = path.join(tmpRoot, "wt-repo");
    fs.mkdirSync(repoDir, { recursive: true });
    runGit(repoDir, ["init"]);
    runGit(repoDir, ["config", "user.email", "qa@example.invalid"]);
    runGit(repoDir, ["config", "user.name", "QA Verifier"]);
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Base Repo\nLine 1\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "shared.txt"), "base-content\n", "utf8");
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "initial commit"]);

    assert.equal(isGitRepo(repoDir, { bypassCache: true }), true);

    // 3a. Create worktree
    const wt = createThreadWorktree(repoDir, { threadId: "th_wt001", title: "Add Feature Alpha" });
    assert.ok(fs.existsSync(wt.worktreePath), "Worktree directory must exist");
    assert.match(wt.branch, /^hub\//);
    assert.equal(fs.existsSync(path.join(wt.worktreePath, "README.md")), true);

    // 3b. Edit file + add untracked file in worktree -> inspect status & diff
    fs.writeFileSync(path.join(wt.worktreePath, "README.md"), "# Base Repo\nLine 1\nLine 2 from worktree\n", "utf8");
    fs.writeFileSync(path.join(wt.worktreePath, "feature.txt"), "hello worktree\n", "utf8");
    const dirtySt = getWorktreeStatusAndDiff(repoDir, wt.worktreePath, wt.branch);
    assert.equal(dirtySt.exists, true);
    assert.equal(dirtySt.clean, false);
    assert.equal(dirtySt.dirtyCount, 2);
    assert.match(dirtySt.diff, /Line 2 from worktree/);
    assert.match(dirtySt.diff, /feature\.txt/);

    // Merge must reject while worktree has uncommitted edits
    assert.throws(() => mergeThreadWorktree(repoDir, { worktreePath: wt.worktreePath, branch: wt.branch }), /未提交改动/);

    // 3c. Commit in worktree -> inspect committed diff -> merge into main repo
    runGit(wt.worktreePath, ["add", "."]);
    runGit(wt.worktreePath, ["commit", "-m", "feat: add alpha"]);
    const cleanSt = getWorktreeStatusAndDiff(repoDir, wt.worktreePath, wt.branch);
    assert.equal(cleanSt.clean, true);
    assert.equal(cleanSt.aheadCount, 1);
    assert.match(cleanSt.diff, /hello worktree/);

    const mergeRes = mergeThreadWorktree(repoDir, { worktreePath: wt.worktreePath, branch: wt.branch, removeAfter: false });
    assert.equal(mergeRes.merged, true);
    assert.equal(fs.readFileSync(path.join(repoDir, "feature.txt"), "utf8").trim(), "hello worktree");

    // 3d. Remove worktree + branch, and reject outside path
    assert.throws(
      () => removeThreadWorktree(repoDir, { worktreePath: nonGitDir, branch: "" }),
      /安全拦截/
    );
    const rmRes = removeThreadWorktree(repoDir, { worktreePath: wt.worktreePath, branch: wt.branch });
    assert.equal(rmRes.removed, true);
    assert.equal(fs.existsSync(wt.worktreePath), false, "Worktree directory must be removed");

    // 3e. Merge conflict rolls back cleanly via git merge --abort
    const wtConf = createThreadWorktree(repoDir, { threadId: "th_conf", title: "Conflict Test", branchName: "feat/conflict-test" });
    fs.writeFileSync(path.join(wtConf.worktreePath, "shared.txt"), "worktree-change\n", "utf8");
    runGit(wtConf.worktreePath, ["add", "shared.txt"]);
    runGit(wtConf.worktreePath, ["commit", "-m", "wt conflict"]);

    fs.writeFileSync(path.join(repoDir, "shared.txt"), "main-change\n", "utf8");
    runGit(repoDir, ["add", "shared.txt"]);
    runGit(repoDir, ["commit", "-m", "main conflict"]);

    assert.throws(
      () => mergeThreadWorktree(repoDir, { worktreePath: wtConf.worktreePath, branch: wtConf.branch }),
      /发生冲突/
    );
    assert.equal(fs.readFileSync(path.join(repoDir, "shared.txt"), "utf8").trim(), "main-change", "Main repo must remain clean after aborted merge");
    removeThreadWorktree(repoDir, { worktreePath: wtConf.worktreePath, branch: wtConf.branch });

    console.log("PASS [3/7]: Feature #3 Real Git Worktree create, diff, dirty guard, merge, conflict auto-abort & remove");
  }

  // =========================================================================
  // 4. Feature #4: workflow Mode Extraction, Protocol Injection & Completions
  // =========================================================================
  {
    const wGlobal = path.join(tmpRoot, "w4-global");
    const wProj = path.join(tmpRoot, "w4-proj");
    fs.mkdirSync(wProj, { recursive: true });
    const { config: wCfg } = initProject({ name: "Workflow Mode Proj", defaultDir: wProj }, wGlobal);

    for (const token of ["/workflow", "/run-workflow", "/run_workflow"]) {
      const r = resolveThreadModesAndSkills({
        text: `${token} 批量审计全部模块`,
        projectDefaultDir: wProj
      });
      assert.deepEqual(r.modes, ["workflow"], `${token} must extract workflow mode`);
      assert.equal(r.cleanText, "批量审计全部模块");
    }

    const proto = buildThreadModesProtocolText({
      modes: ["workflow", "goal"],
      modeMeta: buildInitialModeMeta({ modes: ["workflow", "goal"], resetGoal: true })
    });
    assert.match(proto, /run_workflow/);
    assert.match(proto, /run-workflow[\\/]SKILL\.md/, "Workflow protocol must point to run-workflow/SKILL.md");

    // Verify SessionStart hook injects workflow protocol pointing to run-workflow/SKILL.md
    const thW = createThreadRecord(wProj, {
      conversationId: "conv-wf-1",
      title: "Workflow Audit",
      modes: ["workflow"],
      modeMeta: buildInitialModeMeta({ modes: ["workflow"] })
    });
    registerThreadConversation(wCfg.key, thW.id, thW.conversationId, thW.title, wGlobal);
    const ss = runHook({ hookEventName: "SessionStart", conversationId: thW.conversationId, workspacePaths: [wProj] }, wGlobal);
    const ssMsg = ss.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    assert.match(ssMsg, /run_workflow/);
    assert.match(ssMsg, /run-workflow[\\/]SKILL\.md/);

    // Verify composer completions expose /workflow
    const comp = getThreadComposerCompletions(wCfg);
    assert.equal(comp.slashCommands.some((c) => c.cmd === "/workflow"), true, "Composer completions must include /workflow");

    console.log("PASS [4/7]: Feature #4 workflow mode extraction, run-workflow/SKILL.md protocol injection & completions");
  }

  // =========================================================================
  // 5. Feature #5: Rich File Preview (image, svg, html, markdown, text, binary)
  // =========================================================================
  {
    const pProjDir = path.join(tmpRoot, "p5-proj");
    fs.mkdirSync(pProjDir, { recursive: true });
    const projObj = {
      key: "p5",
      name: "Preview Proj",
      defaultDir: pProjDir,
      linkedDirs: [{ path: pProjDir, label: "p5", isDefault: true }]
    };

    // Valid 1x1 PNG
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const pngPath = path.join(pProjDir, "pixel.png");
    fs.writeFileSync(pngPath, Buffer.from(pngBase64, "base64"));
    const pngPrev = readProjectTextPreview(projObj, pngPath);
    assert.equal(pngPrev.kind, "image");
    assert.equal(pngPrev.mimeType, "image/png");
    assert.equal(pngPrev.dataUrl, `data:image/png;base64,${pngBase64}`);
    assert.equal(pngPrev.binary, true, "Raster PNG should keep binary=true for text-mount safety");

    // SVG image (both dataUrl and utf8 source content)
    const svgPath = path.join(pProjDir, "icon.svg");
    fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>', "utf8");
    const svgPrev = readProjectTextPreview(projObj, svgPath);
    assert.equal(svgPrev.kind, "image");
    assert.equal(svgPrev.mimeType, "image/svg+xml");
    assert.ok(svgPrev.dataUrl.startsWith("data:image/svg+xml;base64,"));
    assert.equal(svgPrev.binary, false);
    assert.match(svgPrev.content, /<svg/);

    // HTML
    const htmlPath = path.join(pProjDir, "report.html");
    fs.writeFileSync(htmlPath, "<!doctype html><html><body><h1>Hi</h1></body></html>", "utf8");
    const htmlPrev = readProjectTextPreview(projObj, htmlPath);
    assert.equal(htmlPrev.kind, "html");
    assert.equal(htmlPrev.mimeType, "text/html");
    assert.match(htmlPrev.content, /<h1>Hi<\/h1>/);

    // Markdown
    const mdPath = path.join(pProjDir, "NOTES.md");
    fs.writeFileSync(mdPath, "# Notes\n- **Bold** item\n", "utf8");
    const mdPrev = readProjectTextPreview(projObj, mdPath);
    assert.equal(mdPrev.kind, "markdown");
    assert.equal(mdPrev.mimeType, "text/markdown");
    assert.match(mdPrev.content, /\*\*Bold\*\*/);

    // Text
    const txtPath = path.join(pProjDir, "index.mjs");
    fs.writeFileSync(txtPath, "export const x = 42;\n", "utf8");
    const txtPrev = readProjectTextPreview(projObj, txtPath);
    assert.equal(txtPrev.kind, "text");
    assert.equal(txtPrev.mimeType, "text/plain");
    assert.equal(txtPrev.content, "export const x = 42;\n");

    // Binary
    const binPath = path.join(pProjDir, "blob.bin");
    fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02, 0xff]));
    const binPrev = readProjectTextPreview(projObj, binPath);
    assert.equal(binPrev.kind, "binary");
    assert.equal(binPrev.binary, true);

    console.log("PASS [5/7]: Feature #5 Rich preview (PNG/SVG image dataUrl, HTML, Markdown, Text & Binary)");
  }

  // =========================================================================
  // 6. Feature #6: Project Customizations (Rules & Skills + Traversal Guards)
  //    + PreInvocation metadata.user_markdown Pills & Coordinator 1.6.0-v6 Anti-Schedule
  // =========================================================================
  {
    const cGlobal = path.join(tmpRoot, "c6-global");
    const cProjDir = path.join(tmpRoot, "c6-proj");
    fs.mkdirSync(cProjDir, { recursive: true });
    const { config: cCfg } = initProject({ name: "Customizations Proj", defaultDir: cProjDir }, cGlobal);
    bindCoordinator(cCfg.key, "conv-c6-coord", null, cGlobal);

    // Create rule & skill via API
    const savedAgents = saveProjectCustomization(cCfg, {
      kind: "rule",
      name: "AGENTS.md",
      content: "# Project Agents Rule\nAlways run tests.\n"
    });
    assert.equal(savedAgents.relPath, "AGENTS.md");

    const savedRule = saveProjectCustomization(cCfg, {
      kind: "rule",
      name: "code-style",
      content: "# Code Style\nUse ESM.\n"
    });
    assert.equal(savedRule.relPath, ".agents/rules/code-style.md");

    const savedSkill = saveProjectCustomization(cCfg, {
      kind: "skill",
      name: "perf-audit",
      content: "---\nname: perf-audit\ndescription: Benchmark hot paths cleanly\n---\n# Perf Audit\n"
    });
    assert.equal(savedSkill.relPath, ".agents/skills/perf-audit/SKILL.md");

    const listed = listProjectCustomizations(cCfg);
    assert.equal(listed.rules.length, 2);
    assert.equal(listed.skills.length, 1);
    assert.equal(listed.skills[0].name, "perf-audit");
    assert.equal(listed.skills[0].description, "Benchmark hot paths cleanly");

    const readBack = readProjectCustomization(cCfg, savedRule.path);
    assert.equal(readBack.content, "# Code Style\nUse ESM.\n");
    assert.equal(readBack.kind, "rule");

    // Path traversal & out-of-jail rejections!
    const outsideSecret = path.join(tmpRoot, "outside-c6.md");
    fs.writeFileSync(outsideSecret, "TOP SECRET", "utf8");
    for (const badPath of [
      "../outside-c6.md",
      ".agents/rules/../../outside-c6.md",
      outsideSecret,
      path.join(cProjDir, "package.json"),
      path.join(cProjDir, "src", "evil.js"),
      path.join(cProjDir, ".agents", "rules", "bad.exe")
    ]) {
      assert.throws(() => readProjectCustomization(cCfg, badPath), /安全拦截|Invalid/, `read must reject ${badPath}`);
      assert.throws(
        () => saveProjectCustomization(cCfg, { filePath: badPath, content: "pwned" }),
        /安全拦截|Invalid/,
        `save must reject ${badPath}`
      );
    }
    assert.throws(
      () => saveProjectCustomization(cCfg, { kind: "rule", name: "../escape", content: "x" }),
      /路径分隔符|\.\./,
      "name traversal must be rejected"
    );

    // Symlink inside .agents/rules/ pointing outside project must be rejected!
    const symRuleDir = path.join(cProjDir, ".agents", "rules", "sym-escape");
    let symRuleOk = false;
    try {
      fs.symlinkSync(tmpRoot, symRuleDir, process.platform === "win32" ? "junction" : "dir");
      symRuleOk = true;
    } catch {}
    if (symRuleOk) {
      assert.throws(
        () => readProjectCustomization(cCfg, path.join(symRuleDir, "outside-c6.md")),
        /安全拦截/,
        "Symlink escape inside .agents/rules must be rejected"
      );
    }

    // PreInvocation metadata.user_markdown + Coordinator 1.6.0-v6 anti-15-min-schedule rule!
    const coordPre = runHook(
      { hookEventName: "PreInvocation", conversationId: "conv-c6-coord", workspacePaths: [cProjDir] },
      cGlobal
    );
    const coordStep = coordPre.injectSteps?.[0]?.systemMessage;
    assert.ok(coordStep, "Coordinator PreInvocation must inject 1.6.0-v6 protocol");
    assert.match(coordStep.systemMessage, /1\.6\.0-v6/);
    assert.match(coordStep.systemMessage, /严禁擅自设定时汇报|5\/15\/30 分钟/);
    assert.match(coordStep.systemMessage, /schedule/);
    assert.ok(coordStep.metadata?.user_markdown, "Coordinator hot-upgrade must attach metadata.user_markdown");
    assert.match(coordStep.metadata.user_markdown, /1\.6\.0-v6/);

    // Check SKILL.md also explicitly forbids unsolicited 5/15/30-min schedule timers
    const skillMd = fs.readFileSync(path.resolve("skills/project-coordinator/SKILL.md"), "utf8");
    assert.match(skillMd, /NEVER call Antigravity's native `schedule` tool/i);
    assert.match(skillMd, /5\/15\/30-minute/);

    // Memory hot-sync emits metadata.user_markdown
    writeMemory(cProjDir, { target: "index", content: "# Updated Index\n- Decision A\n" });
    const memHotSync = runHook(
      { hookEventName: "PreInvocation", conversationId: "conv-c6-coord", workspacePaths: [cProjDir] },
      cGlobal
    );
    const memStep = memHotSync.injectSteps?.[0]?.systemMessage;
    assert.ok(memStep?.metadata?.user_markdown, "Memory hot-sync must attach metadata.user_markdown");
    assert.match(memStep.metadata.user_markdown, /MEMORY\.md/);

    // Active Goal round emits 0-token user_markdown pill (systemMessage === "")
    const thPill = createThreadRecord(cProjDir, {
      conversationId: "conv-c6-pill",
      title: "Goal Pill Thread",
      status: "working",
      modes: ["goal"],
      modeMeta: buildInitialModeMeta({ modes: ["goal"], goalMaxRounds: 4, resetGoal: true })
    });
    registerThreadConversation(cCfg.key, thPill.id, thPill.conversationId, thPill.title, cGlobal);
    // SessionStart consumes initial context + mode protocol
    runHook({ hookEventName: "SessionStart", conversationId: thPill.conversationId, workspacePaths: [cProjDir] }, cGlobal);
    // Simulate Goal round 1 active
    updateThreadRecord(cProjDir, thPill.id, {
      modeMeta: { ...thPill.modeMeta, goal: { ...thPill.modeMeta.goal, active: true, count: 1, maxRounds: 4 } }
    });
    const pillPre = runHook(
      { hookEventName: "PreInvocation", conversationId: thPill.conversationId, workspacePaths: [cProjDir] },
      cGlobal
    );
    const pillStep = pillPre.injectSteps?.[0]?.systemMessage;
    assert.ok(pillStep, "Active Goal round >0 must emit a status pill step");
    assert.equal(pillStep.systemMessage, "", "Active Goal round pill must be 0-token (empty systemMessage)");
    assert.match(pillStep.metadata?.user_markdown || "", /Goal 闭环审校中.*1\/4/);
    // Second PreInvocation in same round must not re-emit duplicate pill
    const pillPre2 = runHook(
      { hookEventName: "PreInvocation", conversationId: thPill.conversationId, workspacePaths: [cProjDir] },
      cGlobal
    );
    assert.deepEqual(pillPre2, {}, "Same Goal round must not emit duplicate pill");

    console.log("PASS [6/7]: Feature #6 Rules/Skills API, traversal guards, metadata.user_markdown pills & 1.6.0-v6 anti-schedule");
  }

  // =========================================================================
  // 7. MCP E2E: open_project_hub deep-link, Rich Preview, Customizations,
  //    Worktree tools & Fast ifNoneMatch Benchmark (against src/server/index.mjs)
  // =========================================================================
  {
    const mcpData = path.join(tmpRoot, "mcp-v16-data");
    const mcpRepo = path.join(tmpRoot, "mcp-v16-repo");
    fs.mkdirSync(mcpRepo, { recursive: true });
    runGit(mcpRepo, ["init"]);
    runGit(mcpRepo, ["config", "user.email", "qa@example.invalid"]);
    runGit(mcpRepo, ["config", "user.name", "QA Verifier"]);
    fs.writeFileSync(path.join(mcpRepo, "index.html"), "<h1>Live Preview</h1>", "utf8");
    runGit(mcpRepo, ["add", "."]);
    runGit(mcpRepo, ["commit", "-m", "init"]);

    const cleanEnv = { ...process.env };
    delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;
    const serverEntry = fs.existsSync(path.resolve("dist/server.mjs"))
      ? path.resolve("dist/server.mjs")
      : path.resolve("src/server/index.mjs");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry, `--data-dir=${mcpData}`],
      env: cleanEnv
    });
    const mcp = new Client({ name: "v16-features-client", version: "1.6.0" });
    await mcp.connect(transport);
    try {
      const { tools } = await mcp.listTools();
      assert.equal(tools.length, 71, `Expected 71 tools, got ${tools.length}`);

      const initR = (
        await mcp.callTool({ name: "app_init_project", arguments: { name: "V16 MCP Repo", defaultDir: mcpRepo } })
      ).structuredContent;
      const pKey = initR.projectKey;

      // Save & read customization via MCP tools
      const saveCust = (
        await mcp.callTool({
          name: "app_save_customization",
          arguments: { projectKey: pKey, kind: "rule", name: "qa-rule", content: "# QA Rule\nZero regressions.\n" }
        })
      ).structuredContent;
      assert.equal(saveCust.ok, true);
      assert.equal(saveCust.item.relPath, ".agents/rules/qa-rule.md");

      const readCust = (
        await mcp.callTool({
          name: "app_read_customization",
          arguments: { projectKey: pKey, filePath: saveCust.item.path }
        })
      ).structuredContent;
      assert.equal(readCust.ok, true);
      assert.match(readCust.content, /Zero regressions/);

      // Traversal via MCP must return isError=true
      const badCust = await mcp.callTool({
        name: "app_read_customization",
        arguments: { projectKey: pKey, filePath: "../outside-c6.md" }
      });
      assert.equal(Boolean(badCust.isError), true, "MCP app_read_customization must reject traversal");

      // Rich preview via MCP
      const htmlPrev = (
        await mcp.callTool({
          name: "app_read_file_preview",
          arguments: { projectKey: pKey, filePath: path.join(mcpRepo, "index.html") }
        })
      ).structuredContent;
      assert.equal(htmlPrev.kind, "html");
      assert.match(htmlPrev.content, /<h1>Live Preview<\/h1>/);

      // Update guardrails & qualityGate via app_update_project
      const updG = (
        await mcp.callTool({
          name: "app_update_project",
          arguments: {
            projectKey: pKey,
            patch: {
              guardrails: { enforceScopeLock: true, confirmDangerousCommands: true, blockedPaths: [".env"] },
              qualityGate: { enabled: true, command: "npm test", timeoutSec: 45, maxRetries: 3 }
            }
          }
        })
      ).structuredContent;
      assert.equal(updG.snapshot.activeProject.config.guardrails.confirmDangerousCommands, true);
      assert.equal(updG.snapshot.activeProject.config.qualityGate.enabled, true);
      assert.equal(updG.snapshot.activeProject.isGitRepo, true);

      // Create worktree + register thread -> test app_worktree_action (status/diff/merge/remove)
      const wt = createThreadWorktree(mcpRepo, { threadId: "th_mcpwt", title: "MCP WT" });
      fs.writeFileSync(path.join(wt.worktreePath, "mcp-wt.txt"), "from mcp wt\n", "utf8");
      runGit(wt.worktreePath, ["add", "mcp-wt.txt"]);
      runGit(wt.worktreePath, ["commit", "-m", "mcp wt commit"]);
      const wtThread = createThreadRecord(mcpRepo, {
        conversationId: "conv-mcp-wt-1",
        title: "MCP WT Thread",
        workDir: wt.worktreePath,
        worktreeBranch: wt.branch,
        status: "ready_for_review"
      });

      const wtDiff = (
        await mcp.callTool({
          name: "app_worktree_action",
          arguments: { projectKey: pKey, threadId: wtThread.id, action: "diff" }
        })
      ).structuredContent;
      assert.equal(wtDiff.ok, true);
      assert.equal(wtDiff.aheadCount, 1);
      assert.match(wtDiff.diff, /from mcp wt/);

      // Main repo currently has untracked .agents/rules/qa-rule.md -> merge must safely reject dirty main repo!
      const wtDirtyMain = await mcp.callTool({
        name: "hub_worktree_action",
        arguments: { projectKey: pKey, threadId: wtThread.id, action: "merge", removeAfter: true }
      });
      assert.equal(Boolean(wtDirtyMain.isError), true, "Merge must block when main repo has uncommitted files");

      // Commit the rule file so main repo is clean, then merge succeeds!
      runGit(mcpRepo, ["add", ".agents"]);
      runGit(mcpRepo, ["commit", "-m", "chore: add qa rule"]);

      const wtMergeRaw = await mcp.callTool({
        name: "hub_worktree_action",
        arguments: { projectKey: pKey, threadId: wtThread.id, action: "merge", removeAfter: true }
      });
      assert.equal(Boolean(wtMergeRaw.isError), false, `hub_worktree_action merge failed: ${wtMergeRaw.content?.[0]?.text}`);
      const wtMergeText = wtMergeRaw.content?.[0]?.text || "";
      assert.match(wtMergeText, /"merged":\s*true/);
      assert.match(wtMergeText, /"removed":\s*true/);
      assert.equal(fs.readFileSync(path.join(mcpRepo, "mcp-wt.txt"), "utf8").trim(), "from mcp wt");

      // Also verify app_worktree_action("remove") structuredContent + snapshot return
      const wt2 = createThreadWorktree(mcpRepo, { threadId: "th_mcpwt2", title: "MCP WT 2" });
      const wtThread2 = createThreadRecord(mcpRepo, {
        conversationId: "conv-mcp-wt-2",
        title: "MCP WT Thread 2",
        workDir: wt2.worktreePath,
        worktreeBranch: wt2.branch,
        status: "idle"
      });
      const wtRm = (
        await mcp.callTool({
          name: "app_worktree_action",
          arguments: { projectKey: pKey, threadId: wtThread2.id, action: "remove" }
        })
      ).structuredContent;
      assert.equal(wtRm.ok, true);
      assert.equal(wtRm.removed, true);
      assert.ok(wtRm.snapshot, "app_worktree_action remove must return fresh snapshot");
      assert.equal(fs.existsSync(wt2.worktreePath), false);

      // open_project_hub deep-link returns requestedThreadId & requestedDashboardId
      const openR = (
        await mcp.callTool({
          name: "open_project_hub",
          arguments: { projectKey: pKey, threadId: wtThread.id, dashboardId: "overview" }
        })
      ).structuredContent;
      assert.equal(openR.requestedThreadId, wtThread.id);
      assert.equal(openR.requestedDashboardId, "overview");

      // Fast app_snapshot ifNoneMatch benchmark
      const snapFull = (
        await mcp.callTool({ name: "app_snapshot", arguments: { projectKey: pKey } })
      ).structuredContent;
      assert.ok(snapFull.snapshotRev);
      assert.equal(snapFull.activeProject.customizations.rules.length, 1);

      // Warm 1 call, then time 10 consecutive ifNoneMatch calls
      const warm = (
        await mcp.callTool({ name: "app_snapshot", arguments: { projectKey: pKey, ifNoneMatch: snapFull.snapshotRev } })
      ).structuredContent;
      assert.equal(warm.unchanged, true);
      assert.equal(warm.snapshotRev, snapFull.snapshotRev);

      const N = 10;
      const t0 = performance.now();
      for (let i = 0; i < N; i++) {
        const r = (
          await mcp.callTool({ name: "app_snapshot", arguments: { projectKey: pKey, ifNoneMatch: snapFull.snapshotRev } })
        ).structuredContent;
        assert.equal(r.unchanged, true);
      }
      const avgMs = (performance.now() - t0) / N;
      assert.ok(avgMs < 50, `Expected fast ifNoneMatch poll (<50ms over stdio), got ${avgMs.toFixed(2)}ms`);

      console.log(`PASS [7/7]: MCP v1.6 E2E (71 tools, deep-link, rich preview, customizations, worktree & fast ifNoneMatch avg=${avgMs.toFixed(2)}ms)`);
    } finally {
      await mcp.close();
    }
  }

  console.log("\n============================================================");
  console.log("ALL 7/7 v1.6 FEATURE TEST GROUPS PASSED!");
  console.log("============================================================");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
