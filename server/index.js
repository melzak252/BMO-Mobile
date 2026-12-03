import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import {
  loadSessions,
  getSession,
  deleteSession,
  loadSettings,
} from "./sessions.js";
import { getAvailableModels } from "./models.js";
import { loadRoles, getRole, getDefaultRole, upsertRole, deleteRole } from "./prompts.js";
import {
  startBackgroundRun,
  abortBackgroundRun,
  listActiveRuns,
  subscribeToRunStream,
} from "./runManager.js";
import { getWarmWorkerStats, runBtwPrompt } from "./ompRunner.js";
import {
  getSystemStatus,
  getPhoneTelemetry,
  listPhoneApps,
  capturePhoneScreen,
  runPhoneAction,
} from "./phoneBridge.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "..", "public");
const UPLOADS_DIR = path.join(os.homedir(), ".jake-bot", "uploads");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
};

const IMAGE_EXT_MAP = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 25 * 1024 * 1024) {
        reject(new Error("Body too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(reqPath, res) {
  const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

async function handleChat(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }

  const prompt = (body.prompt || "").trim();
  const rawImages = Array.isArray(body.images) ? body.images : [];
  if (!prompt && rawImages.length === 0) {
    return sendJson(res, 400, { error: "Prompt is required" });
  }
  if (rawImages.length > 5) {
    return sendJson(res, 400, { error: "Maximum 5 images per message" });
  }

  let cwd;
  if (body.cwd !== undefined && body.cwd !== null && String(body.cwd).trim() !== "") {
    cwd = String(body.cwd).trim();
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      return sendJson(res, 400, { error: `Working directory does not exist: ${cwd}` });
    }
  }

  const runId = crypto.randomUUID();
  const rpcImages = [];
  const attachments = [];

  if (rawImages.length > 0) {
    const runUploadDir = path.join(UPLOADS_DIR, runId);
    fs.mkdirSync(runUploadDir, { recursive: true });
    for (let i = 0; i < rawImages.length; i++) {
      const item = rawImages[i];
      const dataUrl = typeof item?.dataUrl === "string" ? item.dataUrl.trim() : "";
      const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
      if (!match) {
        return sendJson(res, 400, { error: `Invalid image dataUrl at index ${i}` });
      }
      const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
      const base64Data = match[2].replace(/\s+/g, "");
      const buf = Buffer.from(base64Data, "base64");
      if (buf.length > 5 * 1024 * 1024) {
        return sendJson(res, 400, { error: `Image ${i + 1} exceeds 5MB limit` });
      }
      const ext = IMAGE_EXT_MAP[mimeType] || ".png";
      const origName = typeof item?.name === "string" && item.name.trim()
        ? path.basename(item.name.trim()).replace(/[^a-zA-Z0-9._-]/g, "_")
        : `image_${i + 1}${ext}`;
      const fileName = origName.includes(".") ? origName : `${origName}${ext}`;
      const diskName = `${i + 1}_${fileName}`;
      fs.writeFileSync(path.join(runUploadDir, diskName), buf);

      rpcImages.push({ type: "image", data: base64Data, mimeType });
      attachments.push({
        name: fileName,
        mimeType,
        size: buf.length,
        url: `/api/uploads/${encodeURIComponent(runId)}/${encodeURIComponent(diskName)}`,
      });
    }
  }

  const tools =
    body.tools !== undefined && body.tools !== null && String(body.tools).trim() !== ""
      ? String(body.tools).trim()
      : undefined;

  const systemPrompt =
    body.systemPrompt !== undefined && body.systemPrompt !== null && String(body.systemPrompt).trim() !== ""
      ? String(body.systemPrompt).trim()
      : undefined;

  const role = body.roleId ? getRole(String(body.roleId).trim()) : getDefaultRole();
  const rolePrompt = role?.systemPrompt || undefined;

  const runInfo = startBackgroundRun({
    runId,
    prompt: prompt || "Opisz załączony obraz.",
    images: rpcImages,
    attachments,
    sessionId: body.sessionId,
    model: body.model,
    thinking: body.thinking,
    cwd,
    tools,
    roleId: role?.id,
    rolePrompt,
    systemPrompt,
  });

  return sendJson(res, 202, { ...runInfo, attachments });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  try {
    if (req.method === "GET" && pathname === "/api/models") {
      const catalog = await getAvailableModels();
      const settings = loadSettings();
      return sendJson(res, 200, { ...catalog, projectModels: settings.projectModels || {} });
    }

    if (req.method === "GET" && pathname === "/api/prompts") {
      return sendJson(res, 200, { roles: loadRoles() });
    }

    if (req.method === "POST" && pathname === "/api/prompts") {
      const body = await readJsonBody(req);
      const resData = upsertRole(body);
      return sendJson(res, resData.ok ? 200 : resData.status || 400, resData);
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/prompts/")) {
      const id = decodeURIComponent(pathname.slice("/api/prompts/".length));
      const resData = deleteRole(id);
      return sendJson(res, resData.ok ? 200 : resData.status || 400, resData);
    }

    if (req.method === "GET" && pathname === "/api/sessions") {
      const list = loadSessions().map(({ messages, ...meta }) => ({
        ...meta,
        messageCount: Array.isArray(messages) ? messages.length : 0,
      }));
      return sendJson(res, 200, { sessions: list });
    }

    if (req.method === "GET" && pathname.startsWith("/api/sessions/")) {
      const id = decodeURIComponent(pathname.slice("/api/sessions/".length));
      const session = getSession(id);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      return sendJson(res, 200, { session });
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/sessions/")) {
      const id = decodeURIComponent(pathname.slice("/api/sessions/".length));
      deleteSession(id);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && pathname === "/api/chat") {
      return await handleChat(req, res);
    }

    if (req.method === "POST" && pathname === "/api/btw") {
      const body = await readJsonBody(req);
      const prompt = (body.prompt || "").trim();
      if (!prompt) {
        return sendJson(res, 400, { error: "Prompt is required" });
      }
      const existing = body.sessionId ? getSession(body.sessionId) : null;
      const model = body.model || existing?.model || "openai-codex/gpt-6.1-terra";
      let contextText = "";
      if (existing && Array.isArray(existing.messages) && existing.messages.length > 0) {
        contextText = existing.messages
          .slice(-3)
          .map((m) => `${m.role}: ${String(m.text || "").slice(0, 300)}`)
          .join("\n");
      }
      const result = await runBtwPrompt({ prompt, model, contextText });
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (req.method === "GET" && pathname === "/api/runs/active") {
      const sessionId = url.searchParams.get("sessionId") || null;
      return sendJson(res, 200, { runs: listActiveRuns(sessionId) });
    }

    if (req.method === "GET" && pathname.startsWith("/api/runs/") && pathname.endsWith("/stream")) {
      const runId = decodeURIComponent(
        pathname.slice("/api/runs/".length, -"/stream".length)
      );
      if (!runId || runId.includes("/")) {
        return sendJson(res, 400, { error: "Invalid runId" });
      }
      const ok = subscribeToRunStream(runId, req, res);
      if (!ok) return sendJson(res, 404, { error: "Run not found" });
      return;
    }

    if (req.method === "POST" && pathname === "/api/chat/abort") {
      const body = await readJsonBody(req);
      const aborted = abortBackgroundRun(body.runId);
      return sendJson(res, 200, { aborted });
    }

    if (req.method === "GET" && pathname === "/api/status") {
      const status = await getSystemStatus();
      return sendJson(res, 200, { ...status, omp: getWarmWorkerStats() });
    }

    if (req.method === "GET" && pathname.startsWith("/api/uploads/")) {
      const parts = pathname.slice("/api/uploads/".length).split("/").map(decodeURIComponent);
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return sendJson(res, 404, { error: "Upload not found" });
      }
      const filePath = path.resolve(UPLOADS_DIR, parts[0], parts[1]);
      if (!filePath.startsWith(UPLOADS_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        return sendJson(res, 404, { error: "Upload not found" });
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": "public, max-age=86400",
      });
      return fs.createReadStream(filePath).pipe(res);
    }

    if (req.method === "GET" && pathname === "/api/phone/telemetry") {
      const telemetry = await getPhoneTelemetry();
      return sendJson(res, 200, telemetry);
    }

    if (req.method === "GET" && pathname === "/api/phone/apps") {
      const q = url.searchParams.get("q") || "";
      const result = await listPhoneApps(q);
      return sendJson(res, result.ok ? 200 : 502, result);
    }

    if (req.method === "GET" && pathname === "/api/phone/screen.png") {
      const cap = await capturePhoneScreen();
      if (!cap.ok) {
        return sendJson(res, 502, { error: cap.error });
      }
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Cache-Control": "no-store",
      });
      return res.end(cap.buffer);
    }

    if (req.method === "POST" && pathname === "/api/phone/action") {
      const body = await readJsonBody(req);
      const result = await runPhoneAction(body.action, body);
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (req.method === "GET") {
      return serveStatic(pathname, res);
    }

    res.writeHead(405);
    res.end("Method Not Allowed");
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Internal Server Error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Jake-Bot listening on http://${HOST}:${PORT}`);
});
