import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const expectedVersion = JSON.parse(
  fs.readFileSync(new URL("../plugin.json", import.meta.url), "utf8")
).version;

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "hub-mcp-smoke-"));
const serverPath = path.join(os.homedir(), ".gemini", "config", "plugins", "project-hub", "dist", "server.mjs");

const child = spawn(process.execPath, [serverPath, `--data-dir=${tmpData}`], {
  stdio: ["pipe", "pipe", "pipe"]
});

let buf = "";
const responses = new Map();

child.stderr.on("data", (d) => process.stderr.write("[server-stderr] " + d.toString()));
child.stdout.on("data", (d) => {
  buf += d.toString("utf8");
  const lines = buf.split("\n");
  buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && responses.has(msg.id)) {
      responses.get(msg.id)(msg);
      responses.delete(msg.id);
    }
  }
});

function rpc(id, method, params = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout on ${method}`)), 8000);
    responses.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  const init = await rpc(1, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "0.3.0" }
  });
  console.log("INIT OK:", init.result?.serverInfo);

  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const list = await rpc(2, "tools/list", {});
  const tools = list.result?.tools || [];
  console.log(`TOOLS (${tools.length}) registered.`);

  const openTool = tools.find((t) => t.name === "open_project_hub");
  assert.ok(openTool, "open_project_hub tool must exist");
  assert.equal(openTool._meta?.ui?.resourceUri, "ui://project-hub/app.html");
  const eps = openTool._meta?.["com.google.antigravity/ui"]?.entrypoints || [];
  assert.equal(eps.some((e) => e.type === "aux_pane"), true, "must have aux_pane entrypoint");
  assert.equal(eps.some((e) => e.type === "global"), true, "must have global entrypoint");

  const appSnapTool = tools.find((t) => t.name === "app_snapshot");
  assert.ok(appSnapTool, "app_snapshot tool must exist");
  assert.deepEqual(appSnapTool._meta?.ui?.visibility, ["app"]);

  // Verify UI resource
  const resList = await rpc(3, "resources/list", {});
  const uiRes = (resList.result?.resources || []).find((r) => r.uri === "ui://project-hub/app.html");
  assert.ok(uiRes, "ui://project-hub/app.html resource must be listed");
  assert.equal(uiRes.mimeType, "text/html;profile=mcp-app");

  const resRead = await rpc(4, "resources/read", { uri: "ui://project-hub/app.html" });
  const html = resRead.result?.contents?.[0]?.text || "";
  assert.equal(html.includes("<!doctype html>"), true, "HTML bundle must be valid");
  assert.equal(html.includes("<div id=\"app\"></div>"), true, "HTML must mount #app");
  assert.ok(html.length > 5000 && html.length < 10 * 1024 * 1024, "HTML bundle size must be valid");
  console.log(`UI RESOURCE OK: ${(html.length / 1024).toFixed(1)} KB`);

  // Verify open_project_hub works with empty {} input (entrypoint launch contract)
  const openRes = await rpc(5, "tools/call", { name: "open_project_hub", arguments: {} });
  assert.equal(Boolean(openRes.result?.isError), false);
  assert.equal(openRes.result?.structuredContent?.version, expectedVersion);
  console.log(`open_project_hub({}) OK! (v${expectedVersion})`);

  // Verify Issue #9 MCP-layer cross-project guardrails end-to-end
  const dirA = path.join(tmpData, "workspace-a");
  const dirB = path.join(tmpData, "workspace-b");
  const dirC = path.join(tmpData, "workspace-c");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.mkdirSync(dirC, { recursive: true });
  fs.writeFileSync(
    path.join(tmpData, "last-active-session.json"),
    JSON.stringify({
      conversationId: "conv-smoke-coord-a",
      workspacePaths: [dirA],
      cwd: dirA,
      updatedAt: new Date().toISOString()
    }),
    "utf8"
  );

  // 1) Init Project A matching active session
  const initA = await rpc(6, "tools/call", {
    name: "app_init_project",
    arguments: {
      name: "Project A",
      defaultDir: dirA,
      antigravityProjectId: "native-proj-a",
      coordinatorConversationId: "conv-smoke-coord-a",
      bindAsCoordinator: true
    }
  });
  assert.equal(Boolean(initA.result?.isError), false, "Project A init must succeed");
  const keyA = initA.result?.structuredContent?.projectKey;
  assert.ok(keyA);

  // 2) Detect session now flags alreadyRegisteredProject = Project A
  const detRes = await rpc(7, "tools/call", { name: "app_detect_current_session", arguments: {} });
  assert.equal(detRes.result?.structuredContent?.detected?.alreadyRegisteredProject?.key, keyA);
  assert.equal(detRes.result?.structuredContent?.detected?.isCurrentDirRegistered, true);

  // 3) Stale frontend passing Project A's session IDs to dirB MUST be rejected
  const staleB = await rpc(8, "tools/call", {
    name: "app_init_project",
    arguments: {
      name: "Project B",
      defaultDir: dirB,
      antigravityProjectId: "native-proj-a",
      coordinatorConversationId: "conv-smoke-coord-a",
      bindAsCoordinator: true
    }
  });
  assert.equal(Boolean(staleB.result?.isError), true, "Mismatched dir + stale native IDs must be rejected");
  assert.equal(fs.existsSync(path.join(dirB, ".project-hub")), false);

  // 4) Clean standalone init of Project B succeeds with null native/coordinator IDs
  const cleanB = await rpc(9, "tools/call", {
    name: "app_init_project",
    arguments: {
      name: "Project B",
      defaultDir: dirB
    }
  });
  assert.equal(Boolean(cleanB.result?.isError), false, "Clean standalone Project B init must succeed");
  const snapProjB = cleanB.result?.structuredContent?.snapshot?.activeProject?.config;
  assert.equal(snapProjB?.antigravityProjectId, null);
  assert.equal(snapProjB?.coordinatorConversationId, null);

  // 5) hub_attach_current_project with explicit different defaultDir must NOT hijack Project A's session
  const attachC = await rpc(10, "tools/call", {
    name: "hub_attach_current_project",
    arguments: { name: "Project C", defaultDir: dirC }
  });
  assert.equal(Boolean(attachC.result?.isError), false, "Explicit dirC attach must succeed cleanly");
  assert.equal(attachC.result?.structuredContent?.config?.coordinatorConversationId, null);
  assert.equal(attachC.result?.structuredContent?.config?.antigravityProjectId, null);
  console.log("Issue #9 MCP cross-project isolation E2E OK!");

  // Verify Issue #10: app_reconcile_resolved_archives registered & app_update_thread surfaces archiveSynced explicitly
  assert.ok(tools.some((t) => t.name === "app_reconcile_resolved_archives"), "Missing app_reconcile_resolved_archives");
  const { createThreadRecord } = await import("../src/core/db.mjs");
  const fakeTh = createThreadRecord(dirB, {
    conversationId: "conv-nonexistent-archive-check",
    title: "Archive Failure Surfacing Test",
    status: "idle"
  });
  const resolveFailRes = await rpc(11, "tools/call", {
    name: "app_update_thread",
    arguments: { projectKey: snapProjB.key, threadId: fakeTh.id, status: "resolved" }
  });
  assert.equal(Boolean(resolveFailRes.result?.isError), false);
  assert.equal(resolveFailRes.result?.structuredContent?.thread?.status, "resolved");
  assert.equal(
    resolveFailRes.result?.structuredContent?.archiveSynced,
    false,
    "When native archive sync cannot succeed, app_update_thread must explicitly return archiveSynced=false"
  );
  assert.ok(resolveFailRes.result?.structuredContent?.archiveError, "Must include archiveError reason");
  console.log("Issue #10 archiveSynced failure surfacing OK!");

  console.log("PHASE 3 MCP APP SMOKE TEST PASSED!");
} finally {
  child.kill();
  fs.rmSync(tmpData, { recursive: true, force: true });
}
