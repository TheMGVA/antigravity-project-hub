import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { enqueueEvent, getQueuePaths, readDaemonStatus } from "../src/core/queue.mjs";
import {
  createConversation,
  deleteConversation,
  getConversation
} from "../src/core/conversation_client.mjs";
import { readJsonSafe, resolveGlobalDataDir } from "../src/core/paths.mjs";

const globalDataDir = resolveGlobalDataDir();
const q = getQueuePaths(globalDataDir);

async function waitEvent(id, timeoutMs = 30000) {
  const donePath = path.join(q.done, `${id}.json`);
  const failPath = path.join(q.failed, `${id}.json`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(donePath)) return { ok: true, data: readJsonSafe(donePath) };
    if (fs.existsSync(failPath)) return { ok: false, data: readJsonSafe(failPath) };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { ok: false, timeout: true };
}

function readTranscriptLines(convId) {
  const tp = path.join(
    os.homedir(),
    ".gemini",
    "antigravity",
    "brain",
    convId,
    ".system_generated",
    "logs",
    "transcript.jsonl"
  );
  if (!fs.existsSync(tp)) return [];
  return fs
    .readFileSync(tp, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

console.log("1. Checking daemon heartbeat...");
const ds = readDaemonStatus(globalDataDir);
console.log("   alive=", ds.alive, "pid=", ds.status?.pid);
if (!ds.alive) throw new Error("hub-daemon is not alive");

console.log("2. Creating initialized throwaway conversation (Turn 1)...");
const conv = await createConversation({
  title: "[Phase1 Wakeup Probe v2]",
  model: "flash_lite",
  tags: ["project-hub-probe"],
  promptText: "Reply with exactly one word: READY"
});
const convId = conv.id;
console.log("   created:", convId);

try {
  // Wait for Turn 1 to finish
  let baseUpdateTime = "";
  for (let i = 0; i < 30; i++) {
    const cur = await getConversation(convId);
    const lines = readTranscriptLines(convId);
    const rs = cur?.state?.runState;
    if (i % 3 === 0 || (rs === "RUN_STATE_IDLE" && lines.length >= 2)) {
      console.log(`   turn1[${i}] runState=${rs} lines=${lines.length} updateTime=${cur?.state?.updateTime}`);
    }
    if (rs === "RUN_STATE_IDLE" && lines.length >= 2) {
      baseUpdateTime = cur?.state?.updateTime || "";
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const baseLines = readTranscriptLines(convId);
  console.log("   Turn 1 done! baseLines=", baseLines.length, "last=", baseLines.at(-1)?.content);

  // Now send agentapi send-message via hub-daemon!
  console.log("3. Enqueueing wake_coordinator via hub-daemon...");
  const wake = enqueueEvent(
    {
      type: "wake_coordinator",
      projectKey: null,
      projectName: "Phase1Probe",
      coordinatorConversationId: convId,
      title: "Thread Completion Probe",
      message: "AUTOMATED CALLBACK: Reply with exactly one word: WAKEUP_OK",
      force: true
    },
    globalDataDir
  );

  const wakeRes = await waitEvent(wake.id, 30000);
  console.log("   wake event ok=", wakeRes.ok, "status=", wakeRes.data?.result?.status);
  if (!wakeRes.ok) throw new Error("wake_coordinator failed");

  console.log("4. Polling target conversation for automatic Turn 2 wakeup...");
  let wokeReply = null;
  for (let i = 0; i < 25; i++) {
    const cur = await getConversation(convId);
    const lines = readTranscriptLines(convId);
    const rs = cur?.state?.runState;
    const newLines = lines.slice(baseLines.length);
    const plannerReply = newLines.find((x) => x.type === "PLANNER_RESPONSE" && typeof x.content === "string");
    console.log(
      `   turn2[${i}] runState=${rs} newLines=${newLines.length} types=${newLines.map((x) => x.type).join(",")}`
    );
    if (plannerReply) {
      wokeReply = plannerReply.content;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log("   AUTO-WAKEUP REPLY:", JSON.stringify(wokeReply));
  if (!wokeReply) throw new Error("Conversation did not auto-reply on agentapi send-message");
  console.log("PHASE 1 LIVE AUTO-WAKEUP VERIFIED 100%!");
} finally {
  console.log("5. Cleaning up throwaway conversation...");
  await deleteConversation(convId);
  console.log("   Deleted", convId);
}
