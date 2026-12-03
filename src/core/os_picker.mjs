import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const PICKER_TIMEOUT_MS = 180_000; // 3 minutes for user to browse folders comfortably

function runExecFile(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        encoding: "utf8",
        timeout: PICKER_TIMEOUT_MS,
        windowsHide: true,
        ...opts
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? err.code : 0,
          stdout: String(stdout || "").trim(),
          stderr: String(stderr || "").trim(),
          error: err ? err.message : null
        });
      }
    );
  });
}

function normalizePickedPath(rawPath) {
  const cleaned = String(rawPath || "")
    .replace(/\r?\n/g, "")
    .trim();
  if (!cleaned) return "";
  // Strip trailing slash except drive roots like C:\ or /
  if (cleaned.length > 1 && !/^[A-Za-z]:[\\/]$/.test(cleaned)) {
    return cleaned.replace(/[\\/]+$/, "");
  }
  return cleaned;
}

/**
 * Open the native OS Folder Picker dialog so the user can select ANY directory on their computer.
 * - Windows: modern Explorer IFileOpenDialog (FOS_PICKFOLDERS) via pick_folder.ps1
 * - macOS: native Finder `choose folder` via osascript
 * - Linux: zenity / kdialog
 */
export async function pickLocalFolder({ title = "选择要附加的文件夹", initialDir = "", pluginRoot = "" } = {}) {
  const safeTitle = String(title || "选择文件夹").slice(0, 100);
  const validInit = initialDir && fs.existsSync(initialDir) ? initialDir : "";

  if (process.platform === "win32") {
    const psExe = path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    const candidates = [
      pluginRoot ? path.join(pluginRoot, "src", "sidecar", "pick_folder.ps1") : "",
      path.resolve("src", "sidecar", "pick_folder.ps1")
    ].filter(Boolean);
    const scriptPath = candidates.find((p) => fs.existsSync(p));
    if (!scriptPath) {
      return { ok: false, cancelled: false, error: "未找到 Windows 文件夹选择器脚本 pick_folder.ps1" };
    }
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
      "-Title",
      safeTitle
    ];
    if (validInit) {
      args.push("-InitialDir", validInit);
    }
    const res = await runExecFile(psExe, args);
    const picked = normalizePickedPath(res.stdout);
    if (!picked) {
      return { ok: true, cancelled: true, path: "", label: "" };
    }
    return {
      ok: true,
      cancelled: false,
      path: picked,
      label: `${path.basename(picked) || picked}/`
    };
  }

  if (process.platform === "darwin") {
    const appleScript = [
      "on run argv",
      "  set pTitle to item 1 of argv",
      "  set initPath to item 2 of argv",
      "  try",
      '    if initPath is not "" then',
      "      set chosen to choose folder with prompt pTitle default location (POSIX file initPath)",
      "    else",
      "      set chosen to choose folder with prompt pTitle",
      "    end if",
      "    return POSIX path of chosen",
      "  on error number -128",
      '    return ""',
      "  end try",
      "end run"
    ].join("\n");

    const res = await runExecFile("/usr/bin/osascript", ["-e", appleScript, "--", safeTitle, validInit]);
    const picked = normalizePickedPath(res.stdout);
    if (!picked) {
      return { ok: true, cancelled: true, path: "", label: "" };
    }
    return {
      ok: true,
      cancelled: false,
      path: picked,
      label: `${path.basename(picked) || picked}/`
    };
  }

  // Linux fallback: zenity -> kdialog
  const zenArgs = ["--file-selection", "--directory", `--title=${safeTitle}`];
  if (validInit) zenArgs.push(`--filename=${validInit.replace(/\/?$/, "/")}`);
  let res = await runExecFile("zenity", zenArgs);
  if (!res.ok && /ENOENT/i.test(String(res.error || ""))) {
    res = await runExecFile("kdialog", ["--getexistingdirectory", validInit || ".", "--title", safeTitle]);
  }
  const picked = normalizePickedPath(res.stdout);
  if (!picked) {
    return { ok: true, cancelled: true, path: "", label: "" };
  }
  return {
    ok: true,
    cancelled: false,
    path: picked,
    label: `${path.basename(picked) || picked}/`
  };
}
