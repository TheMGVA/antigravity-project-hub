import { callDaemonEvent, readDaemonStatus } from "./queue.mjs";

const DIRECT_RPC_TIMEOUT_MS = 12_000;

export function getConversationServiceConfig() {
  const address = String(process.env.ANTIGRAVITY_LS_ADDRESS || "localhost:5387").trim() || "localhost:5387";
  const csrfToken = String(process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  return { address, csrfToken, available: Boolean(csrfToken) };
}

export function isConversationApiAvailable(globalDataDir) {
  if (getConversationServiceConfig().available) return true;
  const ds = readDaemonStatus(globalDataDir);
  return Boolean(ds.alive && ds.status?.conversationServiceAvailable);
}

export async function callConversationRpcDirect(method, body, timeoutMs = DIRECT_RPC_TIMEOUT_MS) {
  const { address, csrfToken } = getConversationServiceConfig();
  if (!csrfToken) {
    throw new Error("ANTIGRAVITY_CSRF_TOKEN is not available in this process environment");
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const resp = await fetch(`http://${address}/product.v1.ConversationService/${method}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrfToken
      },
      body: JSON.stringify(body || {}),
      signal: ctrl.signal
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
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`ConversationService/${method} timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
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
  return res?.result || {};
}

export async function createConversation({
  projectId,
  environmentId,
  title,
  model,
  tags,
  promptText,
  registerThread,
  globalDataDir
}) {
  const body = {};
  if (projectId && projectId !== "outside-of-project") body.projectId = projectId;
  if (environmentId && body.projectId) body.environmentId = environmentId;
  if (title) body.title = title;
  if (model && model !== "inherit") body.model = model;
  if (tags && tags.length > 0) body.tags = tags;
  if (promptText) body.prompt = [{ text: promptText }];
  const extra = registerThread ? { registerThread } : {};
  const res = await callConversationRpc("CreateConversation", body, globalDataDir, extra);
  return res?.conversation || res;
}

export async function getConversation(conversationId, globalDataDir) {
  const res = await callConversationRpc("GetConversation", { conversationId }, globalDataDir);
  return res?.conversation || res;
}

export async function listConversationsPage({
  projectId,
  parentConversationId,
  tags,
  pageSize = 50,
  pageToken,
  includeArchived = false,
  globalDataDir
} = {}) {
  const body = { pageSize, includeArchived };
  if (projectId) body.projectId = projectId;
  if (parentConversationId !== undefined) body.parentConversationId = parentConversationId;
  if (tags && tags.length > 0) body.tags = tags;
  if (pageToken) body.pageToken = pageToken;
  const res = await callConversationRpc("ListConversations", body, globalDataDir);
  return {
    conversations: Array.isArray(res?.conversations) ? res.conversations : [],
    nextPageToken: res?.nextPageToken || ""
  };
}

export async function listConversations({
  projectId,
  parentConversationId,
  tags,
  pageSize = 50,
  pageToken,
  includeArchived = false,
  globalDataDir
} = {}) {
  const { conversations } = await listConversationsPage({
    projectId,
    parentConversationId,
    tags,
    pageSize,
    pageToken,
    includeArchived,
    globalDataDir
  });
  return conversations;
}

export async function updateConversation(conversationId, annotations, globalDataDir) {
  return callConversationRpc(
    "UpdateConversation",
    {
      conversationId,
      annotations
    },
    globalDataDir
  );
}

export async function deleteConversation(conversationId, globalDataDir) {
  return callConversationRpc("DeleteConversation", { conversationId }, globalDataDir);
}
