import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

const app = new App({ name: "Project Hub", version: "1.2.0" }, {});

const BUILTIN_MODEL_GROUPS = [
  {
    group: "Gemini 4 Neon",
    models: [
      { value: "gemini-4-neon-xhigh", label: "Gemini 4 Neon · Extra High" },
      { value: "gemini-4-neon-high", label: "Gemini 4 Neon · High" },
      { value: "gemini-4-neon-medium", label: "Gemini 4 Neon · Medium" },
      { value: "gemini-4-neon-low", label: "Gemini 4 Neon · Low" }
    ]
  },
  {
    group: "Gemini 4 Carbon",
    models: [
      { value: "gemini-4-carbon-high", label: "Gemini 4 Carbon · High" },
      { value: "gemini-4-carbon-medium", label: "Gemini 4 Carbon · Medium" },
      { value: "gemini-4-carbon-low", label: "Gemini 4 Carbon · Low" }
    ]
  },
  {
    group: "Gemini 4 Hydrogen",
    models: [
      { value: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen · Extra High" },
      { value: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen · High" },
      { value: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen · Medium" },
      { value: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen · Low" }
    ]
  },
  {
    group: "编排器（仅适合讨论串）",
    threadsOnly: true,
    models: [
      { value: "gemini-pro-orchestrator-neon", label: "编排器 · Gemini 4 Neon" },
      { value: "gemini-pro-orchestrator", label: "编排器 · Gemini 4 Carbon" },
      { value: "gemini-pro-orchestrator-argon", label: "编排器 · Gemini 4 Argon" }
    ]
  },
  {
    group: "Claude Opus 5.5",
    models: [
      { value: "claude-opus-5-5-high", label: "Claude Opus 5.5 · High" },
      { value: "claude-opus-5-5-medium", label: "Claude Opus 5.5 · Medium" },
      { value: "claude-opus-5-5-low", label: "Claude Opus 5.5 · Low" }
    ]
  },
  {
    group: "Claude Sonnet 5.5",
    models: [
      { value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 · High" },
      { value: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 · Medium" },
      { value: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 · Low" }
    ]
  }
];

const BUILTIN_MODELS = BUILTIN_MODEL_GROUPS.flatMap((g) => g.models);

function formatModelLabel(modelId) {
  if (!modelId || modelId === "inherit") return "";
  const hit = BUILTIN_MODELS.find((m) => m.value === modelId);
  return hit ? hit.label : modelId;
}

const CRON_PRESETS = [
  { cron: "*/30 * * * *", label: "每 30 分钟 (*/30 * * * *)" },
  { cron: "0 * * * *", label: "每小时整点 (0 * * * *)" },
  { cron: "0 9 * * *", label: "每天 09:00 (0 9 * * *)" },
  { cron: "0 20 * * *", label: "每天 20:00 (0 20 * * *)" },
  { cron: "0 9 * * 1-5", label: "工作日 09:00 (0 9 * * 1-5)" },
  { cron: "0 9 * * 1", label: "每周一 09:00 (0 9 * * 1)" }
];

function renderModelPicker(
  selectId,
  customInputId,
  currentVal,
  defaultOptionLabel,
  extraPresets = [],
  { includeOrchestrator = true } = {}
) {
  const val = currentVal || "";
  const visibleGroups = includeOrchestrator
    ? BUILTIN_MODEL_GROUPS
    : BUILTIN_MODEL_GROUPS.filter((g) => !g.threadsOnly);
  const visibleBuiltins = visibleGroups.flatMap((g) => g.models);
  const customOnly = (extraPresets || [])
    .filter((x) => x && !BUILTIN_MODELS.some((b) => b.value === x))
    .map((x) => ({ value: x, label: `自定义：${x}` }));
  const allOptions = [...visibleBuiltins, ...customOnly];
  const isKnown = !val || val === "inherit" || allOptions.some((o) => o.value === val);
  const selectedOpt = isKnown ? (val === "inherit" ? "" : val) : "__custom__";

  return `
    <div style="display:flex;flex-direction:column;gap:5px;width:100%;">
      <select id="${selectId}" data-model-custom="${customInputId}">
        <option value="" ${selectedOpt === "" ? "selected" : ""}>${esc(defaultOptionLabel)}</option>
        ${visibleGroups
          .map(
            (g) => `
          <optgroup label="${esc(g.group)}">
            ${g.models
              .map(
                (o) =>
                  `<option value="${esc(o.value)}" ${selectedOpt === o.value ? "selected" : ""}>${esc(o.label)}</option>`
              )
              .join("")}
          </optgroup>`
          )
          .join("")}
        ${
          customOnly.length > 0
            ? `<optgroup label="已保存的自定义模型">
                ${customOnly
                  .map(
                    (o) =>
                      `<option value="${esc(o.value)}" ${selectedOpt === o.value ? "selected" : ""}>${esc(o.label)}</option>`
                  )
                  .join("")}
              </optgroup>`
            : ""
        }
        <option value="__custom__" ${selectedOpt === "__custom__" ? "selected" : ""}>✎ 自定义模型 ID…</option>
      </select>
      <input
        type="text"
        id="${customInputId}"
        value="${esc(isKnown ? "" : val)}"
        placeholder="输入精确模型 ID，例如 gemini-4-neon-xhigh 或 claude-opus-5-5-medium"
        style="display:${selectedOpt === "__custom__" ? "block" : "none"};"
      />
    </div>
  `;
}

function readModelPickerValue(selectId, customInputId, emptyFallback = "inherit") {
  const sel = document.getElementById(selectId)?.value ?? "";
  if (sel === "__custom__") {
    const custom = document.getElementById(customInputId)?.value.trim();
    return custom || emptyFallback;
  }
  return sel || emptyFallback;
}

const state = {
  snapshot: null,
  activeKey: null,
  activeTab: "threads", // "threads" | "context" | "memory" | "dash:<id>"
  settingsSubTab: "memory", // "memory" | "routines" | "general" | "env" | "advanced"
  searchThreads: "",
  showResolved: false,
  showNewThread: false,
  showNewProject: false,
  showNewRoutine: false,
  showTabMenu: false,
  editingRoutineId: null,
  confirmUnregisterKey: null,
  detectedNative: null,
  checkingUpdate: false,
  installingUpdate: false,
  syncingLegacy: false,
  // In-panel thread conversation viewer state
  activeThreadId: null,
  threadDetail: null,
  threadLoading: false,
  threadSending: false,
  threadDraft: "",
  threadPendingBubble: null,
  lastThreadSig: "",
  // Context browser state
  browseDir: null,
  browseEntries: [],
  browseError: "",
  // Memory editor state
  editingTopic: null, // null | "MEMORY.md" | "<filename>"
  editingContent: "",
  showNewTopic: false,
  // Dashboard live cache
  dashboardsById: {},
  activeDashSection: null,
  // Toast feedback (rendered independently to #toast-root so it NEVER resets open forms!)
  toast: "",
  toastTimer: null,
  lastSnapSig: "",
  // Host capabilities
  caps: {}
};

function renderToast() {
  const el = document.getElementById("toast-root");
  if (!el) return;
  el.innerHTML = state.toast ? `<div class="toast-msg">${esc(state.toast)}</div>` : "";
}

function showToast(msg) {
  state.toast = msg;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toast = "";
    renderToast();
  }, 2800);
  renderToast();
}

function isUserEditingOrFormOpen() {
  if (
    state.showNewRoutine ||
    state.showTabMenu ||
    state.showNewThread ||
    state.showNewProject ||
    state.showNewTopic ||
    state.editingTopic ||
    (state.activeTab === "threads" && state.activeThreadId)
  ) {
    return true;
  }
  const activeEl = document.activeElement;
  if (
    activeEl &&
    (activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT" || activeEl.tagName === "SELECT")
  ) {
    return true;
  }
  // Keep inline instructions / settings textareas undisturbed while user is on editable settings tabs
  if (state.activeTab === "memory" && (state.settingsSubTab === "memory" || state.settingsSubTab === "general")) {
    return true;
  }
  return false;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function relTime(iso) {
  if (!iso) return "";
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min}分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时前`;
  const day = Math.floor(hr / 24);
  return `${day}天前`;
}

function formatClockTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatTokenSummary(usage) {
  if (!usage) return "";
  const total =
    (Number(usage.inputTokens) || 0) +
    (Number(usage.cacheReadTokens) || 0) +
    (Number(usage.outputTokens) || 0);
  if (total <= 0) return "";
  if (total >= 1000000) return `${(total / 1000000).toFixed(1)}M tokens`;
  if (total >= 1000) return `${(total / 1000).toFixed(1)}k tokens`;
  return `${total} tokens`;
}

function fileUriToLocalPath(uri) {
  try {
    let p = decodeURIComponent(String(uri || "").replace(/^file:\/\//i, ""));
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
    return p.split("#")[0];
  } catch {
    return String(uri || "").replace(/^file:\/\/\/?/i, "").split("#")[0];
  }
}

function renderInlineMarkdown(escapedLine, proj) {
  const threads = proj?.threads || [];
  let s = escapedLine;
  // Inline code spans first using placeholder tokens so other rules don't touch code
  const codeTokens = [];
  s = s.replace(/`([^`\n]+)`/g, (_, inner) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="md-code">${inner}</code>`);
    return `@@CODE_${idx}@@`;
  });
  // Markdown links: [label](file:///...) and [label](conversation://...)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    if (/^file:\/\//i.test(href)) {
      const localPath = fileUriToLocalPath(href);
      return `<a class="md-file-link" data-act="open-file" data-path="${esc(localPath)}" title="在侧边栏打开 ${esc(localPath)}">${label}</a>`;
    }
    if (/^conversation:\/\//i.test(href)) {
      const cid = href.replace(/^conversation:\/\//i, "").trim();
      const matched = threads.find((t) => t.conversationId === cid);
      if (matched) {
        return `<span class="md-conv-chip" data-act="open-thread" data-tid="${esc(matched.id)}" title="在面板内查看讨论串">💬 ${label}</span>`;
      }
      return `<span class="md-conv-chip" data-act="copy-conv" data-cid="${esc(cid)}" data-title="${esc(label)}" title="点击复制直达链接">💬 ${label}</span>`;
    }
    return `<strong>${label}</strong>`;
  });
  // Bold **text**
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Restore inline code tokens
  s = s.replace(/@@CODE_(\d+)@@/g, (_, idx) => codeTokens[Number(idx)] || "");
  return s;
}

function renderSimpleMarkdown(rawText, proj) {
  const src = String(rawText || "").replace(/\r\n/g, "\n");
  if (!src.trim()) return "";

  const segments = [];
  const fenceRe = /```[^\n]*\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    if (m.index > lastIdx) {
      segments.push({ type: "text", content: src.slice(lastIdx, m.index) });
    }
    segments.push({ type: "code", content: m[1] });
    lastIdx = fenceRe.lastIndex;
  }
  if (lastIdx < src.length) {
    segments.push({ type: "text", content: src.slice(lastIdx) });
  }

  const out = [];
  for (const seg of segments) {
    if (seg.type === "code") {
      out.push(`<pre class="md-pre"><code>${esc(seg.content.replace(/\n$/, ""))}</code></pre>`);
      continue;
    }
    const lines = seg.content.split("\n");
    let inUl = false;
    let inOl = false;
    const closeLists = () => {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inOl) { out.push("</ol>"); inOl = false; }
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        closeLists();
        continue;
      }
      const hMatch = line.match(/^#{1,4}\s+(.+)$/);
      if (hMatch) {
        closeLists();
        out.push(`<div class="md-h">${renderInlineMarkdown(esc(hMatch[1]), proj)}</div>`);
        continue;
      }
      const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        out.push(`<li>${renderInlineMarkdown(esc(ulMatch[1]), proj)}</li>`);
        continue;
      }
      const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${renderInlineMarkdown(esc(olMatch[1]), proj)}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${renderInlineMarkdown(esc(line), proj)}</p>`);
    }
    closeLists();
  }
  return `<div class="md-body">${out.join("")}</div>`;
}

function toFileUri(winPath) {
  const norm = String(winPath || "").replace(/\\/g, "/");
  return norm.startsWith("/") ? `file://${encodeURI(norm)}` : `file:///${encodeURI(norm)}`;
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const diff = Math.ceil((target.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0)) / 86400000);
  return diff;
}

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const errText = res.content?.[0]?.text || "Tool call failed";
    throw new Error(errText);
  }
  if (res?.structuredContent) return res.structuredContent;
  const txt = res?.content?.[0]?.text;
  try {
    return txt ? JSON.parse(txt) : {};
  } catch {
    return { text: txt };
  }
}

async function sendToCoordinator(text, title = "Project Hub") {
  if (state.caps?.message) {
    const res = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text }]
    });
    if (!res?.isError) {
      showToast("已发送到当前协调者对话");
      return true;
    }
  }
  if (state.activeKey) {
    await callTool("app_wake_coordinator", {
      projectKey: state.activeKey,
      title,
      message: text
    });
    showToast("已通过守护进程投递给项目协调者");
    return true;
  }
  showToast("未绑定协调者对话，请先在项目设置中绑定");
  return false;
}

async function openLocalFileInSidePane(filePath) {
  try {
    const res = await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri: toFileUri(filePath) }
      },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
    if (res?.isError) {
      showToast("当前视图不支持侧栏打开文件（请在侧边栏模式使用）");
    }
  } catch {
    showToast("当前视图不支持直接打开本地文件，已复制路径");
    try {
      await navigator.clipboard.writeText(filePath);
    } catch {}
  }
}

async function attachFileToContext(filePath) {
  if (!state.caps?.updateModelContext) {
    showToast("当前全屏视图不支持挂载上下文，请在右侧边栏模式使用");
    return;
  }
  try {
    const data = await callTool("app_read_file_preview", {
      projectKey: state.activeKey,
      filePath
    });
    if (data.binary) {
      showToast(`「${data.name}」为二进制文件，请直接复制路径让模型用工具读取`);
      try { await navigator.clipboard.writeText(data.path || filePath); } catch {}
      return;
    }
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: `### 附加项目文件：${data.name} (${data.path})\n\n${data.content}`
        }
      ]
    });
    showToast(`已挂载「${data.name}」到下一条消息上下文`);
  } catch (e) {
    showToast(`挂载失败：${e.message}`);
  }
}

async function refreshSnapshot(selectKey = null, { fromPoll = false } = {}) {
  try {
    const key = selectKey || state.activeKey || undefined;
    const snap = await callTool("app_snapshot", key ? { projectKey: key } : {});
    applySnapshot(snap, { fromPoll });
  } catch (e) {
    console.error("refreshSnapshot failed:", e);
  }
}

function applySnapshot(snap, { fromPoll = false } = {}) {
  if (!snap) return;
  const sig = JSON.stringify(snap);
  if (fromPoll && sig === state.lastSnapSig) {
    if (state.activeTab.startsWith("dash:") && state.activeKey) {
      refreshDashboard(state.activeTab.slice(5), true);
    }
    return;
  }
  state.lastSnapSig = sig;
  state.snapshot = snap;
  state.activeKey = snap.activeKey;
  if (snap.requestedTab) {
    state.activeTab = snap.requestedTab;
  }
  // Keep browseDir aligned when switching project
  const proj = snap.activeProject?.config;
  if (proj && (!state.browseDir || !state.browseDir.toLowerCase().includes(proj.defaultDir.toLowerCase().slice(0, 6)))) {
    state.browseDir = null;
  }
  render();
  if (state.activeTab.startsWith("dash:") && state.activeKey) {
    const dashId = state.activeTab.slice(5);
    refreshDashboard(dashId, true);
  }
}

async function refreshDashboard(dashId, silent = false) {
  if (!state.activeKey) return;
  try {
    const res = await callTool("app_get_dashboard", {
      projectKey: state.activeKey,
      dashboardId: dashId
    });
    if (res?.dashboard) {
      const prev = state.dashboardsById[dashId];
      state.dashboardsById[dashId] = res.dashboard;
      if (!state.activeDashSection && res.dashboard.sections?.[0]?.id) {
        state.activeDashSection = res.dashboard.sections[0].id;
      }
      if (!silent || prev?.version !== res.dashboard.version || prev?.updatedAt !== res.dashboard.updatedAt) {
        render();
      }
    }
  } catch (e) {
    if (!silent) showToast(`加载看板失败：${e.message}`);
  }
}

async function loadFolder(dirPath) {
  if (!state.activeKey) return;
  state.browseError = "";
  try {
    const res = await callTool("app_browse_folder", {
      projectKey: state.activeKey,
      dirPath
    });
    state.browseDir = res.dir;
    state.browseEntries = res.entries || [];
    render();
  } catch (e) {
    state.browseError = e.message;
    render();
  }
}

function scrollThreadChatToBottom() {
  requestAnimationFrame(() => {
    const el = document.getElementById("thread-chat-body");
    if (el) el.scrollTop = el.scrollHeight;
  });
}

async function openThreadDetail(threadId) {
  if (!threadId || !state.activeKey) return;
  state.activeTab = "threads";
  state.activeThreadId = threadId;
  state.threadLoading = true;
  state.threadPendingBubble = null;
  state.lastThreadSig = "";
  render();
  await refreshThreadDetail(threadId, { scrollToBottom: true });
}

function closeThreadDetail() {
  state.activeThreadId = null;
  state.threadDetail = null;
  state.threadLoading = false;
  state.threadPendingBubble = null;
  state.lastThreadSig = "";
  render();
}

async function refreshThreadDetail(threadId, { fromPoll = false, scrollToBottom = false } = {}) {
  if (!threadId || !state.activeKey) return;
  try {
    const res = await callTool("app_get_thread_transcript", {
      projectKey: state.activeKey,
      threadId
    });
    // Ignore stale response if user already navigated away or switched threads
    if (state.activeThreadId !== threadId) return;

    const nextSig = [
      res?.transcript?.signature || "",
      res?.thread?.status || "",
      res?.liveRunState || "",
      res?.thread?.updatedAt || ""
    ].join("|");

    // Clear optimistic pending bubble once real transcript advances
    if (state.threadPendingBubble && state.lastThreadSig && res?.transcript?.signature && res.transcript.signature !== state.threadPendingBubble.baseSig) {
      state.threadPendingBubble = null;
    }

    const changed = nextSig !== state.lastThreadSig;
    state.threadDetail = res;
    state.threadLoading = false;
    state.lastThreadSig = nextSig;

    if (fromPoll && !changed) return;

    // Targeted DOM update during background poll so textarea focus & IME typing are NEVER disturbed
    const chatBody = document.getElementById("thread-chat-body");
    if (fromPoll && chatBody) {
      const wasNearBottom = chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight < 90;
      const proj = state.snapshot?.activeProject;
      chatBody.innerHTML = renderThreadChatItems(res, proj);
      const statusBadge = document.getElementById("tv-live-status");
      if (statusBadge) {
        statusBadge.innerHTML = renderThreadLiveBadge(res);
      }
      if (wasNearBottom) {
        chatBody.scrollTop = chatBody.scrollHeight;
      }
      return;
    }

    render();
    if (scrollToBottom) {
      scrollThreadChatToBottom();
    }
  } catch (e) {
    state.threadLoading = false;
    if (!fromPoll) {
      showToast(`加载讨论串对话失败：${e.message}`);
      render();
    }
  }
}

// ============================================================================
// RENDER FUNCTIONS
// ============================================================================

function renderSidebar() {
  const snap = state.snapshot;
  const projects = snap?.projects || [];
  return `
    <aside class="rail">
      <div class="rail-header">
        <div class="rail-brand">
          <span class="dot ${snap?.daemon?.alive ? "green" : "gray"}"></span>
          <span>Project Hub</span>
        </div>
        <button class="xs" data-act="toggle-new-proj" title="新建项目">＋</button>
      </div>
      <div class="rail-list">
        ${
          projects.length === 0
            ? `<div class="tiny" style="padding:10px 6px;">暂无项目，点击右上角 ＋ 初始化本地目录。</div>`
            : projects
                .map(
                  (p) => `
                <button class="rail-item ${p.key === state.activeKey ? "active" : ""}" data-act="select-proj" data-key="${esc(p.key)}">
                  <div style="min-width:0;flex:1;">
                    <span class="rail-item-name">
                      <span class="dot" style="background:${esc(p.color || "#2563eb")}"></span>
                      <span>${esc(p.name)}</span>
                    </span>
                    <div class="rail-item-meta">${esc(p.defaultDir)}</div>
                  </div>
                  ${
                    p.waitingCount > 0
                      ? `<span class="badge amber">${p.waitingCount}</span>`
                      : p.workingCount > 0
                        ? `<span class="badge blue">${p.workingCount}</span>`
                        : ""
                  }
                </button>`
                )
                .join("")
        }
      </div>
      <div class="tiny" style="padding:4px 6px;border-top:1px solid var(--bd);display:flex;align-items:center;justify-content:space-between;gap:4px;">
        <span>Daemon: ${snap?.daemon?.alive ? "在线" : "离线"}</span>
        <button class="xs ghost" data-act="open-update-card" title="检查更新或查看版本" style="padding:1px 5px;font-size:11px;">
          ${snap?.pluginUpdate?.hasUpdate ? `⬆️ v${esc(snap.pluginUpdate.latestVersion)}` : `v${esc(snap?.pluginUpdate?.currentVersion || snap?.version || "1.2.0")}`}
        </button>
      </div>
    </aside>
  `;
}

function renderNewProjectForm() {
  if (!state.showNewProject) return "";
  const det = state.detectedNative;
  return `
    <div class="drawer">
      <div class="card-title">
        <span>接入 / 升级协调者项目（写入本地 .project-hub 隐藏目录）</span>
        <button class="xs ghost" data-act="toggle-new-proj">✕</button>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <button class="xs" data-act="detect-native">⚡ 一键读取当前 Antigravity 原生项目</button>
        ${
          det?.antigravityProjectId
            ? `<span class="badge soft-green">已识别原生项目</span>`
            : det
              ? `<span class="tiny">已读当前目录（未关联原生项目 ID）</span>`
              : `<span class="tiny">建议先在左侧原生项目里开一个对话</span>`
        }
      </div>
      <div class="row">
        <input type="text" id="np-name" value="${esc(det?.suggestedName || "")}" placeholder="项目名称，如：前端重构 / 论文写作" />
        ${renderModelPicker("np-model", "np-model-custom", "", "讨论串默认模型：继承当前")}
      </div>
      <input type="text" id="np-dir" value="${esc(det?.defaultDir || "")}" placeholder="默认本地文件夹绝对路径，如：/path/to/my-project 或 E:\\MyProject" />
      <input type="text" id="np-linked" value="${esc((det?.linkedDirs || []).join(", "))}" placeholder="可选：其他关联文件夹（英文逗号分隔）" />
      ${
        det?.conversationId
          ? `
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
          <input type="checkbox" id="np-bind-coord" checked />
          <span>同时将当前对话绑定并置顶为项目「协调者」</span>
        </label>`
          : ""
      }
      ${
        det?.antigravityProjectId
          ? `
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
          <input type="checkbox" id="np-import-legacy" checked />
          <span>同时收编该原生项目已有历史对话成为讨论串（升级旧项目）</span>
        </label>`
          : ""
      }
      <div class="row">
        <button class="primary" data-act="submit-new-proj">创建并接入项目</button>
        <button data-act="toggle-new-proj">取消</button>
      </div>
    </div>
  `;
}

function renderThreadRow(t) {
  const iconCls =
    t.status === "waiting_on_you"
      ? "waiting"
      : t.status === "error"
        ? "error"
        : t.status === "working"
          ? "working"
          : t.status === "ready_for_review"
            ? "ready"
            : t.status === "resolved"
              ? "resolved"
              : "idle";
  const iconGlyph =
    t.status === "waiting_on_you"
      ? "!"
      : t.status === "error"
        ? "×"
        : t.status === "resolved"
          ? "✓"
          : t.status === "ready_for_review"
            ? "•"
            : "";

  const summaryLine =
    (t.status === "waiting_on_you" || t.status === "error") && t.waitingReason
      ? t.waitingReason
      : t.statusSummary || "暂无摘要";

  const arts = (t.artifacts || [])
    .map(
      (a) =>
        `<span class="mini-art" data-act="open-file" data-path="${esc(a.path)}">📄 ${esc(a.title)}</span>`
    )
    .join("");

  return `
    <div class="thread-row" data-act="open-thread" data-tid="${esc(t.id)}" title="点击在面板内查看完整对话与直接追问">
      <div class="thread-icon ${iconCls}">${iconGlyph}</div>
      <div class="thread-main">
        <div class="thread-top">
          <div class="thread-title">
            <span class="name">${esc(t.title)}</span>
            ${t.model && t.model !== "inherit" ? `<span class="badge soft-gray model-pill" title="${esc(t.model)}">${esc(formatModelLabel(t.model))}</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="time-ago">${relTime(t.updatedAt)}</span>
            ${t.unread ? `<span class="unread-dot" title="未读"></span>` : ""}
          </div>
        </div>
        <div class="thread-summary">${esc(summaryLine)}</div>
        ${arts ? `<div class="thread-artifacts">${arts}</div>` : ""}
        <div class="thread-actions">
          <button class="xs" data-act="open-thread" data-tid="${esc(t.id)}">查看对话 ›</button>
          ${
            t.conversationId
              ? `<button class="xs" data-act="copy-conv" data-cid="${esc(t.conversationId)}" data-title="${esc(t.title)}">复制直达链接</button>`
              : ""
          }
          ${
            t.unread
              ? `<button class="xs" data-act="thread-read" data-tid="${esc(t.id)}">标为已读</button>`
              : ""
          }
          ${
            t.status !== "resolved"
              ? `<button class="xs" data-act="thread-resolve" data-tid="${esc(t.id)}">标记已解决</button>`
              : `<button class="xs" data-act="thread-reopen" data-tid="${esc(t.id)}">重新打开</button>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderThreadLiveBadge(detail) {
  const t = detail?.thread;
  if (!t) return "";
  const running = detail?.liveRunState === "RUN_STATE_RUNNING" || t.status === "working";
  if (t.status === "waiting_on_you") return `<span class="badge soft-amber">等待您处理</span>`;
  if (t.status === "error") return `<span class="badge soft-red">执行出错</span>`;
  if (running) return `<span class="badge soft-blue">运行中…</span>`;
  if (t.status === "ready_for_review") return `<span class="badge soft-green">待查收</span>`;
  if (t.status === "resolved") return `<span class="badge soft-green">已解决</span>`;
  return `<span class="badge soft-gray">空闲</span>`;
}

function renderThreadChatItems(detail, proj) {
  const t = detail?.thread;
  const tr = detail?.transcript;
  const isWorking = detail?.liveRunState === "RUN_STATE_RUNNING" || t?.status === "working";
  const parts = [];

  if (state.threadLoading && !tr) {
    parts.push(`<div class="empty-state" style="padding:24px 12px;"><div class="muted">正在读取本地对话记录…</div></div>`);
    return parts.join("");
  }

  const items = tr?.items || [];
  if (tr?.hasMore) {
    parts.push(`<div class="tiny" style="text-align:center;padding:2px 0;">仅展示最近 ${items.length} 条记录（共 ${tr.totalItems} 条）</div>`);
  }

  if (items.length === 0) {
    if (t?.brief) {
      parts.push(`
        <div class="tv-msg user">
          <div class="tv-msg-meta"><span>初始派发任务</span></div>
          <div class="tv-bubble">${renderSimpleMarkdown(t.brief, proj)}</div>
        </div>
      `);
    }
    if (!isWorking) {
      parts.push(`
        <div class="empty-state" style="padding:20px 10px;">
          <div class="muted">${t?.conversationId ? "本地尚无对话日志记录（可能刚启动或尚未生成首轮回复）。" : "该讨论串尚未关联原生会话 ID。"}</div>
        </div>
      `);
    }
  } else {
    for (const item of items) {
      if (item.kind === "user") {
        parts.push(`
          <div class="tv-msg user">
            <div class="tv-msg-meta">
              <span>${item.viaPanelFollowup ? "你（面板追问）" : item.injectedContext ? "派发任务" : "你"}</span>
              ${item.injectedContext ? `<span class="badge soft-gray" style="font-size:10px;">已注入指令与记忆</span>` : ""}
              ${item.createdAt ? `<span>${formatClockTime(item.createdAt)}</span>` : ""}
            </div>
            <div class="tv-bubble">${renderSimpleMarkdown(item.text, proj)}</div>
          </div>
        `);
      } else if (item.kind === "system_message") {
        parts.push(`
          <div class="tv-msg user">
            <div class="tv-msg-meta">
              <span>📨 投递消息</span>
              ${item.createdAt ? `<span>${formatClockTime(item.createdAt)}</span>` : ""}
            </div>
            <div class="tv-bubble">${renderSimpleMarkdown(item.text, proj)}</div>
          </div>
        `);
      } else if (item.kind === "tool_group") {
        parts.push(`
          <div class="tv-tool-pill" title="${esc(item.summary)}">
            <span>🔧</span>
            <span>调用了 ${item.count} 次工具：${esc(item.summary)}</span>
          </div>
        `);
      } else if (item.kind === "assistant") {
        parts.push(`
          <div class="tv-msg assistant">
            <div class="tv-msg-meta">
              <span>讨论串助手</span>
              ${item.model ? `<span class="badge soft-gray model-pill" style="font-size:10px;">${esc(formatModelLabel(item.model))}</span>` : ""}
              ${item.createdAt ? `<span>${formatClockTime(item.createdAt)}</span>` : ""}
            </div>
            <div class="tv-bubble">
              ${renderSimpleMarkdown(item.text, proj)}
              ${
                item.hubSummary
                  ? `<div style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--bd);font-size:11.5px;color:var(--fg-2);">📌 汇报摘要：${esc(item.hubSummary)}</div>`
                  : ""
              }
            </div>
          </div>
        `);
      } else if (item.kind === "waiting_question") {
        const qs = item.questions || [];
        parts.push(`
          <div class="tv-tool-pill" style="border-color:rgba(217,119,6,0.4);color:var(--amber);background:var(--amber-soft);">
            <span>❓</span>
            <span>发起交互提问：${esc(qs[0]?.question || "等待选择")}</span>
          </div>
        `);
      } else if (item.kind === "error") {
        parts.push(`
          <div class="tv-msg error">
            <div class="tv-msg-meta"><span>执行异常</span>${item.createdAt ? `<span>${formatClockTime(item.createdAt)}</span>` : ""}</div>
            <div class="tv-bubble">${esc(item.text)}</div>
          </div>
        `);
      }
    }
  }

  // Place active waiting / ask_question alert card right after the latest turn so it is immediately visible at the bottom
  const pendingAsk = tr?.pendingAskQuestion;
  if (t?.status === "waiting_on_you" || pendingAsk) {
    const qList = pendingAsk?.questions || [];
    parts.push(`
      <div class="tv-waiting-box">
        <div class="tv-waiting-title">
          <span>⚠️ 等待您处理</span>
          ${
            t?.conversationId
              ? `<button class="xs" data-act="copy-conv" data-cid="${esc(t.conversationId)}" data-title="${esc(t.title)}">复制原生直达链接</button>`
              : ""
          }
        </div>
        ${
          qList.length > 0
            ? qList
                .map(
                  (q) => `
                <div style="font-size:12.5px;font-weight:600;">${esc(q.question)}</div>
                ${
                  q.options?.length > 0
                    ? `<div class="tv-opt-list">${q.options.map((o) => `<span class="tv-opt-chip">${esc(o)}</span>`).join("")}</div>`
                    : ""
                }`
                )
                .join("")
            : `<div style="font-size:12.5px;">${esc(t?.waitingReason || "该讨论串需要您的确认或补充指示。")}</div>`
        }
        <div class="tiny" style="color:var(--fg-2);">
          ${
            qList.length > 0
              ? "提示：原生多选弹窗需在左侧 Antigravity 原生对话中点击选项；普通文本补充也可直接在下方发送。"
              : "你可以直接在下方输入框发送回复推进任务，或切到左侧原生会话处理。"
          }
        </div>
      </div>
    `);
  }

  if (state.threadPendingBubble) {
    parts.push(`
      <div class="tv-msg user pending">
        <div class="tv-msg-meta"><span>你（正在投递…）</span><span>${formatClockTime(state.threadPendingBubble.sentAt)}</span></div>
        <div class="tv-bubble">${renderSimpleMarkdown(state.threadPendingBubble.text, proj)}</div>
      </div>
    `);
  }

  if (isWorking) {
    parts.push(`
      <div class="tv-working-indicator">
        <div class="thread-icon working" style="margin-top:0;"></div>
        <span>讨论串正在后台运行中，最新回复会自动刷新…</span>
      </div>
    `);
  }

  return parts.join("");
}

function renderThreadDetailView(proj) {
  const listMatch = (proj?.threads || []).find((x) => x.id === state.activeThreadId);
  const detail = state.threadDetail?.thread?.id === state.activeThreadId ? state.threadDetail : null;
  const t = detail?.thread || listMatch;

  if (!t) {
    return `
      <div class="view-body">
        <button class="tv-back-btn" data-act="close-thread">← 返回讨论串</button>
        <div class="empty-state">
          <div class="muted">未找到该讨论串（可能已被移除）。</div>
        </div>
      </div>
    `;
  }

  const effectiveModel = detail?.transcript?.lastModel || (t.model && t.model !== "inherit" ? t.model : "");
  const tokenText = formatTokenSummary(detail?.transcript?.tokenUsage || t.tokenUsage);
  const arts = t.artifacts || [];

  return `
    <div class="thread-view">
      <div class="tv-header">
        <div class="tv-nav-row">
          <button class="tv-back-btn" data-act="close-thread" title="返回讨论串列表（快捷键 Esc）">← 返回讨论串</button>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <button class="xs" data-act="refresh-thread" data-tid="${esc(t.id)}" title="立即刷新对话记录">↻ 刷新</button>
            ${
              t.conversationId
                ? `<button class="xs" data-act="copy-conv" data-cid="${esc(t.conversationId)}" data-title="${esc(t.title)}">复制直达链接</button>`
                : ""
            }
            ${
              t.status !== "resolved"
                ? `<button class="xs" data-act="thread-resolve" data-tid="${esc(t.id)}">标记已解决</button>`
                : `<button class="xs" data-act="thread-reopen" data-tid="${esc(t.id)}">重新打开</button>`
            }
          </div>
        </div>
        <div class="tv-title-row">
          <div class="tv-title-text">${esc(t.title)}</div>
        </div>
        <div class="tv-meta-row">
          <span id="tv-live-status">${renderThreadLiveBadge(detail || { thread: t })}</span>
          ${effectiveModel ? `<span class="badge soft-gray model-pill" title="${esc(effectiveModel)}">${esc(formatModelLabel(effectiveModel))}</span>` : ""}
          ${tokenText ? `<span class="badge soft-gray">${esc(tokenText)}</span>` : ""}
          <span class="time-ago">更新于 ${relTime(t.updatedAt)}</span>
        </div>
        ${
          arts.length > 0
            ? `<div class="thread-artifacts" style="margin-top:2px;">${arts
                .map((a) => `<span class="mini-art" data-act="open-file" data-path="${esc(a.path)}">📄 ${esc(a.title)}</span>`)
                .join("")}</div>`
            : ""
        }
      </div>

      <div class="tv-chat" id="thread-chat-body">
        ${renderThreadChatItems(detail || { thread: t, transcript: null }, proj)}
      </div>

      <div class="tv-composer">
        <textarea
          id="thread-followup-input"
          rows="2"
          placeholder="${t.conversationId ? "直接向此讨论串追问或补充要求…（Ctrl+Enter 发送）" : "该讨论串尚未关联原生会话 ID，暂不可追问"}"
          ${!t.conversationId || state.threadSending ? "disabled" : ""}
        >${esc(state.threadDraft)}</textarea>
        <button
          class="primary"
          data-act="send-thread-followup"
          data-tid="${esc(t.id)}"
          ${!t.conversationId || state.threadSending ? "disabled" : ""}
        >${state.threadSending ? "发送中…" : "发送追问"}</button>
      </div>
    </div>
  `;
}

function renderThreadsTab(proj) {
  const all = proj.threads || [];
  const q = state.searchThreads.trim().toLowerCase();
  const filtered = q
    ? all.filter(
        (t) =>
          (t.title || "").toLowerCase().includes(q) ||
          (t.statusSummary || "").toLowerCase().includes(q) ||
          (t.waitingReason || "").toLowerCase().includes(q)
      )
    : all;

  const waiting = filtered.filter((t) => t.status === "waiting_on_you" || t.status === "error");
  const working = filtered.filter((t) => t.status === "working");
  const idle = filtered.filter((t) => t.status === "idle" || t.status === "ready_for_review");
  const resolved = filtered.filter((t) => t.status === "resolved");
  const arts = proj.artifacts || [];
  const dashes = proj.dashboards || [];

  return `
    <div class="view-body">
      ${renderNewProjectForm()}
      <div class="row" style="margin-bottom:10px;">
        <input type="search" id="search-threads" value="${esc(state.searchThreads)}" placeholder="搜索讨论串标题或摘要…" />
        ${
          proj.config?.antigravityProjectId
            ? `<button style="flex:0 0 auto;" data-act="sync-native-threads" ${state.syncingLegacy ? "disabled" : ""} title="从 Antigravity 原生项目导入未纳管的历史对话">${state.syncingLegacy ? "同步中…" : "🔄 同步旧对话"}</button>`
            : ""
        }
        <button class="primary" style="flex:0 0 auto;" data-act="toggle-new-thread">＋ 派发讨论串</button>
      </div>

      ${
        state.showNewThread
          ? `
        <div class="drawer">
          <div class="card-title">
            <span>派发新讨论串（自动继承项目指令与 MEMORY.md）</span>
            <button class="xs ghost" data-act="toggle-new-thread">✕</button>
          </div>
          <div class="row" style="align-items:flex-start;">
            <input type="text" id="nt-title" placeholder="讨论串标题，如：复核核心模块接口兼容性" />
            <div style="max-width:230px;">
              ${renderModelPicker(
                "nt-model",
                "nt-model-custom",
                "",
                `沿用项目默认 (${proj.config.models?.threadDefault || "inherit"})`,
                proj.config.models?.customPresets || []
              )}
            </div>
          </div>
          <textarea id="nt-prompt" rows="3" placeholder="给该讨论串的具体任务目标、输入路径和验收要求…"></textarea>
          <div class="row">
            <button class="primary" data-act="submit-new-thread">立即派发</button>
            <button data-act="toggle-new-thread">取消</button>
          </div>
        </div>`
          : ""
      }

      ${
        dashes.length > 0 || arts.length > 0
          ? `
        <div class="sec-head"><span>Artifacts 与总览</span></div>
        <div class="art-strip">
          ${dashes
            .map(
              (d) => `
            <div class="art-card" data-act="open-dash" data-did="${esc(d.id)}">
              <div class="art-card-title">📊 ${esc(d.title)}</div>
              <div class="art-card-meta">v${d.version} · ${relTime(d.updatedAt)}</div>
            </div>`
            )
            .join("")}
          ${arts
            .slice(0, 8)
            .map(
              (a) => `
            <div class="art-card" data-act="open-file" data-path="${esc(a.path)}">
              <div class="art-card-title">📄 ${esc(a.title)}</div>
              <div class="art-card-meta">${relTime(a.updatedAt)}</div>
            </div>`
            )
            .join("")}
        </div>`
          : ""
      }

      ${
        waiting.length > 0
          ? `
        <div class="sec-head"><span>等待您处理 · ${waiting.length}</span></div>
        ${waiting.map(renderThreadRow).join("")}`
          : ""
      }

      ${
        working.length > 0
          ? `
        <div class="sec-head"><span>运行中 · ${working.length}</span></div>
        ${working.map(renderThreadRow).join("")}`
          : ""
      }

      <div class="sec-head"><span>空闲 / 待验收 · ${idle.length}</span></div>
      ${
        idle.length > 0
          ? idle.map(renderThreadRow).join("")
          : `<div class="tiny" style="padding:6px 4px;">暂无空闲讨论串。点击上方「＋ 派发讨论串」或直接让协调者拆解派发。</div>`
      }

      <div class="sec-head" data-act="toggle-resolved">
        <span>已解决 · ${resolved.length} ${state.showResolved ? "▾" : "▸"}</span>
      </div>
      ${state.showResolved ? resolved.map(renderThreadRow).join("") : ""}
    </div>
  `;
}

function renderContextTab(proj) {
  const cfg = proj.config;
  const instr = proj.instructions || { content: "", chars: 0, limitChars: 16000 };
  const pinned = proj.pinned || [];
  const linkedDirs = cfg.linkedDirs || [];

  return `
    <div class="view-body">
      ${renderNewProjectForm()}

      <div class="card soft" style="cursor:pointer;" data-act="jump-instructions">
        <div class="card-title">
          <span>📋 项目指令 (instructions.md)</span>
          <span class="tiny">${instr.chars} / ${instr.limitChars} 字符 · 点击编辑</span>
        </div>
        <div class="muted" style="max-height:58px;overflow:hidden;white-space:pre-wrap;">${esc(instr.content.slice(0, 260) || "尚未编写项目指令…")}</div>
      </div>

      <div class="sec-head"><span>已置顶 · ${pinned.length}</span></div>
      ${
        pinned.length === 0
          ? `<div class="card soft tiny" style="text-align:center;">点击下方文件右侧的「置顶」按钮，可将常用文件固定在此处</div>`
          : pinned
              .map(
                (p) => `
              <div class="file-row">
                <div class="file-left" data-act="${p.isDir ? "browse-dir" : "open-file"}" data-path="${esc(p.path)}">
                  <span>${p.isDir ? "📁" : "📄"}</span>
                  <span class="file-name">${esc(p.label)}</span>
                </div>
                <div class="file-btns">
                  ${!p.isDir ? `<button class="xs" data-act="attach-file" data-path="${esc(p.path)}">挂载</button>` : ""}
                  <button class="xs" data-act="toggle-pin" data-path="${esc(p.path)}" data-label="${esc(p.label)}" data-isdir="${p.isDir ? "1" : "0"}">取消置顶</button>
                </div>
              </div>`
              )
              .join("")
      }

      ${
        state.browseDir
          ? `
        <div class="sec-head">
          <span>📂 ${esc(state.browseDir)}</span>
          <button class="xs" data-act="browse-root">返回所有关联目录</button>
        </div>
        ${state.browseError ? `<div class="card" style="color:var(--red);">${esc(state.browseError)}</div>` : ""}
        <div>
          ${state.browseEntries
            .map(
              (f) => `
            <div class="file-row">
              <div class="file-left" data-act="${f.isDir ? "browse-dir" : "open-file"}" data-path="${esc(f.path)}">
                <span>${f.isDir ? "📁" : "📄"}</span>
                <span class="file-name">${esc(f.name)}</span>
                <span class="tiny">${relTime(f.updatedAt)}</span>
              </div>
              <div class="file-btns">
                ${!f.isDir ? `<button class="xs" data-act="attach-file" data-path="${esc(f.path)}">挂载</button>` : ""}
                <button class="xs" data-act="toggle-pin" data-path="${esc(f.path)}" data-label="${esc(f.name)}" data-isdir="${f.isDir ? "1" : "0"}">置顶</button>
              </div>
            </div>`
            )
            .join("")}
        </div>`
          : `
        <div class="sec-head"><span>关联本地文件夹 · ${linkedDirs.length}</span></div>
        ${linkedDirs
          .map(
            (d) => `
          <div class="file-row">
            <div class="file-left" data-act="browse-dir" data-path="${esc(d.path)}">
              <span>📁</span>
              <div>
                <div class="file-name">
                  ${esc(d.label)}
                  ${d.isDefault ? `<span class="badge soft-blue" style="margin-left:5px;">此电脑 · 默认</span>` : `<span class="tiny" style="margin-left:4px;">此电脑</span>`}
                </div>
                <div class="tiny">${esc(d.path)}</div>
              </div>
            </div>
            <div class="file-btns">
              <button class="xs" data-act="browse-dir" data-path="${esc(d.path)}">浏览</button>
            </div>
          </div>`
          )
          .join("")}
        <div class="sec-head"><span>项目资料库 Artifacts · ${(proj.artifacts || []).length}</span></div>
        ${
          (proj.artifacts || []).length === 0
            ? `<div class="tiny" style="padding:6px 4px;">暂无已归档产物。</div>`
            : (proj.artifacts || [])
                .map(
                  (a) => `
                <div class="file-row">
                  <div class="file-left" data-act="open-file" data-path="${esc(a.path)}">
                    <span>📄</span>
                    <div>
                      <div class="file-name">${esc(a.title)}</div>
                      <div class="tiny">${relTime(a.updatedAt)}</div>
                    </div>
                  </div>
                  <div class="file-btns">
                    <button class="xs" data-act="attach-file" data-path="${esc(a.path)}">挂载</button>
                    <button class="xs" data-act="toggle-pin" data-path="${esc(a.path)}" data-label="${esc(a.title)}" data-isdir="0">置顶</button>
                  </div>
                </div>`
                )
                .join("")
        }`
      }
    </div>
  `;
}

function renderMemoryAndSettingsTab(proj) {
  const cfg = proj.config;
  const instr = proj.instructions || { content: "", chars: 0, limitChars: 16000 };
  const mem = proj.memory || { index: { bytes: 0, softLimitBytes: 16384, level: "ok", content: "" }, topics: [] };
  const pct = Math.min(100, Math.round((mem.index.bytes / Math.max(1, mem.index.softLimitBytes)) * 100));
  const levelBadge =
    mem.index.level === "over_limit"
      ? `<span class="badge soft-red">已超上限</span>`
      : mem.index.level === "almost_full"
        ? `<span class="badge soft-amber">即将写满</span>`
        : `<span class="badge soft-green">健康</span>`;

  let body = "";
  if (state.settingsSubTab === "memory") {
    body = `
      <div class="card">
        <div class="card-title">
          <span>项目指令 (instructions.md)</span>
          <span class="tiny">${instr.chars} / ${instr.limitChars}</span>
        </div>
        <div class="tiny" style="margin-bottom:6px;">类似 CLAUDE.md：每个新讨论串都会自动读取并遵循。</div>
        <textarea id="ed-instructions" rows="5">${esc(instr.content)}</textarea>
        <div style="margin-top:6px;display:flex;justify-content:flex-end;">
          <button class="primary xs" data-act="save-instructions">保存项目指令</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>自动记忆 · MEMORY.md（阅读所有讨论串）</span>
          <div style="display:flex;align-items:center;gap:6px;">
            ${levelBadge}
            <span class="tiny">${mem.index.bytes} / ${mem.index.softLimitBytes} B</span>
          </div>
        </div>
        <div class="meter"><div class="meter-fill ${mem.index.level}" style="width:${pct}%"></div></div>
        <div style="display:flex;gap:6px;margin-top:8px;">
          <button class="xs" data-act="edit-memory-index">查看 / 编辑 MEMORY.md</button>
          <button class="xs" data-act="slim-memory">让协调者自动瘦身</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>专题记忆文件 (memory/topics/) · ${mem.topics.length}</span>
          <button class="xs" data-act="toggle-new-topic">＋ 新建专题</button>
        </div>
        ${
          state.showNewTopic
            ? `
          <div class="drawer" style="margin-top:6px;">
            <input type="text" id="new-topic-name" placeholder="专题文件名，如：architecture-notes.md" />
            <textarea id="new-topic-body" rows="3" placeholder="写入专题记忆正文…"></textarea>
            <div class="row">
              <button class="primary xs" data-act="submit-new-topic">保存专题</button>
              <button class="xs" data-act="toggle-new-topic">取消</button>
            </div>
          </div>`
            : ""
        }
        ${
          mem.topics.length === 0
            ? `<div class="tiny" style="padding:6px 0;">暂无专题记忆文件。</div>`
            : mem.topics
                .map(
                  (t) => `
                <div class="file-row">
                  <div class="file-left" data-act="edit-topic" data-name="${esc(t.filename)}">
                    <span>📝</span>
                    <div>
                      <div class="file-name">${esc(t.filename)}</div>
                      <div class="tiny">${t.bytes} B · 更新于 ${relTime(t.updatedAt)}</div>
                    </div>
                  </div>
                  <div class="file-btns">
                    <button class="xs" data-act="edit-topic" data-name="${esc(t.filename)}">编辑</button>
                    <button class="xs danger" data-act="del-topic" data-name="${esc(t.filename)}">删除</button>
                  </div>
                </div>`
                )
                .join("")
        }
      </div>

      ${
        state.editingTopic
          ? `
        <div class="card soft">
          <div class="card-title">
            <span>正在编辑：${esc(state.editingTopic)}</span>
            <button class="xs ghost" data-act="close-mem-editor">✕</button>
          </div>
          <textarea id="ed-mem-content" rows="10">${esc(state.editingContent)}</textarea>
          <div style="margin-top:6px;display:flex;justify-content:flex-end;gap:6px;">
            <button class="xs" data-act="close-mem-editor">取消</button>
            <button class="primary xs" data-act="save-mem-editor">保存修改</button>
          </div>
        </div>`
          : ""
      }
    `;
  } else if (state.settingsSubTab === "routines") {
    const routines = proj.routines || [];
    const editingR = state.editingRoutineId
      ? routines.find((r) => r.id === state.editingRoutineId)
      : null;
    body = `
      <div class="card">
        <div class="card-title">
          <span>项目定时巡查 / 例程 (Routines) · ${routines.length}</span>
          <button class="xs primary" data-act="toggle-new-routine">${state.showNewRoutine ? "收起表单" : "＋ 新建定时巡查"}</button>
        </div>
        <div class="tiny">由本地 hub-daemon 按本机时区每分钟自动触发（5 段 Cron：分 时 日 月 周）。项目暂停时自动跳过。</div>
      </div>

      ${
        state.showNewRoutine
          ? `
        <div class="drawer">
          <div class="card-title">
            <span>${editingR ? `编辑例程：${esc(editingR.name)}` : "新建项目定时巡查"}</span>
            <button class="xs ghost" data-act="toggle-new-routine">✕</button>
          </div>
          <input type="text" id="rt-name" value="${esc(editingR?.name || "")}" placeholder="例程名称，如：每日进度汇总巡查" />
          <div class="row">
            <select id="rt-cron-preset">
              <option value="">快捷周期预设…</option>
              ${CRON_PRESETS.map((p) => `<option value="${esc(p.cron)}">${esc(p.label)}</option>`).join("")}
            </select>
            <input type="text" id="rt-cron" value="${esc(editingR?.cron || "0 9 * * *")}" placeholder="5 段 Cron，如 0 9 * * *" />
          </div>
          <div class="row" style="align-items:flex-start;">
            <select id="rt-target">
              <option value="coordinator" ${(editingR?.target || "coordinator") === "coordinator" ? "selected" : ""}>触发方式：唤醒项目协调者</option>
              <option value="new_thread" ${editingR?.target === "new_thread" ? "selected" : ""}>触发方式：派发新独立讨论串</option>
            </select>
            ${renderModelPicker(
              "rt-model",
              "rt-model-custom",
              editingR?.model || "",
              "新串模型：沿用项目默认",
              cfg.models?.customPresets || []
            )}
          </div>
          <textarea id="rt-prompt" rows="3" placeholder="到点时要执行的自包含巡查指令…">${esc(editingR?.prompt || "")}</textarea>
          <div class="row">
            <button class="primary xs" data-act="save-routine">${editingR ? "保存修改" : "创建定时巡查"}</button>
            <button class="xs" data-act="toggle-new-routine">取消</button>
          </div>
        </div>`
          : ""
      }

      ${
        routines.length === 0
          ? `<div class="card soft tiny" style="text-align:center;">暂无定时巡查。点击右上角「＋ 新建定时巡查」配置自动巡检或定期汇报。</div>`
          : routines
              .map(
                (r) => `
              <div class="card">
                <div class="card-title">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>⏰ ${esc(r.name)}</span>
                    <span class="badge soft-blue">${esc(r.cron)}</span>
                    <span class="badge ${r.enabled ? "soft-green" : "soft-gray"}">${r.enabled ? "已启用" : "已停用"}</span>
                    <span class="badge soft-gray model-pill" title="${esc(r.model || "")}">${r.target === "new_thread" ? `新讨论串${r.model && r.model !== "inherit" ? ` · ${esc(formatModelLabel(r.model))}` : ""}` : "唤醒协调者"}</span>
                  </div>
                  <span class="tiny">${r.lastRunAt ? `上次：${relTime(r.lastRunAt)}` : "尚未运行"}</span>
                </div>
                <div class="muted" style="white-space:pre-wrap;margin-bottom:8px;">${esc(r.prompt)}</div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="xs primary" data-act="run-routine" data-rid="${esc(r.id)}">▶ 立即试跑</button>
                  <button class="xs" data-act="toggle-routine-enabled" data-rid="${esc(r.id)}">${r.enabled ? "停用" : "启用"}</button>
                  <button class="xs" data-act="edit-routine" data-rid="${esc(r.id)}">编辑</button>
                  <button class="xs danger" data-act="del-routine" data-rid="${esc(r.id)}">删除</button>
                </div>
              </div>`
              )
              .join("")
      }
    `;
  } else if (state.settingsSubTab === "general") {
    const customPresets = cfg.models?.customPresets || [];
    body = `
      <div class="card">
        <div class="card-title"><span>项目信息与模型默认路由</span></div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <label class="tiny">项目名称</label>
          <input type="text" id="set-name" value="${esc(cfg.name)}" />
          <label class="tiny">项目目标简介（您想做些什么？）</label>
          <textarea id="set-desc" rows="2">${esc(cfg.description || "")}</textarea>
          <div class="row" style="align-items:flex-start;">
            <div>
              <label class="tiny">协调者默认模型（建议轻量高速，不含编排器）</label>
              ${renderModelPicker("set-coord-model", "set-coord-model-custom", cfg.models?.coordinator || "", "继承当前", customPresets, { includeOrchestrator: false })}
            </div>
            <div>
              <label class="tiny">讨论串默认派发模型（支持编排器）</label>
              ${renderModelPicker("set-thread-model", "set-thread-model-custom", cfg.models?.threadDefault || "", "继承当前", customPresets, { includeOrchestrator: true })}
            </div>
          </div>
          <div class="tiny">提示：编排器仅用于重型讨论串（Antigravity 本地 API 目前开放 Neon / Carbon / Argon 三款编排器；如需「编排器 · Claude Opus 5.5」或细分思考档位，可在讨论串打开后通过底部原生选择器切换）。</div>
          <div class="tiny">已绑定协调者会话 ID：<code>${esc(cfg.coordinatorConversationId || "未绑定")}</code></div>
          <div style="display:flex;justify-content:flex-end;">
            <button class="primary xs" data-act="save-general">保存通用设置</button>
          </div>
        </div>
      </div>
    `;
  } else if (state.settingsSubTab === "env") {
    const dirs = cfg.linkedDirs || [];
    body = `
      <div class="card">
        <div class="card-title"><span>您的电脑 · 关联文件夹</span></div>
        <div class="tiny" style="margin-bottom:8px;">.project-hub 隐藏目录存放在标记为「默认」的文件夹下。</div>
        ${dirs
          .map(
            (d, idx) => `
          <div class="file-row">
            <div class="file-left">
              <span>📁</span>
              <div>
                <div class="file-name">${esc(d.label)} ${d.isDefault ? `<span class="badge soft-blue">默认</span>` : ""}</div>
                <div class="tiny">${esc(d.path)}</div>
              </div>
            </div>
            <div class="file-btns">
              ${!d.isDefault ? `<button class="xs danger" data-act="remove-linked-dir" data-idx="${idx}">移除</button>` : ""}
            </div>
          </div>`
          )
          .join("")}
        <div class="row" style="margin-top:10px;">
          <input type="text" id="add-linked-path" placeholder="添加新的本地文件夹绝对路径，如：/path/to/data 或 D:\\Data" />
          <button class="xs primary" style="flex:0 0 auto;" data-act="add-linked-dir">＋ 添加目录</button>
        </div>
      </div>
    `;
  } else {
    const allowStr = (cfg.crossProjectReadAllowlist || []).join(", ");
    const prefs = state.snapshot?.daemon?.overlayPrefs || { visible: true, muted: false };
    body = `
      <div class="card">
        <div class="card-title">
          <span>暂停项目</span>
          <button class="xs ${cfg.paused ? "primary" : ""}" data-act="toggle-pause">${cfg.paused ? "已暂停（点击恢复）" : "运行中（点击暂停）"}</button>
        </div>
        <div class="tiny">暂停期间，讨论串完成后将不会自动唤醒协调者。</div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>已解决讨论串自动归档（保持左侧原生列表清爽）</span>
          <button class="xs ${cfg.archiveResolvedThreads !== false ? "primary" : ""}" data-act="toggle-archive-resolved">${cfg.archiveResolvedThreads !== false ? "已开启" : "已关闭"}</button>
        </div>
        <div class="tiny">开启后，标记「已解决」的讨论串会自动归档隐藏，左侧原生项目下只保留置顶协调者与活跃讨论串；重新打开会自动恢复。</div>
      </div>

      <div class="card">
        <div class="card-title"><span>跨项目只读访问权限</span></div>
        <div class="tiny" style="margin-bottom:6px;">允许列出的项目 Key 只读查询本项目的 MEMORY.md、讨论串摘要和总览看板（填 * 允许全部，逗号分隔）。</div>
        <div class="row">
          <input type="text" id="set-cross-allow" value="${esc(allowStr)}" placeholder="例如：backend-api, docs-site" />
          <button class="xs primary" style="flex:0 0 auto;" data-act="save-cross-allow">保存</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>Windows 任务栏托盘图标与提醒</span></div>
        <div class="tiny" style="margin-bottom:8px;">托盘图标常驻任务栏通知区，有待处理时橙色数字脉冲 + 任务栏闪烁 + Toast 通知。</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button class="xs" data-act="tray-cmd" data-cmd="${prefs.visible ? "hide" : "show"}">${prefs.visible ? "隐藏托盘图标" : "显示托盘图标"}</button>
          <button class="xs" data-act="tray-cmd" data-cmd="${prefs.muted ? "unmute" : "mute"}">${prefs.muted ? "恢复提示音" : "静音提示音"}</button>
          <button class="xs primary" data-act="tray-cmd" data-cmd="test_alert">发送测试提醒</button>
        </div>
      </div>

      ${
        cfg.antigravityProjectId
          ? `
      <div class="card">
        <div class="card-title"><span>升级旧项目 · 收编原生历史对话</span></div>
        <div class="tiny" style="margin-bottom:8px;">幂等扫描当前原生项目下所有未纳管的旧对话并转为受追踪讨论串，后续追问可自动享受记忆 Diff 热同步与完工回调。</div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:8px;cursor:pointer;">
          <input type="checkbox" id="sync-include-archived" />
          <span>同时导入已归档的旧对话（自动归入「已解决」）</span>
        </label>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button class="xs" data-act="sync-native-threads" ${state.syncingLegacy ? "disabled" : ""}>${state.syncingLegacy ? "正在导入…" : "🔄 仅导入历史对话"}</button>
          <button class="xs primary" data-act="sync-native-and-summarize" ${state.syncingLegacy ? "disabled" : ""}>${state.syncingLegacy ? "正在导入…" : "✨ 导入并让协调者提炼 MEMORY.md"}</button>
        </div>
      </div>`
          : ""
      }

      ${(() => {
        const upd = state.snapshot?.pluginUpdate || {};
        const curV = upd.currentVersion || state.snapshot?.version || "1.1.0";
        const latV = upd.latestVersion || curV;
        const hasUpd = Boolean(upd.hasUpdate);
        const busyUpd = Boolean(state.installingUpdate || upd.updating);
        const checkedStr = upd.checkedAtMs > 0 ? `上次检查：${relTime(new Date(upd.checkedAtMs).toISOString())}` : "尚未检查";
        return `
      <div class="card" id="update-card">
        <div class="card-title">
          <span>插件版本与在线热更新</span>
          <span class="badge ${hasUpd ? "soft-green" : "soft-gray"}">${hasUpd ? `发现新版本 v${esc(latV)}` : `当前 v${esc(curV)}`}</span>
        </div>
        <div class="tiny" style="margin-bottom:6px;">
          当前版本：<code>v${esc(curV)}</code> · GitHub 最新：<code>v${esc(latV)}</code> · ${esc(checkedStr)}
        </div>
        ${upd.error ? `<div class="tiny" style="color:var(--red);margin-bottom:6px;">检查异常：${esc(upd.error)}</div>` : ""}
        ${
          hasUpd && upd.releaseNotes
            ? `<div class="muted" style="font-size:11.5px;white-space:pre-wrap;background:var(--bg-2);padding:6px 8px;border-radius:6px;margin-bottom:8px;max-height:90px;overflow:auto;">${esc(upd.releaseNotes)}</div>`
            : ""
        }
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:8px;cursor:pointer;">
          <input type="checkbox" id="toggle-auto-update" ${upd.autoInstallUpdates ? "checked" : ""} />
          <span>检测到新版本时自动下载安装并热重启</span>
        </label>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button class="xs" data-act="check-update" ${state.checkingUpdate || busyUpd ? "disabled" : ""}>${state.checkingUpdate ? "正在检查…" : "检查更新"}</button>
          ${
            hasUpd
              ? `<button class="xs primary" data-act="install-update" ${busyUpd ? "disabled" : ""}>${busyUpd ? "正在下载校验并安装…" : `⬆️ 一键热更新至 v${esc(latV)}`}</button>`
              : ""
          }
          <button class="xs" data-act="copy-release-url" data-url="${esc(upd.releaseUrl || "https://github.com/TheMGVA/antigravity-project-hub/releases/latest")}">复制 Release 链接</button>
        </div>
      </div>`;
      })()}

      <div class="card">
        <div class="card-title">
          <span>取消接入此项目</span>
          <div style="display:flex;gap:6px;">
            ${
              state.confirmUnregisterKey === cfg.key
                ? `<button class="xs danger" data-act="confirm-unregister-proj">确认移除</button>
                   <button class="xs" data-act="cancel-unregister-proj">取消</button>`
                : `<button class="xs danger" data-act="ask-unregister-proj">移除项目</button>`
            }
          </div>
        </div>
        <div class="tiny">仅从 Project Hub 列表中移除登记与会话映射，<strong>不会删除</strong>你本地文件夹与 .project-hub 里的任何文件。</div>
      </div>
    `;
  }

  return `
    <div class="view-body">
      ${renderNewProjectForm()}
      <div class="subtabs">
        <button class="subtab ${state.settingsSubTab === "memory" ? "active" : ""}" data-act="set-subtab" data-sub="memory">记忆与指令</button>
        <button class="subtab ${state.settingsSubTab === "routines" ? "active" : ""}" data-act="set-subtab" data-sub="routines">定时巡查 (${(proj.routines || []).filter((r) => r.enabled).length})</button>
        <button class="subtab ${state.settingsSubTab === "general" ? "active" : ""}" data-act="set-subtab" data-sub="general">通用与模型</button>
        <button class="subtab ${state.settingsSubTab === "env" ? "active" : ""}" data-act="set-subtab" data-sub="env">环境与目录</button>
        <button class="subtab ${state.settingsSubTab === "advanced" ? "active" : ""}" data-act="set-subtab" data-sub="advanced">高级与提醒</button>
      </div>
      ${body}
    </div>
    ${
      state.settingsSubTab === "memory"
        ? `
      <div class="sticky-bar">
        <input type="text" id="nl-mem-input" placeholder="用自然语言改记忆，例如：删除旧的临时说明，把已完成结论归档到专题文件…" />
        <button class="primary" style="flex:0 0 auto;" data-act="send-nl-mem">↑</button>
      </div>`
        : ""
    }
  `;
}

function renderDashboardTab(proj, dashId) {
  const dash = state.dashboardsById[dashId];
  if (!dash) {
    return `<div class="view-body"><div class="empty-state"><h3>正在加载实时总览看板…</h3></div></div>`;
  }
  const sections = dash.sections || [];
  const activeSecId =
    sections.some((s) => s.id === state.activeDashSection)
      ? state.activeDashSection
      : sections[0]?.id || null;
  const activeSec = sections.find((s) => s.id === activeSecId);

  return `
    <div class="view-body">
      <div class="dash-header">
        <div class="dash-title">${esc(dash.title)}</div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:6px;">
          <span class="live-pill">● 实时连接</span>
          <span class="tiny">v${dash.version} · 最后更新 ${relTime(dash.updatedAt)} · 数据变动自动刷新</span>
        </div>
        ${dash.subtitle ? `<div class="muted">${esc(dash.subtitle)}</div>` : ""}
        ${
          (dash.tags || []).length > 0
            ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;">${dash.tags
                .map((tg) => `<span class="badge soft-gray">${esc(tg)}</span>`)
                .join("")}</div>`
            : ""
        }
      </div>

      ${
        (dash.milestones || []).length > 0
          ? `
        <div class="milestones">
          ${dash.milestones
            .map((m) => {
              const d = daysUntil(m.date);
              return `
              <div class="ms-card">
                <div class="tiny">${esc(m.label)}</div>
                <div class="ms-days">${d !== null ? `${d} 天` : "待定"}</div>
                <div class="tiny">${esc(m.date || "")} ${esc(m.note || "")}</div>
              </div>`;
            })
            .join("")}
        </div>`
          : ""
      }

      <div class="subtabs">
        ${sections
          .map(
            (s) => `
          <button class="subtab ${s.id === activeSecId ? "active" : ""}" data-act="dash-sec" data-sec="${esc(s.id)}">
            ${esc(s.title)} (${(s.cards || []).length})
          </button>`
          )
          .join("")}
      </div>

      ${activeSec?.description ? `<div class="muted" style="margin-bottom:10px;">${esc(activeSec.description)}</div>` : ""}

      <div class="dash-grid">
        ${
          (activeSec?.cards || []).length === 0
            ? `<div class="card soft tiny">该分区暂无卡片，可在协调者对话中让 AI 调用 <code>hub_dashboard_upsert</code> 更新。</div>`
            : (activeSec?.cards || [])
                .map(
                  (c) => `
                <div class="dash-card">
                  <div style="display:flex;align-items:center;gap:6px;">
                    ${c.badge ? `<span class="badge soft-blue">${esc(c.badge)}</span>` : ""}
                    <span style="font-weight:600;font-size:13px;">${esc(c.title)}</span>
                  </div>
                  ${c.summary ? `<div class="dash-card-summary">${esc(c.summary)}</div>` : ""}
                  ${c.blocker ? `<div class="muted"><strong>还差：</strong>${esc(c.blocker)}</div>` : ""}
                  ${c.whyNow ? `<div class="muted"><strong>为什么现在能做：</strong>${esc(c.whyNow)}</div>` : ""}
                  ${c.meta ? `<div class="tiny">${esc(c.meta)}</div>` : ""}
                  ${(c.checklist || [])
                    .map(
                      (chk) => `
                    <label class="chk-row ${chk.done ? "done" : ""}">
                      <input type="checkbox" ${chk.done ? "checked" : ""} data-act="dash-check" data-dash="${esc(dash.id)}" data-card="${esc(c.id)}" data-chk="${esc(chk.id)}" />
                      <span>${esc(chk.label)}</span>
                    </label>`
                    )
                    .join("")}
                </div>`
                )
                .join("")
        }
      </div>
    </div>

    <div class="sticky-bar">
      <input type="text" id="dash-comment-input" placeholder="告诉协调者您希望在「${esc(dash.title)}」里看到或更新什么…" />
      <button class="primary" style="flex:0 0 auto;" data-act="send-dash-comment" data-title="${esc(dash.title)}">发送</button>
    </div>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  const snap = state.snapshot;
  if (!snap) {
    root.innerHTML = `<div class="empty-state"><h3>正在连接 Project Hub…</h3></div>`;
    return;
  }

  const proj = snap.activeProject;
  const projects = snap.projects || [];
  const waitingCount = proj
    ? (proj.threads || []).filter((t) => t.status === "waiting_on_you" || t.status === "error").length
    : 0;
  const pinnedDashboards = proj ? (proj.dashboards || []).filter((d) => d.pinned) : [];
  const closedDashboards = proj ? (proj.dashboards || []).filter((d) => !d.pinned) : [];

  let mainContent = "";
  if (!proj) {
    mainContent = `
      <div class="view-body">
        ${renderNewProjectForm()}
        <div class="empty-state">
          <h3>欢迎使用 Project Hub</h3>
          <p>把本地项目文件夹接入为 Claude 风格的协调者工作台：共享双层记忆、并行讨论串自动唤醒、多目录上下文与实时总览看板。</p>
          <button class="primary" data-act="toggle-new-proj">＋ 初始化第一个协调者项目</button>
        </div>
      </div>
    `;
  } else if (state.activeTab === "threads") {
    mainContent = state.activeThreadId ? renderThreadDetailView(proj) : renderThreadsTab(proj);
  } else if (state.activeTab === "context") {
    mainContent = renderContextTab(proj);
  } else if (state.activeTab === "memory") {
    mainContent = renderMemoryAndSettingsTab(proj);
  } else if (state.activeTab.startsWith("dash:")) {
    mainContent = renderDashboardTab(proj, state.activeTab.slice(5));
  }

  const activeCfg = proj?.config;
  const activeInitial = activeCfg?.name ? activeCfg.name.trim().slice(0, 1).toUpperCase() : "P";

  root.innerHTML = `
    <div class="shell">
      ${renderSidebar()}
      <div class="main">
        <div class="proj-banner">
          <div class="proj-banner-left">
            <div class="proj-avatar" style="background:${esc(activeCfg?.color || "#2563eb")}">${esc(activeInitial)}</div>
            <div class="proj-banner-info">
              <div class="proj-banner-title-row">
                <span class="proj-banner-name">${esc(activeCfg ? activeCfg.name : "未选择项目")}</span>
                ${
                  activeCfg
                    ? activeCfg.paused
                      ? `<span class="badge soft-amber">已暂停</span>`
                      : activeCfg.coordinatorConversationId
                        ? `<span class="badge soft-green">协调者已绑定</span>`
                        : `<span class="badge soft-gray">未绑协调者</span>`
                    : ""
                }
              </div>
              <div class="proj-banner-path">${esc(activeCfg ? activeCfg.defaultDir : "点击右侧 ＋ 初始化或接入本地项目")}</div>
            </div>
          </div>
          <div class="proj-banner-right">
            ${
              projects.length > 0
                ? `<select id="compact-proj-select" class="narrow-switcher" title="切换当前项目">
                    ${projects
                      .map(
                        (p) =>
                          `<option value="${esc(p.key)}" ${p.key === state.activeKey ? "selected" : ""}>${esc(p.name)}${p.waitingCount > 0 ? ` (${p.waitingCount})` : ""}</option>`
                      )
                      .join("")}
                  </select>`
                : ""
            }
            <button class="xs" data-act="toggle-new-proj" title="新建或接入项目">＋ 项目</button>
          </div>
        </div>

        <div class="tabbar">
          <div class="tabs">
            <button class="tab-btn ${state.activeTab === "threads" ? "active" : ""}" data-act="switch-tab" data-tab="threads">
              <span>讨论串</span>
              ${waitingCount > 0 ? `<span class="badge amber">${waitingCount}</span>` : ""}
            </button>
            <button class="tab-btn ${state.activeTab === "context" ? "active" : ""}" data-act="switch-tab" data-tab="context">
              <span>上下文</span>
            </button>
            <button class="tab-btn ${state.activeTab === "memory" ? "active" : ""}" data-act="switch-tab" data-tab="memory">
              <span>记忆与设置</span>
            </button>
            ${pinnedDashboards
              .map(
                (d) => `
              <button class="tab-btn ${state.activeTab === `dash:${d.id}` ? "active" : ""}" data-act="switch-tab" data-tab="dash:${esc(d.id)}">
                <span style="max-width:130px;overflow:hidden;text-overflow:ellipsis;">${esc(d.title)}</span>
                <span class="tab-close" data-act="close-dash-tab" data-did="${esc(d.id)}" title="关闭标签页（不删除看板数据）">×</span>
              </button>`
              )
              .join("")}
          </div>
          <div class="tab-actions">
            ${
              proj
                ? `
              <div class="tab-plus-wrap">
                <button class="tab-btn" data-act="toggle-tab-menu" title="打开已有看板或新建总览标签页">＋</button>
                ${
                  state.showTabMenu
                    ? `
                  <div class="tab-menu">
                    ${
                      closedDashboards.length > 0
                        ? `<div class="tiny" style="padding:3px 8px;">重新打开已关闭的看板</div>` +
                          closedDashboards
                            .map(
                              (d) =>
                                `<button class="tab-menu-item" data-act="open-dash" data-did="${esc(d.id)}"><span>📊 ${esc(d.title)}</span><span class="tiny">打开</span></button>`
                            )
                            .join("") +
                          `<div style="height:1px;background:var(--bd);margin:4px 0;"></div>`
                        : ""
                    }
                    <button class="tab-menu-item" data-act="create-dash"><span>＋ 新建总览看板</span></button>
                  </div>`
                    : ""
                }
              </div>`
                : ""
            }
            ${
              snap?.pluginUpdate?.hasUpdate
                ? `<button class="xs primary" data-act="open-update-card" title="点击查看并一键热更新">⬆️ v${esc(snap.pluginUpdate.latestVersion)}</button>`
                : ""
            }
            <span class="dot ${snap.daemon?.alive ? "green" : "gray"}" title="${snap.daemon?.alive ? "Daemon 在线" : "Daemon 离线"}"></span>
            <button class="xs ghost" data-act="manual-refresh" title="手动刷新">↻</button>
          </div>
        </div>

        ${mainContent}
      </div>
    </div>
  `;
  renderToast();
}

// ============================================================================
// EVENT DELEGATION
// ============================================================================

document.addEventListener("change", async (e) => {
  const target = e.target;
  if (target.dataset?.modelCustom) {
    const customInput = document.getElementById(target.dataset.modelCustom);
    if (customInput) {
      customInput.style.display = target.value === "__custom__" ? "block" : "none";
      if (target.value === "__custom__") customInput.focus();
    }
    return;
  }
  if (target.id === "rt-cron-preset" && target.value) {
    const cronInput = document.getElementById("rt-cron");
    if (cronInput) cronInput.value = target.value;
    return;
  }
  if (target.id === "compact-proj-select" && target.value) {
    state.activeKey = target.value;
    state.browseDir = null;
    state.editingTopic = null;
    state.activeThreadId = null;
    state.threadDetail = null;
    state.threadDraft = "";
    await refreshSnapshot(target.value);
    return;
  }
  if (target.id === "toggle-auto-update") {
    try {
      const res = await callTool("app_updater_action", {
        action: "set_prefs",
        autoInstallUpdates: Boolean(target.checked)
      });
      if (state.snapshot && res?.pluginUpdate) {
        state.snapshot.pluginUpdate = res.pluginUpdate;
      }
      showToast(target.checked ? "已开启新版本自动下载安装" : "已切换为手动确认更新");
      render();
    } catch (err) {
      showToast(`保存更新偏好失败：${err.message}`);
    }
    return;
  }
  if (target.dataset?.act === "dash-check") {
    const dashId = target.dataset.dash;
    const cardId = target.dataset.card;
    const checkId = target.dataset.chk;
    const done = Boolean(target.checked);
    try {
      const canDirectMessage = Boolean(state.caps?.message);
      const res = await callTool("app_toggle_dashboard_check", {
        projectKey: state.activeKey,
        dashboardId: dashId,
        cardId,
        checkId,
        done,
        alsoWakeDaemon: !canDirectMessage
      });
      if (res.dashboard) state.dashboardsById[dashId] = res.dashboard;
      render();
      if (canDirectMessage && res.notifyText) {
        await app.sendMessage({
          role: "user",
          content: [{ type: "text", text: res.notifyText }]
        });
        showToast("已保存并通知协调者");
      } else {
        showToast("已保存并通过守护进程通知协调者");
      }
    } catch (err) {
      showToast(`勾选失败：${err.message}`);
      refreshDashboard(dashId);
    }
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "search-threads") {
    state.searchThreads = e.target.value;
    render();
    const el = document.getElementById("search-threads");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  } else if (e.target.id === "thread-followup-input") {
    state.threadDraft = e.target.value;
  }
});

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) {
    if (state.showTabMenu) {
      state.showTabMenu = false;
      render();
    }
    return;
  }
  const act = el.dataset.act;
  if (act !== "toggle-tab-menu" && state.showTabMenu) {
    state.showTabMenu = false;
  }

  try {
    if (act === "select-proj") {
      state.activeKey = el.dataset.key;
      state.browseDir = null;
      state.editingTopic = null;
      state.activeTab = "threads";
      state.activeThreadId = null;
      state.threadDetail = null;
      state.threadDraft = "";
      await refreshSnapshot(el.dataset.key);
    } else if (act === "switch-tab") {
      const nextTab = el.dataset.tab;
      if (nextTab === "threads" && state.activeThreadId) {
        state.activeThreadId = null;
        state.threadDetail = null;
      }
      state.activeTab = nextTab;
      render();
      if (state.activeTab.startsWith("dash:")) {
        await refreshDashboard(state.activeTab.slice(5));
      }
    } else if (act === "open-thread") {
      await openThreadDetail(el.dataset.tid);
    } else if (act === "close-thread") {
      closeThreadDetail();
      await refreshSnapshot(null, { fromPoll: false });
    } else if (act === "refresh-thread") {
      await refreshThreadDetail(el.dataset.tid || state.activeThreadId);
      showToast("已刷新对话记录");
    } else if (act === "send-thread-followup") {
      const tid = el.dataset.tid || state.activeThreadId;
      const inp = document.getElementById("thread-followup-input");
      const msg = (inp ? inp.value : state.threadDraft).trim();
      if (!msg) {
        showToast("请输入追问内容");
        return;
      }
      state.threadSending = true;
      state.threadPendingBubble = {
        text: msg,
        sentAt: new Date().toISOString(),
        baseSig: state.threadDetail?.transcript?.signature || ""
      };
      state.threadDraft = "";
      if (inp) inp.value = "";
      render();
      scrollThreadChatToBottom();
      try {
        const res = await callTool("app_send_thread_message", {
          projectKey: state.activeKey,
          threadId: tid,
          message: msg
        });
        if (res?.thread && state.threadDetail?.thread?.id === tid) {
          state.threadDetail.thread = res.thread;
        }
        if (res?.snapshot) {
          state.snapshot = res.snapshot;
          state.lastSnapSig = JSON.stringify(res.snapshot);
        }
        showToast("已投递追问，讨论串正在处理…");
      } catch (sendErr) {
        state.threadPendingBubble = null;
        state.threadDraft = msg;
        showToast(`发送追问失败：${sendErr.message}`);
      } finally {
        state.threadSending = false;
        render();
        scrollThreadChatToBottom();
      }
    } else if (act === "manual-refresh") {
      if (state.activeTab === "threads" && state.activeThreadId) {
        await refreshThreadDetail(state.activeThreadId);
      } else {
        await refreshSnapshot();
      }
      showToast("已刷新");
    } else if (act === "toggle-new-proj") {
      state.showNewProject = !state.showNewProject;
      if (state.showNewProject && !state.detectedNative) {
        try {
          const detRes = await callTool("app_detect_current_session", {});
          state.detectedNative = detRes?.detected || null;
        } catch {}
      }
      render();
    } else if (act === "detect-native") {
      const detRes = await callTool("app_detect_current_session", {});
      state.detectedNative = detRes?.detected || null;
      render();
      showToast(
        state.detectedNative?.defaultDir
          ? `已读取当前目录：${state.detectedNative.defaultDir}`
          : "未检测到活跃的原生项目文件夹，请先在左侧原生项目里发一条消息或手动填路径"
      );
    } else if (act === "submit-new-proj") {
      const name = document.getElementById("np-name")?.value.trim();
      const defaultDir = document.getElementById("np-dir")?.value.trim();
      const linkedRaw = document.getElementById("np-linked")?.value.trim();
      const threadDefaultModel = readModelPickerValue("np-model", "np-model-custom", "inherit");
      const bindAsCoordinator = Boolean(document.getElementById("np-bind-coord")?.checked);
      const importExistingThreads = Boolean(document.getElementById("np-import-legacy")?.checked);
      if (!name || !defaultDir) {
        showToast("请填写项目名称和默认本地文件夹路径");
        return;
      }
      const linkedDirs = linkedRaw ? linkedRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
      const res = await callTool("app_init_project", {
        name,
        defaultDir,
        linkedDirs,
        antigravityProjectId: state.detectedNative?.antigravityProjectId || undefined,
        coordinatorConversationId: state.detectedNative?.conversationId || undefined,
        bindAsCoordinator,
        importExistingThreads,
        threadDefaultModel
      });
      state.showNewProject = false;
      state.detectedNative = null;
      applySnapshot(res.snapshot);
      showToast(
        `已接入项目「${name}」${res.pinned ? "并置顶协调者" : ""}${res.importedCount > 0 ? `，导入 ${res.importedCount} 条历史对话` : ""}`
      );
    } else if (act === "toggle-new-thread") {
      state.showNewThread = !state.showNewThread;
      render();
    } else if (act === "submit-new-thread") {
      const title = document.getElementById("nt-title")?.value.trim();
      const prompt = document.getElementById("nt-prompt")?.value.trim();
      const chosenModel = readModelPickerValue("nt-model", "nt-model-custom", "");
      if (!title || !prompt) {
        showToast("请填写讨论串标题和任务内容");
        return;
      }
      // Remember custom model ID if user typed a new one
      if (chosenModel && !BUILTIN_MODELS.some((b) => b.value === chosenModel)) {
        const prevPresets = state.snapshot?.activeProject?.config?.models?.customPresets || [];
        if (!prevPresets.includes(chosenModel)) {
          await callTool("app_update_project", {
            projectKey: state.activeKey,
            patch: { models: { customPresets: [...prevPresets, chosenModel] } }
          });
        }
      }
      const res = await callTool("app_dispatch_thread", {
        projectKey: state.activeKey,
        title,
        prompt,
        model: chosenModel || undefined
      });
      state.showNewThread = false;
      applySnapshot(res.snapshot);
      showToast(`已派发讨论串「${title}」`);
    } else if (act === "toggle-resolved") {
      state.showResolved = !state.showResolved;
      render();
    } else if (act === "copy-conv") {
      const link = `[${el.dataset.title}](conversation://${el.dataset.cid})`;
      try {
        await navigator.clipboard.writeText(link);
        showToast("已复制直达链接（粘贴到聊天可点击跳转）");
      } catch {
        showToast(`conversation://${el.dataset.cid}`);
      }
    } else if (act === "thread-read") {
      const res = await callTool("app_update_thread", {
        projectKey: state.activeKey,
        threadId: el.dataset.tid,
        unread: false
      });
      applySnapshot(res.snapshot);
    } else if (act === "thread-resolve") {
      const res = await callTool("app_update_thread", {
        projectKey: state.activeKey,
        threadId: el.dataset.tid,
        status: "resolved",
        unread: false
      });
      if (state.activeThreadId === el.dataset.tid && state.threadDetail?.thread) {
        state.threadDetail.thread = { ...state.threadDetail.thread, status: "resolved", unread: false };
      }
      applySnapshot(res.snapshot);
      showToast("已标记为已解决");
    } else if (act === "thread-reopen") {
      const res = await callTool("app_update_thread", {
        projectKey: state.activeKey,
        threadId: el.dataset.tid,
        status: "idle"
      });
      if (state.activeThreadId === el.dataset.tid && state.threadDetail?.thread) {
        state.threadDetail.thread = { ...state.threadDetail.thread, status: "idle" };
      }
      applySnapshot(res.snapshot);
    } else if (act === "jump-instructions") {
      state.activeTab = "memory";
      state.settingsSubTab = "memory";
      render();
    } else if (act === "browse-dir") {
      await loadFolder(el.dataset.path);
    } else if (act === "browse-root") {
      state.browseDir = null;
      render();
    } else if (act === "open-file") {
      await openLocalFileInSidePane(el.dataset.path);
    } else if (act === "attach-file") {
      await attachFileToContext(el.dataset.path);
    } else if (act === "toggle-pin") {
      await callTool("app_toggle_pin", {
        projectKey: state.activeKey,
        filePath: el.dataset.path,
        label: el.dataset.label,
        isDir: el.dataset.isdir === "1"
      });
      await refreshSnapshot();
      showToast("已更新置顶");
    } else if (act === "set-subtab") {
      state.settingsSubTab = el.dataset.sub;
      render();
    } else if (act === "save-instructions") {
      const content = document.getElementById("ed-instructions")?.value ?? "";
      await callTool("app_save_instructions", { projectKey: state.activeKey, content });
      await refreshSnapshot();
      showToast("项目指令已保存");
    } else if (act === "edit-memory-index") {
      const res = await callTool("app_read_memory", { projectKey: state.activeKey });
      state.editingTopic = "MEMORY.md";
      state.editingContent = res.content || "";
      render();
    } else if (act === "edit-topic") {
      const res = await callTool("app_read_memory", {
        projectKey: state.activeKey,
        topicName: el.dataset.name
      });
      state.editingTopic = res.filename;
      state.editingContent = res.content || "";
      render();
    } else if (act === "close-mem-editor") {
      state.editingTopic = null;
      render();
    } else if (act === "save-mem-editor") {
      const content = document.getElementById("ed-mem-content")?.value ?? "";
      const isIdx = state.editingTopic === "MEMORY.md";
      await callTool("app_save_memory", {
        projectKey: state.activeKey,
        target: isIdx ? "index" : "topic",
        topicName: isIdx ? undefined : state.editingTopic,
        content
      });
      state.editingTopic = null;
      await refreshSnapshot();
      showToast("记忆已保存");
    } else if (act === "toggle-new-topic") {
      state.showNewTopic = !state.showNewTopic;
      render();
    } else if (act === "submit-new-topic") {
      const topicName = document.getElementById("new-topic-name")?.value.trim();
      const content = document.getElementById("new-topic-body")?.value ?? "";
      if (!topicName) {
        showToast("请输入专题文件名");
        return;
      }
      await callTool("app_save_memory", {
        projectKey: state.activeKey,
        target: "topic",
        topicName,
        content
      });
      state.showNewTopic = false;
      await refreshSnapshot();
      showToast(`已创建专题记忆 ${topicName}`);
    } else if (act === "del-topic") {
      await callTool("app_delete_memory_topic", {
        projectKey: state.activeKey,
        topicName: el.dataset.name
      });
      await refreshSnapshot();
      showToast(`已删除 ${el.dataset.name}`);
    } else if (act === "slim-memory") {
      await sendToCoordinator(
        `［记忆瘦身请求］请检查项目「${state.snapshot?.activeProject?.config?.name}」的 MEMORY.md，将冗长历史明细逐字拆分到 memory/topics/ 专题文件，并保留精炼索引以降低 MEMORY.md 字节占用。`,
        "MEMORY.md 瘦身"
      );
    } else if (act === "send-nl-mem") {
      const inp = document.getElementById("nl-mem-input");
      const val = inp?.value.trim();
      if (!val) return;
      inp.value = "";
      await sendToCoordinator(
        `［记忆修改指令］项目：${state.snapshot?.activeProject?.config?.name} (${state.activeKey})\n请按以下要求更新本项目的 MEMORY.md 或 memory/topics/ 专题记忆：${val}`,
        "修改项目记忆"
      );
    } else if (act === "toggle-new-routine") {
      state.showNewRoutine = !state.showNewRoutine;
      if (!state.showNewRoutine) state.editingRoutineId = null;
      render();
    } else if (act === "edit-routine") {
      state.editingRoutineId = el.dataset.rid;
      state.showNewRoutine = true;
      render();
    } else if (act === "save-routine") {
      const name = document.getElementById("rt-name")?.value.trim();
      const cron = document.getElementById("rt-cron")?.value.trim();
      const target = document.getElementById("rt-target")?.value || "coordinator";
      const model = readModelPickerValue("rt-model", "rt-model-custom", "inherit");
      const prompt = document.getElementById("rt-prompt")?.value.trim();
      if (!name || !cron || !prompt) {
        showToast("请填写例程名称、5 段 Cron 和执行指令");
        return;
      }
      const existing = state.editingRoutineId
        ? (state.snapshot?.activeProject?.routines || []).find((r) => r.id === state.editingRoutineId)
        : null;
      const res = await callTool("app_upsert_routine", {
        projectKey: state.activeKey,
        id: state.editingRoutineId || undefined,
        name,
        cron,
        target,
        model,
        prompt,
        enabled: existing ? existing.enabled : true
      });
      state.showNewRoutine = false;
      state.editingRoutineId = null;
      applySnapshot(res.snapshot);
      showToast(`已保存定时巡查「${name}」`);
    } else if (act === "toggle-routine-enabled") {
      const r = (state.snapshot?.activeProject?.routines || []).find((x) => x.id === el.dataset.rid);
      if (!r) return;
      const res = await callTool("app_upsert_routine", {
        projectKey: state.activeKey,
        id: r.id,
        name: r.name,
        cron: r.cron,
        target: r.target,
        model: r.model,
        prompt: r.prompt,
        enabled: !r.enabled
      });
      applySnapshot(res.snapshot);
      showToast(!r.enabled ? "已启用定时巡查" : "已停用定时巡查");
    } else if (act === "del-routine") {
      const res = await callTool("app_delete_routine", {
        projectKey: state.activeKey,
        routineId: el.dataset.rid
      });
      applySnapshot(res.snapshot);
      showToast("已删除定时巡查");
    } else if (act === "run-routine") {
      await callTool("app_run_routine_now", {
        projectKey: state.activeKey,
        routineId: el.dataset.rid
      });
      showToast("已触发立即执行，请留意协调者或讨论串进展");
    } else if (act === "save-general") {
      const name = document.getElementById("set-name")?.value.trim();
      const description = document.getElementById("set-desc")?.value ?? "";
      const coordinator = readModelPickerValue("set-coord-model", "set-coord-model-custom", "inherit");
      const threadDefault = readModelPickerValue("set-thread-model", "set-thread-model-custom", "inherit");
      const prevPresets = state.snapshot?.activeProject?.config?.models?.customPresets || [];
      const nextPresets = [...prevPresets];
      for (const m of [coordinator, threadDefault]) {
        if (m && m !== "inherit" && !BUILTIN_MODELS.some((b) => b.value === m) && !nextPresets.includes(m)) {
          nextPresets.push(m);
        }
      }
      const res = await callTool("app_update_project", {
        projectKey: state.activeKey,
        patch: { name, description, models: { coordinator, threadDefault, customPresets: nextPresets } }
      });
      applySnapshot(res.snapshot);
      showToast("通用与模型设置已保存");
    } else if (act === "add-linked-dir") {
      const p = document.getElementById("add-linked-path")?.value.trim();
      if (!p) return;
      const cur = state.snapshot?.activeProject?.config?.linkedDirs || [];
      const label = p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
      const res = await callTool("app_update_project", {
        projectKey: state.activeKey,
        patch: { linkedDirs: [...cur, { path: p, label, isDefault: false }] }
      });
      applySnapshot(res.snapshot);
      showToast("已添加关联文件夹");
    } else if (act === "remove-linked-dir") {
      const idx = Number(el.dataset.idx);
      const cur = [...(state.snapshot?.activeProject?.config?.linkedDirs || [])];
      cur.splice(idx, 1);
      const res = await callTool("app_update_project", {
        projectKey: state.activeKey,
        patch: { linkedDirs: cur }
      });
      applySnapshot(res.snapshot);
      showToast("已移除关联文件夹");
    } else if (act === "toggle-pause") {
      const curPaused = Boolean(state.snapshot?.activeProject?.config?.paused);
      const res = await callTool("app_update_project", {
        projectKey: state.activeKey,
        patch: { paused: !curPaused }
      });
      applySnapshot(res.snapshot);
      showToast(!curPaused ? "项目已暂停" : "项目已恢复");
    } else if (act === "toggle-archive-resolved") {
      const curVal = state.snapshot?.activeProject?.config?.archiveResolvedThreads !== false;
      const res = await callTool("app_update_project", {
        projectKey: state.activeKey,
        patch: { archiveResolvedThreads: !curVal }
      });
      applySnapshot(res.snapshot);
      showToast(!curVal ? "已开启：已解决讨论串自动归档" : "已关闭：已解决讨论串保留在左侧");
    } else if (act === "save-cross-allow") {
      const raw = document.getElementById("set-cross-allow")?.value ?? "";
      const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
      const res = await callTool("app_update_project", {
        projectKey: state.activeKey,
        patch: { crossProjectReadAllowlist: list }
      });
      applySnapshot(res.snapshot);
      showToast("跨项目只读权限已保存");
    } else if (act === "tray-cmd") {
      await callTool("app_tray_control", { action: el.dataset.cmd });
      setTimeout(() => refreshSnapshot(), 600);
      showToast("已执行托盘/提醒指令");
    } else if (act === "sync-native-threads" || act === "sync-native-and-summarize") {
      const wakeSummarize = act === "sync-native-and-summarize";
      const includeArchived = Boolean(document.getElementById("sync-include-archived")?.checked);
      state.syncingLegacy = true;
      render();
      try {
        const res = await callTool("app_sync_native_threads", {
          projectKey: state.activeKey,
          includeArchived,
          archiveOlderThanDays: 14,
          wakeCoordinatorToSummarize: wakeSummarize
        });
        applySnapshot(res.snapshot);
        if (res.importedCount > 0) {
          showToast(
            `已收编 ${res.importedCount} 条历史对话${wakeSummarize ? "，已通知协调者提炼 MEMORY.md" : ""}`
          );
        } else {
          showToast(`未发现新的未纳管对话（已跳过 ${res.skippedExistingCount || 0} 条已纳管对话）`);
        }
      } finally {
        state.syncingLegacy = false;
        render();
      }
    } else if (act === "open-update-card") {
      if (state.activeKey) {
        state.activeTab = "memory";
        state.settingsSubTab = "advanced";
        render();
        setTimeout(() => {
          document.getElementById("update-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 60);
      } else {
        showToast("正在检查 GitHub 最新版本…");
        const res = await callTool("app_updater_action", { action: "check", force: true });
        if (state.snapshot && res?.pluginUpdate) state.snapshot.pluginUpdate = res.pluginUpdate;
        render();
        showToast(
          res?.hasUpdate
            ? `发现新版本 v${res.latestVersion}（请先接入任意项目在设置页一键更新）`
            : `当前已是最新版本 v${res?.currentVersion || "1.2.0"}`
        );
      }
    } else if (act === "check-update") {
      state.checkingUpdate = true;
      render();
      try {
        const res = await callTool("app_updater_action", { action: "check", force: true });
        if (state.snapshot && res?.pluginUpdate) {
          state.snapshot.pluginUpdate = res.pluginUpdate;
        }
        if (res?.error) {
          showToast(`检查更新失败：${res.error}`);
        } else if (res?.hasUpdate) {
          showToast(`发现新版本 v${res.latestVersion}，可点击一键热更新`);
        } else {
          showToast(`当前已是最新版本 v${res?.currentVersion || "1.1.0"}`);
        }
      } finally {
        state.checkingUpdate = false;
        render();
      }
    } else if (act === "install-update") {
      state.installingUpdate = true;
      render();
      try {
        const res = await callTool("app_updater_action", { action: "install" });
        if (state.snapshot && res?.pluginUpdate) {
          state.snapshot.pluginUpdate = res.pluginUpdate;
        }
        if (res?.ok && res?.updated) {
          showToast(res.message || `已更新至 v${res.currentVersion}，重开面板即可加载新界面`);
        } else if (res?.ok && !res?.updated) {
          showToast(res.message || `当前已是最新版本 v${res.currentVersion}`);
        } else {
          showToast(`热更新失败：${res?.error || "请稍后重试"}`);
        }
      } finally {
        state.installingUpdate = false;
        render();
      }
    } else if (act === "copy-release-url") {
      const url = el.dataset.url || "https://github.com/TheMGVA/antigravity-project-hub/releases/latest";
      try {
        await navigator.clipboard.writeText(url);
        showToast("已复制 GitHub Release 链接");
      } catch {
        showToast(url);
      }
    } else if (act === "ask-unregister-proj") {
      state.confirmUnregisterKey = state.activeKey;
      render();
    } else if (act === "cancel-unregister-proj") {
      state.confirmUnregisterKey = null;
      render();
    } else if (act === "confirm-unregister-proj") {
      const removedName = state.snapshot?.activeProject?.config?.name || state.activeKey;
      const res = await callTool("app_unregister_project", { projectKey: state.activeKey });
      state.confirmUnregisterKey = null;
      state.activeKey = null;
      state.activeTab = "threads";
      applySnapshot(res.snapshot);
      showToast(`已移除项目「${removedName}」（本地文件未删除）`);
    } else if (act === "toggle-tab-menu") {
      const closed = (state.snapshot?.activeProject?.dashboards || []).filter((d) => !d.pinned);
      if (closed.length === 0) {
        // If no closed dashboards exist, open quick menu or directly show menu with Create
        state.showTabMenu = !state.showTabMenu;
      } else {
        state.showTabMenu = !state.showTabMenu;
      }
      render();
    } else if (act === "close-dash-tab") {
      e.stopPropagation();
      const did = el.dataset.did;
      const res = await callTool("app_set_dashboard_pinned", {
        projectKey: state.activeKey,
        dashboardId: did,
        pinned: false
      });
      if (state.activeTab === `dash:${did}`) {
        state.activeTab = "threads";
      }
      applySnapshot(res.snapshot);
      showToast("已关闭标签页（随时可在 ＋ 或 Artifacts 重新打开）");
    } else if (act === "open-dash") {
      const did = el.dataset.did;
      const res = await callTool("app_set_dashboard_pinned", {
        projectKey: state.activeKey,
        dashboardId: did,
        pinned: true
      });
      state.activeTab = `dash:${did}`;
      if (res.dashboard) state.dashboardsById[did] = res.dashboard;
      applySnapshot(res.snapshot);
      await refreshDashboard(did, true);
    } else if (act === "create-dash") {
      const existing = state.snapshot?.activeProject?.dashboards || [];
      const newId = existing.some((d) => d.id === "overview") ? `board-${Date.now().toString(36).slice(-4)}` : "overview";
      const newTitle = existing.length === 0
        ? `${state.snapshot?.activeProject?.config?.name || "项目"} · 进度总览`
        : `自定义看板 ${existing.length + 1}`;
      const res = await callTool("app_create_dashboard", {
        projectKey: state.activeKey,
        id: newId,
        title: newTitle
      });
      applySnapshot(res.snapshot);
      state.activeTab = `dash:${res.dashboard.id}`;
      state.dashboardsById[res.dashboard.id] = res.dashboard;
      render();
      showToast(`已创建交互总览「${res.dashboard.title}」`);
    } else if (act === "dash-sec") {
      state.activeDashSection = el.dataset.sec;
      render();
    } else if (act === "send-dash-comment") {
      const inp = document.getElementById("dash-comment-input");
      const val = inp?.value.trim();
      if (!val) return;
      inp.value = "";
      await sendToCoordinator(
        `［总览留言］关于「${el.dataset.title}」：${val}`,
        `总览留言 · ${el.dataset.title}`
      );
    }
  } catch (err) {
    showToast(`操作失败：${err.message}`);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    if (e.target.id === "nl-mem-input") {
      e.preventDefault();
      document.querySelector('[data-act="send-nl-mem"]')?.click();
    } else if (e.target.id === "dash-comment-input") {
      e.preventDefault();
      document.querySelector('[data-act="send-dash-comment"]')?.click();
    }
  }
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && e.target.id === "thread-followup-input") {
    e.preventDefault();
    document.querySelector('[data-act="send-thread-followup"]')?.click();
  }
  if (e.key === "Escape" && state.activeTab === "threads" && state.activeThreadId) {
    const tag = document.activeElement?.tagName;
    if (tag !== "TEXTAREA" && tag !== "INPUT" && tag !== "SELECT") {
      closeThreadDetail();
      refreshSnapshot();
    }
  }
});

// ============================================================================
// MCP APPS SDK LIFECYCLE
// ============================================================================

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applySnapshot(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

(async () => {
  await app.connect();
  state.caps = app.getHostCapabilities() || {};
  const initCtx = app.getHostContext();
  if (initCtx?.theme) applyDocumentTheme(initCtx.theme);
  if (initCtx?.styles?.variables) applyHostStyleVariables(initCtx.styles.variables);

  if (!state.snapshot) {
    await refreshSnapshot();
  }

  // Live background refresh while view is visible
  setInterval(() => {
    if (document.hidden) return;
    if (state.activeTab === "threads" && state.activeThreadId) {
      refreshThreadDetail(state.activeThreadId, { fromPoll: true });
      return;
    }
    if (isUserEditingOrFormOpen()) return;
    refreshSnapshot(null, { fromPoll: true });
  }, 3500);
})();
