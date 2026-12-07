import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_GOAL_MAX_ROUNDS = 6;
export const MIN_GOAL_MAX_ROUNDS = 1;
export const MAX_GOAL_MAX_ROUNDS = 20;

export const THREAD_MODES = [
  {
    id: "goal",
    cmd: "/goal",
    label: "Goal 闭环",
    shortLabel: "Goal",
    tone: "purple",
    quotaHeavy: false,
    description: "强制目标闭环模式：Stop Hook 自动拦截未达标的提前退出并督促复核自检，直至输出完成标记"
  },
  {
    id: "swarm",
    cmd: "/swarm",
    label: "Swarm 蜂群",
    shortLabel: "Swarm",
    tone: "amber",
    quotaHeavy: true,
    description: "原生多代理蜂群模式：仅限用户明确授权时启用，读取 native_swarm 技能并拉起多 Worker 看板并行协作（配额消耗较高）"
  },
  {
    id: "workflow",
    cmd: "/workflow",
    label: "动态工作流",
    shortLabel: "Workflow",
    tone: "teal",
    quotaHeavy: false,
    description: "确定性多代理动态工作流：读取 run-workflow 技能并用 Python 脚本编排 parallel/pipeline/phase 批量子代理"
  },
  {
    id: "plan",
    cmd: "/plan",
    label: "先出方案",
    shortLabel: "Plan",
    tone: "blue",
    quotaHeavy: false,
    description: "先梳理代码并输出分步实施方案等待确认，确认前暂不修改代码"
  },
  {
    id: "boost",
    cmd: "/boost",
    label: "深度思考",
    shortLabel: "Boost",
    tone: "blue",
    quotaHeavy: false,
    description: "深度推理、多视角方案权衡与严格边界自查验证模式"
  },
  {
    id: "grill-me",
    cmd: "/grill-me",
    label: "追问对齐",
    shortLabel: "Grill-me",
    tone: "gray",
    quotaHeavy: false,
    description: "像资深架构师一样先就关键设计决策与边界条件逐项追问对齐，确认后再动手"
  },
  {
    id: "teamwork",
    cmd: "/teamwork",
    label: "多子代理",
    shortLabel: "Teamwork",
    tone: "teal",
    quotaHeavy: false,
    description: "拆分独立并行子任务并委派 invoke_subagent 协同完成与交叉验证"
  },
  {
    id: "browser",
    cmd: "/browser",
    label: "浏览器实测",
    shortLabel: "Browser",
    tone: "teal",
    quotaHeavy: false,
    description: "委派内置 browser 子代理打开目标页面并实际交互验收"
  },
  {
    id: "learn",
    cmd: "/learn",
    label: "经验沉淀",
    shortLabel: "Learn",
    tone: "gray",
    quotaHeavy: false,
    description: "提炼本轮纠偏经验与避坑规范并附 [HUB_MEMORY] 沉淀到项目记忆"
  },
  {
    id: "schedule",
    cmd: "/schedule",
    label: "定时巡查",
    shortLabel: "Schedule",
    tone: "gray",
    quotaHeavy: false,
    description: "设计或配置周期巡查/定时提醒方案（hub_routine_upsert 或 schedule）"
  }
];

export const THREAD_MODE_IDS = THREAD_MODES.map((m) => m.id);
export const THREAD_MODE_MAP = new Map(THREAD_MODES.map((m) => [m.id, m]));

const MODE_ALIASES = new Map([
  ["goal", "goal"],
  ["swarm", "swarm"],
  ["workflow", "workflow"],
  ["run-workflow", "workflow"],
  ["run_workflow", "workflow"],
  ["plan", "plan"],
  ["boost", "boost"],
  ["grill-me", "grill-me"],
  ["grill_me", "grill-me"],
  ["grill", "grill-me"],
  ["teamwork", "teamwork"],
  ["browser", "browser"],
  ["learn", "learn"],
  ["schedule", "schedule"]
]);

const NATIVE_ONLY_COMMANDS = new Set(["compact"]);

export function clampGoalMaxRounds(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_GOAL_MAX_ROUNDS;
  return Math.max(MIN_GOAL_MAX_ROUNDS, Math.min(MAX_GOAL_MAX_ROUNDS, Math.round(n)));
}

export function normalizeModeId(raw) {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^\/+/, "").toLowerCase();
  return MODE_ALIASES.get(cleaned) || null;
}

export function normalizeModesList(rawModes) {
  if (!Array.isArray(rawModes)) return [];
  const set = new Set();
  for (const item of rawModes) {
    const id = normalizeModeId(String(item || ""));
    if (id) set.add(id);
  }
  return THREAD_MODE_IDS.filter((id) => set.has(id));
}

export function getBuiltinSwarmSkillPaths() {
  const builtinRoot = path.join(os.homedir(), ".gemini", "antigravity", "builtin", "skills");
  return {
    swarmSkillPath: path.join(builtinRoot, "native_swarm", "SKILL.md"),
    swarmPaneSkillPath: path.join(builtinRoot, "swarm_pane", "SKILL.md")
  };
}

export function getBuiltinWorkflowSkillPath() {
  return path.join(os.homedir(), ".gemini", "antigravity", "builtin", "skills", "run-workflow", "SKILL.md");
}

function readSkillNameFromMd(skillMdPath) {
  try {
    const raw = fs.readFileSync(skillMdPath, "utf8").slice(0, 1200);
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fmMatch) {
      const nameMatch = fmMatch[1].match(/^name:\s*(.+)$/m);
      if (nameMatch) return nameMatch[1].trim().replace(/^["']|["']$/g, "");
    }
  } catch {}
  return path.basename(path.dirname(skillMdPath));
}

export function discoverSkillPathMap(projectDefaultDir = "") {
  const map = new Map();
  const addDir = (skillsDir, sourceTag, { skipInternalSwarm = false } = {}) => {
    if (!skillsDir || !fs.existsSync(skillsDir)) return;
    try {
      for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (
          skipInternalSwarm &&
          (ent.name === "swarm_monitor" || ent.name === "swarm_pane" || ent.name === "swarm_narrator" || ent.name === "native_swarm")
        ) {
          continue;
        }
        const md = path.join(skillsDir, ent.name, "SKILL.md");
        if (!fs.existsSync(md)) continue;
        const skillName = readSkillNameFromMd(md);
        const key = skillName.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { name: skillName, path: md, sourceTag });
        }
        const dirKey = ent.name.toLowerCase();
        if (!map.has(dirKey)) {
          map.set(dirKey, { name: skillName, path: md, sourceTag });
        }
      }
    } catch {}
  };

  // Precedence mirrors Antigravity customization hierarchy: workspace -> global -> plugins -> builtin
  if (projectDefaultDir) {
    addDir(path.join(projectDefaultDir, ".agents", "skills"), "工作区技能");
    addDir(path.join(projectDefaultDir, ".agent", "skills"), "工作区技能");
    addDir(path.join(projectDefaultDir, ".gemini", "skills"), "工作区技能");
  }
  addDir(path.join(os.homedir(), ".gemini", "config", "skills"), "用户技能");

  const pluginsDir = path.join(os.homedir(), ".gemini", "config", "plugins");
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        addDir(path.join(pluginsDir, ent.name, "skills"), `插件 ${ent.name}`);
      }
    } catch {}
  }

  addDir(path.join(os.homedir(), ".gemini", "antigravity", "builtin", "skills"), "内置技能", {
    skipInternalSwarm: true
  });

  return map;
}

export function resolveThreadModesAndSkills({
  text = "",
  modes = [],
  skills = [],
  goalMaxRounds,
  projectDefaultDir = ""
} = {}) {
  const warnings = [];
  const modeSet = new Set();
  const skillMap = discoverSkillPathMap(projectDefaultDir);
  const resolvedSkillsMap = new Map();

  const addSkillByName = (rawName, explicitPath = "") => {
    const cleaned = String(rawName || "").trim().replace(/^\/+/, "");
    if (!cleaned) return false;
    const key = cleaned.toLowerCase();
    if (explicitPath && fs.existsSync(explicitPath)) {
      resolvedSkillsMap.set(key, { name: cleaned, path: explicitPath });
      return true;
    }
    const found = skillMap.get(key);
    if (found) {
      resolvedSkillsMap.set(found.name.toLowerCase(), { name: found.name, path: found.path });
      return true;
    }
    return false;
  };

  // 1. Process explicit modes parameter (also gracefully accept "/compact" warning or skill name if passed)
  for (const m of Array.isArray(modes) ? modes : []) {
    const raw = String(m || "").trim().replace(/^\/+/, "").toLowerCase();
    if (!raw) continue;
    if (NATIVE_ONLY_COMMANDS.has(raw)) {
      warnings.push(`/${raw} 为 Antigravity 原生客户端专属指令，无法经 API 远程触发，请点击讨论串链接在原生聊天框中输入。`);
      continue;
    }
    const canonical = normalizeModeId(raw);
    if (canonical) {
      modeSet.add(canonical);
    } else if (!addSkillByName(raw)) {
      warnings.push(`未识别的执行模式：${m}`);
    }
  }

  // 2. Process explicit skills parameter
  for (const s of Array.isArray(skills) ? skills : []) {
    if (s && typeof s === "object" && s.name) {
      if (!addSkillByName(s.name, s.path || "")) {
        warnings.push(`未在本机找到技能「${s.name}」的 SKILL.md`);
      }
    } else if (typeof s === "string" && s.trim()) {
      const cleaned = s.trim().replace(/^\/+/, "");
      if (!addSkillByName(cleaned)) {
        warnings.push(`未在本机找到技能「${cleaned}」的 SKILL.md`);
      }
    }
  }

  // 3. Auto-extract leading slash commands from text (e.g. "/goal /swarm 重构模块" or "/plan 先看架构")
  // Never touches file paths like "/src/ui/app.js" (token must match /^\/([a-z][a-z0-9_-]{1,40})(?=\s|$)/i)
  let remaining = String(text || "");
  let extractedCount = 0;
  while (extractedCount < 8) {
    const match = remaining.match(/^\s*\/([a-z][a-z0-9_-]{1,40})(?=\s|$)/i);
    if (!match) break;
    const token = match[1].toLowerCase();
    if (NATIVE_ONLY_COMMANDS.has(token)) {
      warnings.push(`/${token} 为 Antigravity 原生客户端专属指令，无法经 API 远程触发，请点击讨论串链接在原生聊天框中输入。`);
      remaining = remaining.slice(match[0].length);
      extractedCount++;
      continue;
    }
    const canonical = normalizeModeId(token);
    if (canonical) {
      modeSet.add(canonical);
      remaining = remaining.slice(match[0].length);
      extractedCount++;
      continue;
    }
    if (addSkillByName(token)) {
      remaining = remaining.slice(match[0].length);
      extractedCount++;
      continue;
    }
    // Unknown token -> stop scanning so we never swallow normal text/paths
    break;
  }

  const finalModes = THREAD_MODE_IDS.filter((id) => modeSet.has(id));
  const finalSkills = [...resolvedSkillsMap.values()];
  const cleanText = remaining.trim();

  return {
    cleanText: cleanText || (finalModes.length > 0 || finalSkills.length > 0 ? "请按已启用的执行模式继续推进并完成当前任务。" : String(text || "").trim()),
    modes: finalModes,
    skills: finalSkills,
    goalMaxRounds: clampGoalMaxRounds(goalMaxRounds),
    warnings: [...new Set(warnings)]
  };
}

export function buildInitialModeMeta({ modes = [], skills = [], goalMaxRounds, prevMeta = null, resetGoal = false } = {}) {
  const prev = prevMeta && typeof prevMeta === "object" ? prevMeta : {};
  const hasGoal = modes.includes("goal");
  const maxRounds = clampGoalMaxRounds(goalMaxRounds ?? prev.goal?.maxRounds ?? DEFAULT_GOAL_MAX_ROUNDS);
  let goal = prev.goal && typeof prev.goal === "object" ? { ...prev.goal } : null;

  if (hasGoal) {
    if (!goal || resetGoal || goal.completed || goal.cancelled) {
      goal = {
        active: true,
        count: 0,
        maxRounds,
        completed: false,
        cancelled: false
      };
    } else {
      goal.maxRounds = maxRounds;
    }
  } else if (goal && goal.active) {
    goal = {
      ...goal,
      active: false,
      cancelled: true
    };
  }

  const prevSkills = Array.isArray(prev.skills) ? prev.skills : [];
  const mergedSkillsMap = new Map();
  for (const s of [...prevSkills, ...(Array.isArray(skills) ? skills : [])]) {
    if (s && s.name && s.path) {
      mergedSkillsMap.set(String(s.name).toLowerCase(), { name: String(s.name), path: String(s.path) });
    }
  }

  return {
    ...prev,
    modesRev: Number(prev.modesRev || 0) + 1,
    skills: [...mergedSkillsMap.values()],
    ...(goal ? { goal } : {})
  };
}

export function computeModesSignature(modes = [], modeMeta = {}) {
  const m = normalizeModesList(modes);
  const skills = Array.isArray(modeMeta?.skills) ? modeMeta.skills.map((s) => s.name).sort() : [];
  const goalActive = modeMeta?.goal?.active ? 1 : 0;
  const rev = Number(modeMeta?.modesRev || 0);
  return `m:${m.join(",")}|s:${skills.join(",")}|g:${goalActive}|r:${rev}`;
}

export function formatModesSummaryLine(modes = [], skills = []) {
  const parts = [];
  for (const id of normalizeModesList(modes)) {
    const def = THREAD_MODE_MAP.get(id);
    if (def) parts.push(`${def.cmd} (${def.label})`);
  }
  for (const s of Array.isArray(skills) ? skills : []) {
    if (s?.name) parts.push(`/${s.name} (技能)`);
  }
  return parts.join(" + ");
}

export function stripMarkdownCode(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]+`/g, "");
}

export function hasGoalCompleteMarker(text) {
  return /<!--\s*GOAL_COMPLETE\s*-->/i.test(stripMarkdownCode(text));
}

export function hasGoalCancelledMarker(text) {
  return /<!--\s*GOAL_CANCELLED\s*-->/i.test(stripMarkdownCode(text));
}

export function stripGoalMarkers(text) {
  return String(text || "")
    .replace(/<!--\s*GOAL_(?:COMPLETE|CANCELLED)\s*-->/gi, "")
    .trim();
}

export function buildThreadModesProtocolText({ modes = [], modeMeta = {} } = {}) {
  const activeModes = normalizeModesList(modes);
  const skills = Array.isArray(modeMeta?.skills) ? modeMeta.skills : [];
  if (activeModes.length === 0 && skills.length === 0) return "";

  const blocks = [
    `## [Project Hub 执行模式指令] 本讨论串已由用户显式启用以下 Antigravity 模式`
  ];

  const goalState = modeMeta?.goal;
  if (activeModes.includes("goal") && goalState?.active !== false) {
    const maxR = clampGoalMaxRounds(goalState?.maxRounds);
    blocks.push(
      [
        `### /goal — 目标闭环强制审校模式（引擎级 Stop Hook 守护 · 最多 ${maxR} 轮自动续跑）`,
        `- 用户已为本讨论串启用 **\`/goal\`** 模式：要求格外彻底、端到端完成全部目标与验收，**不要半途停止**。`,
        `- 遇到编译、测试、样式或逻辑报错请自行定位并彻底修复，完成全部自检、测试和回归验收后再收尾。`,
        `- Project Hub 的 \`Stop\` Hook 会持续校验你的最终回复：若未包含完成标记，系统会强制要求你继续审校补全。`,
        `- **仅当你确信全部目标与验证均已 100% 达成时**，在最终回复中包含 \`<!-- GOAL_COMPLETE -->\` 即可正常结束并汇报给协调者。`,
        `- 若用户明确要求中止目标闭环，请包含 \`<!-- GOAL_CANCELLED -->\`；若确实被外部权限/凭证/关键产品拍板阻塞，请附 \`[HUB_WAITING: 具体阻塞项]\` 立即交由用户处理。`
      ].join("\n")
    );
  }

  if (activeModes.includes("swarm")) {
    const { swarmSkillPath, swarmPaneSkillPath } = getBuiltinSwarmSkillPaths();
    const hasSwarmSkill = fs.existsSync(swarmSkillPath);
    const hasPaneSkill = fs.existsSync(swarmPaneSkillPath);
    blocks.push(
      [
        `### /swarm — 原生多代理蜂群协作模式（已获用户明确授权）`,
        `- **用户已通过项目协调者明确授权本讨论串启用 \`/swarm\` 模式**，你可以调用原生 \`swarm\`、\`post_message\`、\`read_board\`、\`swarm_wait\` 工具组建并调度 Swarm 团队。`,
        hasSwarmSkill
          ? `- <SKILL>在添加任何 Worker 之前，请先调用 \`read_file\` 阅读原生 Swarm 技能规范：\`${swarmSkillPath}\`</SKILL>`
          : `- 请按原生 \`swarm\` 工具规范先拆分无冲突任务再添加 Worker。`,
        hasPaneSkill
          ? `- 如需在 Swarm UI 概览面板展示进度，请同时阅读：\`${swarmPaneSkillPath}\``
          : "",
        `- 作为本讨论串的 Swarm 协调者：拆分清晰的无文件冲突分工、设置独立验证角色（verifier）、所有 Worker 完工且合入验证后记得 \`kill\` 清理不再需要的 Worker，最后汇总输出 \`[HUB_SUMMARY: ...]\`${activeModes.includes("goal") ? " 与 `<!-- GOAL_COMPLETE -->`" : ""}。`
      ]
        .filter(Boolean)
        .join("\n")
    );
  }

  if (activeModes.includes("workflow")) {
    const workflowSkillPath = getBuiltinWorkflowSkillPath();
    const hasWorkflowSkill = fs.existsSync(workflowSkillPath);
    blocks.push(
      [
        `### /workflow — 原生动态工作流编排模式 (\`run_workflow\`)`,
        `- 用户已为本讨论串启用 **\`/workflow\`** 模式：使用 Antigravity 原生 \`run_workflow\` 工具编写确定性 Python 编排脚本，以 \`parallel\` / \`pipeline\` / \`phase\` + \`agent\` / \`call_tool\` 高效扇出并聚合批量独立或分阶段任务。`,
        hasWorkflowSkill
          ? `- <SKILL>在编写或运行工作流脚本之前，请先调用 \`read_file\` 阅读内置技能规范：\`${workflowSkillPath}\`</SKILL>`
          : `- 请先查阅 \`~/.gemini/antigravity/builtin/skills/run-workflow/SKILL.md\` 并使用 \`run_workflow\` 执行确定性 Python 编排。`,
        `- 扇出独立目标并行处理、分阶段汇总核验，最后输出精炼 \`[HUB_SUMMARY: ...]\`${activeModes.includes("goal") ? " 与 `<!-- GOAL_COMPLETE -->`" : ""}。`
      ].join("\n")
    );
  }

  if (activeModes.includes("plan")) {
    blocks.push(
      [
        `### /plan — 先出方案、确认后动手`,
        `- 先充分阅读相关代码并输出清晰的分步实施方案（含涉及文件、核心设计、风险点与验证计划），**在获得用户或协调者确认前暂不修改代码**。`,
        `- 方案输出末尾请附 \`[HUB_WAITING: 请审阅实施方案并确认是否按此执行]\`，等待确认后再实施。`
      ].join("\n")
    );
  }

  if (activeModes.includes("boost")) {
    blocks.push(
      [
        `### /boost — 深度思考与严格验证模式`,
        `- 在动手前从架构、并发、边界条件、性能与回退策略多角度评估方案，择优执行。`,
        `- 实现完成后必须运行完整测试、构建与端到端边界验证，拒绝表面修补。`
      ].join("\n")
    );
  }

  if (activeModes.includes("grill-me")) {
    blocks.push(
      [
        `### /grill-me — 先像资深架构师一样追问对齐`,
        `- 在动手修改前，先就本任务的关键设计决策、隐含假设、边界条件与取舍点提出精炼且直击要害的问题清单（附推荐默认项）。`,
        `- 问题末尾附 \`[HUB_WAITING: 请确认以上设计决策后再开始实现]\`，待对齐后立即执行。`
      ].join("\n")
    );
  }

  if (activeModes.includes("teamwork")) {
    blocks.push(
      [
        `### /teamwork — 多子代理并行协同模式`,
        `- 将任务拆分为若干互不冲突的独立子任务，使用原生 \`invoke_subagent\` 并行委派研究/实现/审查子代理，汇总后交叉核验并运行总体验收。`
      ].join("\n")
    );
  }

  if (activeModes.includes("browser")) {
    blocks.push(
      [
        `### /browser — 内置浏览器子代理实测模式`,
        `- 涉及网页访问、本地前端预览或交互式 UI 验证时，直接委派内置 \`browser\` 子代理实际打开页面、点击交互并核对视觉与 DOM 状态。`
      ].join("\n")
    );
  }

  if (activeModes.includes("learn")) {
    blocks.push(
      [
        `### /learn — 经验与避坑沉淀模式`,
        `- 任务收尾时务必提炼本次定位根因、关键约定与可复用避坑经验，在回复末尾输出 1–3 行精炼 \`[HUB_MEMORY: ...]\` 供协调者沉淀至项目双层记忆。`
      ].join("\n")
    );
  }

  if (activeModes.includes("schedule")) {
    blocks.push(
      [
        `### /schedule — 定时巡查与自动化设计模式`,
        `- 为目标任务设计清晰的定时触发策略（项目级周期巡查优先通过 \`hub_routine_upsert\` 配置 5 段 Cron，或按需使用原生 \`schedule\`）。`
      ].join("\n")
    );
  }

  if (skills.length > 0) {
    const skillLines = skills.map(
      (s) => `- <SKILL>用户要求读取并遵循技能 "${s.name}"：\`${s.path}\`</SKILL>`
    );
    blocks.push(`### 指定技能（Skills）\n请在执行任务前先调用 \`read_file\` 阅读以下 \`SKILL.md\` 并严格遵循：\n${skillLines.join("\n")}`);
  }

  return blocks.join("\n\n");
}

export function buildGoalContinuationReason({ round, maxRounds, threadTitle = "" } = {}) {
  return [
    `[Project Hub /goal 强制闭环审校 · 第 ${round}/${maxRounds} 轮]${threadTitle ? ` 讨论串「${threadTitle}」` : ""}`,
    `当前仍处于 /goal 目标闭环模式，但上一轮回复未包含完成标记 \`<!-- GOAL_COMPLETE -->\`。`,
    `请立即严格自查：`,
    `1. 原始任务里的每一项需求和验收标准是否都已真实落地、无遗漏、无敷衍或未处理报错？`,
    `2. 构建、单元测试、类型/语法检查或实机验证是否已真正运行并通过？`,
    `3. 如还有缺口或未验证项，请继续彻底完成并验证；若确信已 100% 达标，请给出最终精炼结论并在回复末尾加上 \`<!-- GOAL_COMPLETE -->\` 与 \`[HUB_SUMMARY: ...]\`。`,
    `（如确实因外部权限、凭证或必须由用户拍板而阻塞，请附 \`[HUB_WAITING: 具体阻塞项]\` 交由用户处理。）`
  ].join("\n");
}
