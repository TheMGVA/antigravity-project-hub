import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAll } from "./build.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "project-hub");

function writeFileAtomic(dst, content, encoding = "utf8") {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmp, content, encoding);
    fs.renameSync(tmp, dst);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function copyFileAtomic(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function syncDirectory(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  const srcEntries = fs.readdirSync(src, { withFileTypes: true });
  const expectedNames = new Set(srcEntries.map((e) => e.name));

  // Prune stale files/dirs that no longer exist in source
  for (const existing of fs.readdirSync(dst, { withFileTypes: true })) {
    if (!expectedNames.has(existing.name)) {
      try {
        fs.rmSync(path.join(dst, existing.name), { recursive: true, force: true });
      } catch {}
    }
  }

  for (const entry of srcEntries) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      syncDirectory(s, d);
    } else if (entry.name.toLowerCase().endsWith(".ps1")) {
      // PowerShell 5.1 requires UTF-8 BOM to parse non-ASCII string literals properly
      const content = fs.readFileSync(s, "utf8").replace(/^\uFEFF/, "");
      writeFileAtomic(d, "\uFEFF" + content, "utf8");
    } else {
      copyFileAtomic(s, d);
    }
  }
}

console.log(`[deploy] Building zero-dependency UI + MCP Server bundles...`);
const { uiPath, serverPath } = await buildAll();

console.log(`[deploy] Deploying project-hub -> ${targetDir}`);
fs.mkdirSync(targetDir, { recursive: true });

// 1. Copy root plugin manifests & docs atomically (single source of truth with GitHub repo!)
for (const file of ["plugin.json", "mcp_config.json", "hooks.json", "README.md", "LICENSE"]) {
  const src = path.join(repoRoot, file);
  if (fs.existsSync(src)) {
    copyFileAtomic(src, path.join(targetDir, file));
  }
}

// 2. Write lightweight runtime package.json atomically (no dependencies needed at runtime!)
const pluginMeta = JSON.parse(fs.readFileSync(path.join(repoRoot, "plugin.json"), "utf8"));
const runtimePkg = {
  name: "project-hub-installed",
  version: pluginMeta.version || "1.0.0",
  private: true,
  type: "module"
};
writeFileAtomic(path.join(targetDir, "package.json"), JSON.stringify(runtimePkg, null, 2) + "\n", "utf8");

// 3. Sync assets/, dist/ (app.html + server.mjs), runtime src/{core,hooks,sidecar}, skills/
syncDirectory(path.join(repoRoot, "assets"), path.join(targetDir, "assets"));
fs.mkdirSync(path.join(targetDir, "dist"), { recursive: true });
copyFileAtomic(uiPath, path.join(targetDir, "dist", "app.html"));
copyFileAtomic(serverPath, path.join(targetDir, "dist", "server.mjs"));
fs.mkdirSync(path.join(targetDir, "src"), { recursive: true });
syncDirectory(path.join(repoRoot, "src", "core"), path.join(targetDir, "src", "core"));
syncDirectory(path.join(repoRoot, "src", "hooks"), path.join(targetDir, "src", "hooks"));
syncDirectory(path.join(repoRoot, "src", "sidecar"), path.join(targetDir, "src", "sidecar"));
// Remove unbundled src/ui & src/server if left over from older deploys (already bundled into dist/)
for (const obsoleteDir of ["ui", "server"]) {
  const obsoletePath = path.join(targetDir, "src", obsoleteDir);
  if (fs.existsSync(obsoletePath)) {
    try {
      fs.rmSync(obsoletePath, { recursive: true, force: true });
    } catch {}
  }
}
syncDirectory(path.join(repoRoot, "skills"), path.join(targetDir, "skills"));

// 4. Copy sidecars/ and stamp live PROJECT_HUB_DAEMON_REV atomically so Antigravity hot-restarts hub-daemon on deploy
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
copyFileAtomic(
  path.join(repoRoot, "sidecars", "hub-daemon", "entry.mjs"),
  path.join(sidecarDir, "entry.mjs")
);
writeFileAtomic(path.join(sidecarDir, "sidecar.json"), JSON.stringify(deployedSidecarJson, null, 2) + "\n", "utf8");

// 5. Remove legacy node_modules junction if present (no longer needed thanks to dist/server.mjs!)
const oldModules = path.join(targetDir, "node_modules");
if (fs.existsSync(oldModules)) {
  try {
    fs.rmSync(oldModules, { recursive: true, force: true });
    console.log(`[deploy] Removed legacy node_modules link (now 100% zero-dependency!)`);
  } catch {}
}

console.log(`[deploy] Done! Zero-dependency plugin v${pluginMeta.version} ready at: ${targetDir}`);
