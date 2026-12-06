import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  bindCoordinator,
  findProjectByDir,
  getProject,
  initProject,
  loadRegistry,
  saveRegistry,
  unregisterProject
} from "../src/core/registry.mjs";
import {
  listLibraryArtifacts,
  readProjectTextPreview,
  registerArtifact
} from "../src/core/library.mjs";
import { writeMemory } from "../src/core/memory.mjs";
import { listThreads } from "../src/core/db.mjs";
import { callDaemonEvent, getQueuePaths } from "../src/core/queue.mjs";
import { deleteConversation } from "../src/core/conversation_client.mjs";
import { resolveGlobalDataDir } from "../src/core/paths.mjs";

const globalDataDir = resolveGlobalDataDir();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-edge-"));
const handlerPath = path.resolve("src/hooks/handler.mjs");
const createdConvIds = new Set();
const createdProjKeys = new Set();
const createdFailedCleanups = [];

function runHook(payload, customGlobalDir) {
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

async function callMcp(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    throw new Error(res.content?.[0]?.text || JSON.stringify(res));
  }
  if (res.structuredContent) return res.structuredContent;
  const txt = res.content?.[0]?.text || "{}";
  try { return JSON.parse(txt); } catch { return { text: txt }; }
}

async function waitFor(fn, timeoutMs, intervalMs = 500, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const cleanEnv = { ...process.env };
delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.resolve("src/server/index.mjs")],
  env: cleanEnv
});
const mcp = new Client({ name: "edge-case-client", version: "1.0.0" });

try {
  // 1. Standalone artifact registration (no threadId, copyToLibrary=false) + Binary & Huge file preview guards
  const isoGlobal = path.join(tmpRoot, "iso-global");
  const isoProjDir = path.join(tmpRoot, "测试项目 (v2) & 数据");
  const { config: isoCfg } = initProject({ name: "中文 & 特殊字符项目", defaultDir: isoProjDir }, isoGlobal);

  const reportFile = path.join(isoProjDir, "standalone_report.md");
  fs.writeFileSync(reportFile, "# Report\nOK", "utf8");
  registerArtifact(isoProjDir, { title: "独立报告", filePath: reportFile, copyToLibrary: false });
  const arts = listLibraryArtifacts(isoProjDir);
  assert.equal(arts.some((a) => a.title === "独立报告" && a.source === "registered"), true, "Standalone artifact must persist in artifacts-index.json");

  const binPng = path.join(isoProjDir, "chart.png");
  fs.writeFileSync(binPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]));
  const pngPrev = readProjectTextPreview(isoCfg, binPng);
  assert.equal(pngPrev.binary, true, ".png must be flagged binary");

  const nulTxt = path.join(isoProjDir, "sneaky.txt");
  fs.writeFileSync(nulTxt, Buffer.from([0x41, 0x42, 0x00, 0x43, 0x44]));
  const nulPrev = readProjectTextPreview(isoCfg, nulTxt);
  assert.equal(nulPrev.binary, true, "File with NUL bytes must be flagged binary");

  const bigTxt = path.join(isoProjDir, "huge.log");
  fs.writeFileSync(bigTxt, "X".repeat(60000), "utf8");
  const bigPrev = readProjectTextPreview(isoCfg, bigTxt, 48000);
  assert.equal(bigPrev.binary, false);
  assert.equal(bigPrev.truncated, true, "60KB file must be truncated at 48KB");
  assert.equal(bigPrev.content.length, 48000);
  console.log("✅ Edge 1 PASS: Standalone artifact persistence + binary/huge preview guards + Unicode/symbol folder");

  // 2. Mid-session Coordinator PreInvocation bootstrap (SessionStart ran BEFORE project existed!)
  const midProjDir = path.join(tmpRoot, "mid-session-proj");
  fs.mkdirSync(midProjDir, { recursive: true });
  const midConvId = "conv-mid-coord-1";
  const ssBefore = runHook({ hookEventName: "SessionStart", conversationId: midConvId, workspacePaths: [midProjDir] }, isoGlobal);
  assert.deepEqual(ssBefore, {}, "Before project init, SessionStart is no-op");

  const { config: midCfg } = initProject({ name: "MidSession", defaultDir: midProjDir }, isoGlobal);
  bindCoordinator(midCfg.key, midConvId, null, isoGlobal);
  writeMemory(midProjDir, { target: "index", content: "# Mid\n- FACT_1=INIT" });

  // Turn 2 PreInvocation bootstraps session snapshot AND injects full context + Coordinator protocol ONCE
  const preBoot = runHook({ hookEventName: "PreInvocation", conversationId: midConvId, workspacePaths: [midProjDir] }, isoGlobal);
  const bootMsg = preBoot.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(bootMsg.includes("FACT_1=INIT"), true, "First PreInvocation after mid-session bind must inject initial MEMORY.md");
  assert.equal(bootMsg.includes("协调者行为协议"), true, "First PreInvocation after mid-session bind must inject Coordinator protocol");

  // Immediate no-change PreInvocation must be a clean no-op
  const preNoop = runHook({ hookEventName: "PreInvocation", conversationId: midConvId, workspacePaths: [midProjDir] }, isoGlobal);
  assert.deepEqual(preNoop, {}, "Second unchanged PreInvocation must be a no-op");

  // Now another thread mutates MEMORY.md -> Turn 3 PreInvocation MUST inject compact diff!
  await new Promise((r) => setTimeout(r, 30));
  writeMemory(midProjDir, { target: "index", content: "# Mid\n- FACT_1=INIT\n- FACT_2=MID_SYNC_WORKS" });
  const preDiff = runHook({ hookEventName: "PreInvocation", conversationId: midConvId, workspacePaths: [midProjDir] }, isoGlobal);
  const diffMsg = preDiff.injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.equal(diffMsg.includes("MID_SYNC_WORKS"), true, "Mid-session bound Coordinator MUST receive PreInvocation diff hot-sync!");
  console.log("✅ Edge 2 PASS: Mid-session Coordinator PreInvocation diff bootstrap");

  // 3. Stringified PreToolUse toolCall.args parsing
  const preStr = runHook(
    {
      hookEventName: "PreToolUse",
      conversationId: midConvId,
      toolCall: {
        name: "ask_question",
        args: JSON.stringify({ questions: [{ question: "Confirm stringified JSON args?" }] })
      }
    },
    isoGlobal
  );
  assert.equal(preStr.decision, "allow");
  console.log("✅ Edge 3 PASS: Stringified PreToolUse args parsed safely");

  // 4. Deleted/Missing Project Folder Resilience (no ghost .project-hub recreation!) + unregisterProject
  const ghostDir = path.join(tmpRoot, "will-be-deleted");
  const { config: ghostCfg } = initProject({ name: "GhostProj", defaultDir: ghostDir }, isoGlobal);
  fs.rmSync(ghostDir, { recursive: true, force: true });
  assert.equal(fs.existsSync(ghostDir), false);

  const gotMissing = getProject(ghostCfg.key, isoGlobal);
  assert.equal(gotMissing.missing, true, "Deleted folder project must report missing=true");
  assert.equal(findProjectByDir(ghostDir, isoGlobal), null, "findProjectByDir must skip missing projects");
  // Running SessionStart on that deleted path must NOT recreate ghostDir!
  runHook({ hookEventName: "SessionStart", conversationId: "conv-ghost", workspacePaths: [ghostDir] }, isoGlobal);
  assert.equal(fs.existsSync(ghostDir), false, "Hooks must NOT recreate deleted project folders");
  unregisterProject(ghostCfg.key, isoGlobal);
  assert.equal(getProject(ghostCfg.key, isoGlobal), null, "unregisterProject must remove registry entry cleanly");
  console.log("✅ Edge 4 PASS: Missing folder resilience (no ghost recreation) + unregisterProject");

  // 5. Connect to REAL MCP Server (no-CSRF mode) + Live Daemon tests
  await mcp.connect(transport);
  const liveProjDir = path.join(tmpRoot, "实时编排器测试 (v2) & 引号");
  fs.mkdirSync(liveProjDir, { recursive: true });
  const liveInit = await callMcp(mcp, "hub_project_init", {
    name: "Edge Live Test",
    defaultDir: liveProjDir
  });
  const liveKey = liveInit.project?.key || liveInit.config?.key;
  createdProjKeys.add(liveKey);
  await callMcp(mcp, "hub_project_update", {
    projectKey: liveKey,
    patch: { notifications: { toast: false, sound: false, overlay: true, taskbarFlash: false } }
  });

  // 5a. Invalid model ID MUST fail cleanly with 0 orphan thread rows in state.db!
  let badModelFailed = false;
  try {
    await callMcp(mcp, "hub_dispatch_thread", {
      projectKey: liveKey,
      title: "Bad Model Should Not Create Orphan",
      model: "non-existent-model-xyz-999",
      prompt: "Hello"
    });
  } catch (e) {
    badModelFailed = /unknown model|invalid_argument|HTTP 400/i.test(e.message);
  }
  assert.equal(badModelFailed, true, "Invalid model ID must throw HTTP 400 error");
  assert.equal(listThreads(liveProjDir, { includeResolved: true }).length, 0, "Failed dispatch must leave 0 orphan threads in state.db");
  console.log("✅ Edge 5 PASS: Invalid model rejected cleanly with 0 orphan rows");

  // 5b. Deleted/Non-existent Coordinator fast-fail on live hub-daemon (< 3s, no 360-retry hang!)
  const tStart = Date.now();
  let deletedCoordFailedFast = false;
  const fakeDeletedUuid = "00000000-0000-4000-8000-00000000dead";
  try {
    await callDaemonEvent(
      {
        type: "wake_coordinator",
        projectKey: liveKey,
        coordinatorConversationId: fakeDeletedUuid,
        title: "Deleted Coord Test",
        message: "Should fast-fail on 404"
      },
      8000,
      globalDataDir
    );
  } catch (e) {
    deletedCoordFailedFast = /not found|404|not_found/i.test(e.message);
  }
  const elapsed = Date.now() - tStart;
  assert.equal(deletedCoordFailedFast, true, "Deleted coordinator wake must fast-fail with not_found error");
  assert.ok(elapsed < 5000, `Expected fast-fail < 5s, took ${elapsed}ms`);
  // Clean up intentional failed queue files (bad model + deleted coord)
  const qPaths = getQueuePaths(globalDataDir);
  for (const f of fs.readdirSync(qPaths.failed)) {
    const full = path.join(qPaths.failed, f);
    const raw = fs.readFileSync(full, "utf8");
    if (raw.includes(fakeDeletedUuid) || raw.includes("non-existent-model-xyz-999")) {
      createdFailedCleanups.push(full);
    }
  }
  console.log(`✅ Edge 6 PASS: Deleted coordinator fast-failed cleanly in ${elapsed}ms`);

  // 5c. Live Orchestrator Thread (gemini-pro-orchestrator-neon) + special chars in title & path!
  const orchDispatch = await callMcp(mcp, "hub_dispatch_thread", {
    projectKey: liveKey,
    title: `验证 "编排器" & '引号'`,
    model: "gemini-pro-orchestrator-neon",
    prompt: "不要调用任何工具。只用一句话回复 ORCH_THREAD_OK 并附 [HUB_SUMMARY: 编排器讨论串闭环验证通过]"
  });
  const orchConvId = orchDispatch.thread?.conversationId;
  const orchThreadId = orchDispatch.thread?.id;
  assert.ok(orchConvId, "Orchestrator thread must get conversationId");
  createdConvIds.add(orchConvId);

  const orchDone = await waitFor(
    async () => {
      const th = listThreads(liveProjDir, { includeResolved: true }).find((t) => t.id === orchThreadId);
      return th && th.status !== "working" ? th : null;
    },
    60000,
    800,
    "Live Orchestrator thread Stop hook"
  );
  assert.equal(orchDone.status, "ready_for_review", `Expected ready_for_review, got ${orchDone.status}`);
  assert.equal(orchDone.model, "gemini-pro-orchestrator-neon", `Expected exact gemini-pro-orchestrator-neon, got ${orchDone.model}`);
  console.log("✅ Edge 7 PASS: Live Orchestrator thread (gemini-pro-orchestrator-neon) + special chars title/path");

  // 5d. Live app_unregister_project via MCP tool
  const unregRes = await callMcp(mcp, "app_unregister_project", { projectKey: liveKey });
  assert.equal(unregRes.ok, true);
  createdProjKeys.delete(liveKey);
  assert.equal(getProject(liveKey, globalDataDir), null, "Project must be removed from registry");
  assert.equal(fs.existsSync(liveProjDir), true, "Local folder must remain untouched after unregister");
  console.log("✅ Edge 8 PASS: app_unregister_project removes registry entry without deleting local files");

  console.log("\n============================================================");
  console.log("ALL 8/8 EDGE-CASE & LIVE ORCHESTRATOR TESTS PASSED!");
  console.log("============================================================");
} finally {
  try { await mcp.close(); } catch {}
  for (const cid of createdConvIds) {
    try { await deleteConversation(cid); } catch {}
  }
  try {
    const reg = loadRegistry(globalDataDir);
    for (const k of createdProjKeys) delete reg.projects[k];
    for (const [cid, meta] of Object.entries(reg.conversationMap || {})) {
      if (createdConvIds.has(cid) || createdProjKeys.has(meta?.projectKey)) {
        delete reg.conversationMap[cid];
      }
    }
    saveRegistry(reg, globalDataDir);
  } catch {}
  for (const f of createdFailedCleanups) {
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
  }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}
