const DEFAULT_PORTS = { postgres: 5432, mysql: 3306 };

let portManuallyEdited = false;
let currentConfig = null;
let activeSnippet = "chatbot";
let lastStatusData = null;

const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const userBadge = document.getElementById("user-badge");
const logoutBtn = document.getElementById("logout-btn");

const dbTypeEl = document.getElementById("dbType");
const portEl = document.getElementById("port");
const portAutoHint = document.getElementById("port-auto-hint");
const passwordEl = document.getElementById("password");
const passwordBadge = document.getElementById("password-status-badge");
const configSourceBadge = document.getElementById("config-source-badge");
const configFeedback = document.getElementById("config-feedback");
const testConnBtn = document.getElementById("test-conn-btn");
const saveConfigBtn = document.getElementById("save-config-btn");

function showAlert(el, kind, message) {
  el.className = `alert alert-${kind}`;
  el.textContent = message;
  el.classList.remove("hidden");
}

function hideAlert(el) {
  el.classList.add("hidden");
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function checkSession() {
  const { ok, data } = await apiJson("/api/auth/me");
  if (ok && data.authenticated) {
    userBadge.textContent = data.username || "admin";
    loginView.classList.add("hidden");
    appView.classList.remove("hidden");
    await Promise.all([loadConfig(), refreshMcpStatus()]);
  } else {
    appView.classList.add("hidden");
    loginView.classList.remove("hidden");
  }
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideAlert(loginError);
  const username = document.getElementById("login-username").value;
  const password = document.getElementById("login-password").value;

  const { ok, data } = await apiJson("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });

  if (!ok) {
    showAlert(loginError, "error", data.error || "Sign in failed.");
    return;
  }

  document.getElementById("login-password").value = "";
  await checkSession();
});

logoutBtn.addEventListener("click", async () => {
  await apiJson("/api/auth/logout", { method: "POST" });
  await checkSession();
});

// Tab switching
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const target = btn.dataset.tab;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${target}`);
    });
    if (target === "connect") {
      await refreshMcpStatus();
    }
  });
});

// Auto-update default port when dbType changes unless manually edited
portEl.addEventListener("input", () => {
  const val = Number.parseInt(portEl.value, 10);
  const currentDefault = DEFAULT_PORTS[dbTypeEl.value];
  portManuallyEdited = val !== currentDefault;
  portAutoHint.textContent = portManuallyEdited ? "(custom port)" : "(auto-synced to DB type)";
});

dbTypeEl.addEventListener("change", () => {
  const nextDefault = DEFAULT_PORTS[dbTypeEl.value];
  const currentPort = Number.parseInt(portEl.value, 10);
  const isStandardDefault =
    currentPort === DEFAULT_PORTS.postgres || currentPort === DEFAULT_PORTS.mysql || !portEl.value;

  if (!portManuallyEdited || isStandardDefault) {
    portEl.value = String(nextDefault);
    portManuallyEdited = false;
    portAutoHint.textContent = "(auto-synced to DB type)";
  }
});

function populateConfigForm(cfg) {
  currentConfig = cfg;
  dbTypeEl.value = cfg.dbType;
  document.getElementById("sslMode").value = cfg.sslMode;
  document.getElementById("host").value = cfg.host;
  portEl.value = String(cfg.port);
  portManuallyEdited = cfg.port !== DEFAULT_PORTS[cfg.dbType];
  portAutoHint.textContent = portManuallyEdited ? "(custom port)" : "(auto-synced to DB type)";

  document.getElementById("database").value = cfg.database;
  document.getElementById("username").value = cfg.username;
  document.getElementById("connectTimeoutMs").value = String(cfg.connectTimeoutMs);
  document.getElementById("mcpPublicUrl").value = cfg.mcpPublicUrl;
  document.getElementById("maxRows").value = String(cfg.maxRows);

  passwordEl.value = "";
  if (cfg.hasPassword) {
    passwordEl.placeholder = `${cfg.passwordMask} (saved — leave blank to keep)`;
    passwordBadge.textContent = "(saved, encrypted at rest)";
  } else {
    passwordEl.placeholder = "Enter database password";
    passwordBadge.textContent = "(not set)";
  }

  configSourceBadge.textContent =
    cfg.source === "file" ? "Source: saved config" : "Source: environment fallback";
}

function collectConfigPayload() {
  return {
    dbType: dbTypeEl.value,
    sslMode: document.getElementById("sslMode").value,
    host: document.getElementById("host").value.trim(),
    port: Number.parseInt(portEl.value, 10),
    database: document.getElementById("database").value.trim(),
    username: document.getElementById("username").value.trim(),
    password: passwordEl.value,
    connectTimeoutMs: Number.parseInt(document.getElementById("connectTimeoutMs").value, 10),
    mcpPublicUrl: document.getElementById("mcpPublicUrl").value.trim(),
    maxRows: Number.parseInt(document.getElementById("maxRows").value, 10),
  };
}

async function loadConfig() {
  const { ok, status, data } = await apiJson("/api/config");
  if (status === 401) {
    await checkSession();
    return;
  }
  if (ok) {
    populateConfigForm(data);
  }
}

testConnBtn.addEventListener("click", async () => {
  hideAlert(configFeedback);
  testConnBtn.disabled = true;
  testConnBtn.textContent = "Testing...";

  try {
    const payload = collectConfigPayload();
    const { data } = await apiJson("/api/config/test", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    if (data.ok) {
      showAlert(
        configFeedback,
        "success",
        `${data.message} (${data.serverVersion || data.dbType}, ${data.latencyMs} ms)`
      );
    } else {
      showAlert(
        configFeedback,
        "error",
        `${data.message || "Connection failed"}: ${data.error || "Unknown error"}`
      );
    }
  } finally {
    testConnBtn.disabled = false;
    testConnBtn.textContent = "Test Connection (SELECT 1)";
  }
});

document.getElementById("config-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  hideAlert(configFeedback);
  saveConfigBtn.disabled = true;
  saveConfigBtn.textContent = "Saving...";

  try {
    const payload = collectConfigPayload();
    const { ok, data } = await apiJson("/api/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    });

    if (!ok) {
      showAlert(configFeedback, "error", data.error || "Failed to save configuration.");
      return;
    }

    populateConfigForm(data.config);
    showAlert(
      configFeedback,
      "success",
      `Configuration saved (${data.config.dbType} @ ${data.config.host}:${data.config.port}/${data.config.database}). MCP server will use these settings on the next request.`
    );
  } finally {
    saveConfigBtn.disabled = false;
    saveConfigBtn.textContent = "Save Configuration";
  }
});

// Connect MCP Tab
function renderSnippet() {
  const publicUrl = lastStatusData?.mcpPublicUrl || "http://localhost:3001/mcp";
  const internalUrl = lastStatusData?.mcpInternalUrl || "http://mcp-server:3001/mcp";
  const pre = document.getElementById("snippet-code");

  if (activeSnippet === "chatbot") {
    pre.textContent = [
      "# Chatbot Service Environment",
      `MCP_SERVER_INTERNAL_URL=${internalUrl}`,
      "LLM_BASE_URL=https://api.openai.com/v1",
      "LLM_API_KEY=your-api-key",
      "LLM_MODEL=gpt-4o-mini",
    ].join("\n");
  } else if (activeSnippet === "mcp-json") {
    pre.textContent = JSON.stringify(
      {
        mcpServers: {
          "plug-and-play-db": {
            type: "streamable-http",
            url: publicUrl,
          },
        },
      },
      null,
      2
    );
  } else {
    pre.textContent = `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const client = new Client({ name: "my-app", version: "1.0.0" }, { capabilities: {} });
await client.connect(new StreamableHTTPClientTransport(new URL("${publicUrl}")));

const tools = await client.listTools();
const tables = await client.callTool({ name: "list_tables", arguments: {} });
console.log(tables);`;
  }
}

document.querySelectorAll(".snippet-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeSnippet = btn.dataset.snippet;
    document.querySelectorAll(".snippet-tab").forEach((b) => b.classList.toggle("active", b === btn));
    renderSnippet();
  });
});

document.querySelectorAll(".copy-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const targetId = btn.dataset.copyTarget;
    const text = document.getElementById(targetId).textContent;
    await navigator.clipboard.writeText(text);
    const prev = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = prev; }, 1200);
  });
});

document.getElementById("copy-snippet-btn").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const text = document.getElementById("snippet-code").textContent;
  await navigator.clipboard.writeText(text);
  btn.textContent = "Copied!";
  setTimeout(() => { btn.textContent = "Copy Snippet"; }, 1200);
});

async function refreshMcpStatus() {
  const statusEl = document.getElementById("stat-mcp-status");
  const dbTypeStat = document.getElementById("stat-db-type");
  const targetStat = document.getElementById("stat-target");
  const updatedStat = document.getElementById("stat-updated");

  const { data } = await apiJson("/api/mcp/status");
  lastStatusData = data;

  if (data.reachable) {
    statusEl.innerHTML = `<span class="status-dot dot-green"></span> Online (${(data.tools || []).length} tools)`;
  } else {
    statusEl.textContent = `Offline (${data.error || "unreachable"})`;
  }

  const cfg = data.health?.config || data.activeConfig;
  if (cfg) {
    dbTypeStat.textContent = cfg.dbType || "—";
    targetStat.textContent = `${cfg.host}:${cfg.port} / ${cfg.database}`;
    updatedStat.textContent =
      cfg.updatedAt && cfg.updatedAt !== "1970-01-01T00:00:00.000Z"
        ? new Date(cfg.updatedAt).toLocaleString()
        : "Env default (not saved yet)";
  }

  document.getElementById("endpoint-public").textContent =
    data.mcpPublicUrl || "http://localhost:3001/mcp";
  document.getElementById("endpoint-internal").textContent =
    data.mcpInternalUrl || "http://mcp-server:3001/mcp";

  renderSnippet();
}

document.getElementById("refresh-status-btn").addEventListener("click", refreshMcpStatus);

// Live Tool Runner
function renderTableFromRows(rows, columns) {
  const wrap = document.getElementById("runner-table-wrap");
  if (!Array.isArray(rows) || rows.length === 0) {
    wrap.classList.add("hidden");
    wrap.innerHTML = "";
    return;
  }

  const cols = columns && columns.length ? columns : Object.keys(rows[0]);
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");
  cols.forEach((col) => {
    const th = document.createElement("th");
    th.textContent = String(col);
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  rows.forEach((row) => {
    const tr = document.createElement("tr");
    cols.forEach((col) => {
      const td = document.createElement("td");
      const val = row[col];
      td.textContent = val === null || val === undefined ? "NULL" : typeof val === "object" ? JSON.stringify(val) : String(val);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  wrap.innerHTML = "";
  wrap.appendChild(table);
  wrap.classList.remove("hidden");
}

async function runTool(tool, args) {
  const statusEl = document.getElementById("runner-status");
  const tableWrap = document.getElementById("runner-table-wrap");
  const rawDetails = document.getElementById("runner-raw-details");
  const rawJson = document.getElementById("runner-raw-json");

  hideAlert(statusEl);
  tableWrap.classList.add("hidden");
  rawDetails.classList.add("hidden");

  const { ok, data } = await apiJson("/api/mcp/run-tool", {
    method: "POST",
    body: JSON.stringify({ tool, arguments: args }),
  });

  if (!ok || !data.ok) {
    showAlert(statusEl, "error", data.error || "Tool execution failed.");
    return;
  }

  rawJson.textContent = JSON.stringify(data.result, null, 2);
  rawDetails.classList.remove("hidden");

  const textBlock = data.result?.content?.find((c) => c.type === "text")?.text || "";
  if (data.result?.isError) {
    showAlert(statusEl, "error", textBlock || "MCP tool returned an error.");
    return;
  }

  let parsed = null;
  try {
    parsed = JSON.parse(textBlock);
  } catch {
    parsed = null;
  }

  if (parsed?.tables) {
    showAlert(statusEl, "success", `list_tables returned ${parsed.table_count} table(s) in ${data.durationMs} ms.`);
    renderTableFromRows(parsed.tables, ["schema", "name", "type"]);
  } else if (parsed?.columns && Array.isArray(parsed.rows)) {
    showAlert(
      statusEl,
      "success",
      `Query returned ${parsed.row_count} row(s) (limit ${parsed.limit_applied}${parsed.truncated ? ", truncated" : ""}) in ${data.durationMs} ms.`
    );
    renderTableFromRows(parsed.rows, parsed.columns);
  } else if (parsed?.columns && Array.isArray(parsed.columns)) {
    showAlert(statusEl, "success", `describe_table returned ${parsed.column_count} column(s) in ${data.durationMs} ms.`);
    renderTableFromRows(parsed.columns, ["name", "data_type", "is_nullable", "is_primary_key", "column_default"]);
  } else {
    showAlert(statusEl, "success", `Tool ${tool} completed in ${data.durationMs} ms.`);
  }
}

document.getElementById("run-list-tables-btn").addEventListener("click", () => {
  const schema = document.getElementById("runner-list-schema").value.trim();
  runTool("list_tables", schema ? { schema } : {});
});

document.getElementById("run-describe-btn").addEventListener("click", () => {
  const table = document.getElementById("runner-desc-table").value.trim();
  const schema = document.getElementById("runner-desc-schema").value.trim();
  if (!table) {
    showAlert(document.getElementById("runner-status"), "error", "Please enter a table name to describe.");
    return;
  }
  runTool("describe_table", schema ? { table_name: table, schema } : { table_name: table });
});

document.getElementById("run-query-btn").addEventListener("click", () => {
  const sql = document.getElementById("runner-sql").value;
  const limit = Number.parseInt(document.getElementById("runner-limit").value, 10) || 25;
  runTool("run_readonly_query", { sql, limit });
});

checkSession();
