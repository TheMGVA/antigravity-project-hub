import assert from "node:assert/strict";
import {
  createConversation,
  deleteConversation,
  getConversation,
  isConversationApiAvailable,
  updateConversation
} from "../src/core/conversation_client.mjs";
import { resolveGlobalDataDir } from "../src/core/paths.mjs";

// Simulate MCP Server environment: NO ANTIGRAVITY_CSRF_TOKEN in process.env!
delete process.env.ANTIGRAVITY_CSRF_TOKEN;
delete process.env.ANTIGRAVITY_LS_ADDRESS;

const globalDataDir = resolveGlobalDataDir();
assert.equal(isConversationApiAvailable(globalDataDir), true, "Daemon proxy must make ConversationService available without local CSRF token");

console.log("1. Proxying CreateConversation through hub-daemon (no local CSRF)...");
const created = await createConversation({
  title: "[Proxy Probe] Daemon RPC",
  model: "gemini-4-hydrogen-medium",
  tags: ["project-hub-probe"]
});
assert.ok(created?.id, "CreateConversation proxy must return conversation id");
console.log("   Created via daemon proxy:", created.id);

try {
  console.log("2. Proxying UpdateConversation (pin + rename)...");
  await updateConversation(created.id, { title: "[Proxy Probe] Pinned", pinned: true });

  console.log("3. Proxying GetConversation...");
  const fetched = await getConversation(created.id);
  assert.equal(fetched?.annotations?.pinned, true);
  assert.equal(fetched?.annotations?.title, "[Proxy Probe] Pinned");
  console.log("   Verified pinned & title via daemon proxy!");
} finally {
  console.log("4. Proxying DeleteConversation...");
  await deleteConversation(created.id);
}

console.log("LIVE NO-CSRF DAEMON PROXY TEST PASSED 100%!");
