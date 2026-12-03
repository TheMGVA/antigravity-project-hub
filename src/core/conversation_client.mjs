import { callDaemonEvent, readDaemonStatus } from "./queue.mjs";

export function getConversationServiceConfig() {
  const address = process.env.ANTIGRAVITY_LS_ADDRESS || "localhost:5387";
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || "";
  return { address, csrfToken, available: Boolean(csrfToken) };
}

export function isConversationApiAvailable(globalDataDir) {
  if (getConversationServiceConfig().available) return true;
  const ds = readDaemonStatus(globalDataDir);
  return Boolean(ds.alive && ds.status?.conversationServiceAvailable);
}

async function callConversationRpcDirect(method, body) {
  const { address, csrfToken } = getConversationServiceConfig();
  if (!csrfToken) {
    throw new Error("ANTIGRAVITY_CSRF_TOKEN is not available in this process environment");
  }
  const resp = await fetch(`http://${address}/product.v1.ConversationService/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": csrfToken
    },
    body: JSON.stringify(body || {})
  });
  const text = await resp.text();
  let parsed = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }
  if (!resp.ok) {
    throw new Error(`ConversationService/${method} HTTP ${resp.status}: ${JSON.stringify(parsed)}`);
  }
  return parsed;
}

export async function callConversationRpc(method, body, globalDataDir, extraEventFields = {}) {
  if (getConversationServiceConfig().available) {
    return callConversationRpcDirect(method, body);
  }
  // MCP Server has no CSRF token in env -> proxy cleanly through supervised hub-daemon sidecar!
  const res = await callDaemonEvent(
    { type: "conv_rpc", method, body: body || {}, ...extraEventFields },
    15000,
    globalDataDir
  );
  return res.result;
}

export async function createConversation({
  projectId,
  environmentId,
  title,
  model,
  tags,
  promptText,
  registerThread
}) {
  const body = {};
  if (projectId && projectId !== "outside-of-project") body.projectId = projectId;
  if (environmentId && body.projectId) body.environmentId = environmentId;
  if (title) body.title = title;
  if (model && model !== "inherit") body.model = model;
  if (tags && tags.length > 0) body.tags = tags;
  if (promptText) body.prompt = [{ text: promptText }];
  const extra = registerThread ? { registerThread } : {};
  const res = await callConversationRpc("CreateConversation", body, undefined, extra);
  return res.conversation || res;
}

export async function getConversation(conversationId) {
  const res = await callConversationRpc("GetConversation", { conversationId });
  return res.conversation || res;
}

export async function listConversations({
  projectId,
  parentConversationId,
  tags,
  pageSize = 50,
  includeArchived = false
} = {}) {
  const body = { pageSize, includeArchived };
  if (projectId) body.projectId = projectId;
  if (parentConversationId !== undefined) body.parentConversationId = parentConversationId;
  if (tags && tags.length > 0) body.tags = tags;
  const res = await callConversationRpc("ListConversations", body);
  return res.conversations || [];
}

export async function updateConversation(conversationId, annotations) {
  return callConversationRpc("UpdateConversation", {
    conversationId,
    annotations
  });
}

export async function deleteConversation(conversationId) {
  return callConversationRpc("DeleteConversation", { conversationId });
}
