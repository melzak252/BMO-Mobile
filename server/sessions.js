import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const DATA_DIR = path.join(os.homedir(), ".jake-bot");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadSettings() {
  ensureDataDir();
  if (!fs.existsSync(SETTINGS_FILE)) return { projectModels: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    return {
      projectModels:
        parsed && typeof parsed.projectModels === "object" && parsed.projectModels
          ? parsed.projectModels
          : {},
    };
  } catch {
    return { projectModels: {} };
  }
}

export function saveProjectModel(cwd, model) {
  if (!cwd || !model) return;
  const settings = loadSettings();
  settings.projectModels[cwd] = model;
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf8");
  fs.renameSync(tmp, SETTINGS_FILE);
}

export function loadSessions() {
  ensureDataDir();
  if (!fs.existsSync(SESSIONS_FILE)) return [];
  try {
    const raw = fs.readFileSync(SESSIONS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSessions(sessions) {
  ensureDataDir();
  const tmp = `${SESSIONS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sessions, null, 2), "utf8");
  fs.renameSync(tmp, SESSIONS_FILE);
}

export function upsertSession(entry) {
  const sessions = loadSessions();
  const idx = sessions.findIndex((s) => s.id === entry.id);
  const now = Date.now();
  if (idx >= 0) {
    sessions[idx] = { ...sessions[idx], ...entry, updatedAt: now };
  } else {
    sessions.unshift({
      createdAt: now,
      updatedAt: now,
      messages: [],
      ...entry,
    });
  }
  saveSessions(sessions.slice(0, 100));
  return sessions.find((s) => s.id === entry.id);
}

export function appendSessionMessage(sessionId, msg) {
  const sessions = loadSessions();
  const idx = sessions.findIndex((s) => s.id === sessionId);
  if (idx < 0) return null;
  if (!Array.isArray(sessions[idx].messages)) {
    sessions[idx].messages = [];
  }
  sessions[idx].messages.push({ ...msg, ts: Date.now() });
  sessions[idx].updatedAt = Date.now();
  saveSessions(sessions);
  return sessions[idx];
}

export function getSession(sessionId) {
  return loadSessions().find((s) => s.id === sessionId) || null;
}

export function deleteSession(sessionId) {
  const sessions = loadSessions().filter((s) => s.id !== sessionId);
  saveSessions(sessions);
}

export const DEFAULT_MODELS = [
  { id: "openai-codex/gpt-6.1-terra", label: "GPT-6.1 Terra (Codex)" },
  { id: "openai-codex/gpt-6-luna", label: "GPT-6 Luna (Codex)" },
  { id: "openai-codex/gpt-6.2-sol", label: "GPT-6.2 Sol (Codex)" },
  { id: "openai-codex/gpt-5.6-luna", label: "GPT-5.6 Luna (Codex)" },
  { id: "openai-codex/gpt-5.4", label: "GPT-5.4 (Codex)" },
  { id: "openai-codex/gpt-5.3-codex", label: "GPT-5.3 Codex" },
  { id: "opus", label: "Claude Opus (fuzzy)" },
  { id: "sonnet", label: "Claude Sonnet (fuzzy)" },
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (fuzzy)" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (fuzzy)" },
];
