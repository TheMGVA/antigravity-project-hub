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
import { getThreadByConversationId, initProjectDb } from "./db.mjs";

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

export function findBindingConflicts(
  {
    projectKey = null,
    defaultDir = null,
    antigravityProjectId = null,
    coordinatorConversationId = null
  } = {},
  globalDataDir
) {
  const registry = loadRegistry(globalDataDir);
  const normDir = defaultDir ? normalizePathWin(defaultDir) : null;
  const selfKey =
    projectKey ||
    (normDir
      ? Object.values(registry.projects || {}).find(
          (p) => p?.defaultDir && normalizePathWin(p.defaultDir) === normDir
        )?.key || null
      : null);

  const conflicts = [];
  const normNativeId =
    antigravityProjectId && antigravityProjectId !== "outside-of-project"
      ? String(antigravityProjectId).trim()
      : null;
  const normCoordId = coordinatorConversationId ? String(coordinatorConversationId).trim() : null;

  for (const other of Object.values(registry.projects || {})) {
    if (!other) continue;
    if (selfKey && other.key === selfKey) continue;
    if (normDir && other.defaultDir && normalizePathWin(other.defaultDir) === normDir) continue;

    if (normNativeId && other.antigravityProjectId === normNativeId) {
      conflicts.push({
        field: "antigravityProjectId",
        value: normNativeId,
        ownerKey: other.key,
        ownerName: other.name,
        ownerDir: other.defaultDir,
        message: `原生项目 ID 已被已有项目「${other.name}」(${other.key}) 占用`
      });
    }
    if (normCoordId && other.coordinatorConversationId === normCoordId) {
      conflicts.push({
        field: "coordinatorConversationId",
        value: normCoordId,
        ownerKey: other.key,
        ownerName: other.name,
        ownerDir: other.defaultDir,
        message: `协调者会话已被已有项目「${other.name}」(${other.key}) 占用`
      });
    }
  }

  if (normCoordId) {
    const mapped = registry.conversationMap?.[normCoordId];
    if (mapped?.projectKey && mapped.projectKey !== selfKey) {
      const owner = registry.projects?.[mapped.projectKey];
      if (
        owner &&
        !conflicts.some(
          (c) =>
            (c.field === "coordinatorConversationId" || c.field === "conversationId") &&
            c.ownerKey === owner.key
        )
      ) {
        conflicts.push({
          field: "conversationId",
          value: normCoordId,
          ownerKey: owner.key,
          ownerName: owner.name,
          ownerDir: owner.defaultDir,
          role: mapped.role || "thread",
          message: `会话 ${normCoordId.slice(0, 8)} 已归属项目「${owner.name}」(${owner.key}, ${mapped.role || "thread"})`
        });
      }
    }
  }

  return { ok: conflicts.length === 0, conflicts };
}

function assertNoBindingConflicts(params, globalDataDir) {
  const check = findBindingConflicts(params, globalDataDir);
  if (!check.ok) {
    throw new Error(
      `跨项目绑定冲突，已拦截：${check.conflicts.map((c) => c.message).join("；")}。请勿将已有项目的原生项目 ID 或协调者对话复用给不同目录的新项目。`
    );
  }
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
  const registry = loadRegistry(globalDataDir);
  const normDir = normalizePathWin(resolvedDir);

  // Reuse existing key if this directory is already registered
  let existingKey = Object.values(registry.projects).find(
    (proj) => proj?.defaultDir && normalizePathWin(proj.defaultDir) === normDir
  )?.key;

  if (!existingKey && key && registry.projects[key]) {
    const holder = registry.projects[key];
    if (!holder.defaultDir || normalizePathWin(holder.defaultDir) !== normDir) {
      throw new Error(
        `项目 Key「${key}」已被已有项目「${holder.name}」(${holder.defaultDir}) 占用，请更换项目 Key`
      );
    }
    existingKey = key;
  }

  let projectKey = existingKey || key || slugifyKey(name || path.basename(resolvedDir));
  if (!existingKey && !key && registry.projects[projectKey]) {
    const baseKey = projectKey;
    let suffix = 2;
    while (registry.projects[`${baseKey}-${suffix}`]) suffix++;
    projectKey = `${baseKey}-${suffix}`;
  }

  // Enforce strict cross-project uniqueness BEFORE creating .project-hub/ or mutating registry
  assertNoBindingConflicts(
    {
      projectKey,
      defaultDir: resolvedDir,
      antigravityProjectId,
      coordinatorConversationId
    },
    globalDataDir
  );

  ensureDir(resolvedDir);

  const paths = getProjectHubPaths(resolvedDir);
  ensureDir(paths.hubDir);
  ensureDir(paths.memoryDir);
  ensureDir(paths.memoryTopicsDir);
  ensureDir(paths.libraryDir);
  ensureDir(paths.artifactsDir);
  ensureDir(paths.uploadsDir);
  ensureDir(paths.dashboardsDir);

  const now = nowIso();

  const existingCfg = readJsonSafe(paths.projectJson, null);
  // If an existing on-disk project.json carried stale/polluted IDs now owned by another active project, strip them cleanly
  let safeExistingNativeId = existingCfg?.antigravityProjectId ?? null;
  if (safeExistingNativeId) {
    const chk = findBindingConflicts(
      { projectKey, defaultDir: resolvedDir, antigravityProjectId: safeExistingNativeId },
      globalDataDir
    );
    if (!chk.ok) safeExistingNativeId = null;
  }
  let safeExistingCoordId = existingCfg?.coordinatorConversationId ?? null;
  if (safeExistingCoordId) {
    const chk = findBindingConflicts(
      { projectKey, defaultDir: resolvedDir, coordinatorConversationId: safeExistingCoordId },
      globalDataDir
    );
    if (!chk.ok) safeExistingCoordId = null;
  }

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
        antigravityProjectId: antigravityProjectId ?? safeExistingNativeId,
        coordinatorConversationId: coordinatorConversationId ?? safeExistingCoordId,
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

  // Self-healing cleanup: before deleting conversationMap entries tagged with removed projectKey,
  // check if any surviving project still genuinely owns that conversation (e.g., repairing legacy cross-binding).
  const survivingProjects = Object.values(registry.projects || {}).map((entry) => {
    const cfg = entry?.defaultDir ? readProjectConfig(entry.defaultDir) : null;
    const dbExists = Boolean(entry?.defaultDir && fs.existsSync(getProjectHubPaths(entry.defaultDir).stateDb));
    return {
      key: entry.key,
      name: cfg?.name || entry.name,
      defaultDir: entry.defaultDir,
      coordinatorConversationId: cfg?.coordinatorConversationId || entry.coordinatorConversationId || null,
      dbExists
    };
  });

  let repairedMappings = 0;
  for (const [cid, meta] of Object.entries(registry.conversationMap || {})) {
    if (meta?.projectKey !== projectKey) continue;

    let restored = false;
    const coordOwner = survivingProjects.find((p) => p.coordinatorConversationId === cid);
    if (coordOwner) {
      registry.conversationMap[cid] = {
        projectKey: coordOwner.key,
        role: "coordinator",
        title: coordOwner.name,
        registeredAt: nowIso()
      };
      repairedMappings++;
      restored = true;
    } else {
      for (const other of survivingProjects) {
        if (!other.dbExists) continue;
        try {
          const th = getThreadByConversationId(other.defaultDir, cid);
          if (th) {
            registry.conversationMap[cid] = {
              projectKey: other.key,
              role: "thread",
              threadId: th.id,
              title: th.title || other.name,
              registeredAt: nowIso()
            };
            repairedMappings++;
            restored = true;
            break;
          }
        } catch {}
      }
    }

    if (!restored) {
      delete registry.conversationMap[cid];
    }
  }
  saveRegistry(registry, globalDataDir);
  return { ok: true, removedKey: projectKey, repairedMappings };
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

export function bindCoordinator(
  projectKey,
  coordinatorConversationId,
  antigravityProjectId = null,
  globalDataDir,
  { force = false } = {}
) {
  const registry = loadRegistry(globalDataDir);
  const entry = registry.projects[projectKey];
  if (!entry) throw new Error(`Unknown project: ${projectKey}`);

  const cfg = readProjectConfig(entry.defaultDir);
  if (!cfg) throw new Error(`Project config missing at ${entry.defaultDir}`);

  if (!force) {
    assertNoBindingConflicts(
      {
        projectKey,
        defaultDir: entry.defaultDir,
        antigravityProjectId: antigravityProjectId || null,
        coordinatorConversationId
      },
      globalDataDir
    );
  }

  const prevCoordId = cfg.coordinatorConversationId || entry.coordinatorConversationId;
  if (prevCoordId && prevCoordId !== coordinatorConversationId) {
    const prevMap = registry.conversationMap?.[prevCoordId];
    if (prevMap?.projectKey === projectKey && prevMap?.role === "coordinator") {
      delete registry.conversationMap[prevCoordId];
    }
  }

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
  const existing = registry.conversationMap?.[conversationId];
  if (existing?.projectKey && existing.projectKey !== projectKey) {
    const owner = registry.projects?.[existing.projectKey];
    if (owner) {
      throw new Error(
        `跨项目会话冲突：对话 ${conversationId} 已归属项目「${owner.name}」(${owner.key}, ${existing.role || "thread"})，禁止覆盖至「${projectKey}」。`
      );
    }
  }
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

  if (patch.antigravityProjectId || patch.coordinatorConversationId) {
    assertNoBindingConflicts(
      {
        projectKey,
        defaultDir: entry.defaultDir,
        antigravityProjectId: patch.antigravityProjectId || null,
        coordinatorConversationId: patch.coordinatorConversationId || null
      },
      globalDataDir
    );
  }

  const prevCoordId = cfg.coordinatorConversationId || entry.coordinatorConversationId;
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

  if (patch.coordinatorConversationId !== undefined) {
    if (prevCoordId && prevCoordId !== cfg.coordinatorConversationId) {
      const prevMap = registry.conversationMap?.[prevCoordId];
      if (prevMap?.projectKey === projectKey && prevMap?.role === "coordinator") {
        delete registry.conversationMap[prevCoordId];
      }
    }
    if (cfg.coordinatorConversationId) {
      registry.conversationMap[cfg.coordinatorConversationId] = {
        projectKey,
        role: "coordinator",
        title: cfg.name,
        registeredAt: nowIso()
      };
    }
  }

  saveRegistry(registry, globalDataDir);
  return cfg;
}
