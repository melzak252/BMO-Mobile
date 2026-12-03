import crypto from "node:crypto";
import { runOmpPrompt, abortRun as abortOmpProcess } from "./ompRunner.js";
import {
  getSession,
  upsertSession,
  appendSessionMessage,
  loadSettings,
  saveProjectModel,
} from "./sessions.js";

const runs = new Map();
const MAX_FINISHED_RUNS = 50;
const RECENT_RUN_TTL_MS = 10 * 60 * 1000;

function writeSse(res, event, data) {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function pruneOldRuns() {
  const finished = [];
  for (const run of runs.values()) {
    if (run.status !== "running") {
      finished.push(run);
    }
  }
  if (finished.length <= MAX_FINISHED_RUNS) return;
  finished.sort((a, b) => (a.finishedAt || a.updatedAt) - (b.finishedAt || b.updatedAt));
  const toRemove = finished.length - MAX_FINISHED_RUNS;
  for (let i = 0; i < toRemove; i++) {
    runs.delete(finished[i].runId);
  }
}

function emitEvent(run, event, data) {
  run.events.push({ event, data });
  run.updatedAt = Date.now();

  for (const res of run.subscribers) {
    const ok = writeSse(res, event, data);
    if (!ok) {
      run.subscribers.delete(res);
    } else if (event === "done") {
      try {
        res.end();
      } catch {
        // ignore close errors
      }
    }
  }

  if (event === "done") {
    run.subscribers.clear();
  }
}

function truncateText(text, maxLen) {
  const str = String(text ?? "").trim();
  if (!str) return "";
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen - 1)}…`;
}

function shortBasename(filePath) {
  if (!filePath || typeof filePath !== "string") return "";
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

export function summarizeToolCall(toolName, args) {
  const name = String(toolName || "tool").toLowerCase();
  const rawCmd = typeof args?.command === "string" ? args.command.trim() : "";

  if (name === "bash" || name === "shell") {
    const isSudo = /(?:^|[;&|]\s*|\s)sudo\b/.test(rawCmd);
    const cmd = rawCmd.replace(/\bsudo\s+(?:-\S+\s+)*/g, "").trim();

    const isPhone =
      /\bjake-phone\b/i.test(cmd) ||
      /\badb\b/i.test(cmd) ||
      (process.env.PHONE_IP && cmd.includes(process.env.PHONE_IP)) ||
      /\bssh\s+phone\b/i.test(cmd);

    if (isPhone) {
      if (/\bjake-phone\s+status\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: status" };
      }
      if (/\bjake-phone\s+screen\b|\bscreencap\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: screenshot" };
      }
      if (/\bjake-phone\s+ui\b|\buiautomator\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: UI tree" };
      }
      const tapMatch = cmd.match(/(?:jake-phone\s+tap|input\s+tap)\s+(\d+)\s+(\d+)/i);
      if (tapMatch) {
        return {
          target: "phone",
          isSudo,
          displayTitle: `📱 Phone: tap (${tapMatch[1]}, ${tapMatch[2]})`,
        };
      }
      if (/\bjake-phone\s+swipe\b|\binput\s+swipe\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: swipe" };
      }
      if (/\bjake-phone\s+text\b|\binput\s+text\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: typing text" };
      }
      const keyMatch = cmd.match(/\bjake-phone\s+key\s+(\S+)/i);
      if (keyMatch) {
        return { target: "phone", isSudo, displayTitle: `📱 Phone: key ${keyMatch[1]}` };
      }
      if (/\binput\s+keyevent\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: key" };
      }
      if (/\bjake-phone\s+apps\b|\bpm\s+list\s+packages\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: app list" };
      }
      const openMatch = cmd.match(/\bjake-phone\s+open\s+(\S+)/i);
      if (openMatch) {
        return { target: "phone", isSudo, displayTitle: `📱 Phone: opening ${openMatch[1]}` };
      }
      if (/\bmonkey\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: launching app" };
      }
      if (/\bjake-phone\s+termux\b|\bssh\s+phone\b/i.test(cmd)) {
        return { target: "phone", isSudo, displayTitle: "📱 Phone: Termux" };
      }
      return { target: "phone", isSudo, displayTitle: "📱 Phone: ADB action" };
    }

    let actionLabel = "";
    const sysMatch = cmd.match(/\bsystemctl\s+(restart|start|stop|reload|status)\s+([^\s;&|]+)/i);
    if (sysMatch) {
      const verbMap = {
        restart: "restarting",
        start: "starting",
        stop: "stopping",
        reload: "reloading",
        status: "checking",
      };
      actionLabel = `${verbMap[sysMatch[1].toLowerCase()] || sysMatch[1]} ${sysMatch[2]}`;
    } else if (/^(apt|apt-get)\s+install\b/i.test(cmd)) {
      actionLabel = "installing packages";
    } else if (/^(apt|apt-get)\s+(update|upgrade)\b/i.test(cmd)) {
      actionLabel = "updating packages";
    } else if (/^(cat|head|tail|less)\b/i.test(cmd)) {
      const targetFile = cmd.split(/\s+/)[1];
      actionLabel = targetFile ? `reading ${shortBasename(targetFile)}` : "reading file";
    } else if (/^(ls|find|tree)\b/i.test(cmd)) {
      actionLabel = "listing files";
    } else if (/^(pgrep|ps|top|htop)\b/i.test(cmd)) {
      actionLabel = "checking processes";
    } else if (/^(df|du|free|uptime)\b/i.test(cmd)) {
      actionLabel = "checking resources";
    } else if (/^journalctl\b/i.test(cmd)) {
      actionLabel = "checking logs";
    } else {
      const firstWord = cmd.split(/\s+/)[0] || "command";
      actionLabel = truncateText(firstWord, 28);
    }

    return {
      target: "server",
      isSudo,
      displayTitle: `🖥️ Server: ${actionLabel}`,
    };
  }

  if (name === "read") {
    const base = shortBasename(args?.path || args?.file_path || args?.filePath);
    return {
      target: "files",
      isSudo: false,
      displayTitle: base ? `📖 Reading: ${base}` : "📖 Reading file",
    };
  }
  if (name === "edit" || name === "ast_edit") {
    const base = shortBasename(args?.path || args?.file_path || args?.filePath);
    return {
      target: "files",
      isSudo: false,
      displayTitle: base ? `✏️ Editing: ${base}` : "✏️ Editing file",
    };
  }
  if (name === "write") {
    const base = shortBasename(args?.path || args?.file_path || args?.filePath);
    return {
      target: "files",
      isSudo: false,
      displayTitle: base ? `📝 Writing: ${base}` : "📝 Writing file",
    };
  }
  if (name === "grep" || name === "glob" || name === "find") {
    const pat = args?.pattern || args?.query || "";
    const shortPat = pat ? truncateText(String(pat).replace(/\s+/g, " "), 28) : name;
    return { target: "files", isSudo: false, displayTitle: `🔍 Searching: ${shortPat}` };
  }
  if (name.includes("web") || name.includes("fetch") || name.includes("browser") || name.includes("search")) {
    const q = args?.query || args?.url || toolName;
    return {
      target: "web",
      isSudo: false,
      displayTitle: `🌐 Web: ${truncateText(String(q), 32)}`,
    };
  }

  return { target: "server", isSudo: false, displayTitle: `🔧 ${toolName}` };
}

function formatArgsPreview(args) {
  if (!args) return "";
  if (typeof args === "string") {
    return truncateText(args.replace(/\s+/g, " "), 160);
  }
  if (typeof args !== "object") {
    return truncateText(String(args), 160);
  }
  let raw = "";
  if (typeof args.command === "string") {
    raw = args.command;
  } else if (typeof args.path === "string" || typeof args.file_path === "string" || typeof args.filePath === "string") {
    raw = args.path || args.file_path || args.filePath;
  } else if (typeof args.pattern === "string" || typeof args.query === "string") {
    raw = args.pattern || args.query;
    if (typeof args.path === "string") raw += ` in ${args.path}`;
  } else if (typeof args.url === "string") {
    raw = args.url;
  } else if (typeof args.action === "string") {
    raw = args.action;
  } else {
    try {
      raw = JSON.stringify(args);
    } catch {
      raw = "";
    }
  }
  return truncateText(String(raw).replace(/\s+/g, " "), 160);
}

function formatResultPreview(result) {
  if (!result) return "";
  if (typeof result === "string") {
    return truncateText(result, 300);
  }
  if (Array.isArray(result.content)) {
    const text = result.content
      .filter((c) => c && c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n");
    if (text) return truncateText(text, 300);
  }
  if (typeof result.text === "string") {
    return truncateText(result.text, 300);
  }
  try {
    return truncateText(JSON.stringify(result), 300);
  } catch {
    return "";
  }
}

export function startBackgroundRun({
  runId: providedRunId,
  prompt,
  images,
  attachments,
  sessionId,
  model,
  thinking,
  cwd,
  tools,
  roleId,
  rolePrompt,
  systemPrompt,
}) {
  const resolvedSessionId = sessionId || crypto.randomUUID();
  const existing = getSession(resolvedSessionId);
  const resolvedCwd = cwd ?? existing?.cwd ?? null;
  const projectModel = resolvedCwd ? loadSettings().projectModels?.[resolvedCwd] : null;
  const resolvedModel = model || existing?.model || projectModel || "openai-codex/gpt-6.1-terra";
  const resolvedThinking = thinking || existing?.thinking || "auto";
  const resolvedTools = tools !== undefined ? tools : existing?.tools ?? null;
  const resolvedRoleId = roleId || existing?.roleId || null;

  const title =
    existing?.title ||
    (prompt.length > 48 ? `${prompt.slice(0, 48).trim()}…` : prompt);

  upsertSession({
    id: resolvedSessionId,
    title,
    model: resolvedModel,
    thinking: resolvedThinking,
    cwd: resolvedCwd,
    tools: resolvedTools,
    roleId: resolvedRoleId,
    ompSessionId: existing?.ompSessionId || null,
  });

  if (resolvedCwd) {
    saveProjectModel(resolvedCwd, resolvedModel);
  }

  appendSessionMessage(resolvedSessionId, {
    role: "user",
    text: prompt,
    ...(attachments?.length ? { attachments } : {}),
  });

  const runId = providedRunId || crypto.randomUUID();
  const now = Date.now();
  const run = {
    runId,
    sessionId: resolvedSessionId,
    sessionTitle: title,
    model: resolvedModel,
    thinking: resolvedThinking,
    status: "running",
    aborted: false,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    meta: null,
    events: [],
    subscribers: new Set(),
  };

  runs.set(runId, run);
  emitEvent(run, "run_started", {
    runId,
    sessionId: resolvedSessionId,
    model: resolvedModel,
    thinking: resolvedThinking,
  });

  let currentStage = "starting";
  emitEvent(run, "stage", { stage: "starting" });

  let assistantText = "";
  let thinkingText = "";
  const toolsUsed = [];
  const toolStartTimes = new Map();
  const toolSummaries = new Map();
  let capturedOmpSessionId = existing?.ompSessionId || null;
  let usageInfo = null;

  runOmpPrompt({
    runId,
    sessionId: resolvedSessionId,
    prompt,
    images,
    model: resolvedModel,
    thinking: resolvedThinking,
    ompSessionId: existing?.ompSessionId || null,
    cwd,
    tools,
    rolePrompt,
    systemPrompt,
    onEvent: (evt) => {
      if (evt.type === "session" && evt.id) {
        capturedOmpSessionId = evt.id;
        upsertSession({ id: resolvedSessionId, ompSessionId: evt.id });
        emitEvent(run, "session", { sessionId: resolvedSessionId, ompSessionId: evt.id });
        return;
      }

      if (evt.type === "message_update" && evt.assistantMessageEvent) {
        const sub = evt.assistantMessageEvent;
        if (sub.type === "text_delta" && sub.delta) {
          if (currentStage !== "responding") {
            currentStage = "responding";
            emitEvent(run, "stage", { stage: "responding" });
          }
          assistantText += sub.delta;
          emitEvent(run, "delta", { text: sub.delta });
        } else if (sub.type === "thinking_delta" && sub.delta) {
          if (currentStage !== "thinking") {
            currentStage = "thinking";
            emitEvent(run, "stage", { stage: "thinking" });
          }
          thinkingText += sub.delta;
          emitEvent(run, "thinking", { text: sub.delta });
        }
        return;
      }

      if (evt.type === "tool_execution_start") {
        const toolId = evt.toolCallId || crypto.randomUUID();
        const toolName = evt.toolName || "tool";
        const summary = summarizeToolCall(toolName, evt.args);
        const toolInfo = {
          id: toolId,
          name: toolName,
          target: summary.target,
          isSudo: summary.isSudo,
          displayTitle: summary.displayTitle,
          args: evt.args || null,
          argsPreview: formatArgsPreview(evt.args),
        };
        toolStartTimes.set(toolId, Date.now());
        toolSummaries.set(toolId, summary);
        toolsUsed.push({ name: toolName, status: "running" });
        currentStage = "tool";
        emitEvent(run, "stage", {
          stage: "tool",
          tool: toolName,
          target: summary.target,
          isSudo: summary.isSudo,
          displayTitle: summary.displayTitle,
        });
        emitEvent(run, "tool_start", toolInfo);
        return;
      }

      if (evt.type === "tool_execution_end") {
        const toolId = evt.toolCallId;
        const toolName = evt.toolName || "tool";
        const startedAt = toolId ? toolStartTimes.get(toolId) : null;
        const summary = (toolId && toolSummaries.get(toolId)) || summarizeToolCall(toolName, null);
        if (toolId) {
          toolStartTimes.delete(toolId);
          toolSummaries.delete(toolId);
        }

        const wallTimeMs = evt.result?.details?.wallTimeMs;
        const durationMs =
          typeof wallTimeMs === "number" && Number.isFinite(wallTimeMs)
            ? Math.round(wallTimeMs)
            : startedAt
              ? Date.now() - startedAt
              : null;

        emitEvent(run, "tool_end", {
          id: toolId,
          name: toolName,
          target: summary.target,
          isSudo: summary.isSudo,
          displayTitle: summary.displayTitle,
          isError: Boolean(evt.isError),
          durationMs,
          resultPreview: formatResultPreview(evt.result),
        });
        return;
      }

      if (evt.type === "turn_end" && evt.message?.usage) {
        const u = evt.message.usage;
        const dur = evt.message.duration;
        if (!usageInfo) {
          usageInfo = {
            model: evt.message.model,
            provider: evt.message.provider,
            usage: { ...u, cost: u.cost ? { ...u.cost } : undefined },
            duration: dur || 0,
          };
        } else {
          usageInfo.model = evt.message.model || usageInfo.model;
          usageInfo.provider = evt.message.provider || usageInfo.provider;
          usageInfo.usage.input = (usageInfo.usage.input || 0) + (u.input || 0);
          usageInfo.usage.output = (usageInfo.usage.output || 0) + (u.output || 0);
          usageInfo.usage.cacheRead = (usageInfo.usage.cacheRead || 0) + (u.cacheRead || 0);
          usageInfo.usage.cacheWrite = (usageInfo.usage.cacheWrite || 0) + (u.cacheWrite || 0);
          usageInfo.usage.totalTokens = (usageInfo.usage.totalTokens || 0) + (u.totalTokens || 0);
          if (u.cost && usageInfo.usage.cost) {
            usageInfo.usage.cost.total = (usageInfo.usage.cost.total || 0) + (u.cost.total || 0);
          }
          usageInfo.duration = (usageInfo.duration || 0) + (dur || 0);
        }
      }
    },
    onDone: ({ code, error }) => {
      if (assistantText.trim() || thinkingText.trim()) {
        appendSessionMessage(resolvedSessionId, {
          role: "assistant",
          text: assistantText.trim() || "(no text output)",
          thinking: thinkingText.trim() || undefined,
          tools: toolsUsed.length ? toolsUsed.map((t) => t.name) : undefined,
          meta: usageInfo || undefined,
        });
      }

      run.finishedAt = Date.now();
      run.meta = usageInfo;
      if (run.aborted) {
        run.status = "aborted";
      } else if (error || (code !== null && code !== 0)) {
        run.status = "error";
      } else {
        run.status = "done";
      }

      if (error && !assistantText.trim() && !run.aborted) {
        emitEvent(run, "error", { message: error, code });
      }

      emitEvent(run, "stage", { stage: "done" });
      emitEvent(run, "done", {
        runId,
        sessionId: resolvedSessionId,
        ompSessionId: capturedOmpSessionId,
        meta: usageInfo,
        code,
        status: run.status,
        aborted: run.aborted,
      });

      pruneOldRuns();
    },
  });

  return {
    runId,
    sessionId: resolvedSessionId,
    model: resolvedModel,
    thinking: resolvedThinking,
  };
}

export function getRun(runId) {
  return runs.get(runId) || null;
}

export function abortBackgroundRun(runId) {
  if (!runId) return false;
  const run = runs.get(runId);
  if (run && run.status === "running") {
    run.aborted = true;
  }
  return abortOmpProcess(runId);
}

export function listActiveRuns(sessionId = null) {
  const now = Date.now();
  const result = [];
  for (const run of runs.values()) {
    if (sessionId && run.sessionId !== sessionId) continue;
    const isRunning = run.status === "running";
    const isRecent = run.finishedAt && now - run.finishedAt <= RECENT_RUN_TTL_MS;
    if (!isRunning && !isRecent) continue;
    result.push({
      runId: run.runId,
      sessionId: run.sessionId,
      sessionTitle: run.sessionTitle || getSession(run.sessionId)?.title || "",
      model: run.model,
      thinking: run.thinking,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      finishedAt: run.finishedAt,
      durationMs: run.meta?.duration
        ? Math.round(run.meta.duration)
        : run.finishedAt
          ? run.finishedAt - run.createdAt
          : null,
      cost: run.meta?.usage?.cost?.total ?? null,
      tokens: run.meta?.usage
        ? {
            input: run.meta.usage.input || 0,
            output: run.meta.usage.output || 0,
            cacheRead: run.meta.usage.cacheRead || 0,
            total: run.meta.usage.totalTokens || 0,
          }
        : null,
      eventCount: run.events.length,
    });
  }
  result.sort((a, b) => b.createdAt - a.createdAt);
  return result;
}

export function subscribeToRunStream(runId, req, res) {
  const run = runs.get(runId);
  if (!run) return false;

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  for (const item of run.events) {
    if (!writeSse(res, item.event, item.data)) {
      return true;
    }
  }

  if (run.status !== "running") {
    res.end();
    return true;
  }

  run.subscribers.add(res);

  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed || run.status !== "running") {
      clearInterval(heartbeat);
      run.subscribers.delete(res);
      return;
    }
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(heartbeat);
      run.subscribers.delete(res);
    }
  }, 20000);

  const cleanup = () => {
    clearInterval(heartbeat);
    run.subscribers.delete(res);
  };

  req.on("close", cleanup);
  res.on("close", cleanup);
  return true;
}
