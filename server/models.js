import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DEFAULT_MODELS } from "./sessions.js";

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 30_000;
let cachedCatalog = null;
let cacheExpiresAt = 0;

export const MODEL_PRESETS = [
  { key: "small", label: "Small", sublabel: "Luna 6", model: "openai-codex/gpt-6-luna" },
  { key: "fast", label: "Fast", sublabel: "6.1 Terra", model: "openai-codex/gpt-6.1-terra", isDefault: true },
  { key: "slow", label: "Slow", sublabel: "6.2 Sol", model: "openai-codex/gpt-6.2-sol" },
];

const PREFERRED_ORDER = [
  "openai-codex/gpt-6.1-terra",
  "openai-codex/gpt-6-luna",
  "openai-codex/gpt-6.2-sol",
];

const ENV_PROVIDER_MAP = [
  ["ANTHROPIC_API_KEY", "anthropic"],
  ["ANTHROPIC_OAUTH_TOKEN", "anthropic"],
  ["OPENAI_API_KEY", "openai"],
  ["GEMINI_API_KEY", "google"],
  ["DEEPSEEK_API_KEY", "deepseek"],
  ["GROQ_API_KEY", "groq"],
  ["XAI_API_KEY", "xai"],
  ["MISTRAL_API_KEY", "mistral"],
  ["OPENROUTER_API_KEY", "openrouter"],
];

const PYTHON_QUERY = `
import json, os, sqlite3

agent_db = os.path.expanduser("~/.omp/agent/agent.db")
models_db = os.path.expanduser("~/.omp/agent/models.db")

providers = []
seen_providers = set()

if os.path.exists(agent_db):
    con = sqlite3.connect(f"file:{agent_db}?mode=ro", uri=True)
    for prov, cred_type in con.execute(
        "SELECT provider, credential_type FROM auth_credentials WHERE disabled_cause IS NULL"
    ).fetchall():
        if prov and prov not in seen_providers:
            seen_providers.add(prov)
            providers.append({"id": prov, "credentialType": cred_type or "auth"})
    con.close()

env_providers = json.loads(os.environ.get("JAKEBOT_ENV_PROVIDERS", "[]"))
for prov in env_providers:
    if prov not in seen_providers:
        seen_providers.add(prov)
        providers.append({"id": prov, "credentialType": "env"})

models = []
if os.path.exists(models_db) and providers:
    con_m = sqlite3.connect(f"file:{models_db}?mode=ro", uri=True)
    for p in providers:
        pid = p["id"]
        row = con_m.execute(
            "SELECT models FROM model_cache WHERE provider_id = ? OR provider_id LIKE ? ORDER BY updated_at DESC LIMIT 1",
            (pid, pid + ":%"),
        ).fetchone()
        count = 0
        if row and row[0]:
            try:
                parsed = json.loads(row[0])
                for m in parsed:
                    mid = m.get("id")
                    if not mid:
                        continue
                    count += 1
                    models.append({
                        "id": f"{pid}/{mid}",
                        "label": f"{m.get('name') or mid} ({pid})",
                        "provider": pid,
                        "reasoning": bool(m.get("reasoning")),
                        "contextWindow": m.get("contextWindow"),
                        "authenticated": True,
                    })
            except Exception:
                pass
        p["modelCount"] = count
    con_m.close()

print(json.dumps({"providers": providers, "models": models}))
`;

export async function getAvailableModels() {
  const now = Date.now();
  if (cachedCatalog && now < cacheExpiresAt) {
    return cachedCatalog;
  }

  const envProviders = ENV_PROVIDER_MAP
    .filter(([envVar]) => Boolean(process.env[envVar]))
    .map(([, prov]) => prov);

  const agentDb = path.join(os.homedir(), ".omp", "agent", "agent.db");
  const modelsDb = path.join(os.homedir(), ".omp", "agent", "models.db");

  let providers = [];
  let discoveredModels = [];

  if (fs.existsSync(agentDb) || fs.existsSync(modelsDb) || envProviders.length > 0) {
    try {
      const { stdout } = await execFileAsync("python3", ["-c", PYTHON_QUERY], {
        timeout: 3000,
        env: {
          ...process.env,
          JAKEBOT_ENV_PROVIDERS: JSON.stringify(envProviders),
        },
      });
      const parsed = JSON.parse(stdout || "{}");
      if (Array.isArray(parsed.providers)) providers = parsed.providers;
      if (Array.isArray(parsed.models)) discoveredModels = parsed.models;
    } catch {
      // Fall back to curated defaults below
    }
  }

  const seenIds = new Set(discoveredModels.map((m) => m.id));
  const mergedModels = [...discoveredModels];
  for (const fallback of DEFAULT_MODELS) {
    if (!seenIds.has(fallback.id)) {
      seenIds.add(fallback.id);
      mergedModels.push({ ...fallback, authenticated: false });
    }
  }

  mergedModels.sort((a, b) => {
    const ia = PREFERRED_ORDER.indexOf(a.id);
    const ib = PREFERRED_ORDER.indexOf(b.id);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return 0;
  });

  cachedCatalog = { providers, presets: MODEL_PRESETS, models: mergedModels };
  cacheExpiresAt = now + CACHE_TTL_MS;
  return cachedCatalog;
}
