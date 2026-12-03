import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bindCoordinator,
  findProjectByConversation,
  findProjectByDir,
  getProject,
  initProject,
  listProjects,
  registerThreadConversation,
  updateProjectSettings
} from "../src/core/registry.mjs";
import {
  createThreadRecord,
  getThreadByConversationId,
  listThreads,
  updateThreadRecord
} from "../src/core/db.mjs";
import {
  deleteMemoryTopic,
  getMemoryStatus,
  readInstructions,
  readMemory,
  writeInstructions,
  writeMemory
} from "../src/core/memory.mjs";
import {
  archiveEventFile,
  enqueueEvent,
  listPendingEventFiles,
  readDaemonStatus,
  writeDaemonStatus
} from "../src/core/queue.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-test-"));
const globalDir = path.join(tmpRoot, "global-data");
const projDir = path.join(tmpRoot, "my-demo-project");
const linkedDir = path.join(tmpRoot, "shared-results");
fs.mkdirSync(linkedDir, { recursive: true });

try {
  // 1. Init project
  const { config } = initProject(
    {
      name: "Demo Research",
      defaultDir: projDir,
      description: "Test coordinator project",
      linkedDirs: [linkedDir],
      models: { coordinator: "pro", threadDefault: "flash" }
    },
    globalDir
  );
  assert.equal(config.name, "Demo Research");
  assert.equal(config.linkedDirs.length, 2);
  assert.equal(config.linkedDirs[0].isDefault, true);

  // 2. Lookup by dir and list
  assert.equal(listProjects(globalDir).length, 1);
  assert.equal(findProjectByDir(linkedDir, globalDir)?.key, config.key);
  assert.equal(getProject(config.key, globalDir)?.models.threadDefault, "flash");

  // 3. Bind coordinator + update settings
  bindCoordinator(config.key, "conv-coord-1", "ag-proj-1", globalDir);
  const foundCoord = findProjectByConversation("conv-coord-1", globalDir);
  assert.equal(foundCoord?.mapping.role, "coordinator");
  updateProjectSettings(config.key, { paused: true }, globalDir);
  assert.equal(getProject(config.key, globalDir)?.paused, true);
  updateProjectSettings(config.key, { paused: false }, globalDir);

  // 4. Instructions + Dual-tier Memory
  writeInstructions(projDir, "Rule 1: Always verify numbers.");
  assert.equal(readInstructions(projDir).content, "Rule 1: Always verify numbers.");

  const wTopic = writeMemory(projDir, {
    target: "topic",
    topicName: "arch-lessons",
    content: "# Architecture Lessons\n- Always validate schema inputs."
  });
  assert.equal(wTopic.filename, "arch-lessons.md");
  assert.equal(readMemory(projDir, "arch-lessons")?.content.includes("validate schema"), true);

  const big = "x".repeat(13000);
  const wIdx = writeMemory(projDir, { target: "index", content: big });
  assert.equal(wIdx.indexLevel, "almost_full");

  const memSt = getMemoryStatus(projDir);
  assert.equal(memSt.topics.length, 1);
  assert.equal(memSt.index.level, "almost_full");
  assert.equal(deleteMemoryTopic(projDir, "arch-lessons"), true);

  // 5. SQLite Threads
  const th = createThreadRecord(projDir, {
    conversationId: "conv-th-1",
    title: "Analyze spectrum",
    model: "flash"
  });
  registerThreadConversation(config.key, th.id, "conv-th-1", th.title, globalDir);
  assert.equal(findProjectByConversation("conv-th-1", globalDir)?.mapping.threadId, th.id);

  const upd = updateThreadRecord(projDir, "conv-th-1", {
    status: "waiting_on_you",
    statusSummary: "Need approval for Case B",
    waitingReason: "Approve Case B?",
    unread: true,
    artifacts: [{ title: "Report R0", path: "report.md" }]
  });
  assert.equal(upd.status, "waiting_on_you");
  assert.equal(upd.unread, true);
  assert.equal(getThreadByConversationId(projDir, "conv-th-1")?.artifacts.length, 1);
  assert.equal(listThreads(projDir, { status: "waiting_on_you" }).length, 1);

  // 6. Queue & Daemon Status
  const enq = enqueueEvent({ type: "ping_daemon", probeId: "p1" }, globalDir);
  assert.equal(listPendingEventFiles(globalDir).length, 1);
  archiveEventFile(enq.filePath, true, { pong: true }, globalDir);
  assert.equal(listPendingEventFiles(globalDir).length, 0);

  writeDaemonStatus({ pid: process.pid, agentapiFound: true }, globalDir);
  assert.equal(readDaemonStatus(globalDir).alive, true);

  console.log("ALL CORE TESTS PASSED!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
