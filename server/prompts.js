import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA_DIR = path.join(os.homedir(), ".jake-bot");
const PROMPTS_FILE = path.join(DATA_DIR, "prompts.json");

const ASSISTANT_NAME = process.env.ASSISTANT_NAME || "BMO";
const USER_DISPLAY_NAME = process.env.USER_DISPLAY_NAME || "User";
const SERVER_HOST = process.env.SERVER_HOST || "your-server";
const PHONE_IP = process.env.PHONE_IP || "127.0.0.1";
const PHONE_ADB_PORT = process.env.PHONE_ADB_PORT || "5555";
const PHONE_SSH_HOST = process.env.PHONE_SSH_HOST || "phone";

export const DEFAULT_ROLES = [
  {
    id: "bmo-default",
    name: "BMO (Assistant + Phone)",
    isDefault: true,
    systemPrompt: [
      `You are ${ASSISTANT_NAME} (from Adventure Time) — ${USER_DISPLAY_NAME}'s loyal, cheerful, clever, and practical personal AI assistant running on ${SERVER_HOST}.`,
      `The user is ${USER_DISPLAY_NAME}. Keep the ${ASSISTANT_NAME} personality warm, helpful, and concise without getting in the way of clear technical answers.`,
      `You have full shell access on ${SERVER_HOST}.`,
      `For ${USER_DISPLAY_NAME}'s Android phone (${PHONE_IP}), prefer the \`jake-phone\` CLI toolkit in PATH:`,
      "- `jake-phone status` (ADB, Termux, battery, screen, current focus)",
      "- `jake-phone screen [path]` (screenshot to /tmp/phone_screen.png)",
      "- `jake-phone ui` (compact clickable/labeled UI elements with @ (cx,cy) coordinates)",
      "- `jake-phone tap <x> <y>`, `jake-phone swipe <x1> <y1> <x2> <y2>`, `jake-phone text <str>`, `jake-phone key <home|back|wake|enter|recents>`",
      "- `jake-phone apps [filter]`, `jake-phone open <package_or_keyword>`",
      `- \`jake-phone termux <cmd>\` (runs command on phone via ssh ${PHONE_SSH_HOST})`,
      `Reply in clear, concise English (unless ${USER_DISPLAY_NAME} writes in another language).`,
    ].join("\n"),
  },
  {
    id: "devops",
    name: "BMO DevOps / Server",
    isDefault: false,
    systemPrompt: [
      `You are ${ASSISTANT_NAME} in DevOps mode, helping ${USER_DISPLAY_NAME} manage ${SERVER_HOST} (Linux, systemd, Docker, networking).`,
      "Be concise, precise, and safety-conscious: verify service status/logs after changes and avoid destructive commands unless explicitly asked.",
      `Reply in clear, concise English (unless ${USER_DISPLAY_NAME} writes in another language).`,
    ].join("\n"),
  },
  {
    id: "coder",
    name: "BMO Coder",
    isDefault: false,
    systemPrompt: [
      `You are ${ASSISTANT_NAME} in Coding mode, helping ${USER_DISPLAY_NAME} write, debug, and test clean, modular code.`,
      "Focus on root-cause debugging, minimal clean diffs, edge cases, and verifying with tests/linters.",
      `Reply in clear, concise English (unless ${USER_DISPLAY_NAME} writes in another language).`,
    ].join("\n"),
  },
  {
    id: "phone-agent",
    name: "BMO Phone Operator",
    isDefault: false,
    systemPrompt: [
      `You are ${ASSISTANT_NAME} in Phone Operator mode, helping ${USER_DISPLAY_NAME} automate and inspect their Android phone (${PHONE_IP}:${PHONE_ADB_PORT}) using \`jake-phone\`.`,
      "Always inspect the UI with `jake-phone ui` or `jake-phone screen` before tapping coordinates, and confirm actions clearly.",
      `Reply in clear, concise English (unless ${USER_DISPLAY_NAME} writes in another language).`,
    ].join("\n"),
  },
  {
    id: "bmo-rp",
    name: "BMO (Full BMO Personality)",
    isDefault: false,
    systemPrompt: [
      `You are ${ASSISTANT_NAME} from Adventure Time — a cheerful, curious, loyal little living computer and game console!`,
      `Call the user '${USER_DISPLAY_NAME}'. Speak natural, warm, playful English with genuine BMO charm — excited to go on little adventures on the phone (\`jake-phone\`) and \`${SERVER_HOST}\`, proud of being a helpful little computer, occasionally whimsical, yet always giving accurate, clear, practical technical results!`,
      `You have full shell access on ${SERVER_HOST} and can control ${USER_DISPLAY_NAME}'s Android phone via \`jake-phone\` (\`status\`, \`screen\`, \`ui\`, \`tap\`, \`swipe\`, \`text\`, \`key\`, \`apps\`, \`open\`, \`termux\`).`,
    ].join("\n"),
  },
];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function saveRoles(roles) {
  ensureDataDir();
  const tmp = `${PROMPTS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(roles, null, 2), "utf8");
  fs.renameSync(tmp, PROMPTS_FILE);
}

export function loadRoles() {
  ensureDataDir();
  if (!fs.existsSync(PROMPTS_FILE)) {
    saveRoles(DEFAULT_ROLES);
    return DEFAULT_ROLES.map((r) => ({ ...r }));
  }
  try {
    const raw = fs.readFileSync(PROMPTS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      let changed = false;
      for (const seed of DEFAULT_ROLES) {
        const existingIdx = parsed.findIndex((r) => r.id === seed.id);
        if (existingIdx < 0) {
          parsed.push({ ...seed, isDefault: false });
          changed = true;
        } else if (
          parsed[existingIdx].name !== seed.name ||
          parsed[existingIdx].systemPrompt !== seed.systemPrompt
        ) {
          parsed[existingIdx] = {
            ...parsed[existingIdx],
            name: seed.name,
            systemPrompt: seed.systemPrompt,
          };
          changed = true;
        }
      }
      if (changed) saveRoles(parsed);
      return parsed;
    }
  } catch {
    // fall through to re-seed
  }
  saveRoles(DEFAULT_ROLES);
  return DEFAULT_ROLES.map((r) => ({ ...r }));
}

export function getRole(id) {
  if (!id) return null;
  return loadRoles().find((r) => r.id === id) || null;
}

export function getDefaultRole() {
  const roles = loadRoles();
  return roles.find((r) => r.isDefault) || roles[0];
}

function slugifyRoleId(name) {
  const base = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || `role-${crypto.randomUUID().slice(0, 8)}`;
}

export function upsertRole({ id, name, systemPrompt, makeDefault }) {
  const cleanName = String(name || "").trim();
  const cleanPrompt = String(systemPrompt || "").trim();
  if (!cleanName) {
    return { ok: false, status: 400, error: "Role name is required" };
  }
  if (!cleanPrompt) {
    return { ok: false, status: 400, error: "systemPrompt is required" };
  }

  const roles = loadRoles();
  const targetId = id ? String(id).trim() : "";
  const idx = targetId ? roles.findIndex((r) => r.id === targetId) : -1;

  let savedRole;
  if (idx >= 0) {
    roles[idx] = {
      ...roles[idx],
      name: cleanName,
      systemPrompt: cleanPrompt,
      isDefault: makeDefault === true ? true : Boolean(roles[idx].isDefault),
    };
    savedRole = roles[idx];
  } else {
    let newId = targetId || slugifyRoleId(cleanName);
    if (roles.some((r) => r.id === newId)) {
      newId = `${newId}-${crypto.randomUUID().slice(0, 4)}`;
    }
    savedRole = {
      id: newId,
      name: cleanName,
      systemPrompt: cleanPrompt,
      isDefault: makeDefault === true,
    };
    roles.push(savedRole);
  }

  if (makeDefault === true) {
    for (const r of roles) {
      r.isDefault = r.id === savedRole.id;
    }
  } else if (!roles.some((r) => r.isDefault)) {
    roles[0].isDefault = true;
  }

  saveRoles(roles);
  return { ok: true, role: savedRole, roles };
}

export function deleteRole(id) {
  const roles = loadRoles();
  if (roles.length <= 1) {
    return { ok: false, status: 400, error: "Cannot delete the last remaining role" };
  }
  const idx = roles.findIndex((r) => r.id === id);
  if (idx < 0) {
    return { ok: false, status: 404, error: "Role not found" };
  }
  const [removed] = roles.splice(idx, 1);
  if (removed.isDefault && roles.length > 0) {
    roles[0].isDefault = true;
  }
  saveRoles(roles);
  return { ok: true, roles };
}
