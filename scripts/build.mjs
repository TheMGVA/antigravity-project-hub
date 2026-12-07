import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { buildUiBundle } from "./build_ui.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const stripZodLocalesPlugin = {
  name: "strip-zod-locales",
  setup(build) {
    build.onResolve({ filter: /locales\/index\.js$|\/locales$/ }, (args) => {
      if (args.importer && args.importer.includes("zod")) {
        return { path: "zod-locales-stub", namespace: "zod-stub" };
      }
      return undefined;
    });
    build.onLoad({ filter: /.*/, namespace: "zod-stub" }, () => ({
      contents: 'export { default as en } from "./en.js"; export { default as zhCN } from "./zh-CN.js";',
      resolveDir: path.join(repoRoot, "node_modules", "zod", "v4", "locales"),
      loader: "js"
    }));
  }
};

export async function buildServerBundle() {
  const distDir = path.join(repoRoot, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, "server.mjs");
  const tmpPath = `${outPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;

  try {
    await esbuild.build({
      entryPoints: [path.join(repoRoot, "src", "server", "index.mjs")],
      outfile: tmpPath,
      bundle: true,
      platform: "node",
      format: "esm",
      target: ["node22"],
      minify: true,
      legalComments: "none",
      plugins: [stripZodLocalesPlugin],
      external: ["node:*"],
      banner: {
        js: [
          'import { createRequire as __hubCreateRequire } from "node:module";',
          "const require = __hubCreateRequire(import.meta.url);"
        ].join("\n")
      }
    });
    fs.renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }

  const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(`[build_server] Built zero-dependency MCP Server bundle -> ${outPath} (${kb} KB)`);
  return outPath;
}

export async function buildAll() {
  const uiPath = await buildUiBundle();
  const serverPath = await buildServerBundle();
  return { uiPath, serverPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildAll();
}
