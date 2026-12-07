// Zero-dependency SEP-1865 MCP Apps JSON-RPC 2.0 postMessage client bridge.
// Drop-in replacement for @modelcontextprotocol/ext-apps App + host theme helpers.

const PROTOCOL_VERSION = "2026-01-26";
const DEFAULT_REQUEST_TIMEOUT_MS = 125_000;

export function getDocumentTheme() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyDocumentTheme(theme) {
  if (!theme) return;
  const el = document.documentElement;
  el.setAttribute("data-theme", theme);
  el.style.colorScheme = theme;
}

export function applyHostStyleVariables(vars, target = document.documentElement) {
  if (!vars || typeof vars !== "object") return;
  for (const [k, v] of Object.entries(vars)) {
    if (v !== undefined && v !== null && String(k).startsWith("--")) {
      target.style.setProperty(k, String(v));
    }
  }
}

export function applyHostFonts(cssText) {
  if (!cssText) return;
  let styleEl = document.getElementById("__mcp-host-fonts");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "__mcp-host-fonts";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = cssText;
}

export class App {
  constructor(appInfo, appCapabilities = {}, options = { autoResize: false }) {
    this._appInfo = appInfo || { name: "mcp-app", version: "1.0.0" };
    this._appCapabilities = appCapabilities || {};
    this._options = options || {};
    this._target = null;
    this._nextId = 1;
    this._pending = new Map();
    this._connected = false;
    this._hostCapabilities = undefined;
    this._hostInfo = undefined;
    this._hostContext = undefined;
    this.ontoolresult = undefined;
    this.onhostcontextchanged = undefined;
    this.ontoolinput = undefined;
    this.ontoolinputpartial = undefined;
    this.ontoolcancelled = undefined;
    this.onteardown = undefined;
    this._onMessage = (ev) => this._handleMessage(ev);
  }

  _post(payload) {
    if (!this._target) throw new Error("MCP App bridge is not connected");
    this._target.postMessage(payload, "*");
  }

  _handleMessage(ev) {
    // Strict source identity check prevents detached sandboxed preview iframes (ev.source === null) from spoofing JSON-RPC
    if (this._target && ev.source !== this._target) return;
    const msg = ev.data;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;

    // JSON-RPC response to our outgoing request
    if (msg.id !== undefined && !msg.method) {
      const entry = this._pending.get(msg.id);
      if (!entry) return;
      this._pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Incoming JSON-RPC request from host
    if (msg.method && msg.id !== undefined) {
      if (msg.method === "ping") {
        this._post({ jsonrpc: "2.0", id: msg.id, result: {} });
        return;
      }
      if (msg.method === "ui/resource-teardown") {
        Promise.resolve()
          .then(() => (this.onteardown ? this.onteardown(msg.params || {}) : {}))
          .then(
            (res) => this._post({ jsonrpc: "2.0", id: msg.id, result: res && typeof res === "object" ? res : {} }),
            () => this._post({ jsonrpc: "2.0", id: msg.id, result: {} })
          );
        return;
      }
      this._post({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` }
      });
      return;
    }

    // Incoming JSON-RPC notification from host
    if (msg.method) {
      const p = msg.params;
      if (msg.method === "ui/notifications/tool-result") {
        this.ontoolresult?.(p);
      } else if (msg.method === "ui/notifications/host-context-changed") {
        this._hostContext = { ...(this._hostContext || {}), ...(p || {}) };
        this.onhostcontextchanged?.(p);
      } else if (msg.method === "ui/notifications/tool-input") {
        this.ontoolinput?.(p);
      } else if (msg.method === "ui/notifications/tool-input-partial") {
        this.ontoolinputpartial?.(p);
      } else if (msg.method === "ui/notifications/tool-cancelled") {
        this.ontoolcancelled?.(p);
      }
    }
  }

  request(req, schemaOrOpts, maybeOpts) {
    const opts =
      maybeOpts && typeof maybeOpts === "object"
        ? maybeOpts
        : schemaOrOpts && typeof schemaOrOpts === "object" && typeof schemaOrOpts.timeout === "number"
          ? schemaOrOpts
          : {};
    const timeoutMs = Number(opts.timeout) > 0 ? Number(opts.timeout) : DEFAULT_REQUEST_TIMEOUT_MS;
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`MCP App request timed out (${req.method})`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._post({
          jsonrpc: "2.0",
          id,
          method: req.method,
          params: req.params ?? {}
        });
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  notification(notif) {
    const msg =
      notif.params !== undefined
        ? { jsonrpc: "2.0", method: notif.method, params: notif.params }
        : { jsonrpc: "2.0", method: notif.method };
    this._post(msg);
  }

  async connect(target = window.parent) {
    if (this._connected) throw new Error("App is already connected");
    this._target = target;
    window.addEventListener("message", this._onMessage);
    try {
      const res = await this.request(
        {
          method: "ui/initialize",
          params: {
            appCapabilities: this._appCapabilities,
            appInfo: this._appInfo,
            protocolVersion: PROTOCOL_VERSION
          }
        },
        { timeout: 15_000 }
      );
      if (!res || typeof res !== "object") {
        throw new Error("Host sent invalid ui/initialize result");
      }
      this._hostCapabilities = res.hostCapabilities;
      this._hostInfo = res.hostInfo;
      this._hostContext = res.hostContext;
      this.notification({ method: "ui/notifications/initialized" });
      this._connected = true;
    } catch (err) {
      this.close();
      throw err;
    }
  }

  close() {
    window.removeEventListener("message", this._onMessage);
    for (const entry of this._pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("MCP App bridge closed"));
    }
    this._pending.clear();
    this._connected = false;
    this._target = null;
  }

  getHostCapabilities() {
    return this._hostCapabilities;
  }

  getHostVersion() {
    return this._hostInfo;
  }

  getHostContext() {
    return this._hostContext;
  }

  callServerTool(params, opts) {
    if (typeof params === "string") {
      throw new Error(`callServerTool expects an object { name, arguments }, got string "${params}"`);
    }
    return this.request({ method: "tools/call", params }, opts);
  }

  sendMessage(params, opts) {
    return this.request({ method: "ui/message", params }, opts);
  }

  updateModelContext(params, opts) {
    return this.request({ method: "ui/update-model-context", params }, opts);
  }

  openLink(params, opts) {
    return this.request({ method: "ui/open-link", params }, opts);
  }

  sendSizeChanged(params) {
    this.notification({ method: "ui/notifications/size-changed", params });
  }
}
