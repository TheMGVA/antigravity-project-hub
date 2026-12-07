import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  applyHostFonts
} from "./mcp_bridge.js";

const UI_VERSION = "1.6.2";
const MAX_ATTACHMENTS = 10;
const app = new App({ name: "Project Hub", version: UI_VERSION }, {}, { autoResize: false });

function compareUiSemver(a, b) {
  const pa = String(a || "").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

// ============================================================================
// CONSTANTS & CATALOGS
// ============================================================================

const BUILTIN_MODEL_GROUPS = [
  {
    group: "Gemini 4 Neon",
    models: [
      { value: "gemini-4-neon-xhigh", label: "Gemini 4 Neon · Extra High", short: "Neon · XHigh" },
      { value: "gemini-4-neon-high", label: "Gemini 4 Neon · High", short: "Neon · High" },
      { value: "gemini-4-neon-medium", label: "Gemini 4 Neon · Medium", short: "Neon · Med" },
      { value: "gemini-4-neon-low", label: "Gemini 4 Neon · Low", short: "Neon · Low" }
    ]
  },
  {
    group: "Gemini 4 Carbon",
    models: [
      { value: "gemini-4-carbon-high", label: "Gemini 4 Carbon · High", short: "Carbon · High" },
      { value: "gemini-4-carbon-medium", label: "Gemini 4 Carbon · Medium", short: "Carbon · Med" },
      { value: "gemini-4-carbon-low", label: "Gemini 4 Carbon · Low", short: "Carbon · Low" }
    ]
  },
  {
    group: "Gemini 4 Hydrogen",
    models: [
      { value: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen · Extra High", short: "Hydrogen · XHigh" },
      { value: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen · High", short: "Hydrogen · High" },
      { value: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen · Medium", short: "Hydrogen · Med" },
      { value: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen · Low", short: "Hydrogen · Low" }
    ]
  },
  {
    group: "编排器（仅适合讨论串）",
    threadsOnly: true,
    models: [
      { value: "gemini-pro-orchestrator-neon", label: "编排器 · Gemini 4 Neon", short: "编排器 · Neon" },
      { value: "gemini-pro-orchestrator", label: "编排器 · Gemini 4 Carbon", short: "编排器 · Carbon" },
      { value: "gemini-pro-orchestrator-argon", label: "编排器 · Gemini 4 Argon", short: "编排器 · Argon" }
    ]
  },
  {
    group: "Claude Opus 5.5",
    models: [
      { value: "claude-opus-5-5-high", label: "Claude Opus 5.5 · High", short: "Opus 5.5 · High" },
      { value: "claude-opus-5-5-medium", label: "Claude Opus 5.5 · Medium", short: "Opus 5.5 · Med" },
      { value: "claude-opus-5-5-low", label: "Claude Opus 5.5 · Low", short: "Opus 5.5 · Low" }
    ]
  },
  {
    group: "Claude Sonnet 5.5",
    models: [
      { value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 · High", short: "Sonnet 5.5 · High" },
      { value: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 · Medium", short: "Sonnet 5.5 · Med" },
      { value: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 · Low", short: "Sonnet 5.5 · Low" }
    ]
  }
];

const BUILTIN_MODELS = BUILTIN_MODEL_GROUPS.flatMap((g) => g.models);

function formatModelLabel(modelId, { compact = false } = {}) {
  if (!modelId || modelId === "inherit") return "";
  const hit = BUILTIN_MODELS.find((m) => m.value === modelId);
  if (hit) return compact ? hit.short || hit.label : hit.label;
  return modelId;
}

const CRON_PRESETS = [
  { cron: "*/30 * * * *", label: "每 30 分钟 (*/30 * * * *)" },
  { cron: "0 * * * *", label: "每小时整点 (0 * * * *)" },
  { cron: "0 9 * * *", label: "每天 09:00 (0 9 * * *)" },
  { cron: "0 20 * * *", label: "每天 20:00 (0 20 * * *)" },
  { cron: "0 9 * * 1-5", label: "工作日 09:00 (0 9 * * 1-5)" },
  { cron: "0 9 * * 1", label: "每周一 09:00 (0 9 * * 1)" }
];

const PROJECT_COLORS = [
  { value: "#257de0", label: "晴空蓝" },
  { value: "#5252d6", label: "靛青紫" },
  { value: "#7c3aed", label: "星云紫" },
  { value: "#0d9488", label: "碧玉青" },
  { value: "#16a34a", label: "森系绿" },
  { value: "#d97706", label: "琥珀橙" },
  { value: "#e11d48", label: "绯红粉" },
  { value: "#52525b", label: "极简灰" }
];

function sanitizeColor(hex) {
  const s = String(hex || "").trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : "#257de0";
}

const PROJECT_SVG_ICONS = [
  { key: "svg:folder", label: "文件夹", paths: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>' },
  { key: "svg:rocket", label: "火箭", paths: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>' },
  { key: "svg:code", label: "代码", paths: '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>' },
  { key: "svg:cpu", label: "内核/AI", paths: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>' },
  { key: "svg:book", label: "论文/文档", paths: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>' },
  { key: "svg:flask", label: "科研/实验", paths: '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>' },
  { key: "svg:layers", label: "架构", paths: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>' },
  { key: "svg:terminal", label: "终端", paths: '<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>' },
  { key: "svg:globe", label: "Web/网络", paths: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>' },
  { key: "svg:sparkles", label: "智能灵感", paths: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>' },
  { key: "svg:database", label: "数据", paths: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>' },
  { key: "svg:briefcase", label: "工作区", paths: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>' }
];

const PROJECT_EMOJIS = [
  "🚀", "⚡", "🧠", "📚", "🛠️", "🔬",
  "🎨", "📊", "🌐", "🤖", "📝", "🎯",
  "🔥", "💡", "🧩", "📦", "🎓", "🌊"
];

// Uniform 1.5px Lucide-style monochrome UI icon set (replaces noisy emoji chrome)
const UI_ICONS = {
  sidebar: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/>',
  panelRight: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M15 3v18"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1Z"/>',
  copy: '<rect width="13" height="13" x="9" y="9" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  fileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 13H8"/><path d="M16 17H8"/><path d="M16 13h-2"/>',
  paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  slash: '<path d="M15 4 9 20"/>',
  arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  barChart: '<path d="M18 20V10"/><path d="M12 20V4"/><path d="M6 20v-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M2 14h4"/><path d="M10 8h4"/><path d="M18 16h4"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
  sparkles: '<path d="M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0l1.58 6.14a2 2 0 0 0 1.44 1.44l6.14 1.58a.5.5 0 0 1 0 .96l-6.14 1.58a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  externalLink: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  alertTriangle: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/>',
  rotateCcw: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/>',
  helpCircle: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  layoutDash: '<rect width="7" height="9" x="3" y="3" rx="1.5"/><rect width="7" height="5" x="14" y="3" rx="1.5"/><rect width="7" height="9" x="14" y="12" rx="1.5"/><rect width="7" height="5" x="3" y="16" rx="1.5"/>',
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  gitBranch: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>'
};

function ic(name, size = 15, extraClass = "") {
  const paths = UI_ICONS[name] || UI_ICONS.file;
  return `<svg class="ic${extraClass ? ` ${extraClass}` : ""}" data-ic="${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

function renderProjectIconGlyph(icon, size = 15) {
  const key = String(icon || "").trim();
  const normalized = !key || key === "folder" ? "svg:folder" : key;
  const svgObj = PROJECT_SVG_ICONS.find((x) => x.key === normalized);
  if (svgObj) {
    return `<svg class="ic" data-ic="${normalized}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgObj.paths}</svg>`;
  }
  return `<span style="font-size:${Math.round(size * 0.96)}px;line-height:1;">${esc(key)}</span>`;
}

// ============================================================================
// FORMATTING, ESCAPING & SAFE MARKDOWN TOKENIZER
// ============================================================================

const UI_THREAD_MODES = [
  { id: "goal", shortLabel: "Goal", tone: "purple", tip: "Goal 闭环：Stop Hook 自动续跑审校，直至验收完全通过" },
  { id: "swarm", shortLabel: "Swarm", tone: "amber", tip: "Swarm 蜂群：授权拉起原生多 Worker 看板协作（配额消耗较高）" },
  { id: "workflow", shortLabel: "Workflow", tone: "teal", tip: "动态工作流：使用原生 run_workflow Python 脚本确定性编排批量子代理" },
  { id: "plan", shortLabel: "Plan", tone: "blue", tip: "先出方案：先输出分步实施方案待确认，暂不改代码" },
  { id: "boost", shortLabel: "Boost", tone: "blue", tip: "深度思考：多视角方案权衡与严格边界自查" },
  { id: "grill-me", shortLabel: "Grill-me", tone: "gray", tip: "追问对齐：先逐项追问关键设计决策再动手" },
  { id: "teamwork", shortLabel: "Teamwork", tone: "teal", tip: "多子代理：拆分独立并行子任务协同完成" },
  { id: "browser", shortLabel: "Browser", tone: "teal", tip: "浏览器实测：委派内置 browser 子代理实际打开并验证页面" }
];
const UI_MODE_LABEL_MAP = new Map([
  ...UI_THREAD_MODES.map((m) => [m.id, m]),
  ["learn", { id: "learn", shortLabel: "Learn", tone: "gray", tip: "经验沉淀模式" }],
  ["schedule", { id: "schedule", shortLabel: "Schedule", tone: "gray", tip: "定时巡查设计模式" }]
]);
const UI_FOLLOWUP_QUICK_MODES = ["goal", "swarm", "workflow", "plan", "boost"];

const GUIDE_PROMPT_EXAMPLES = [
  {
    tag: "新手起步",
    title: "接入当前项目并初始化总览看板",
    prompt: "请用 Project Hub 接入当前项目并绑定为协调者，创建一个「项目进度总览」看板，然后打开右侧 Project Hub 面板。"
  },
  {
    tag: "旧项目迁移",
    title: "一键无损升级已有 Antigravity 项目",
    prompt: "请用 Project Hub 升级当前旧项目，收编已有历史对话并归档超期旧串，只读梳理 README 与项目规则提炼初始 MEMORY.md 与总览看板。"
  },
  {
    tag: "多线并行",
    title: "并行派发多讨论串并隔离修改目录",
    prompt: "请同时派发 2 条讨论串并行推进并限制各自的修改范围：1) 后端接口重构（仅限 src/api/, test/api/）；2) 前端界面优化（仅限 src/ui/）。派发完先告诉我，完工后自动汇报验收。"
  },
  {
    tag: "强制闭环",
    title: "开启 Goal 模式自动审校直至通过验收",
    prompt: "请派发一条启用 Goal 闭环模式的讨论串，彻底排查并修复当前测试失败问题，完整跑通全部回归测试与边界检查后再收尾。"
  },
  {
    tag: "分支隔离",
    title: "独立 Git Worktree 分支沙箱开发",
    prompt: "请使用独立 Git Worktree 分支隔离派发一条讨论串完成这次大改动重构，避免影响当前主工作区；完成后我在面板看 Diff 再决定合并或清理。"
  },
  {
    tag: "批量编排",
    title: "用 Workflow 模式批量并行审计",
    prompt: "请派发一条启用 Workflow 模式的讨论串，用动态工作流并行扫描所有核心模块的错误处理与性能瓶颈，生成 Markdown 审计报告并登记到项目 Artifacts。"
  },
  {
    tag: "经验沉淀",
    title: "沉淀共享记忆并更新总览看板",
    prompt: "请把刚才敲定的核心架构决策与开发规范写入 MEMORY.md（长明细拆分到专题记忆文件），同步更新总览看板的里程碑与待办项，然后打开面板直接跳转到该看板。"
  }
];

function renderThreadModeBadges(t) {
  const modes = Array.isArray(t?.modes) ? t.modes : [];
  if (modes.length === 0) return "";
  const goal = t?.modeMeta?.goal;
  return modes
    .map((id) => {
      if (id === "goal") {
        if (goal?.active) {
          const roundTxt = Number(goal.count || 0) > 0 ? ` ${goal.count}/${goal.maxRounds || 6}` : "";
          return `<span class="badge soft-purple" title="Goal 强制闭环审校运行中（${goal.count || 0}/${goal.maxRounds || 6} 轮）">Goal${roundTxt}</span>`;
        }
        if (goal?.completed) {
          return `<span class="badge soft-green" title="Goal 闭环已完成">Goal ✓</span>`;
        }
        if (goal?.cancelled) {
          return `<span class="badge soft-gray" title="Goal 闭环已中止">Goal 已停</span>`;
        }
        if (goal?.capReached) {
          return `<span class="badge soft-amber" title="Goal 审校已达最大轮次上限">Goal 上限</span>`;
        }
        return `<span class="badge soft-purple" title="Goal 闭环模式">Goal</span>`;
      }
      if (id === "swarm") {
        return `<span class="badge soft-amber" title="已授权原生 Swarm 蜂群协作模式">Swarm</span>`;
      }
      const def = UI_MODE_LABEL_MAP.get(id);
      const cls = def?.tone === "teal" ? "soft-teal" : def?.tone === "blue" ? "soft-blue" : "soft-gray";
      return `<span class="badge ${cls}" title="${esc(def?.tip || id)}">${esc(def?.shortLabel || id)}</span>`;
    })
    .join("");
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function relTime(iso) {
  if (!iso) return "";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "";
  const diff = Math.max(0, Date.now() - ts);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min}分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时`;
  const day = Math.floor(hr / 24);
  return `${day}天`;
}

function formatClockTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatCompactTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(v);
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${v} B`;
}

function formatCurrency(val, symbol = "$") {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "";
  const num = Number(val);
  if (num >= 100) return `${symbol}${num.toFixed(1)}`;
  if (num >= 1) return `${symbol}${num.toFixed(2)}`;
  if (num >= 0.01) return `${symbol}${num.toFixed(3)}`;
  if (num > 0) return `${symbol}${num.toFixed(4)}`;
  return `${symbol}0.00`;
}

function formatTokenSummary(usage) {
  if (!usage) return "";
  const total =
    (Number(usage.inputTokens) || 0) +
    (Number(usage.cacheReadTokens) || 0) +
    (Number(usage.cacheWriteTokens) || 0) +
    (Number(usage.outputTokens) || 0);
  if (total <= 0) return "";
  return `${formatCompactTokens(total)} tokens`;
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const target = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : new Date(s);
  if (Number.isNaN(target.getTime())) return null;
  target.setHours(0, 0, 0, 0);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - now.getTime()) / 86400000);
}

function formatDaysLabel(d) {
  if (d === null) return "待定";
  if (d === 0) return "今天";
  if (d < 0) return `已逾期 ${Math.abs(d)} 天`;
  return `${d} 天`;
}

function toFileUri(winPath) {
  const norm = String(winPath || "").replace(/\\/g, "/");
  const encoded = norm
    .split("/")
    .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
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

async function copyText(text) {
  const str = String(text ?? "");
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = str;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// Single-pass inline markdown tokenizer on RAW text (zero attribute breakout, zero double-escaping)
function renderInlineMarkdown(rawLine, proj) {
  const threads = proj?.threads || [];
  const src = String(rawLine ?? "");
  const tokenRe = /`([^`\n]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
  let out = "";
  let last = 0;
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    if (m.index > last) out += esc(src.slice(last, m.index));
    if (m[1] !== undefined) {
      out += `<code class="md-code">${esc(m[1])}</code>`;
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const label = m[2];
      const href = m[3];
      if (/^file:\/\//i.test(href)) {
        const localPath = fileUriToLocalPath(href);
        out += `<a class="md-file-link" data-act="open-file" data-path="${esc(localPath)}" title="${esc(localPath)}">${esc(label)}</a>`;
      } else if (/^conversation:\/\//i.test(href)) {
        const cid = href.replace(/^conversation:\/\//i, "").trim();
        const matched = threads.find((t) => t.conversationId === cid);
        if (matched) {
          out += `<span class="md-conv-chip" data-act="open-thread" data-tid="${esc(matched.id)}" title="在面板内查看讨论串">${ic("message", 12)} ${esc(label)}</span>`;
        } else {
          out += `<span class="md-conv-chip" data-act="copy-conv" data-cid="${esc(cid)}" data-title="${esc(label)}" title="点击复制直达链接">${ic("message", 12)} ${esc(label)}</span>`;
        }
      } else if (/^https?:\/\//i.test(href)) {
        out += `<a class="md-ext-link" data-act="open-ext-link" data-url="${esc(href)}" title="${esc(href)}">${esc(label)}</a>`;
      } else {
        out += `<strong>${esc(label)}</strong>`;
      }
    } else if (m[4] !== undefined) {
      out += `<strong>${esc(m[4])}</strong>`;
    } else if (m[5] !== undefined) {
      out += `<em>${esc(m[5])}</em>`;
    }
    last = tokenRe.lastIndex;
  }
  if (last < src.length) out += esc(src.slice(last));
  return out;
}

const MD_CACHE = new Map();
const MD_CACHE_MAX = 400;

function renderSimpleMarkdown(rawText, proj) {
  const src = String(rawText || "").replace(/\r\n/g, "\n");
  if (!src.trim()) return "";

  const threadSig = src.includes("conversation://")
    ? (proj?.threads || []).map((t) => `${t.id}:${t.conversationId || ""}`).join(",")
    : "";
  const cacheKey = `${src.length}:${fnv1a(src)}:${threadSig}`;
  const cached = MD_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;

  const segments = [];
  const fenceRe = /```[^\n]*\n([\s\S]*?)(?:```|$)/g;
  let lastIdx = 0;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    if (m.index > lastIdx) segments.push({ type: "text", content: src.slice(lastIdx, m.index) });
    segments.push({ type: "code", content: m[1] });
    lastIdx = fenceRe.lastIndex;
  }
  if (lastIdx < src.length) segments.push({ type: "text", content: src.slice(lastIdx) });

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
      if (!line.trim()) { closeLists(); continue; }
      const hMatch = line.match(/^#{1,4}\s+(.+)$/);
      if (hMatch) {
        closeLists();
        out.push(`<div class="md-h">${renderInlineMarkdown(hMatch[1], proj)}</div>`);
        continue;
      }
      const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        out.push(`<li>${renderInlineMarkdown(ulMatch[1], proj)}</li>`);
        continue;
      }
      const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${renderInlineMarkdown(olMatch[1], proj)}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${renderInlineMarkdown(line, proj)}</p>`);
    }
    closeLists();
  }
  const html = `<div class="md-body">${out.join("")}</div>`;
  if (MD_CACHE.size >= MD_CACHE_MAX) {
    const firstKey = MD_CACHE.keys().next().value;
    if (firstKey !== undefined) MD_CACHE.delete(firstKey);
  }
  MD_CACHE.set(cacheKey, html);
  return html;
}

// ============================================================================
// ZERO-DEPENDENCY KEYED DOM MORPHER (Scroll, Focus, IME & Transition Safe)
// ============================================================================

const SVG_NS = "http://www.w3.org/2000/svg";

function getNodeKey(node) {
  if (!node || node.nodeType !== 1) return null;
  return node.getAttribute("data-key") || node.getAttribute("id") || null;
}

function isInteractiveInput(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function syncAttributes(fromEl, toEl) {
  const preserveLiveVal =
    isInteractiveInput(fromEl) &&
    (fromEl === document.activeElement || state.isComposing || fromEl.dataset.dirty === "1");
  const fromRev = fromEl.getAttribute("data-sync-rev");
  const toRev = toEl.getAttribute("data-sync-rev");
  const forceValSync = toRev !== null && toRev !== fromRev;

  // Remove stale attributes
  const toAttrs = toEl.attributes;
  const fromAttrs = [...fromEl.attributes];
  for (const attr of fromAttrs) {
    const name = attr.name;
    if (!toEl.hasAttribute(name)) {
      if (name === "data-dirty" && preserveLiveVal && !forceValSync) continue;
      fromEl.removeAttribute(name);
    }
  }

  // Set/update changed attributes
  for (let i = 0; i < toAttrs.length; i++) {
    const { name, value } = toAttrs[i];
    if (preserveLiveVal && !forceValSync && (name === "value" || name === "checked")) continue;
    if (fromEl.getAttribute(name) !== value) {
      fromEl.setAttribute(name, value);
    }
  }

  // Sync live DOM properties for form controls safely
  if (isInteractiveInput(fromEl)) {
    if (!preserveLiveVal || forceValSync) {
      if (fromEl.tagName === "INPUT" && (fromEl.type === "checkbox" || fromEl.type === "radio")) {
        const want = toEl.hasAttribute("checked");
        if (fromEl.checked !== want) fromEl.checked = want;
      } else if (fromEl.tagName === "TEXTAREA") {
        const want = toEl.value;
        if (fromEl.value !== want) fromEl.value = want;
      } else if (fromEl.tagName === "INPUT") {
        const want = toEl.getAttribute("value") ?? "";
        if (fromEl.value !== want) fromEl.value = want;
      } else if (fromEl.tagName === "SELECT") {
        const wantOpt = toEl.querySelector("option[selected]");
        const want = wantOpt ? wantOpt.value : toEl.value;
        if (fromEl.value !== want) fromEl.value = want;
      }
      if (forceValSync) delete fromEl.dataset.dirty;
    }
  }
}

function morphElement(fromNode, toNode) {
  if (fromNode.nodeType !== toNode.nodeType) {
    fromNode.replaceWith(toNode.cloneNode(true));
    return;
  }
  if (fromNode.nodeType === 3 || fromNode.nodeType === 8) {
    if (fromNode.nodeValue !== toNode.nodeValue) fromNode.nodeValue = toNode.nodeValue;
    return;
  }
  if (fromNode.nodeName !== toNode.nodeName || fromNode.namespaceURI !== toNode.namespaceURI) {
    fromNode.replaceWith(toNode.cloneNode(true));
    return;
  }
  // SVG fast-path: skip untouched icons, replace cleanly when glyph changed
  if (fromNode.namespaceURI === SVG_NS) {
    const fIc = fromNode.getAttribute("data-ic");
    const tIc = toNode.getAttribute("data-ic");
    if (fIc && fIc === tIc && fromNode.getAttribute("width") === toNode.getAttribute("width") && fromNode.getAttribute("class") === toNode.getAttribute("class")) {
      return;
    }
    if (fromNode.outerHTML !== toNode.outerHTML) {
      fromNode.replaceWith(toNode.cloneNode(true));
    }
    return;
  }
  // Never morph inner text nodes of a focused/dirty textarea
  if (fromNode.tagName === "TEXTAREA") {
    syncAttributes(fromNode, toNode);
    return;
  }
  // Preserved static subtree skip
  if (fromNode.getAttribute("data-static") && fromNode.getAttribute("data-static") === toNode.getAttribute("data-static")) {
    return;
  }
  syncAttributes(fromNode, toNode);
  morphChildren(fromNode, toNode);
  // Sync <select> value AFTER options are morphed so newly added options select cleanly
  if (fromNode.tagName === "SELECT") {
    const live = fromNode === document.activeElement || state.isComposing || fromNode.dataset.dirty === "1";
    const fromRev = fromNode.getAttribute("data-sync-rev");
    const toRev = toNode.getAttribute("data-sync-rev");
    if (!live || (toRev !== null && toRev !== fromRev)) {
      const wantOpt = toNode.querySelector("option[selected]");
      const want = wantOpt ? wantOpt.value : toNode.value;
      if (fromNode.value !== want) fromNode.value = want;
    }
  }
}

function morphChildren(fromParent, toParent) {
  const fromKeyed = new Map();
  for (let n = fromParent.firstChild; n; n = n.nextSibling) {
    const k = getNodeKey(n);
    if (k) fromKeyed.set(k, n);
  }

  let fromCur = fromParent.firstChild;
  const toChildren = [...toParent.childNodes];

  for (let i = 0; i < toChildren.length; i++) {
    const toChild = toChildren[i];
    const toKey = getNodeKey(toChild);

    if (toKey && fromKeyed.has(toKey)) {
      const matched = fromKeyed.get(toKey);
      fromKeyed.delete(toKey);
      if (matched !== fromCur) {
        fromParent.insertBefore(matched, fromCur);
      } else {
        fromCur = fromCur.nextSibling;
      }
      morphElement(matched, toChild);
      continue;
    }

    // Skip over keyed nodes in fromCur that are still needed later
    while (fromCur && getNodeKey(fromCur) && !toKey) {
      const next = fromCur.nextSibling;
      fromCur = next;
    }

    if (
      fromCur &&
      !getNodeKey(fromCur) &&
      !toKey &&
      fromCur.nodeType === toChild.nodeType &&
      fromCur.nodeName === toChild.nodeName &&
      fromCur.namespaceURI === toChild.namespaceURI
    ) {
      const next = fromCur.nextSibling;
      morphElement(fromCur, toChild);
      fromCur = next;
    } else {
      const inserted = toChild.cloneNode(true);
      fromParent.insertBefore(inserted, fromCur);
    }
  }

  // Remove any leftover old nodes
  while (fromCur) {
    const next = fromCur.nextSibling;
    fromCur.remove();
    fromCur = next;
  }
  // Remove any unmatched keyed nodes that may have been skipped earlier
  for (const stale of fromKeyed.values()) {
    if (stale.parentNode === fromParent) stale.remove();
  }
}

function morphHtml(container, html) {
  if (!container) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  morphChildren(container, tpl.content);
}

// ============================================================================
// FAST O(n) SNAPSHOT FINGERPRINT (Replaces 100KB JSON.stringify on every poll)
// ============================================================================

function fnv1a(str) {
  let h = 2166136261;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function computeSnapshotSig(snap) {
  if (!snap) return "";
  if (snap.snapshotRev) {
    const d = snap.daemon || {};
    const u = snap.pluginUpdate || {};
    return `rev:${snap.snapshotRev}|${snap.activeKey || ""}|${snap.requestedTab || ""}|${snap.requestedThreadId || ""}|${snap.requestedDashboardId || ""}|${d.alive ? 1 : 0}|${d.overlayPrefs?.visible ? 1 : 0}${d.overlayPrefs?.muted ? 1 : 0}|${u.hasUpdate ? 1 : 0}:${u.latestVersion || ""}:${u.updating ? 1 : 0}:${u.autoInstallUpdates ? 1 : 0}:${u.error || ""}`;
  }
  const parts = [
    snap.version || "",
    snap.activeKey || "",
    snap.requestedTab || "",
    snap.requestedThreadId || "",
    snap.requestedDashboardId || "",
    snap.conversationServiceAvailable ? 1 : 0,
    snap.daemon?.alive ? 1 : 0,
    snap.daemon?.overlayPrefs?.visible ? 1 : 0,
    snap.daemon?.overlayPrefs?.muted ? 1 : 0,
    snap.pluginUpdate?.hasUpdate ? 1 : 0,
    snap.pluginUpdate?.latestVersion || "",
    snap.pluginUpdate?.updating ? 1 : 0,
    snap.pluginUpdate?.autoInstallUpdates ? 1 : 0,
    snap.pluginUpdate?.error || ""
  ];
  for (const p of snap.projects || []) {
    parts.push(`${p.key}:${p.name}:${p.icon}:${p.color}:${p.paused ? 1 : 0}:${p.waitingCount}:${p.workingCount}:${p.readyCount}`);
  }
  const ap = snap.activeProject;
  if (ap) {
    const c = ap.config || {};
    parts.push(
      `cfg:${c.name}:${c.description || ""}:${c.icon}:${c.color}:${c.paused ? 1 : 0}:${c.archiveResolvedThreads !== false ? 1 : 0}:${c.coordinatorConversationId || ""}:${c.models?.coordinator || ""}:${c.models?.threadDefault || ""}:${(c.linkedDirs || []).map((d) => d.path).join(",")}:${(c.crossProjectReadAllowlist || []).join(",")}:${c.guardrails?.enforceScopeLock !== false ? 1 : 0}:${c.guardrails?.confirmDangerousCommands ? 1 : 0}:${(c.guardrails?.blockedPaths || []).join(",")}:${c.qualityGate?.enabled ? 1 : 0}:${c.qualityGate?.command || ""}:${c.qualityGate?.maxRetries ?? 2}:${ap.isGitRepo ? 1 : 0}`
    );
    parts.push(`cust:${(ap.customizations?.rules || []).map((r) => `${r.relPath}:${r.updatedAt}:${r.bytes}`).join(",")}|${(ap.customizations?.skills || []).map((s) => `${s.relPath}:${s.updatedAt}:${s.bytes}`).join(",")}`);
    parts.push(`ins:${ap.instructions?.chars || 0}:${fnv1a(ap.instructions?.content || "")}`);
    parts.push(`mem:${ap.memory?.index?.bytes || 0}:${ap.memory?.index?.level || ""}:${(ap.memory?.topics || []).map((t) => `${t.filename}:${t.bytes}:${t.updatedAt}`).join(",")}`);
    parts.push(`pin:${(ap.pinned || []).map((p) => p.path).join(",")}`);
    parts.push(`art:${(ap.artifacts || []).map((a) => `${a.path}:${a.updatedAt}:${a.missing ? 1 : 0}`).join(",")}`);
    parts.push(`dsh:${(ap.dashboards || []).map((d) => `${d.id}:${d.version}:${d.updatedAt}:${d.pinned ? 1 : 0}`).join(",")}`);
    parts.push(`rtn:${(ap.routines || []).map((r) => `${r.id}:${r.enabled ? 1 : 0}:${r.cron}:${r.lastRunAt || ""}:${r.name}`).join(",")}`);
    parts.push(`usg:${ap.usagePreview?.totalTokens || 0}:${ap.usagePreview?.displayCost ?? ""}:${ap.usagePreview?.subagentCount || 0}`);
    for (const t of ap.threads || []) {
      const gm = t.modeMeta?.goal;
      parts.push(
        `th:${t.id}:${t.status}:${t.unread ? 1 : 0}:${t.pinned ? 1 : 0}:${t.updatedAt}:${t.title}:${t.statusSummary || ""}:${t.waitingReason || ""}:${t.model || ""}:${t.subagentCount || 0}:${(t.artifacts || []).length}:${(t.scopePaths || []).join(";")}:${(t.modes || []).join(",")}:${t.worktreeBranch || ""}:${gm ? `${gm.active ? 1 : 0}:${gm.count || 0}:${gm.completed ? 1 : 0}:${gm.cancelled ? 1 : 0}` : ""}`
      );
    }
  }
  return parts.join("|");
}

// ============================================================================
// APPLICATION STATE
// ============================================================================

const state = {
  snapshot: null,
  bootError: "",
  shellMounted: false,
  activeView: "project", // "project" | "directory"
  activeKey: null,
  activeTab: "threads", // "threads" | "context" | "memory" | "dash:<id>"
  settingsSubTab: "memory", // "memory" | "routines" | "usage" | "general" | "env" | "advanced"

  // Search & filters (IME-safe)
  searchThreads: "",
  searchDirectory: "",
  contextFilter: "",
  isComposing: false,
  showResolved: false,
  collapsedGroups: new Set(),

  // Drawers & Modals (New Project / Memory Editor / File Preview / Guide render in #modal-root!)
  showNewThread: false,
  newThreadModes: [],
  newThreadUseWorktree: false,
  showNewProject: false,
  showNewRoutine: false,
  showNewTopic: false,
  showNewRule: false,
  showGuide: false,
  guideTab: "quickstart", // "quickstart" | "features" | "prompts"
  editingRoutineId: null,
  confirmDeleteKey: null, // "unregister:<key>" | "topic:<name>" | "routine:<id>" | "linked:<path>"
  worktreeConfirm: null, // { threadId, title, branch, action: "merge" | "remove" }
  detectedNative: null,
  lastAutoNpName: "",
  npFormRev: 0,
  guardrailsSyncRev: 0,
  filePreview: null, // { loading, error, path, name, bytes, kind, mimeType, dataUrl, binary, truncated, content, viewMode, ... }

  // Popovers (mutually exclusive)
  showProjSwitcher: false,
  showIconPicker: false,
  showUsagePopover: false,
  showTabMenu: false,
  openThreadMenuId: null, // threadId or "__detail__"

  // Inline thread rename
  renamingThreadId: null,
  renamingThreadValue: "",

  // Collapsible side panels
  railCollapsed: false,
  railPrefsLoaded: false,
  inspectorCollapsed: false,
  inspectorPrefsLoaded: false,
  inspectorDrawerOpen: false,

  // Usage state
  usageDetail: null,
  usageLoading: false,
  usageShowAll: false,

  // In-panel thread conversation viewer & per-thread isolated drafts
  activeThreadId: null,
  threadDetail: null,
  threadLoading: false,
  threadSending: false,
  threadPendingBubble: null,
  threadDraftsById: {}, // { [tid]: { text: string, attachments: Array } }
  composerCompletions: null,
  acMode: null, // null | "@" | "/"
  acDirOnly: false,
  acQuery: "",
  acAnchorIdx: -1,
  acIndex: 0,
  uploadingAttach: false,
  lastThreadSig: "",

  // Context browser
  browseDir: null,
  browseEntries: [],
  browseError: "",

  // Unsaved draft protection (survives background polls & tool results)
  drafts: {
    instructions: null,
    instructionsKey: null,
    memEditor: null
  },
  editingTopic: null, // null | "MEMORY.md" | "<filename>"
  editingCustomization: null, // null | { path, relPath, name, kind, scope }
  editingContent: "",
  editingSyncRev: 0,
  instrSyncRev: 0,

  // Dashboards keyed by `${projectKey}:${dashId}`
  dashboardsById: {},
  dashErrorsById: {},
  activeDashSection: null,

  // Async concurrency & race guards
  busyActions: new Set(),
  busyThreadIds: new Set(),
  checkingUpdate: false,
  installingUpdate: false,
  reloadingMcp: false,
  postUpdateReloadPending: false,
  postUpdateReloadReady: false,
  postUpdateTargetVersion: "",
  autoMcpHealAttempted: false,
  syncingLegacy: false,
  reconcilingArchives: false,
  snapshotEpoch: 0,
  snapshotReqSeq: 0,
  lastSnapSig: "",
  lastSnapshotRev: "",
  lastDeepLinkSig: "",
  snapshotInFlight: false,
  threadInFlight: false,
  pollTimer: null,
  pollTickCount: 0,
  animHint: "", // "" | "tab" | "drill-in" | "drill-back"

  // Toast
  toast: "",
  toastTimer: null,

  // Host capabilities
  caps: {}
};

function getThreadDraft(tid) {
  if (!tid) return { text: "", attachments: [], modes: [] };
  if (!state.threadDraftsById[tid]) {
    state.threadDraftsById[tid] = { text: "", attachments: [], modes: [] };
  }
  if (!Array.isArray(state.threadDraftsById[tid].modes)) {
    state.threadDraftsById[tid].modes = [];
  }
  return state.threadDraftsById[tid];
}

function getDashCacheKey(projectKey, dashId) {
  return `${projectKey || state.activeKey || ""}:${dashId}`;
}

function hasAnyPopoverOpen() {
  return Boolean(
    state.showProjSwitcher ||
      state.showIconPicker ||
      state.showUsagePopover ||
      state.showTabMenu ||
      state.openThreadMenuId
  );
}

function closeAllPopovers({ skipRender = false } = {}) {
  if (!hasAnyPopoverOpen()) return false;
  state.showProjSwitcher = false;
  state.showIconPicker = false;
  state.showUsagePopover = false;
  state.showTabMenu = false;
  state.openThreadMenuId = null;
  if (!skipRender) {
    renderPopoversAndHeader();
    if (state.activeTab === "threads" && !state.activeThreadId) {
      renderThreadsListOnly();
    } else if (state.activeTab === "threads" && state.activeThreadId) {
      renderThreadDetailHeaderMenuOnly();
    }
  }
  return true;
}

function renderToast() {
  const el = document.getElementById("toast-root");
  if (!el) return;
  if (!state.toast) {
    el.innerHTML = "";
    return;
  }
  const isWarn = String(state.toast).startsWith("⚠️");
  const cleanMsg = String(state.toast).replace(/^⚠️\s*/, "");
  el.innerHTML = `<div class="toast-msg" role="status">${isWarn ? ic("alertTriangle", 14) : ic("check", 14)}<span>${esc(cleanMsg)}</span></div>`;
}

function showToast(msg, durationMs = null) {
  state.toast = msg;
  clearTimeout(state.toastTimer);
  const ms = durationMs ?? (String(msg || "").startsWith("⚠️") ? 4500 : 2800);
  state.toastTimer = setTimeout(() => {
    state.toast = "";
    renderToast();
  }, ms);
  renderToast();
}

// ============================================================================
// TOOL CALL QUEUE & HOST BRIDGE
// ============================================================================

const MAX_CONCURRENT_TOOL_CALLS = 3;
const READ_ONLY_APP_TOOLS = new Set([
  "app_snapshot",
  "app_get_dashboard",
  "app_browse_folder",
  "app_read_file_preview",
  "app_read_memory",
  "app_read_customization",
  "app_get_thread_transcript",
  "app_get_project_usage",
  "app_get_composer_completions",
  "app_detect_current_session"
]);
let activeToolCalls = 0;
let activeWriteToolCalls = 0;
const pendingToolQueue = [];

function pumpToolQueue() {
  while (activeToolCalls < MAX_CONCURRENT_TOOL_CALLS && pendingToolQueue.length > 0) {
    const job = pendingToolQueue.shift();
    activeToolCalls++;
    (async () => {
      try {
        const res = await app.callServerTool({ name: job.name, arguments: job.args });
        if (res?.isError) {
          const errText = res.content?.[0]?.text || "Tool call failed";
          if (/not found on mcp server/i.test(errText)) {
            throw new Error("MCP 服务端尚未重载至最新版本，请点击顶部「立即热重载 MCP」或在 Antigravity 设置中重启 project-hub_hub");
          }
          throw new Error(errText);
        }
        if (res?.structuredContent) {
          job.resolve(res.structuredContent);
          return;
        }
        const txt = res?.content?.[0]?.text;
        try {
          job.resolve(txt ? JSON.parse(txt) : {});
        } catch {
          job.resolve({ text: txt });
        }
      } catch (e) {
        if (/not found on mcp server/i.test(String(e?.message || ""))) {
          job.reject(new Error("MCP 服务端尚未重载至最新版本，请点击顶部「立即热重载 MCP」或在 Antigravity 设置中重启 project-hub_hub"));
        } else {
          job.reject(e);
        }
      } finally {
        activeToolCalls = Math.max(0, activeToolCalls - 1);
        if (job.isWrite) activeWriteToolCalls = Math.max(0, activeWriteToolCalls - 1);
        pumpToolQueue();
      }
    })();
  }
}

function callTool(name, args = {}, { priority = "normal", isWrite = null } = {}) {
  const writeOp = isWrite !== null ? Boolean(isWrite) : !READ_ONLY_APP_TOOLS.has(name);
  if (writeOp) {
    activeWriteToolCalls++;
    state.snapshotEpoch++;
  }
  return new Promise((resolve, reject) => {
    const job = { name, args, priority, isWrite: writeOp, resolve, reject };
    if (priority === "low") {
      pendingToolQueue.push(job);
    } else {
      const lowIdx = pendingToolQueue.findIndex((x) => x.priority === "low");
      if (lowIdx >= 0) pendingToolQueue.splice(lowIdx, 0, job);
      else pendingToolQueue.push(job);
    }
    pumpToolQueue();
  });
}

function patchThreadInLocalSnapshot(updatedThread) {
  const list = state.snapshot?.activeProject?.threads;
  if (!updatedThread?.id || !Array.isArray(list)) return;
  const idx = list.findIndex((x) => x.id === updatedThread.id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...updatedThread };
    state.lastSnapSig = computeSnapshotSig(state.snapshot);
  }
}

async function sendToCoordinator(text, title = "Project Hub") {
  if (state.caps?.message) {
    try {
      const res = await app.sendMessage({
        role: "user",
        content: [{ type: "text", text }]
      });
      if (!res?.isError) {
        showToast("已发送到当前协调者对话");
        return true;
      }
    } catch {}
  }
  if (state.activeKey && state.snapshot?.activeProject?.config?.coordinatorConversationId) {
    await callTool("app_wake_coordinator", {
      projectKey: state.activeKey,
      title,
      message: text
    });
    showToast("已通过守护进程投递给项目协调者");
    return true;
  }
  showToast("⚠️ 未绑定协调者对话，请先在项目设置中绑定");
  return false;
}

async function openFilePreviewModal(filePath) {
  if (!filePath || !state.activeKey) return;
  state.filePreview = {
    loading: true,
    error: "",
    path: filePath,
    name: pathBaseName(filePath) || filePath,
    bytes: 0,
    kind: "text",
    mimeType: "",
    dataUrl: "",
    binary: false,
    truncated: false,
    content: "",
    viewMode: "rendered"
  };
  renderModalOnly();
  try {
    const data = await callTool("app_read_file_preview", {
      projectKey: state.activeKey,
      filePath
    });
    if (!state.filePreview || state.filePreview.path !== filePath) return;
    const fname = data.name || pathBaseName(filePath);
    const inferredKind =
      data.kind ||
      (data.dataUrl
        ? "image"
        : data.binary
          ? "binary"
          : /\.(md|markdown|mdx)$/i.test(fname)
            ? "markdown"
            : /\.(html|htm)$/i.test(fname)
              ? "html"
              : "text");
    state.filePreview = {
      loading: false,
      error: "",
      path: data.path || filePath,
      name: fname,
      bytes: data.bytes || 0,
      kind: inferredKind,
      mimeType: data.mimeType || "",
      dataUrl: data.dataUrl || "",
      binary: Boolean(data.binary),
      truncated: Boolean(data.truncated),
      content: data.content || "",
      viewMode: "rendered"
    };
    renderModalOnly();
  } catch (e) {
    if (!state.filePreview || state.filePreview.path !== filePath) return;
    state.filePreview = {
      ...state.filePreview,
      loading: false,
      error: e.message || "读取文件预览失败"
    };
    renderModalOnly();
  }
}

async function openWorktreeDiffModal(threadId) {
  if (!threadId || !state.activeKey) return;
  const proj = state.snapshot?.activeProject;
  const t = (proj?.threads || []).find((x) => x.id === threadId) || (state.threadDetail?.thread?.id === threadId ? state.threadDetail.thread : null);
  const branch = t?.worktreeBranch || "";
  const reqPath = `__worktree__:${threadId}`;
  state.filePreview = {
    loading: true,
    error: "",
    path: reqPath,
    name: branch ? `Worktree Diff · ${branch}` : "Worktree Diff",
    bytes: 0,
    kind: "worktree-diff",
    threadId,
    threadTitle: t?.title || threadId,
    branch,
    worktreePath: t?.workDir || "",
    clean: true,
    dirtyCount: 0,
    aheadCount: 0,
    statusLines: [],
    diffStat: "",
    truncated: false,
    content: "",
    viewMode: "rendered"
  };
  renderModalOnly();
  try {
    const res = await callTool(
      "app_worktree_action",
      { projectKey: state.activeKey, threadId, action: "diff" },
      { isWrite: false }
    );
    if (!state.filePreview || state.filePreview.path !== reqPath) return;
    state.filePreview = {
      ...state.filePreview,
      loading: false,
      error: res?.exists === false ? "该 Worktree 目录已不存在（可能已被清理）。" : "",
      branch: res?.branch || branch,
      name: `Worktree Diff · ${res?.branch || branch || threadId}`,
      worktreePath: res?.worktreePath || t?.workDir || "",
      clean: Boolean(res?.clean),
      dirtyCount: Number(res?.dirtyCount || 0),
      aheadCount: Number(res?.aheadCount || 0),
      statusLines: Array.isArray(res?.statusLines) ? res.statusLines : [],
      diffStat: res?.diffStat || "",
      truncated: Boolean(res?.truncated),
      content: res?.diff || ""
    };
    renderModalOnly();
  } catch (e) {
    if (!state.filePreview || state.filePreview.path !== reqPath) return;
    state.filePreview = {
      ...state.filePreview,
      loading: false,
      error: e.message || "获取 Worktree Diff 失败"
    };
    renderModalOnly();
  }
}

async function openLocalFileInSidePane(filePath) {
  if (!filePath) return;
  // In Global Full-Page view (no conversation/aux_pane), open crisp in-app file preview directly!
  const isGlobalSurface = !state.caps?.message && !state.caps?.updateModelContext;
  if (isGlobalSurface) {
    await openFilePreviewModal(filePath);
    return;
  }
  try {
    const res = await app.request({
      method: "com.google.antigravity/toggle-aux-pane",
      params: { tabType: "fileView", uri: toFileUri(filePath) }
    });
    if (res?.isError) {
      await openFilePreviewModal(filePath);
    }
  } catch {
    await openFilePreviewModal(filePath);
  }
}

async function attachFileToContext(filePath) {
  if (!state.caps?.updateModelContext) {
    const ok = await copyText(filePath);
    showToast(ok ? "已复制文件路径（当前全屏视图不支持上下文挂载）" : filePath);
    return;
  }
  try {
    const data = await callTool("app_read_file_preview", {
      projectKey: state.activeKey,
      filePath
    });
    if (data.binary || data.kind === "binary" || data.kind === "image") {
      await copyText(data.path || filePath);
      showToast(`「${data.name}」为${data.kind === "image" ? "图片" : "二进制"}文件，已复制路径供模型工具读取`);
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
    showToast(`⚠️ 挂载失败：${e.message}`);
  }
}

async function openExternalUrl(url) {
  if (!url || !/^https?:\/\//i.test(String(url))) return;
  if (state.caps?.openLinks) {
    try {
      await app.openLink({ url });
      return;
    } catch {}
  }
  const ok = await copyText(url);
  showToast(ok ? "已复制外部链接" : url);
}

// ============================================================================
// PATH & PROJECT SWITCH HELPERS
// ============================================================================

function normalizeUiPath(p) {
  if (!p) return "";
  let s = String(p).trim().replace(/\\/g, "/");
  if (s.length > 1 && !/^[a-zA-Z]:\/$/.test(s)) s = s.replace(/\/+$/, "");
  if (/^[a-zA-Z]:\//.test(s) || /^\/\//.test(s)) s = s.toLowerCase();
  return s;
}

function pathBaseName(p) {
  const clean = String(p || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || "";
}

function isBrowseDirInsideProject(browseDir, projCfg) {
  if (!browseDir || !projCfg) return false;
  const norm = normalizeUiPath(browseDir);
  const roots = [projCfg.defaultDir, ...(projCfg.linkedDirs || []).map((d) => d.path)]
    .map(normalizeUiPath)
    .filter(Boolean);
  return roots.some((r) => norm === r || norm.startsWith(r.endsWith("/") ? r : `${r}/`));
}

function isPathPinned(proj, filePath) {
  const norm = normalizeUiPath(filePath);
  return (proj?.pinned || []).some((p) => normalizeUiPath(p.path) === norm);
}

function canDockInspector() {
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  return vw >= 1040 || (vw >= 840 && state.railCollapsed);
}

function isInspectorCompactDocked() {
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  return vw >= 840 && vw < 1040 && state.railCollapsed;
}

function isInspectorCurrentlyOpen() {
  const proj = state.snapshot?.activeProject;
  const shouldShow = Boolean(proj && state.activeView === "project" && state.activeTab === "threads");
  if (!shouldShow) return false;
  return canDockInspector() ? !state.inspectorCollapsed : state.inspectorDrawerOpen;
}

function closeAllModals() {
  state.showNewProject = false;
  state.detectedNative = null;
  state.editingTopic = null;
  state.editingCustomization = null;
  state.drafts.memEditor = null;
  state.filePreview = null;
  state.showGuide = false;
  state.worktreeConfirm = null;
}

function resetProjectScopedState() {
  state.browseDir = null;
  state.browseEntries = [];
  state.browseError = "";
  state.contextFilter = "";
  state.searchThreads = "";
  state.showResolved = false;
  state.activeThreadId = null;
  state.threadDetail = null;
  state.threadLoading = false;
  state.threadPendingBubble = null;
  state.lastThreadSig = "";
  state.usageDetail = null;
  state.usageShowAll = false;
  state.composerCompletions = null;
  state.acMode = null;
  state.editingTopic = null;
  state.editingCustomization = null;
  state.editingContent = "";
  state.drafts = { instructions: null, instructionsKey: null, memEditor: null };
  state.showNewThread = false;
  state.newThreadModes = [];
  state.newThreadUseWorktree = false;
  state.showNewRoutine = false;
  state.showNewTopic = false;
  state.showNewRule = false;
  state.editingRoutineId = null;
  state.confirmDeleteKey = null;
  state.worktreeConfirm = null;
  state.renamingThreadId = null;
  state.activeDashSection = null;
  state.filePreview = null;
  state.guardrailsSyncRev++;
  closeAllPopovers({ skipRender: true });
}

function switchProject(nextKey) {
  if (!nextKey) return Promise.resolve();
  state.activeView = "project";
  state.activeKey = nextKey;
  state.activeTab = "threads";
  resetProjectScopedState();
  state.animHint = "tab";
  state.lastSnapshotRev = "";
  return refreshSnapshot(nextKey, { fromPoll: false });
}

function applySnapshotIfSameProject(reqKey, snap) {
  if (!snap) return;
  if (!reqKey || state.activeKey === reqKey) {
    applySnapshot(snap);
  }
}

// ============================================================================
// SNAPSHOT, DASHBOARD & TRANSCRIPT DATA LOADERS
// ============================================================================

async function refreshSnapshot(selectKey = null, { fromPoll = false } = {}) {
  if (fromPoll && (state.snapshotInFlight || activeWriteToolCalls > 0 || state.busyThreadIds.size > 0 || activeToolCalls >= 2)) {
    return;
  }
  const reqSeq = ++state.snapshotReqSeq;
  const epochBefore = state.snapshotEpoch;
  const key = selectKey || state.activeKey || undefined;
  state.snapshotInFlight = true;
  try {
    const args = {};
    if (key) args.projectKey = key;
    if (fromPoll && state.lastSnapshotRev && !selectKey) {
      args.ifNoneMatch = state.lastSnapshotRev;
    }
    const snap = await callTool("app_snapshot", args, {
      priority: fromPoll ? "low" : "normal",
      isWrite: false
    });
    if (reqSeq !== state.snapshotReqSeq) return;
    if (fromPoll && (epochBefore !== state.snapshotEpoch || activeWriteToolCalls > 0 || state.busyThreadIds.size > 0)) {
      return;
    }
    state.bootError = "";
    if (snap?.unchanged) {
      if (snap.snapshotRev) state.lastSnapshotRev = snap.snapshotRev;
      if (state.activeTab.startsWith("dash:") && state.activeKey) {
        const did = state.activeTab.slice(5);
        if (!state.dashboardsById[getDashCacheKey(state.activeKey, did)]) {
          refreshDashboard(did, true);
        }
      }
      return;
    }
    applySnapshot(snap, { fromPoll });
  } catch (e) {
    console.error("refreshSnapshot failed:", e);
    if (!state.snapshot) {
      state.bootError = e.message || "无法连接 Project Hub 服务端";
      render();
    }
  } finally {
    state.snapshotInFlight = false;
  }
}

let postUpdateReloadTimer = null;
function beginPostUpdateReloadCountdown(targetVersion = "", waitMs = 2400) {
  state.postUpdateReloadPending = true;
  state.postUpdateReloadReady = false;
  state.postUpdateTargetVersion = String(targetVersion || "").trim();
  renderAlerts();
  if (postUpdateReloadTimer) clearTimeout(postUpdateReloadTimer);
  postUpdateReloadTimer = setTimeout(() => {
    postUpdateReloadTimer = null;
    if (!state.postUpdateReloadPending) return;
    state.postUpdateReloadReady = true;
    renderAlerts();
    const verTxt = state.postUpdateTargetVersion ? ` v${state.postUpdateTargetVersion}` : "";
    showToast(`更新与 MCP 热重载已完成，现在重开一次面板即可使用${verTxt}`);
  }, waitMs);
}

function maybeAutoHealServerMismatch(serverVersion) {
  if (
    !serverVersion ||
    compareUiSemver(UI_VERSION, serverVersion) <= 0 ||
    state.postUpdateReloadPending ||
    state.reloadingMcp ||
    state.autoMcpHealAttempted
  ) {
    return;
  }
  state.autoMcpHealAttempted = true;
  state.reloadingMcp = true;
  renderAlerts();
  callTool("app_updater_action", { action: "refresh_mcp" })
    .then((res) => {
      if (res?.ok) {
        beginPostUpdateReloadCountdown(UI_VERSION, 2000);
      }
    })
    .catch(() => {})
    .finally(() => {
      state.reloadingMcp = false;
      renderAlerts();
    });
}

function applySnapshot(snap, { fromPoll = false } = {}) {
  if (!snap || snap.unchanged) return;
  const sig = computeSnapshotSig(snap);
  if (snap.snapshotRev) state.lastSnapshotRev = snap.snapshotRev;
  if (fromPoll && sig === state.lastSnapSig) {
    if (state.activeTab.startsWith("dash:") && state.activeKey) {
      const did = state.activeTab.slice(5);
      if (!state.dashboardsById[getDashCacheKey(state.activeKey, did)]) {
        refreshDashboard(did, true);
      }
    }
    return;
  }
  const prevKey = state.activeKey;
  const projectChanged = Boolean(prevKey && snap.activeKey && snap.activeKey !== prevKey);
  state.lastSnapSig = sig;
  state.snapshot = snap;
  state.activeKey = snap.activeKey;
  if (snap.version) maybeAutoHealServerMismatch(snap.version);
  if (projectChanged) {
    resetProjectScopedState();
  }
  if (!state.railPrefsLoaded && snap.uiPrefs && typeof snap.uiPrefs.railCollapsed === "boolean") {
    state.railCollapsed = snap.uiPrefs.railCollapsed;
    state.railPrefsLoaded = true;
  }
  if (!state.inspectorPrefsLoaded && snap.uiPrefs && typeof snap.uiPrefs.inspectorCollapsed === "boolean") {
    state.inspectorCollapsed = snap.uiPrefs.inspectorCollapsed;
    state.inspectorPrefsLoaded = true;
  }
  const deepLinkSig = snap.requestedThreadId
    ? `th:${snap.activeKey || ""}:${snap.requestedThreadId}`
    : snap.requestedDashboardId
      ? `dash:${snap.activeKey || ""}:${snap.requestedDashboardId}`
      : "";
  let jumpThreadId = null;
  if (snap.requestedDashboardId && (!fromPoll || deepLinkSig !== state.lastDeepLinkSig)) {
    state.lastDeepLinkSig = deepLinkSig;
    state.activeView = "project";
    state.activeThreadId = null;
    state.activeTab = `dash:${snap.requestedDashboardId}`;
  } else if (snap.requestedThreadId && (!fromPoll || deepLinkSig !== state.lastDeepLinkSig)) {
    state.lastDeepLinkSig = deepLinkSig;
    state.activeView = "project";
    state.activeTab = "threads";
    jumpThreadId = snap.requestedThreadId;
  } else if (snap.requestedTab) {
    state.activeTab = snap.requestedTab;
    state.activeView = "project";
    if (snap.requestedTab !== "threads") state.activeThreadId = null;
  }
  const proj = snap.activeProject?.config;
  if (proj && state.browseDir && !isBrowseDirInsideProject(state.browseDir, proj)) {
    state.browseDir = null;
    state.browseEntries = [];
  }
  // If instructions synced cleanly from server and user isn't dirty, clear draft
  if (state.drafts.instructionsKey && state.drafts.instructionsKey !== state.activeKey) {
    state.drafts.instructions = null;
    state.drafts.instructionsKey = null;
  }
  if (jumpThreadId && (state.activeThreadId !== jumpThreadId || !state.threadDetail)) {
    openThreadDetail(jumpThreadId);
    return;
  }
  render();
  if (state.activeTab.startsWith("dash:") && state.activeKey) {
    const did = state.activeTab.slice(5);
    const cached = state.dashboardsById[getDashCacheKey(state.activeKey, did)];
    const meta = (snap.activeProject?.dashboards || []).find((d) => d.id === did);
    if (!cached || !meta || cached.version !== meta.version || cached.updatedAt !== meta.updatedAt) {
      refreshDashboard(did, true);
    }
  }
}

async function refreshDashboard(dashId, silent = false) {
  const reqKey = state.activeKey;
  if (!reqKey || !dashId) return;
  const cacheKey = getDashCacheKey(reqKey, dashId);
  try {
    const res = await callTool("app_get_dashboard", {
      projectKey: reqKey,
      dashboardId: dashId
    });
    if (state.activeKey !== reqKey) return;
    if (res?.dashboard) {
      const prev = state.dashboardsById[cacheKey];
      state.dashboardsById[cacheKey] = res.dashboard;
      delete state.dashErrorsById[cacheKey];
      if (!state.activeDashSection && res.dashboard.sections?.[0]?.id) {
        state.activeDashSection = res.dashboard.sections[0].id;
      }
      if (!silent || prev?.version !== res.dashboard.version || prev?.updatedAt !== res.dashboard.updatedAt) {
        renderMain();
      }
    }
  } catch (e) {
    if (state.activeKey !== reqKey) return;
    state.dashErrorsById[cacheKey] = e.message || "加载看板失败";
    if (!silent) showToast(`⚠️ 加载看板失败：${e.message}`);
    renderMain();
  }
}

async function loadFolder(dirPath) {
  const reqKey = state.activeKey;
  if (!reqKey) return;
  state.browseError = "";
  try {
    const res = await callTool("app_browse_folder", {
      projectKey: reqKey,
      dirPath
    });
    if (state.activeKey !== reqKey) return;
    state.browseDir = res.dir;
    state.browseEntries = res.entries || [];
    renderMain();
  } catch (e) {
    if (state.activeKey !== reqKey) return;
    state.browseError = e.message;
    renderMain();
  }
}

// ============================================================================
// THREAD VIEWER, COMPOSER & USAGE LOADERS
// ============================================================================

function scrollThreadChatToBottom() {
  requestAnimationFrame(() => {
    const el = document.getElementById("thread-chat-body");
    if (el) el.scrollTop = el.scrollHeight;
  });
}

async function openThreadDetail(threadId) {
  if (!threadId || !state.activeKey) return;
  closeAllPopovers({ skipRender: true });
  state.activeView = "project";
  state.activeTab = "threads";
  state.activeThreadId = threadId;
  state.threadLoading = true;
  state.threadPendingBubble = null;
  state.acMode = null;
  state.acQuery = "";
  state.lastThreadSig = "";
  state.renamingThreadId = null;
  state.animHint = "drill-in";
  render();
  ensureComposerCompletions(state.activeKey);
  await refreshThreadDetail(threadId, { scrollToBottom: true });
}

function closeThreadDetail() {
  closeAllPopovers({ skipRender: true });
  state.activeThreadId = null;
  state.threadDetail = null;
  state.threadLoading = false;
  state.threadPendingBubble = null;
  state.acMode = null;
  state.acQuery = "";
  state.lastThreadSig = "";
  state.renamingThreadId = null;
  state.animHint = "drill-back";
  render();
}

async function ensureComposerCompletions(projectKey, force = false) {
  if (!projectKey) return;
  if (!force && state.composerCompletions?.projectKey === projectKey) return;
  try {
    const res = await callTool("app_get_composer_completions", { projectKey });
    if (state.activeKey !== projectKey) return;
    state.composerCompletions = {
      projectKey,
      mentions: res?.mentions || [],
      slashCommands: res?.slashCommands || []
    };
    if (state.acMode) renderThreadAcMenu();
  } catch {}
}

function getFilteredAcItems() {
  const comp = state.composerCompletions;
  if (!comp || !state.acMode) return [];
  const q = state.acQuery.trim().toLowerCase();
  if (state.acMode === "@") {
    const base = state.acDirOnly
      ? (comp.mentions || []).filter((m) => m.kind === "dir")
      : (comp.mentions || []);
    return base
      .filter((m) => !q || (m.label || "").toLowerCase().includes(q) || (m.rel || "").toLowerCase().includes(q))
      .slice(0, 14);
  }
  if (state.acMode === "/") {
    return (comp.slashCommands || [])
      .filter((c) => !q || (c.cmd || "").toLowerCase().includes(q) || (c.description || "").toLowerCase().includes(q) || (c.category || "").toLowerCase().includes(q))
      .slice(0, 14);
  }
  return [];
}

function renderThreadAttachBar() {
  const el = document.getElementById("tv-attach-bar");
  if (!el) return;
  const draft = getThreadDraft(state.activeThreadId);
  if (!draft.attachments.length && !state.uploadingAttach) {
    el.innerHTML = "";
    el.style.display = "none";
    return;
  }
  el.style.display = "flex";
  const chips = draft.attachments
    .map(
      (a, idx) => `
    <span class="tv-attach-chip" data-key="att-${idx}" title="${esc(a.path)}">
      ${ic(a.isDir ? "folder" : "paperclip", 12)}
      <span class="nm">${esc(a.label)}</span>
      <span class="tv-attach-rm" data-act="remove-thread-attach" data-idx="${idx}" title="移除">×</span>
    </span>`
    )
    .join("");
  const loadingChip = state.uploadingAttach
    ? `<span class="tv-attach-chip"><span class="thread-icon working" style="width:11px;height:11px;margin:0;"></span><span>正在处理附件…</span></span>`
    : "";
  morphHtml(el, chips + loadingChip);
}

function renderThreadAcMenu() {
  const rootEl = document.getElementById("tv-ac-root");
  if (!rootEl) return;
  if (!state.acMode) {
    rootEl.innerHTML = "";
    return;
  }
  const items = getFilteredAcItems();
  if (state.acIndex >= items.length) state.acIndex = 0;
  if (items.length === 0) {
    const emptyHint =
      state.acMode === "@"
        ? state.acDirOnly
          ? "项目文件夹"
          : "文件夹 / 文件 / 规则 / 记忆 / 讨论串 / MCP"
        : "快捷指令或技能";
    morphHtml(
      rootEl,
      `<div class="tv-ac-menu"><div class="tiny" style="padding:8px 10px;">没有匹配的${emptyHint}</div></div>`
    );
    return;
  }
  morphHtml(
    rootEl,
    `<div class="tv-ac-menu" role="listbox">
      ${items
        .map((it, idx) => {
          const iconName =
            state.acMode === "@"
              ? it.kind === "memory"
                ? "brain"
                : it.kind === "rule"
                  ? "book"
                  : it.kind === "mcp"
                    ? "plug"
                    : it.kind === "thread"
                      ? "message"
                      : it.kind === "dir"
                        ? "folder"
                        : it.pinned
                          ? "star"
                          : "fileText"
              : it.kind === "native_only"
                ? "lock"
                : it.kind === "skill"
                  ? "sparkles"
                  : "bolt";
          const tagHtml =
            state.acMode === "@"
              ? it.kind === "dir"
                ? `<span class="badge soft-blue">文件夹</span>`
                : it.kind === "rule"
                  ? `<span class="badge soft-gray">规则</span>`
                  : it.kind === "mcp"
                    ? `<span class="badge soft-gray">MCP</span>`
                    : it.kind === "memory"
                      ? `<span class="badge soft-gray">记忆</span>`
                      : it.kind === "thread"
                        ? `<span class="badge soft-gray">讨论串</span>`
                        : ""
              : it.kind === "native_only"
                ? `<span class="badge soft-amber">原生专属</span>`
                : it.kind === "mode"
                  ? `<span class="badge ${it.cmd === "/goal" ? "soft-purple" : it.cmd === "/swarm" ? "soft-amber" : it.cmd === "/workflow" ? "soft-teal" : "soft-blue"}">执行模式</span>`
                  : it.category
                    ? `<span class="badge soft-gray">${esc(it.category)}</span>`
                    : "";
          return `
          <button class="tv-ac-item ${idx === state.acIndex ? "active" : ""}" data-key="ac-${idx}" data-act="pick-ac-item" data-idx="${idx}" role="option" aria-selected="${idx === state.acIndex ? "true" : "false"}">
            <div class="tv-ac-main">
              ${ic(iconName, 13)}
              <span class="tv-ac-label">${esc(it.label)}</span>
              <span class="tv-ac-sub">${esc(state.acMode === "@" ? it.rel : it.description)}</span>
            </div>
            ${tagHtml}
          </button>`;
        })
        .join("")}
    </div>`
  );
}

function updateAcActiveIndexOnly() {
  const menu = document.querySelector("#tv-ac-root .tv-ac-menu");
  if (!menu) return;
  const btns = menu.querySelectorAll(".tv-ac-item");
  btns.forEach((btn, i) => {
    const isAct = i === state.acIndex;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-selected", isAct ? "true" : "false");
    if (isAct) btn.scrollIntoView({ block: "nearest" });
  });
}

function detectComposerTrigger(textarea) {
  if (!textarea) return;
  const val = textarea.value;
  const pos = textarea.selectionStart ?? val.length;
  const before = val.slice(0, pos);
  const m = before.match(/(^|[\s\n])([@/])([^\s\n]{0,40})$/);
  if (m) {
    if (m[2] !== "@") state.acDirOnly = false;
    state.acMode = m[2];
    state.acQuery = m[3] || "";
    state.acAnchorIdx = pos - m[3].length - 1;
    state.acIndex = 0;
    ensureComposerCompletions(state.activeKey);
    renderThreadAcMenu();
  } else if (state.acMode) {
    state.acMode = null;
    state.acDirOnly = false;
    state.acQuery = "";
    state.acAnchorIdx = -1;
    renderThreadAcMenu();
  }
}

function autoGrowTextarea(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(140, Math.max(36, el.scrollHeight))}px`;
}

function applyAcItem(idx) {
  const items = getFilteredAcItems();
  const item = items[idx];
  const inp = document.getElementById("thread-followup-input");
  if (!item || !inp) return;
  const draft = getThreadDraft(state.activeThreadId);

  if (state.acMode === "/" && item.kind === "native_only") {
    state.acMode = null;
    state.acDirOnly = false;
    renderThreadAcMenu();
    showToast(`${item.cmd} 为 Antigravity 原生聊天框专属指令，请切到原生对话输入`);
    return;
  }

  const val = inp.value;
  const pos = inp.selectionStart ?? val.length;
  const start = state.acAnchorIdx >= 0 ? state.acAnchorIdx : pos;
  let insertText = "";

  if (state.acMode === "@") {
    if (item.kind === "thread" && item.conversationId) {
      insertText = `[${item.label}](conversation://${item.conversationId}) `;
    } else if (item.kind === "mcp") {
      insertText = `@mcp:${item.label} `;
    } else {
      insertText = `@${item.label} `;
      if (item.path && !draft.attachments.some((a) => a.path === item.path)) {
        if (draft.attachments.length >= MAX_ATTACHMENTS) {
          showToast(`⚠️ 最多附带 ${MAX_ATTACHMENTS} 个附件`);
        } else {
          draft.attachments.push({
            label: item.label,
            path: item.path,
            isDir: item.kind === "dir"
          });
          renderThreadAttachBar();
        }
      }
    }
  } else {
    insertText = `${item.template} `;
  }

  const nextVal = val.slice(0, start) + insertText + val.slice(pos);
  inp.value = nextVal;
  draft.text = nextVal;
  const nextPos = start + insertText.length;
  inp.focus();
  inp.setSelectionRange(nextPos, nextPos);
  autoGrowTextarea(inp);
  state.acMode = null;
  state.acDirOnly = false;
  state.acQuery = "";
  state.acAnchorIdx = -1;
  renderThreadAcMenu();
}

async function stageBrowserFiles(fileList) {
  const targetTid = state.activeThreadId;
  const targetKey = state.activeKey;
  if (!fileList || !fileList.length || !targetKey || !targetTid) return;
  const draft = getThreadDraft(targetTid);
  const remaining = MAX_ATTACHMENTS - draft.attachments.length;
  if (remaining <= 0) {
    showToast(`⚠️ 最多附带 ${MAX_ATTACHMENTS} 个附件`);
    return;
  }
  const files = Array.from(fileList);
  const batch = files.slice(0, Math.min(5, remaining));
  if (files.length > batch.length) {
    showToast(`单次最多添加 ${batch.length} 个附件，其余已跳过`);
  }
  state.uploadingAttach = true;
  renderThreadAttachBar();
  let addedCount = 0;
  try {
    for (const file of batch) {
      if (file.size > 8 * 1024 * 1024) {
        showToast(`⚠️ 「${file.name}」超过 8MB 限制，已跳过`);
        continue;
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ""));
        fr.onerror = () => reject(new Error("读取文件失败"));
        fr.readAsDataURL(file);
      });
      const res = await callTool("app_stage_thread_attachment", {
        projectKey: targetKey,
        filename: file.name || `image-${Date.now()}.png`,
        base64Data: dataUrl
      });
      if (res?.attachment?.path && !draft.attachments.some((a) => a.path === res.attachment.path)) {
        draft.attachments.push({
          label: res.attachment.filename,
          path: res.attachment.path,
          bytes: res.attachment.bytes
        });
        addedCount++;
      }
    }
    if (addedCount > 0) {
      showToast(`已添加 ${addedCount} 个附件（发送时自动传给讨论串）`);
    }
  } catch (e) {
    showToast(`⚠️ 附件添加失败：${e.message}`);
  } finally {
    state.uploadingAttach = false;
    if (state.activeThreadId === targetTid) renderThreadAttachBar();
  }
}

async function refreshProjectUsage({ refresh = false } = {}) {
  const reqKey = state.activeKey;
  if (!reqKey) return;
  state.usageLoading = true;
  if (state.showUsagePopover) renderPopoversAndHeader();
  if (state.activeTab === "memory" && state.settingsSubTab === "usage") renderMain();
  try {
    const res = await callTool("app_get_project_usage", {
      projectKey: reqKey,
      refresh: refresh || undefined
    });
    if (state.activeKey !== reqKey) return;
    if (res?.usage) {
      state.usageDetail = res.usage;
    }
  } catch (e) {
    showToast(`⚠️ 加载项目用量失败：${e.message}`);
  } finally {
    state.usageLoading = false;
    if (state.showUsagePopover) renderPopoversAndHeader();
    if (state.activeTab === "memory" && state.settingsSubTab === "usage") renderMain();
    renderInspector();
  }
}

async function refreshThreadDetail(threadId, { fromPoll = false, scrollToBottom = false } = {}) {
  const reqKey = state.activeKey;
  if (!threadId || !reqKey) return;
  if (fromPoll && (state.threadInFlight || activeWriteToolCalls > 0 || state.busyThreadIds.has(threadId) || activeToolCalls >= 2)) {
    return;
  }
  state.threadInFlight = true;
  try {
    const reqArgs = { projectKey: reqKey, threadId };
    if (fromPoll && state.threadDetail?.thread?.id === threadId && state.threadDetail?.transcript?.signature) {
      reqArgs.lastSignature = state.threadDetail.transcript.signature;
    }
    const res = await callTool(
      "app_get_thread_transcript",
      reqArgs,
      { priority: fromPoll ? "low" : "normal", isWrite: false }
    );
    if (state.activeThreadId !== threadId || state.activeKey !== reqKey) return;

    const mergedRes =
      res?.unchanged && state.threadDetail?.thread?.id === threadId
        ? {
            ...state.threadDetail,
            thread: res.thread || state.threadDetail.thread,
            liveRunState: res.liveRunState ?? state.threadDetail.liveRunState
          }
        : res;

    const nextSig = [
      mergedRes?.transcript?.signature || "",
      mergedRes?.thread?.status || "",
      mergedRes?.thread?.title || "",
      mergedRes?.liveRunState || "",
      mergedRes?.thread?.updatedAt || ""
    ].join("|");

    // Clear optimistic pending bubble once real transcript advances
    if (
      state.threadPendingBubble &&
      mergedRes?.transcript?.signature &&
      mergedRes.transcript.signature !== state.threadPendingBubble.baseSig
    ) {
      state.threadPendingBubble = null;
    }

    const changed = nextSig !== state.lastThreadSig;
    state.threadDetail = mergedRes;
    state.threadLoading = false;
    state.lastThreadSig = nextSig;

    if (mergedRes?.thread) patchThreadInLocalSnapshot(mergedRes.thread);
    if (fromPoll && !changed) return;

    // Targeted keyed morph of chat items + header meta — NEVER touches textarea/IME!
    const chatInner = document.getElementById("thread-chat-inner");
    const chatBody = document.getElementById("thread-chat-body");
    if (chatInner && chatBody) {
      const wasNearBottom = scrollToBottom || chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight < 100;
      const proj = state.snapshot?.activeProject;
      if (!res?.unchanged) {
        morphHtml(chatInner, renderThreadChatItems(mergedRes, proj));
      }
      const metaSlot = document.getElementById("tv-meta-slot");
      if (metaSlot) morphHtml(metaSlot, renderThreadMetaStripInner(mergedRes, proj));
      const crumbTitle = document.getElementById("tv-crumb-title");
      if (crumbTitle && !state.renamingThreadId && mergedRes?.thread?.title) {
        crumbTitle.textContent = mergedRes.thread.title;
      }
      if (wasNearBottom) {
        chatBody.scrollTop = chatBody.scrollHeight;
      }
      return;
    }

    renderMain();
    if (scrollToBottom) scrollThreadChatToBottom();
  } catch (e) {
    state.threadLoading = false;
    if (!fromPoll) {
      showToast(`⚠️ 加载讨论串对话失败：${e.message}`);
      renderMain();
    }
  } finally {
    state.threadInFlight = false;
  }
}

// ============================================================================
// UI SUB-COMPONENTS (Model Picker, Skeletons, Usage Breakdown, Instructions Well)
// ============================================================================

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
        <option value="__custom__" ${selectedOpt === "__custom__" ? "selected" : ""}>自定义模型 ID…</option>
      </select>
      <input
        type="text"
        id="${customInputId}"
        value="${esc(isKnown ? "" : val)}"
        placeholder="输入精确模型 ID，例如 gemini-4-neon-xhigh"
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

function renderThreadSkeleton(count = 4) {
  return Array.from({ length: count })
    .map(
      (_, i) => `
    <div class="skel-row" data-key="skel-${i}">
      <div class="skel" style="width:16px;height:16px;border-radius:50%;flex-shrink:0;"></div>
      <div style="flex:1;display:flex;flex-direction:column;gap:6px;">
        <div class="skel" style="height:13px;width:${56 + (i * 11) % 30}%;"></div>
        <div class="skel" style="height:11px;width:${72 - (i * 9) % 25}%;"></div>
      </div>
      <div class="skel" style="width:36px;height:11px;"></div>
    </div>`
    )
    .join("");
}

function renderBootSkeleton() {
  if (state.bootError) {
    return `
      <div class="shell" style="align-items:center;justify-content:center;">
        <div class="empty-state">
          <div class="empty-state-icon">${ic("alertTriangle", 20)}</div>
          <h3>无法连接 Project Hub</h3>
          <p>${esc(state.bootError)}</p>
          <button class="primary pill" data-act="manual-refresh">${ic("refresh", 13)} 重新连接</button>
        </div>
      </div>`;
  }
  return `
    <div class="shell">
      <aside class="rail">
        <div class="skel" style="height:24px;width:110px;margin:4px 6px 10px;"></div>
        <div class="skel" style="height:30px;margin:2px 4px;"></div>
        <div class="skel" style="height:30px;margin:2px 4px;"></div>
        <div class="skel" style="height:30px;margin:2px 4px;"></div>
      </aside>
      <div class="main">
        <div class="proj-banner">
          <div style="display:flex;align-items:center;gap:8px;">
            <div class="skel" style="width:28px;height:28px;border-radius:8px;"></div>
            <div class="skel" style="width:140px;height:16px;"></div>
          </div>
          <div class="skel" style="width:90px;height:24px;border-radius:99px;"></div>
        </div>
        <div class="tabbar">
          <div style="display:flex;gap:8px;">
            <div class="skel" style="width:64px;height:24px;"></div>
            <div class="skel" style="width:54px;height:24px;"></div>
            <div class="skel" style="width:72px;height:24px;"></div>
          </div>
        </div>
        <div class="view-body">
          <div class="view-inner">
            <div class="skel" style="height:34px;border-radius:9px;margin-bottom:16px;"></div>
            ${renderThreadSkeleton(5)}
          </div>
        </div>
      </div>
    </div>`;
}

function renderInstructionsWell(instr, { compact = false } = {}) {
  const content = (instr?.content || "").trim();
  const chars = instr?.chars || content.length;
  const limit = instr?.limitChars || 16000;
  return `
    <div class="instr-well" data-act="jump-instructions" title="点击编辑项目指令 (instructions.md)">
      <div class="instr-sheet ${compact ? "compact" : ""}">
        <div class="instr-sheet-head">
          <span class="instr-sheet-title">指令</span>
          <span class="tiny tabular">${chars.toLocaleString()} / ${limit.toLocaleString()}</span>
        </div>
        <div class="instr-sheet-body">${esc(content.slice(0, compact ? 180 : 320) || "尚未编写项目指令。点击设置类似 CLAUDE.md 的全局规则，每个讨论串将自动遵循。")}</div>
      </div>
    </div>`;
}

function renderStackedTokenBar(totals) {
  const inT = Number(totals?.inputTokens || 0);
  const outT = Number(totals?.outputTokens || 0);
  const cwT = Number(totals?.cacheWriteTokens || 0);
  const crT = Number(totals?.cacheReadTokens || 0);
  const sum = Math.max(1, inT + outT + cwT + crT);
  const segs = [];
  if (inT > 0) segs.push(`<div class="stacked-seg in" style="width:${((inT / sum) * 100).toFixed(2)}%;" title="输入 ${formatCompactTokens(inT)}"></div>`);
  if (outT > 0) segs.push(`<div class="stacked-seg out" style="width:${((outT / sum) * 100).toFixed(2)}%;" title="输出 ${formatCompactTokens(outT)}"></div>`);
  if (cwT > 0) segs.push(`<div class="stacked-seg cw" style="width:${((cwT / sum) * 100).toFixed(2)}%;" title="缓存写入 ${formatCompactTokens(cwT)}"></div>`);
  if (crT > 0) segs.push(`<div class="stacked-seg cr" style="width:${((crT / sum) * 100).toFixed(2)}%;" title="缓存读取 ${formatCompactTokens(crT)}"></div>`);

  return `
    <div class="stacked-bar">${segs.join("")}</div>
    <div class="tok-legend tabular">
      <span class="tok-legend-item"><span class="tok-dot in"></span>输入 ${esc(formatCompactTokens(inT))}</span>
      <span class="tok-legend-item"><span class="tok-dot out"></span>输出 ${esc(formatCompactTokens(outT))}</span>
      ${cwT > 0 ? `<span class="tok-legend-item"><span class="tok-dot cw"></span>缓存写入 ${esc(formatCompactTokens(cwT))}</span>` : ""}
      <span class="tok-legend-item"><span class="tok-dot cr"></span>缓存读取 ${esc(formatCompactTokens(crT))}</span>
    </div>`;
}

// ============================================================================
// POPOVERS (Project Switcher, Icon Picker, Usage Popover, Tab Menu)
// ============================================================================

function renderProjectSwitcherPopover() {
  const projects = state.snapshot?.projects || [];
  return `
    <div class="popover proj-switcher-menu" id="proj-switcher-popover" role="menu">
      <div class="tiny" style="padding:4px 8px;font-weight:500;">切换项目</div>
      ${
        projects.length === 0
          ? `<div class="tiny" style="padding:8px;">暂无项目</div>`
          : projects
              .map(
                (p) => `
              <button class="menu-item ${p.key === state.activeKey ? "active" : ""}" data-key="ps-${esc(p.key)}" data-act="select-proj" data-projkey="${esc(p.key)}">
                <span class="menu-item-left">
                  <span class="proj-tile sm" style="--tile-color:${sanitizeColor(p.color)}">${renderProjectIconGlyph(p.icon, 12)}</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.name)}</span>
                </span>
                ${
                  p.waitingCount > 0
                    ? `<span class="badge amber">${p.waitingCount}</span>`
                    : p.key === state.activeKey
                      ? ic("check", 13)
                      : ""
                }
              </button>`
              )
              .join("")
      }
      <div class="menu-sep"></div>
      <button class="menu-item" data-act="open-directory">
        <span class="menu-item-left">${ic("grid", 13)}<span>所有项目目录</span></span>
      </button>
      <button class="menu-item" data-act="toggle-new-proj">
        <span class="menu-item-left">${ic("plus", 13)}<span>新建 / 接入项目</span></span>
      </button>
    </div>`;
}

function renderIconPickerPopover(cfg) {
  const curIcon = cfg?.icon && cfg.icon !== "folder" ? cfg.icon : "svg:folder";
  const curColor = sanitizeColor(cfg?.color);
  return `
    <div class="popover icon-popover" id="icon-picker-popover">
      <div class="tiny" style="font-weight:600;color:var(--fg-2);">项目配色</div>
      <div class="swatch-row">
        ${PROJECT_COLORS.map(
          (c) => `
          <button
            class="swatch-btn ${curColor.toLowerCase() === c.value.toLowerCase() ? "active" : ""}"
            style="background:${c.value};"
            data-act="pick-proj-color"
            data-color="${c.value}"
            title="${esc(c.label)}"
            aria-label="${esc(c.label)}"
          ></button>`
        ).join("")}
      </div>
      <div class="tiny" style="font-weight:600;color:var(--fg-2);">图标</div>
      <div class="icon-grid">
        ${PROJECT_SVG_ICONS.map(
          (x) => `
          <button
            class="icon-opt ${curIcon === x.key ? "active" : ""}"
            data-act="pick-proj-icon"
            data-icon="${esc(x.key)}"
            title="${esc(x.label)}"
            aria-label="${esc(x.label)}"
          >${renderProjectIconGlyph(x.key, 15)}</button>`
        ).join("")}
      </div>
      <div class="tiny" style="font-weight:600;color:var(--fg-2);">Emoji</div>
      <div class="icon-grid">
        ${PROJECT_EMOJIS.map(
          (em) => `
          <button
            class="icon-opt ${curIcon === em ? "active" : ""}"
            data-act="pick-proj-icon"
            data-icon="${esc(em)}"
            title="${esc(em)}"
          >${esc(em)}</button>`
        ).join("")}
      </div>
      <div style="display:flex;gap:5px;margin-top:2px;">
        <input type="text" id="custom-emoji-input" maxlength="8" placeholder="自定义 Emoji…" style="flex:1;padding:4px 8px;font-size:12px;" />
        <button class="xs primary" data-act="apply-custom-emoji">使用</button>
      </div>
    </div>`;
}

function renderUsagePopover(proj) {
  const u = state.usageDetail?.projectKey === proj.config.key ? state.usageDetail : null;
  if (state.usageLoading && !u) {
    return `
      <div class="popover usage-popover" id="usage-popover">
        <div class="skel" style="height:18px;width:120px;"></div>
        <div class="skel" style="height:36px;"></div>
        <div class="skel" style="height:8px;border-radius:99px;"></div>
        ${renderThreadSkeleton(3)}
      </div>`;
  }
  const totals = u?.totals || {
    totalTokens: proj.usagePreview?.totalTokens || 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    subagentCount: proj.usagePreview?.subagentCount || 0,
    hasUnpricedTokens: proj.usagePreview?.hasUnpricedTokens || false,
    displayCost: proj.usagePreview?.displayCost ?? null
  };
  const hasCost = Boolean(u?.usageMonitorInstalled && totals.displayCost !== null);
  const sym = u?.currencySymbol || proj.usagePreview?.currencySymbol || "$";
  const items = u?.items || [];
  const subCount = Number(totals.subagentCount || 0);

  return `
    <div class="popover usage-popover" id="usage-popover">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="font-weight:600;font-size:13px;">项目用量明细</span>
        <div style="display:flex;align-items:center;gap:2px;">
          <button class="xs ghost" data-act="open-usage-tab" title="在设置中查看完整统计">完整统计</button>
          <button class="icon-btn sm" data-act="refresh-usage" title="重新统计" aria-label="重新统计">${ic("refresh", 13)}</button>
        </div>
      </div>

      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;">
        <div>
          <div class="tiny">累计 Token${subCount > 0 ? ` · 含 ${subCount} 子代理` : ""}</div>
          <div class="usage-kpi-num">${esc(formatCompactTokens(totals.totalTokens))}</div>
        </div>
        ${
          hasCost
            ? `<div style="text-align:right;">
                <div class="tiny">等效价格</div>
                <div class="usage-kpi-num cost">${esc(formatCurrency(totals.displayCost, sym))}${totals.hasUnpricedTokens ? "+" : ""}</div>
              </div>`
            : ""
        }
      </div>

      ${renderStackedTokenBar(totals)}

      ${
        totals.hasUnpricedTokens
          ? `<div class="tiny" style="color:var(--amber);">含 ${esc(formatCompactTokens(totals.unpricedTokens))} 未记录模型 ID 的历史步（未计入金额）</div>`
          : ""
      }

      <div style="display:flex;align-items:center;justify-content:space-between;padding-top:4px;border-top:1px solid var(--bd);">
        <span class="tiny" style="font-weight:500;color:var(--fg-2);">消耗最高的讨论串</span>
        <span class="tiny">占比</span>
      </div>

      ${
        items.length === 0
          ? `<div class="tiny" style="text-align:center;padding:8px 0;">暂无已记录的 Token 用量</div>`
          : `<div style="display:flex;flex-direction:column;gap:2px;">
              ${items
                .slice(0, 8)
                .map((it) => {
                  const rowSub = Number(it.subagentCount || 0);
                  const rowCostHtml =
                    hasCost && it.displayCost !== null
                      ? it.hasUnpricedTokens && Number(it.displayCost) === 0
                        ? `<span style="color:var(--amber);font-size:11px;">未计费</span>`
                        : `<strong style="color:var(--accent-fg);">${esc(formatCurrency(it.displayCost, sym))}${it.hasUnpricedTokens ? "+" : ""}</strong>`
                      : "";
                  return `
                <div class="usage-row" ${it.threadId ? `data-act="open-thread" data-tid="${esc(it.threadId)}" title="点击查看讨论串"` : `title="项目协调者主对话"`}>
                  <div class="usage-row-top">
                    <span class="usage-row-title">${it.role === "coordinator" ? `${ic("sparkles", 11)} ` : ""}${esc(it.title)}${rowSub > 0 ? ` <span class="tiny">(+${rowSub})</span>` : ""}</span>
                    <span class="usage-row-nums tabular">
                      <span>${esc(formatCompactTokens(it.totalTokens))} · ${it.sharePct}%</span>
                      ${rowCostHtml}
                    </span>
                  </div>
                  <div class="usage-bar-track">
                    <div class="usage-bar-fill" style="width:${Math.max(it.totalTokens > 0 ? 3 : 0, Math.min(100, it.sharePct))}%;"></div>
                  </div>
                </div>`;
                })
                .join("")}
            </div>`
      }
    </div>`;
}

// ============================================================================
// SHELL REGIONS (Sidebar, Unified Header Banner, Alerts, Tabbar, Inspector)
// ============================================================================

function renderSidebarInner() {
  const snap = state.snapshot;
  const projects = snap?.projects || [];
  const curVer = snap?.pluginUpdate?.currentVersion || snap?.version || UI_VERSION;
  return `
    <div class="rail-header">
      <div class="rail-brand" title="${snap?.daemon?.alive ? "Project Hub · 后台服务在线" : "Project Hub · 后台服务离线"}">
        <svg class="brand-mark" width="18" height="18" viewBox="0 0 128 128" fill="none" aria-hidden="true">
          <rect x="8" y="8" width="112" height="112" rx="28" fill="#18181B"/>
          <rect x="9" y="9" width="110" height="110" rx="27" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/>
          <rect x="30" y="30" width="29" height="29" rx="8.5" fill="#3B82F6"/>
          <rect x="69" y="30" width="29" height="29" rx="8.5" fill="#F8FAFC"/>
          <rect x="30" y="69" width="29" height="29" rx="8.5" fill="#F8FAFC"/>
          <rect x="69" y="69" width="29" height="29" rx="8.5" fill="#F8FAFC" fill-opacity="0.34"/>
        </svg>
        <span>Project Hub</span>
      </div>
      <div style="display:flex;align-items:center;gap:2px;">
        <button class="icon-btn sm" data-act="toggle-new-proj" title="新建或接入项目" aria-label="新建或接入项目">${ic("plus", 14)}</button>
      </div>
    </div>

    <div class="rail-nav-group">
      <button class="rail-nav-btn ${state.activeView === "directory" ? "active" : ""}" data-act="open-directory">
        ${ic("grid", 14)}
        <span>所有项目</span>
        <span class="tiny tabular" style="margin-left:auto;">${projects.length}</span>
      </button>
    </div>

    <div class="rail-section-label">
      <span>工作区项目</span>
    </div>

    <div class="rail-list">
      ${
        projects.length === 0
          ? `<div class="tiny" style="padding:10px 8px;line-height:1.5;">暂无项目，点击上方 ＋ 接入本地目录。</div>`
          : projects
              .map(
                (p) => `
              <button
                class="rail-item ${state.activeView === "project" && p.key === state.activeKey ? "active" : ""}"
                data-key="rail-${esc(p.key)}"
                data-act="select-proj"
                data-projkey="${esc(p.key)}"
                title="${esc(p.name)} — ${esc(p.defaultDir)}"
              >
                <span class="rail-item-name">
                  <span class="proj-tile sm" style="--tile-color:${sanitizeColor(p.color)}">${renderProjectIconGlyph(p.icon, 13)}</span>
                  <span class="rail-item-title">${esc(p.name)}</span>
                </span>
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

    <div class="rail-footer">
      <span class="rail-daemon" title="${snap?.daemon?.alive ? "后台守护进程在线" : "守护进程离线"}">
        <span class="dot ${snap?.daemon?.alive ? "green" : "gray"}"></span>
        <span>${snap?.daemon?.alive ? "在线" : "离线"}</span>
      </span>
      <button class="xs ghost tabular" data-act="open-update-card" title="检查插件版本与热更新" style="padding:2px 6px;font-size:11px;">
        ${snap?.pluginUpdate?.hasUpdate ? `${ic("download", 11)} v${esc(snap.pluginUpdate.latestVersion)}` : `v${esc(curVer)}`}
      </button>
    </div>
  `;
}

function renderBannerInner() {
  const snap = state.snapshot;
  const proj = snap?.activeProject;
  const activeCfg = proj?.config;
  const color = sanitizeColor(activeCfg?.color);
  const statusCls = !activeCfg ? "unbound" : activeCfg.paused ? "paused" : activeCfg.coordinatorConversationId ? "bound" : "unbound";
  const statusTitle = !activeCfg
    ? "未选择项目"
    : activeCfg.paused
      ? `项目已暂停 · ${activeCfg.defaultDir}`
      : activeCfg.coordinatorConversationId
        ? `协调者已绑定 · ${activeCfg.defaultDir}`
        : `未绑定协调者 · ${activeCfg.defaultDir}`;

  const up = proj?.usagePreview;
  const usageShort = up && up.totalTokens > 0 ? formatCompactTokens(up.totalTokens) : "用量";
  const usageCost = up && up.usageMonitorInstalled && up.displayCost !== null ? ` · ${formatCurrency(up.displayCost, up.currencySymbol)}` : "";
  const showInspectorBtn = Boolean(proj && state.activeView === "project" && state.activeTab === "threads");
  const isDockedInspector = canDockInspector();
  const isInspectorOpen = Boolean(showInspectorBtn && (isDockedInspector ? !state.inspectorCollapsed : state.inspectorDrawerOpen));
  const inUsageTab = Boolean(
    proj && state.activeView === "project" && state.activeTab === "memory" && state.settingsSubTab === "usage"
  );
  // Only hide top usage pill when Inspector is permanently docked side-by-side AND open
  const hideUsageWhenWideInspector = Boolean(showInspectorBtn && isDockedInspector && !state.inspectorCollapsed);

  return `
    <div class="proj-banner-left">
      <button
        class="icon-btn rail-toggle-btn"
        id="btn-toggle-rail"
        data-act="toggle-rail"
        title="${state.railCollapsed ? "展开项目栏" : "收起项目栏"}"
        aria-label="${state.railCollapsed ? "展开项目栏" : "收起项目栏"}"
      >${ic("sidebar", 15)}</button>

      ${
        activeCfg && state.activeView === "project"
          ? `<div class="proj-avatar-wrap">
              <button
                class="proj-tile md proj-tile-btn"
                style="--tile-color:${color}"
                data-act="toggle-icon-picker"
                title="更换项目图标与配色"
                aria-label="更换项目图标与配色"
              >${renderProjectIconGlyph(activeCfg.icon, 16)}</button>
              ${state.showIconPicker ? renderIconPickerPopover(activeCfg) : ""}
            </div>`
          : ""
      }

      <div class="proj-switcher-wrap">
        <button
          class="proj-name-btn"
          data-act="toggle-proj-switcher"
          title="${esc(statusTitle)}"
          aria-expanded="${state.showProjSwitcher ? "true" : "false"}"
        >
          <span class="proj-name-text">${esc(state.activeView === "directory" ? "所有项目" : activeCfg ? activeCfg.name : "Project Hub")}</span>
          <span class="proj-switcher-caret ${state.railCollapsed ? "show" : ""}">${ic("chevronDown", 13)}</span>
        </button>
        ${activeCfg && state.activeView === "project" ? `<span class="proj-status-dot ${statusCls}" title="${esc(statusTitle)}"></span>` : ""}
        ${state.showProjSwitcher ? renderProjectSwitcherPopover() : ""}
      </div>
    </div>

    <div class="proj-banner-right">
      ${
        proj && state.activeView === "project" && !inUsageTab
          ? `<div class="usage-pill-wrap ${hideUsageWhenWideInspector ? "hide-when-wide-inspector" : ""}" data-key="banner-usage-pill">
              <button class="usage-pill-btn" data-act="toggle-usage-popover" title="查看项目与讨论串 Token / 成本消耗" aria-expanded="${state.showUsagePopover ? "true" : "false"}">
                ${ic("barChart", 12)}
                <span>${esc(usageShort)}<span class="usage-pill-cost">${esc(usageCost)}</span></span>
              </button>
              ${state.showUsagePopover ? renderUsagePopover(proj) : ""}
            </div>`
          : ""
      }
      ${
        snap?.pluginUpdate?.hasUpdate
          ? `<button class="xs soft-btn narrow-only-btn" data-key="banner-update-btn" data-act="open-update-card" title="发现新版本 v${esc(snap.pluginUpdate.latestVersion)}">${ic("download", 12)}</button>`
          : ""
      }
      ${
        showInspectorBtn
          ? `<button class="icon-btn inspector-toggle-btn ${isInspectorOpen ? "active" : ""}" data-key="banner-inspector-btn" data-act="toggle-inspector" title="${isInspectorOpen ? "收起右侧知识面板" : "展开右侧知识面板"}" aria-label="切换右侧知识面板" aria-expanded="${isInspectorOpen ? "true" : "false"}">${ic("panelRight", 15)}</button>`
          : ""
      }
      ${
        proj && state.activeView === "project"
          ? `<button class="icon-btn ${state.activeTab === "memory" ? "active" : ""}" data-key="banner-settings-btn" data-act="open-settings-gear" title="项目记忆与设置" aria-label="项目记忆与设置">${ic("settings", 15)}</button>`
          : ""
      }
      <button class="icon-btn ${state.showGuide ? "active" : ""}" data-key="banner-guide-btn" data-act="open-guide" title="快速上手与特色指南" aria-label="快速上手与特色指南">${ic("helpCircle", 15)}</button>
      <button class="icon-btn narrow-only-btn" data-key="banner-new-proj-btn" data-act="toggle-new-proj" title="新建或接入项目" aria-label="新建或接入项目">${ic("plus", 15)}</button>
    </div>
  `;
}

function renderAlertsInner() {
  const snap = state.snapshot;
  const serverVersion = snap?.version || "";
  const hasServerMismatch = Boolean(serverVersion && compareUiSemver(UI_VERSION, serverVersion) > 0);
  if (state.postUpdateReloadPending) {
    const verTxt = state.postUpdateTargetVersion ? ` <strong>v${esc(state.postUpdateTargetVersion)}</strong>` : "";
    if (state.postUpdateReloadReady) {
      return `
      <div class="reload-banner">
        <span>${ic("checkCircle", 14)} 更新与 MCP 热重载已完成，现在关闭并重新打开一次 Project Hub 面板即可使用${verTxt || "新版本"}。</span>
      </div>`;
    }
    return `
      <div class="mismatch-banner">
        <span>${ic("clock", 14)} 正在后台热重载 MCP 服务端与守护进程（约 2 秒），请稍候提示就绪后再重开面板…</span>
      </div>`;
  }
  if (hasServerMismatch) {
    return `
      <div class="mismatch-banner">
        <span>${ic("alertTriangle", 14)} 前端界面已升级至 <strong>v${esc(UI_VERSION)}</strong>，但内存中的 MCP 服务端仍为 <code>v${esc(serverVersion)}</code>。</span>
        <button class="xs primary" data-act="reload-mcp" ${state.reloadingMcp ? "disabled" : ""}>${state.reloadingMcp ? "重载中…" : "立即热重载 MCP"}</button>
      </div>`;
  }
  return "";
}

function renderTabbarInner() {
  const snap = state.snapshot;
  const proj = snap?.activeProject;
  if (!proj || state.activeView === "directory") return "";

  const waitingCount = (proj.threads || []).filter((t) => t.status === "waiting_on_you" || t.status === "error").length;
  const pinnedDashboards = (proj.dashboards || []).filter((d) => d.pinned);
  const closedDashboards = (proj.dashboards || []).filter((d) => !d.pinned);

  return `
    <div class="tabs" role="tablist">
      <button class="tab-btn ${state.activeTab === "threads" ? "active" : ""}" data-act="switch-tab" data-tab="threads" role="tab" aria-selected="${state.activeTab === "threads"}">
        <span>讨论串</span>
        ${waitingCount > 0 ? `<span class="badge blue">${waitingCount}</span>` : ""}
      </button>
      <button class="tab-btn ${state.activeTab === "context" ? "active" : ""}" data-act="switch-tab" data-tab="context" role="tab" aria-selected="${state.activeTab === "context"}">
        <span>上下文</span>
      </button>
      <button class="tab-btn ${state.activeTab === "memory" ? "active" : ""}" data-act="switch-tab" data-tab="memory" role="tab" aria-selected="${state.activeTab === "memory"}">
        <span>记忆与设置</span>
      </button>
      ${pinnedDashboards
        .map(
          (d) => `
        <button class="tab-btn ${state.activeTab === `dash:${d.id}` ? "active" : ""}" data-key="tab-dash-${esc(d.id)}" data-act="switch-tab" data-tab="dash:${esc(d.id)}" role="tab" aria-selected="${state.activeTab === `dash:${d.id}`}">
          <span class="tab-dash-label">${esc(d.title)}</span>
          <span class="tab-close" data-act="close-dash-tab" data-did="${esc(d.id)}" title="关闭标签页（保留看板数据）">${ic("x", 11)}</span>
        </button>`
        )
        .join("")}
    </div>

    <div class="tab-actions">
      <div class="tab-plus-wrap">
        <button class="icon-btn sm" data-act="toggle-tab-menu" title="打开或新建实时看板" aria-label="打开或新建实时看板" aria-expanded="${state.showTabMenu ? "true" : "false"}">${ic("plus", 14)}</button>
        ${
          state.showTabMenu
            ? `<div class="popover tab-menu" id="tab-menu-popover" role="menu">
                ${
                  closedDashboards.length > 0
                    ? `<div class="tiny" style="padding:3px 9px;">已关闭的看板</div>` +
                      closedDashboards
                        .map(
                          (d) =>
                            `<button class="menu-item" data-act="open-dash" data-did="${esc(d.id)}"><span class="menu-item-left">${ic("layoutDash", 13)}<span>${esc(d.title)}</span></span><span class="tiny">打开</span></button>`
                        )
                        .join("") +
                      `<div class="menu-sep"></div>`
                    : ""
                }
                <button class="menu-item" data-act="create-dash"><span class="menu-item-left">${ic("plus", 13)}<span>新建实时总览看板</span></span></button>
              </div>`
            : ""
        }
      </div>
      <button class="icon-btn sm" data-act="manual-refresh" title="手动刷新" aria-label="手动刷新">${ic("refresh", 13)}</button>
    </div>
  `;
}

function renderInspectorInner() {
  const proj = state.snapshot?.activeProject;
  if (!proj || state.activeView !== "project" || state.activeTab !== "threads") return "";
  const instr = proj.instructions || { content: "", chars: 0, limitChars: 16000 };
  const mem = proj.memory || { index: { bytes: 0, softLimitBytes: 16384, level: "ok" }, topics: [] };
  const pct = Math.min(100, Math.round((mem.index.bytes / Math.max(1, mem.index.softLimitBytes)) * 100));
  const pinned = proj.pinned || [];
  const arts = proj.artifacts || [];
  const u = state.usageDetail?.projectKey === proj.config.key ? state.usageDetail : null;
  const up = proj.usagePreview;

  return `
    <div class="inspector-drawer-head">
      <span>项目知识</span>
      <button class="icon-btn sm" data-act="close-inspector-drawer" title="收起右侧知识面板" aria-label="收起右侧知识面板">${ic("x", 14)}</button>
    </div>
    <div class="inspector-body">
      <div class="insp-sec">
        <div class="insp-sec-head">
          <span>项目指令</span>
          <button class="xs ghost" data-act="jump-instructions">编辑</button>
        </div>
        ${renderInstructionsWell(instr, { compact: true })}
      </div>

      <div class="insp-sec">
        <div class="insp-sec-head">
          <span>项目记忆</span>
          <span class="badge ${mem.index.level === "over_limit" ? "soft-red" : mem.index.level === "almost_full" ? "soft-amber" : "soft-green"}">
            ${mem.index.level === "over_limit" ? "超上限" : mem.index.level === "almost_full" ? "即将写满" : "健康"}
          </span>
        </div>
        <div class="meter"><div class="meter-fill ${mem.index.level}" style="width:${pct}%"></div></div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="tiny tabular">MEMORY.md · ${formatBytes(mem.index.bytes)} / ${formatBytes(mem.index.softLimitBytes)}</span>
          <button class="xs ghost" data-act="edit-memory-index">查看</button>
        </div>
        ${
          mem.topics.length > 0
            ? `<div class="insp-chip-list">
                ${mem.topics
                  .slice(0, 6)
                  .map(
                    (t) =>
                      `<button class="insp-chip" data-act="edit-topic" data-name="${esc(t.filename)}" title="编辑专题记忆 ${esc(t.filename)}">${ic("fileText", 11)}<span>${esc(t.filename)}</span></button>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>

      <div class="insp-sec">
        <div class="insp-sec-head">
          <span>已置顶与资料</span>
          <button class="xs ghost" data-act="switch-tab" data-tab="context">全部</button>
        </div>
        ${
          pinned.length === 0 && arts.length === 0
            ? `<div class="tiny" style="padding:4px 2px;">暂无置顶文件或资料产物</div>`
            : `<div style="display:flex;flex-direction:column;gap:1px;">
                ${pinned
                  .slice(0, 5)
                  .map(
                    (p) => `
                  <div class="insp-file-row" ${p.isDir ? 'data-act="browse-dir-jump"' : 'data-act="open-file"'} data-path="${esc(p.path)}" title="${esc(p.path)}">
                    ${ic(p.isDir ? "folder" : "pin", 13)}
                    <span class="insp-file-name">${esc(p.label)}</span>
                  </div>`
                  )
                  .join("")}
                ${arts
                  .slice(0, Math.max(0, 6 - Math.min(5, pinned.length)))
                  .map(
                    (a) => `
                  <div class="insp-file-row" data-act="open-file" data-path="${esc(a.path)}" title="${esc(a.path)}">
                    ${ic("fileText", 13)}
                    <span class="insp-file-name">${esc(a.title)}</span>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      </div>

      ${
        up && up.totalTokens > 0
          ? `<div class="insp-sec">
              <div class="insp-sec-head">
                <span>消耗概览</span>
                <button class="xs ghost" data-act="open-usage-tab">明细</button>
              </div>
              <div style="display:flex;align-items:baseline;justify-content:space-between;">
                <span class="tabular" style="font-weight:600;font-size:15px;">${esc(formatCompactTokens(up.totalTokens))}</span>
                ${up.usageMonitorInstalled && up.displayCost !== null ? `<span class="tabular" style="font-weight:600;font-size:13px;color:var(--accent-fg);">${esc(formatCurrency(up.displayCost, up.currencySymbol))}</span>` : ""}
              </div>
              ${
                u
                  ? renderStackedTokenBar(u.totals)
                  : (up.inputTokens || up.outputTokens || up.cacheReadTokens || up.cacheWriteTokens)
                    ? renderStackedTokenBar(up)
                    : `<div class="tiny">${up.conversationCount || 0} 个对话${up.subagentCount > 0 ? ` · ${up.subagentCount} 个子代理` : ""}</div>`
              }
            </div>`
          : ""
      }
    </div>`;
}

// ============================================================================
// VIEW 1: THREADS LIST (Claude Desktop Calmness + Progressive Disclosure)
// ============================================================================

function renderThreadStatusGlyph(status) {
  if (status === "waiting_on_you") return { cls: "waiting", inner: "!" };
  if (status === "error") return { cls: "error", inner: "×" };
  if (status === "working") return { cls: "working", inner: "" };
  if (status === "ready_for_review") return { cls: "ready", inner: "•" };
  if (status === "resolved") return { cls: "resolved", inner: "✓" };
  return { cls: "idle", inner: "" };
}

function renderThreadRow(t) {
  const { cls, inner } = renderThreadStatusGlyph(t.status);
  const summaryLine =
    (t.status === "waiting_on_you" || t.status === "error") && t.waitingReason
      ? t.waitingReason
      : t.statusSummary || "暂无摘要";
  const isBusy = state.busyThreadIds.has(t.id);
  const menuOpen = state.openThreadMenuId === t.id;
  const isRenaming = state.renamingThreadId === t.id;
  const shortModel = t.model && t.model !== "inherit" ? formatModelLabel(t.model, { compact: true }) : "";
  const scopes = (t.scopePaths || []).slice(0, 4);
  const arts = (t.artifacts || []).slice(0, 3);

  return `
    <div
      class="thread-row ${t.status === "resolved" ? "resolved-row" : ""} ${menuOpen ? "menu-open" : ""}"
      data-key="th-${esc(t.id)}"
      data-act="open-thread"
      data-tid="${esc(t.id)}"
    >
      <div class="thread-icon ${cls}" aria-hidden="true">${inner}</div>
      <div class="thread-main">
        <div class="thread-top">
          ${
            isRenaming
              ? `<div class="inline-rename-form" data-stop-open="1">
                  <input type="text" id="inline-rename-input" class="inline-rename-input" value="${esc(state.renamingThreadValue)}" maxlength="200" />
                  <button class="xs primary" data-act="commit-rename-thread" data-tid="${esc(t.id)}">保存</button>
                  <button class="xs ghost" data-act="cancel-rename-thread">取消</button>
                </div>`
              : `<div class="thread-title">
                  <span class="thread-name-group">
                    ${t.pinned ? `<span class="thread-pin-ic" title="已置顶">${ic("pin", 11)}</span>` : ""}
                    <span class="name">${esc(t.title)}</span>
                  </span>
                  ${renderThreadModeBadges(t)}
                  ${t.worktreeBranch ? `<span class="badge soft-teal worktree-badge" title="独立 Git Worktree 分支：${esc(t.worktreeBranch)}">🌿 ${esc(t.worktreeBranch)}</span>` : ""}
                  ${t.subagentCount > 0 ? `<span class="badge soft-blue" title="含 ${t.subagentCount} 个关联子代理">+${t.subagentCount}</span>` : ""}
                  ${shortModel ? `<span class="thread-quiet-meta" title="${esc(t.model)}">${esc(shortModel)}</span>` : ""}
                </div>`
          }

          <div class="thread-right" data-stop-open="1">
            <div class="thread-time-wrap">
              <span class="time-ago">${relTime(t.updatedAt)}</span>
              ${t.unread ? `<span class="unread-dot" title="未读"></span>` : ""}
            </div>
            <div class="thread-hover-actions">
              ${
                t.status !== "resolved"
                  ? `<button class="icon-btn sm" data-act="thread-resolve" data-tid="${esc(t.id)}" title="标记已解决" aria-label="标记已解决" ${isBusy ? "disabled" : ""}>${ic("check", 13)}</button>`
                  : `<button class="icon-btn sm" data-act="thread-reopen" data-tid="${esc(t.id)}" title="重新打开" aria-label="重新打开" ${isBusy ? "disabled" : ""}>${ic("rotateCcw", 13)}</button>`
              }
              <button class="icon-btn sm" data-act="toggle-thread-menu" data-tid="${esc(t.id)}" title="更多操作" aria-label="更多操作" aria-expanded="${menuOpen ? "true" : "false"}">${ic("more", 14)}</button>
            </div>
            ${
              menuOpen
                ? `<div class="popover thread-row-menu" id="thread-row-menu" role="menu">
                    <button class="menu-item" data-act="open-thread" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("message", 13)}<span>查看对话</span></span></button>
                    <button class="menu-item" data-act="start-rename-thread" data-tid="${esc(t.id)}" data-title="${esc(t.title)}"><span class="menu-item-left">${ic("edit", 13)}<span>重命名</span></span></button>
                    <button class="menu-item" data-act="thread-toggle-pin" data-tid="${esc(t.id)}" data-pinned="${t.pinned ? "1" : "0"}"><span class="menu-item-left">${ic("pin", 13)}<span>${t.pinned ? "取消置顶" : "置顶讨论串"}</span></span></button>
                    ${
                      t.unread
                        ? `<button class="menu-item" data-act="thread-read" data-tid="${esc(t.id)}" ${isBusy ? "disabled" : ""}><span class="menu-item-left">${ic("checkCircle", 13)}<span>标为已读</span></span></button>`
                        : ""
                    }
                    ${
                      t.modeMeta?.goal?.active
                        ? `<button class="menu-item" data-act="cancel-thread-goal" data-tid="${esc(t.id)}" ${isBusy ? "disabled" : ""}><span class="menu-item-left">${ic("x", 13)}<span>停止 Goal 闭环</span></span></button>`
                        : ""
                    }
                    ${
                      t.worktreeBranch
                        ? `<button class="menu-item" data-act="worktree-diff" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("gitBranch", 13)}<span>查看 Worktree Diff</span></span></button>
                           <button class="menu-item" data-act="worktree-merge" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("check", 13)}<span>合并 Worktree 分支</span></span></button>
                           <button class="menu-item danger-item" data-act="worktree-remove" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("trash", 13)}<span>清理 Worktree</span></span></button>`
                        : ""
                    }
                    ${
                      t.conversationId
                        ? `<button class="menu-item" data-act="copy-conv" data-cid="${esc(t.conversationId)}" data-title="${esc(t.title)}"><span class="menu-item-left">${ic("link", 13)}<span>复制直达链接</span></span></button>`
                        : ""
                    }
                    <div class="menu-sep"></div>
                    ${
                      t.status !== "resolved"
                        ? `<button class="menu-item" data-act="thread-resolve" data-tid="${esc(t.id)}" ${isBusy ? "disabled" : ""}><span class="menu-item-left">${ic("check", 13)}<span>标记已解决</span></span></button>`
                        : `<button class="menu-item" data-act="thread-reopen" data-tid="${esc(t.id)}" ${isBusy ? "disabled" : ""}><span class="menu-item-left">${ic("rotateCcw", 13)}<span>重新打开</span></span></button>`
                    }
                  </div>`
                : ""
            }
          </div>
        </div>

        <div class="thread-summary">${esc(summaryLine)}</div>

        ${
          scopes.length > 0
            ? `<div class="thread-sub-meta">${scopes.map((sp) => `<span class="scope-chip" title="负责范围：${esc(sp)}">${esc(sp)}</span>`).join("")}</div>`
            : ""
        }

        ${
          arts.length > 0
            ? `<div class="thread-nested-arts">${arts
                .map(
                  (a) =>
                    `<span class="mini-art" data-act="open-file" data-path="${esc(a.path)}" title="${esc(a.path)}">${ic("fileText", 12)}<span>${esc(a.title)}</span></span>`
                )
                .join("")}</div>`
            : ""
        }
      </div>
    </div>`;
}

function sortWithPinnedFirst(list) {
  return [...list].sort((a, b) => {
    const ap = a.pinned ? 1 : 0;
    const bp = b.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return (b.updatedAt || "").localeCompare(a.updatedAt || "");
  });
}

function renderThreadsListContent(proj) {
  const all = proj.threads || [];
  const q = state.searchThreads.trim().toLowerCase();
  const filtered = q
    ? all.filter(
        (t) =>
          (t.title || "").toLowerCase().includes(q) ||
          (t.statusSummary || "").toLowerCase().includes(q) ||
          (t.waitingReason || "").toLowerCase().includes(q) ||
          (t.model || "").toLowerCase().includes(q) ||
          (t.scopePaths || []).some((sp) => sp.toLowerCase().includes(q))
      )
    : all;

  if (q && filtered.length === 0) {
    return `
      <div class="empty-state" style="padding:28px 16px;">
        <div class="empty-state-icon">${ic("search", 18)}</div>
        <h3>未找到匹配的讨论串</h3>
        <p>没有包含「${esc(state.searchThreads.trim())}」的讨论串。</p>
        <button class="xs soft-btn" data-act="clear-search-threads">清除搜索</button>
      </div>`;
  }

  const waiting = sortWithPinnedFirst(filtered.filter((t) => t.status === "waiting_on_you" || t.status === "error"));
  const working = sortWithPinnedFirst(filtered.filter((t) => t.status === "working"));
  const idle = sortWithPinnedFirst(filtered.filter((t) => t.status === "idle" || t.status === "ready_for_review"));
  const resolved = sortWithPinnedFirst(filtered.filter((t) => t.status === "resolved"));

  const showRes = state.showResolved || Boolean(q && resolved.length > 0);
  const waitCollapsed = state.collapsedGroups.has("waiting");
  const workCollapsed = state.collapsedGroups.has("working");
  const idleCollapsed = state.collapsedGroups.has("idle");

  return `
    ${
      waiting.length > 0
        ? `
      <div class="sec-head collapsible" data-act="toggle-group" data-group="waiting">
        <span class="sec-head-left">
          <span>等待您处理 · ${waiting.length}</span>
          ${ic(waitCollapsed ? "chevronRight" : "chevronDown", 13)}
        </span>
      </div>
      ${waitCollapsed ? "" : `<div class="thread-list">${waiting.map(renderThreadRow).join("")}</div>`}`
        : ""
    }

    ${
      working.length > 0
        ? `
      <div class="sec-head collapsible" data-act="toggle-group" data-group="working">
        <span class="sec-head-left">
          <span>运行中 · ${working.length}</span>
          ${ic(workCollapsed ? "chevronRight" : "chevronDown", 13)}
        </span>
      </div>
      ${workCollapsed ? "" : `<div class="thread-list">${working.map(renderThreadRow).join("")}</div>`}`
        : ""
    }

    <div class="sec-head collapsible" data-act="toggle-group" data-group="idle">
      <span class="sec-head-left">
        <span>空闲 / 待验收 · ${idle.length}</span>
        ${ic(idleCollapsed ? "chevronRight" : "chevronDown", 13)}
      </span>
    </div>
    ${
      idleCollapsed
        ? ""
        : idle.length > 0
          ? `<div class="thread-list">${idle.map(renderThreadRow).join("")}</div>`
          : `<div class="tiny" style="padding:8px 6px;display:flex;align-items:center;flex-wrap:wrap;gap:6px;">
              <span>暂无空闲讨论串。点击上方「派发讨论串」或让协调者自动拆解派发。</span>
              ${all.length === 0 ? `<button class="xs ghost" data-act="open-guide">${ic("helpCircle", 12)} 查看 30 秒上手指南</button>` : ""}
            </div>`
    }

    ${
      resolved.length > 0 || !q
        ? `
      <div class="sec-head collapsible" data-act="toggle-resolved">
        <span class="sec-head-left">
          <span>已解决 · ${resolved.length}</span>
          ${ic(showRes ? "chevronDown" : "chevronRight", 13)}
        </span>
      </div>
      ${showRes ? `<div class="thread-list">${resolved.map(renderThreadRow).join("")}</div>` : ""}`
        : ""
    }
  `;
}

function renderThreadsTab(proj) {
  const arts = proj.artifacts || [];
  const dashes = proj.dashboards || [];
  const showArtifactsStrip = dashes.length > 0 || arts.length > 0;
  const artCollapsed = state.collapsedGroups.has("artifacts");

  return `
    <div class="view-body" id="threads-view-body" data-key="view-threads">
      <div class="view-inner">
        <div class="threads-toolbar">
          <div class="search-box">
            ${ic("search", 14, "search-ic")}
            <input type="search" id="search-threads" value="${esc(state.searchThreads)}" placeholder="搜索讨论串标题、摘要或范围…" aria-label="搜索讨论串" />
            ${
              state.searchThreads
                ? `<button class="search-clear-btn" data-act="clear-search-threads" title="清除搜索" aria-label="清除搜索">${ic("x", 12)}</button>`
                : ""
            }
          </div>
          ${
            proj.config?.antigravityProjectId
              ? `<button class="icon-btn" data-act="sync-native-threads" ${state.syncingLegacy ? "disabled" : ""} title="从 Antigravity 原生项目同步未纳管的历史对话" aria-label="同步旧对话">${ic("refresh", 14)}</button>`
              : ""
          }
          <button class="primary pill" style="flex:0 0 auto;height:32px;" data-act="toggle-new-thread">
            ${ic("plus", 13)}
            <span>派发<span class="btn-label-long">讨论串</span></span>
          </button>
        </div>

        ${
          state.showNewThread
            ? `
          <div class="drawer" data-key="drawer-new-thread">
            <div class="card-title">
              <span>派发新讨论串</span>
              <button class="icon-btn sm" data-act="toggle-new-thread" aria-label="关闭">${ic("x", 14)}</button>
            </div>
            <div class="tiny" style="margin-top:-4px;">自动继承本项目 instructions.md 与 MEMORY.md。</div>
            <div class="row" style="align-items:flex-start;">
              <input type="text" id="nt-title" placeholder="讨论串标题，如：复核核心模块接口兼容性" />
              <div style="max-width:240px;">
                ${renderModelPicker(
                  "nt-model",
                  "nt-model-custom",
                  "",
                  `沿用项目默认 (${formatModelLabel(proj.config.models?.threadDefault, { compact: true }) || "继承"})`,
                  proj.config.models?.customPresets || []
                )}
              </div>
            </div>
            <textarea id="nt-prompt" rows="3" placeholder="具体任务目标、输入路径与验收要求（也支持开头写 /goal /swarm /plan 等）…"></textarea>
            <div class="mode-picker-row">
              <span class="mode-picker-label">执行模式</span>
              ${UI_THREAD_MODES.map((m) => {
                const on = state.newThreadModes.includes(m.id);
                return `<button type="button" class="mode-chip tone-${m.tone} ${on ? "active" : ""}" data-act="toggle-new-thread-mode" data-mode="${m.id}" title="${esc(m.tip)}" aria-pressed="${on ? "true" : "false"}">${esc(m.shortLabel)}</button>`;
              }).join("")}
            </div>
            ${
              state.newThreadModes.includes("swarm")
                ? `<div class="tiny" style="color:var(--amber);margin-top:-4px;">已选 Swarm：将授权本讨论串拉起多 Worker 看板并行协作（配额消耗较高）。</div>`
                : ""
            }
            <input type="text" id="nt-scopes" placeholder="可选：负责文件范围（英文逗号分隔，防并行修改冲突，如 src/api/, test/api/）" />
            ${
              proj.isGitRepo
                ? `<div class="worktree-toggle-box">
                    <label class="worktree-toggle-label">
                      <input type="checkbox" id="nt-use-worktree" ${state.newThreadUseWorktree ? "checked" : ""} />
                      ${ic("gitBranch", 13)}
                      <span>独立 Git Worktree 分支隔离</span>
                    </label>
                    ${
                      state.newThreadUseWorktree
                        ? `<input type="text" id="nt-worktree-branch" placeholder="可选分支名，如 feat/api-refactor（留空自动生成 hub/...）" />`
                        : `<div class="tiny">在独立分支与目录中并行开发，互不干扰主工作区，完工后可直接在面板查看 Diff 并合并。</div>`
                    }
                  </div>`
                : ""
            }
            <div style="display:flex;justify-content:flex-end;gap:6px;">
              <button class="ghost" data-act="toggle-new-thread">取消</button>
              <button class="primary" data-act="submit-new-thread" ${state.busyActions.has("submit-new-thread") ? "disabled" : ""}>${state.busyActions.has("submit-new-thread") ? "派发中…" : "立即派发"}</button>
            </div>
          </div>`
            : ""
        }

        ${
          showArtifactsStrip
            ? `
          <div class="sec-head collapsible" data-act="toggle-group" data-group="artifacts">
            <span class="sec-head-left">
              <span>Artifacts</span>
              ${ic(artCollapsed ? "chevronRight" : "chevronDown", 13)}
            </span>
          </div>
          ${
            artCollapsed
              ? ""
              : `<div class="art-strip">
                  ${dashes
                    .map(
                      (d) => `
                    <div class="art-card" data-key="art-d-${esc(d.id)}" data-act="open-dash" data-did="${esc(d.id)}" title="${esc(d.title)}">
                      <div class="art-thumb dash">
                        <span class="art-thumb-tag">${ic("layoutDash", 10)} 看板</span>
                        <div class="art-thumb-bars">
                          <div class="art-thumb-line" style="width:76%;background:color-mix(in srgb,var(--accent) 45%,transparent);"></div>
                          <div class="art-thumb-line" style="width:52%;"></div>
                        </div>
                      </div>
                      <div class="art-card-title">${esc(d.title)}</div>
                      <div class="art-card-meta tabular">v${d.version} · ${relTime(d.updatedAt)}</div>
                    </div>`
                    )
                    .join("")}
                  ${arts
                    .slice(0, 6)
                    .map((a) => {
                      const ext = (a.filename || a.path || "").split(".").pop()?.toUpperCase()?.slice(0, 4) || "DOC";
                      return `
                    <div class="art-card" data-key="art-f-${esc(a.path)}" data-act="open-file" data-path="${esc(a.path)}" title="${esc(a.path)}">
                      <div class="art-thumb">
                        <span class="art-thumb-tag">${esc(ext)}</span>
                        <div class="art-thumb-bars">
                          <div class="art-thumb-line" style="width:82%;"></div>
                          <div class="art-thumb-line" style="width:58%;"></div>
                        </div>
                      </div>
                      <div class="art-card-title">${esc(a.title)}</div>
                      <div class="art-card-meta">${relTime(a.updatedAt)}</div>
                    </div>`;
                    })
                    .join("")}
                  ${
                    arts.length > 6
                      ? `<button class="art-more-card" data-act="switch-tab" data-tab="context">${ic("chevronRight", 14)}<span>查看全部</span></button>`
                      : ""
                  }
                </div>`
          }`
            : ""
        }

        <div id="threads-list-slot">${renderThreadsListContent(proj)}</div>
      </div>
    </div>`;
}

// ============================================================================
// VIEW 2: EDITORIAL THREAD DRILL-IN & FLOATING COMPOSER
// ============================================================================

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

function renderThreadMetaStripInner(detail, proj) {
  const listMatch = (proj?.threads || []).find((x) => x.id === state.activeThreadId);
  const t = detail?.thread || listMatch;
  if (!t) return "";
  const effectiveModel = detail?.transcript?.lastModel || (t.model && t.model !== "inherit" ? t.model : "");
  const tokenText = formatTokenSummary(detail?.transcript?.tokenUsage || t.tokenUsage);
  const subCount = Number(listMatch?.subagentCount || t.subagentCount || 0);
  const scopes = t.scopePaths || listMatch?.scopePaths || [];
  const arts = t.artifacts || [];

  return `
    <span id="tv-live-status">${renderThreadLiveBadge(detail || { thread: t })}</span>
    ${renderThreadModeBadges(t)}
    ${
      t.modeMeta?.goal?.active
        ? `<button class="xs ghost" data-act="cancel-thread-goal" data-tid="${esc(t.id)}" title="取消当前 Goal 强制续跑循环，本轮结束后正常汇报">停止 Goal</button>`
        : ""
    }
    ${
      t.worktreeBranch
        ? `<span class="badge soft-teal worktree-badge" title="独立 Git Worktree 分支：${esc(t.worktreeBranch)}">🌿 ${esc(t.worktreeBranch)}</span>
           <button class="xs ghost" data-act="worktree-diff" data-tid="${esc(t.id)}" title="查看 Worktree 变更 Diff">${ic("gitBranch", 11)} Diff</button>
           <button class="xs ghost" data-act="worktree-merge" data-tid="${esc(t.id)}" title="合并 Worktree 分支到主工作区">合并</button>
           <button class="xs ghost" data-act="worktree-remove" data-tid="${esc(t.id)}" title="移除此 Worktree">清理</button>`
        : ""
    }
    ${effectiveModel ? `<span title="${esc(effectiveModel)}">${esc(formatModelLabel(effectiveModel, { compact: true }))}</span>` : ""}
    ${subCount > 0 ? `<span class="badge soft-blue">+${subCount} 子代理</span>` : ""}
    ${tokenText ? `<span class="tabular">${esc(tokenText)}</span>` : ""}
    <span class="time-ago">更新于 ${relTime(t.updatedAt)}</span>
    ${scopes.slice(0, 4).map((sp) => `<span class="scope-chip">${esc(sp)}</span>`).join("")}
    ${arts.slice(0, 4).map((a) => `<span class="mini-art" data-act="open-file" data-path="${esc(a.path)}">${ic("fileText", 11)}<span>${esc(a.title)}</span></span>`).join("")}
  `;
}

function renderThreadChatItems(detail, proj) {
  const t = detail?.thread;
  const tr = detail?.transcript;
  const isWorking = detail?.liveRunState === "RUN_STATE_RUNNING" || t?.status === "working";
  const parts = [];

  if (state.threadLoading && !tr) {
    parts.push(`
      <div data-key="chat-skel" style="display:flex;flex-direction:column;gap:14px;padding:8px 0;">
        <div class="skel" style="height:42px;width:62%;align-self:flex-end;border-radius:16px;"></div>
        <div style="display:flex;flex-direction:column;gap:7px;">
          <div class="skel" style="height:14px;width:88%;"></div>
          <div class="skel" style="height:14px;width:76%;"></div>
          <div class="skel" style="height:14px;width:54%;"></div>
        </div>
      </div>`);
    return parts.join("");
  }

  const items = tr?.items || [];
  if (tr?.hasMore) {
    parts.push(`<div class="tiny" data-key="has-more" style="text-align:center;padding:2px 0;">仅展示最近 ${items.length} 条记录（共 ${tr.totalItems} 条）</div>`);
  }

  if (items.length === 0) {
    if (t?.brief) {
      parts.push(`
        <div class="tv-msg user" data-key="brief-msg">
          <div class="tv-msg-meta"><span>初始派发任务</span></div>
          <div class="tv-bubble">${renderSimpleMarkdown(t.brief, proj)}</div>
        </div>`);
    }
    if (!isWorking) {
      parts.push(`
        <div class="empty-state" data-key="chat-empty" style="padding:24px 10px;">
          <div class="muted">${t?.conversationId ? "本地尚无对话日志记录（可能刚启动或尚未生成首轮回复）。" : "该讨论串尚未关联原生会话 ID。"}</div>
        </div>`);
    }
  } else {
    items.forEach((item, idx) => {
      const itemKey = `it-${idx}-${item.kind}-${item.createdAt || ""}`;
      if (item.kind === "user") {
        parts.push(`
          <div class="tv-msg user" data-key="${esc(itemKey)}">
            <div class="tv-bubble">${renderSimpleMarkdown(item.text, proj)}</div>
            <div class="tv-msg-meta">
              ${item.injectedContext ? `<span>已注入项目指令与记忆</span>` : ""}
              ${item.createdAt ? `<span class="tabular">${formatClockTime(item.createdAt)}</span>` : ""}
            </div>
          </div>`);
      } else if (item.kind === "system_message") {
        parts.push(`
          <div class="tv-msg user" data-key="${esc(itemKey)}">
            <div class="tv-msg-meta"><span>投递消息</span>${item.createdAt ? `<span class="tabular">${formatClockTime(item.createdAt)}</span>` : ""}</div>
            <div class="tv-bubble">${renderSimpleMarkdown(item.text, proj)}</div>
          </div>`);
      } else if (item.kind === "tool_group") {
        parts.push(`
          <div class="tv-tool-pill" data-key="${esc(itemKey)}" title="${esc(item.summary)}">
            ${ic("wrench", 12)}
            <span>调用 ${item.count} 次工具 · ${esc(item.summary)}</span>
          </div>`);
      } else if (item.kind === "assistant") {
        parts.push(`
          <div class="tv-msg assistant" data-key="${esc(itemKey)}">
            <div class="tv-bubble">
              ${renderSimpleMarkdown(item.text, proj)}
              ${
                item.hubSummary || (Array.isArray(item.hubMemories) && item.hubMemories.length > 0)
                  ? `<div class="tv-hub-callout">
                      ${item.hubSummary ? `<div><strong>汇报摘要：</strong>${esc(item.hubSummary)}</div>` : ""}
                      ${Array.isArray(item.hubMemories) && item.hubMemories.length > 0 ? `<div><strong>记忆建议：</strong>${item.hubMemories.map((m) => esc(m)).join(" · ")}</div>` : ""}
                    </div>`
                  : ""
              }
            </div>
            ${
              item.model || item.createdAt
                ? `<div class="tv-msg-meta">
                    ${item.model ? `<span>${esc(formatModelLabel(item.model, { compact: true }))}</span>` : ""}
                    ${item.createdAt ? `<span class="tabular">${formatClockTime(item.createdAt)}</span>` : ""}
                  </div>`
                : ""
            }
          </div>`);
      } else if (item.kind === "waiting_question") {
        const qs = item.questions || [];
        parts.push(`
          <div class="tv-tool-pill warn" data-key="${esc(itemKey)}">
            ${ic("helpCircle", 12)}
            <span>发起交互提问：${esc(qs[0]?.question || "等待选择")}</span>
          </div>`);
      } else if (item.kind === "error") {
        parts.push(`
          <div class="tv-msg error" data-key="${esc(itemKey)}">
            <div class="tv-msg-meta"><span>执行异常</span>${item.createdAt ? `<span class="tabular">${formatClockTime(item.createdAt)}</span>` : ""}</div>
            <div class="tv-bubble">${esc(item.text)}</div>
          </div>`);
      }
    });
  }

  const pendingAsk = tr?.pendingAskQuestion;
  if (t?.status === "waiting_on_you" || pendingAsk) {
    const qList = pendingAsk?.questions || [];
    parts.push(`
      <div class="tv-waiting-box" data-key="waiting-box">
        <div class="tv-waiting-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">${ic("alertTriangle", 14)} 等待您处理</span>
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
                ${q.options?.length > 0 ? `<div class="tv-opt-list">${q.options.map((o) => `<span class="tv-opt-chip">${esc(o)}</span>`).join("")}</div>` : ""}`
                )
                .join("")
            : `<div style="font-size:12.5px;">${esc(t?.waitingReason || "该讨论串需要您的确认或补充指示。")}</div>`
        }
        <div class="tiny" style="color:var(--fg-2);">
          ${qList.length > 0 ? "原生多选弹窗可在左侧原生对话中点击；文本指示也可直接在下方输入框发送。" : "你可以直接在下方输入框发送回复推进任务，或切到左侧原生会话处理。"}
        </div>
      </div>`);
  }

  if (state.threadPendingBubble) {
    parts.push(`
      <div class="tv-msg user pending tv-msg-enter" data-key="pending-bubble">
        <div class="tv-bubble">${renderSimpleMarkdown(state.threadPendingBubble.text, proj)}</div>
        <div class="tv-msg-meta"><span>正在投递…</span><span class="tabular">${formatClockTime(state.threadPendingBubble.sentAt)}</span></div>
      </div>`);
  }

  if (isWorking) {
    parts.push(`
      <div class="tv-working-indicator" data-key="working-ind">
        <div class="thread-icon working" style="margin:0;width:13px;height:13px;"></div>
        <span>讨论串正在后台运行，新回复将自动同步…</span>
      </div>`);
  }

  return parts.join("");
}

function renderThreadDetailHeaderMenuInner(t) {
  if (!t || state.openThreadMenuId !== "__detail__") return "";
  return `
    <div class="popover thread-row-menu" id="thread-detail-menu" role="menu">
      <button class="menu-item" data-act="start-rename-thread" data-tid="${esc(t.id)}" data-title="${esc(t.title)}"><span class="menu-item-left">${ic("edit", 13)}<span>重命名</span></span></button>
      <button class="menu-item" data-act="thread-toggle-pin" data-tid="${esc(t.id)}" data-pinned="${t.pinned ? "1" : "0"}"><span class="menu-item-left">${ic("pin", 13)}<span>${t.pinned ? "取消置顶" : "置顶讨论串"}</span></span></button>
      ${
        t.modeMeta?.goal?.active
          ? `<button class="menu-item" data-act="cancel-thread-goal" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("x", 13)}<span>停止 Goal 闭环</span></span></button>`
          : ""
      }
      ${
        t.conversationId
          ? `<button class="menu-item" data-act="copy-conv" data-cid="${esc(t.conversationId)}" data-title="${esc(t.title)}"><span class="menu-item-left">${ic("link", 13)}<span>复制直达链接</span></span></button>`
          : ""
      }
      ${
        t.worktreeBranch
          ? `<div class="menu-sep"></div>
             <button class="menu-item" data-act="worktree-diff" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("gitBranch", 13)}<span>查看 Worktree Diff</span></span></button>
             <button class="menu-item" data-act="worktree-merge" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("check", 13)}<span>合并 Worktree 分支</span></span></button>
             <button class="menu-item danger-item" data-act="worktree-remove" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("trash", 13)}<span>清理 Worktree</span></span></button>
             <div class="menu-sep"></div>`
          : ""
      }
      <button class="menu-item" data-act="refresh-thread" data-tid="${esc(t.id)}"><span class="menu-item-left">${ic("refresh", 13)}<span>刷新对话记录</span></span></button>
    </div>`;
}

function renderThreadDetailHeaderMenuOnly() {
  const slot = document.getElementById("tv-detail-menu-slot");
  if (!slot) return;
  const proj = state.snapshot?.activeProject;
  const listMatch = (proj?.threads || []).find((x) => x.id === state.activeThreadId);
  const t = state.threadDetail?.thread || listMatch;
  morphHtml(slot, renderThreadDetailHeaderMenuInner(t));
}

function renderThreadDetailView(proj) {
  const listMatch = (proj?.threads || []).find((x) => x.id === state.activeThreadId);
  const detail = state.threadDetail?.thread?.id === state.activeThreadId ? state.threadDetail : null;
  const t = detail?.thread || listMatch;

  if (!t) {
    return `
      <div class="view-body" data-key="view-thread-missing">
        <div class="view-inner">
          <button class="tv-crumb-back" data-act="close-thread">${ic("chevronRight", 13)} 返回讨论串</button>
          <div class="empty-state"><h3>未找到该讨论串</h3><p>该讨论串可能已被移除或切换了项目。</p></div>
        </div>
      </div>`;
  }

  const { cls, inner } = renderThreadStatusGlyph(t.status);
  const draft = getThreadDraft(t.id);
  const isBusy = state.busyThreadIds.has(t.id);
  const isRenaming = state.renamingThreadId === t.id;

  return `
    <div class="thread-view" data-key="view-thread-detail">
      <div class="tv-header">
        <div class="tv-breadcrumb-bar">
          <div class="tv-breadcrumb-left">
            <button class="tv-crumb-back" data-act="close-thread" title="返回讨论串列表 (Esc)">讨论串</button>
            <span class="tv-crumb-sep">${ic("chevronRight", 13)}</span>
            <div class="thread-icon ${cls}" style="margin:0;width:14px;height:14px;">${inner}</div>
            ${
              isRenaming
                ? `<div class="inline-rename-form">
                    <input type="text" id="inline-rename-input" class="inline-rename-input" value="${esc(state.renamingThreadValue)}" maxlength="200" />
                    <button class="xs primary" data-act="commit-rename-thread" data-tid="${esc(t.id)}">保存</button>
                    <button class="xs ghost" data-act="cancel-rename-thread">取消</button>
                  </div>`
                : `<div class="tv-crumb-title" id="tv-crumb-title" title="${esc(t.title)}">${esc(t.title)}</div>`
            }
          </div>
          <div class="tv-header-actions">
            <button class="icon-btn sm" data-act="refresh-thread" data-tid="${esc(t.id)}" title="刷新对话" aria-label="刷新对话">${ic("refresh", 13)}</button>
            ${
              t.status !== "resolved"
                ? `<button class="icon-btn sm" data-act="thread-resolve" data-tid="${esc(t.id)}" title="标记已解决" aria-label="标记已解决" ${isBusy ? "disabled" : ""}>${ic("check", 14)}</button>`
                : `<button class="icon-btn sm" data-act="thread-reopen" data-tid="${esc(t.id)}" title="重新打开" aria-label="重新打开" ${isBusy ? "disabled" : ""}>${ic("rotateCcw", 13)}</button>`
            }
            <button class="icon-btn sm" data-act="toggle-detail-menu" title="更多操作" aria-label="更多操作">${ic("more", 14)}</button>
            <div id="tv-detail-menu-slot">${renderThreadDetailHeaderMenuInner(t)}</div>
          </div>
        </div>
        <div class="tv-meta-strip" id="tv-meta-slot">
          ${renderThreadMetaStripInner(detail || { thread: t }, proj)}
        </div>
      </div>

      <div class="tv-chat" id="thread-chat-body">
        <div class="tv-chat-inner" id="thread-chat-inner">
          ${renderThreadChatItems(detail || { thread: t, transcript: null }, proj)}
        </div>
      </div>

      <div class="tv-composer-outer">
        <div class="tv-composer-wrap" id="tv-composer-wrap">
          <div id="tv-ac-root"></div>
          <div class="tv-attach-bar" id="tv-attach-bar" style="display:${draft.attachments.length || state.uploadingAttach ? "flex" : "none"};">
            ${draft.attachments
              .map(
                (a, idx) => `
              <span class="tv-attach-chip" data-key="att-${idx}" title="${esc(a.path)}">
                ${ic(a.isDir ? "folder" : "paperclip", 12)}
                <span class="nm">${esc(a.label)}</span>
                <span class="tv-attach-rm" data-act="remove-thread-attach" data-idx="${idx}" title="移除">×</span>
              </span>`
              )
              .join("")}
          </div>
          <input type="file" id="tv-file-input" multiple style="display:none;" />
          ${
            t.conversationId
              ? `<div class="tv-mode-bar">
                  <span class="mode-picker-label">模式</span>
                  ${UI_FOLLOWUP_QUICK_MODES.map((id) => {
                    const m = UI_MODE_LABEL_MAP.get(id);
                    const on = draft.modes.includes(id);
                    return `<button type="button" class="mode-chip tone-${m.tone} ${on ? "active" : ""}" data-act="toggle-followup-mode" data-tid="${esc(t.id)}" data-mode="${id}" title="${esc(m.tip)}" aria-pressed="${on ? "true" : "false"}">${esc(m.shortLabel)}</button>`;
                  }).join("")}
                </div>`
              : ""
          }
          <div class="tv-composer">
            <textarea
              id="thread-followup-input"
              data-sync-rev="${esc(t.id)}-${state.threadSending ? 1 : 0}"
              rows="2"
              placeholder="${t.conversationId ? "引导此讨论串… 输入 @ 提及文件/规则/MCP，/ 调用指令，支持拖拽或粘贴截图" : "该讨论串尚未关联原生会话 ID，暂不可追问"}"
              ${!t.conversationId || state.threadSending ? "disabled" : ""}
            >${esc(draft.text)}</textarea>
          </div>
          <div class="tv-composer-tools">
            <div class="tv-tool-btns">
              <button class="icon-btn sm" data-act="pick-thread-file" title="添加本地文件或图片" aria-label="添加文件" ${!t.conversationId ? "disabled" : ""}>${ic("paperclip", 14)}</button>
              <button class="icon-btn sm" data-act="pick-thread-folder" title="附加本地文件夹" aria-label="附加文件夹" ${!t.conversationId ? "disabled" : ""}>${ic("folder", 14)}</button>
              <button class="icon-btn sm" data-act="insert-at-trigger" title="@ 提及文件、文件夹、规则、记忆或 MCP" aria-label="@ 提及" ${!t.conversationId ? "disabled" : ""}>${ic("at", 14)}</button>
              <button class="icon-btn sm" data-act="insert-slash-trigger" title="/ 使用快捷指令或技能" aria-label="/ 指令" ${!t.conversationId ? "disabled" : ""}>${ic("slash", 14)}</button>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="tiny">${state.snapshot?.daemon?.platform === "darwin" ? "⌘+Enter" : "Ctrl+Enter"}</span>
              <button
                class="primary tv-send-btn"
                data-act="send-thread-followup"
                data-tid="${esc(t.id)}"
                title="发送追问"
                aria-label="发送追问"
                ${!t.conversationId || state.threadSending ? "disabled" : ""}
              >${ic("arrowUp", 14)}</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

// ============================================================================
// VIEW 3: CONTEXT & KNOWLEDGE TAB (Paper-in-Well + Monochrome File Table)
// ============================================================================

function renderContextFileActions(pathStr, label, isDir, proj) {
  const pinned = isPathPinned(proj, pathStr);
  const canAttach = Boolean(state.caps?.updateModelContext);
  return `
    <div class="file-btns">
      ${!isDir ? `<button class="xs ghost" data-act="preview-file" data-path="${esc(pathStr)}" title="预览文件内容">预览</button>` : ""}
      ${
        !isDir
          ? canAttach
            ? `<button class="xs ghost" data-act="attach-file" data-path="${esc(pathStr)}" title="挂载到下一条对话上下文">挂载</button>`
            : `<button class="xs ghost" data-act="copy-path" data-path="${esc(pathStr)}" title="复制本地路径">复制路径</button>`
          : ""
      }
      <button class="xs ghost" data-act="toggle-pin" data-path="${esc(pathStr)}" data-label="${esc(label)}" data-isdir="${isDir ? "1" : "0"}">${pinned ? "取消置顶" : "置顶"}</button>
    </div>`;
}

function renderContextTab(proj) {
  const cfg = proj.config;
  const instr = proj.instructions || { content: "", chars: 0, limitChars: 16000 };
  const pinned = proj.pinned || [];
  const linkedDirs = cfg.linkedDirs || [];
  const arts = proj.artifacts || [];
  const q = state.contextFilter.trim().toLowerCase();

  const filteredEntries = q
    ? state.browseEntries.filter((f) => (f.name || "").toLowerCase().includes(q))
    : state.browseEntries;

  return `
    <div class="view-body" id="context-view-body" data-key="view-context">
      <div class="view-inner">
        ${renderInstructionsWell(instr)}

        <div class="sec-head" style="margin-top:4px;">
          <span>已置顶 · ${pinned.length}</span>
        </div>
        ${
          pinned.length === 0
            ? `<div class="pin-dropzone">悬停下方任意文件或目录并点击「置顶」，可将常用资料固定在此处</div>`
            : `<div style="margin-bottom:14px;">
                ${pinned
                  .map(
                    (p) => `
                  <div class="file-row" data-key="pin-${esc(p.path)}">
                    <div class="file-left" ${p.isDir ? 'data-act="browse-dir"' : 'data-act="open-file"'} data-path="${esc(p.path)}" title="${esc(p.path)}">
                      ${ic(p.isDir ? "folder" : "fileText", 15)}
                      <span class="file-name">${esc(p.label)}</span>
                    </div>
                    <div class="file-right">
                      ${renderContextFileActions(p.path, p.label, p.isDir, proj)}
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
        }

        ${
          state.browseDir
            ? `
          <div class="ctx-breadcrumbs">
            <button class="ctx-crumb-btn" data-act="browse-root">所有关联目录</button>
            <span>${ic("chevronRight", 12)}</span>
            <span style="font-weight:500;color:var(--fg);word-break:break-all;">${esc(state.browseDir)}</span>
          </div>
          <div class="search-box" style="margin-bottom:10px;">
            ${ic("search", 13, "search-ic")}
            <input type="search" id="context-filter-input" value="${esc(state.contextFilter)}" placeholder="筛选当前目录中的文件或文件夹…" />
          </div>
          ${state.browseError ? `<div class="card" style="color:var(--red);margin-bottom:10px;">${esc(state.browseError)}</div>` : ""}
          <div class="ctx-table-head">
            <span>名称</span>
            <span>修改时间</span>
          </div>
          ${
            filteredEntries.length === 0
              ? `<div class="empty-state" style="padding:24px 12px;"><div class="muted">${q ? "当前目录无匹配文件" : "此文件夹为空"}</div></div>`
              : filteredEntries
                  .map(
                    (f) => `
                  <div class="file-row" data-key="ent-${esc(f.path)}">
                    <div class="file-left" ${f.isDir ? 'data-act="browse-dir"' : 'data-act="open-file"'} data-path="${esc(f.path)}" title="${esc(f.path)}">
                      ${ic(f.isDir ? "folder" : "file", 15)}
                      <div style="min-width:0;flex:1;">
                        <div class="file-name">${esc(f.name)}</div>
                      </div>
                    </div>
                    <div class="file-right">
                      ${renderContextFileActions(f.path, f.name, f.isDir, proj)}
                      <span class="time-ago">${relTime(f.updatedAt)}</span>
                    </div>
                  </div>`
                  )
                  .join("")
          }`
            : `
          <div class="sec-head">
            <span>关联本地文件夹 · ${linkedDirs.length}</span>
            <button class="xs ghost" data-act="jump-env-settings">管理目录</button>
          </div>
          <div class="ctx-table-head">
            <span>名称</span>
            <span>类型</span>
          </div>
          ${linkedDirs
            .map(
              (d) => `
            <div class="file-row" data-key="dir-${esc(d.path)}">
              <div class="file-left" data-act="browse-dir" data-path="${esc(d.path)}" title="${esc(d.path)}">
                ${ic("folder", 15)}
                <div style="min-width:0;flex:1;">
                  <div class="file-name">${esc(d.label)} ${d.isDefault ? `<span class="badge soft-gray" style="margin-left:4px;">默认</span>` : ""}</div>
                  <div class="file-sub">${esc(d.path)}</div>
                </div>
              </div>
              <div class="file-right">
                <div class="file-btns">
                  <button class="xs ghost" data-act="browse-dir" data-path="${esc(d.path)}">浏览</button>
                  <button class="xs ghost" data-act="toggle-pin" data-path="${esc(d.path)}" data-label="${esc(d.label)}" data-isdir="1">${isPathPinned(proj, d.path) ? "取消置顶" : "置顶"}</button>
                </div>
                <span class="tiny">此电脑</span>
              </div>
            </div>`
            )
            .join("")}

          <div class="sec-head">
            <span>项目资料库 Artifacts · ${arts.length}</span>
          </div>
          ${
            arts.length === 0
              ? `<div class="tiny" style="padding:8px 6px;">暂无已归档产物。讨论串生成文档或调用登记后将汇总于此。</div>`
              : arts
                  .map(
                    (a) => `
                  <div class="file-row" data-key="lib-${esc(a.path)}">
                    <div class="file-left" data-act="open-file" data-path="${esc(a.path)}" title="${esc(a.path)}">
                      ${ic("fileText", 15)}
                      <div style="min-width:0;flex:1;">
                        <div class="file-name">${esc(a.title)}</div>
                        <div class="file-sub">${a.missing ? "本地文件已移动" : formatBytes(a.bytes)}</div>
                      </div>
                    </div>
                    <div class="file-right">
                      ${renderContextFileActions(a.path, a.title, false, proj)}
                      <span class="time-ago">${relTime(a.updatedAt)}</span>
                    </div>
                  </div>`
                  )
                  .join("")
          }`
        }
      </div>
    </div>`;
}

// ============================================================================
// VIEW 4: 2-PANE PROJECT SETTINGS (Memory, Routines, Usage, General, Env, Advanced)
// ============================================================================

function renderUsageSettingsSection(proj) {
  const u = state.usageDetail?.projectKey === proj.config.key ? state.usageDetail : null;
  if (state.usageLoading && !u) {
    return `
      <h2 class="settings-heading">使用情况</h2>
      <div style="display:flex;gap:20px;">
        <div class="skel" style="width:76px;height:42px;"></div>
        <div class="skel" style="width:76px;height:42px;"></div>
        <div class="skel" style="width:76px;height:42px;"></div>
      </div>
      <div class="skel" style="height:10px;border-radius:99px;"></div>
      ${renderThreadSkeleton(4)}`;
  }

  const totals = u?.totals || {
    totalTokens: proj.usagePreview?.totalTokens || 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    subagentCount: proj.usagePreview?.subagentCount || 0,
    displayCost: proj.usagePreview?.displayCost ?? null,
    hasUnpricedTokens: proj.usagePreview?.hasUnpricedTokens || false
  };
  const resolvedCount =
    u?.resolvedThreadsCount ??
    totals.resolvedThreadsCount ??
    (proj.threads || []).filter((t) => t.status === "resolved").length;
  const artifactsCount = u?.artifactsCount ?? totals.artifactsCount ?? (proj.artifacts || []).length;
  const filesCount = u?.filesCount ?? totals.filesCount ?? ((proj.pinned || []).length + (proj.memory?.topics || []).length);
  const hasCost = Boolean(u?.usageMonitorInstalled && totals.displayCost !== null);
  const sym = u?.currencySymbol || proj.usagePreview?.currencySymbol || "$";
  const items = u?.items || [];
  const visibleItems = state.usageShowAll ? items : items.slice(0, 8);

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <h2 class="settings-heading">使用情况</h2>
      <button class="xs ghost" data-act="refresh-usage">${ic("refresh", 12)} 重新统计</button>
    </div>

    <div class="settings-section">
      <div class="tiny" style="font-weight:500;">活动</div>
      <div class="usage-kpi-strip">
        <div class="usage-kpi">
          <div class="usage-kpi-num">${resolvedCount}</div>
          <div class="usage-kpi-label">已完成的讨论串</div>
        </div>
        <div class="usage-kpi">
          <div class="usage-kpi-num">${artifactsCount}</div>
          <div class="usage-kpi-label">Artifacts</div>
        </div>
        <div class="usage-kpi">
          <div class="usage-kpi-num">${filesCount}</div>
          <div class="usage-kpi-label">置顶与专题文件</div>
        </div>
        ${
          hasCost
            ? `<div class="usage-kpi">
                <div class="usage-kpi-num cost">${esc(formatCurrency(totals.displayCost, sym))}${totals.hasUnpricedTokens ? "+" : ""}</div>
                <div class="usage-kpi-label">等效价格消耗</div>
              </div>`
            : ""
        }
      </div>
    </div>

    <div class="settings-section">
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">
        <span style="font-weight:600;font-size:13px;">Token</span>
        <span class="tabular" style="font-weight:600;font-size:13px;">${esc(formatCompactTokens(totals.totalTokens))}</span>
      </div>
      ${renderStackedTokenBar(totals)}
      ${
        totals.subagentCount > 0 || u?.sqliteBacked
          ? `<div class="tiny">${totals.subagentCount > 0 ? `含 ${totals.subagentCount} 个关联子代理` : ""}${totals.subagentCount > 0 && u?.sqliteBacked ? " · " : ""}${u?.sqliteBacked ? "已与 usage-monitor SQLite 对账" : ""}</div>`
          : ""
      }
    </div>

    <div class="settings-section">
      ${
        items.length === 0
          ? `<div class="tiny" style="padding:10px 0;">暂无已记录的讨论串 Token 用量。</div>`
          : `
        <table class="usage-table">
          <thead>
            <tr>
              <th>讨论串</th>
              <th class="num">Token</th>
              <th class="num">占比</th>
              ${hasCost ? `<th class="num">费用</th>` : ""}
            </tr>
          </thead>
          <tbody>
            ${visibleItems
              .map((it) => {
                const sub = Number(it.subagentCount || 0);
                const costCell = hasCost
                  ? `<td class="num">${
                      it.displayCost !== null
                        ? it.hasUnpricedTokens && Number(it.displayCost) === 0
                          ? `<span style="color:var(--amber);">未计费</span>`
                          : `<span style="color:var(--accent-fg);font-weight:500;">${esc(formatCurrency(it.displayCost, sym))}${it.hasUnpricedTokens ? "+" : ""}</span>`
                        : "—"
                    }</td>`
                  : "";
                return `
                <tr>
                  <td>
                    ${
                      it.threadId
                        ? `<span class="usage-link" data-act="open-thread" data-tid="${esc(it.threadId)}">${esc(it.title)}</span>`
                        : `<span style="font-weight:500;">${esc(it.title)}</span>`
                    }
                    ${sub > 0 ? `<span class="tiny" style="margin-left:4px;">(+${sub} 子代理)</span>` : ""}
                    ${it.artifactCount > 0 ? `<span class="tiny" style="margin-left:4px;">· ${it.artifactCount} 产物</span>` : ""}
                  </td>
                  <td class="num">${esc(formatCompactTokens(it.totalTokens))}</td>
                  <td class="num" style="color:var(--fg-2);">${it.sharePct}%</td>
                  ${costCell}
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
        ${
          items.length > 8
            ? `<div><button class="xs ghost" data-act="toggle-usage-show-all">${state.usageShowAll ? "收起列表" : `再显示 ${items.length - 8} 个`}</button></div>`
            : ""
        }`
      }
    </div>`;
}

function renderMemoryAndSettingsTab(proj) {
  const cfg = proj.config;
  const instr = proj.instructions || { content: "", chars: 0, limitChars: 16000 };
  const mem = proj.memory || { index: { bytes: 0, softLimitBytes: 16384, level: "ok", content: "" }, topics: [] };
  const pct = Math.min(100, Math.round((mem.index.bytes / Math.max(1, mem.index.softLimitBytes)) * 100));
  const enabledRoutines = (proj.routines || []).filter((r) => r.enabled).length;

  const navItems = [
    { id: "memory", label: "记忆与指令", icon: "brain" },
    { id: "routines", label: `定时巡查${enabledRoutines ? ` (${enabledRoutines})` : ""}`, icon: "clock" },
    { id: "usage", label: "使用情况", icon: "barChart" },
    { id: "general", label: "通用与模型", icon: "sliders" },
    { id: "env", label: "环境与目录", icon: "folder" },
    { id: "advanced", label: "高级与提醒", icon: "shield" }
  ];

  const instrText =
    state.drafts.instructionsKey === state.activeKey && state.drafts.instructions !== null
      ? state.drafts.instructions
      : instr.content;
  const instrDirty =
    state.drafts.instructionsKey === state.activeKey &&
    state.drafts.instructions !== null &&
    state.drafts.instructions !== instr.content;

  let body = "";
  if (state.settingsSubTab === "memory") {
    const levelBadge =
      mem.index.level === "over_limit"
        ? `<span class="badge soft-red">已超上限</span>`
        : mem.index.level === "almost_full"
          ? `<span class="badge soft-amber">即将写满</span>`
          : `<span class="badge soft-green">健康</span>`;

    body = `
      <h2 class="settings-heading">记忆与指令</h2>

      <div class="settings-section">
        <div class="settings-section-title">
          <span>项目指令 (instructions.md)</span>
          <div style="display:flex;align-items:center;gap:6px;">
            ${instrDirty ? `<span class="badge soft-amber">未保存</span>` : ""}
            <span class="tiny char-count">${instrText.length.toLocaleString()} / ${(instr.limitChars || 16000).toLocaleString()}</span>
          </div>
        </div>
        <div class="tiny" style="margin-top:-6px;">类似 CLAUDE.md：每个新讨论串与协调者都会自动读取并遵循。</div>
        <textarea id="ed-instructions" class="input-soft" data-sync-rev="${state.instrSyncRev}" rows="6" placeholder="编写本项目的全局约定、技术栈规范或工作流要求…">${esc(instrText)}</textarea>
        <div style="display:flex;justify-content:flex-end;">
          <button class="xs primary" data-act="save-instructions" ${state.busyActions.has("save-instructions") ? "disabled" : ""}>${state.busyActions.has("save-instructions") ? "保存中…" : "保存指令"}</button>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-title">
          <span>自动记忆</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <button class="xs ghost" data-act="slim-memory">让协调者瘦身</button>
          </div>
        </div>
        <div class="tiny" style="margin-top:-6px;">所有讨论串都会自动同步最新记忆索引与增量 Diff。</div>
        <div class="mem-row">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;">
            <span class="mem-link" data-act="edit-memory-index">MEMORY.md</span>
            ${levelBadge}
          </div>
          <span class="tiny tabular">${formatBytes(mem.index.bytes)} / ${formatBytes(mem.index.softLimitBytes)}</span>
        </div>
        <div class="meter"><div class="meter-fill ${mem.index.level}" style="width:${pct}%"></div></div>
      </div>

      <div class="settings-section">
        <div class="settings-section-title">
          <span>专题记忆文件 · ${mem.topics.length}</span>
          <button class="xs soft-btn" data-act="toggle-new-topic">${ic("plus", 12)} 新建专题</button>
        </div>
        ${
          state.showNewTopic
            ? `
          <div class="drawer" data-key="drawer-new-topic">
            <input type="text" id="new-topic-name" placeholder="专题文件名，如：architecture-notes.md" />
            <textarea id="new-topic-body" rows="3" placeholder="写入专题记忆正文…"></textarea>
            <div style="display:flex;justify-content:flex-end;gap:6px;">
              <button class="xs ghost" data-act="toggle-new-topic">取消</button>
              <button class="xs primary" data-act="submit-new-topic" ${state.busyActions.has("submit-new-topic") ? "disabled" : ""}>保存专题</button>
            </div>
          </div>`
            : ""
        }
        ${
          mem.topics.length === 0
            ? `<div class="tiny" style="padding:6px 2px;">暂无专题记忆文件。</div>`
            : `<div>
                ${mem.topics
                  .map((t) => {
                    const delKey = `topic:${t.filename}`;
                    const confirming = state.confirmDeleteKey === delKey;
                    return `
                  <div class="mem-row" data-key="top-${esc(t.filename)}">
                    <span class="mem-link" data-act="edit-topic" data-name="${esc(t.filename)}">${esc(t.filename)}</span>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                      <span class="tiny tabular">${formatBytes(t.bytes)} · ${relTime(t.updatedAt)}</span>
                      ${
                        confirming
                          ? `<button class="xs danger" data-act="del-topic" data-name="${esc(t.filename)}">确认删除</button>
                             <button class="xs ghost" data-act="cancel-confirm-delete">取消</button>`
                          : `<button class="icon-btn sm" data-act="ask-confirm-delete" data-delkey="${esc(delKey)}" title="删除专题" aria-label="删除专题">${ic("trash", 13)}</button>`
                      }
                    </div>
                  </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>

      ${(() => {
        const cust = proj.customizations || { rules: [], skills: [] };
        const rules = Array.isArray(cust.rules) ? cust.rules : [];
        const skills = Array.isArray(cust.skills) ? cust.skills : [];
        const totalCust = rules.length + skills.length;
        return `
      <div class="settings-section">
        <div class="settings-section-title">
          <span>项目 Rules & Skills · ${totalCust}</span>
          <button class="xs soft-btn" data-act="toggle-new-rule">${ic("plus", 12)} 新建规则</button>
        </div>
        <div class="tiny" style="margin-top:-6px;">统一查看与编辑项目根 <code>AGENTS.md</code> / <code>GEMINI.md</code>、<code>.agents/rules/*.md</code> 与 <code>.agents/skills/*/SKILL.md</code>。</div>
        ${
          state.showNewRule
            ? `
          <div class="drawer" data-key="drawer-new-rule">
            <input type="text" id="new-rule-name" placeholder="规则文件名，如：code-style.md（保存到 .agents/rules/）" />
            <textarea id="new-rule-body" rows="4" placeholder="编写项目规则内容（Markdown）…"></textarea>
            <div style="display:flex;justify-content:flex-end;gap:6px;">
              <button class="xs ghost" data-act="toggle-new-rule">取消</button>
              <button class="xs primary" data-act="submit-new-rule" ${state.busyActions.has("submit-new-rule") ? "disabled" : ""}>${state.busyActions.has("submit-new-rule") ? "保存中…" : "保存规则"}</button>
            </div>
          </div>`
            : ""
        }
        ${
          totalCust === 0
            ? `<div class="tiny" style="padding:6px 2px;">未发现项目级 Rules 或 Skills。点击右上角「+ 新建规则」即可快速创建。</div>`
            : `<div>
                ${rules
                  .map(
                    (r) => `
                  <div class="cust-row" data-key="rule-${esc(r.path)}">
                    <div class="cust-left">
                      ${ic("book", 14)}
                      <div class="cust-info">
                        <div class="cust-title-row">
                          <span class="mem-link" data-act="edit-customization" data-path="${esc(r.path)}" data-name="${esc(r.relPath || r.name)}" data-kind="rule">${esc(r.name)}</span>
                          <span class="badge soft-blue">Rule</span>
                        </div>
                        <div class="cust-sub" title="${esc(r.relPath || r.path)}">${esc(r.relPath || r.path)}</div>
                      </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                      <span class="tiny tabular">${formatBytes(r.bytes)}${r.updatedAt ? ` · ${relTime(r.updatedAt)}` : ""}</span>
                      <button class="xs ghost" data-act="edit-customization" data-path="${esc(r.path)}" data-name="${esc(r.relPath || r.name)}" data-kind="rule">编辑</button>
                    </div>
                  </div>`
                  )
                  .join("")}
                ${skills
                  .map(
                    (s) => `
                  <div class="cust-row" data-key="skill-${esc(s.path)}">
                    <div class="cust-left">
                      ${ic("sparkles", 14)}
                      <div class="cust-info">
                        <div class="cust-title-row">
                          <span class="mem-link" data-act="edit-customization" data-path="${esc(s.path)}" data-name="${esc(s.relPath || s.name)}" data-kind="skill">${esc(s.name)}</span>
                          <span class="badge soft-teal">Skill</span>
                        </div>
                        <div class="cust-sub" title="${esc(s.description || s.relPath || s.path)}">${esc(s.description || s.relPath || s.path)}</div>
                      </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                      <span class="tiny tabular">${formatBytes(s.bytes)}${s.updatedAt ? ` · ${relTime(s.updatedAt)}` : ""}</span>
                      <button class="xs ghost" data-act="edit-customization" data-path="${esc(s.path)}" data-name="${esc(s.relPath || s.name)}" data-kind="skill">编辑</button>
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      </div>`;
      })()}`;
  } else if (state.settingsSubTab === "routines") {
    const routines = proj.routines || [];
    const editingR = state.editingRoutineId ? routines.find((r) => r.id === state.editingRoutineId) : null;
    body = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <h2 class="settings-heading">定时巡查</h2>
        <button class="xs primary pill" data-act="toggle-new-routine">${state.showNewRoutine ? "收起" : `${ic("plus", 12)} 新建巡查`}</button>
      </div>
      <div class="tiny" style="margin-top:-10px;">由本地 hub-daemon 按本机时区每分钟自动触发（5 段 Cron：分 时 日 月 周）。项目暂停时自动跳过。</div>

      ${
        state.showNewRoutine
          ? `
        <div class="drawer" data-key="drawer-routine">
          <div class="card-title">
            <span>${editingR ? `编辑例程：${esc(editingR.name)}` : "新建项目定时巡查"}</span>
            <button class="icon-btn sm" data-act="toggle-new-routine" aria-label="关闭">${ic("x", 14)}</button>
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
            ${renderModelPicker("rt-model", "rt-model-custom", editingR?.model || "", "新串模型：沿用项目默认", cfg.models?.customPresets || [])}
          </div>
          <textarea id="rt-prompt" rows="3" placeholder="到点时要执行的自包含巡查指令…">${esc(editingR?.prompt || "")}</textarea>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button class="xs ghost" data-act="toggle-new-routine">取消</button>
            <button class="xs primary" data-act="save-routine" ${state.busyActions.has("save-routine") ? "disabled" : ""}>${editingR ? "保存修改" : "创建巡查"}</button>
          </div>
        </div>`
          : ""
      }

      ${
        routines.length === 0
          ? `<div class="card soft tiny" style="text-align:center;padding:20px;">暂无定时巡查。点击右上角「新建巡查」配置自动巡检或定期汇报。</div>`
          : routines
              .map((r) => {
                const delKey = `routine:${r.id}`;
                const confirming = state.confirmDeleteKey === delKey;
                return `
              <div class="card" data-key="rt-${esc(r.id)}">
                <div class="card-title">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>${esc(r.name)}</span>
                    <span class="badge soft-blue">${esc(r.cron)}</span>
                    <span class="badge soft-gray">${r.target === "new_thread" ? `新讨论串${r.model && r.model !== "inherit" ? ` · ${esc(formatModelLabel(r.model, { compact: true }))}` : ""}` : "唤醒协调者"}</span>
                  </div>
                  <button class="toggle-switch ${r.enabled ? "on" : ""}" data-act="toggle-routine-enabled" data-rid="${esc(r.id)}" role="switch" aria-checked="${r.enabled ? "true" : "false"}" title="${r.enabled ? "已启用，点击停用" : "已停用，点击启用"}"></button>
                </div>
                <div class="muted" style="white-space:pre-wrap;margin-bottom:10px;">${esc(r.prompt)}</div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <span class="tiny">${r.lastRunAt ? `上次运行：${relTime(r.lastRunAt)}` : "尚未运行"}</span>
                  <div style="display:flex;gap:5px;align-items:center;">
                    <button class="xs soft-btn" data-act="run-routine" data-rid="${esc(r.id)}" ${state.busyActions.has(`run-rt:${r.id}`) ? "disabled" : ""}>${ic("play", 11)} 立即试跑</button>
                    <button class="xs ghost" data-act="edit-routine" data-rid="${esc(r.id)}">编辑</button>
                    ${
                      confirming
                        ? `<button class="xs danger" data-act="del-routine" data-rid="${esc(r.id)}">确认删除</button>
                           <button class="xs ghost" data-act="cancel-confirm-delete">取消</button>`
                        : `<button class="xs danger" data-act="ask-confirm-delete" data-delkey="${esc(delKey)}">删除</button>`
                    }
                  </div>
                </div>
              </div>`;
              })
              .join("")
      }`;
  } else if (state.settingsSubTab === "usage") {
    body = renderUsageSettingsSection(proj);
  } else if (state.settingsSubTab === "general") {
    const customPresets = cfg.models?.customPresets || [];
    body = `
      <h2 class="settings-heading">通用</h2>

      <div class="settings-section">
        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">项目名称</span>
            <span class="setting-row-desc">显示在侧边栏与顶部切换器</span>
          </div>
          <div class="setting-row-ctrl" style="width:240px;max-width:100%;">
            <input type="text" id="set-name" class="input-soft" value="${esc(cfg.name)}" />
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;padding:10px 0;border-bottom:1px solid var(--bd);">
          <label class="setting-row-label" for="set-desc">项目目标简介</label>
          <textarea id="set-desc" class="input-soft" rows="2" placeholder="简述这个项目的目标和范围…">${esc(cfg.description || "")}</textarea>
        </div>

        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">协调者默认模型</span>
            <span class="setting-row-desc">建议轻量高速模型（不含重型编排器）</span>
          </div>
          <div class="setting-row-ctrl" style="width:240px;max-width:100%;">
            ${renderModelPicker("set-coord-model", "set-coord-model-custom", cfg.models?.coordinator || "", "继承当前", customPresets, { includeOrchestrator: false })}
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">讨论串默认派发模型</span>
            <span class="setting-row-desc">派发新任务时默认选用的模型或编排器</span>
          </div>
          <div class="setting-row-ctrl" style="width:240px;max-width:100%;">
            ${renderModelPicker("set-thread-model", "set-thread-model-custom", cfg.models?.threadDefault || "", "继承当前", customPresets, { includeOrchestrator: true })}
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:6px;">
          <span class="tiny">协调者会话 ID：<code>${esc(cfg.coordinatorConversationId || "未绑定")}</code></span>
          <button class="xs primary" data-act="save-general" ${state.busyActions.has("save-general") ? "disabled" : ""}>保存设置</button>
        </div>
      </div>`;
  } else if (state.settingsSubTab === "env") {
    const dirs = cfg.linkedDirs || [];
    body = `
      <h2 class="settings-heading">环境与目录</h2>
      <div class="tiny" style="margin-top:-10px;">.project-hub 隐藏目录保存在标记为「默认」的本地文件夹中。</div>

      <div>
        ${dirs
          .map((d) => {
            const delKey = `linked:${d.path}`;
            const confirming = state.confirmDeleteKey === delKey;
            return `
          <div class="file-row" data-key="env-${esc(d.path)}">
            <div class="file-left" data-act="browse-dir-jump" data-path="${esc(d.path)}">
              ${ic("folder", 15)}
              <div style="min-width:0;flex:1;">
                <div class="file-name">${esc(d.label)} ${d.isDefault ? `<span class="badge soft-blue" style="margin-left:4px;">默认</span>` : ""}</div>
                <div class="file-sub">${esc(d.path)}</div>
              </div>
            </div>
            <div class="file-right">
              ${
                !d.isDefault
                  ? confirming
                    ? `<button class="xs danger" data-act="remove-linked-dir" data-path="${esc(d.path)}">确认移除</button>
                       <button class="xs ghost" data-act="cancel-confirm-delete">取消</button>`
                    : `<button class="xs danger" data-act="ask-confirm-delete" data-delkey="${esc(delKey)}">移除</button>`
                  : ""
              }
            </div>
          </div>`;
          })
          .join("")}
      </div>

      <div class="row" style="margin-top:4px;">
        <input type="text" id="add-linked-path" class="input-soft" placeholder="添加本地文件夹绝对路径，如 /path/to/data 或 D:\\Data" />
        <button class="xs no-grow" data-act="browse-native-input" data-target="add-linked-path" data-title="选择要关联的本地文件夹">${ic("folder", 13)} 选择</button>
        <button class="xs primary no-grow" data-act="add-linked-dir">${ic("plus", 12)} 添加</button>
      </div>`;
  } else {
    const allowStr = (cfg.crossProjectReadAllowlist || []).join(", ");
    const prefs = state.snapshot?.daemon?.overlayPrefs || { visible: true, muted: false };
    const plat = state.snapshot?.daemon?.platform || "win32";
    const isMac = plat === "darwin";
    const isWin = plat === "win32";
    const upd = state.snapshot?.pluginUpdate || {};
    const curV = upd.currentVersion || state.snapshot?.version || UI_VERSION;
    const latV = upd.latestVersion || curV;
    const hasUpd = Boolean(upd.hasUpdate);
    const busyUpd = Boolean(state.installingUpdate || upd.updating);
    const checkedStr = upd.checkedAtMs > 0 ? `上次检查：${relTime(new Date(upd.checkedAtMs).toISOString())}` : "尚未检查";
    const unregKey = `unregister:${cfg.key}`;
    const confirmingUnreg = state.confirmDeleteKey === unregKey;
    const gr = cfg.guardrails || {};
    const enforceScopeLock = gr.enforceScopeLock !== false;
    const confirmDangerous = Boolean(gr.confirmDangerousCommands);
    const blockedPathsStr = (gr.blockedPaths || []).join(", ");
    const qg = cfg.qualityGate || {};
    const qgEnabled = Boolean(qg.enabled);
    const qgCommand = qg.command || "";
    const qgMaxRetries = Math.min(5, Math.max(1, Number(qg.maxRetries ?? 2) || 2));

    body = `
      <h2 class="settings-heading">高级与提醒</h2>

      <div class="settings-section">
        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">暂停项目</span>
            <span class="setting-row-desc">暂停期间，讨论串完成或定时巡查不会自动唤醒协调者</span>
          </div>
          <div class="setting-row-ctrl">
            <button class="toggle-switch ${cfg.paused ? "on" : ""}" data-act="toggle-pause" role="switch" aria-checked="${cfg.paused ? "true" : "false"}"></button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">已解决讨论串自动归档</span>
            <span class="setting-row-desc">标记「已解决」后自动归档原生侧栏对话，重新打开时自动恢复</span>
          </div>
          <div class="setting-row-ctrl">
            ${
              cfg.archiveResolvedThreads !== false
                ? `<button class="xs ghost" data-act="reconcile-resolved-archives" ${state.reconcilingArchives ? "disabled" : ""}>${state.reconcilingArchives ? "对齐中…" : "对齐归档"}</button>`
                : ""
            }
            <button class="toggle-switch ${cfg.archiveResolvedThreads !== false ? "on" : ""}" data-act="toggle-archive-resolved" role="switch" aria-checked="${cfg.archiveResolvedThreads !== false ? "true" : "false"}"></button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">${isMac ? "macOS 菜单栏状态图标与提醒" : isWin ? "Windows 托盘图标与提醒" : "桌面系统通知"}</span>
            <span class="setting-row-desc">讨论串进入等待处理或异常状态时脉冲提示与系统通知</span>
          </div>
          <div class="setting-row-ctrl" style="flex-wrap:wrap;justify-content:flex-end;">
            ${isWin || isMac ? `<button class="xs ghost" data-act="tray-cmd" data-cmd="${prefs.visible ? "hide" : "show"}">${prefs.visible ? "隐藏图标" : "显示图标"}</button>` : ""}
            <button class="xs ghost" data-act="tray-cmd" data-cmd="${prefs.muted ? "unmute" : "mute"}">${prefs.muted ? "恢复声音" : "静音"}</button>
            <button class="xs soft-btn" data-act="tray-cmd" data-cmd="test_alert">测试提醒</button>
          </div>
        </div>
      </div>

      <div class="card" id="guardrails-gate-card">
        <div class="card-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">${ic("shield", 14)} 安全护栏与自动质检门禁</span>
          <span class="badge ${qgEnabled ? "soft-green" : "soft-gray"}">${qgEnabled ? "门禁已启" : "护栏就绪"}</span>
        </div>

        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">并行讨论串 scopePaths 防冲突锁</span>
            <span class="setting-row-desc">PreToolUse 引擎级硬拦截：阻止讨论串修改负责范围外或其他运行中线程占用的文件</span>
          </div>
          <div class="setting-row-ctrl">
            <button id="toggle-scope-lock-btn" class="toggle-switch ${enforceScopeLock ? "on" : ""}" data-act="toggle-scope-lock" role="switch" aria-checked="${enforceScopeLock ? "true" : "false"}"></button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row-info">
            <span class="setting-row-label">高危终端命令强制二次确认</span>
            <span class="setting-row-desc">执行 rm -rf、git push --force、git reset --hard、DROP TABLE 等命令前强制弹窗确认</span>
          </div>
          <div class="setting-row-ctrl">
            <button id="toggle-confirm-dangerous-btn" class="toggle-switch ${confirmDangerous ? "on" : ""}" data-act="toggle-confirm-dangerous" role="switch" aria-checked="${confirmDangerous ? "true" : "false"}"></button>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:5px;padding:10px 0;border-bottom:1px solid var(--bd);">
          <label class="setting-row-label" for="set-blocked-paths">禁止改动路径（逗号分隔）</label>
          <span class="setting-row-desc">所有讨论串均禁止编辑或删除匹配这些路径前缀或文件名的敏感路径</span>
          <input type="text" id="set-blocked-paths" class="input-soft" data-sync-rev="${state.guardrailsSyncRev}" value="${esc(blockedPathsStr)}" placeholder="例如：.env, secrets/, deploy/prod.yaml" />
        </div>

        <div class="setting-row" style="border-bottom:none;padding-bottom:6px;">
          <div class="setting-row-info">
            <span class="setting-row-label">完工自动质检门禁 (Quality Gate)</span>
            <span class="setting-row-desc">讨论串修改代码并收尾时自动运行验收命令；失败则携带报错强制续跑修复</span>
          </div>
          <div class="setting-row-ctrl">
            <button id="toggle-quality-gate-btn" class="toggle-switch ${qgEnabled ? "on" : ""}" data-act="toggle-quality-gate" role="switch" aria-checked="${qgEnabled ? "true" : "false"}"></button>
          </div>
        </div>

        <div class="qg-fields" style="padding:4px 0 10px;">
          <div class="qg-field cmd">
            <label class="tiny" for="set-qg-command">验收命令</label>
            <input type="text" id="set-qg-command" class="input-soft" data-sync-rev="${state.guardrailsSyncRev}" value="${esc(qgCommand)}" placeholder="例如：npm test 或 npm run build" />
          </div>
          <div class="qg-field retries">
            <label class="tiny" for="set-qg-max-retries">最大修复重试 (1-5)</label>
            <input type="number" id="set-qg-max-retries" class="input-soft tabular" data-sync-rev="${state.guardrailsSyncRev}" min="1" max="5" value="${qgMaxRetries}" />
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;">
          <span class="tiny">${qgEnabled && !qgCommand.trim() ? "提示：请填写验收命令并点击保存以激活自动质检。" : "仅在讨论串实际改动文件或运行命令后触发，纯问答零开销。"}</span>
          <button class="xs primary" data-act="save-guardrails-gate" ${state.busyActions.has("save-guardrails-gate") ? "disabled" : ""}>${state.busyActions.has("save-guardrails-gate") ? "保存中…" : "保存护栏与门禁"}</button>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-title"><span>跨项目只读访问权限</span></div>
        <div class="tiny" style="margin-top:-6px;">允许列出的项目 Key 只读查询本项目的 MEMORY.md、讨论串摘要和总览看板（填 * 允许全部，逗号分隔）。</div>
        <div class="row">
          <input type="text" id="set-cross-allow" class="input-soft" value="${esc(allowStr)}" placeholder="例如：backend-api, docs-site" />
          <button class="xs primary no-grow" data-act="save-cross-allow">保存</button>
        </div>
      </div>

      ${
        cfg.antigravityProjectId
          ? `
        <div class="settings-section">
          <div class="settings-section-title"><span>升级旧项目 · 收编原生历史对话</span></div>
          <div class="tiny" style="margin-top:-6px;">幂等扫描当前原生项目下所有未纳管的旧对话并转为受追踪讨论串。</div>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
            <input type="checkbox" id="sync-include-archived" style="width:auto;" />
            <span>同时导入已归档的旧对话（自动归入「已解决」）</span>
          </label>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button class="xs" data-act="sync-native-threads" ${state.syncingLegacy ? "disabled" : ""}>${state.syncingLegacy ? "正在导入…" : "仅导入历史对话"}</button>
            <button class="xs primary" data-act="sync-native-and-summarize" ${state.syncingLegacy ? "disabled" : ""}>${state.syncingLegacy ? "正在导入…" : "导入并提炼 MEMORY.md"}</button>
          </div>
        </div>`
          : ""
      }

      <div class="card" id="update-card">
        <div class="card-title">
          <span>插件版本与在线热更新</span>
          <span class="badge ${hasUpd ? "soft-green" : "soft-gray"}">${hasUpd ? `新版本 v${esc(latV)}` : `v${esc(curV)}`}</span>
        </div>
        <div class="tiny" style="margin-bottom:8px;">当前 <code>v${esc(curV)}</code> · 最新 <code>v${esc(latV)}</code> · ${esc(checkedStr)}</div>
        ${upd.error ? `<div class="tiny" style="color:var(--red);margin-bottom:6px;">检查异常：${esc(upd.error)}</div>` : ""}
        ${
          hasUpd && upd.releaseNotes
            ? `<div class="muted" style="font-size:11.5px;white-space:pre-wrap;background:var(--bg-2);padding:8px 10px;border-radius:8px;margin-bottom:10px;max-height:96px;overflow:auto;">${esc(upd.releaseNotes)}</div>`
            : ""
        }
        <div class="setting-row" style="padding:6px 0 10px;">
          <span class="tiny" style="color:var(--fg-2);">检测到新版本时自动下载安装并热重启</span>
          <button class="toggle-switch ${upd.autoInstallUpdates ? "on" : ""}" data-act="toggle-auto-update" role="switch" aria-checked="${upd.autoInstallUpdates ? "true" : "false"}"></button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:8px;">
          <button class="xs" data-act="check-update" ${state.checkingUpdate || busyUpd ? "disabled" : ""}>${state.checkingUpdate ? "检查中…" : "检查更新"}</button>
          ${hasUpd ? `<button class="xs primary" data-act="install-update" ${busyUpd ? "disabled" : ""}>${busyUpd ? "安装中…" : `一键热更新至 v${esc(latV)}`}</button>` : ""}
          <button class="xs ghost" data-act="open-ext-link" data-url="${esc(upd.releaseUrl || "https://github.com/TheMGVA/antigravity-project-hub/releases/latest")}">${ic("externalLink", 12)} Release 页面</button>
        </div>
      </div>

      <div class="setting-row" style="padding-top:12px;">
        <div class="setting-row-info">
          <span class="setting-row-label" style="color:var(--red);">取消接入此项目</span>
          <span class="setting-row-desc">仅从列表移除登记与会话映射，不会删除本地文件夹与 .project-hub 里的任何文件</span>
        </div>
        <div class="setting-row-ctrl">
          ${
            confirmingUnreg
              ? `<button class="xs danger" data-act="confirm-unregister-proj" ${state.busyActions.has("confirm-unregister-proj") ? "disabled" : ""}>确认移除</button>
                 <button class="xs ghost" data-act="cancel-confirm-delete">取消</button>`
              : `<button class="xs danger" data-act="ask-confirm-delete" data-delkey="${esc(unregKey)}">移除项目</button>`
          }
        </div>
      </div>`;
  }

  const canMessageCoord = Boolean(state.caps?.message || cfg.coordinatorConversationId);
  return `
    <div class="settings-layout" data-key="view-settings">
      <nav class="settings-rail" aria-label="设置分类">
        ${navItems
          .map(
            (n) => `
          <button class="settings-nav-item ${state.settingsSubTab === n.id ? "active" : ""}" data-act="set-subtab" data-sub="${n.id}">
            ${ic(n.icon, 14)}
            <span>${esc(n.label)}</span>
          </button>`
          )
          .join("")}
      </nav>

      <div class="settings-subtabs-mobile">
        ${navItems
          .map(
            (n) => `
          <button class="underline-tab ${state.settingsSubTab === n.id ? "active" : ""}" data-act="set-subtab" data-sub="${n.id}">
            ${esc(n.label)}
          </button>`
          )
          .join("")}
      </div>

      <div class="settings-pane">
        <div class="settings-scroll" id="settings-scroll-body">
          <div class="settings-inner">${body}</div>
        </div>
        ${
          state.settingsSubTab === "memory"
            ? `
          <div class="sticky-pill-wrap">
            <div class="sticky-pill-box">
              <input
                type="text"
                id="nl-mem-input"
                placeholder="${canMessageCoord ? "用自然语言修改记忆，例如：归档已完成结论到专题文件…" : "请先绑定协调者以使用自然语言改记忆"}"
                ${canMessageCoord ? "" : "disabled"}
              />
              <button class="primary sticky-pill-send" data-act="send-nl-mem" title="发送给协调者" aria-label="发送记忆指令" ${canMessageCoord ? "" : "disabled"}>${ic("arrowUp", 14)}</button>
            </div>
          </div>`
            : ""
        }
      </div>
    </div>`;
}

// ============================================================================
// VIEW 5: LIVE INTERACTIVE DASHBOARD TAB
// ============================================================================

function renderDashboardTab(proj, dashId) {
  const cacheKey = getDashCacheKey(proj.config.key, dashId);
  const dash = state.dashboardsById[cacheKey];
  const dashErr = state.dashErrorsById[cacheKey];

  if (!dash) {
    if (dashErr) {
      return `
        <div class="view-body" data-key="view-dash-err">
          <div class="empty-state">
            <div class="empty-state-icon">${ic("alertTriangle", 18)}</div>
            <h3>看板加载失败</h3>
            <p>${esc(dashErr)}</p>
            <button class="xs primary" data-act="retry-dash" data-did="${esc(dashId)}">重试加载</button>
          </div>
        </div>`;
    }
    return `
      <div class="view-body" data-key="view-dash-skel">
        <div class="view-inner wide">
          <div class="skel" style="height:26px;width:220px;margin-bottom:10px;"></div>
          <div class="skel" style="height:14px;width:320px;margin-bottom:16px;"></div>
          <div class="dash-grid">
            <div class="skel" style="height:140px;border-radius:12px;"></div>
            <div class="skel" style="height:140px;border-radius:12px;"></div>
          </div>
        </div>
      </div>`;
  }

  const sections = dash.sections || [];
  const activeSecId = sections.some((s) => s.id === state.activeDashSection)
    ? state.activeDashSection
    : sections[0]?.id || null;
  const activeSec = sections.find((s) => s.id === activeSecId);
  const canMessageCoord = Boolean(state.caps?.message || proj.config.coordinatorConversationId);

  return `
    <div class="view-body" id="dash-view-body" data-key="view-dash-${esc(dashId)}">
      <div class="view-inner wide">
        <div class="dash-header">
          <h1 class="dash-title">${esc(dash.title)}</h1>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:6px;">
            <span class="live-pill">● 实时连接</span>
            <span class="tiny tabular">v${dash.version} · 更新于 ${relTime(dash.updatedAt)}</span>
          </div>
          ${dash.subtitle ? `<div class="muted">${esc(dash.subtitle)}</div>` : ""}
          ${
            (dash.tags || []).length > 0
              ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:7px;">${dash.tags.map((tg) => `<span class="badge soft-gray">${esc(tg)}</span>`).join("")}</div>`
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
                const cls = d !== null && d < 0 ? "overdue" : d !== null && d <= 3 ? "urgent" : "";
                return `
                <div class="ms-card ${cls}">
                  <div class="tiny">${esc(m.label)}</div>
                  <div class="ms-days">${esc(formatDaysLabel(d))}</div>
                  <div class="tiny">${esc(m.date || "")} ${esc(m.note || "")}</div>
                </div>`;
              })
              .join("")}
          </div>`
            : ""
        }

        <div class="dash-tabs" role="tablist">
          ${sections
            .map(
              (s) => `
            <button class="underline-tab ${s.id === activeSecId ? "active" : ""}" data-act="dash-sec" data-sec="${esc(s.id)}" role="tab" aria-selected="${s.id === activeSecId}">
              ${esc(s.title)} <span class="tiny tabular">(${(s.cards || []).length})</span>
            </button>`
            )
            .join("")}
        </div>

        ${activeSec?.description ? `<div class="muted" style="margin-bottom:12px;">${esc(activeSec.description)}</div>` : ""}

        <div class="dash-grid">
          ${
            (activeSec?.cards || []).length === 0
              ? `<div class="card soft tiny">该分区暂无卡片，可在协调者对话中调用 <code>hub_dashboard_upsert</code> 更新。</div>`
              : (activeSec?.cards || [])
                  .map(
                    (c) => `
                  <div class="dash-card" data-key="dc-${esc(c.id)}">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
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
                      <label class="chk-row ${chk.done ? "done" : ""}" data-key="chk-${esc(c.id)}-${esc(chk.id)}">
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
    </div>

    <div class="sticky-pill-wrap">
      <div class="sticky-pill-box" style="max-width:1120px;">
        <input
          type="text"
          id="dash-comment-input"
          placeholder="${canMessageCoord ? `告诉协调者您希望在「${esc(dash.title)}」里更新什么…` : "请先绑定协调者以向看板留言"}"
          ${canMessageCoord ? "" : "disabled"}
        />
        <button class="primary sticky-pill-send" data-act="send-dash-comment" data-title="${esc(dash.title)}" title="发送" aria-label="发送留言" ${canMessageCoord ? "" : "disabled"}>${ic("arrowUp", 14)}</button>
      </div>
    </div>`;
}

// ============================================================================
// VIEW 6: PROJECTS DIRECTORY (2-Column Pastel-Icon Grid)
// ============================================================================

function renderProjectsDirectoryView() {
  const projects = state.snapshot?.projects || [];
  const q = state.searchDirectory.trim().toLowerCase();
  const filtered = q
    ? projects.filter(
        (p) =>
          (p.name || "").toLowerCase().includes(q) ||
          (p.defaultDir || "").toLowerCase().includes(q) ||
          (p.description || "").toLowerCase().includes(q)
      )
    : projects;

  return `
    <div class="view-body" data-key="view-directory">
      <div class="view-inner" style="max-width:740px;">
        <div class="dir-header">
          <h1 class="dir-title">项目</h1>
          <div style="display:flex;align-items:center;gap:8px;flex:1;justify-content:flex-end;min-width:200px;">
            <div class="search-box" style="max-width:220px;">
              ${ic("search", 13, "search-ic")}
              <input type="search" id="search-directory" value="${esc(state.searchDirectory)}" placeholder="搜索项目…" />
            </div>
            <button class="primary pill" data-act="toggle-new-proj">${ic("plus", 13)} 新建项目</button>
          </div>
        </div>

        ${
          filtered.length === 0
            ? `<div class="empty-state">
                <div class="empty-state-icon">${ic("folder", 20)}</div>
                <h3>${q ? "没有匹配的项目" : "欢迎使用 Project Hub"}</h3>
                <p>${q ? "尝试换一个关键词搜索。" : "将本地文件夹接入为 Claude 风格的协调者工作台：双层记忆热同步、并行讨论串、多目录上下文与实时看板。"}</p>
                ${
                  !q
                    ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;">
                        <button class="primary pill" data-act="toggle-new-proj">${ic("plus", 13)} 初始化第一个项目</button>
                        <button class="soft-btn pill" data-act="open-guide">${ic("helpCircle", 13)} 30 秒上手指南</button>
                      </div>`
                    : ""
                }
              </div>`
            : `<div class="dir-grid">
                ${filtered
                  .map(
                    (p) => `
                  <button class="dir-card ${p.key === state.activeKey ? "active" : ""}" data-key="dir-card-${esc(p.key)}" data-act="select-proj" data-projkey="${esc(p.key)}">
                    <span class="proj-tile lg" style="--tile-color:${sanitizeColor(p.color)}">${renderProjectIconGlyph(p.icon, 18)}</span>
                    <div class="dir-card-body">
                      <div class="dir-card-name">${esc(p.name)}</div>
                      <div class="dir-card-path">${esc(p.defaultDir)}${p.updatedAt ? ` · ${relTime(p.updatedAt)}` : ""}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                      ${p.waitingCount > 0 ? `<span class="badge amber">${p.waitingCount}</span>` : ""}
                      ${p.workingCount > 0 ? `<span class="badge blue">${p.workingCount}</span>` : ""}
                      ${p.paused ? `<span class="badge soft-amber">已暂停</span>` : ""}
                    </div>
                  </button>`
                  )
                  .join("")}
              </div>`
        }
      </div>
    </div>`;
}

// ============================================================================
// MODAL PORTAL (New Project, File Preview, Memory Editor) — Works From EVERY View!
// ============================================================================

function isDetectedNativeBoundToDir(det, dirVal) {
  if (!det || det.alreadyRegisteredProject) return false;
  if (!det.defaultDir || !dirVal) return false;
  const normTarget = normalizeUiPath(dirVal);
  if (!normTarget) return false;
  const allowedDirs = [det.defaultDir, ...(det.linkedDirs || [])].map(normalizeUiPath).filter(Boolean);
  return allowedDirs.includes(normTarget);
}

function syncNewProjectDirBinding(dirVal, { autoUpdateName = false } = {}) {
  const det = state.detectedNative;
  const matched = isDetectedNativeBoundToDir(det, dirVal);
  const optsWrap = document.getElementById("np-native-options");
  const bindCb = document.getElementById("np-bind-coord");
  const importCb = document.getElementById("np-import-legacy");
  const badgeEl = document.getElementById("np-detect-badge");
  const linkedInp = document.getElementById("np-linked");
  const nameInp = document.getElementById("np-name");

  if (optsWrap) optsWrap.style.display = matched ? "flex" : "none";

  if (!matched) {
    if (bindCb) bindCb.checked = false;
    if (importCb) importCb.checked = false;
    const oldLinkedStr = (det?.linkedDirs || []).join(", ");
    if (linkedInp && oldLinkedStr && linkedInp.value.trim() === oldLinkedStr) {
      linkedInp.value = "";
    }
    if (autoUpdateName && dirVal && nameInp) {
      const base = pathBaseName(dirVal);
      const curName = nameInp.value.trim();
      if (base && (!curName || curName === det?.suggestedName || curName === state.lastAutoNpName)) {
        nameInp.value = base;
        state.lastAutoNpName = base;
      }
    }
    if (badgeEl) {
      if (String(dirVal || "").trim()) {
        badgeEl.innerHTML = `<span class="badge soft-gray">独立目录（将以新项目接入，不关联旧会话）</span>`;
      } else if (det?.alreadyRegisteredProject) {
        badgeEl.innerHTML = `<span class="tiny" style="color:var(--amber);">当前会话已属于「${esc(det.alreadyRegisteredProject.name)}」，请选择独立目录</span>`;
      } else {
        badgeEl.innerHTML = `<span class="tiny">可点击「选择」本机文件夹，或一键读取未接入的原生项目</span>`;
      }
    }
  } else {
    if (bindCb) bindCb.checked = true;
    if (importCb) importCb.checked = true;
    if (badgeEl) {
      badgeEl.innerHTML = det?.antigravityProjectId
        ? `<span class="badge soft-green">已识别未接入原生项目</span>`
        : `<span class="tiny">已读当前目录（未关联原生项目 ID）</span>`;
    }
  }
}

function renderWorktreeDiffLines(diffText) {
  const lines = String(diffText || "").replace(/\r\n/g, "\n").split("\n");
  return lines
    .map((line) => {
      const cls =
        line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") || line.startsWith("diff --git")
          ? "hunk"
          : line.startsWith("+")
            ? "add"
            : line.startsWith("-")
              ? "del"
              : "";
      return `<span class="diff-line${cls ? ` ${cls}` : ""}">${esc(line || " ")}</span>`;
    })
    .join("");
}

function renderGuideModal() {
  const tab = state.guideTab || "quickstart";
  let content = "";

  if (tab === "quickstart") {
    content = `
      <div class="guide-steps">
        <div class="guide-step-card">
          <span class="guide-step-num">1</span>
          <div class="guide-step-title">接入本地目录</div>
          <div class="guide-step-desc">点击顶部「+」或直接告诉对话接入当前项目，自动写入轻量 <code>.project-hub/</code>（不改动原代码）。</div>
        </div>
        <div class="guide-step-card">
          <span class="guide-step-num">2</span>
          <div class="guide-step-title">协调者总控台</div>
          <div class="guide-step-desc">置顶的 1 条轻量主对话充当项目参谋长：对齐需求、拆解并行任务、维护共享记忆与实时看板。</div>
        </div>
        <div class="guide-step-card">
          <span class="guide-step-num">3</span>
          <div class="guide-step-title">派发并行讨论串</div>
          <div class="guide-step-desc">编码、排查、调研等重活交给独立讨论串并行跑，可按需开启防冲突锁、Worktree 分支与 Goal/Workflow 模式。</div>
        </div>
        <div class="guide-step-card">
          <span class="guide-step-num">4</span>
          <div class="guide-step-title">自动验收沉淀记忆</div>
          <div class="guide-step-desc">讨论串完工后自动质检并回调协调者汇报，重要架构与结论自动沉淀进共享记忆并热同步给所有对话。</div>
        </div>
      </div>

      <div class="guide-callout">
        <div class="guide-callout-title">${ic("alertTriangle", 14)} 新手必看小贴士</div>
        <ul>
          <li><strong>如何让后台任务使用 <code>/goal</code>、<code>/swarm</code> 或 <code>/workflow</code>？</strong><br/>请勿在<strong>协调者</strong>输入框直接裸敲斜杠命令（那会作用于协调者自身对话）。直接用自然语言告诉协调者「派发一条启用 Goal / Swarm / Workflow 的讨论串」，或直接在面板的派发/追问栏勾选对应模式胶囊即可。</li>
          <li><strong>全事件驱动，平时安静不打扰</strong><br/>讨论串完工、遇到报错或需要你拍板时，系统会自动回调协调者并弹出桌面提醒，无需反复手动刷新或催进度；若需要每日早晚报或周期巡检，可在「记忆与设置 → 定时巡查」显式配置定时计划。</li>
        </ul>
      </div>`;
  } else if (tab === "features") {
    const feats = [
      {
        icon: "grid",
        title: "仿照 Claude Desktop 协调者项目",
        desc: "每个项目置顶 1 条轻量的协调者主对话负责沟通需求、拆分任务与汇总进展；写代码、查问题、跑测试的重活交给后台独立讨论串并行执行，主对话始终清爽不跑偏。"
      },
      {
        icon: "gitBranch",
        title: "多任务并行不打架（目录锁 + Worktree）",
        desc: "可为每条讨论串划定负责目录，越界或撞车会自动拦截；Git 项目还可一键开启独立 Worktree 分支和目录，互不干扰主工作区，完工在面板看彩色 Diff 再合并或清理。"
      },
      {
        icon: "shield",
        title: "完工自动验收 & Goal 闭环自查",
        desc: "可在项目设置里配一条验收命令（如 npm test），改完代码的讨论串完工前会自动验证，失败则带报错继续修；复杂任务还可开 Goal 闭环审校，或用 Swarm / Workflow 批量协作。"
      },
      {
        icon: "book",
        title: "跨对话共享记忆与规则管理",
        desc: "所有讨论串共用长期项目指令和双层共享记忆（MEMORY.md + 专题笔记），任意对话敲定的方案会自动同步到其他对话；项目里的 Rules 与 Skills 也能直接在面板查看和编辑。"
      },
      {
        icon: "eye",
        title: "进度看板、富媒体预览与面板追问",
        desc: "在侧栏或宽屏三栏里一眼看清所有讨论串，点开即可贴截图、继续追问；支持实时进度看板（打勾直接通知协调者）、图片/HTML/Markdown 原地预览与按串拆分的用量统计。"
      },
      {
        icon: "clock",
        title: "安静的桌面提醒与本地定时巡查",
        desc: "后台任务完工、报错或等你拍板时，Windows 任务栏与 macOS 菜单栏会自动提醒并亮出角标，平时不打扰；需要定时汇总或周期检查时，可按需配置本地定时巡查。"
      }
    ];
    content = `
      <div class="guide-feat-grid">
        ${feats
          .map(
            (f) => `
          <div class="guide-feat-card">
            <div class="guide-feat-head">
              <span class="guide-feat-icon">${ic(f.icon, 13)}</span>
              <span>${esc(f.title)}</span>
            </div>
            <div class="guide-step-desc">${esc(f.desc)}</div>
          </div>`
          )
          .join("")}
      </div>`;
  } else {
    content = `
      <div class="tiny" style="margin-top:-2px;">点击任意示例右上角「一键复制」，直接粘贴发送给项目协调者对话即可驱动对应能力：</div>
      <div class="guide-prompt-list">
        ${GUIDE_PROMPT_EXAMPLES.map(
          (ex, idx) => `
          <div class="guide-prompt-card" data-key="gp-${idx}">
            <div class="guide-prompt-head">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                <span class="badge soft-blue">${esc(ex.tag)}</span>
                <span style="font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ex.title)}</span>
              </div>
              <button class="xs soft-btn" data-act="copy-prompt-example" data-idx="${idx}">${ic("copy", 11)} 一键复制</button>
            </div>
            <div class="guide-prompt-text">${esc(ex.prompt)}</div>
          </div>`
        ).join("")}
      </div>`;
  }

  return `
    <div class="modal-backdrop" data-act="close-modal-backdrop">
      <div class="modal-dialog wide guide-modal" role="dialog" aria-modal="true" aria-label="Project Hub 快速上手与特色指南" data-stop-backdrop="1">
        <div class="modal-head">
          <span class="modal-title">${ic("helpCircle", 15)} Project Hub 快速上手与特色指南</span>
          <button class="icon-btn sm" data-act="close-guide" aria-label="关闭">${ic("x", 15)}</button>
        </div>
        <div class="guide-tabs" role="tablist">
          <button class="underline-tab ${tab === "quickstart" ? "active" : ""}" data-act="set-guide-tab" data-tab="quickstart" role="tab" aria-selected="${tab === "quickstart"}">30 秒上手</button>
          <button class="underline-tab ${tab === "features" ? "active" : ""}" data-act="set-guide-tab" data-tab="features" role="tab" aria-selected="${tab === "features"}">核心功能</button>
          <button class="underline-tab ${tab === "prompts" ? "active" : ""}" data-act="set-guide-tab" data-tab="prompts" role="tab" aria-selected="${tab === "prompts"}">协调者常用口令</button>
        </div>
        <div class="modal-body">${content}</div>
        <div class="modal-foot">
          <span class="tiny">随时点击顶栏「?」图标重新打开本指南 · Esc 关闭</span>
          <button class="xs primary" data-act="close-guide">知道了</button>
        </div>
      </div>
    </div>`;
}

function renderModalContent() {
  // 0. Worktree Merge / Remove Safe Confirmation Modal (highest priority)
  if (state.worktreeConfirm) {
    const wc = state.worktreeConfirm;
    const isMerge = wc.action === "merge";
    const busy = state.busyActions.has("confirm-worktree-action");
    return `
      <div class="modal-backdrop" data-act="close-modal-backdrop">
        <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="${isMerge ? "确认合并 Worktree 分支" : "确认清理 Worktree"}" data-stop-backdrop="1">
          <div class="modal-head">
            <span class="modal-title">${ic("gitBranch", 15)} ${isMerge ? "确认合并 Worktree 分支" : "确认清理 Worktree 沙箱"}</span>
            <button class="icon-btn sm" data-act="cancel-worktree-confirm" aria-label="关闭">${ic("x", 15)}</button>
          </div>
          <div class="modal-body">
            <div style="font-size:13px;line-height:1.6;">
              ${
                isMerge
                  ? `即将把讨论串「<strong>${esc(wc.title)}</strong>」的独立分支 <code>${esc(wc.branch)}</code> 合并到当前主工作区分支。请确认已在 Diff 中核对改动且主工作区干净。`
                  : `即将移除讨论串「<strong>${esc(wc.title)}</strong>」的隔离 Worktree 目录与分支 <code>${esc(wc.branch)}</code>。未合并的本地改动将会丢失，此操作不可撤销。`
              }
            </div>
            ${
              isMerge
                ? `<label class="worktree-toggle-label" style="padding:8px 10px;border-radius:9px;background:var(--bg-2);">
                    <input type="checkbox" id="wt-merge-remove-after" checked />
                    <span>合并成功后自动清理该 Worktree 目录与临时分支</span>
                  </label>`
                : ""
            }
          </div>
          <div class="modal-foot">
            <span class="tiny">按 Esc 取消</span>
            <div style="display:flex;gap:6px;">
              <button class="ghost" data-act="cancel-worktree-confirm">取消</button>
              <button class="${isMerge ? "primary" : "danger"}" data-act="confirm-worktree-action" ${busy ? "disabled" : ""}>${busy ? "处理中…" : isMerge ? "确认合并" : "确认清理"}</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  // 1. Built-in Quick-Start Guide & Feature Showcase Modal
  if (state.showGuide) {
    return renderGuideModal();
  }

  // 2. New Project Modal
  if (state.showNewProject) {
    const det = state.detectedNative;
    const canUseDetected = Boolean(det && !det.alreadyRegisteredProject);
    const badgeHtml = det?.alreadyRegisteredProject
      ? `<span class="tiny" style="color:var(--amber);">当前会话已属于「${esc(det.alreadyRegisteredProject.name)}」，请选择独立目录</span>`
      : canUseDetected && det?.antigravityProjectId
        ? `<span class="badge soft-green">已识别未接入原生项目</span>`
        : canUseDetected
          ? `<span class="tiny">已读当前目录（未关联原生项目 ID）</span>`
          : `<span class="tiny">可点击「选择」本机文件夹，或一键读取未接入的原生项目</span>`;

    return `
      <div class="modal-backdrop" data-act="close-modal-backdrop">
        <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="接入或升级协调者项目" data-stop-backdrop="1">
          <div class="modal-head">
            <span class="modal-title">${ic("folder", 15)} 接入 / 升级协调者项目</span>
            <button class="icon-btn sm" data-act="toggle-new-proj" aria-label="关闭">${ic("x", 15)}</button>
          </div>
          <div class="modal-body">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <button class="xs soft-btn" data-act="detect-native">${ic("bolt", 12)} 读取当前原生项目</button>
              <span id="np-detect-badge">${badgeHtml}</span>
            </div>
            <div class="row" style="align-items:flex-start;">
              <input type="text" id="np-name" data-sync-rev="${state.npFormRev}" value="${esc(canUseDetected ? det?.suggestedName || "" : "")}" placeholder="项目名称，如：前端重构 / 架构评审" />
              ${renderModelPicker("np-model", "np-model-custom", "", "讨论串默认模型：继承当前")}
            </div>
            <div class="row">
              <input type="text" id="np-dir" data-sync-rev="${state.npFormRev}" value="${esc(canUseDetected ? det?.defaultDir || "" : "")}" placeholder="默认本地文件夹绝对路径，如 /path/to/my-project" />
              <button class="no-grow" data-act="browse-native-input" data-target="np-dir" data-title="选择项目默认本地文件夹">${ic("folder", 13)} 选择</button>
            </div>
            <input type="text" id="np-linked" data-sync-rev="${state.npFormRev}" value="${esc(canUseDetected ? (det?.linkedDirs || []).join(", ") : "")}" placeholder="可选：其他关联文件夹（英文逗号分隔）" />
            ${
              canUseDetected && (det?.conversationId || det?.antigravityProjectId)
                ? `
              <div id="np-native-options" style="display:flex;flex-direction:column;gap:7px;padding:8px 10px;border-radius:9px;background:var(--bg-2);">
                ${
                  det?.conversationId
                    ? `<label style="display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;">
                        <input type="checkbox" id="np-bind-coord" checked style="width:auto;" />
                        <span>将当前对话绑定并置顶为项目「协调者」</span>
                      </label>`
                    : ""
                }
                ${
                  det?.antigravityProjectId
                    ? `<label style="display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;">
                        <input type="checkbox" id="np-import-legacy" checked style="width:auto;" />
                        <span>同步收编该原生项目已有历史对话（升级旧项目）</span>
                      </label>`
                    : ""
                }
              </div>`
                : ""
            }
            <div class="tiny">接入后将在默认目录中写入轻量本地隐藏目录 <code>.project-hub/</code>。</div>
          </div>
          <div class="modal-foot">
            <span class="tiny">按 Esc 关闭</span>
            <div style="display:flex;gap:6px;">
              <button class="ghost" data-act="toggle-new-proj">取消</button>
              <button class="primary" data-act="submit-new-proj" ${state.busyActions.has("submit-new-proj") ? "disabled" : ""}>${state.busyActions.has("submit-new-proj") ? "创建中…" : "创建并接入"}</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  // 3. Memory / Topic / Project Rules & Skills Editor Modal
  if (state.editingTopic || state.editingCustomization) {
    const cust = state.editingCustomization;
    const titleLabel = cust ? cust.relPath || cust.name : state.editingTopic;
    const val = state.drafts.memEditor !== null ? state.drafts.memEditor : state.editingContent;
    const isDirty = state.drafts.memEditor !== null && state.drafts.memEditor !== state.editingContent;
    return `
      <div class="modal-backdrop" data-act="close-modal-backdrop">
        <div class="modal-dialog wide" role="dialog" aria-modal="true" aria-label="编辑文件" data-stop-backdrop="1">
          <div class="modal-head">
            <span class="modal-title">
              ${ic(cust ? (cust.kind === "skill" ? "sparkles" : "book") : "fileText", 15)}
              <span>${esc(titleLabel)}</span>
              ${cust ? `<span class="badge ${cust.kind === "skill" ? "soft-teal" : "soft-blue"}">${cust.kind === "skill" ? "Skill" : "Rule"}</span>` : ""}
              ${isDirty ? `<span class="badge soft-amber">未保存</span>` : ""}
            </span>
            <button class="icon-btn sm" data-act="close-mem-editor" aria-label="关闭">${ic("x", 15)}</button>
          </div>
          <div class="modal-body">
            ${cust?.path ? `<div class="tiny" style="word-break:break-all;">${esc(cust.path)}</div>` : ""}
            <textarea id="ed-mem-content" class="input-soft" data-sync-rev="${state.editingSyncRev}" rows="16" style="font-family:var(--font-mono);font-size:12px;min-height:280px;">${esc(val)}</textarea>
          </div>
          <div class="modal-foot">
            <span class="tiny tabular">${val.length.toLocaleString()} 字符 · Ctrl+S 保存</span>
            <div style="display:flex;gap:6px;">
              <button class="ghost" data-act="close-mem-editor">取消</button>
              <button class="primary" data-act="save-mem-editor" ${state.busyActions.has("save-mem-editor") ? "disabled" : ""}>${state.busyActions.has("save-mem-editor") ? "保存中…" : "保存修改"}</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  // 4. Rich Artifact Preview & Worktree Diff Modal
  if (state.filePreview) {
    const fp = state.filePreview;
    const proj = state.snapshot?.activeProject;
    const isWorktreeDiff = fp.kind === "worktree-diff";
    const canToggleView = !fp.loading && !fp.error && (fp.kind === "html" || fp.kind === "markdown");
    const viewMode = fp.viewMode === "source" ? "source" : "rendered";

    let bodyHtml = "";
    if (fp.loading) {
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;padding:12px 0;">
          <div class="skel" style="height:14px;width:75%;"></div>
          <div class="skel" style="height:14px;width:90%;"></div>
          <div class="skel" style="height:14px;width:62%;"></div>
        </div>`;
    } else if (fp.error) {
      bodyHtml = `<div class="muted" style="color:var(--red);">${esc(fp.error)}</div>`;
    } else if (isWorktreeDiff) {
      bodyHtml = `
        <div class="worktree-diff-meta">
          <span class="badge soft-teal">🌿 ${esc(fp.branch || "worktree")}</span>
          <span class="badge ${fp.clean ? "soft-green" : "soft-amber"}">${fp.clean ? "工作区干净" : `${fp.dirtyCount} 项未提交变更`}</span>
          ${fp.aheadCount > 0 ? `<span class="badge soft-blue">领先 ${fp.aheadCount} 个提交</span>` : ""}
          ${fp.diffStat ? `<span class="tiny">${esc(fp.diffStat)}</span>` : ""}
        </div>
        ${
          fp.statusLines?.length > 0
            ? `<div class="tiny" style="font-family:var(--font-mono);white-space:pre-wrap;padding:6px 9px;border-radius:8px;background:var(--bg-2);border:1px solid var(--bd);">${esc(fp.statusLines.slice(0, 20).join("\n"))}</div>`
            : ""
        }
        ${
          fp.content && fp.content.trim()
            ? `<pre class="preview-code diff-code">${renderWorktreeDiffLines(fp.content)}</pre>`
            : `<div class="card soft tiny" style="text-align:center;padding:18px;">当前分支暂无相对主分支的代码差异。</div>`
        }`;
    } else if (fp.kind === "image" && fp.dataUrl) {
      bodyHtml = `
        <div class="preview-image-stage">
          <img class="preview-img" src="${esc(fp.dataUrl)}" alt="${esc(fp.name)}" />
          <div class="tiny tabular" style="display:flex;gap:10px;align-items:center;">
            ${fp.mimeType ? `<span>${esc(fp.mimeType)}</span>` : ""}
            ${fp.bytes ? `<span>${formatBytes(fp.bytes)}</span>` : ""}
            <span id="preview-img-dims"></span>
          </div>
        </div>`;
    } else if (fp.kind === "html") {
      bodyHtml =
        viewMode === "rendered"
          ? `<iframe class="preview-iframe" data-key="pv-iframe-${esc(fp.path)}" data-static="pv-iframe-${esc(fp.path)}-${fp.bytes}" sandbox="allow-scripts" srcdoc="${esc(fp.content)}" title="${esc(fp.name)}"></iframe>`
          : `<pre class="preview-code">${esc(fp.content)}</pre>`;
    } else if (fp.kind === "markdown") {
      bodyHtml =
        viewMode === "rendered"
          ? `<div class="preview-md-stage">${renderSimpleMarkdown(fp.content, proj)}</div>`
          : `<pre class="preview-code">${esc(fp.content)}</pre>`;
    } else if (fp.binary || fp.kind === "binary") {
      bodyHtml = `<div class="card soft muted">${esc(fp.content || "该文件为二进制格式，暂不支持直接文本预览。")}</div>`;
    } else {
      bodyHtml = `<pre class="preview-code">${esc(fp.content)}</pre>`;
    }

    return `
      <div class="modal-backdrop" data-act="close-modal-backdrop">
        <div class="modal-dialog wide" role="dialog" aria-modal="true" aria-label="${isWorktreeDiff ? "Worktree Diff 预览" : "文件预览"}" data-stop-backdrop="1">
          <div class="modal-head">
            <span class="modal-title">${ic(isWorktreeDiff ? "gitBranch" : "fileText", 15)}<span>${esc(fp.name)}</span>${fp.bytes ? `<span class="tiny tabular">${formatBytes(fp.bytes)}</span>` : ""}</span>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
              ${
                !isWorktreeDiff
                  ? `<button class="xs ghost" data-act="copy-path" data-path="${esc(fp.path)}" title="复制路径">${ic("copy", 12)}<span class="btn-label-long"> 复制路径</span></button>`
                  : fp.worktreePath
                    ? `<button class="xs ghost" data-act="copy-path" data-path="${esc(fp.worktreePath)}" title="复制目录">${ic("copy", 12)}<span class="btn-label-long"> 复制目录</span></button>`
                    : ""
              }
              <button class="icon-btn sm" data-act="close-file-preview" aria-label="关闭">${ic("x", 15)}</button>
            </div>
          </div>
          <div class="modal-body">
            <div class="preview-toolbar">
              <div class="tiny" style="word-break:break-all;flex:1;min-width:140px;">${esc(isWorktreeDiff ? fp.worktreePath : fp.path)}</div>
              ${
                canToggleView
                  ? `<div class="preview-seg-tabs" role="tablist">
                      <button class="preview-seg-btn ${viewMode === "rendered" ? "active" : ""}" data-act="set-preview-mode" data-mode="rendered" role="tab" aria-selected="${viewMode === "rendered"}">渲染预览</button>
                      <button class="preview-seg-btn ${viewMode === "source" ? "active" : ""}" data-act="set-preview-mode" data-mode="source" role="tab" aria-selected="${viewMode === "source"}">源码</button>
                    </div>`
                  : ""
              }
            </div>
            ${bodyHtml}
            ${fp.truncated ? `<div class="tiny" style="color:var(--amber);">内容较大，仅展示前段预览。</div>` : ""}
          </div>
          <div class="modal-foot">
            <span class="tiny">按 Esc 关闭</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${
                isWorktreeDiff && !fp.loading && !fp.error
                  ? `<button class="xs danger" data-act="worktree-remove" data-tid="${esc(fp.threadId)}">清理 Worktree</button>
                     <button class="xs primary" data-act="worktree-merge" data-tid="${esc(fp.threadId)}">合并到主分支</button>`
                  : state.caps?.updateModelContext && !fp.binary && fp.kind !== "image" && !fp.loading && !fp.error
                    ? `<button class="xs soft-btn" data-act="attach-file" data-path="${esc(fp.path)}">挂载到上下文</button>`
                    : ""
              }
              <button class="xs ${isWorktreeDiff ? "ghost" : "primary"}" data-act="close-file-preview">关闭</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  return "";
}

// ============================================================================
// PERSISTENT SHELL MOUNTING & REGION-SCOPED RENDER PIPELINE
// ============================================================================

function ensureShellMounted() {
  const root = document.getElementById("app");
  if (!root) return false;
  if (state.shellMounted && document.getElementById("main-slot")) return true;
  root.innerHTML = `
    <div class="shell ${state.railCollapsed ? "rail-collapsed" : ""}" id="app-shell">
      <aside class="rail ${state.railCollapsed ? "collapsed" : ""}" id="proj-rail"></aside>
      <div class="main">
        <header class="proj-banner" id="banner-slot"></header>
        <div id="alerts-slot"></div>
        <nav class="tabbar" id="tabbar-slot"></nav>
        <div class="workspace-split" id="workspace-split">
          <div class="workspace-primary" id="main-slot"></div>
          <div class="inspector-backdrop" id="inspector-backdrop" data-act="close-inspector-drawer" aria-hidden="true"></div>
          <aside class="inspector ${state.inspectorCollapsed ? "collapsed" : ""}" id="inspector-slot"></aside>
        </div>
      </div>
    </div>
    <div id="modal-root"></div>
  `;
  state.shellMounted = true;
  return true;
}

function renderSidebar() {
  const railEl = document.getElementById("proj-rail");
  const shellEl = document.getElementById("app-shell");
  if (shellEl) shellEl.classList.toggle("rail-collapsed", state.railCollapsed);
  if (!railEl) return;
  railEl.classList.toggle("collapsed", state.railCollapsed);
  morphHtml(railEl, renderSidebarInner());
}

function renderPopoversAndHeader() {
  const bannerEl = document.getElementById("banner-slot");
  if (bannerEl) morphHtml(bannerEl, renderBannerInner());
  const tabbarEl = document.getElementById("tabbar-slot");
  if (tabbarEl) {
    const html = renderTabbarInner();
    tabbarEl.style.display = html ? "flex" : "none";
    morphHtml(tabbarEl, html);
  }
}

function renderAlerts() {
  const alertsEl = document.getElementById("alerts-slot");
  if (alertsEl) morphHtml(alertsEl, renderAlertsInner());
}

function renderInspector() {
  const inspEl = document.getElementById("inspector-slot");
  const backdropEl = document.getElementById("inspector-backdrop");
  if (!inspEl) return;
  const proj = state.snapshot?.activeProject;
  const shouldShow = Boolean(proj && state.activeView === "project" && state.activeTab === "threads");
  const isDocked = canDockInspector();
  if (!shouldShow || isDocked) {
    state.inspectorDrawerOpen = false;
  }
  const isOpen = shouldShow && (isDocked ? !state.inspectorCollapsed : state.inspectorDrawerOpen);
  inspEl.classList.toggle("hidden", !shouldShow);
  inspEl.classList.toggle("overlay", !isDocked);
  inspEl.classList.toggle("compact", isInspectorCompactDocked());
  inspEl.classList.toggle("collapsed", !isOpen);
  if (backdropEl) {
    backdropEl.classList.toggle("show", Boolean(shouldShow && !isDocked && state.inspectorDrawerOpen));
  }
  morphHtml(inspEl, shouldShow ? renderInspectorInner() : "");
}

function renderModalOnly() {
  const modalRoot = document.getElementById("modal-root");
  if (!modalRoot) return;
  morphHtml(modalRoot, renderModalContent());
}

function renderThreadsListOnly() {
  const slot = document.getElementById("threads-list-slot");
  const proj = state.snapshot?.activeProject;
  if (!slot || !proj) return;
  morphHtml(slot, renderThreadsListContent(proj));
}

function renderMain() {
  const mainSlot = document.getElementById("main-slot");
  if (!mainSlot) return;
  const snap = state.snapshot;
  const proj = snap?.activeProject;

  let html = "";
  if (state.activeView === "directory" || !proj) {
    html = renderProjectsDirectoryView();
  } else if (state.activeTab === "threads") {
    html = state.activeThreadId ? renderThreadDetailView(proj) : renderThreadsTab(proj);
  } else if (state.activeTab === "context") {
    html = renderContextTab(proj);
  } else if (state.activeTab === "memory") {
    html = renderMemoryAndSettingsTab(proj);
  } else if (state.activeTab.startsWith("dash:")) {
    html = renderDashboardTab(proj, state.activeTab.slice(5));
  }

  morphHtml(mainSlot, html);

  if (state.animHint) {
    const animClass =
      state.animHint === "drill-in"
        ? "anim-slide-in-right"
        : state.animHint === "drill-back"
          ? "anim-slide-in-left"
          : "anim-view-in";
    const targetEl = mainSlot.firstElementChild;
    if (targetEl) {
      targetEl.classList.remove("anim-view-in", "anim-slide-in-right", "anim-slide-in-left");
      void targetEl.offsetWidth;
      targetEl.classList.add(animClass);
    }
    state.animHint = "";
  }
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;
  if (!state.snapshot) {
    state.shellMounted = false;
    root.innerHTML = renderBootSkeleton();
    return;
  }
  ensureShellMounted();
  renderSidebar();
  renderPopoversAndHeader();
  renderAlerts();
  renderMain();
  renderInspector();
  renderModalOnly();
  renderToast();
}

// ============================================================================
// EVENT DELEGATION (IME-Safe, Zero Dead Handlers, Strict Esc/Click-Outside)
// ============================================================================

let searchDebounceTimer = null;
let contextFilterDebounceTimer = null;
let dirSearchDebounceTimer = null;

// Capture natural dimensions for Rich Image Preview (CSP-safe, zero inline handlers)
document.addEventListener(
  "load",
  (e) => {
    const img = e.target;
    if (img?.tagName === "IMG" && img.classList?.contains("preview-img")) {
      const dimEl = document.getElementById("preview-img-dims");
      if (dimEl && img.naturalWidth && img.naturalHeight) {
        dimEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
      }
    }
  },
  true
);

document.addEventListener("compositionstart", () => {
  state.isComposing = true;
});

document.addEventListener("compositionend", (e) => {
  state.isComposing = false;
  if (e.target?.id === "search-threads") {
    state.searchThreads = e.target.value;
    renderThreadsListOnly();
  } else if (e.target?.id === "context-filter-input") {
    state.contextFilter = e.target.value;
    renderMain();
  } else if (e.target?.id === "search-directory") {
    state.searchDirectory = e.target.value;
    renderMain();
  }
});

document.addEventListener("input", (e) => {
  const t = e.target;
  if (!t) return;
  if (t.id === "search-threads") {
    state.searchThreads = t.value;
    if (state.isComposing || e.isComposing) return;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      renderThreadsListOnly();
      // Update clear button without touching search input focus
      const box = t.parentElement;
      if (box) {
        const hasBtn = box.querySelector(".search-clear-btn");
        if (state.searchThreads && !hasBtn) {
          const btn = document.createElement("button");
          btn.className = "search-clear-btn";
          btn.dataset.act = "clear-search-threads";
          btn.title = "清除搜索";
          btn.innerHTML = ic("x", 12);
          box.appendChild(btn);
        } else if (!state.searchThreads && hasBtn) {
          hasBtn.remove();
        }
      }
    }, 80);
  } else if (t.id === "context-filter-input") {
    state.contextFilter = t.value;
    if (state.isComposing || e.isComposing) return;
    clearTimeout(contextFilterDebounceTimer);
    contextFilterDebounceTimer = setTimeout(() => renderMain(), 80);
  } else if (t.id === "search-directory") {
    state.searchDirectory = t.value;
    if (state.isComposing || e.isComposing) return;
    clearTimeout(dirSearchDebounceTimer);
    dirSearchDebounceTimer = setTimeout(() => renderMain(), 80);
  } else if (t.id === "thread-followup-input") {
    const draft = getThreadDraft(state.activeThreadId);
    draft.text = t.value;
    autoGrowTextarea(t);
    detectComposerTrigger(t);
  } else if (t.id === "ed-instructions") {
    t.dataset.dirty = "1";
    state.drafts.instructions = t.value;
    state.drafts.instructionsKey = state.activeKey;
    const counter = document.querySelector(".char-count");
    const limit = state.snapshot?.activeProject?.instructions?.limitChars || 16000;
    if (counter) counter.textContent = `${t.value.length.toLocaleString()} / ${limit.toLocaleString()}`;
  } else if (t.id === "ed-mem-content") {
    t.dataset.dirty = "1";
    state.drafts.memEditor = t.value;
  } else if (t.id === "np-dir") {
    t.dataset.dirty = "1";
    syncNewProjectDirBinding(t.value, { autoUpdateName: false });
  } else if (t.id === "inline-rename-input") {
    state.renamingThreadValue = t.value;
  } else if (isInteractiveInput(t)) {
    t.dataset.dirty = "1";
  }
});

document.addEventListener("change", async (e) => {
  const target = e.target;
  if (!target) return;
  if (isInteractiveInput(target)) target.dataset.dirty = "1";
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
    if (cronInput) {
      cronInput.value = target.value;
      cronInput.dataset.dirty = "1";
    }
    return;
  }
  if (target.id === "nt-use-worktree") {
    state.newThreadUseWorktree = Boolean(target.checked);
    renderMain();
    if (state.newThreadUseWorktree) {
      requestAnimationFrame(() => document.getElementById("nt-worktree-branch")?.focus());
    }
    return;
  }
  if (target.id === "tv-file-input" && target.files?.length) {
    await stageBrowserFiles(target.files);
    target.value = "";
    return;
  }
  if (target.dataset?.act === "dash-check") {
    const dashId = target.dataset.dash;
    const cardId = target.dataset.card;
    const checkId = target.dataset.chk;
    const done = Boolean(target.checked);
    const reqKey = state.activeKey;
    try {
      const canDirectMessage = Boolean(state.caps?.message);
      const res = await callTool("app_toggle_dashboard_check", {
        projectKey: reqKey,
        dashboardId: dashId,
        cardId,
        checkId,
        done,
        alsoWakeDaemon: !canDirectMessage
      });
      if (res?.dashboard) {
        state.dashboardsById[getDashCacheKey(reqKey, dashId)] = res.dashboard;
      }
      renderMain();
      if (canDirectMessage && res?.notifyText) {
        const msgRes = await app.sendMessage({
          role: "user",
          content: [{ type: "text", text: res.notifyText }]
        });
        showToast(msgRes?.isError ? "已保存勾选" : "已保存并通知协调者");
      } else if (res?.notifiedDaemon === true) {
        showToast("已保存并通过守护进程通知协调者");
      } else {
        showToast("已保存勾选状态");
      }
    } catch (err) {
      showToast(`⚠️ 勾选失败：${err.message}`);
      refreshDashboard(dashId);
    }
  }
});

// Paste & Drag-Drop onto Thread Composer
document.addEventListener("paste", async (e) => {
  if (e.target?.id !== "thread-followup-input") return;
  const items = e.clipboardData?.items;
  if (!items || !items.length) return;
  const files = [];
  for (const it of items) {
    if (it.kind === "file") {
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length > 0) {
    e.preventDefault();
    await stageBrowserFiles(files);
  }
});

document.addEventListener("dragover", (e) => {
  const wrap = e.target?.closest?.("#tv-composer-wrap");
  if (!wrap) return;
  e.preventDefault();
  wrap.classList.add("drag-over");
});

document.addEventListener("dragleave", (e) => {
  const wrap = e.target?.closest?.("#tv-composer-wrap");
  if (!wrap) return;
  if (!wrap.contains(e.relatedTarget)) wrap.classList.remove("drag-over");
});

document.addEventListener("drop", async (e) => {
  const wrap = e.target?.closest?.("#tv-composer-wrap");
  if (!wrap) return;
  e.preventDefault();
  wrap.classList.remove("drag-over");
  if (e.dataTransfer?.files?.length) {
    await stageBrowserFiles(e.dataTransfer.files);
  }
});

// Primary Click Event Delegation
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");

  if (!el) {
    const insidePopover = Boolean(
      e.target.closest("#proj-switcher-popover, #icon-picker-popover, #usage-popover, #tab-menu-popover, #thread-row-menu, #thread-detail-menu")
    );
    const insideAc = Boolean(e.target.closest("#tv-ac-root"));
    if (!insidePopover) closeAllPopovers();
    if (state.acMode && !insideAc && e.target.id !== "thread-followup-input") {
      state.acMode = null;
      renderThreadAcMenu();
    }
    return;
  }

  const act = el.dataset.act;

  // Guard modal backdrop click from firing when clicking inside modal dialog
  if (act === "close-modal-backdrop") {
    if (e.target.closest("[data-stop-backdrop]")) return;
    closeAllModals();
    renderModalOnly();
    renderPopoversAndHeader();
    return;
  }

  // Guard open-thread when clicking inside hover action zone, inline rename, or dragging text selection
  if (act === "open-thread") {
    if (e.target.closest("[data-stop-open]") && !el.closest("#thread-row-menu")) return;
    if (window.getSelection?.()?.toString().trim()) return;
  }

  // Close unrelated popovers cleanly
  const keepIcon = act === "toggle-icon-picker" || act === "pick-proj-icon" || act === "pick-proj-color" || act === "apply-custom-emoji";
  const keepUsage = act === "toggle-usage-popover" || act === "refresh-usage";
  const keepTabMenu = act === "toggle-tab-menu";
  const keepProjSwitcher = act === "toggle-proj-switcher";
  const keepThreadMenu = act === "toggle-thread-menu" || act === "toggle-detail-menu";
  let popoverClosed = false;
  if (state.showIconPicker && !keepIcon) { state.showIconPicker = false; popoverClosed = true; }
  if (state.showUsagePopover && !keepUsage) { state.showUsagePopover = false; popoverClosed = true; }
  if (state.showTabMenu && !keepTabMenu) { state.showTabMenu = false; popoverClosed = true; }
  if (state.showProjSwitcher && !keepProjSwitcher) { state.showProjSwitcher = false; popoverClosed = true; }
  if (state.openThreadMenuId && !keepThreadMenu) { state.openThreadMenuId = null; popoverClosed = true; }
  if (state.acMode && act !== "pick-ac-item" && act !== "insert-at-trigger" && act !== "insert-slash-trigger") {
    state.acMode = null;
    renderThreadAcMenu();
  }
  if (popoverClosed) renderPopoversAndHeader();

  if (state.inspectorDrawerOpen && act !== "close-inspector-drawer" && act !== "toggle-inspector" && el.closest("#inspector-slot")) {
    state.inspectorDrawerOpen = false;
    renderInspector();
    renderPopoversAndHeader();
  }

  try {
    if (act === "toggle-rail") {
      state.railCollapsed = !state.railCollapsed;
      state.railPrefsLoaded = true;
      state.inspectorDrawerOpen = false;
      const railEl = document.getElementById("proj-rail");
      const shellEl = document.getElementById("app-shell");
      if (railEl) railEl.classList.toggle("collapsed", state.railCollapsed);
      if (shellEl) shellEl.classList.toggle("rail-collapsed", state.railCollapsed);
      renderInspector();
      renderPopoversAndHeader();
      callTool("app_set_ui_prefs", { railCollapsed: state.railCollapsed }).catch(() => {});
    } else if (act === "toggle-inspector") {
      if (canDockInspector()) {
        state.inspectorCollapsed = !state.inspectorCollapsed;
        state.inspectorPrefsLoaded = true;
        if (!state.inspectorCollapsed) state.showUsagePopover = false;
        renderInspector();
        renderPopoversAndHeader();
        callTool("app_set_ui_prefs", { inspectorCollapsed: state.inspectorCollapsed }).catch(() => {});
      } else {
        state.inspectorDrawerOpen = !state.inspectorDrawerOpen;
        if (state.inspectorDrawerOpen) {
          state.showUsagePopover = false;
          state.showProjSwitcher = false;
          state.showIconPicker = false;
        }
        renderInspector();
        renderPopoversAndHeader();
      }
    } else if (act === "close-inspector-drawer") {
      if (state.inspectorDrawerOpen) {
        state.inspectorDrawerOpen = false;
        renderInspector();
        renderPopoversAndHeader();
      }
    } else if (act === "toggle-proj-switcher") {
      state.showProjSwitcher = !state.showProjSwitcher;
      renderPopoversAndHeader();
    } else if (act === "open-directory") {
      state.activeView = "directory";
      state.animHint = "tab";
      render();
    } else if (act === "select-proj") {
      const nextKey = el.dataset.projkey;
      if (nextKey) await switchProject(nextKey);
    } else if (act === "switch-tab") {
      const nextTab = el.dataset.tab;
      state.activeView = "project";
      if (nextTab === "threads" && state.activeThreadId) {
        state.activeThreadId = null;
        state.threadDetail = null;
        state.animHint = "drill-back";
      } else if (nextTab !== state.activeTab) {
        state.animHint = "tab";
      }
      state.activeTab = nextTab;
      render();
      if (nextTab === "memory" && state.settingsSubTab === "usage" && state.usageDetail?.projectKey !== state.activeKey) {
        await refreshProjectUsage();
      } else if (nextTab.startsWith("dash:")) {
        await refreshDashboard(nextTab.slice(5));
      }
    } else if (act === "open-settings-gear") {
      state.activeView = "project";
      if (state.activeTab === "memory") {
        state.activeTab = "threads";
      } else {
        state.activeTab = "memory";
      }
      state.animHint = "tab";
      render();
      if (state.activeTab === "memory" && state.settingsSubTab === "usage" && state.usageDetail?.projectKey !== state.activeKey) {
        await refreshProjectUsage();
      }
    } else if (act === "open-usage-tab") {
      state.activeView = "project";
      state.activeTab = "memory";
      state.settingsSubTab = "usage";
      state.animHint = "tab";
      render();
      await refreshProjectUsage();
    } else if (act === "toggle-usage-show-all") {
      state.usageShowAll = !state.usageShowAll;
      renderMain();
    } else if (act === "reload-mcp") {
      if (state.reloadingMcp) return;
      state.reloadingMcp = true;
      renderAlerts();
      try {
        const res = await callTool("app_updater_action", { action: "refresh_mcp" });
        if (res?.ok) {
          beginPostUpdateReloadCountdown(UI_VERSION, 2000);
        } else {
          showToast("请在 Antigravity 的 MCP Servers 设置中重启 project-hub_hub");
        }
      } catch {
        showToast("当前旧版服务端暂不支持自重载，请在 MCP Servers 设置中重启 project-hub_hub");
      } finally {
        state.reloadingMcp = false;
        renderAlerts();
      }
    } else if (act === "open-thread") {
      await openThreadDetail(el.dataset.tid);
    } else if (act === "close-thread") {
      closeThreadDetail();
      await refreshSnapshot(null, { fromPoll: false });
    } else if (act === "refresh-thread") {
      await refreshThreadDetail(el.dataset.tid || state.activeThreadId);
      showToast("已刷新对话记录");
    } else if (act === "toggle-thread-menu") {
      e.stopPropagation();
      const tid = el.dataset.tid;
      state.openThreadMenuId = state.openThreadMenuId === tid ? null : tid;
      renderThreadsListOnly();
    } else if (act === "toggle-detail-menu") {
      e.stopPropagation();
      state.openThreadMenuId = state.openThreadMenuId === "__detail__" ? null : "__detail__";
      renderThreadDetailHeaderMenuOnly();
    } else if (act === "start-rename-thread") {
      const tid = el.dataset.tid;
      state.renamingThreadId = tid;
      state.renamingThreadValue = el.dataset.title || "";
      state.openThreadMenuId = null;
      if (state.activeThreadId === tid) renderMain();
      else renderThreadsListOnly();
      requestAnimationFrame(() => {
        const inp = document.getElementById("inline-rename-input");
        if (inp) { inp.focus(); inp.select(); }
      });
    } else if (act === "cancel-rename-thread") {
      state.renamingThreadId = null;
      state.renamingThreadValue = "";
      if (state.activeThreadId) renderMain();
      else renderThreadsListOnly();
    } else if (act === "commit-rename-thread") {
      const tid = el.dataset.tid || state.renamingThreadId;
      const inp = document.getElementById("inline-rename-input");
      const nextTitle = (inp ? inp.value : state.renamingThreadValue).trim();
      if (!tid || !nextTitle) {
        showToast("⚠️ 讨论串标题不能为空");
        return;
      }
      state.renamingThreadId = null;
      const res = await callTool("app_update_thread", {
        projectKey: state.activeKey,
        threadId: tid,
        title: nextTitle
      });
      if (res?.thread) {
        patchThreadInLocalSnapshot(res.thread);
        if (state.threadDetail?.thread?.id === tid) {
          state.threadDetail.thread = { ...state.threadDetail.thread, ...res.thread };
        }
      }
      if (res?.snapshot) applySnapshot(res.snapshot);
      else render();
      showToast("已重命名讨论串");
    } else if (act === "thread-toggle-pin") {
      const tid = el.dataset.tid;
      const nextPinned = el.dataset.pinned !== "1";
      if (!tid || state.busyThreadIds.has(tid)) return;
      state.busyThreadIds.add(tid);
      // Optimistic local update for instant <16ms feedback
      patchThreadInLocalSnapshot({ id: tid, pinned: nextPinned });
      if (state.threadDetail?.thread?.id === tid) {
        state.threadDetail.thread.pinned = nextPinned;
      }
      render();
      try {
        const res = await callTool("app_update_thread", {
          projectKey: state.activeKey,
          threadId: tid,
          pinned: nextPinned
        });
        if (res?.snapshot) applySnapshot(res.snapshot);
        showToast(nextPinned ? "已置顶讨论串" : "已取消置顶");
      } finally {
        state.busyThreadIds.delete(tid);
        render();
      }
    } else if (act === "toggle-group") {
      const g = el.dataset.group;
      if (state.collapsedGroups.has(g)) state.collapsedGroups.delete(g);
      else state.collapsedGroups.add(g);
      renderMain();
    } else if (act === "clear-search-threads") {
      state.searchThreads = "";
      const inp = document.getElementById("search-threads");
      if (inp) { inp.value = ""; inp.focus(); }
      renderMain();
    } else if (act === "toggle-icon-picker") {
      state.showIconPicker = !state.showIconPicker;
      renderPopoversAndHeader();
    } else if (act === "pick-proj-icon") {
      const reqKey = state.activeKey;
      const nextIcon = el.dataset.icon;
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { icon: nextIcon }
      });
      state.showIconPicker = false;
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast("已更新项目图标");
    } else if (act === "pick-proj-color") {
      const reqKey = state.activeKey;
      const nextColor = el.dataset.color;
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { color: nextColor }
      });
      applySnapshotIfSameProject(reqKey, res.snapshot);
    } else if (act === "apply-custom-emoji") {
      const reqKey = state.activeKey;
      const val = document.getElementById("custom-emoji-input")?.value.trim();
      if (!val) {
        showToast("请输入 Emoji 或符号");
        return;
      }
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { icon: val }
      });
      state.showIconPicker = false;
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast(`已设置项目图标 ${val}`);
    } else if (act === "toggle-usage-popover") {
      state.showUsagePopover = !state.showUsagePopover;
      renderPopoversAndHeader();
      if (state.showUsagePopover) await refreshProjectUsage();
    } else if (act === "refresh-usage") {
      await refreshProjectUsage({ refresh: true });
      showToast("已刷新项目用量统计");
    } else if (act === "pick-thread-file") {
      document.getElementById("tv-file-input")?.click();
    } else if (act === "pick-thread-folder") {
      const targetTid = state.activeThreadId;
      const res = await callTool("app_pick_local_folder", {
        projectKey: state.activeKey || undefined,
        title: "选择要附加给讨论串的文件夹"
      });
      if (res?.error) {
        showToast(`⚠️ 打开文件夹选择器失败：${res.error}`);
      } else if (!res?.cancelled && res?.path && targetTid) {
        const draft = getThreadDraft(targetTid);
        if (draft.attachments.length >= MAX_ATTACHMENTS) {
          showToast(`⚠️ 最多附带 ${MAX_ATTACHMENTS} 个附件`);
          return;
        }
        if (!draft.attachments.some((a) => a.path === res.path)) {
          draft.attachments.push({
            label: res.label || res.path,
            path: res.path,
            isDir: true
          });
          if (state.activeThreadId === targetTid) renderThreadAttachBar();
        }
        showToast(`已附加文件夹「${res.label || res.path}」`);
      }
    } else if (act === "browse-native-input") {
      const targetId = el.dataset.target;
      const inp = targetId ? document.getElementById(targetId) : null;
      const curVal = inp?.value.trim() || "";
      const res = await callTool("app_pick_local_folder", {
        projectKey: state.activeKey || undefined,
        title: el.dataset.title || "选择本地文件夹",
        initialDir: curVal || undefined
      });
      if (res?.error) {
        showToast(`⚠️ 打开文件夹选择器失败：${res.error}`);
      } else if (!res?.cancelled && res?.path && inp) {
        inp.value = res.path;
        inp.dataset.dirty = "1";
        if (targetId === "np-dir") {
          syncNewProjectDirBinding(res.path, { autoUpdateName: true });
        }
        inp.focus();
      }
    } else if (act === "insert-at-trigger" || act === "insert-slash-trigger") {
      const inp = document.getElementById("thread-followup-input");
      if (inp) {
        state.acDirOnly = false;
        const ch = act === "insert-at-trigger" ? "@" : "/";
        const pos = inp.selectionStart ?? inp.value.length;
        const needSpace = pos > 0 && !/[\s\n]/.test(inp.value[pos - 1]);
        const ins = (needSpace ? " " : "") + ch;
        inp.value = inp.value.slice(0, pos) + ins + inp.value.slice(pos);
        getThreadDraft(state.activeThreadId).text = inp.value;
        const np = pos + ins.length;
        inp.focus();
        inp.setSelectionRange(np, np);
        autoGrowTextarea(inp);
        detectComposerTrigger(inp);
      }
    } else if (act === "pick-ac-item") {
      applyAcItem(Number(el.dataset.idx));
    } else if (act === "remove-thread-attach") {
      const idx = Number(el.dataset.idx);
      const draft = getThreadDraft(state.activeThreadId);
      if (Number.isFinite(idx)) {
        draft.attachments.splice(idx, 1);
        renderThreadAttachBar();
      }
    } else if (act === "send-thread-followup") {
      if (state.threadSending) return;
      const tid = el.dataset.tid || state.activeThreadId;
      const draft = getThreadDraft(tid);
      const inp = document.getElementById("thread-followup-input");
      const msg = (inp ? inp.value : draft.text).trim();
      const attachmentsToSend = draft.attachments.map((a) => ({
        label: a.label,
        path: a.path,
        isDir: Boolean(a.isDir)
      }));
      const modesToSend = Array.isArray(draft.modes) ? [...draft.modes] : [];
      if (!msg && attachmentsToSend.length === 0 && modesToSend.length === 0) {
        showToast("请输入追问内容或添加附件");
        return;
      }
      const finalMsg =
        msg ||
        (modesToSend.length > 0
          ? "请按已启用的执行模式继续推进并完成当前任务。"
          : "请查看我附带的以下文件或目录并结合当前讨论串继续处理。");
      state.threadSending = true;
      state.acMode = null;
      state.acDirOnly = false;
      state.threadPendingBubble = {
        text:
          (modesToSend.length > 0 ? `[模式：${modesToSend.map((m) => `/${m}`).join(" + ")}]\n` : "") +
          finalMsg +
          (attachmentsToSend.length > 0
            ? `\n\n${attachmentsToSend.map((a) => `[${a.isDir ? "目录" : "附件"}] ${a.label}`).join("  ")}`
            : ""),
        sentAt: new Date().toISOString(),
        baseSig: state.threadDetail?.transcript?.signature || ""
      };
      draft.text = "";
      draft.attachments = [];
      draft.modes = [];
      if (inp) { inp.value = ""; autoGrowTextarea(inp); }
      renderMain();
      scrollThreadChatToBottom();
      const reqKey = state.activeKey;
      try {
        const res = await callTool("app_send_thread_message", {
          projectKey: reqKey,
          threadId: tid,
          message: finalMsg,
          attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
          modes: modesToSend.length > 0 ? modesToSend : undefined
        });
        if (state.activeKey === reqKey) {
          if (res?.thread && state.threadDetail?.thread?.id === tid) {
            state.threadDetail.thread = res.thread;
          }
          if (res?.snapshot) {
            state.snapshot = res.snapshot;
            state.lastSnapSig = computeSnapshotSig(res.snapshot);
            if (res.snapshot.snapshotRev) state.lastSnapshotRev = res.snapshot.snapshotRev;
          }
        }
        scheduleNextPoll(2000);
        const warnNote = res?.modeWarnings?.length ? `（${res.modeWarnings[0]}）` : "";
        const modeNote = res?.appliedModes?.length ? ` [${res.appliedModes.map((m) => `/${m}`).join("+")}]` : "";
        showToast(`已投递追问${modeNote}，讨论串正在处理…${warnNote}`);
      } catch (sendErr) {
        state.threadPendingBubble = null;
        draft.text = msg;
        draft.attachments = attachmentsToSend;
        draft.modes = modesToSend;
        showToast(`⚠️ 发送追问失败：${sendErr.message}`);
      } finally {
        state.threadSending = false;
        renderMain();
        renderSidebar();
        scrollThreadChatToBottom();
      }
    } else if (act === "toggle-new-thread-mode") {
      const modeId = el.dataset.mode;
      if (modeId) {
        const idx = state.newThreadModes.indexOf(modeId);
        if (idx >= 0) state.newThreadModes.splice(idx, 1);
        else state.newThreadModes.push(modeId);
        renderMain();
      }
    } else if (act === "toggle-followup-mode") {
      const tid = el.dataset.tid || state.activeThreadId;
      const modeId = el.dataset.mode;
      if (tid && modeId) {
        const draft = getThreadDraft(tid);
        const idx = draft.modes.indexOf(modeId);
        if (idx >= 0) draft.modes.splice(idx, 1);
        else draft.modes.push(modeId);
        renderMain();
      }
    } else if (act === "cancel-thread-goal") {
      const tid = el.dataset.tid || state.activeThreadId;
      if (!tid || state.busyThreadIds.has(tid)) return;
      state.busyThreadIds.add(tid);
      render();
      try {
        const res = await callTool("app_update_thread", {
          projectKey: state.activeKey,
          threadId: tid,
          cancelGoal: true
        });
        state.busyThreadIds.delete(tid);
        if (res?.thread && state.threadDetail?.thread?.id === tid) {
          state.threadDetail.thread = res.thread;
        }
        if (res?.snapshot) applySnapshot(res.snapshot);
        else render();
        showToast("已停止该讨论串的 Goal 强制续跑循环");
      } catch (err) {
        state.busyThreadIds.delete(tid);
        render();
        throw err;
      }
    } else if (act === "manual-refresh") {
      if (state.activeTab === "threads" && state.activeThreadId) {
        await refreshThreadDetail(state.activeThreadId);
      } else if (state.activeTab.startsWith("dash:")) {
        await refreshDashboard(state.activeTab.slice(5));
        await refreshSnapshot();
      } else {
        await refreshSnapshot();
      }
      showToast("已刷新");
    } else if (act === "toggle-new-proj") {
      state.showNewProject = !state.showNewProject;
      state.lastAutoNpName = "";
      state.npFormRev++;
      if (state.showNewProject) {
        state.detectedNative = null;
        renderModalOnly();
        try {
          const detRes = await callTool("app_detect_current_session", {});
          if (state.showNewProject) {
            state.detectedNative = detRes?.detected || null;
            state.npFormRev++;
            renderModalOnly();
          }
        } catch {}
      } else {
        state.detectedNative = null;
        renderModalOnly();
      }
    } else if (act === "detect-native") {
      state.lastAutoNpName = "";
      const detRes = await callTool("app_detect_current_session", {});
      state.detectedNative = detRes?.detected || null;
      state.npFormRev++;
      renderModalOnly();
      showToast(
        state.detectedNative?.alreadyRegisteredProject
          ? `当前活跃会话已属于「${state.detectedNative.alreadyRegisteredProject.name}」，请点击「选择」独立新建`
          : state.detectedNative?.defaultDir
            ? `已读取未接入目录：${state.detectedNative.defaultDir}`
            : "未检测到活跃的原生项目文件夹，请点击「选择」本机目录"
      );
    } else if (act === "submit-new-proj") {
      if (state.busyActions.has("submit-new-proj")) return;
      const name = document.getElementById("np-name")?.value.trim();
      const defaultDir = document.getElementById("np-dir")?.value.trim();
      const linkedRaw = document.getElementById("np-linked")?.value.trim();
      const threadDefaultModel = readModelPickerValue("np-model", "np-model-custom", "inherit");
      const allowNativeBind = isDetectedNativeBoundToDir(state.detectedNative, defaultDir);
      const bindAsCoordinator = allowNativeBind && Boolean(document.getElementById("np-bind-coord")?.checked);
      const importExistingThreads = allowNativeBind && Boolean(document.getElementById("np-import-legacy")?.checked);
      if (!name || !defaultDir) {
        showToast("⚠️ 请填写项目名称和默认本地文件夹路径");
        return;
      }
      const linkedDirs = linkedRaw ? linkedRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
      state.busyActions.add("submit-new-proj");
      renderModalOnly();
      try {
        const res = await callTool("app_init_project", {
          name,
          defaultDir,
          linkedDirs,
          antigravityProjectId: allowNativeBind ? state.detectedNative?.antigravityProjectId || undefined : undefined,
          coordinatorConversationId: allowNativeBind ? state.detectedNative?.conversationId || undefined : undefined,
          bindAsCoordinator,
          importExistingThreads,
          threadDefaultModel
        });
        state.showNewProject = false;
        state.detectedNative = null;
        state.lastAutoNpName = "";
        state.activeView = "project";
        state.activeTab = "threads";
        state.activeThreadId = null;
        applySnapshot(res.snapshot);
        showToast(`已接入项目「${name}」${res.pinned ? "并置顶协调者" : ""}${res.importedCount > 0 ? `，导入 ${res.importedCount} 条历史对话` : ""}`);
      } finally {
        state.busyActions.delete("submit-new-proj");
        renderModalOnly();
      }
    } else if (act === "toggle-new-thread") {
      state.showNewThread = !state.showNewThread;
      renderMain();
      if (state.inspectorDrawerOpen) {
      state.inspectorDrawerOpen = false;
      renderInspector();
      renderPopoversAndHeader();
      return;
    }
    if (state.showNewThread) {
        requestAnimationFrame(() => document.getElementById("nt-title")?.focus());
      }
    } else if (act === "submit-new-thread") {
      if (state.busyActions.has("submit-new-thread")) return;
      const reqKey = state.activeKey;
      const title = document.getElementById("nt-title")?.value.trim();
      const prompt = document.getElementById("nt-prompt")?.value.trim();
      const chosenModel = readModelPickerValue("nt-model", "nt-model-custom", "");
      const scopesRaw = document.getElementById("nt-scopes")?.value.trim() || "";
      const scopePaths = scopesRaw ? scopesRaw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12) : [];
      const useWorktree = Boolean(document.getElementById("nt-use-worktree")?.checked);
      const worktreeBranch = useWorktree ? (document.getElementById("nt-worktree-branch")?.value.trim() || "") : "";
      if (!title || !prompt) {
        showToast("⚠️ 请填写讨论串标题和任务内容");
        return;
      }
      state.busyActions.add("submit-new-thread");
      renderMain();
      try {
        if (chosenModel && !BUILTIN_MODELS.some((b) => b.value === chosenModel)) {
          const prevPresets = state.snapshot?.activeProject?.config?.models?.customPresets || [];
          if (!prevPresets.includes(chosenModel)) {
            await callTool("app_update_project", {
              projectKey: reqKey,
              patch: { models: { customPresets: [...prevPresets, chosenModel] } }
            });
          }
        }
        const dispatchArgs = {
          projectKey: reqKey,
          title,
          prompt,
          model: chosenModel || undefined
        };
        if (scopePaths.length > 0) dispatchArgs.scopePaths = scopePaths;
        if (state.newThreadModes.length > 0) dispatchArgs.modes = [...state.newThreadModes];
        if (useWorktree) {
          dispatchArgs.useWorktree = true;
          if (worktreeBranch) dispatchArgs.worktreeBranch = worktreeBranch;
        }
        const res = await callTool("app_dispatch_thread", dispatchArgs);
        if (state.activeKey === reqKey) {
          state.showNewThread = false;
          state.newThreadModes = [];
          state.newThreadUseWorktree = false;
          applySnapshot(res.snapshot);
        }
        scheduleNextPoll(2000);
        const modeTag = res?.appliedModes?.length ? `（${res.appliedModes.map((m) => `/${m}`).join("+")}）` : "";
        const wtTag = res?.thread?.worktreeBranch ? ` · 🌿 ${res.thread.worktreeBranch}` : "";
        const warnNote = res?.modeWarnings?.length ? ` · ${res.modeWarnings[0]}` : "";
        showToast(`已派发讨论串「${title}」${modeTag}${wtTag}${warnNote}`);
      } finally {
        state.busyActions.delete("submit-new-thread");
        renderMain();
      }
    } else if (act === "open-guide") {
      state.showGuide = true;
      renderModalOnly();
      renderPopoversAndHeader();
    } else if (act === "close-guide") {
      state.showGuide = false;
      renderModalOnly();
      renderPopoversAndHeader();
    } else if (act === "set-guide-tab") {
      const nextGuideTab = el.dataset.tab;
      if (nextGuideTab) {
        state.guideTab = nextGuideTab;
        renderModalOnly();
      }
    } else if (act === "copy-prompt-example") {
      const ex = GUIDE_PROMPT_EXAMPLES[Number(el.dataset.idx)];
      if (ex?.prompt) {
        const ok = await copyText(ex.prompt);
        showToast(ok ? "已复制口令，直接粘贴发送给协调者即可" : ex.prompt);
      }
    } else if (act === "set-preview-mode") {
      if (state.filePreview && (el.dataset.mode === "rendered" || el.dataset.mode === "source")) {
        state.filePreview.viewMode = el.dataset.mode;
        renderModalOnly();
      }
    } else if (act === "worktree-diff") {
      const tid = el.dataset.tid || state.activeThreadId;
      if (tid) await openWorktreeDiffModal(tid);
    } else if (act === "worktree-merge" || act === "worktree-remove") {
      const tid = el.dataset.tid || state.activeThreadId;
      const proj = state.snapshot?.activeProject;
      const t = (proj?.threads || []).find((x) => x.id === tid) || (state.threadDetail?.thread?.id === tid ? state.threadDetail.thread : null);
      if (tid && t?.worktreeBranch) {
        state.worktreeConfirm = {
          threadId: tid,
          title: t.title || tid,
          branch: t.worktreeBranch,
          action: act === "worktree-merge" ? "merge" : "remove"
        };
        renderModalOnly();
      }
    } else if (act === "cancel-worktree-confirm") {
      state.worktreeConfirm = null;
      renderModalOnly();
    } else if (act === "confirm-worktree-action") {
      const wc = state.worktreeConfirm;
      if (!wc || state.busyActions.has("confirm-worktree-action")) return;
      const reqKey = state.activeKey;
      const removeAfter = wc.action === "merge" ? Boolean(document.getElementById("wt-merge-remove-after")?.checked) : undefined;
      state.busyActions.add("confirm-worktree-action");
      renderModalOnly();
      try {
        const args = { projectKey: reqKey, threadId: wc.threadId, action: wc.action };
        if (removeAfter !== undefined) args.removeAfter = removeAfter;
        const res = await callTool("app_worktree_action", args);
        state.worktreeConfirm = null;
        if (state.filePreview?.kind === "worktree-diff" && state.filePreview?.threadId === wc.threadId) {
          state.filePreview = null;
        }
        applySnapshotIfSameProject(reqKey, res.snapshot);
        if (wc.action === "merge") {
          showToast(
            `已将分支 ${res?.branch || wc.branch} 合并到 ${res?.baseBranch || "主分支"}${res?.removed ? "并清理 Worktree" : ""}`
          );
        } else {
          showToast(`已清理 Worktree 沙箱（${res?.branch || wc.branch}）`);
        }
      } finally {
        state.busyActions.delete("confirm-worktree-action");
        renderModalOnly();
      }
    } else if (act === "toggle-resolved") {
      state.showResolved = !state.showResolved;
      renderThreadsListOnly();
    } else if (act === "copy-conv") {
      const link = `[${el.dataset.title}](conversation://${el.dataset.cid})`;
      const ok = await copyText(link);
      showToast(ok ? "已复制直达链接（粘贴到聊天可点击跳转）" : `conversation://${el.dataset.cid}`);
    } else if (act === "copy-path") {
      const ok = await copyText(el.dataset.path);
      showToast(ok ? "已复制文件路径" : el.dataset.path);
    } else if (act === "open-ext-link") {
      await openExternalUrl(el.dataset.url);
    } else if (act === "thread-read") {
      const tid = el.dataset.tid;
      if (!tid || state.busyThreadIds.has(tid)) return;
      state.busyThreadIds.add(tid);
      patchThreadInLocalSnapshot({ id: tid, unread: false });
      render();
      try {
        const res = await callTool("app_update_thread", {
          projectKey: state.activeKey,
          threadId: tid,
          unread: false
        });
        if (res?.thread) patchThreadInLocalSnapshot(res.thread);
        if (state.busyThreadIds.size <= 1 && res?.snapshot) applySnapshot(res.snapshot);
      } finally {
        state.busyThreadIds.delete(tid);
        render();
      }
    } else if (act === "thread-resolve") {
      const tid = el.dataset.tid;
      if (!tid || state.busyThreadIds.has(tid)) return;
      const hadSiblings = state.busyThreadIds.size > 0;
      state.busyThreadIds.add(tid);
      render();
      try {
        const res = await callTool("app_update_thread", {
          projectKey: state.activeKey,
          threadId: tid,
          status: "resolved",
          unread: false
        });
        state.busyThreadIds.delete(tid);
        if (res?.blockedRunning) {
          if (state.activeThreadId === tid && state.threadDetail?.thread && res.thread) {
            state.threadDetail.thread = res.thread;
          }
          if (res?.thread) patchThreadInLocalSnapshot(res.thread);
          if (state.busyThreadIds.size === 0 && res?.snapshot) applySnapshot(res.snapshot);
          else render();
          showToast("⚠️ 该讨论串仍在后台运行中，已自动校正为运行中（未归档）");
          return;
        }
        const nextThread = res?.thread || { id: tid, status: "resolved", unread: false };
        if (state.activeThreadId === tid && state.threadDetail?.thread) {
          state.threadDetail.thread = { ...state.threadDetail.thread, ...nextThread };
        }
        patchThreadInLocalSnapshot(nextThread);
        if (state.busyThreadIds.size === 0) {
          if (res?.snapshot) applySnapshot(res.snapshot);
          if (hadSiblings) refreshSnapshot();
        } else {
          render();
        }
        if (res?.archiveSynced === false) {
          showToast("⚠️ 已标记为已解决，但原生侧边栏归档未同步（可在设置中点「对齐归档」）");
        } else {
          showToast("已标记为已解决");
        }
      } catch (err) {
        state.busyThreadIds.delete(tid);
        render();
        throw err;
      }
    } else if (act === "thread-reopen") {
      const tid = el.dataset.tid;
      if (!tid || state.busyThreadIds.has(tid)) return;
      const hadSiblings = state.busyThreadIds.size > 0;
      state.busyThreadIds.add(tid);
      render();
      try {
        const res = await callTool("app_update_thread", {
          projectKey: state.activeKey,
          threadId: tid,
          status: "idle"
        });
        state.busyThreadIds.delete(tid);
        const nextThread = res?.thread || { id: tid, status: "idle" };
        if (state.activeThreadId === tid && state.threadDetail?.thread) {
          state.threadDetail.thread = { ...state.threadDetail.thread, ...nextThread };
        }
        patchThreadInLocalSnapshot(nextThread);
        if (state.busyThreadIds.size === 0) {
          if (res?.snapshot) applySnapshot(res.snapshot);
          if (hadSiblings) refreshSnapshot();
        } else {
          render();
        }
        if (res?.archiveSynced === false) {
          showToast("⚠️ 已重新打开，但原生侧边栏取消归档未同步");
        } else if (res?.thread?.status === "working") {
          showToast("已重新打开（检测到该讨论串仍在后台运行中）");
        } else {
          showToast("已重新打开讨论串");
        }
      } catch (err) {
        state.busyThreadIds.delete(tid);
        render();
        throw err;
      }
    } else if (act === "jump-instructions") {
      state.activeView = "project";
      state.activeTab = "memory";
      state.settingsSubTab = "memory";
      state.animHint = "tab";
      render();
      requestAnimationFrame(() => document.getElementById("ed-instructions")?.focus());
    } else if (act === "jump-env-settings") {
      state.activeView = "project";
      state.activeTab = "memory";
      state.settingsSubTab = "env";
      state.animHint = "tab";
      render();
    } else if (act === "browse-dir") {
      state.contextFilter = "";
      await loadFolder(el.dataset.path);
    } else if (act === "browse-dir-jump") {
      state.activeView = "project";
      state.activeTab = "context";
      state.contextFilter = "";
      render();
      await loadFolder(el.dataset.path);
    } else if (act === "browse-root") {
      state.browseDir = null;
      state.contextFilter = "";
      renderMain();
    } else if (act === "open-file") {
      await openLocalFileInSidePane(el.dataset.path);
    } else if (act === "preview-file") {
      await openFilePreviewModal(el.dataset.path);
    } else if (act === "close-file-preview") {
      state.filePreview = null;
      renderModalOnly();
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
      state.confirmDeleteKey = null;
      if (state.settingsSubTab === "usage") state.showUsagePopover = false;
      renderPopoversAndHeader();
      renderMain();
      if (state.settingsSubTab === "usage" && state.usageDetail?.projectKey !== state.activeKey) {
        await refreshProjectUsage();
      }
    } else if (act === "save-instructions") {
      if (state.busyActions.has("save-instructions")) return;
      const inp = document.getElementById("ed-instructions");
      const content = inp ? inp.value : state.drafts.instructions ?? "";
      state.busyActions.add("save-instructions");
      renderMain();
      try {
        await callTool("app_save_instructions", { projectKey: state.activeKey, content });
        state.drafts.instructions = null;
        state.drafts.instructionsKey = null;
        state.instrSyncRev++;
        if (inp) delete inp.dataset.dirty;
        await refreshSnapshot();
        showToast("项目指令已保存");
      } finally {
        state.busyActions.delete("save-instructions");
        renderMain();
      }
    } else if (act === "edit-memory-index") {
      const reqKey = state.activeKey;
      const res = await callTool("app_read_memory", { projectKey: reqKey });
      if (state.activeKey !== reqKey) return;
      state.editingCustomization = null;
      state.editingTopic = "MEMORY.md";
      state.editingContent = res.content || "";
      state.drafts.memEditor = null;
      state.editingSyncRev++;
      renderModalOnly();
      requestAnimationFrame(() => document.getElementById("ed-mem-content")?.focus());
    } else if (act === "edit-topic") {
      const reqKey = state.activeKey;
      const res = await callTool("app_read_memory", {
        projectKey: reqKey,
        topicName: el.dataset.name
      });
      if (state.activeKey !== reqKey) return;
      state.editingCustomization = null;
      state.editingTopic = res.filename;
      state.editingContent = res.content || "";
      state.drafts.memEditor = null;
      state.editingSyncRev++;
      renderModalOnly();
      requestAnimationFrame(() => document.getElementById("ed-mem-content")?.focus());
    } else if (act === "edit-customization") {
      const reqKey = state.activeKey;
      const filePath = el.dataset.path;
      if (!filePath || !reqKey) return;
      const res = await callTool("app_read_customization", {
        projectKey: reqKey,
        filePath
      });
      if (state.activeKey !== reqKey) return;
      state.editingTopic = null;
      state.editingCustomization = {
        path: res.path || filePath,
        relPath: res.relPath || el.dataset.name || pathBaseName(filePath),
        name: res.name || el.dataset.name || pathBaseName(filePath),
        kind: res.kind || el.dataset.kind || "rule",
        scope: res.scope || "project"
      };
      state.editingContent = res.content || "";
      state.drafts.memEditor = null;
      state.editingSyncRev++;
      renderModalOnly();
      requestAnimationFrame(() => document.getElementById("ed-mem-content")?.focus());
    } else if (act === "close-mem-editor") {
      state.editingTopic = null;
      state.editingCustomization = null;
      state.drafts.memEditor = null;
      renderModalOnly();
    } else if (act === "save-mem-editor") {
      if (state.busyActions.has("save-mem-editor")) return;
      const reqKey = state.activeKey;
      const content = document.getElementById("ed-mem-content")?.value ?? state.drafts.memEditor ?? "";
      const cust = state.editingCustomization;
      state.busyActions.add("save-mem-editor");
      renderModalOnly();
      try {
        if (cust) {
          const res = await callTool("app_save_customization", {
            projectKey: reqKey,
            filePath: cust.path,
            kind: cust.kind,
            name: cust.name,
            content
          });
          state.editingCustomization = null;
          state.drafts.memEditor = null;
          if (res?.snapshot) applySnapshotIfSameProject(reqKey, res.snapshot);
          else if (state.activeKey === reqKey) await refreshSnapshot();
          showToast(`已保存 ${cust.relPath || cust.name}`);
        } else {
          const isIdx = state.editingTopic === "MEMORY.md";
          await callTool("app_save_memory", {
            projectKey: reqKey,
            target: isIdx ? "index" : "topic",
            topicName: isIdx ? undefined : state.editingTopic,
            content
          });
          state.editingTopic = null;
          state.drafts.memEditor = null;
          if (state.activeKey === reqKey) await refreshSnapshot();
          showToast("记忆已保存");
        }
      } finally {
        state.busyActions.delete("save-mem-editor");
        renderModalOnly();
      }
    } else if (act === "toggle-new-rule") {
      state.showNewRule = !state.showNewRule;
      renderMain();
      if (state.showNewRule) {
        requestAnimationFrame(() => document.getElementById("new-rule-name")?.focus());
      }
    } else if (act === "submit-new-rule") {
      if (state.busyActions.has("submit-new-rule")) return;
      const reqKey = state.activeKey;
      const ruleName = document.getElementById("new-rule-name")?.value.trim();
      const content = document.getElementById("new-rule-body")?.value ?? "";
      if (!ruleName) {
        showToast("⚠️ 请输入规则文件名");
        return;
      }
      state.busyActions.add("submit-new-rule");
      renderMain();
      try {
        const res = await callTool("app_save_customization", {
          projectKey: reqKey,
          kind: "rule",
          name: ruleName,
          content
        });
        if (state.activeKey === reqKey) {
          state.showNewRule = false;
          if (res?.snapshot) applySnapshot(res.snapshot);
          else await refreshSnapshot();
        }
        showToast(`已创建项目规则 ${res?.item?.relPath || ruleName}`);
      } finally {
        state.busyActions.delete("submit-new-rule");
        renderMain();
      }
    } else if (act === "toggle-new-topic") {
      state.showNewTopic = !state.showNewTopic;
      renderMain();
    } else if (act === "submit-new-topic") {
      if (state.busyActions.has("submit-new-topic")) return;
      const topicName = document.getElementById("new-topic-name")?.value.trim();
      const content = document.getElementById("new-topic-body")?.value ?? "";
      if (!topicName) {
        showToast("⚠️ 请输入专题文件名");
        return;
      }
      state.busyActions.add("submit-new-topic");
      renderMain();
      try {
        await callTool("app_save_memory", {
          projectKey: state.activeKey,
          target: "topic",
          topicName,
          content
        });
        state.showNewTopic = false;
        await refreshSnapshot();
        showToast(`已创建专题记忆 ${topicName}`);
      } finally {
        state.busyActions.delete("submit-new-topic");
        renderMain();
      }
    } else if (act === "ask-confirm-delete") {
      state.confirmDeleteKey = el.dataset.delkey;
      renderMain();
    } else if (act === "cancel-confirm-delete") {
      state.confirmDeleteKey = null;
      renderMain();
    } else if (act === "del-topic") {
      const name = el.dataset.name;
      state.confirmDeleteKey = null;
      await callTool("app_delete_memory_topic", {
        projectKey: state.activeKey,
        topicName: name
      });
      if (state.editingTopic === name) {
        state.editingTopic = null;
        state.drafts.memEditor = null;
      }
      await refreshSnapshot();
      showToast(`已删除 ${name}`);
    } else if (act === "slim-memory") {
      await sendToCoordinator(
        `［记忆瘦身请求］请检查项目「${state.snapshot?.activeProject?.config?.name}」的 MEMORY.md，将冗长历史明细逐字拆分到 memory/topics/ 专题文件，并保留精炼索引以降低 MEMORY.md 字节占用。`,
        "MEMORY.md 瘦身"
      );
    } else if (act === "send-nl-mem") {
      const inp = document.getElementById("nl-mem-input");
      const val = inp?.value.trim();
      if (!val) return;
      const ok = await sendToCoordinator(
        `［记忆修改指令］项目：${state.snapshot?.activeProject?.config?.name} (${state.activeKey})\n请按以下要求更新本项目的 MEMORY.md 或 memory/topics/ 专题记忆：${val}`,
        "修改项目记忆"
      );
      if (ok && inp) inp.value = "";
    } else if (act === "toggle-new-routine") {
      state.showNewRoutine = !state.showNewRoutine;
      if (!state.showNewRoutine) state.editingRoutineId = null;
      renderMain();
    } else if (act === "edit-routine") {
      state.editingRoutineId = el.dataset.rid;
      state.showNewRoutine = true;
      renderMain();
    } else if (act === "save-routine") {
      if (state.busyActions.has("save-routine")) return;
      const name = document.getElementById("rt-name")?.value.trim();
      const cron = document.getElementById("rt-cron")?.value.trim();
      const target = document.getElementById("rt-target")?.value || "coordinator";
      const model = readModelPickerValue("rt-model", "rt-model-custom", "inherit");
      const prompt = document.getElementById("rt-prompt")?.value.trim();
      if (!name || !cron || !prompt) {
        showToast("⚠️ 请填写例程名称、5 段 Cron 和执行指令");
        return;
      }
      const existing = state.editingRoutineId
        ? (state.snapshot?.activeProject?.routines || []).find((r) => r.id === state.editingRoutineId)
        : null;
      state.busyActions.add("save-routine");
      renderMain();
      try {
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
      } finally {
        state.busyActions.delete("save-routine");
        renderMain();
      }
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
      const rid = el.dataset.rid;
      state.confirmDeleteKey = null;
      const res = await callTool("app_delete_routine", {
        projectKey: state.activeKey,
        routineId: rid
      });
      if (state.editingRoutineId === rid) {
        state.editingRoutineId = null;
        state.showNewRoutine = false;
      }
      applySnapshot(res.snapshot);
      showToast("已删除定时巡查");
    } else if (act === "run-routine") {
      const rid = el.dataset.rid;
      const lockKey = `run-rt:${rid}`;
      if (state.busyActions.has(lockKey)) return;
      state.busyActions.add(lockKey);
      renderMain();
      try {
        await callTool("app_run_routine_now", {
          projectKey: state.activeKey,
          routineId: rid
        });
        showToast("已触发立即执行，请留意协调者或讨论串进展");
      } finally {
        state.busyActions.delete(lockKey);
        renderMain();
      }
    } else if (act === "save-general") {
      if (state.busyActions.has("save-general")) return;
      const reqKey = state.activeKey;
      const name = document.getElementById("set-name")?.value.trim();
      if (!name) {
        showToast("⚠️ 项目名称不能为空");
        return;
      }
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
      state.busyActions.add("save-general");
      renderMain();
      try {
        const res = await callTool("app_update_project", {
          projectKey: reqKey,
          patch: { name, description, models: { coordinator, threadDefault, customPresets: nextPresets } }
        });
        applySnapshotIfSameProject(reqKey, res.snapshot);
        showToast("通用与模型设置已保存");
      } finally {
        state.busyActions.delete("save-general");
        renderMain();
      }
    } else if (act === "add-linked-dir") {
      const reqKey = state.activeKey;
      const inp = document.getElementById("add-linked-path");
      const p = inp?.value.trim();
      if (!p) return;
      const cur = state.snapshot?.activeProject?.config?.linkedDirs || [];
      const normNew = normalizeUiPath(p);
      if (cur.some((d) => normalizeUiPath(d.path) === normNew)) {
        showToast("⚠️ 该目录已关联，无需重复添加");
        return;
      }
      const label = pathBaseName(p) || p;
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { linkedDirs: [...cur, { path: p, label, isDefault: false }] }
      });
      if (inp) inp.value = "";
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast("已添加关联文件夹");
    } else if (act === "remove-linked-dir") {
      const reqKey = state.activeKey;
      const targetNorm = normalizeUiPath(el.dataset.path);
      state.confirmDeleteKey = null;
      const cur = (state.snapshot?.activeProject?.config?.linkedDirs || []).filter(
        (d) => d.isDefault || normalizeUiPath(d.path) !== targetNorm
      );
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { linkedDirs: cur }
      });
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast("已移除关联文件夹");
    } else if (act === "toggle-pause") {
      const reqKey = state.activeKey;
      const curPaused = Boolean(state.snapshot?.activeProject?.config?.paused);
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { paused: !curPaused }
      });
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast(!curPaused ? "项目已暂停" : "项目已恢复");
    } else if (act === "toggle-archive-resolved") {
      const reqKey = state.activeKey;
      const curVal = state.snapshot?.activeProject?.config?.archiveResolvedThreads !== false;
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { archiveResolvedThreads: !curVal }
      });
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast(!curVal ? "已开启：已解决讨论串自动归档" : "已关闭：已解决讨论串保留在左侧");
    } else if (
      act === "toggle-scope-lock" ||
      act === "toggle-confirm-dangerous" ||
      act === "toggle-quality-gate" ||
      act === "save-guardrails-gate"
    ) {
      if (state.busyActions.has("save-guardrails-gate")) return;
      const reqKey = state.activeKey;
      const cfg = state.snapshot?.activeProject?.config || {};
      const prevGr = cfg.guardrails || {};
      const prevQg = cfg.qualityGate || {};
      const blockedEl = document.getElementById("set-blocked-paths");
      const blockedRaw = blockedEl ? blockedEl.value : (prevGr.blockedPaths || []).join(", ");
      const blockedPaths = blockedRaw.split(",").map((s) => s.trim()).filter(Boolean);
      const cmdEl = document.getElementById("set-qg-command");
      const retriesEl = document.getElementById("set-qg-max-retries");
      const parsedRetries = retriesEl ? parseInt(retriesEl.value, 10) : Number(prevQg.maxRetries ?? 2);
      const maxRetries = Number.isFinite(parsedRetries) ? Math.min(5, Math.max(1, parsedRetries)) : 2;
      const nextEnforce = act === "toggle-scope-lock" ? !(prevGr.enforceScopeLock !== false) : prevGr.enforceScopeLock !== false;
      const nextConfirm = act === "toggle-confirm-dangerous" ? !Boolean(prevGr.confirmDangerousCommands) : Boolean(prevGr.confirmDangerousCommands);
      const nextQgEnabled = act === "toggle-quality-gate" ? !Boolean(prevQg.enabled) : Boolean(prevQg.enabled);
      const nextCommand = cmdEl ? cmdEl.value.trim() : (prevQg.command || "");
      const patch = {
        guardrails: {
          enforceScopeLock: nextEnforce,
          confirmDangerousCommands: nextConfirm,
          blockedPaths
        },
        qualityGate: {
          enabled: nextQgEnabled,
          command: nextCommand,
          timeoutSec: Number(prevQg.timeoutSec || 60),
          maxRetries
        }
      };
      state.busyActions.add("save-guardrails-gate");
      renderMain();
      try {
        const res = await callTool("app_update_project", {
          projectKey: reqKey,
          patch
        });
        state.guardrailsSyncRev++;
        applySnapshotIfSameProject(reqKey, res.snapshot);
        if (act === "toggle-scope-lock") {
          showToast(nextEnforce ? "已开启 scopePaths 防冲突锁" : "已关闭 scopePaths 防冲突锁");
        } else if (act === "toggle-confirm-dangerous") {
          showToast(nextConfirm ? "已开启高危终端命令强制二次确认" : "已关闭高危终端命令二次确认");
        } else if (act === "toggle-quality-gate") {
          showToast(nextQgEnabled ? (nextCommand ? "已开启完工自动质检门禁" : "已开启自动质检门禁，请填写验收命令并保存") : "已关闭完工自动质检门禁");
        } else {
          showToast("安全护栏与自动质检门禁已保存");
        }
      } finally {
        state.busyActions.delete("save-guardrails-gate");
        renderMain();
      }
    } else if (act === "toggle-auto-update") {
      const curVal = Boolean(state.snapshot?.pluginUpdate?.autoInstallUpdates);
      const res = await callTool("app_updater_action", {
        action: "set_prefs",
        autoInstallUpdates: !curVal
      });
      if (state.snapshot && res?.pluginUpdate) state.snapshot.pluginUpdate = res.pluginUpdate;
      renderMain();
      showToast(!curVal ? "已开启新版本自动下载安装" : "已切换为手动确认更新");
    } else if (act === "save-cross-allow") {
      const reqKey = state.activeKey;
      const raw = document.getElementById("set-cross-allow")?.value ?? "";
      const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
      const res = await callTool("app_update_project", {
        projectKey: reqKey,
        patch: { crossProjectReadAllowlist: list }
      });
      applySnapshotIfSameProject(reqKey, res.snapshot);
      showToast("跨项目只读权限已保存");
    } else if (act === "tray-cmd") {
      await callTool("app_tray_control", { action: el.dataset.cmd });
      setTimeout(() => refreshSnapshot(), 600);
      showToast("已执行系统提醒指令");
    } else if (act === "sync-native-threads" || act === "sync-native-and-summarize") {
      if (state.syncingLegacy) return;
      const wakeSummarize = act === "sync-native-and-summarize";
      const includeArchived = Boolean(document.getElementById("sync-include-archived")?.checked);
      state.syncingLegacy = true;
      renderMain();
      try {
        const res = await callTool("app_sync_native_threads", {
          projectKey: state.activeKey,
          includeArchived,
          archiveOlderThanDays: 14,
          wakeCoordinatorToSummarize: wakeSummarize
        });
        applySnapshot(res.snapshot);
        if (res.importedCount > 0) {
          const archMsg = res.archivedNativeCount > 0 ? `，同步归档 ${res.archivedNativeCount} 条超期旧对话` : "";
          const failMsg = res.archiveFailedCount > 0 ? `（${res.archiveFailedCount} 条归档失败，可点「对齐归档」补齐）` : "";
          showToast(`${res.archiveFailedCount > 0 ? "⚠️ " : ""}已收编 ${res.importedCount} 条历史对话${archMsg}${wakeSummarize ? "，已通知协调者提炼 MEMORY.md" : ""}${failMsg}`);
        } else {
          showToast(`未发现新的未纳管对话（已跳过 ${res.skippedExistingCount || 0} 条）`);
        }
      } finally {
        state.syncingLegacy = false;
        renderMain();
      }
    } else if (act === "reconcile-resolved-archives") {
      if (state.reconcilingArchives || !state.activeKey) return;
      state.reconcilingArchives = true;
      renderMain();
      try {
        const res = await callTool("app_reconcile_resolved_archives", { projectKey: state.activeKey });
        if (res?.snapshot) applySnapshot(res.snapshot);
        if (res?.skippedReason === "auto_archive_disabled") {
          showToast(res.message || "本项目已关闭自动归档");
        } else if (res?.failedCount > 0) {
          showToast(`⚠️ 已补齐归档 ${res.archivedCount || 0} 条，仍有 ${res.failedCount} 条归档失败`);
        } else if (res?.archivedCount > 0 || res?.skippedRunningCount > 0) {
          const parts = [];
          if (res.archivedCount > 0) parts.push(`补齐归档 ${res.archivedCount} 条`);
          if (res.skippedRunningCount > 0) parts.push(`${res.skippedRunningCount} 条仍在运行已恢复`);
          showToast(`已完成对齐：${parts.join("，")}`);
        } else {
          showToast(`全部 ${res?.totalResolved || 0} 条已解决讨论串均已对齐`);
        }
      } finally {
        state.reconcilingArchives = false;
        renderMain();
      }
    } else if (act === "open-update-card") {
      if (state.activeKey) {
        state.activeView = "project";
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
        showToast(res?.hasUpdate ? `发现新版本 v${res.latestVersion}` : `当前已是最新版本 v${res?.currentVersion || UI_VERSION}`);
      }
    } else if (act === "check-update") {
      if (state.checkingUpdate) return;
      state.checkingUpdate = true;
      renderMain();
      try {
        const res = await callTool("app_updater_action", { action: "check", force: true });
        if (state.snapshot && res?.pluginUpdate) state.snapshot.pluginUpdate = res.pluginUpdate;
        if (res?.error) showToast(`⚠️ 检查更新失败：${res.error}`);
        else if (res?.hasUpdate) showToast(`发现新版本 v${res.latestVersion}，可点击一键热更新`);
        else showToast(`当前已是最新版本 v${res?.currentVersion || UI_VERSION}`);
      } finally {
        state.checkingUpdate = false;
        renderMain();
      }
    } else if (act === "install-update") {
      if (state.installingUpdate) return;
      state.installingUpdate = true;
      renderMain();
      try {
        const res = await callTool("app_updater_action", { action: "install" });
        if (state.snapshot && res?.pluginUpdate) state.snapshot.pluginUpdate = res.pluginUpdate;
        if (res?.ok && res?.updated) {
          if (res?.restarting || res?.mcpReloadScheduled) {
            beginPostUpdateReloadCountdown(res.currentVersion || "", 2400);
          } else {
            showToast(res.message || `已更新至 v${res.currentVersion}，重开面板即可加载新界面`);
          }
        } else if (res?.ok && !res?.updated) {
          showToast(res.message || `当前已是最新版本 v${res.currentVersion}`);
        } else {
          showToast(`⚠️ 热更新失败：${res?.error || "请稍后重试"}`);
        }
      } finally {
        state.installingUpdate = false;
        render();
      }
    } else if (act === "confirm-unregister-proj") {
      if (state.busyActions.has("confirm-unregister-proj")) return;
      const removedName = state.snapshot?.activeProject?.config?.name || state.activeKey;
      state.busyActions.add("confirm-unregister-proj");
      renderMain();
      try {
        const res = await callTool("app_unregister_project", { projectKey: state.activeKey });
        state.confirmDeleteKey = null;
        state.activeKey = null;
        state.activeTab = "threads";
        state.activeThreadId = null;
        applySnapshot(res.snapshot);
        showToast(`已移除项目「${removedName}」（本地文件未删除${res?.repairedMappings > 0 ? `，自动修复 ${res.repairedMappings} 条会话映射` : ""}）`);
      } finally {
        state.busyActions.delete("confirm-unregister-proj");
        render();
      }
    } else if (act === "toggle-tab-menu") {
      state.showTabMenu = !state.showTabMenu;
      renderPopoversAndHeader();
    } else if (act === "close-dash-tab") {
      e.stopPropagation();
      const did = el.dataset.did;
      const res = await callTool("app_set_dashboard_pinned", {
        projectKey: state.activeKey,
        dashboardId: did,
        pinned: false
      });
      if (state.activeTab === `dash:${did}`) state.activeTab = "threads";
      applySnapshot(res.snapshot);
      showToast("已关闭标签页（随时可在 ＋ 重新打开）");
    } else if (act === "open-dash") {
      const did = el.dataset.did;
      const res = await callTool("app_set_dashboard_pinned", {
        projectKey: state.activeKey,
        dashboardId: did,
        pinned: true
      });
      state.activeView = "project";
      state.activeTab = `dash:${did}`;
      if (res.dashboard) state.dashboardsById[getDashCacheKey(state.activeKey, did)] = res.dashboard;
      applySnapshot(res.snapshot);
      await refreshDashboard(did, true);
    } else if (act === "retry-dash") {
      const did = el.dataset.did;
      delete state.dashErrorsById[getDashCacheKey(state.activeKey, did)];
      renderMain();
      await refreshDashboard(did, false);
    } else if (act === "create-dash") {
      if (state.busyActions.has("create-dash")) return;
      const existing = state.snapshot?.activeProject?.dashboards || [];
      const newId = existing.some((d) => d.id === "overview") ? `board-${Date.now().toString(36).slice(-4)}` : "overview";
      const newTitle = existing.length === 0 ? `${state.snapshot?.activeProject?.config?.name || "项目"} · 进度总览` : `自定义看板 ${existing.length + 1}`;
      state.busyActions.add("create-dash");
      try {
        const res = await callTool("app_create_dashboard", {
          projectKey: state.activeKey,
          id: newId,
          title: newTitle
        });
        state.activeView = "project";
        state.activeTab = `dash:${res.dashboard.id}`;
        state.dashboardsById[getDashCacheKey(state.activeKey, res.dashboard.id)] = res.dashboard;
        applySnapshot(res.snapshot);
        showToast(`已创建交互总览「${res.dashboard.title}」`);
      } finally {
        state.busyActions.delete("create-dash");
      }
    } else if (act === "dash-sec") {
      state.activeDashSection = el.dataset.sec;
      renderMain();
    } else if (act === "send-dash-comment") {
      const inp = document.getElementById("dash-comment-input");
      const val = inp?.value.trim();
      if (!val) return;
      const ok = await sendToCoordinator(
        `［总览留言］关于「${el.dataset.title}」：${val}`,
        `总览留言 · ${el.dataset.title}`
      );
      if (ok && inp) inp.value = "";
    }
  } catch (err) {
    showToast(`⚠️ 操作失败：${err.message}`);
  }
});

// Keyboard Shortcuts (Strict CJK IME Guard at Top!)
document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229 || state.isComposing) return;

  // Autocomplete navigation inside thread composer
  if (state.acMode && e.target.id === "thread-followup-input") {
    const items = getFilteredAcItems();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length > 0) {
        state.acIndex = (state.acIndex + 1) % items.length;
        updateAcActiveIndexOnly();
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0) {
        state.acIndex = (state.acIndex - 1 + items.length) % items.length;
        updateAcActiveIndexOnly();
      }
      return;
    }
    if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") {
      if (items.length > 0) {
        e.preventDefault();
        applyAcItem(state.acIndex);
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      state.acMode = null;
      renderThreadAcMenu();
      return;
    }
  }

  // Inline rename Enter/Esc
  if (e.target.id === "inline-rename-input") {
    if (e.key === "Enter") {
      e.preventDefault();
      document.querySelector('[data-act="commit-rename-thread"]')?.click();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      document.querySelector('[data-act="cancel-rename-thread"]')?.click();
      return;
    }
  }

  // Ctrl+S / Cmd+S inside Memory, Rules/Skills, or Instructions editors
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    if (state.editingTopic || state.editingCustomization) {
      e.preventDefault();
      document.querySelector('[data-act="save-mem-editor"]')?.click();
      return;
    }
    if (e.target.id === "ed-instructions") {
      e.preventDefault();
      document.querySelector('[data-act="save-instructions"]')?.click();
      return;
    }
  }

  // Single-line Enter shortcuts
  if (e.key === "Enter" && !e.shiftKey) {
    if (e.target.id === "nl-mem-input") {
      e.preventDefault();
      document.querySelector('[data-act="send-nl-mem"]')?.click();
      return;
    }
    if (e.target.id === "dash-comment-input") {
      e.preventDefault();
      document.querySelector('[data-act="send-dash-comment"]')?.click();
      return;
    }
    if (e.target.id === "custom-emoji-input") {
      e.preventDefault();
      document.querySelector('[data-act="apply-custom-emoji"]')?.click();
      return;
    }
  }

  // Ctrl+Enter submits thread composer
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && e.target.id === "thread-followup-input") {
    e.preventDefault();
    document.querySelector('[data-act="send-thread-followup"]')?.click();
    return;
  }

  // Escape hierarchy: popovers -> modals -> inline drawers -> thread drill-in
  if (e.key === "Escape") {
    if (closeAllPopovers()) return;
    if (state.worktreeConfirm) {
      state.worktreeConfirm = null;
      renderModalOnly();
      return;
    }
    if (state.showGuide) {
      state.showGuide = false;
      renderModalOnly();
      renderPopoversAndHeader();
      return;
    }
    if (state.filePreview) {
      state.filePreview = null;
      renderModalOnly();
      return;
    }
    if (state.editingTopic || state.editingCustomization) {
      state.editingTopic = null;
      state.editingCustomization = null;
      state.drafts.memEditor = null;
      renderModalOnly();
      return;
    }
    if (state.showNewProject) {
      state.showNewProject = false;
      state.detectedNative = null;
      renderModalOnly();
      return;
    }
    if (state.inspectorDrawerOpen) {
      state.inspectorDrawerOpen = false;
      renderInspector();
      renderPopoversAndHeader();
      return;
    }
    if (state.showNewThread) {
      state.showNewThread = false;
      renderMain();
      return;
    }
    if (state.showNewRoutine) {
      state.showNewRoutine = false;
      state.editingRoutineId = null;
      renderMain();
      return;
    }
    if (state.showNewTopic) {
      state.showNewTopic = false;
      renderMain();
      return;
    }
    if (state.showNewRule) {
      state.showNewRule = false;
      renderMain();
      return;
    }
    if (state.activeTab === "threads" && state.activeThreadId) {
      const tag = document.activeElement?.tagName;
      if (tag !== "TEXTAREA" && tag !== "INPUT" && tag !== "SELECT") {
        closeThreadDetail();
        refreshSnapshot();
      }
    }
  }
});

// ============================================================================
// CHAINED POLLING & MCP APPS SDK LIFECYCLE
// ============================================================================

function applyHostThemeAndContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

async function runPollTick() {
  if (document.hidden || state.postUpdateReloadPending) return;
  if (activeWriteToolCalls > 0 || state.busyThreadIds.size > 0 || activeToolCalls >= 2) return;
  state.pollTickCount++;

  if (state.activeView === "project" && state.activeTab === "threads" && state.activeThreadId) {
    await refreshThreadDetail(state.activeThreadId, { fromPoll: true });
    // Periodically sync light sidebar counts every ~4 ticks (~14s) while reading a thread
    if (state.pollTickCount % 4 === 0 && !hasAnyPopoverOpen()) {
      await refreshSnapshot(null, { fromPoll: true });
    }
    return;
  }

  // With our DOM morpher + draft protection, background polls NEVER disrupt typing or popovers!
  // Still skip during active popover interaction or IME composition to avoid any surprise shift.
  if (state.isComposing || hasAnyPopoverOpen() || state.renamingThreadId) return;
  await refreshSnapshot(null, { fromPoll: true });
}

function computePollIntervalMs() {
  const viewingThread = state.activeView === "project" && state.activeTab === "threads" && Boolean(state.activeThreadId);
  if (viewingThread) return 3000;
  const activeThreads = state.snapshot?.activeProject?.threads || [];
  if (activeThreads.some((t) => t.status === "working")) return 3000;
  const projects = state.snapshot?.projects || [];
  if (projects.some((p) => Number(p.workingCount || 0) > 0)) return 3000;
  return 8000;
}

function scheduleNextPoll(delayMs = null) {
  clearTimeout(state.pollTimer);
  const wait = typeof delayMs === "number" && delayMs >= 0 ? delayMs : computePollIntervalMs();
  state.pollTimer = setTimeout(async () => {
    try {
      await runPollTick();
    } finally {
      scheduleNextPoll();
    }
  }, wait);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.snapshot && !state.postUpdateReloadPending) {
    scheduleNextPoll(250);
  }
});

let inspectorResizeRaf = 0;
let lastInspectorDocked = null;
window.addEventListener("resize", () => {
  if (inspectorResizeRaf) return;
  inspectorResizeRaf = requestAnimationFrame(() => {
    inspectorResizeRaf = 0;
    if (!state.snapshot) return;
    const nowDocked = canDockInspector();
    if (nowDocked && lastInspectorDocked === false) {
      state.inspectorDrawerOpen = false;
    }
    lastInspectorDocked = nowDocked;
    renderInspector();
    renderPopoversAndHeader();
  });
});

// Render immediate shimmer skeleton before handshake completes
render();

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applySnapshot(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyHostThemeAndContext(ctx);
};

(async () => {
  try {
    await app.connect();
    state.caps = app.getHostCapabilities() || {};
    const initCtx = app.getHostContext();
    applyHostThemeAndContext(initCtx);
    // If rendered inline with a maxHeight constraint, report a comfortable height once
    if (initCtx?.containerDimensions?.maxHeight) {
      try {
        app.sendSizeChanged({ height: Math.min(680, Number(initCtx.containerDimensions.maxHeight) || 680) });
      } catch {}
    }
    if (!state.snapshot) {
      await refreshSnapshot();
    }
    scheduleNextPoll();
  } catch (e) {
    state.bootError = e?.message || "MCP App 握手失败";
    render();
  }
})();
