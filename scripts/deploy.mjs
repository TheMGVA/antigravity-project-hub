import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAll } from "./build.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "project-hub");

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else if (entry.name.toLowerCase().endsWith(".ps1")) {
      // PowerShell 5.1 requires UTF-8 BOM to parse non-ASCII string literals properly
      const content = fs.readFileSync(s, "utf8").replace(/^\uFEFF/, "");
      fs.writeFileSync(d, "\uFEFF" + content, "utf8");
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

console.log(`[deploy] Building zero-dependency UI + MCP Server bundles...`);
const { uiPath, serverPath } = await buildAll();

console.log(`[deploy] Deploying project-hub -> ${targetDir}`);
fs.mkdirSync(targetDir, { recursive: true });

// 1. Copy root plugin manifests & docs directly (single source of truth with GitHub repo!)
for (const file of ["plugin.json", "mcp_config.json", "hooks.json", "README.md", "LICENSE"]) {
  const src = path.join(repoRoot, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(targetDir, file));
  }
}

// 2. Write lightweight runtime package.json (no dependencies needed at runtime!)
const pluginMeta = JSON.parse(fs.readFileSync(path.join(repoRoot, "plugin.json"), "utf8"));
const runtimePkg = {
  name: "project-hub-installed",
  version: pluginMeta.version || "1.0.0",
  private: true,
  type: "module"
};
fs.writeFileSync(path.join(targetDir, "package.json"), JSON.stringify(runtimePkg, null, 2) + "\n", "utf8");

// 3. Copy assets/, dist/ (app.html + server.mjs), src/, skills/
copyRecursive(path.join(repoRoot, "assets"), path.join(targetDir, "assets"));
fs.mkdirSync(path.join(targetDir, "dist"), { recursive: true });
fs.copyFileSync(uiPath, path.join(targetDir, "dist", "app.html"));
fs.copyFileSync(serverPath, path.join(targetDir, "dist", "server.mjs"));
copyRecursive(path.join(repoRoot, "src"), path.join(targetDir, "src"));
copyRecursive(path.join(repoRoot, "skills"), path.join(targetDir, "skills"));

// 4. Copy sidecars/ and stamp live PROJECT_HUB_DAEMON_REV so Antigravity hot-restarts hub-daemon on deploy
const sidecarDir = path.join(targetDir, "sidecars", "hub-daemon");
fs.mkdirSync(sidecarDir, { recursive: true });
const srcSidecarJson = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "sidecars", "hub-daemon", "sidecar.json"), "utf8")
);
const deployedSidecarJson = {
  ...srcSidecarJson,
  env: {
    ...(srcSidecarJson.env || {}),
    PROJECT_HUB_DAEMON_REV: String(Date.now())
  }
};
fs.writeFileSync(path.join(sidecarDir, "sidecar.json"), JSON.stringify(deployedSidecarJson, null, 2) + "\n", "utf8");
fs.copyFileSync(
  path.join(repoRoot, "sidecars", "hub-daemon", "entry.mjs"),
  path.join(sidecarDir, "entry.mjs")
);

// 5. Remove legacy node_modules junction if present (no longer needed thanks to dist/server.mjs!)
const oldModules = path.join(targetDir, "node_modules");
if (fs.existsSync(oldModules)) {
  try {
    fs.rmSync(oldModules, { recursive: true, force: true });
    console.log(`[deploy] Removed legacy node_modules link (now 100% zero-dependency!)`);
  } catch {}
}

console.log(`[deploy] Done! Zero-dependency plugin v${pluginMeta.version} ready at: ${targetDir}`);
