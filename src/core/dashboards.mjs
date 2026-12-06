import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  getProjectHubPaths,
  nowIso,
  readJsonSafe,
  slugifyKey,
  withFileLockSync,
  writeJsonAtomic
} from "./paths.mjs";

function sanitizeDashboardId(id) {
  const raw = String(id || "overview").trim().replace(/\.json$/i, "");
  const clean = slugifyKey(raw || "overview");
  return clean || "overview";
}

function getDashboardFile(defaultDir, id, { createDir = false } = {}) {
  const paths = getProjectHubPaths(defaultDir);
  if (createDir) ensureDir(paths.dashboardsDir);
  return path.join(paths.dashboardsDir, `${sanitizeDashboardId(id)}.json`);
}

export function listDashboards(defaultDir) {
  const paths = getProjectHubPaths(defaultDir);
  if (!fs.existsSync(paths.dashboardsDir)) return [];
  return fs
    .readdirSync(paths.dashboardsDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".json"))
    .map((d) => {
      const full = path.join(paths.dashboardsDir, d.name);
      const data = readJsonSafe(full, null);
      if (!data) return null;
      let st = null;
      try {
        st = fs.statSync(full);
      } catch {
        return null;
      }
      return {
        id: data.id || d.name.replace(/\.json$/i, ""),
        title: data.title || d.name.replace(/\.json$/i, ""),
        subtitle: data.subtitle || "",
        pinned: data.pinned !== false,
        version: data.version || 1,
        updatedAt: data.updatedAt || st.mtime.toISOString(),
        path: full
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

export function getDashboard(defaultDir, id) {
  const file = getDashboardFile(defaultDir, id, { createDir: false });
  const data = readJsonSafe(file, null);
  if (!data) return null;
  return { ...data, path: file };
}

export function upsertDashboard(defaultDir, id, data) {
  const dashId = sanitizeDashboardId(id || data?.id || "overview");
  const file = getDashboardFile(defaultDir, dashId, { createDir: true });
  return withFileLockSync(`${file}.lock`, () => {
    const prev = readJsonSafe(file, null);
    const nextVersion = (prev?.version || 0) + 1;
    const payload = {
      id: dashId,
      title: data.title || prev?.title || "项目进度总览",
      subtitle: data.subtitle ?? prev?.subtitle ?? "",
      tags: Array.isArray(data.tags) ? data.tags : prev?.tags || [],
      pinned: data.pinned !== undefined ? Boolean(data.pinned) : prev?.pinned !== false,
      version: nextVersion,
      updatedAt: nowIso(),
      milestones: Array.isArray(data.milestones) ? data.milestones : prev?.milestones || [],
      sections: Array.isArray(data.sections) ? data.sections : prev?.sections || []
    };
    writeJsonAtomic(file, payload);
    return { ...payload, path: file };
  });
}

export function setDashboardPinned(defaultDir, dashboardId, pinned) {
  const file = getDashboardFile(defaultDir, dashboardId, { createDir: false });
  return withFileLockSync(`${file}.lock`, () => {
    const dash = readJsonSafe(file, null);
    if (!dash) throw new Error(`Dashboard not found: ${dashboardId}`);
    const next = {
      ...dash,
      pinned: Boolean(pinned),
      version: (dash.version || 1) + 1,
      updatedAt: nowIso()
    };
    delete next.path;
    writeJsonAtomic(file, next);
    return { ...next, path: file };
  });
}

export function createStarterDashboard(defaultDir, { projectName = "本项目", id = "overview", title } = {}) {
  return upsertDashboard(defaultDir, id, {
    title: title || `${projectName} · 总览看板`,
    subtitle: "实时连接 · 数据有变化时页面会自动刷新；卡片底部打勾后会自动通知协调者。",
    tags: [projectName, "实时总览"],
    pinned: true,
    milestones: [
      { id: "m1", label: "阶段一目标", date: "", note: "在总览或协调者对话中更新日期与节点" }
    ],
    sections: [
      {
        id: "now",
        title: "现在可做",
        description: "不阻塞、此刻就能推进的事项；完成后勾选卡片底部复选框，自动发消息通知协调者。",
        cards: [
          {
            id: "card-init",
            badge: "本机",
            title: "梳理项目初始目标与讨论串分工",
            status: "active",
            summary: "已接入 Project Hub，支持共享双层记忆、并行讨论串自动唤醒与交互式总览看板。",
            blocker: "无。",
            whyNow: "先明确项目指令（instructions.md）与初始里程碑，后续所有讨论串都会自动继承。",
            meta: "协调者维护 · 可随时通过对话或 MCP 更新",
            checklist: [
              { id: "chk-1", label: "确认项目指令与关联本地文件夹无误", done: false, doneAt: null }
            ]
          }
        ]
      },
      {
        id: "todo",
        title: "待办",
        description: "等待你拍板、转发或授权的事项。",
        cards: []
      },
      {
        id: "decisions",
        title: "决策记录",
        description: "关键技术与排期决策沉淀。",
        cards: []
      }
    ]
  });
}

export function toggleDashboardCheck(defaultDir, { dashboardId, cardId, checkId, done }) {
  const dashId = sanitizeDashboardId(dashboardId || "overview");
  const file = getDashboardFile(defaultDir, dashId, { createDir: false });
  return withFileLockSync(`${file}.lock`, () => {
    const dash = readJsonSafe(file, null);
    if (!dash) throw new Error(`Dashboard not found: ${dashboardId}`);

    let targetCard = null;
    let targetCheck = null;
    outer: for (const sec of dash.sections || []) {
      for (const card of sec.cards || []) {
        if (card.id === cardId) {
          for (const item of card.checklist || []) {
            if (item.id === checkId) {
              targetCard = card;
              targetCheck = item;
              break outer;
            }
          }
        }
      }
    }
    if (!targetCard || !targetCheck) {
      throw new Error(`Checklist item not found: ${cardId}/${checkId}`);
    }

    targetCheck.done = Boolean(done);
    targetCheck.doneAt = targetCheck.done ? nowIso() : null;
    const saved = {
      ...dash,
      id: dashId,
      version: (dash.version || 0) + 1,
      updatedAt: nowIso()
    };
    delete saved.path;
    writeJsonAtomic(file, saved);
    const savedWithPath = { ...saved, path: file };

    const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
    const actionWord = targetCheck.done ? "已完成" : "已取消勾选";
    const notifyText = `［总览打勾］${actionWord}：${targetCheck.label}（看板「${saved.title}」/ 卡片「${targetCard.title}」，记录 ${dashboardId}/${checkId}，${stamp}）`;

    return {
      dashboard: savedWithPath,
      card: targetCard,
      check: targetCheck,
      notifyText
    };
  });
}
