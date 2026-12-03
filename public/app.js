const STORAGE_SESSION_KEY = "jakebot_sessionId";
const STORAGE_OMP_OPTS_KEY = "jakebot_ompOptions";
const STORAGE_MODEL_KEY = "bmo_model";
const STORAGE_PROJECT_MODELS_KEY = "bmo_projectModels";
const DEFAULT_MODEL = "openai-codex/gpt-6.1-terra";

const SLASH_COMMANDS = [
  {
    cmd: "/btw",
    desc: "Quick side question (does not interrupt active run)",
    prompt: null,
  },
  {
    cmd: "/status",
    desc: "Server and phone status",
    prompt: "Check server and phone status via jake-phone status",
  },
  {
    cmd: "/screen",
    desc: "Take phone screenshot and describe it",
    prompt: "Take a phone screenshot via jake-phone screen and describe what's visible",
  },
  {
    cmd: "/ui",
    desc: "Inspect phone UI elements",
    prompt: "Inspect the current phone screen UI elements via jake-phone ui",
  },
  {
    cmd: "/battery",
    desc: "Phone battery and memory",
    prompt: "Check phone battery and memory status via jake-phone status",
  },
  {
    cmd: "/termux",
    desc: "Termux status on phone",
    prompt: "Check Termux status and processes on phone via jake-phone termux 'uptime && df -h'",
  },
];

const STEP_ORDER = ["starting", "thinking", "tool", "responding", "done"];
const STEP_LABELS = {
  starting: "Start",
  thinking: "Thinking",
  tool: "Tools",
  responding: "Reply",
  done: "Done",
};

const state = {
  sessionId: null,
  runId: null,
  streaming: false,
  streamAbort: null,
  models: [],
  providers: [],
  notifiedRunIds: new Set(),
  lastUserPrompt: "",
  moodTimer: null,
  screenTimer: null,
  activityTimer: null,
  appsCache: [],
  activeTab: "chat",
  pendingImages: [],
  roles: [],
  editingRoleId: null,
  projectModels: {},
};

const els = {
  brandAvatar: document.getElementById("brandAvatar"),
  jakeStatusPhrase: document.getElementById("jakeStatusPhrase"),
  statusDot: document.getElementById("statusDot"),
  activityBadge: document.getElementById("activityBadge"),
  modePills: document.getElementById("modePills"),
  modelSelect: document.getElementById("modelSelect"),
  customModelInput: document.getElementById("customModelInput"),
  thinkingSelect: document.getElementById("thinkingSelect"),
  btnOmpOptions: document.getElementById("btnOmpOptions"),
  ompOptionsPanel: document.getElementById("ompOptionsPanel"),
  providersBadge: document.getElementById("providersBadge"),
  cwdInput: document.getElementById("cwdInput"),
  toolsSelect: document.getElementById("toolsSelect"),
  roleSelect: document.getElementById("roleSelect"),
  btnEditRole: document.getElementById("btnEditRole"),
  btnNewRole: document.getElementById("btnNewRole"),
  roleEditor: document.getElementById("roleEditor"),
  roleNameInput: document.getElementById("roleNameInput"),
  rolePromptInput: document.getElementById("rolePromptInput"),
  btnSaveRole: document.getElementById("btnSaveRole"),
  btnDeleteRole: document.getElementById("btnDeleteRole"),
  btnCancelRole: document.getElementById("btnCancelRole"),
  systemPromptInput: document.getElementById("systemPromptInput"),
  messages: document.getElementById("messages"),
  chatToolbar: document.getElementById("chatToolbar"),
  btnRetry: document.getElementById("btnRetry"),
  btnExportMd: document.getElementById("btnExportMd"),
  slashMenu: document.getElementById("slashMenu"),
  pendingImages: document.getElementById("pendingImages"),
  imageInput: document.getElementById("imageInput"),
  btnAttachImage: document.getElementById("btnAttachImage"),
  chatForm: document.getElementById("chatForm"),
  promptInput: document.getElementById("promptInput"),
  sendBtn: document.getElementById("sendBtn"),
  stopBtn: document.getElementById("stopBtn"),
  drawer: document.getElementById("drawer"),
  drawerBackdrop: document.getElementById("drawerBackdrop"),
  btnSessions: document.getElementById("btnSessions"),
  btnNewChat: document.getElementById("btnNewChat"),
  sessionList: document.getElementById("sessionList"),
  statusContent: document.getElementById("statusContent"),
  btnRefreshStatus: document.getElementById("btnRefreshStatus"),
  btnRefreshTelemetry: document.getElementById("btnRefreshTelemetry"),
  telemetryGrid: document.getElementById("telemetryGrid"),
  screenAutoRefresh: document.getElementById("screenAutoRefresh"),
  btnRefreshScreen: document.getElementById("btnRefreshScreen"),
  phoneScreenImg: document.getElementById("phoneScreenImg"),
  screenPlaceholder: document.getElementById("screenPlaceholder"),
  phoneTextInput: document.getElementById("phoneTextInput"),
  btnSendPhoneText: document.getElementById("btnSendPhoneText"),
  btnRefreshApps: document.getElementById("btnRefreshApps"),
  appSearchInput: document.getElementById("appSearchInput"),
  phoneAppsList: document.getElementById("phoneAppsList"),
  termuxCmdInput: document.getElementById("termuxCmdInput"),
  btnRunTermux: document.getElementById("btnRunTermux"),
  termuxOutput: document.getElementById("termuxOutput"),
  btnRefreshActivity: document.getElementById("btnRefreshActivity"),
  activityList: document.getElementById("activityList"),
};

function setBmoMood(mood, assistantAvatarEl = null) {
  if (state.moodTimer) {
    clearTimeout(state.moodTimer);
    state.moodTimer = null;
  }
  const srcMap = {
    idle: "/bmo-logo.png",
    starting: "/assets/bmo-thinking.svg",
    thinking: "/assets/bmo-thinking.svg",
    working: "/assets/bmo-working.svg",
    tool: "/assets/bmo-working.svg",
    responding: "/assets/bmo-talking.svg",
    happy: "/bmo-logo.png",
    error: "/assets/bmo-error.svg",
  };
  const phraseMap = {
    idle: "BMO is chillin' in the Tree House",
    starting: "BMO is waking up…",
    thinking: "BMO is thinking…",
    tool: "BMO is working…",
    working: "BMO is working…",
    responding: "BMO is replying…",
    happy: "Done!",
    error: "Oops! Something went wrong…",
  };
  const src = srcMap[mood] || srcMap.idle;
  if (els.brandAvatar) els.brandAvatar.src = src;
  if (els.jakeStatusPhrase) {
    els.jakeStatusPhrase.textContent = phraseMap[mood] || phraseMap.idle;
  }
  const emptyAv = els.messages?.querySelector(".empty-avatar");
  if (emptyAv) emptyAv.src = src;
  if (assistantAvatarEl) assistantAvatarEl.src = src;

  if (mood === "happy" || mood === "error") {
    state.moodTimer = setTimeout(() => setBmoMood("idle"), 5500);
  }
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderInlineMd(escapedLine) {
  return escapedLine
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function renderMarkdown(text) {
  const escaped = escapeHtml(text || "");
  const codeBlocks = [];
  const inlineCodes = [];

  let s = escaped.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    const label = lang ? escapeHtml(lang) : "code";
    codeBlocks.push(
      `<div class="code-wrap"><div class="code-head"><span>${label}</span><button type="button" class="copy-code-btn">Copy</button></div><pre><code>${code}</code></pre></div>`
    );
    return `\n\u0000BLOCK${idx}\u0000\n`;
  });

  s = s.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${code}</code>`);
    return `\u0000INL${idx}\u0000`;
  });

  const lines = s.split(/\r?\n/);
  const out = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^\u0000BLOCK\d+\u0000$/.test(trimmed)) {
      closeLists();
      out.push(trimmed);
      continue;
    }

    // Markdown table
    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:-]+\|/.test(lines[i + 1].trim())
    ) {
      closeLists();
      const parseRow = (r) =>
        r
          .trim()
          .slice(1, -1)
          .split("|")
          .map((c) => renderInlineMd(c.trim()));
      const headers = parseRow(line);
      i += 1; // skip separator
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) {
        i += 1;
        rows.push(parseRow(lines[i]));
      }
      out.push(
        `<table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeLists();
      const lvl = heading[1].length;
      out.push(`<h${lvl}>${renderInlineMd(heading[2])}</h${lvl}>`);
      continue;
    }

    if (line.startsWith("&gt; ")) {
      closeLists();
      out.push(`<blockquote>${renderInlineMd(line.slice(5))}</blockquote>`);
      continue;
    }

    const ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${renderInlineMd(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${renderInlineMd(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    if (!trimmed) {
      out.push("<br>");
    } else {
      out.push(`${renderInlineMd(line)}<br>`);
    }
  }
  closeLists();

  let html = out.join("").replace(/(<br>)+$/, "");
  codeBlocks.forEach((block, idx) => {
    html = html.replace(`\u0000BLOCK${idx}\u0000`, block);
  });
  inlineCodes.forEach((code, idx) => {
    html = html.replace(`\u0000INL${idx}\u0000`, code);
  });
  return html;
}

function scrollToBottom() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

function clearEmptyState() {
  const empty = els.messages.querySelector(".empty-state");
  if (empty) empty.remove();
}

function formatDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCost(cost) {
  const val = typeof cost === "number" ? cost : cost?.total;
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) return "";
  return val < 0.01 ? `$${val.toFixed(4)}` : `$${val.toFixed(2)}`;
}

function formatMeta(meta) {
  if (!meta) return "";
  const parts = [];
  if (meta.model) parts.push(meta.model);
  if (meta.duration) parts.push(formatDuration(meta.duration));
  const u = meta.usage;
  if (u && typeof u === "object") {
    const inp = u.input ?? u.input_tokens ?? u.prompt_tokens;
    const out = u.output ?? u.output_tokens ?? u.completion_tokens;
    const total = u.totalTokens ?? u.total_tokens ?? (typeof inp === "number" && typeof out === "number" ? inp + out : null);
    if (typeof inp === "number" && typeof out === "number") {
      parts.push(`${inp}↑ ${out}↓ tok`);
    } else if (typeof total === "number") {
      parts.push(`${total} tok`);
    }
    const costStr = formatCost(u.cost);
    if (costStr) parts.push(costStr);
  }
  return parts.filter(Boolean).join(" · ");
}

function createStepperElement() {
  const el = document.createElement("div");
  el.className = "run-stepper hidden";
  el.innerHTML = STEP_ORDER.map(
    (s, i) =>
      `${i > 0 ? '<span class="step-sep">›</span>' : ""}<span class="step-item" data-step="${s}">${STEP_LABELS[s]}</span>`
  ).join("");
  return el;
}

function updateStepper(stepperEl, stage, isError = false) {
  if (!stepperEl) return;
  stepperEl.classList.remove("hidden");
  const idx = STEP_ORDER.indexOf(stage === "error" ? "done" : stage);
  stepperEl.querySelectorAll(".step-item").forEach((item) => {
    const s = item.dataset.step;
    const sIdx = STEP_ORDER.indexOf(s);
    item.classList.remove("active", "done", "error");
    if (stage === "done" && !isError) {
      item.classList.add("done");
    } else if ((stage === "error" || isError) && sIdx === idx) {
      item.classList.add("error");
    } else if (idx >= 0 && sIdx < idx) {
      item.classList.add("done");
    } else if (sIdx === idx) {
      item.classList.add("active");
    }
  });
}

function setStage(stageEl, stage, toolName, displayTitle) {
  if (!stageEl) return;
  const labels = {
    starting: "Starting omp…",
    thinking: "Thinking…",
    tool: displayTitle || (toolName ? `Tool: ${toolName}…` : "Using tool…"),
    responding: "Replying…",
    done: "Done",
    error: "Error",
  };
  stageEl.textContent = labels[stage] || stage;
  stageEl.className = `stage-badge stage-${stage}`;
}

function createToolCard({
  id,
  name,
  displayTitle,
  target,
  isSudo,
  argsPreview,
  resultPreview,
  durationMs,
  isError,
  status = "running",
}) {
  const card = document.createElement("details");
  card.className = `tool-card${status === "done" ? (isError ? " err" : " done") : ""}`;
  if (id) card.dataset.toolId = String(id);
  if (target) card.dataset.target = String(target);
  if (argsPreview) card.dataset.rawArgs = argsPreview;

  const icon = status === "running" ? "⚙" : isError ? "✖" : "✓";
  const durStr = formatDuration(durationMs);
  const titleText = displayTitle || name || "tool";
  const summaryArgs = displayTitle ? "" : argsPreview || "";
  const sudoHtml = isSudo ? '<span class="sudo-badge" title="Admin privileges (sudo)">🛡️ sudo</span>' : "";
  card.innerHTML = `
    <summary>
      <span class="tool-card-status">${icon}</span>
      <span class="tool-card-name">${escapeHtml(titleText)}</span>
      ${sudoHtml}
      <span class="tool-card-args">${escapeHtml(summaryArgs)}</span>
      <span class="tool-card-dur">${escapeHtml(durStr)}</span>
    </summary>
    <div class="tool-card-body hidden"></div>
  `;

  updateToolCardBody(card, { argsPreview, resultPreview });
  if (isError && resultPreview) card.open = true;
  return card;
}

function updateToolCardBody(card, { argsPreview, resultPreview }) {
  const body = card.querySelector(".tool-card-body");
  if (!body) return;
  const blocks = [];
  if (argsPreview) {
    blocks.push(`<pre class="tool-card-pre">${escapeHtml(argsPreview)}</pre>`);
  }
  if (resultPreview) {
    blocks.push(`<pre class="tool-card-pre">${escapeHtml(resultPreview)}</pre>`);
  }
  if (blocks.length) {
    body.innerHTML = blocks.join("");
    body.classList.remove("hidden");
  } else {
    body.innerHTML = "";
    body.classList.add("hidden");
  }
}

function createMessageElement(role, text = "", attachments = []) {
  clearEmptyState();
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;

  if (role === "user") {
    const uHead = document.createElement("div");
    uHead.className = "user-head";
    uHead.innerHTML = '<span>Jake</span><img src="/jake-avatar.jpg" alt="Jake" class="user-avatar" />';
    wrap.appendChild(uHead);
  }

  if (role === "assistant") {
    const head = document.createElement("div");
    head.className = "assistant-head";
    const avatar = document.createElement("img");
    avatar.src = "/bmo-logo.png";
    avatar.alt = "BMO";
    avatar.className = "assistant-avatar";
    head.appendChild(avatar);

    const stageBadge = document.createElement("div");
    stageBadge.className = "stage-badge hidden";
    head.appendChild(stageBadge);
    wrap.appendChild(head);

    const stepper = createStepperElement();
    wrap.appendChild(stepper);

    const thinkingBox = document.createElement("details");
    thinkingBox.className = "thinking-box hidden";
    thinkingBox.innerHTML = "<summary>Thinking</summary><pre></pre>";
    wrap.appendChild(thinkingBox);

    const toolCards = document.createElement("div");
    toolCards.className = "tool-cards hidden";
    wrap.appendChild(toolCards);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (role === "user" && Array.isArray(attachments) && attachments.length) {
    const attDiv = document.createElement("div");
    attDiv.className = "msg-attachments";
    for (const att of attachments) {
      if (!att?.url) continue;
      const img = document.createElement("img");
      img.className = "msg-img";
      img.src = att.url;
      img.alt = att.name || "obraz";
      attDiv.appendChild(img);
    }
    bubble.appendChild(attDiv);
  }
  const textDiv = document.createElement("div");
  textDiv.innerHTML = renderMarkdown(text);
  bubble.appendChild(textDiv);
  wrap.appendChild(bubble);

  if (role === "assistant") {
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    wrap.appendChild(meta);
  }

  els.messages.appendChild(wrap);
  scrollToBottom();
  return wrap;
}

function setStreaming(on) {
  state.streaming = on;
  els.sendBtn.classList.toggle("hidden", on);
  els.stopBtn.classList.toggle("hidden", !on);
  els.promptInput.disabled = false;
  els.promptInput.placeholder = on
    ? "Ask a /btw side question while BMO works…"
    : "Ask BMO or type a /command…";
}

function syncModePills(modelId) {
  if (!els.modePills) return;
  els.modePills.querySelectorAll(".mode-pill").forEach((pill) => {
    pill.classList.toggle("active", pill.dataset.model === modelId);
  });
}

function saveProjectModel(cwd, modelId) {
  const cleanCwd = (cwd || "").trim();
  if (!cleanCwd || !modelId) return;
  state.projectModels[cleanCwd] = modelId;
  try {
    localStorage.setItem(STORAGE_PROJECT_MODELS_KEY, JSON.stringify(state.projectModels));
  } catch {
    // ignore
  }
}

function setSelectedModel(modelId, { fromCustom = false } = {}) {
  const target = (modelId || "").trim() || DEFAULT_MODEL;
  state.selectedModel = target;
  try {
    localStorage.setItem(STORAGE_MODEL_KEY, target);
  } catch {
    // ignore
  }
  saveProjectModel(els.cwdInput?.value, target);
  syncModePills(target);
  if (!fromCustom && els.customModelInput) {
    els.customModelInput.value = "";
  }
  if (!fromCustom && els.modelSelect) {
    const hasOpt = Array.from(els.modelSelect.options).some((o) => o.value === target);
    if (hasOpt) {
      els.modelSelect.value = target;
    } else if (els.customModelInput) {
      els.customModelInput.value = target;
    }
  }
}

function loadSavedModel() {
  try {
    const rawPm = localStorage.getItem(STORAGE_PROJECT_MODELS_KEY);
    if (rawPm) {
      const parsed = JSON.parse(rawPm);
      if (parsed && typeof parsed === "object") state.projectModels = parsed;
    }
  } catch {
    // ignore
  }
  let saved = DEFAULT_MODEL;
  try {
    saved = localStorage.getItem(STORAGE_MODEL_KEY) || DEFAULT_MODEL;
  } catch {
    // ignore
  }
  if (saved === "openai-codex/gpt-5.6-luna") {
    saved = DEFAULT_MODEL;
  }
  setSelectedModel(saved);
}

function getSelectedModel() {
  const custom = els.customModelInput?.value.trim();
  return custom || state.selectedModel || els.modelSelect?.value || DEFAULT_MODEL;
}

function setSessionId(id) {
  state.sessionId = id || null;
  try {
    if (state.sessionId) {
      localStorage.setItem(STORAGE_SESSION_KEY, state.sessionId);
    } else {
      localStorage.removeItem(STORAGE_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function requestNotificationPermissionGently() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
}

function notifyRunCompleted(runId, previewText, isError = false) {
  if (!document.hidden) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (runId && state.notifiedRunIds.has(runId)) return;
  if (runId) state.notifiedRunIds.add(runId);

  const title = isError ? "BMO — error" : "BMO — reply ready";
  const clean = (previewText || "").replace(/\s+/g, " ").trim();
  const body = clean
    ? clean.length > 140
      ? `${clean.slice(0, 140)}…`
      : clean
    : "Task finished.";
  const options = {
    body,
    icon: "/bmo-logo.png",
    tag: runId ? `bmo-run-${runId}` : "bmo-run",
  };

  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(title, options))
        .catch(() => {});
    }
  }
}

async function attachToRun(runId, existingAssistantEl = null) {
  if (!runId) return;
  if (state.streamAbort) {
    state.streamAbort.abort();
  }

  const abortController = new AbortController();
  state.streamAbort = abortController;
  state.runId = runId;
  setStreaming(true);

  const assistantEl =
    existingAssistantEl ||
    els.messages.querySelector(`.msg.assistant[data-run-id="${CSS.escape(runId)}"]`) ||
    createMessageElement("assistant", "…");
  assistantEl.dataset.runId = runId;

  const stageBadge = assistantEl.querySelector(".stage-badge");
  const assistantAvatarEl = assistantEl.querySelector(".assistant-avatar");
  const stepperEl = assistantEl.querySelector(".run-stepper");
  const bubble = assistantEl.querySelector(".bubble");
  const thinkingBox = assistantEl.querySelector(".thinking-box");
  const thinkingPre = thinkingBox.querySelector("pre");
  const toolCards = assistantEl.querySelector(".tool-cards");
  const metaEl = assistantEl.querySelector(".msg-meta");

  let fullText = "";
  let fullThinking = "";
  let thinkingAutoOpened = false;
  let sawError = false;
  let finished = false;

  setBmoMood("starting", assistantAvatarEl);
  setStage(stageBadge, "starting");
  updateStepper(stepperEl, "starting");
  bubble.innerHTML = renderMarkdown("…");
  thinkingBox.classList.add("hidden");
  thinkingBox.open = false;
  thinkingPre.textContent = "";
  toolCards.classList.add("hidden");
  toolCards.innerHTML = "";
  metaEl.textContent = "";

  const processEvent = (rawBlock) => {
    const lines = rawBlock.split(/\r?\n/);
    let event = "message";
    let dataStr = "";
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
    }
    if (!dataStr) return;
    const data = JSON.parse(dataStr);

    if (event === "run_started") {
      state.runId = data.runId || runId;
      if (data.sessionId) setSessionId(data.sessionId);
    } else if (event === "session") {
      if (data.sessionId) setSessionId(data.sessionId);
    } else if (event === "stage") {
      setStage(stageBadge, data.stage, data.tool, data.displayTitle);
      updateStepper(stepperEl, data.stage, data.stage === "error");
      if (["starting", "thinking", "tool", "responding", "error"].includes(data.stage)) {
        setBmoMood(data.stage, assistantAvatarEl);
      }
    } else if (event === "delta") {
      fullText += data.text || "";
      if (stageBadge.textContent !== "Replying…") {
        setStage(stageBadge, "responding");
        updateStepper(stepperEl, "responding");
        setBmoMood("responding", assistantAvatarEl);
      }
      bubble.innerHTML = renderMarkdown(fullText);
      scrollToBottom();
    } else if (event === "thinking") {
      fullThinking += data.text || "";
      thinkingBox.classList.remove("hidden");
      if (!thinkingAutoOpened) {
        thinkingAutoOpened = true;
        thinkingBox.open = true;
      }
      thinkingPre.textContent = fullThinking;
    } else if (event === "tool_start") {
      toolCards.classList.remove("hidden");
      const card = createToolCard({
        id: data.id,
        name: data.name,
        displayTitle: data.displayTitle,
        target: data.target,
        isSudo: Boolean(data.isSudo),
        argsPreview: data.argsPreview || (data.args ? JSON.stringify(data.args) : ""),
        status: "running",
      });
      toolCards.appendChild(card);
      scrollToBottom();
    } else if (event === "tool_end") {
      const card = toolCards.querySelector(`[data-tool-id="${CSS.escape(String(data.id))}"]`);
      if (card) {
        card.classList.remove("done", "err");
        card.classList.add(data.isError ? "err" : "done");
        const statusEl = card.querySelector(".tool-card-status");
        if (statusEl) statusEl.textContent = data.isError ? "✖" : "✓";
        if (data.displayTitle) {
          const nameEl = card.querySelector(".tool-card-name");
          if (nameEl) nameEl.textContent = data.displayTitle;
        }
        if (data.isSudo && !card.querySelector(".sudo-badge")) {
          const nameEl = card.querySelector(".tool-card-name");
          if (nameEl) {
            const badge = document.createElement("span");
            badge.className = "sudo-badge";
            badge.title = "Admin privileges (sudo)";
            badge.textContent = "🛡️ sudo";
            nameEl.after(badge);
          }
        }
        const durEl = card.querySelector(".tool-card-dur");
        if (durEl && typeof data.durationMs === "number") {
          durEl.textContent = formatDuration(data.durationMs);
        }
        const existingArgs = card.dataset.rawArgs || "";
        updateToolCardBody(card, {
          argsPreview: existingArgs,
          resultPreview: data.resultPreview || "",
        });
        if (data.isError && data.resultPreview) card.open = true;
      }
    } else if (event === "error") {
      sawError = true;
      setStage(stageBadge, "error");
      updateStepper(stepperEl, "error", true);
      setBmoMood("error", assistantAvatarEl);
      bubble.innerHTML = renderMarkdown(`**Error:** ${data.message}`);
    } else if (event === "done") {
      finished = true;
      const isErr = sawError || data.status === "error";
      setStage(stageBadge, isErr ? "error" : "done");
      updateStepper(stepperEl, isErr ? "error" : "done", isErr);
      setBmoMood(isErr ? "error" : data.aborted ? "idle" : "happy", assistantAvatarEl);
      if (!fullText.trim() && !sawError) {
        bubble.innerHTML = renderMarkdown(data.aborted ? "(aborted)" : "(no text output)");
      }
      const metaText = formatMeta(data.meta);
      if (metaText) metaEl.textContent = metaText;
      notifyRunCompleted(runId, fullText, isErr);
      loadSessions();
      refreshActivityBadge();
    }
  };

  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/stream`, {
      signal: abortController.signal,
      cache: "no-store",
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const b of blocks) {
        if (b.trim()) processEvent(b);
      }
    }
    if (buffer.trim()) {
      processEvent(buffer);
    }
  } catch (err) {
    if (err.name === "AbortError") {
      return;
    }
    if (!finished) {
      if (!fullText.trim()) {
        bubble.innerHTML = renderMarkdown(`**Connection error:** ${err.message}`);
      } else {
        metaEl.textContent = "Connection lost — return to the app to resume";
      }
    }
  } finally {
    if (state.streamAbort === abortController) {
      state.streamAbort = null;
      state.runId = null;
      setStreaming(false);
    }
  }
}

function getOmpOptions() {
  const cwd = els.cwdInput?.value.trim() || "";
  const tools = els.toolsSelect?.value.trim() || "";
  const systemPrompt = els.systemPromptInput?.value.trim() || "";
  return { cwd, tools, systemPrompt };
}

function updateOmpOptionsBtnState() {
  if (!els.btnOmpOptions) return;
  const opts = getOmpOptions();
  const hasCustom = Boolean(opts.cwd || opts.tools || opts.systemPrompt);
  const isOpen = els.ompOptionsPanel && !els.ompOptionsPanel.classList.contains("hidden");
  els.btnOmpOptions.classList.toggle("active", hasCustom || isOpen);
}

function saveOmpOptions() {
  try {
    localStorage.setItem(STORAGE_OMP_OPTS_KEY, JSON.stringify(getOmpOptions()));
  } catch {
    // ignore
  }
  updateOmpOptionsBtnState();
}

function loadOmpOptions() {
  try {
    const raw = localStorage.getItem(STORAGE_OMP_OPTS_KEY);
    if (raw) {
      const opts = JSON.parse(raw);
      if (els.cwdInput && opts.cwd) els.cwdInput.value = opts.cwd;
      if (els.toolsSelect && opts.tools) els.toolsSelect.value = opts.tools;
      if (els.systemPromptInput && opts.systemPrompt) els.systemPromptInput.value = opts.systemPrompt;
    }
  } catch {
    // ignore
  }
  updateOmpOptionsBtnState();
}

function renderPendingImages() {
  if (!els.pendingImages) return;
  if (!state.pendingImages.length) {
    els.pendingImages.innerHTML = "";
    els.pendingImages.classList.add("hidden");
    return;
  }
  els.pendingImages.classList.remove("hidden");
  els.pendingImages.innerHTML = state.pendingImages
    .map(
      (img, idx) => `
      <div class="pending-thumb">
        <img src="${img.dataUrl}" alt="${escapeHtml(img.name)}" />
        <button type="button" class="remove-img-btn" data-remove-img="${idx}" title="Usuń">✕</button>
      </div>
    `
    )
    .join("");
}

function addPendingImages(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type?.startsWith("image/"));
  for (const file of files) {
    if (state.pendingImages.length >= 5) break;
    if (file.size > 5 * 1024 * 1024) continue;
    const reader = new FileReader();
    reader.onload = () => {
      if (state.pendingImages.length >= 5) return;
      state.pendingImages.push({
        name: file.name || `image-${Date.now()}.png`,
        dataUrl: String(reader.result || ""),
      });
      renderPendingImages();
    };
    reader.readAsDataURL(file);
  }
}

async function sendBtw(question) {
  if (!question) return;
  clearEmptyState();
  const wrap = document.createElement("div");
  wrap.className = "msg btw";
  wrap.innerHTML = `
    <div class="btw-card">
      <div class="btw-head">
        <span class="btw-badge">BMO /btw</span>
        <span class="btw-meta">BMO is thinking fast…</span>
      </div>
      <div class="btw-question">${escapeHtml(question)}</div>
      <div class="btw-answer">…</div>
    </div>
  `;
  els.messages.appendChild(wrap);
  scrollToBottom();

  const ansEl = wrap.querySelector(".btw-answer");
  const metaEl = wrap.querySelector(".btw-meta");

  try {
    const res = await fetch("/api/btw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: question,
        sessionId: state.sessionId,
        model: getSelectedModel(),
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    ansEl.innerHTML = renderMarkdown(data.answer || "(no answer)");
    const dur = formatDuration(data.durationMs);
    metaEl.textContent = [data.model, dur].filter(Boolean).join(" · ");
    scrollToBottom();
  } catch (err) {
    ansEl.innerHTML = renderMarkdown(`**Error /btw:** ${err.message}`);
    metaEl.textContent = "Error";
  }
}

async function sendPrompt(promptText) {
  let prompt = (promptText ?? els.promptInput.value).trim();
  const imagesToSend = promptText === undefined ? state.pendingImages.slice() : [];
  if (!prompt && !imagesToSend.length) return;

  if (/^\/btw\s+/i.test(prompt)) {
    const btwQuestion = prompt.replace(/^\/btw\s+/i, "").trim();
    if (promptText === undefined) {
      els.promptInput.value = "";
      els.promptInput.style.height = "auto";
    }
    hideSlashMenu();
    await sendBtw(btwQuestion);
    return;
  }

  if (state.streaming) return;
  if (!prompt && imagesToSend.length) {
    prompt = "Analyze the attached image.";
  }

  const slashMatch = SLASH_COMMANDS.find((c) => c.cmd === prompt.toLowerCase());
  if (slashMatch) prompt = slashMatch.prompt;

  state.lastUserPrompt = prompt;
  if (els.btnRetry) els.btnRetry.disabled = false;
  hideSlashMenu();

  requestNotificationPermissionGently();

  els.promptInput.value = "";
  els.promptInput.style.height = "auto";
  if (imagesToSend.length) {
    state.pendingImages = [];
    renderPendingImages();
  }
  createMessageElement(
    "user",
    prompt,
    imagesToSend.map((img) => ({ name: img.name, url: img.dataUrl }))
  );

  const assistantEl = createMessageElement("assistant", "…");
  const bubble = assistantEl.querySelector(".bubble");

  setStreaming(true);

  const ompOpts = getOmpOptions();
  const payload = {
    sessionId: state.sessionId,
    prompt,
    model: getSelectedModel(),
    thinking: els.thinkingSelect.value,
  };
  if (imagesToSend.length) payload.images = imagesToSend;
  if (els.roleSelect?.value) payload.roleId = els.roleSelect.value;
  if (ompOpts.cwd) payload.cwd = ompOpts.cwd;
  if (ompOpts.tools) payload.tools = ompOpts.tools;
  if (ompOpts.systemPrompt) payload.systemPrompt = ompOpts.systemPrompt;

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const data = await res.json();
    if (data.sessionId) setSessionId(data.sessionId);
    assistantEl.dataset.runId = data.runId;

    await attachToRun(data.runId, assistantEl);
  } catch (err) {
    bubble.innerHTML = renderMarkdown(`**Connection error:** ${err.message}`);
    state.runId = null;
    setStreaming(false);
  }
}

async function loadModels() {
  try {
    const prevValue = els.modelSelect.value;
    const res = await fetch("/api/models");
    const data = await res.json();
    state.models = data.models || [];
    state.providers = data.providers || [];
    if (data.projectModels && typeof data.projectModels === "object") {
      state.projectModels = { ...data.projectModels, ...state.projectModels };
    }

    if (els.providersBadge) {
      if (state.providers.length) {
        els.providersBadge.innerHTML = state.providers
          .map(
            (p) =>
              `<span class="provider-pill">${escapeHtml(p.id)}${
                p.modelCount ? ` (${p.modelCount})` : ""
              }</span>`
          )
          .join("");
      } else {
        els.providersBadge.innerHTML = '<span class="provider-pill none">none active</span>';
      }
    }

    const authModels = state.models.filter((m) => m.authenticated);
    const otherModels = state.models.filter((m) => !m.authenticated);
    const renderOpt = (m) =>
      `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label || m.id)}</option>`;

    if (authModels.length && otherModels.length) {
      els.modelSelect.innerHTML = `
        <optgroup label="Active providers">${authModels.map(renderOpt).join("")}</optgroup>
        <optgroup label="Other">${otherModels.map(renderOpt).join("")}</optgroup>
      `;
    } else {
      els.modelSelect.innerHTML = state.models.map(renderOpt).join("");
    }

    if (Array.isArray(data.presets) && data.presets.length && els.modePills) {
      els.modePills.innerHTML = data.presets
        .map(
          (p) => `
          <button type="button" class="mode-pill" data-model="${escapeHtml(p.model)}">
            <span>${escapeHtml(p.label)}</span>
            <small>${escapeHtml(p.sublabel || "")}</small>
          </button>
        `
        )
        .join("");
    }

    const current = getSelectedModel();
    setSelectedModel(current);
  } catch {
    // keep default
  }
}

async function loadSessions() {
  try {
    const res = await fetch("/api/sessions");
    const data = await res.json();
    const list = data.sessions || [];
    els.sessionList.innerHTML = list.length
      ? ""
      : '<div style="color:var(--muted);font-size:13px;">No saved conversations</div>';

    for (const s of list) {
      const item = document.createElement("div");
      item.className = `session-item ${s.id === state.sessionId ? "active" : ""}`;
      item.innerHTML = `
        <span class="session-title">${escapeHtml(s.title || "New conversation")}</span>
        <button class="session-del" title="Delete">✕</button>
      `;
      item.addEventListener("click", async (e) => {
        if (e.target.classList.contains("session-del")) {
          e.stopPropagation();
          await fetch(`/api/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" });
          if (state.sessionId === s.id) startNewChat();
          loadSessions();
          return;
        }
        await openSession(s.id);
        els.drawer.classList.add("hidden");
      });
      els.sessionList.appendChild(item);
    }
  } catch {
    // ignore
  }
}

async function openSession(id, { checkRuns = true } = {}) {
  if (state.streamAbort && state.sessionId !== id) {
    state.streamAbort.abort();
    state.streamAbort = null;
    state.runId = null;
    setStreaming(false);
  }
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
  if (!res.ok) {
    if (res.status === 404 && state.sessionId === id) {
      setSessionId(null);
    }
    return false;
  }
  const { session } = await res.json();
  setSessionId(session.id);
  setBmoMood("idle");
  if (session.model) setSelectedModel(session.model);
  if (session.thinking && els.thinkingSelect) els.thinkingSelect.value = session.thinking;
  if (session.cwd !== undefined && els.cwdInput) els.cwdInput.value = session.cwd || "";
  if (session.tools !== undefined && els.toolsSelect) els.toolsSelect.value = session.tools || "";
  if (session.roleId && els.roleSelect) {
    const hasRole = Array.from(els.roleSelect.options).some((o) => o.value === session.roleId);
    if (hasRole) els.roleSelect.value = session.roleId;
  }
  updateOmpOptionsBtnState();
  state.lastUserPrompt = "";
  els.messages.innerHTML = "";
  for (const m of session.messages || []) {
    if (m.role === "user" && m.text) {
      state.lastUserPrompt = m.text;
    }
    const el = createMessageElement(m.role, m.text, m.attachments);
    if (m.role === "assistant") {
      if (m.thinking) {
        const box = el.querySelector(".thinking-box");
        box.classList.remove("hidden");
        box.querySelector("pre").textContent = m.thinking;
      }
      if (m.tools?.length) {
        const cards = el.querySelector(".tool-cards");
        cards.classList.remove("hidden");
        for (const t of m.tools) {
          const item =
            typeof t === "string"
              ? { name: t, status: "done" }
              : {
                  name: t.name,
                  displayTitle: t.displayTitle,
                  target: t.target,
                  isSudo: Boolean(t.isSudo),
                  argsPreview: t.argsPreview,
                  resultPreview: t.resultPreview,
                  durationMs: t.durationMs,
                  isError: t.isError,
                  status: "done",
                };
          cards.appendChild(createToolCard(item));
        }
      }
      const metaText = formatMeta(m.meta);
      if (metaText) {
        el.querySelector(".msg-meta").textContent = metaText;
      }
    }
  }
  if (els.btnRetry) els.btnRetry.disabled = !state.lastUserPrompt;
  if (checkRuns) {
    await checkActiveRuns({ skipSessionReload: true });
  }
  return true;
}

function startNewChat() {
  if (state.streamAbort) {
    state.streamAbort.abort();
    state.streamAbort = null;
  }
  state.runId = null;
  state.lastUserPrompt = "";
  if (els.btnRetry) els.btnRetry.disabled = true;
  setStreaming(false);
  setSessionId(null);
  setBmoMood("idle");
  els.messages.innerHTML = `
    <div class="empty-state">
      <img src="/bmo-logo.png" alt="BMO" class="empty-avatar" />
      <h2>New conversation</h2>
      <p>Pick a model and role above, and BMO will take it from there.</p>
    </div>
  `;
}

let activeRunCheckPromise = null;

async function checkActiveRuns({ skipSessionReload = false } = {}) {
  if (activeRunCheckPromise) return activeRunCheckPromise;
  activeRunCheckPromise = (async () => {
    try {
      const qs = state.sessionId ? `?sessionId=${encodeURIComponent(state.sessionId)}` : "";
      const res = await fetch(`/api/runs/active${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      const { runs } = await res.json();
      if (!Array.isArray(runs) || runs.length === 0) {
        if (state.streaming && state.runId) {
          if (state.streamAbort) state.streamAbort.abort();
          state.streamAbort = null;
          state.runId = null;
          setStreaming(false);
          if (state.sessionId && !skipSessionReload) {
            await openSession(state.sessionId, { checkRuns: false });
          }
        }
        return;
      }

      const running = runs.find((r) => r.status === "running");
      const targetRun = running || runs[0];

      if (targetRun.status === "running") {
        if (state.sessionId !== targetRun.sessionId) {
          await openSession(targetRun.sessionId, { checkRuns: false });
        }
        const existingEl = els.messages.querySelector(
          `.msg.assistant[data-run-id="${CSS.escape(targetRun.runId)}"]`
        );
        await attachToRun(targetRun.runId, existingEl);
      } else if (state.runId === targetRun.runId) {
        // Run finished while app was backgrounded/offline; replay final events
        const existingEl = els.messages.querySelector(
          `.msg.assistant[data-run-id="${CSS.escape(targetRun.runId)}"]`
        );
        await attachToRun(targetRun.runId, existingEl);
      } else if (state.sessionId === targetRun.sessionId && !skipSessionReload) {
        await openSession(state.sessionId, { checkRuns: false });
      }
    } catch {
      // ignore transient network errors during reconnect check
    } finally {
      activeRunCheckPromise = null;
    }
  })();
  return activeRunCheckPromise;
}

async function refreshStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    els.statusDot.classList.remove("err");
    els.statusDot.classList.add("ok");

    const warmCount = data.omp?.count ?? 0;
    const warmTtlMin = Math.round((data.omp?.idleTtlMs || 1800000) / 60000);
    els.statusDot.title = `Server online · warm omp: ${warmCount} (TTL ${warmTtlMin}m)`;

    const rows = [
      `<div class="status-row"><span>Server uptime</span><strong>${escapeHtml(data.server?.uptime || "-")}</strong></div>`,
      `<div class="status-row"><span>Warm omp (TTL ${warmTtlMin}m)</span><strong>${warmCount} active</strong></div>`,
      `<div class="status-row"><span>Phone ADB (${escapeHtml(data.phone?.adbTarget || "")})</span><strong>${data.phone?.adbConnected ? "Connected" : "Disconnected"}</strong></div>`,
    ];
    for (const p of data.tailscale || []) {
      rows.push(
        `<div class="status-row"><span>${escapeHtml(p.name)} (${escapeHtml(p.ip)})</span><strong>${p.online ? "Online" : "Offline"}</strong></div>`
      );
    }
    els.statusContent.innerHTML = rows.join("");
  } catch {
    els.statusDot.classList.remove("ok");
    els.statusDot.classList.add("err");
    els.statusDot.title = "Backend disconnected";
    els.statusContent.textContent = "Cannot reach backend.";
  }
}

async function refreshScreen() {
  els.screenPlaceholder.textContent = "Capturing screenshot…";
  els.screenPlaceholder.classList.remove("hidden");
  els.phoneScreenImg.classList.add("hidden");
  const url = `/api/phone/screen.png?t=${Date.now()}`;
  els.phoneScreenImg.onload = () => {
    els.screenPlaceholder.classList.add("hidden");
    els.phoneScreenImg.classList.remove("hidden");
  };
  els.phoneScreenImg.onerror = () => {
    els.screenPlaceholder.textContent = "Failed to capture screen (check ADB on port 5555).";
  };
  els.phoneScreenImg.src = url;
}

async function refreshTelemetry() {
  if (!els.telemetryGrid) return;
  try {
    const res = await fetch("/api/phone/telemetry", { cache: "no-store" });
    const t = await res.json();
    const batVal = t.battery?.level != null ? `${t.battery.level}%` : "—";
    const batSub = [t.battery?.status, t.battery?.temp != null ? `${t.battery.temp}°C` : ""]
      .filter(Boolean)
      .join(" · ");
    const ramVal = t.memory ? `${t.memory.usedPercent}%` : "—";
    const ramSub = t.memory ? `${t.memory.availableMb} / ${t.memory.totalMb} MB free` : "";
    const stoVal = t.storage ? `${t.storage.usedPercent}%` : "—";
    const stoSub = t.storage ? `${t.storage.availableGb} / ${t.storage.totalGb} GB free` : "";

    els.telemetryGrid.innerHTML = `
      <div class="tele-tile">
        <span class="tele-label">Battery</span>
        <span class="tele-val">${escapeHtml(batVal)}</span>
        <span class="tele-sub">${escapeHtml(batSub || "no data")}</span>
      </div>
      <div class="tele-tile">
        <span class="tele-label">Screen</span>
        <span class="tele-val">${escapeHtml(t.screen || "unknown")}</span>
        <span class="tele-sub">${escapeHtml(t.foregroundApp || "no active app")}</span>
      </div>
      <div class="tele-tile">
        <span class="tele-label">RAM</span>
        <span class="tele-val">${escapeHtml(ramVal)}</span>
        <span class="tele-sub">${escapeHtml(ramSub)}</span>
      </div>
      <div class="tele-tile">
        <span class="tele-label">Storage /sdcard</span>
        <span class="tele-val">${escapeHtml(stoVal)}</span>
        <span class="tele-sub">${escapeHtml(stoSub)}</span>
      </div>
      <div class="tele-tile">
        <span class="tele-label">ADB</span>
        <span class="tele-val ${t.adbConnected ? "ok" : "err"}">${t.adbConnected ? "Connected" : "Disconnected"}</span>
        <span class="tele-sub">${escapeHtml(t.adbTarget || "")}</span>
      </div>
      <div class="tele-tile">
        <span class="tele-label">Termux SSH</span>
        <span class="tele-val ${t.termuxConnected ? "ok" : "err"}">${t.termuxConnected ? "Online" : "Offline"}</span>
        <span class="tele-sub">ssh phone</span>
      </div>
    `;
  } catch {
    els.telemetryGrid.textContent = "Failed to load phone telemetry.";
  }
}

async function runPhoneAction(payload) {
  const res = await fetch("/api/phone/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => ({}));
}

async function refreshApps() {
  if (!els.phoneAppsList) return;
  els.phoneAppsList.textContent = "Loading apps…";
  try {
    const res = await fetch("/api/phone/apps", { cache: "no-store" });
    const data = await res.json();
    state.appsCache = Array.isArray(data.apps) ? data.apps : [];
    renderAppsList();
  } catch {
    els.phoneAppsList.textContent = "Failed to load apps list.";
  }
}

function renderAppsList() {
  if (!els.phoneAppsList) return;
  const q = (els.appSearchInput?.value || "").trim().toLowerCase();
  const filtered = q
    ? state.appsCache.filter((pkg) => pkg.toLowerCase().includes(q))
    : state.appsCache;

  if (!filtered.length) {
    els.phoneAppsList.innerHTML = '<div style="color:var(--muted);font-size:12.5px;">No matching apps</div>';
    return;
  }

  els.phoneAppsList.innerHTML = filtered
    .slice(0, 80)
    .map(
      (pkg) => `
      <div class="app-row">
        <span class="app-pkg" title="${escapeHtml(pkg)}">${escapeHtml(pkg)}</span>
        <div class="app-actions">
          <button type="button" class="small-btn primary" data-app-launch="${escapeHtml(pkg)}">Open</button>
          <button type="button" class="small-btn" data-app-stop="${escapeHtml(pkg)}">Stop</button>
        </div>
      </div>
    `
    )
    .join("");
}

function updateScreenAutoRefresh() {
  if (state.screenTimer) {
    clearInterval(state.screenTimer);
    state.screenTimer = null;
  }
  const ms = Number(els.screenAutoRefresh?.value || 0);
  if (ms > 0 && state.activeTab === "control" && !document.hidden) {
    state.screenTimer = setInterval(refreshScreen, ms);
  }
}

async function refreshActivityBadge() {
  try {
    const res = await fetch("/api/runs/active", { cache: "no-store" });
    if (!res.ok) return [];
    const { runs } = await res.json();
    const list = Array.isArray(runs) ? runs : [];
    const runningCount = list.filter((r) => r.status === "running").length;
    if (els.activityBadge) {
      els.activityBadge.textContent = String(runningCount);
      els.activityBadge.classList.toggle("hidden", runningCount === 0);
    }
    return list;
  } catch {
    return [];
  }
}

async function refreshActivity() {
  if (!els.activityList) return;
  const runs = await refreshActivityBadge();
  if (!runs.length) {
    els.activityList.innerHTML = '<div style="color:var(--muted);font-size:13px;">No active or recent runs.</div>';
    return;
  }
  els.activityList.innerHTML = runs
    .map((r) => {
      const dur = formatDuration(r.durationMs);
      const tok = r.tokens?.total ? `${r.tokens.total} tok` : "";
      const cost = formatCost(r.cost);
      const meta = [r.model, r.thinking ? `think:${r.thinking}` : "", dur, tok, cost]
        .filter(Boolean)
        .join(" · ");
      return `
        <div class="activity-card">
          <div class="activity-head">
            <span class="activity-title">${escapeHtml(r.sessionTitle || r.sessionId)}</span>
            <span class="activity-status ${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>
          </div>
          <div class="activity-meta">${escapeHtml(meta)}</div>
          <div class="activity-actions">
            <button type="button" class="small-btn primary" data-act-open="${escapeHtml(r.sessionId)}">Open session</button>
            ${
              r.status === "running"
                ? `<button type="button" class="small-btn" data-act-stop="${escapeHtml(r.runId)}">Stop</button>`
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  const map = { chat: "chatTab", control: "controlTab", activity: "activityTab" };
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  const targetEl = document.getElementById(map[tabName] || "chatTab");
  if (targetEl) targetEl.classList.add("active");

  if (state.activityTimer) {
    clearInterval(state.activityTimer);
    state.activityTimer = null;
  }

  if (tabName === "control") {
    refreshStatus();
    refreshTelemetry();
    if (!state.appsCache.length) refreshApps();
  } else if (tabName === "activity") {
    refreshActivity();
    state.activityTimer = setInterval(refreshActivity, 3000);
  }
  updateScreenAutoRefresh();
}

function hideSlashMenu() {
  if (els.slashMenu) els.slashMenu.classList.add("hidden");
}

function updateSlashMenu() {
  if (!els.slashMenu) return;
  const val = els.promptInput.value;
  if (!val.startsWith("/") || val.includes("\n")) {
    hideSlashMenu();
    return;
  }
  const q = val.toLowerCase();
  const matches = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q));
  if (!matches.length) {
    hideSlashMenu();
    return;
  }
  els.slashMenu.innerHTML = matches
    .map(
      (c) => `
      <button type="button" class="slash-item" data-slash-cmd="${escapeHtml(c.cmd)}">
        <span class="slash-cmd">${escapeHtml(c.cmd)}</span>
        <span class="slash-desc">${escapeHtml(c.desc)}</span>
      </button>
    `
    )
    .join("");
  els.slashMenu.classList.remove("hidden");
}

async function exportChatMarkdown() {
  const lines = [`# BMO — conversation export (${new Date().toLocaleString("en-US")})`, ""];
  if (state.sessionId) {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(state.sessionId)}`);
      if (res.ok) {
        const { session } = await res.json();
        if (session?.title) lines[0] = `# ${session.title}`;
        for (const m of session.messages || []) {
          lines.push(`## ${m.role === "user" ? "Jake" : "BMO"}`, "", m.text || "", "");
        }
      }
    } catch {
      // fall back to DOM
    }
  }
  if (lines.length <= 2) {
    els.messages.querySelectorAll(".msg").forEach((m) => {
      const role = m.classList.contains("user") ? "Jake" : "BMO";
      const txt = m.querySelector(".bubble")?.innerText || "";
      lines.push(`## ${role}`, "", txt, "");
    });
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bmo-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Event listeners
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

els.messages.addEventListener("click", async (e) => {
  const img = e.target.closest(".msg-img");
  if (img && img.src) {
    window.open(img.src, "_blank", "noopener");
    return;
  }
  const copyBtn = e.target.closest(".copy-code-btn");
  if (copyBtn) {
    const code = copyBtn.closest(".code-wrap")?.querySelector("code")?.textContent || "";
    try {
      await navigator.clipboard.writeText(code);
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1500);
    } catch {
      // ignore
    }
    return;
  }
  const chip = e.target.closest(".chip");
  if (chip) sendPrompt(chip.dataset.prompt);
});

els.chatToolbar?.addEventListener("click", (e) => {
  const btwBtn = e.target.closest("[data-btw-insert]");
  if (btwBtn) {
    els.promptInput.value = "/btw ";
    els.promptInput.focus();
    hideSlashMenu();
    return;
  }
  const macro = e.target.closest("[data-slash]");
  if (macro) {
    const found = SLASH_COMMANDS.find((c) => c.cmd === macro.dataset.slash);
    if (found && found.prompt) sendPrompt(found.prompt);
  }
});

els.slashMenu?.addEventListener("click", (e) => {
  const item = e.target.closest("[data-slash-cmd]");
  if (!item) return;
  const found = SLASH_COMMANDS.find((c) => c.cmd === item.dataset.slashCmd);
  if (found) {
    hideSlashMenu();
    if (found.cmd === "/btw") {
      els.promptInput.value = "/btw ";
      els.promptInput.focus();
      return;
    }
    els.promptInput.value = "";
    if (found.prompt) sendPrompt(found.prompt);
  }
});

els.btnRetry?.addEventListener("click", () => {
  if (state.lastUserPrompt && !state.streaming) {
    sendPrompt(state.lastUserPrompt);
  }
});

els.btnExportMd?.addEventListener("click", exportChatMarkdown);

els.btnAttachImage?.addEventListener("click", () => {
  els.imageInput?.click();
});

els.imageInput?.addEventListener("change", (e) => {
  if (e.target.files?.length) {
    addPendingImages(e.target.files);
    e.target.value = "";
  }
});

els.pendingImages?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-remove-img]");
  if (!btn) return;
  const idx = Number(btn.dataset.removeImg);
  if (Number.isInteger(idx) && idx >= 0 && idx < state.pendingImages.length) {
    state.pendingImages.splice(idx, 1);
    renderPendingImages();
  }
});

els.promptInput.addEventListener("paste", (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const imageFiles = items
    .filter((it) => it.type?.startsWith("image/"))
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (imageFiles.length) {
    e.preventDefault();
    addPendingImages(imageFiles);
  }
});

els.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendPrompt();
});

els.promptInput.addEventListener("input", () => {
  els.promptInput.style.height = "auto";
  els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 140)}px`;
  updateSlashMenu();
});

els.promptInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hideSlashMenu();
    return;
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendPrompt();
  }
});

els.stopBtn.addEventListener("click", async () => {
  if (state.runId) {
    await fetch("/api/chat/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: state.runId }),
    });
  }
});

els.btnSessions.addEventListener("click", () => {
  loadSessions();
  els.drawer.classList.remove("hidden");
});

els.drawerBackdrop.addEventListener("click", () => {
  els.drawer.classList.add("hidden");
});

els.btnNewChat.addEventListener("click", () => {
  startNewChat();
  els.drawer.classList.add("hidden");
});

els.btnRefreshStatus.addEventListener("click", refreshStatus);
els.btnRefreshTelemetry?.addEventListener("click", refreshTelemetry);
els.btnRefreshScreen.addEventListener("click", refreshScreen);
els.screenAutoRefresh?.addEventListener("change", updateScreenAutoRefresh);
els.btnRefreshApps?.addEventListener("click", refreshApps);
els.appSearchInput?.addEventListener("input", renderAppsList);
els.btnRefreshActivity?.addEventListener("click", refreshActivity);

document.querySelectorAll("[data-phone-key]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    await runPhoneAction({ action: "key", key: btn.dataset.phoneKey });
    setTimeout(refreshScreen, 550);
    setTimeout(refreshTelemetry, 700);
  });
});

document.querySelectorAll("[data-swipe]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const w = els.phoneScreenImg.naturalWidth || 1080;
    const h = els.phoneScreenImg.naturalHeight || 2400;
    const cx = Math.round(w / 2);
    const cy = Math.round(h / 2);
    const dx = Math.round(w * 0.3);
    const dy = Math.round(h * 0.25);
    const dir = btn.dataset.swipe;
    const coords =
      dir === "up"
        ? { x1: cx, y1: cy + dy, x2: cx, y2: cy - dy }
        : dir === "down"
        ? { x1: cx, y1: cy - dy, x2: cx, y2: cy + dy }
        : dir === "left"
        ? { x1: cx + dx, y1: cy, x2: cx - dx, y2: cy }
        : { x1: cx - dx, y1: cy, x2: cx + dx, y2: cy };
    await runPhoneAction({ action: "swipe", ...coords, durationMs: 300 });
    setTimeout(refreshScreen, 550);
  });
});

async function sendPhoneText() {
  const text = els.phoneTextInput?.value || "";
  if (!text) return;
  await runPhoneAction({ action: "text", text });
  els.phoneTextInput.value = "";
  setTimeout(refreshScreen, 550);
}

els.btnSendPhoneText?.addEventListener("click", sendPhoneText);
els.phoneTextInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    sendPhoneText();
  }
});

els.phoneAppsList?.addEventListener("click", async (e) => {
  const launchBtn = e.target.closest("[data-app-launch]");
  if (launchBtn) {
    await runPhoneAction({ action: "launch", package: launchBtn.dataset.appLaunch });
    setTimeout(refreshScreen, 700);
    setTimeout(refreshTelemetry, 800);
    return;
  }
  const stopBtn = e.target.closest("[data-app-stop]");
  if (stopBtn) {
    await runPhoneAction({ action: "stop", package: stopBtn.dataset.appStop });
    setTimeout(refreshTelemetry, 600);
  }
});

async function runTermuxCmd() {
  const command = (els.termuxCmdInput?.value || "").trim();
  if (!command || !els.termuxOutput) return;
  els.termuxOutput.classList.remove("hidden");
  els.termuxOutput.textContent = `$ ${command}\nRunning…`;
  const res = await runPhoneAction({ action: "termux", command });
  const out = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
  els.termuxOutput.textContent = `$ ${command}\n${out || (res.ok ? "(no output)" : "(error)")}`;
}

els.btnRunTermux?.addEventListener("click", runTermuxCmd);
els.termuxCmdInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runTermuxCmd();
  }
});

els.activityList?.addEventListener("click", async (e) => {
  const openBtn = e.target.closest("[data-act-open]");
  if (openBtn) {
    const sid = openBtn.dataset.actOpen;
    switchTab("chat");
    await openSession(sid);
    return;
  }
  const stopBtn = e.target.closest("[data-act-stop]");
  if (stopBtn) {
    await fetch("/api/chat/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: stopBtn.dataset.actStop }),
    });
    setTimeout(refreshActivity, 400);
  }
});

els.phoneScreenImg.addEventListener("click", async (e) => {
  const rect = els.phoneScreenImg.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * els.phoneScreenImg.naturalWidth;
  const y = ((e.clientY - rect.top) / rect.height) * els.phoneScreenImg.naturalHeight;
  await runPhoneAction({ action: "tap", x, y });
  setTimeout(refreshScreen, 600);
});

if (els.btnOmpOptions && els.ompOptionsPanel) {
  els.btnOmpOptions.addEventListener("click", () => {
    const isHidden = els.ompOptionsPanel.classList.toggle("hidden");
    els.btnOmpOptions.setAttribute("aria-expanded", String(!isHidden));
    updateOmpOptionsBtnState();
  });
}

[els.cwdInput, els.toolsSelect, els.systemPromptInput].forEach((el) => {
  if (!el) return;
  el.addEventListener("input", saveOmpOptions);
  el.addEventListener("change", saveOmpOptions);
});

document.addEventListener("visibilitychange", () => {
  updateScreenAutoRefresh();
  if (document.visibilityState === "visible") {
    refreshStatus();
    refreshActivityBadge();
    checkActiveRuns();
  }
});

window.addEventListener("online", () => {
  refreshStatus();
  refreshActivityBadge();
  checkActiveRuns();
});

const STORAGE_ROLE_KEY = "jakebot_roleId";

function renderRoleOptions(selectedId) {
  if (!els.roleSelect) return;
  if (!state.roles.length) {
    els.roleSelect.innerHTML = '<option value="bmo-default">BMO (Asystent + Telefon)</option>';
    return;
  }
  els.roleSelect.innerHTML = state.roles
    .map(
      (r) =>
        `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}${r.isDefault ? " ★" : ""}</option>`
    )
    .join("");

  let saved = selectedId;
  if (!saved) {
    try {
      saved = localStorage.getItem(STORAGE_ROLE_KEY);
    } catch {
      // ignore
    }
  }
  const match = state.roles.find((r) => r.id === saved) || state.roles.find((r) => r.isDefault) || state.roles[0];
  if (match) els.roleSelect.value = match.id;
}

async function loadRoles(selectedId = null) {
  try {
    const res = await fetch("/api/prompts", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    state.roles = Array.isArray(data.roles) ? data.roles : [];
    renderRoleOptions(selectedId);
  } catch {
    // ignore
  }
}

function openRoleEditor(mode) {
  if (!els.roleEditor) return;
  if (mode === "new") {
    state.editingRoleId = null;
    if (els.roleNameInput) els.roleNameInput.value = "";
    if (els.rolePromptInput) els.rolePromptInput.value = "";
    els.btnDeleteRole?.classList.add("hidden");
  } else {
    const currentId = els.roleSelect?.value;
    const role = state.roles.find((r) => r.id === currentId);
    if (!role) return;
    state.editingRoleId = role.id;
    if (els.roleNameInput) els.roleNameInput.value = role.name || "";
    if (els.rolePromptInput) els.rolePromptInput.value = role.systemPrompt || "";
    els.btnDeleteRole?.classList.toggle("hidden", state.roles.length <= 1);
  }
  els.roleEditor.classList.remove("hidden");
}

function closeRoleEditor() {
  state.editingRoleId = null;
  els.roleEditor?.classList.add("hidden");
}

els.roleSelect?.addEventListener("change", () => {
  try {
    localStorage.setItem(STORAGE_ROLE_KEY, els.roleSelect.value);
  } catch {
    // ignore
  }
  closeRoleEditor();
});

els.btnEditRole?.addEventListener("click", () => openRoleEditor("edit"));
els.btnNewRole?.addEventListener("click", () => openRoleEditor("new"));
els.btnCancelRole?.addEventListener("click", closeRoleEditor);

els.btnSaveRole?.addEventListener("click", async () => {
  const name = (els.roleNameInput?.value || "").trim();
  const systemPrompt = (els.rolePromptInput?.value || "").trim();
  if (!name || !systemPrompt) return;
  try {
    const res = await fetch("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: state.editingRoleId || undefined,
        name,
        systemPrompt,
      }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      state.roles = data.roles || state.roles;
      const savedId = data.role?.id;
      renderRoleOptions(savedId);
      if (savedId) {
        try {
          localStorage.setItem(STORAGE_ROLE_KEY, savedId);
        } catch {
          // ignore
        }
      }
      closeRoleEditor();
    }
  } catch {
    // ignore
  }
});

els.btnDeleteRole?.addEventListener("click", async () => {
  if (!state.editingRoleId) return;
  try {
    const res = await fetch(`/api/prompts/${encodeURIComponent(state.editingRoleId)}`, {
      method: "DELETE",
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      state.roles = data.roles || state.roles;
      renderRoleOptions();
      closeRoleEditor();
    }
  } catch {
    // ignore
  }
});

els.modePills?.addEventListener("click", (e) => {
  const pill = e.target.closest(".mode-pill");
  if (!pill) return;
  setSelectedModel(pill.dataset.model);
});

els.modelSelect?.addEventListener("change", () => {
  setSelectedModel(els.modelSelect.value);
});

els.customModelInput?.addEventListener("input", () => {
  const val = els.customModelInput.value.trim();
  if (val) {
    setSelectedModel(val, { fromCustom: true });
  } else {
    setSelectedModel(els.modelSelect?.value || DEFAULT_MODEL);
  }
});

els.cwdInput?.addEventListener("change", () => {
  const cwd = els.cwdInput.value.trim();
  if (cwd && !state.sessionId && state.projectModels[cwd]) {
    setSelectedModel(state.projectModels[cwd]);
  }
});

async function init() {
  loadSavedModel();
  loadOmpOptions();
  loadRoles();
  loadModels();
  loadSessions();
  refreshStatus();
  refreshActivityBadge();

  let savedSessionId = null;
  try {
    savedSessionId = localStorage.getItem(STORAGE_SESSION_KEY);
  } catch {
    // ignore
  }

  if (savedSessionId) {
    const loaded = await openSession(savedSessionId, { checkRuns: false });
    if (!loaded) setSessionId(null);
  }
  await checkActiveRuns({ skipSessionReload: true });
}

init();
