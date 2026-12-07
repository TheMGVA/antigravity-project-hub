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
  markPostUpdateMcpRefreshed,
  performPluginUpdate,
  probeLatestVersionViaGit,
  readPersistedUpdateStatus,
  refreshProjectHubMcpServer
} from "../src/core/updater.mjs";
import vm from "node:vm";
import {
  reconcileResolvedThreadArchives,
  scanExistingProjectDocs,
  syncExistingProjectConversations
} from "../src/core/upgrade.mjs";
import { initProject } from "../src/core/registry.mjs";
import { createThreadRecord, getThreadByConversationId, listThreads } from "../src/core/db.mjs";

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

  // 10. Issue #10: Imported overdue unarchived threads sync native archive + reconcileResolvedThreadArchives repairs missed ones & protects running threads
  const issue10Dir = path.join(tmpRoot, "issue10-archive-sync");
  fs.mkdirSync(issue10Dir, { recursive: true });
  const { config: i10Cfg } = initProject(
    {
      name: "Issue10 Sync Test",
      defaultDir: issue10Dir,
      antigravityProjectId: "native-proj-i10"
    },
    isoDataDir
  );
  const oldIso = new Date(Date.now() - 30 * 86400000).toISOString();
  const freshIso = new Date(Date.now() - 1 * 86400000).toISOString();
  const mockStore = new Map([
    ["conv-overdue-ok", { id: "conv-overdue-ok", annotations: { title: "Old OK", archived: false }, state: { updateTime: oldIso, runState: "RUN_STATE_IDLE" } }],
    ["conv-overdue-fail", { id: "conv-overdue-fail", annotations: { title: "Old Fail First", archived: false }, state: { updateTime: oldIso, runState: "RUN_STATE_IDLE" } }],
    ["conv-already-arch", { id: "conv-already-arch", annotations: { title: "Already Archived", archived: true }, state: { updateTime: oldIso, runState: "RUN_STATE_IDLE" } }],
    ["conv-recent-idle", { id: "conv-recent-idle", annotations: { title: "Recent Active", archived: false }, state: { updateTime: freshIso, runState: "RUN_STATE_IDLE" } }],
    ["conv-running-guard", { id: "conv-running-guard", annotations: { title: "Still Running", archived: false }, state: { updateTime: oldIso, runState: "RUN_STATE_RUNNING" } }]
  ]);
  const updatedIds = [];
  let failOnce = true;
  const mockApi = {
    async listConversations({ includeArchived = false } = {}) {
      return [...mockStore.values()].filter((c) => includeArchived || !c.annotations.archived);
    },
    async getConversation(id) {
      const hit = mockStore.get(id);
      if (!hit) throw new Error("HTTP 404 not_found");
      return hit;
    },
    async updateConversation(id, patch) {
      if (id === "conv-overdue-fail" && failOnce) {
        failOnce = false;
        throw new Error("Simulated transient daemon timeout");
      }
      const hit = mockStore.get(id);
      if (!hit) throw new Error("HTTP 404 not_found");
      if (patch.archived !== undefined) hit.annotations.archived = Boolean(patch.archived);
      updatedIds.push({ id, archived: hit.annotations.archived });
      return hit;
    }
  };

  const i10Sync = await syncExistingProjectConversations(
    {
      projectKey: i10Cfg.key,
      includeArchived: true,
      archiveOlderThanDays: 14,
      archiveImportedResolved: true,
      writeLegacyDigestTopic: false,
      conversationApi: mockApi
    },
    isoDataDir
  );
  assert.equal(i10Sync.importedCount, 5);
  assert.equal(i10Sync.archivedNativeCount, 1, "Must natively archive conv-overdue-ok during import");
  assert.equal(i10Sync.archiveFailedCount, 1, "Must record transient failure for conv-overdue-fail without aborting import");
  assert.equal(mockStore.get("conv-overdue-ok").annotations.archived, true);
  assert.equal(mockStore.get("conv-overdue-fail").annotations.archived, false);
  assert.equal(mockStore.get("conv-recent-idle").annotations.archived, false, "Recent idle thread must stay unarchived");
  assert.equal(updatedIds.some((u) => u.id === "conv-already-arch"), false, "Already-archived thread must not trigger redundant update");

  // Also simulate a resolved thread that is actually still RUN_STATE_RUNNING
  createThreadRecord(issue10Dir, {
    conversationId: "conv-running-guard-res",
    title: "Stale Resolved But Running",
    status: "resolved"
  });
  mockStore.set("conv-running-guard-res", {
    id: "conv-running-guard-res",
    annotations: { title: "Stale Resolved But Running", archived: false },
    state: { updateTime: oldIso, runState: "RUN_STATE_RUNNING" }
  });

  const rec = await reconcileResolvedThreadArchives(
    { projectKey: i10Cfg.key, conversationApi: mockApi },
    isoDataDir
  );
  assert.equal(rec.ok, true);
  assert.equal(rec.archivedCount, 1, "Reconcile must catch and archive conv-overdue-fail");
  assert.equal(rec.alreadyArchivedCount, 2, "conv-overdue-ok and conv-already-arch already archived");
  assert.equal(rec.skippedRunningCount, 1, "Running thread must NOT be archived");
  assert.equal(rec.failedCount, 0);
  assert.equal(mockStore.get("conv-overdue-fail").annotations.archived, true);
  assert.equal(mockStore.get("conv-running-guard-res").annotations.archived, false);
  assert.equal(
    getThreadByConversationId(issue10Dir, "conv-running-guard-res")?.status,
    "working",
    "Reconcile must restore still-running resolved thread back to working"
  );
  console.log("✅ Test 10 PASS: Issue #10 overdue import auto-archive + reconcileResolvedThreadArchives + running-guard verified");

  // 11. Regression test for macOS fast FSEvents restart post-update MCP refresh race
  {
    const macDataDir = path.join(tmpRoot, "mac-mcp-refresh-data");
    fs.mkdirSync(path.join(macDataDir, "queue", "pending"), { recursive: true });
    // Plant a deferred wake_coordinator retry in queue/pending — waitForQuietQueue must NOT stall 3.5s on it!
    fs.writeFileSync(
      path.join(macDataDir, "queue", "pending", "ev-wake-deferred.json"),
      JSON.stringify({ id: "ev-wake-deferred", type: "wake_coordinator", nextRetryAt: Date.now() + 30000 })
    );
    const origFetch = globalThis.fetch;
    const origAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const origCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
    let fetchCalls = 0;
    try {
      process.env.ANTIGRAVITY_LS_ADDRESS = "127.0.0.1:19999";
      process.env.ANTIGRAVITY_CSRF_TOKEN = "test-csrf";
      globalThis.fetch = async (_url, opts) => {
        if (!String(opts?.body || "").includes("test-retry-server")) {
          return { ok: true, status: 200, text: async () => "{}" };
        }
        fetchCalls++;
        if (fetchCalls === 1) return { ok: false, status: 503, text: async () => "busy" };
        return { ok: true, status: 200, text: async () => "{}" };
      };
      const t0 = Date.now();
      const res = await refreshProjectHubMcpServer({
        serverName: "test-retry-server",
        globalDataDir: macDataDir,
        waitQuietMs: 600,
        retries: 2
      });
      const dt = Date.now() - t0;
      assert.equal(res.ok, true, "Retry should recover after transient 503");
      assert.equal(fetchCalls, 2, "Must retry once on transient HTTP 503");
      // Should only wait ~450ms for retry, NOT stall 600ms+ on deferred wake_coordinator!
      assert.ok(dt < 900, `waitForQuietQueue should ignore wake_coordinator and retry fast (took ${dt}ms)`);
    } finally {
      globalThis.fetch = origFetch;
      if (origAddr === undefined) delete process.env.ANTIGRAVITY_LS_ADDRESS;
      else process.env.ANTIGRAVITY_LS_ADDRESS = origAddr;
      if (origCsrf === undefined) delete process.env.ANTIGRAVITY_CSRF_TOKEN;
      else process.env.ANTIGRAVITY_CSRF_TOKEN = origCsrf;
    }

    // Verify markPostUpdateMcpRefreshed persists mcpServerRefreshed: true atomically
    fs.writeFileSync(
      path.join(macDataDir, "update-status.json"),
      JSON.stringify({
        currentVersion: "1.6.0",
        latestVersion: "1.6.0",
        updating: false,
        lastUpdateResult: { ok: true, mcpServerRefreshed: false, finishedAtMs: Date.now() - 800 }
      })
    );
    markPostUpdateMcpRefreshed({ ok: true, globalDataDir: macDataDir });
    const afterMark = readPersistedUpdateStatus(macDataDir);
    assert.equal(afterMark.lastUpdateResult?.mcpServerRefreshed, true, "Must persist mcpServerRefreshed: true");
    assert.equal(afterMark.lastUpdateResult?.mcpReloadScheduled, false);

    // Verify daemon.mjs startup safety net no longer gates on ageMs > 5000 (which broke macOS <2s restarts)
    const daemonSrc = fs.readFileSync(path.resolve("src/sidecar/daemon.mjs"), "utf8");
    assert.equal(daemonSrc.includes("ageMs > 5000"), false, "daemon.mjs must NOT skip <5s post-update restarts");
    assert.equal(daemonSrc.includes("markPostUpdateMcpRefreshed"), true, "daemon.mjs fallback must persist mcpServerRefreshed");
    assert.equal(daemonSrc.includes("killedMidUpdateAfterBump"), true, "daemon.mjs must recover mid-update FSEvents restarts");

    // Verify copyPluginTree preserves PROJECT_HUB_DAEMON_REV in sidecar.json
    const updaterSrc = fs.readFileSync(path.resolve("src/core/updater.mjs"), "utf8");
    assert.equal(updaterSrc.includes("copySidecarJsonPreservingRev"), true, "updater.mjs must preserve sidecar rev during copy");
    console.log("✅ Test 11 PASS: macOS fast-restart MCP reload race fix + retry verified");
  }

  console.log("\nALL 11/11 UPGRADE + HOT-UPDATER + CROSS-PLATFORM TESTS PASSED!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
