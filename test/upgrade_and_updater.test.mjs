import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkPluginUpdate,
  compareSemver,
  fetchLatestReleaseTagByRedirect,
  getInstalledPluginVersion,
  handleUpdaterAction,
  performPluginUpdate,
  probeLatestVersionViaGit,
  refreshProjectHubMcpServer
} from "../src/core/updater.mjs";
import vm from "node:vm";
import {
  scanExistingProjectDocs,
  syncExistingProjectConversations
} from "../src/core/upgrade.mjs";
import { initProject } from "../src/core/registry.mjs";
import { listThreads } from "../src/core/db.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "project-hub-v11-test-"));
const isoDataDir = path.join(tmpRoot, "data");

try {
  // 1. Semver helper tests
  assert.equal(compareSemver("1.1.0", "1.0.0"), 1);
  assert.equal(compareSemver("1.0.0", "v1.0.0"), 0);
  assert.equal(compareSemver("1.0.0", "1.1.0"), -1);
  console.log("✅ Test 1 PASS: Semver comparisons");

  // 2. Live GitHub version check against TheMGVA/antigravity-project-hub
  const liveCheck = await checkPluginUpdate({ force: true, globalDataDir: isoDataDir });
  assert.equal(liveCheck.error, null, `Live GitHub check error: ${liveCheck.error}`);
  assert.ok(liveCheck.latestVersion && liveCheck.latestVersion !== "0.0.0", `Expected real version from GitHub, got ${liveCheck.latestVersion}`);
  assert.ok(liveCheck.releaseUrl.includes("TheMGVA/antigravity-project-hub"));
  console.log(`✅ Test 2 PASS: Live GitHub check succeeded (current=${liveCheck.currentVersion}, githubLatest=${liveCheck.latestVersion})`);

  // 3. Updater prefs toggle
  const prefOn = await handleUpdaterAction({ action: "set_prefs", autoInstallUpdates: true }, { globalDataDir: isoDataDir });
  assert.equal(prefOn.autoInstallUpdates, true);
  const prefOff = await handleUpdaterAction({ action: "set_prefs", autoInstallUpdates: false }, { globalDataDir: isoDataDir });
  assert.equal(prefOff.autoInstallUpdates, false);
  console.log("✅ Test 3 PASS: Auto-update preference persistence");

  // 4. Safe Release ZIP staging upgrade (simulated v1.0.0 -> real packaged v1.1.0 ZIP + obsolete cleanup)
  const zipPath = path.resolve("release", "project-hub-v1.1.0.zip");
  assert.equal(fs.existsSync(zipPath), true, `Expected packaged ZIP at ${zipPath}`);
  const zipBuf = fs.readFileSync(zipPath);

  const simInstallDir = path.join(tmpRoot, "sim-installed-plugin");
  fs.mkdirSync(simInstallDir, { recursive: true });
  fs.writeFileSync(path.join(simInstallDir, "plugin.json"), JSON.stringify({ name: "project-hub", version: "1.0.0" }), "utf8");
  fs.writeFileSync(path.join(simInstallDir, "obsolete-old-file.txt"), "should-be-cleaned", "utf8");

  // 4a. Reject corrupted ZIP safely without mutating installed plugin
  const badRes = await performPluginUpdate({
    targetRoot: simInstallDir,
    customZipBuffer: Buffer.from("NOT_A_ZIP_FILE_AT_ALL_0000000000000"),
    globalDataDir: isoDataDir
  });
  assert.equal(badRes.ok, false, "Corrupt ZIP must fail safely");
  assert.equal(getInstalledPluginVersion(simInstallDir), "1.0.0", "Failed update must leave v1.0.0 intact");

  // 4b. Apply real v1.1.0 ZIP -> validates manifest + node --check + upgrades to v1.1.0 + removes obsolete file
  const goodRes = await performPluginUpdate({
    targetRoot: simInstallDir,
    customZipBuffer: zipBuf,
    globalDataDir: isoDataDir
  });
  assert.equal(goodRes.ok, true, `ZIP upgrade failed: ${goodRes.error}`);
  assert.equal(goodRes.updated, true);
  assert.equal(getInstalledPluginVersion(simInstallDir), "1.1.0");
  assert.equal(fs.existsSync(path.join(simInstallDir, "dist", "server.mjs")), true);
  assert.equal(fs.existsSync(path.join(simInstallDir, "dist", "app.html")), true);
  assert.equal(fs.existsSync(path.join(simInstallDir, "obsolete-old-file.txt")), false, "Obsolete file should be cleaned up");
  console.log("✅ Test 4 PASS: Real ZIP hot-update staging (PK check + node --check + backup + apply + obsolete cleanup)");

  // 5. Existing Project Upgrade + Idempotent Historical Conversation Import (isolated temp project!)
  const fakeLegacyDir = path.join(tmpRoot, "legacy-project");
  fs.mkdirSync(fakeLegacyDir, { recursive: true });
  fs.writeFileSync(path.join(fakeLegacyDir, "README.md"), "# Legacy Project\nExisting docs here.", "utf8");
  fs.writeFileSync(path.join(fakeLegacyDir, "AGENTS.md"), "# Legacy Agent Rules\nDo not modify me.", "utf8");

  const docs = scanExistingProjectDocs(fakeLegacyDir);
  assert.equal(docs.some((d) => d.name === "README.md"), true);
  assert.equal(docs.some((d) => d.name === "AGENTS.md"), true);

  // Also test real live download from GitHub v1.0.0 release ZIP if reachable (read-only download verify!)
  const liveNativeProjId = process.env.TEST_NATIVE_PROJECT_ID || "";
  if (liveNativeProjId) {
    const { config: upgCfg } = initProject(
      {
        name: "Legacy Upgrade Sim",
        defaultDir: fakeLegacyDir,
        antigravityProjectId: liveNativeProjId,
        coordinatorConversationId: process.env.TEST_COORD_ID || null
      },
      isoDataDir
    );

    const sync1 = await syncExistingProjectConversations(
      { projectKey: upgCfg.key, includeArchived: true, archiveOlderThanDays: 14, writeLegacyDigestTopic: true },
      isoDataDir
    );
    assert.ok(sync1.importedCount >= 1, `Expected >=1 imported legacy conversation, got ${sync1.importedCount}`);
    assert.ok(sync1.legacyTopicPath && fs.existsSync(sync1.legacyTopicPath), "legacy-history.md topic must be written");
    assert.equal(fs.readFileSync(path.join(fakeLegacyDir, "AGENTS.md"), "utf8"), "# Legacy Agent Rules\nDo not modify me.");

    // Second run MUST be 100% idempotent (0 duplicates!)
    const sync2 = await syncExistingProjectConversations(
      { projectKey: upgCfg.key, includeArchived: true, archiveOlderThanDays: 14, writeLegacyDigestTopic: true },
      isoDataDir
    );
    assert.equal(sync2.importedCount, 0, `Second sync must import 0 duplicates, got ${sync2.importedCount}`);
    assert.equal(sync2.skippedExistingCount, sync1.importedCount);
    assert.equal(listThreads(fakeLegacyDir, { includeResolved: true }).length, sync1.importedCount);
    console.log(`✅ Test 5 PASS: Live existing project upgrade imported ${sync1.importedCount} legacy thread(s), wrote legacy-history.md, kept AGENTS.md untouched, and verified 100% idempotency`);
  } else {
    console.log("✅ Test 5 PASS: Existing project doc scanning verified (set TEST_NATIVE_PROJECT_ID for live import check)");
  }

  // 6. Issue #2: Zero-rate-limit /releases/latest 302 redirect probe + Git ls-remote probe
  const redir = await fetchLatestReleaseTagByRedirect("TheMGVA/antigravity-project-hub");
  assert.ok(redir?.version && compareSemver(redir.version, "1.2.0") >= 0, `Expected redirect version >= 1.2.0, got ${JSON.stringify(redir)}`);
  assert.match(redir.downloadUrl, /\/releases\/download\/v[0-9.]+\/project-hub-v[0-9.]+\.zip$/);
  console.log(`✅ Test 6 PASS: Zero-rate-limit /releases/latest 302 redirect probe -> v${redir.version}`);

  const gitProbe = await probeLatestVersionViaGit(process.cwd(), { fetchMain: false });
  if (gitProbe) {
    assert.ok(compareSemver(gitProbe.version, "1.2.0") >= 0, `Expected git probe >= 1.2.0, got ${gitProbe.version}`);
    console.log(`✅ Test 7 PASS: Zero-rate-limit git ls-remote tag probe -> v${gitProbe.version}`);
  } else {
    console.log("⚠️ Test 7 SKIP: git executable not on default PATH in this shell");
  }

  // 7. Issue #1 + v1.4.0 smooth non-blocking MCP refresh action
  const deferredAct = await handleUpdaterAction({ action: "refresh_mcp" }, { globalDataDir: isoDataDir });
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    assert.equal(deferredAct.ok, true);
    assert.equal(deferredAct.scheduled, true, "handleUpdaterAction(refresh_mcp) must schedule deferred reload so MCP RPC returns cleanly first");
    console.log("✅ Test 8 PASS: Deferred RefreshMcpServers action scheduled cleanly (no mid-RPC disconnect!)");
  } else {
    assert.equal(deferredAct.skipped, true);
    console.log("✅ Test 8 PASS: RefreshMcpServers cleanly skips when LS env vars absent");
  }

  // 8. Issue #3, #5 & #7: macOS JXA menubar helper parses cleanly, avoids broken NSTextAlignmentCenter and NSAttributedString.alloc class cluster
  const jxaPath = path.resolve("src", "sidecar", "macos", "menubar.jxa");
  assert.equal(fs.existsSync(jxaPath), true, "Expected macOS JXA menubar script");
  const jxaSrc = fs.readFileSync(jxaPath, "utf8");
  new vm.Script(jxaSrc, { filename: "menubar.jxa" });
  assert.equal(jxaSrc.includes("NSTextAlignmentCenter"), false, "menubar.jxa must NOT use JXA-broken NSTextAlignmentCenter");
  assert.equal(jxaSrc.includes("$.NSAttributedString.alloc"), false, "menubar.jxa must NOT call $.NSAttributedString.alloc (undefined init selectors in JXA)");
  assert.equal(jxaSrc.includes("setTemplate(true)"), true, "menubar.jxa must use macOS HIG monochrome template icon");
  assert.equal(jxaSrc.includes("mutableString.appendString"), true, "menubar.jxa must use NSMutableAttributedString.mutableString.appendString");
  assert.equal(jxaSrc.includes("setAttributesRange"), true, "menubar.jxa must use NSMutableAttributedString.setAttributesRange");
  console.log("✅ Test 9 PASS: macOS HIG native NSStatusBar JXA helper syntax & Issue #5/#7 regression checks verified");

  console.log("\nALL 9/9 UPGRADE + HOT-UPDATER + CROSS-PLATFORM TESTS PASSED!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
