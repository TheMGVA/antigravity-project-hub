import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildAll } from "./build.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function copyRecursive(src, dst, filterFn = null) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (filterFn && !filterFn(s, entry)) continue;
    if (entry.isDirectory()) {
      copyRecursive(s, d, filterFn);
    } else if (entry.name.toLowerCase().endsWith(".ps1")) {
      const content = fs.readFileSync(s, "utf8").replace(/^\uFEFF/, "");
      fs.writeFileSync(d, "\uFEFF" + content, "utf8");
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

await buildAll();

const pluginMeta = JSON.parse(fs.readFileSync(path.join(repoRoot, "plugin.json"), "utf8"));
const version = pluginMeta.version || "1.0.0";
const releaseDir = path.join(repoRoot, "release");
const stageRoot = path.join(releaseDir, "stage", "project-hub");
const zipPath = path.join(releaseDir, `project-hub-v${version}.zip`);

fs.rmSync(path.join(releaseDir, "stage"), { recursive: true, force: true });
fs.mkdirSync(stageRoot, { recursive: true });
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

// Copy strictly the zero-dependency runtime plugin files
for (const file of ["plugin.json", "mcp_config.json", "hooks.json", "README.md", "LICENSE"]) {
  fs.copyFileSync(path.join(repoRoot, file), path.join(stageRoot, file));
}
fs.writeFileSync(
  path.join(stageRoot, "package.json"),
  JSON.stringify(
    {
      name: "antigravity-project-hub",
      version,
      private: true,
      type: "module"
    },
    null,
    2
  ) + "\n",
  "utf8"
);

copyRecursive(path.join(repoRoot, "assets"), path.join(stageRoot, "assets"));
fs.mkdirSync(path.join(stageRoot, "dist"), { recursive: true });
fs.copyFileSync(path.join(repoRoot, "dist", "app.html"), path.join(stageRoot, "dist", "app.html"));
fs.copyFileSync(path.join(repoRoot, "dist", "server.mjs"), path.join(stageRoot, "dist", "server.mjs"));
copyRecursive(path.join(repoRoot, "skills"), path.join(stageRoot, "skills"));
copyRecursive(path.join(repoRoot, "sidecars"), path.join(stageRoot, "sidecars"));

// Only runtime src modules needed by hooks + sidecar (exclude src/ui & src/server already bundled in dist/)
copyRecursive(path.join(repoRoot, "src", "core"), path.join(stageRoot, "src", "core"));
copyRecursive(path.join(repoRoot, "src", "hooks"), path.join(stageRoot, "src", "hooks"));
copyRecursive(path.join(repoRoot, "src", "sidecar"), path.join(stageRoot, "src", "sidecar"));

// Create ZIP using PowerShell Compress-Archive on Windows or zip on POSIX
if (process.platform === "win32") {
  const ps = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Compress-Archive -Path "${stageRoot}" -DestinationPath "${zipPath}" -Force`
    ],
    { encoding: "utf8" }
  );
  if (ps.status !== 0) {
    throw new Error(`Compress-Archive failed: ${ps.stderr}`);
  }
} else {
  const z = spawnSync("zip", ["-r", zipPath, "project-hub"], {
    cwd: path.join(releaseDir, "stage"),
    encoding: "utf8"
  });
  if (z.status !== 0) {
    throw new Error(`zip failed: ${z.stderr}`);
  }
}

const kb = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(`[package] Created zero-dependency release archive -> ${zipPath} (${kb} KB)`);
