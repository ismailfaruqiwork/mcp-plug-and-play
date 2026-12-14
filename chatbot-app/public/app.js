const messagesEl = document.getElementById("chat-messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const sendBtn = document.getElementById("send-btn");
const clearBtn = document.getElementById("clear-btn");
const mcpBadge = document.getElementById("mcp-badge");
const llmBadge = document.getElementById("llm-badge");
const toolsBar = document.getElementById("tools-bar");
const toolsList = document.getElementById("tools-list");

let conversation = [];
let busy = false;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Lightweight, XSS-safe markdown-to-HTML renderer for assistant replies.
 */
function renderMarkdown(text) {
  const escaped = escapeHtml(text);

  // Extract fenced code blocks first
  const codeBlocks = [];
  let processed = escaped.replace(/```(\w*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${code}</code></pre>`);
    return `__CODE_BLOCK_${idx}__`;
  });

  // Inline code
  processed = processed.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Bold
  processed = processed.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  // Simple markdown tables
  const lines = processed.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (
      lines[i].includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseRow = (line) =>
        line
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim());

      const headers = parseRow(lines[i]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        bodyRows.push(parseRow(lines[i]));
        i += 1;
      }

      const ths = headers.map((h) => `<th>${h}</th>`).join("");
      const trs = bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
      continue;
    }

    out.push(lines[i]);
    i += 1;
  }

  let html = out.join("<br />");
  codeBlocks.forEach((block, idx) => {
    html = html.replace(`__CODE_BLOCK_${idx}__`, block);
  });

  return html;
}

function appendMessage(role, content, toolCalls = [], isError = false) {
  const wrapper = document.createElement("div");
  wrapper.className = `msg msg-${role}${isError ? " msg-error" : ""}`;

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  if (role === "user") {
    bubble.textContent = content;
  } else {
    bubble.innerHTML = renderMarkdown(content);
  }
  wrapper.appendChild(bubble);

  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    const details = document.createElement("details");
    details.className = "tool-trace";

    const summary = document.createElement("summary");
    summary.textContent = `Executed ${toolCalls.length} MCP tool call(s)`;
    details.appendChild(summary);

    toolCalls.forEach((tc) => {
      const item = document.createElement("div");
      item.className = "tool-trace-item";
      const header = document.createElement("div");
      header.innerHTML = `<strong>${escapeHtml(tc.name)}</strong> (${tc.durationMs} ms)${
        tc.isError ? ' — <span style="color:#fca5a5">error</span>' : ""
      }`;
      const argsPre = document.createElement("pre");
      argsPre.textContent = `Args: ${JSON.stringify(tc.arguments)}\nResult: ${tc.output}`;
      item.appendChild(header);
      item.appendChild(argsPre);
      details.appendChild(item);
    });

    wrapper.appendChild(details);
  }

  messagesEl.appendChild(wrapper);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return wrapper;
}

async function refreshStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();

    if (data.mcpConnected) {
      mcpBadge.className = "badge badge-ok";
      mcpBadge.textContent = `MCP: Connected (${data.tools.length} tools)`;
      toolsList.innerHTML = "";
      data.tools.forEach((t) => {
        const span = document.createElement("span");
        span.className = "tool-pill";
        span.textContent = t.name;
        span.title = t.description || t.name;
        toolsList.appendChild(span);
      });
      toolsBar.classList.remove("hidden");
    } else {
      mcpBadge.className = "badge badge-err";
      mcpBadge.textContent = "MCP: Disconnected";
      toolsBar.classList.add("hidden");
    }

    if (data.llm) {
      llmBadge.className = data.llm.hasApiKey ? "badge badge-ok" : "badge badge-neutral";
      llmBadge.textContent = `Model: ${data.llm.model}`;
    }
  } catch {
    mcpBadge.className = "badge badge-err";
    mcpBadge.textContent = "MCP: Unreachable";
  }
}

async function sendPrompt(text) {
  if (busy || !text.trim()) return;
  busy = true;
  sendBtn.disabled = true;

  const trimmed = text.trim();
  conversation.push({ role: "user", content: trimmed });
  appendMessage("user", trimmed);
  chatInput.value = "";
  chatInput.style.height = "auto";

  const pendingEl = appendMessage("assistant", "Querying MCP tools and generating answer...");

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: conversation }),
    });
    const data = await res.json();
    pendingEl.remove();

    if (!res.ok) {
      appendMessage("assistant", data.error || "Chat request failed.", [], true);
      return;
    }

    conversation.push({ role: "assistant", content: data.reply });
    appendMessage("assistant", data.reply, data.toolCalls || []);
  } catch (err) {
    pendingEl.remove();
    appendMessage(
      "assistant",
      `Network error: ${err instanceof Error ? err.message : String(err)}`,
      [],
      true
    );
  } finally {
    busy = false;
    sendBtn.disabled = false;
    chatInput.focus();
  }
}

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendPrompt(chatInput.value);
});

chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendPrompt(chatInput.value);
  }
});

chatInput.addEventListener("input", () => {
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 160)}px`;
});

document.querySelectorAll(".prompt-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    sendPrompt(chip.textContent);
  });
});

clearBtn.addEventListener("click", () => {
  conversation = [];
  const welcome = messagesEl.querySelector(".welcome-card");
  messagesEl.innerHTML = "";
  if (welcome) {
    messagesEl.appendChild(welcome);
  }
});

refreshStatus();
