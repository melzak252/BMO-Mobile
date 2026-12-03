import { spawn } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";

const WARM_IDLE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_MODEL = "openai-codex/gpt-6.1-terra";
const warmWorkers = new Map(); // sessionId -> worker

const ASSISTANT_NAME = process.env.ASSISTANT_NAME || "BMO";
const USER_DISPLAY_NAME = process.env.USER_DISPLAY_NAME || "User";
const SERVER_HOST = process.env.SERVER_HOST || "your-server";
const PHONE_IP = process.env.PHONE_IP || "127.0.0.1";
const PHONE_SSH_HOST = process.env.PHONE_SSH_HOST || "phone";

const ASSISTANT_SYSTEM_CONTEXT = [
  `You are ${ASSISTANT_NAME} (from Adventure Time) — ${USER_DISPLAY_NAME}'s loyal, cheerful, clever, and practical personal AI assistant running on ${SERVER_HOST}.`,
  `The user is ${USER_DISPLAY_NAME}. Keep the ${ASSISTANT_NAME} personality warm, helpful, and concise without getting in the way of clear technical answers.`,
  `You have full shell access on ${SERVER_HOST}.`,
  `For ${USER_DISPLAY_NAME}'s Android phone (${PHONE_IP}), prefer the \`jake-phone\` CLI toolkit installed in PATH:`,
  "- `jake-phone status` (ADB, Termux, battery, screen, current focus)",
  "- `jake-phone screen [path]` (screenshot to /tmp/phone_screen.png)",
  "- `jake-phone ui` (compact clickable/labeled UI elements with @ (cx,cy) coordinates)",
  "- `jake-phone tap <x> <y>`, `jake-phone swipe <x1> <y1> <x2> <y2>`, `jake-phone text <str>`, `jake-phone key <home|back|wake|enter|recents>`",
  "- `jake-phone apps [filter]`, `jake-phone open <package_or_keyword>`",
  `- \`jake-phone termux <cmd>\` (runs command on phone via ssh ${PHONE_SSH_HOST})`,
  `Be concise, helpful, and reply in clear English (unless ${USER_DISPLAY_NAME} writes in another language).`,
].join("\n");

function terminateWarmWorker(sessionId) {
  const worker = warmWorkers.get(sessionId);
  if (!worker) return;
  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
  }
  warmWorkers.delete(sessionId);
  if (worker.proc && !worker.proc.killed && worker.proc.exitCode === null) {
    try {
      worker.proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

function scheduleIdleEviction(worker) {
  if (worker.idleTimer) clearTimeout(worker.idleTimer);
  worker.idleExpiresAt = Date.now() + WARM_IDLE_TTL_MS;
  worker.idleTimer = setTimeout(() => {
    terminateWarmWorker(worker.sessionId);
  }, WARM_IDLE_TTL_MS);
}

function spawnWarmWorker({
  sessionId,
  configKey,
  model,
  thinking,
  ompSessionId,
  cwd,
  tools,
  rolePrompt,
  systemPrompt,
}) {
  const basePrompt = rolePrompt && rolePrompt.trim() ? rolePrompt.trim() : ASSISTANT_SYSTEM_CONTEXT;
  const combinedSystemPrompt =
    systemPrompt && systemPrompt.trim()
      ? `${basePrompt}\n\n${systemPrompt.trim()}`
      : basePrompt;

  const args = [
    "--mode=rpc",
    "--append-system-prompt",
    combinedSystemPrompt,
    "--model",
    model && model.trim() ? model.trim() : DEFAULT_MODEL,
  ];
  if (thinking && thinking !== "auto") {
    args.push("--thinking", thinking);
  }
  if (tools && tools.trim()) {
    const trimmedTools = tools.trim();
    if (trimmedTools.toLowerCase() === "none") {
      args.push("--no-tools");
    } else {
      args.push("--tools", trimmedTools);
    }
  }
  if (ompSessionId) {
    args.push("-r", ompSessionId);
  }

  const workDir = cwd || os.homedir();
  const proc = spawn("omp", args, {
    cwd: workDir,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, HOME: os.homedir() },
  });

  const worker = {
    sessionId,
    configKey,
    proc,
    ompSessionId: ompSessionId || null,
    ready: false,
    busy: false,
    idleTimer: null,
    idleExpiresAt: null,
    activePrompt: null,
    readyWaiters: [],
    stderrText: "",
  };

  warmWorkers.set(sessionId, worker);

  let buffer = "";

  const finishActivePrompt = (result) => {
    const active = worker.activePrompt;
    if (!active || active.settled) return;
    active.settled = true;
    worker.activePrompt = null;
    worker.busy = false;
    scheduleIdleEviction(worker);
    active.onDone(result);
  };

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let evt;
    try {
      evt = JSON.parse(trimmed);
    } catch {
      if (worker.activePrompt) {
        worker.activePrompt.onEvent({ type: "raw_log", text: trimmed });
      }
      return;
    }

    if (evt.type === "ready") {
      worker.ready = true;
      try {
        proc.stdin.write(JSON.stringify({ id: "init_state", type: "get_state" }) + "\n");
      } catch {
        // ignore
      }
      const waiters = worker.readyWaiters.splice(0);
      for (const cb of waiters) cb();
      return;
    }

    if (evt.type === "response" && evt.command === "get_state") {
      if (evt.success && evt.data?.sessionId) {
        worker.ompSessionId = evt.data.sessionId;
        if (worker.activePrompt) {
          worker.activePrompt.onEvent({ type: "session", id: evt.data.sessionId });
        }
      }
      return;
    }

    if (evt.type === "session" && evt.id) {
      worker.ompSessionId = evt.id;
      if (worker.activePrompt) {
        worker.activePrompt.onEvent(evt);
      }
      return;
    }

    if (evt.type === "response" && worker.activePrompt && evt.id === worker.activePrompt.id) {
      if (!evt.success) {
        finishActivePrompt({ code: 1, error: evt.error || "omp RPC prompt failed" });
      }
      return;
    }

    if (evt.type === "prompt_result" && worker.activePrompt && evt.id === worker.activePrompt.id) {
      const isAborted = evt.status === "aborted" || worker.activePrompt.aborted;
      const errMsg = evt.error || (evt.status === "error" ? "omp prompt error" : null);
      finishActivePrompt({
        code: isAborted ? 130 : errMsg ? 1 : 0,
        error: errMsg,
      });
      return;
    }

    if (worker.activePrompt) {
      worker.activePrompt.onEvent(evt);
    }
  };

  proc.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) handleLine(line);
  });

  proc.stderr.on("data", (chunk) => {
    worker.stderrText += chunk.toString("utf8");
    if (worker.stderrText.length > 8192) {
      worker.stderrText = worker.stderrText.slice(-4096);
    }
  });

  proc.on("error", (err) => {
    if (warmWorkers.get(sessionId) === worker) {
      warmWorkers.delete(sessionId);
    }
    if (worker.idleTimer) clearTimeout(worker.idleTimer);
    finishActivePrompt({ code: 1, error: err.message });
  });

  proc.on("close", (code) => {
    if (buffer.trim()) handleLine(buffer);
    if (warmWorkers.get(sessionId) === worker) {
      warmWorkers.delete(sessionId);
    }
    if (worker.idleTimer) clearTimeout(worker.idleTimer);
    if (worker.activePrompt && !worker.activePrompt.settled) {
      finishActivePrompt({
        code: code ?? 1,
        error: code !== 0 ? worker.stderrText.trim() || `omp exited with code ${code}` : null,
      });
    }
  });

  return worker;
}

export function abortRun(runId) {
  for (const worker of warmWorkers.values()) {
    if (worker.activePrompt && worker.activePrompt.runId === runId) {
      worker.activePrompt.aborted = true;
      try {
        worker.proc.stdin.write(
          JSON.stringify({ id: `abort_${runId}`, type: "abort" }) + "\n"
        );
      } catch {
        worker.proc.kill("SIGTERM");
      }
      // Fallback SIGTERM if RPC abort does not settle within 3s
      setTimeout(() => {
        if (worker.activePrompt && worker.activePrompt.runId === runId && !worker.activePrompt.settled) {
          try {
            worker.proc.kill("SIGTERM");
          } catch {
            // ignore
          }
        }
      }, 3000);
      return true;
    }
  }
  return false;
}

export function getWarmWorkerStats() {
  const now = Date.now();
  const workers = [];
  for (const w of warmWorkers.values()) {
    workers.push({
      sessionId: w.sessionId,
      ompSessionId: w.ompSessionId,
      busy: w.busy,
      ttlRemainingMs: w.idleExpiresAt ? Math.max(0, w.idleExpiresAt - now) : null,
    });
  }
  return {
    count: workers.length,
    idleTtlMs: WARM_IDLE_TTL_MS,
    workers,
  };
}

export function runOmpPrompt({
  runId,
  sessionId,
  prompt,
  images,
  model,
  thinking,
  ompSessionId,
  cwd,
  tools,
  rolePrompt,
  systemPrompt,
  onEvent,
  onDone,
}) {
  const key = sessionId || runId;
  const configKey = JSON.stringify({
    model: model || "",
    thinking: thinking || "auto",
    cwd: cwd || "",
    tools: tools || "",
    rolePrompt: rolePrompt || "",
    systemPrompt: systemPrompt || "",
  });

  let worker = warmWorkers.get(key);
  const canReuse =
    worker &&
    worker.proc &&
    !worker.proc.killed &&
    worker.proc.exitCode === null &&
    !worker.busy &&
    worker.configKey === configKey;

  if (!canReuse) {
    if (worker && !worker.busy) {
      terminateWarmWorker(key);
    }
    worker = spawnWarmWorker({
      sessionId: key,
      configKey,
      model,
      thinking,
      ompSessionId,
      cwd,
      tools,
      rolePrompt,
      systemPrompt,
    });
  }

  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
  }
  worker.idleExpiresAt = null;
  worker.busy = true;

  const promptId = `p_${crypto.randomUUID()}`;
  worker.activePrompt = {
    id: promptId,
    runId,
    aborted: false,
    settled: false,
    onEvent,
    onDone,
  };

  const sendPrompt = () => {
    if (!worker.activePrompt || worker.activePrompt.id !== promptId) return;
    if (worker.ompSessionId) {
      onEvent({ type: "session", id: worker.ompSessionId });
    }
    const payload = {
      id: promptId,
      type: "prompt",
      message: prompt,
    };
    if (Array.isArray(images) && images.length > 0) {
      payload.images = images;
    }
    try {
      worker.proc.stdin.write(JSON.stringify(payload) + "\n");
    } catch (err) {
      const active = worker.activePrompt;
      if (active && !active.settled) {
        active.settled = true;
        worker.activePrompt = null;
        worker.busy = false;
        onDone({ code: 1, error: err.message });
      }
    }
  };

  if (worker.ready) {
    sendPrompt();
  } else {
    worker.readyWaiters.push(sendPrompt);
  }

  return worker.proc;
}

export function runBtwPrompt({ prompt, model, contextText }) {
  return new Promise((resolve) => {
    const startMs = Date.now();
    const sysParts = [
      ASSISTANT_SYSTEM_CONTEXT,
      "This is a quick `/btw` side-question. Answer concisely and directly in 1-4 sentences without running tools.",
    ];
    if (contextText && contextText.trim()) {
      sysParts.push(`Recent session context:\n${contextText.trim()}`);
    }

    const args = [
      "--no-session",
      "-p",
      "--mode=json",
      "--no-tools",
      "--thinking",
      "off",
      "--append-system-prompt",
      sysParts.join("\n\n"),
      "--model",
      model && model.trim() ? model.trim() : DEFAULT_MODEL,
    ];
    args.push(prompt);

    const proc = spawn("omp", args, {
      cwd: os.homedir(),
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, HOME: os.homedir() },
    });

    let buffer = "";
    let stderrText = "";
    let answerText = "";
    let usedModel = model || DEFAULT_MODEL;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const evt = JSON.parse(trimmed);
        if (evt.type === "message_update" && evt.assistantMessageEvent?.type === "text_delta") {
          answerText += evt.assistantMessageEvent.delta || "";
        } else if (evt.type === "turn_end" && evt.message?.model) {
          usedModel = evt.message.model;
        }
      } catch {
        // ignore non-JSON lines
      }
    };

    proc.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    });

    proc.stderr.on("data", (chunk) => {
      stderrText += chunk.toString("utf8");
    });

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      resolve({ ok: false, error: "Side-query timed out" });
    }, 30000);

    proc.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (buffer.trim()) handleLine(buffer);
      const answer = answerText.trim();
      if (code !== 0 && !answer) {
        resolve({ ok: false, error: stderrText.trim() || `omp exited with code ${code}` });
        return;
      }
      resolve({
        ok: true,
        answer: answer || "(brak odpowiedzi)",
        model: usedModel,
        durationMs: Date.now() - startMs,
      });
    });
  });
}
