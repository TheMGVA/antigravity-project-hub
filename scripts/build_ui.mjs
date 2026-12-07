import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

export async function buildUiBundle() {
  const rawCss = fs.readFileSync(path.join(repoRoot, "src", "ui", "styles.css"), "utf8");
  const cssBuilt = await esbuild.transform(rawCss, {
    loader: "css",
    minify: true,
    legalComments: "none"
  });
  const css = cssBuilt.code;
  const built = await esbuild.build({
    entryPoints: [path.join(repoRoot, "src", "ui", "app.js")],
    bundle: true,
    format: "iife",
    target: ["chrome120"],
    minify: true,
    legalComments: "none",
    drop: ["debugger"],
    write: false
  });
  const js = built.outputFiles[0].text;

  // Escape </style, </script, and <!-- safely inside inline style/script blocks
  const safeCss = css.replace(/<\/style/gi, "<\\/style");
  const safeJs = js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Project Hub</title>
<style>${safeCss}</style>
</head>
<body>
<div id="app"></div>
<div id="toast-root"></div>
<script>${safeJs}</script>
</body>
</html>
`;

  const distDir = path.join(repoRoot, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, "app.html");
  const tmpPath = `${outPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmpPath, html, "utf8");
    fs.renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
  const kb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
  console.log(`[build_ui] Built self-contained MCP App HTML -> ${outPath} (${kb} KB)`);
  return outPath;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildUiBundle();
}
