import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  getProjectHubPaths,
  normalizePathWin,
  nowIso,
  readJsonSafe,
  resolveGlobalDataDir,
  slugifyKey,
  writeFileAtomic,
  writeJsonAtomic
} from "./paths.mjs";
import { initProjectDb } from "./db.mjs";

export function getRegistryPath(globalDataDir) {
  const dir = resolveGlobalDataDir(globalDataDir);
  ensureDir(dir);
  return path.join(dir, "registry.json");
}

export function loadRegistry(globalDataDir) {
  const regPath = getRegistryPath(globalDataDir);
  const raw = readJsonSafe(regPath, null);
  if (raw && typeof raw === "object") {
    return {
      version: 1,
      projects: raw.projects || {},
      conversationMap: raw.conversationMap || {}
    };
  }
  return { version: 1, projects: {}, conversationMap: {} };
}

export function saveRegistry(registry, globalDataDir) {
  const regPath = getRegistryPath(globalDataDir);
  writeJsonAtomic(regPath, {
    version: 1,
    updatedAt: nowIso(),
    projects: registry.projects || {},
    conversationMap: registry.conversationMap || {}
  });
}

export function readProjectConfig(defaultDir) {
  const p = getProjectHubPaths(defaultDir);
  return readJsonSafe(p.projectJson, null);
}

export function writeProjectConfig(defaultDir, config) {
  const p = getProjectHubPaths(defaultDir);
  config.updatedAt = nowIso();
  writeJsonAtomic(p.projectJson, config);
  return config;
}

export function initProject({
  name,
  defaultDir,
  key,
  description = "",
  icon = "folder",
  color = "#2563eb",
  antigravityProjectId = null,
  coordinatorConversationId = null,
  linkedDirs = [],
  models = {}
}, globalDataDir) {
  if (!defaultDir) throw new Error("defaultDir is required");
  const resolvedDir = path.resolve(defaultDir);
  ensureDir(resolvedDir);

  const paths = getProjectHubPaths(resolvedDir);
  ensureDir(paths.hubDir);
  ensureDir(paths.memoryDir);
  ensureDir(paths.memoryTopicsDir);
  ensureDir(paths.libraryDir);
  ensureDir(paths.artifactsDir);
  ensureDir(paths.uploadsDir);
  ensureDir(paths.dashboardsDir);

  const registry = loadRegistry(globalDataDir);
  const normDir = normalizePathWin(resolvedDir);

  // Reuse existing key if this directory is already registered
  let existingKey = Object.values(registry.projects).find(
    (proj) => normalizePathWin(proj.defaultDir) === normDir
  )?.key;

  const projectKey = existingKey || key || slugifyKey(name || path.basename(resolvedDir));
  const now = nowIso();

  const existingCfg = readJsonSafe(paths.projectJson, null);
  const normalizedLinked = [
    { path: resolvedDir, label: path.basename(resolvedDir), isDefault: true },
    ...linkedDirs
      .filter((d) => d && normalizePathWin(typeof d === "string" ? d : d.path) !== normDir)
      .map((d) =>
        typeof d === "string"
          ? { path: path.resolve(d), label: path.basename(d), isDefault: false }
          : { path: path.resolve(d.path), label: d.label || path.basename(d.path), isDefault: false }
      )
  ];

  const config = existingCfg
    ? {
        ...existingCfg,
        key: projectKey,
        name: name || existingCfg.name,
        description: description !== "" ? description : existingCfg.description || "",
        antigravityProjectId: antigravityProjectId ?? existingCfg.antigravityProjectId ?? null,
        coordinatorConversationId: coordinatorConversationId ?? existingCfg.coordinatorConversationId ?? null,
        updatedAt: now
      }
    : {
        key: projectKey,
        name: name || path.basename(resolvedDir),
        description,
        icon,
        color,
        defaultDir: resolvedDir,
        antigravityProjectId,
        coordinatorConversationId,
        linkedDirs: normalizedLinked,
        models: {
          coordinator: models.coordinator || "inherit",
          threadDefault: models.threadDefault || "inherit"
        },
        memoryConfig: {
          warnBytes: 12288,
          softLimitBytes: 16384
        },
        paused: false,
        archiveResolvedThreads: true,
        crossProjectReadAllowlist: [],
        notifications: {
          toast: true,
          sound: true,
          overlay: true,
          taskbarFlash: true
        },
        createdAt: now,
        updatedAt: now
      };

  writeJsonAtomic(paths.projectJson, config);

  if (!fs.existsSync(paths.instructionsMd)) {
    writeFileAtomic(
      paths.instructionsMd,
      `# ${config.name} — 项目指令\n\n> 在此编写本项目的常驻规则、模型分工、验收标准与约束。所有新建讨论串启动时会自动继承此文件。\n>\n> 提示：协调者默认采用「极简参谋长」风格（先对齐歧义、忠实透传用户意图、传目标与约束而不微观指挥实现）；如需调整本项目协调者的回复详略或派发偏好，可直接写在此处。\n`
    );
  }
  if (!fs.existsSync(paths.memoryIndexMd)) {
    writeFileAtomic(
      paths.memoryIndexMd,
      `# ${config.name} — 共享记忆索引 (MEMORY.md)\n\n> 常驻层：所有讨论串启动时自动读取。请保持精炼（建议不超过 12KB），长明细拆分到 \`memory/topics/\` 并在此留一行索引。\n\n## 当前核心状态\n- 项目已初始化于 ${now}\n\n## 专题记忆索引\n- （暂无）\n`
    );
  }
  if (!fs.existsSync(paths.pinnedJson)) {
    writeJsonAtomic(paths.pinnedJson, []);
  }

  // Initialize SQLite schema
  const db = initProjectDb(resolvedDir);
  db.close();

  // Register globally
  registry.projects[projectKey] = {
    key: projectKey,
    name: config.name,
    icon: config.icon,
    color: config.color,
    defaultDir: resolvedDir,
    antigravityProjectId: config.antigravityProjectId,
    coordinatorConversationId: config.coordinatorConversationId,
    paused: Boolean(config.paused),
    updatedAt: now
  };

  if (config.coordinatorConversationId) {
    registry.conversationMap[config.coordinatorConversationId] = {
      projectKey,
      role: "coordinator",
      title: config.name,
      registeredAt: now
    };
  }

  saveRegistry(registry, globalDataDir);
  return { config, paths };
}

export function listProjects(globalDataDir) {
  const registry = loadRegistry(globalDataDir);
  return Object.values(registry.projects).map((entry) => {
    const cfg = readProjectConfig(entry.defaultDir);
    return cfg ? { ...entry, ...cfg } : { ...entry, missing: true };
  });
}

export function getProject(projectKey, globalDataDir) {
  const registry = loadRegistry(globalDataDir);
  const entry = registry.projects[projectKey];
  if (!entry) return null;
  const cfg = readProjectConfig(entry.defaultDir);
  return cfg ? { ...entry, ...cfg, missing: false } : { ...entry, missing: true };
}

export function unregisterProject(projectKey, globalDataDir) {
  const registry = loadRegistry(globalDataDir);
  const existed = Boolean(registry.projects[projectKey]);
  if (!existed) {
    throw new Error(`Project not found: ${projectKey}`);
  }
  delete registry.projects[projectKey];
  for (const [cid, meta] of Object.entries(registry.conversationMap || {})) {
    if (meta?.projectKey === projectKey) {
      delete registry.conversationMap[cid];
    }
  }
  saveRegistry(registry, globalDataDir);
  return { ok: true, removedKey: projectKey };
}

export function findProjectByDir(dirPath, globalDataDir) {
  if (!dirPath) return null;
  const target = normalizePathWin(dirPath);
  const projects = listProjects(globalDataDir).filter((p) => !p.missing);
  for (const proj of projects) {
    const defNorm = normalizePathWin(proj.defaultDir);
    if (target === defNorm || target.startsWith(defNorm + "/")) {
      return proj;
    }
    for (const linked of proj.linkedDirs || []) {
      const lNorm = normalizePathWin(linked.path);
      if (target === lNorm || target.startsWith(lNorm + "/")) {
        return proj;
      }
    }
  }
  return null;
}

export function findProjectByConversation(conversationId, globalDataDir) {
  if (!conversationId) return null;
  const registry = loadRegistry(globalDataDir);
  const mapping = registry.conversationMap[conversationId];
  if (!mapping) return null;
  const project = getProject(mapping.projectKey, globalDataDir);
  if (!project || project.missing) return null;
  return { project, mapping };
}

export function bindCoordinator(projectKey, coordinatorConversationId, antigravityProjectId = null, globalDataDir) {
  const registry = loadRegistry(globalDataDir);
  const entry = registry.projects[projectKey];
  if (!entry) throw new Error(`Unknown project: ${projectKey}`);

  const cfg = readProjectConfig(entry.defaultDir);
  if (!cfg) throw new Error(`Project config missing at ${entry.defaultDir}`);

  cfg.coordinatorConversationId = coordinatorConversationId;
  if (antigravityProjectId) cfg.antigravityProjectId = antigravityProjectId;
  writeProjectConfig(entry.defaultDir, cfg);

  entry.coordinatorConversationId = coordinatorConversationId;
  if (antigravityProjectId) entry.antigravityProjectId = antigravityProjectId;
  entry.updatedAt = nowIso();

  registry.conversationMap[coordinatorConversationId] = {
    projectKey,
    role: "coordinator",
    title: cfg.name,
    registeredAt: nowIso()
  };

  saveRegistry(registry, globalDataDir);
  return cfg;
}

export function registerThreadConversation(projectKey, threadId, conversationId, title, globalDataDir) {
  const registry = loadRegistry(globalDataDir);
  registry.conversationMap[conversationId] = {
    projectKey,
    role: "thread",
    threadId,
    title,
    registeredAt: nowIso()
  };
  saveRegistry(registry, globalDataDir);
}

export function updateProjectSettings(projectKey, patch, globalDataDir) {
  const registry = loadRegistry(globalDataDir);
  const entry = registry.projects[projectKey];
  if (!entry) throw new Error(`Unknown project: ${projectKey}`);
  const cfg = readProjectConfig(entry.defaultDir);
  if (!cfg) throw new Error(`Project config missing at ${entry.defaultDir}`);

  const allowed = [
    "name",
    "description",
    "icon",
    "color",
    "antigravityProjectId",
    "coordinatorConversationId",
    "linkedDirs",
    "models",
    "memoryConfig",
    "paused",
    "archiveResolvedThreads",
    "crossProjectReadAllowlist",
    "notifications"
  ];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      if (k === "models" || k === "memoryConfig" || k === "notifications") {
        cfg[k] = { ...(cfg[k] || {}), ...patch[k] };
      } else {
        cfg[k] = patch[k];
      }
    }
  }
  writeProjectConfig(entry.defaultDir, cfg);

  entry.name = cfg.name;
  entry.icon = cfg.icon;
  entry.color = cfg.color;
  entry.paused = Boolean(cfg.paused);
  entry.antigravityProjectId = cfg.antigravityProjectId;
  entry.coordinatorConversationId = cfg.coordinatorConversationId;
  entry.updatedAt = nowIso();
  saveRegistry(registry, globalDataDir);
  return cfg;
}
