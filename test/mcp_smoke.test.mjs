import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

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
  assert.equal(openRes.result?.structuredContent?.version, "1.3.3");
  console.log("open_project_hub({}) OK!");

  console.log("PHASE 3 MCP APP SMOKE TEST PASSED!");
} finally {
  child.kill();
  fs.rmSync(tmpData, { recursive: true, force: true });
}
