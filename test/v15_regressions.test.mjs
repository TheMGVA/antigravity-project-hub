import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  isPathWithin,
  normalizePathWin,
  readJsonSafe,
  readJsonStrict,
  slugifyKey,
  withFileLockSync,
  writeJsonAtomic
} from "../src/core/paths.mjs";
import {
  bindCoordinator,
  findProjectByDir,
  getProject,
  initProject,
  registerThreadConversation,
  updateProjectSettings
} from "../src/core/registry.mjs";
import {
  claimRoutineSlot,
  createThreadRecord,
  getThreadById,
  listThreads,
  markRoutineRan,
  updateThreadRecord,
  upsertRoutine
} from "../src/core/db.mjs";
import { matchesCron, validateCron } from "../src/core/cron.mjs";
import {
  getDashboard,
  setDashboardPinned,
  toggleDashboardCheck,
  upsertDashboard
} from "../src/core/dashboards.mjs";
import {
  isPathAllowedInProject,
  listLibraryArtifacts,
  readProjectTextPreview,
  registerArtifact
} from "../src/core/library.mjs";
import { getThreadComposerCompletions, stageThreadAttachment } from "../src/core/composer.mjs";
import { getMemoryStatus, readMemory, writeMemory } from "../src/core/memory.mjs";
import { computeMemoryDelta } from "../src/core/diff.mjs";
import { readThreadTranscript } from "../src/core/transcript.mjs";
import { computeProjectUsageSummary } from "../src/core/usage.mjs";
import { listAllProjectNativeConversations, syncExistingProjectConversations } from "../src/core/upgrade.mjs";
import { readPersistedUpdateStatus } from "../src/core/updater.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-v15-reg-"));
const globalDir = path.join(tmpRoot, "global");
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

try {
  // =========================================================================
  // 1. Paths: BOM stripping, strict JSON read, root normalization, slugifyKey
  // =========================================================================
  {
    const bomFile = path.join(tmpRoot, "overlay-prefs.json");
    fs.writeFileSync(bomFile, "\uFEFF" + JSON.stringify({ visible: false, muted: true }), "utf8");
    const parsed = readJsonSafe(bomFile, null);
    assert.deepEqual(parsed, { visible: false, muted: true }, "readJsonSafe must strip UTF-8 BOM from PS 5.1 JSON");
    assert.deepEqual(readJsonStrict(bomFile, null), { visible: false, muted: true });

    const corruptFile = path.join(tmpRoot, "corrupt.json");
    fs.writeFileSync(corruptFile, "{bad json", "utf8");
    assert.throws(() => readJsonStrict(corruptFile, {}), /SyntaxError|JSON|Unexpected/i, "readJsonStrict must throw on corrupt file");

    if (process.platform === "win32") {
      assert.equal(normalizePathWin("C:\\"), "c:/");
      assert.equal(isPathWithin("C:\\foo\\bar", "C:\\"), true);
    } else {
      assert.equal(normalizePathWin("/"), "/");
      assert.equal(isPathWithin("/var/log", "/"), true);
    }

    const emojiSlug1 = slugifyKey("🚀");
    const emojiSlug2 = slugifyKey("🚀");
    assert.equal(emojiSlug1, emojiSlug2, "slugifyKey must be deterministic for emoji-only inputs");

    let lockRan = false;
    withFileLockSync(path.join(tmpRoot, "test.lock"), () => {
      lockRan = true;
    });
    assert.equal(lockRan, true);
    assert.equal(fs.existsSync(path.join(tmpRoot, "test.lock")), false, "Lock file must be cleaned up after release");
    console.log("PASS [1/11]: paths.mjs BOM strip, strict JSON, root normalization, deterministic slug & lock");
  }

  // =========================================================================
  // 2. Registry: nested dir longest-prefix, relocated initProject, coordinator
  //    downgrade guard, force-bind split-brain cleanup, linkedDirs normalization
  // =========================================================================
  {
    const parentDir = path.join(tmpRoot, "mono");
    const childDir = path.join(parentDir, "apps", "web");
    fs.mkdirSync(childDir, { recursive: true });

    const { config: parentCfg } = initProject({ name: "Mono Root", defaultDir: parentDir }, globalDir);
    const { config: childCfg } = initProject({ name: "Web Child", defaultDir: childDir }, globalDir);

    const matched = findProjectByDir(path.join(childDir, "src", "index.ts"), globalDir);
    assert.equal(matched?.key, childCfg.key, "findProjectByDir must pick longest matching prefix (child over parent)");

    // Coordinator downgrade guard
    bindCoordinator(parentCfg.key, "conv-coord-parent", "ag-parent", globalDir);
    assert.throws(
      () => registerThreadConversation(parentCfg.key, "th_bad", "conv-coord-parent", "Bad", globalDir),
      /协调者|coordinator/i,
      "registerThreadConversation must reject downgrading Coordinator to thread"
    );

    // Force-bind must strip stolen coordinator & native projectId from previous owner
    bindCoordinator(childCfg.key, "conv-coord-parent", "ag-parent", globalDir, { force: true });
    const oldParent = getProject(parentCfg.key, globalDir);
    const newChild = getProject(childCfg.key, globalDir);
    assert.equal(oldParent.coordinatorConversationId, null, "Force-bind must clear previous owner coordinatorConversationId");
    assert.equal(oldParent.antigravityProjectId, null, "Force-bind must clear previous owner antigravityProjectId");
    assert.equal(newChild.coordinatorConversationId, "conv-coord-parent");

    // Relocated project folder updates defaultDir instead of keeping stale path
    const relocatedDir = path.join(tmpRoot, "relocated-proj");
    fs.mkdirSync(path.join(relocatedDir, ".project-hub"), { recursive: true });
    writeJsonAtomic(path.join(relocatedDir, ".project-hub", "project.json"), {
      key: "reloc-demo",
      name: "Reloc Demo",
      defaultDir: path.join(tmpRoot, "old-nonexistent-path"),
      linkedDirs: [{ path: path.join(tmpRoot, "old-nonexistent-path"), label: "old", isDefault: true }]
    });
    const { config: relocCfg } = initProject({ name: "Reloc Demo", defaultDir: relocatedDir }, globalDir);
    assert.equal(normalizePathWin(relocCfg.defaultDir), normalizePathWin(relocatedDir));
    assert.equal(
      relocCfg.linkedDirs.some((d) => normalizePathWin(d.path) === normalizePathWin(relocatedDir) && d.isDefault),
      true,
      "Relocated initProject must update default linkedDir"
    );

    // updateProjectSettings normalizes string linkedDirs & preserves array type on allowlist
    const extraDir = path.join(tmpRoot, "extra-linked");
    fs.mkdirSync(extraDir, { recursive: true });
    const updatedCfg = updateProjectSettings(
      relocCfg.key,
      { linkedDirs: [extraDir], crossProjectReadAllowlist: [parentCfg.key] },
      globalDir
    );
    assert.equal(
      updatedCfg.linkedDirs.every((d) => d && typeof d.path === "string"),
      true,
      "updateProjectSettings must normalize string linkedDirs to objects"
    );
    assert.equal(
      updatedCfg.linkedDirs.some((d) => normalizePathWin(d.path) === normalizePathWin(relocatedDir)),
      true,
      "updateProjectSettings must keep defaultDir in linkedDirs"
    );
    console.log("PASS [2/11]: registry.mjs nested longest-prefix, coordinator guards, force-bind & relocation");
  }

  // =========================================================================
  // 3. DB: partial updateThreadRecord, no updated_at bump on unread/pinned,
  //    pinned sort order, title rename, atomic claimRoutineSlot & last_slot keep
  // =========================================================================
  {
    const dbProj = path.join(tmpRoot, "db-proj");
    fs.mkdirSync(dbProj, { recursive: true });
    const t1 = createThreadRecord(dbProj, { conversationId: "conv-db-1", title: "Older Thread", unread: true });
    await new Promise((r) => setTimeout(r, 25));
    const t2 = createThreadRecord(dbProj, { conversationId: "conv-db-2", title: "Newer Thread", unread: false });

    const beforeUpdatedAt = t1.updatedAt;
    await new Promise((r) => setTimeout(r, 25));
    const t1Read = updateThreadRecord(dbProj, t1.id, { unread: false });
    assert.equal(t1Read.unread, false);
    assert.equal(t1Read.updatedAt, beforeUpdatedAt, "Clearing unread=false must NOT bump updated_at");

    // Pin older thread -> must sort FIRST without bumping updated_at
    const t1Pinned = updateThreadRecord(dbProj, t1.id, { pinned: true });
    assert.equal(t1Pinned.pinned, true);
    assert.equal(t1Pinned.updatedAt, beforeUpdatedAt, "Pinning thread must NOT bump updated_at");
    const sorted = listThreads(dbProj, { includeResolved: true });
    assert.equal(sorted[0].id, t1.id, "Pinned thread must sort ahead of newer unpinned thread");

    // Title rename preserves other columns
    const t1Renamed = updateThreadRecord(dbProj, t1.id, { title: "Renamed Older Thread" });
    assert.equal(t1Renamed.title, "Renamed Older Thread");
    assert.equal(t1Renamed.pinned, true);

    // Atomic routine slot claim + empty slotKey preserves last_slot
    const rt = upsertRoutine(dbProj, {
      name: "Slot Test",
      cron: "0 9 * * *",
      target: "coordinator",
      model: "inherit",
      prompt: "Ping"
    });
    assert.equal(claimRoutineSlot(dbProj, rt.id, "2026-12-07T09:00"), true, "First claim for slot must succeed");
    assert.equal(claimRoutineSlot(dbProj, rt.id, "2026-12-07T09:00"), false, "Duplicate claim for same slot must return false");
    const afterManual = markRoutineRan(dbProj, rt.id, "");
    assert.equal(afterManual.lastSlot, "2026-12-07T09:00", "Manual run with empty slotKey must preserve existing last_slot");
    console.log("PASS [3/11]: db.mjs partial updates, pinned sorting, no updated_at jump & atomic routine slots");
  }

  // =========================================================================
  // 4. Cron: strict validation & Vixie */1 DOM/DOW wildcard semantics
  // =========================================================================
  {
    for (const bad of ["-5 * * * *", "0- * * * *", "/5 * * * *", "*/5/2 * * * *", "1-5-99 * * * *", "0x10 * * * *"]) {
      assert.equal(validateCron(bad).valid, false, `Malformed cron "${bad}" must be rejected`);
    }
    // 2026-12-07 is Monday (dow=1), 2026-12-08 is Tuesday (dow=2)
    const mon9 = new Date(2026, 11, 7, 9, 0, 0);
    const tue9 = new Date(2026, 11, 8, 9, 0, 0);
    assert.equal(matchesCron("0 9 */1 * 1", mon9), true, "0 9 */1 * 1 must match Monday");
    assert.equal(matchesCron("0 9 */1 * 1", tue9), false, "0 9 */1 * 1 must NOT match Tuesday (Vixie DOM wildcard)");
    console.log("PASS [4/11]: cron.mjs strict parser & Vixie */n wildcard semantics");
  }

  // =========================================================================
  // 5. Dashboards: .json strip, deterministic emoji ID, duplicate cardId guard
  // =========================================================================
  {
    const dashProj = path.join(tmpRoot, "dash-proj");
    fs.mkdirSync(dashProj, { recursive: true });
    upsertDashboard(dashProj, "overview.json", {
      title: "Overview",
      sections: [
        {
          id: "s1",
          title: "S1",
          cards: [{ id: "dup-card", title: "First Card", checklist: [{ id: "c1", label: "Step 1", done: false }] }]
        },
        {
          id: "s2",
          title: "S2",
          cards: [{ id: "dup-card", title: "Wrong Second Card", checklist: [] }]
        }
      ]
    });
    const gotOverview = getDashboard(dashProj, "overview");
    assert.ok(gotOverview, "overview.json must normalize to overview");
    const chk = toggleDashboardCheck(dashProj, { dashboardId: "overview", cardId: "dup-card", checkId: "c1", done: true });
    assert.equal(chk.notifyText.includes("First Card"), true, "toggleDashboardCheck must break out and use matching card title");
    assert.equal(chk.notifyText.includes("Wrong Second Card"), false);

    const vBeforePin = chk.dashboard.version;
    const pinnedDash = setDashboardPinned(dashProj, "overview", false);
    assert.ok(pinnedDash.version > vBeforePin, "setDashboardPinned must bump dashboard version");

    upsertDashboard(dashProj, "🚀", { title: "Rocket Board" });
    assert.equal(getDashboard(dashProj, "🚀")?.title, "Rocket Board", "Emoji dashboard ID must be deterministic");
    console.log("PASS [5/11]: dashboards.mjs ID normalization, duplicate cardId guard & version bumps");
  }

  // =========================================================================
  // 6. Library & Composer: symlink traversal guard, artifact boundary + dedup,
  //    stageThreadAttachment MIME params / unique filenames / size cap, BFS walk
  // =========================================================================
  {
    const libProj = path.join(tmpRoot, "lib-proj");
    const outsideDir = path.join(tmpRoot, "outside-secret");
    fs.mkdirSync(libProj, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const secretFile = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(secretFile, "TOP_SECRET", "utf8");

    const projObj = { key: "lib-proj", name: "LibProj", defaultDir: libProj, linkedDirs: [{ path: libProj, label: "lib", isDefault: true }] };

    // Create symlink/junction inside libProj pointing to outsideDir
    const linkPath = path.join(libProj, "escape-link");
    let linkCreated = false;
    try {
      fs.symlinkSync(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");
      linkCreated = true;
    } catch {}
    if (linkCreated) {
      const escapedTarget = path.join(linkPath, "secret.txt");
      assert.equal(isPathAllowedInProject(projObj, escapedTarget), false, "Symlink/junction outside project root must be rejected");
      assert.throws(() => readProjectTextPreview(projObj, escapedTarget), /outside/i);
    }

    // registerArtifact: block outside copyToLibrary, disambiguate basename collision, preserve title
    assert.throws(
      () => registerArtifact(libProj, { title: "Steal", filePath: secretFile, copyToLibrary: true, project: projObj }),
      /outside/i,
      "registerArtifact(copyToLibrary=true) must block outside OS files"
    );

    const dir1 = path.join(libProj, "sub1");
    const dir2 = path.join(libProj, "sub2");
    fs.mkdirSync(dir1, { recursive: true });
    fs.mkdirSync(dir2, { recursive: true });
    const rep1 = path.join(dir1, "report.md");
    const rep2 = path.join(dir2, "report.md");
    fs.writeFileSync(rep1, "Report One", "utf8");
    fs.writeFileSync(rep2, "Report Two", "utf8");

    const a1 = registerArtifact(libProj, { title: "Custom Audit 1", filePath: rep1, copyToLibrary: true, project: projObj });
    const a2 = registerArtifact(libProj, { title: "Custom Audit 2", filePath: rep2, copyToLibrary: true, project: projObj });
    assert.notEqual(a1.path, a2.path, "Colliding basenames with copyToLibrary must disambiguate filename");
    assert.equal(fs.readFileSync(a1.path, "utf8"), "Report One", "First copied artifact must not be overwritten");
    assert.equal(fs.readFileSync(a2.path, "utf8"), "Report Two");
    const listed = listLibraryArtifacts(libProj);
    assert.equal(listed.some((x) => x.title === "Custom Audit 1"), true, "listLibraryArtifacts must preserve custom title");

    // stageThreadAttachment: MIME parameter data URI, canonical uploadsDir, unique filenames, oversized cap
    const st1 = stageThreadAttachment(libProj, {
      filename: "note.txt",
      base64Data: "data:text/plain;charset=utf-8;base64," + Buffer.from("Hello MIME!").toString("base64")
    });
    const st2 = stageThreadAttachment(libProj, {
      filename: "note.txt",
      base64Data: "data:text/plain;charset=utf-8;base64," + Buffer.from("Second MIME!").toString("base64")
    });
    assert.equal(fs.readFileSync(st1.path, "utf8"), "Hello MIME!", "MIME parameters in data URI must decode cleanly");
    assert.notEqual(st1.path, st2.path, "Rapid attachments with same name must not collide");
    assert.equal(normalizePathWin(st1.path).includes("/.project-hub/library/uploads/"), true, "Must use canonical paths.uploadsDir");
    assert.throws(
      () => stageThreadAttachment(libProj, { filename: "huge.bin", base64Data: "A".repeat(12 * 1024 * 1024) }),
      /上限|MB/,
      "Oversized base64 must be rejected"
    );

    // BFS walk: root file stays visible even if assets/ has 150 files
    const assetsDir = path.join(libProj, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    for (let i = 0; i < 140; i++) {
      fs.writeFileSync(path.join(assetsDir, `item-${String(i).padStart(3, "0")}.txt`), "x", "utf8");
    }
    fs.writeFileSync(path.join(libProj, "README.md"), "# Root README", "utf8");
    const comp = getThreadComposerCompletions(projObj);
    assert.equal(
      comp.mentions.some((m) => m.kind === "file" && m.label === "README.md"),
      true,
      "BFS walk must collect root README.md before exhausting budget inside assets/"
    );
    console.log("PASS [6/11]: library.mjs & composer.mjs security, dedup, MIME params & BFS walk");
  }

  // =========================================================================
  // 7. Memory & Diff: case-insensitive MEMORY.md, Windows reserved names,
  //    prefix/suffix diff on >500 lines & preserved leading context indent
  // =========================================================================
  {
    const memProj = path.join(tmpRoot, "mem-proj");
    fs.mkdirSync(memProj, { recursive: true });
    const wIdx = writeMemory(memProj, { target: "index", topicName: "memory.md", content: "# Index OK" });
    assert.equal(wIdx.target, "index");
    assert.equal(readMemory(memProj, "memory.md")?.content, "# Index OK");

    const wRes = writeMemory(memProj, { target: "topic", topicName: "CON", content: "# Reserved safe" });
    assert.equal(wRes.filename.toLowerCase().startsWith("topic-con"), true, "Windows reserved topic name must be safely prefixed");
    const ms = getMemoryStatus(memProj);
    assert.equal(ms.topics.some((t) => t.filename === wRes.filename && t.preview.includes("Reserved safe")), true);

    // 550-line file with 1-line edit at line 540 -> diff mode (NOT full) and keeps leading "  " indent
    const lines550 = Array.from({ length: 550 }, (_, i) => `  - Line ${i + 1}: steady state value`);
    const edited550 = [...lines550];
    edited550[540] = "  - Line 541: UPDATED_VALUE";
    const d = computeMemoryDelta(lines550.join("\n"), edited550.join("\n"));
    assert.equal(d.changed, true);
    assert.equal(d.mode, "diff", "550-line file with 1-line edit must use diff mode via prefix/suffix trim");
    assert.equal(d.text.includes("+   - Line 541: UPDATED_VALUE"), true);
    assert.equal(d.text.startsWith("..."), true, "Leading skipped lines should emit ... marker");
    console.log("PASS [7/11]: memory.mjs reserved names/case-insensitive & diff.mjs 550-line prefix/suffix diff");
  }

  // =========================================================================
  // 8. Hooks: hub_notify_user NOT hijacked, background thread/subagent never
  //    clobbers last-active-session.json, truncated transcript_full hydration
  // =========================================================================
  {
    const hooksJson = JSON.parse(fs.readFileSync(path.resolve("hooks.json"), "utf8"));
    const preMatcher = hooksJson["project-hub"].PreToolUse[0].matcher;
    assert.equal(new RegExp(preMatcher).test("notify_user"), true);
    assert.equal(new RegExp(preMatcher).test("hub_notify_user"), false, "hooks.json matcher must NOT match hub_notify_user");

    const hGlobal = path.join(tmpRoot, "hooks-global");
    const hProj = path.join(tmpRoot, "hooks-proj");
    const { config: hCfg } = initProject({ name: "Hooks Reg", defaultDir: hProj }, hGlobal);
    bindCoordinator(hCfg.key, "conv-h-coord", null, hGlobal);
    const hTh = createThreadRecord(hProj, { conversationId: "conv-h-th1", title: "Worker 1", status: "working" });
    registerThreadConversation(hCfg.key, hTh.id, "conv-h-th1", hTh.title, hGlobal);

    // Coordinator updates last-active-session.json
    runHook({ hookEventName: "SessionStart", conversationId: "conv-h-coord", workspacePaths: [hProj] }, hGlobal);
    assert.equal(readJsonSafe(path.join(hGlobal, "last-active-session.json"))?.conversationId, "conv-h-coord");

    // Background worker thread & subagent MUST NOT overwrite last-active-session.json
    runHook({ hookEventName: "PreInvocation", conversationId: "conv-h-th1", workspacePaths: [hProj] }, hGlobal);
    runHook(
      { hookEventName: "SessionStart", conversationId: "conv-h-sub", parentConversationId: "conv-h-coord", workspacePaths: [hProj] },
      hGlobal
    );
    assert.equal(
      readJsonSafe(path.join(hGlobal, "last-active-session.json"))?.conversationId,
      "conv-h-coord",
      "Worker threads & subagents must never clobber last-active-session.json"
    );

    // PreToolUse on hub_notify_user must NOT mark thread waiting_on_you
    const preHubNotify = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: "conv-h-th1",
        toolCall: { name: "project-hub_hub_notify_user", args: { title: "Done", body: "All green" } }
      },
      hGlobal
    );
    assert.equal(preHubNotify.decision, "allow");
    assert.equal(getThreadById(hProj, hTh.id).status, "working", "hub_notify_user must NOT hijack thread into waiting_on_you");

    // PreToolUse with stringified questions array works safely
    const preStrQ = runHook(
      {
        hookEventName: "PreToolUse",
        conversationId: "conv-h-th1",
        toolCall: {
          name: "ask_question",
          args: { questions: JSON.stringify([{ question: "Ship v1.5?", options: ["Yes"] }]) }
        }
      },
      hGlobal
    );
    assert.equal(preStrQ.decision, "allow");
    assert.equal(getThreadById(hProj, hTh.id).status, "waiting_on_you");

    // Stop hook hydrates truncated final reply from transcript_full.jsonl & handles bracketed [HUB_SUMMARY: Fixed [P0] bug]
    const tDir = path.join(tmpRoot, "tr-hydrate");
    fs.mkdirSync(tDir, { recursive: true });
    const compactPath = path.join(tDir, "transcript.jsonl");
    const fullPath = path.join(tDir, "transcript_full.jsonl");
    fs.writeFileSync(
      compactPath,
      [
        JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "Fix bug" }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          content: "TRUNCATED...",
          truncated_fields: ["content"]
        })
      ].join("\n") + "\n",
      "utf8"
    );
    fs.writeFileSync(
      fullPath,
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        content: "Done fixing.\n[HUB_SUMMARY: Fixed [P0] lock bug cleanly]"
      }) + "\n",
      "utf8"
    );
    runHook(
      {
        hookEventName: "Stop",
        conversationId: "conv-h-th1",
        terminationReason: "NO_TOOL_CALL",
        transcriptPath: compactPath,
        fullyIdle: true
      },
      hGlobal
    );
    const doneTh = getThreadById(hProj, hTh.id);
    assert.equal(doneTh.status, "ready_for_review");
    assert.equal(doneTh.statusSummary, "Fixed [P0] lock bug cleanly", "Must hydrate transcript_full.jsonl & preserve inner brackets");
    console.log("PASS [8/11]: hooks.json & handler.mjs matcher, session isolation, stringified questions & full hydration");
  }

  // =========================================================================
  // 9. Transcript & Usage: pendingAskQuestion clear, CHECKPOINT tokens,
  //    step_index collision guard, rootConversationId no double-attribution,
  //    chunked >450 SQLite IDs & additive usage fields
  // =========================================================================
  {
    const brain = path.join(tmpRoot, "brain-v15");
    const cid = "conv_v15_transcript";
    const logs = path.join(brain, cid, ".system_generated", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(
      path.join(logs, "transcript.jsonl"),
      [
        JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "Run check" }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          tool_calls: [{ name: "ask_user_question", args: { questions: [{ question: "Proceed?" }] } }]
        }),
        JSON.stringify({ step_index: 2, type: "TOOL_RESULT", content: "User selected Proceed" }),
        JSON.stringify({ step_index: 3, type: "CHECKPOINT", input_tokens: 500, cache_read_tokens: 100, output_tokens: 50 }),
        JSON.stringify({
          step_index: 4,
          type: "PLANNER_RESPONSE",
          input_tokens: 200,
          output_tokens: 40,
          content: "TRUNC...",
          truncated_fields: ["content"]
        })
      ].join("\n") + "\n",
      "utf8"
    );
    // Deliberately put a fake nested "step_index": 4 earlier on line for step 99 to ensure parsed obj.step_index is used!
    fs.writeFileSync(
      path.join(logs, "transcript_full.jsonl"),
      [
        JSON.stringify({ tool_args: { step_index: 4 }, step_index: 99, type: "PLANNER_RESPONSE", content: "WRONG_STEP_99" }),
        JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", content: "REAL_STEP_4_OK" })
      ].join("\n") + "\n",
      "utf8"
    );
    const tr = readThreadTranscript(cid, { brainRoot: brain });
    assert.equal(tr.pendingAskQuestion, null, "pendingAskQuestion must clear after TOOL_RESULT");
    assert.equal(tr.tokenUsage.inputTokens, 700, "Transcript tokenUsage must include CHECKPOINT tokens");
    assert.equal(tr.items.some((i) => i.kind === "assistant" && i.text === "REAL_STEP_4_OK"), true, "Must key fullMap by obj.step_index");

    // Usage: Coordinator -> Worker -> Subagent (rootConversationId=Coordinator) must NOT double-attribute subagent to Coordinator!
    const uProj = path.join(tmpRoot, "usage-proj");
    const uUmData = path.join(tmpRoot, "um-data");
    const uUmPlugin = path.join(tmpRoot, "um-plugin");
    fs.mkdirSync(uProj, { recursive: true });
    fs.mkdirSync(uUmData, { recursive: true });
    fs.mkdirSync(uUmPlugin, { recursive: true });
    const coordId = "10000000-0000-4000-8000-000000000001";
    const thId = "20000000-0000-4000-8000-000000000002";
    const subId = "30000000-0000-4000-8000-000000000003";
    createThreadRecord(uProj, { conversationId: thId, title: "Worker", status: "resolved" });

    const sq = new DatabaseSync(path.join(uUmData, "trajectory_store.sqlite"));
    sq.exec(`
      CREATE TABLE conversations (cascade_id TEXT PRIMARY KEY, lower_id TEXT, step_count INTEGER, meta_json TEXT);
      CREATE TABLE steps (cascade_id TEXT, pos INTEGER, accounting_json TEXT, detail_json TEXT);
    `);
    const insC = sq.prepare("INSERT INTO conversations VALUES (?, ?, ?, ?)");
    const insS = sq.prepare("INSERT INTO steps VALUES (?, ?, ?, ?)");
    insC.run(coordId, coordId, 1, JSON.stringify({ subagentRefs: [] }));
    insC.run(thId, thId, 1, JSON.stringify({ parentConversationId: coordId, rootConversationId: coordId, subagentRefs: [subId] }));
    insC.run(subId, subId, 1, JSON.stringify({ parentConversationId: thId, rootConversationId: coordId }));
    insS.run(coordId, 0, JSON.stringify([0, 1796000000000, 4, "m", "m", 0, 0, 0, 0, 1000, 0, 0]), "{}");
    insS.run(thId, 0, JSON.stringify([0, 1796000000000, 4, "m", "m", 0, 0, 0, 0, 1000, 0, 0]), "{}");
    insS.run(subId, 0, JSON.stringify([0, 1796000000000, 4, "m", "m", 0, 0, 0, 0, 1000, 0, 0]), "{}");
    sq.close();

    const uSum = computeProjectUsageSummary(
      { key: "u-v15", name: "Usage V15", defaultDir: uProj, coordinatorConversationId: coordId },
      { brainRoot: brain, umDataDir: uUmData, umPluginDir: uUmPlugin }
    );
    const coordItem = uSum.items.find((x) => x.role === "coordinator");
    const workerItem = uSum.items.find((x) => x.conversationId === thId);
    assert.equal(uSum.sqliteBacked, true, "SQLite must remain enabled even without pricing JSON");
    assert.equal(coordItem.subagentCount, 0, "Coordinator must NOT steal worker's subagent via rootConversationId shortcut");
    assert.equal(coordItem.totalTokens, 1000);
    assert.equal(workerItem.subagentCount, 1);
    assert.equal(workerItem.totalTokens, 2000);
    assert.equal(uSum.resolvedThreadsCount, 1, "Additive resolvedThreadsCount must be exposed");
    assert.equal(typeof uSum.totals.cacheWriteTokens, "number", "Additive cacheWriteTokens must be exposed");
    assert.equal(typeof uSum.artifactsCount, "number");
    assert.equal(typeof uSum.filesCount, "number");
    console.log("PASS [9/11]: transcript.mjs & usage.mjs lineage isolation, CHECKPOINT & additive usage fields");
  }

  // =========================================================================
  // 10. Upgrade Pagination + Legacy Append + Updater Stale State + Sidecar Checks
  // =========================================================================
  {
    let pageCalls = 0;
    const paginated = await listAllProjectNativeConversations("proj-page-1", {
      maxItems: 10,
      listPageFn: async ({ pageToken }) => {
        pageCalls++;
        if (!pageToken) return { conversations: [{ id: "c1" }, { id: "c2" }], nextPageToken: "p2" };
        if (pageToken === "p2") return { conversations: [{ id: "c3" }], nextPageToken: "" };
        return { conversations: [], nextPageToken: "" };
      }
    });
    assert.equal(pageCalls, 2, "Pagination must follow nextPageToken across pages");
    assert.deepEqual(paginated.map((c) => c.id), ["c1", "c2", "c3"]);

    // Repeat sync preserves prior legacy-history.md instead of wiping (including 0-new-thread sync with detected docs!)
    const upgGlobal = path.join(tmpRoot, "upg-global");
    const upgDir = path.join(tmpRoot, "upg-proj");
    fs.mkdirSync(upgDir, { recursive: true });
    fs.writeFileSync(path.join(upgDir, "README.md"), "# Upgrade Test Doc\n", "utf8");
    const { config: upgCfg } = initProject({ name: "Upg Append", defaultDir: upgDir, antigravityProjectId: "ag-upg" }, upgGlobal);
    const fakeConvs = [
      { id: "conv-leg-1", annotations: { title: "First Legacy", archived: false }, state: { updateTime: new Date().toISOString() } }
    ];
    const mockApi = {
      listConversations: async () => fakeConvs,
      updateConversation: async () => ({})
    };
    await syncExistingProjectConversations({ projectKey: upgCfg.key, conversationApi: mockApi }, upgGlobal);
    fakeConvs.push({ id: "conv-leg-2", annotations: { title: "Second Legacy", archived: false }, state: { updateTime: new Date().toISOString() } });
    await syncExistingProjectConversations({ projectKey: upgCfg.key, conversationApi: mockApi }, upgGlobal);
    // Third sync: 0 new threads, README.md detected -> MUST NOT wipe existing legacy-history.md!
    const sync3 = await syncExistingProjectConversations({ projectKey: upgCfg.key, conversationApi: mockApi }, upgGlobal);
    assert.equal(sync3.importedCount, 0);
    assert.ok(sync3.legacyTopicPath, "Should still return existing legacyTopicPath on 0-new-thread sync");
    const legacyMd = readMemory(upgDir, "legacy-history")?.content || "";
    assert.equal(legacyMd.includes("First Legacy"), true, "Repeat sync must preserve earlier legacy-history.md entries");
    assert.equal(legacyMd.includes("Second Legacy"), true, "0-new-thread sync with detected docs must not wipe legacy-history.md");

    // Updater stale updating: true (>10m old) must automatically clear to false
    const updGlobal = path.join(tmpRoot, "upd-global");
    fs.mkdirSync(updGlobal, { recursive: true });
    writeJsonAtomic(path.join(updGlobal, "update-status.json"), {
      updating: true,
      updatingStartedAtMs: Date.now() - 20 * 60 * 1000,
      latestVersion: "1.5.0"
    });
    const st = readPersistedUpdateStatus(updGlobal, process.cwd());
    assert.equal(st.updating, false, "Stale persisted updating=true must expire automatically");

    // Static checks on sidecar scripts
    const overlayPs1 = fs.readFileSync(path.resolve("src/sidecar/overlay.ps1"), "utf8");
    assert.equal(overlayPs1.includes("UTF8Encoding"), true, "overlay.ps1 must write UTF-8 without BOM");
    assert.equal(overlayPs1.includes("ParentPid"), true, "overlay.ps1 must support -ParentPid watchdog");

    const toastPs1 = fs.readFileSync(path.resolve("src/sidecar/toast.ps1"), "utf8");
    assert.equal(toastPs1.includes("AllowEmptyString"), true, "toast.ps1 must allow empty $Body");

    const menubarJxa = fs.readFileSync(path.resolve("src/sidecar/macos/menubar.jxa"), "utf8");
    new vm.Script(menubarJxa, { filename: "menubar.jxa" });
    assert.equal(menubarJxa.includes("$.kill"), true, "menubar.jxa must use POSIX $.kill instead of spawning /bin/kill");
    assert.equal(menubarJxa.includes("isNil()"), true, "menubar.jxa must guard ObjC nil with isNil()");

    const daemonSrc = fs.readFileSync(path.resolve("src/sidecar/daemon.mjs"), "utf8");
    assert.equal(daemonSrc.includes("runAgentApiAsync"), true, "daemon.mjs must use non-blocking runAgentApiAsync");
    console.log("PASS [10/11]: upgrade pagination, legacy append, updater stale guard & sidecar checks");
  }

  // =========================================================================
  // 11. MCP Server Additive Contracts E2E (isolated data dir, bundled server)
  // =========================================================================
  {
    const mcpData = path.join(tmpRoot, "mcp-v15-data");
    const mcpProjDir = path.join(tmpRoot, "mcp-v15-proj");
    fs.mkdirSync(mcpProjDir, { recursive: true });
    const cleanEnv = { ...process.env };
    delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve("src/server/index.mjs"), `--data-dir=${mcpData}`],
      env: cleanEnv
    });
    const mcp = new Client({ name: "v15-reg-client", version: "1.0.0" });
    await mcp.connect(transport);
    try {
      // Resource metadata includes clipboardWrite permission
      const resList = await mcp.listResources();
      const uiRes = resList.resources.find((r) => r.uri === "ui://project-hub/app.html");
      assert.ok(uiRes?._meta?.ui?.permissions?.clipboardWrite, "ui://project-hub/app.html must declare clipboardWrite permission");

      // Init project & test app_snapshot rev + ifNoneMatch
      const initR = await mcp.callTool({ name: "app_init_project", arguments: { name: "MCP V15", defaultDir: mcpProjDir } });
      assert.equal(Boolean(initR.isError), false);
      const pKey = initR.structuredContent.projectKey;

      const snap1 = (await mcp.callTool({ name: "app_snapshot", arguments: { projectKey: pKey } })).structuredContent;
      assert.ok(snap1.snapshotRev, "app_snapshot must return snapshotRev");

      const snapSame = (
        await mcp.callTool({ name: "app_snapshot", arguments: { projectKey: pKey, ifNoneMatch: snap1.snapshotRev } })
      ).structuredContent;
      assert.equal(snapSame.unchanged, true, "Matching ifNoneMatch must return { unchanged: true }");
      assert.equal(snapSame.snapshotRev, snap1.snapshotRev);

      // app_set_ui_prefs persists inspectorCollapsed
      const prefR = (
        await mcp.callTool({ name: "app_set_ui_prefs", arguments: { railCollapsed: true, inspectorCollapsed: true } })
      ).structuredContent;
      assert.equal(prefR.uiPrefs.railCollapsed, true);
      assert.equal(prefR.uiPrefs.inspectorCollapsed, true);

      const snapAfterPref = (
        await mcp.callTool({ name: "app_snapshot", arguments: { projectKey: pKey, ifNoneMatch: snap1.snapshotRev } })
      ).structuredContent;
      assert.notEqual(snapAfterPref.unchanged, true, "Snapshot rev must change after uiPrefs mutation");
      assert.equal(snapAfterPref.uiPrefs.inspectorCollapsed, true);

      // app_toggle_pin rejects path outside project root
      const outsidePin = await mcp.callTool({
        name: "app_toggle_pin",
        arguments: { projectKey: pKey, filePath: path.join(tmpRoot, "outside-secret", "secret.txt") }
      });
      assert.equal(Boolean(outsidePin.isError), true, "app_toggle_pin must reject paths outside authorized project folders");

      // app_update_thread supports title & pinned
      const th = createThreadRecord(mcpProjDir, { conversationId: "conv-mcp-v15-1", title: "Original", status: "idle" });
      const updR = (
        await mcp.callTool({
          name: "app_update_thread",
          arguments: { projectKey: pKey, threadId: th.id, title: "Updated Title", pinned: true }
        })
      ).structuredContent;
      assert.equal(updR.thread.title, "Updated Title");
      assert.equal(updR.thread.pinned, true);

      // app_toggle_dashboard_check returns notifiedDaemon boolean
      await mcp.callTool({ name: "app_create_dashboard", arguments: { projectKey: pKey, id: "overview", title: "Board" } });
      const chkR = (
        await mcp.callTool({
          name: "app_toggle_dashboard_check",
          arguments: { projectKey: pKey, dashboardId: "overview", cardId: "card-init", checkId: "chk-1", done: true }
        })
      ).structuredContent;
      assert.equal(typeof chkR.notifiedDaemon, "boolean", "app_toggle_dashboard_check must return notifiedDaemon boolean");
      assert.equal(chkR.notifiedDaemon, false, "Without bound coordinator, notifiedDaemon must be false");

      console.log("PASS [11/11]: MCP server v1.5 additive contracts, snapshotRev/ifNoneMatch & security guards");
    } finally {
      await mcp.close();
    }
  }

  console.log("\n============================================================");
  console.log("ALL 11/11 v1.5 REGRESSION TEST GROUPS PASSED!");
  console.log("============================================================");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
