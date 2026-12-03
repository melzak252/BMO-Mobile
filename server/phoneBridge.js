import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PHONE_IP = process.env.PHONE_IP || "127.0.0.1";
const PHONE_ADB_PORT = process.env.PHONE_ADB_PORT || "5555";
const PHONE_ADB_TARGET = process.env.PHONE_ADB_TARGET || `${PHONE_IP}:${PHONE_ADB_PORT}`;
const PHONE_SSH_HOST = process.env.PHONE_SSH_HOST || "phone";

const KEY_MAP = {
  home: "KEYCODE_HOME",
  back: "KEYCODE_BACK",
  wake: "KEYCODE_WAKEUP",
  power: "KEYCODE_POWER",
  recents: "KEYCODE_APP_SWITCH",
  vol_up: "KEYCODE_VOLUME_UP",
  vol_down: "KEYCODE_VOLUME_DOWN",
  enter: "KEYCODE_ENTER",
};

const BATTERY_STATUS_MAP = {
  "2": "charging",
  "3": "discharging",
  "4": "not_charging",
  "5": "full",
};

function isValidPackageName(pkg) {
  return typeof pkg === "string" && /^[a-zA-Z0-9._-]+$/.test(pkg);
}

async function runCmd(cmd, args, options = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: options.timeout ?? 8000,
      encoding: options.encoding ?? "utf8",
      maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    return {
      ok: false,
      stdout: err.stdout ? err.stdout.toString() : "",
      stderr: err.stderr ? err.stderr.toString() : err.message,
    };
  }
}

export async function ensureAdbConnected() {
  const res = await runCmd("adb", ["connect", PHONE_ADB_TARGET], { timeout: 5000 });
  return res.ok && /connected to|already connected/i.test(res.stdout);
}

export async function getSystemStatus() {
  const [uptimeRes, tsRes, adbRes] = await Promise.all([
    runCmd("uptime", ["-p"]),
    runCmd("tailscale", ["status", "--json"], { timeout: 4000 }),
    ensureAdbConnected(),
  ]);

  let peers = [];
  if (tsRes.ok) {
    try {
      const parsed = JSON.parse(tsRes.stdout);
      const self = parsed.Self;
      if (self) {
        peers.push({
          name: self.HostName,
          ip: self.TailscaleIPs?.[0] || "",
          os: self.OS,
          online: true,
          self: true,
        });
      }
      for (const peer of Object.values(parsed.Peer || {})) {
        peers.push({
          name: peer.HostName,
          ip: peer.TailscaleIPs?.[0] || "",
          os: peer.OS,
          online: Boolean(peer.Online),
          self: false,
        });
      }
    } catch {
      // ignore parse errors
    }
  }

  return {
    server: {
      uptime: uptimeRes.ok ? uptimeRes.stdout.trim() : "unknown",
    },
    phone: {
      adbTarget: PHONE_ADB_TARGET,
      adbConnected: adbRes,
    },
    tailscale: peers,
  };
}

export async function getPhoneTelemetry() {
  const [adbConnected, termuxRes] = await Promise.all([
    ensureAdbConnected(),
    runCmd("ssh", ["-o", "ConnectTimeout=2", "-o", "BatchMode=yes", PHONE_SSH_HOST, "true"], {
      timeout: 4000,
    }),
  ]);

  const telemetry = {
    adbConnected,
    termuxConnected: termuxRes.ok,
    adbTarget: PHONE_ADB_TARGET,
    battery: { level: null, status: null, temp: null },
    screen: "unknown",
    foregroundApp: null,
    memory: null,
    storage: null,
    timestamp: Date.now(),
  };

  if (!adbConnected) {
    return telemetry;
  }

  const shellScript = [
    "echo '---BAT---'; dumpsys battery | grep -E 'level:|status:|temperature:'",
    "echo '---PWR---'; dumpsys power | grep -E 'mWakefulness=|Display Power:'",
    "echo '---WIN---'; dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp' | head -n 4",
    "echo '---MEM---'; grep -E 'MemTotal:|MemAvailable:' /proc/meminfo",
    "echo '---DF---'; df -k /sdcard | tail -n 1",
  ].join("; ");

  const res = await runCmd("adb", ["-s", PHONE_ADB_TARGET, "shell", shellScript], {
    timeout: 8000,
  });

  if (!res.ok) return telemetry;

  const out = res.stdout || "";
  const section = (name) => {
    const re = new RegExp(`---${name}---\\r?\\n([\\s\\S]*?)(?=---[A-Z]+---|$)`);
    return out.match(re)?.[1] || "";
  };

  const batSec = section("BAT");
  const lvl = batSec.match(/level:\s*(\d+)/)?.[1];
  const st = batSec.match(/status:\s*(\d+)/)?.[1];
  const tmp = batSec.match(/temperature:\s*(\d+)/)?.[1];
  telemetry.battery = {
    level: lvl !== undefined ? Number(lvl) : null,
    status: st ? BATTERY_STATUS_MAP[st] || st : null,
    temp: tmp !== undefined ? Number((Number(tmp) / 10).toFixed(1)) : null,
  };

  const pwrSec = section("PWR");
  if (/mWakefulness=Awake|Display Power:\s*state=ON/i.test(pwrSec)) {
    telemetry.screen = "awake";
  } else if (/mWakefulness=Asleep|mWakefulness=Dozing|Display Power:\s*state=OFF/i.test(pwrSec)) {
    telemetry.screen = "asleep";
  }

  const winSec = section("WIN");
  const focusMatch = winSec.match(/([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//);
  if (focusMatch) {
    telemetry.foregroundApp = focusMatch[1];
  }

  const memSec = section("MEM");
  const memTotalKb = Number(memSec.match(/MemTotal:\s*(\d+)/)?.[1] || 0);
  const memAvailKb = Number(memSec.match(/MemAvailable:\s*(\d+)/)?.[1] || 0);
  if (memTotalKb > 0) {
    const totalMb = Math.round(memTotalKb / 1024);
    const availableMb = Math.round(memAvailKb / 1024);
    const usedMb = Math.max(0, totalMb - availableMb);
    telemetry.memory = {
      totalMb,
      availableMb,
      usedMb,
      usedPercent: Math.round((usedMb / totalMb) * 100),
    };
  }

  const dfSec = section("DF").trim();
  const dfParts = dfSec.split(/\s+/);
  if (dfParts.length >= 5) {
    const totalKb = Number(dfParts[1]);
    const usedKb = Number(dfParts[2]);
    const availKb = Number(dfParts[3]);
    const pct = parseInt(dfParts[4], 10);
    if (Number.isFinite(totalKb) && totalKb > 0) {
      telemetry.storage = {
        totalGb: Number((totalKb / (1024 * 1024)).toFixed(1)),
        usedGb: Number((usedKb / (1024 * 1024)).toFixed(1)),
        availableGb: Number((availKb / (1024 * 1024)).toFixed(1)),
        usedPercent: Number.isFinite(pct) ? pct : Math.round((usedKb / totalKb) * 100),
      };
    }
  }

  return telemetry;
}

export async function listPhoneApps(query = "") {
  const connected = await ensureAdbConnected();
  if (!connected) {
    return { ok: false, error: "Phone ADB not reachable on " + PHONE_ADB_TARGET, apps: [] };
  }
  const res = await runCmd("adb", ["-s", PHONE_ADB_TARGET, "shell", "pm", "list", "packages", "-3"], {
    timeout: 8000,
  });
  if (!res.ok) {
    return { ok: false, error: res.stderr || "Failed to list packages", apps: [] };
  }
  const q = String(query || "").trim().toLowerCase();
  const apps = (res.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^package:/, "").trim())
    .filter((pkg) => pkg && (!q || pkg.toLowerCase().includes(q)))
    .sort((a, b) => a.localeCompare(b));
  return { ok: true, apps };
}

export async function capturePhoneScreen() {
  const connected = await ensureAdbConnected();
  if (!connected) {
    return { ok: false, error: "Phone ADB not reachable on " + PHONE_ADB_TARGET };
  }
  const res = await runCmd(
    "adb",
    ["-s", PHONE_ADB_TARGET, "exec-out", "screencap", "-p"],
    { encoding: "buffer", timeout: 8000 }
  );
  if (!res.ok || !res.stdout?.length) {
    return { ok: false, error: res.stderr || "Failed to capture screen" };
  }
  return { ok: true, buffer: res.stdout };
}

export async function runPhoneAction(action, params = {}) {
  if (action === "termux") {
    const command = typeof params.command === "string" ? params.command.trim() : "";
    if (!command) {
      return { ok: false, stdout: "", stderr: "Command is required" };
    }
    const res = await runCmd("ssh", ["-o", "ConnectTimeout=5", PHONE_SSH_HOST, command], {
      timeout: 15000,
    });
    return { ok: res.ok, stdout: res.stdout, stderr: res.stderr };
  }

  const connected = await ensureAdbConnected();
  if (!connected) {
    return { ok: false, error: "Phone ADB not reachable on " + PHONE_ADB_TARGET };
  }

  if (KEY_MAP[action]) {
    return runCmd("adb", ["-s", PHONE_ADB_TARGET, "shell", "input", "keyevent", KEY_MAP[action]]);
  }

  if (action === "key") {
    const keyName = String(params.key || "").toLowerCase();
    const keycode = KEY_MAP[keyName];
    if (!keycode) {
      return { ok: false, error: `Unknown key: ${params.key}` };
    }
    return runCmd("adb", ["-s", PHONE_ADB_TARGET, "shell", "input", "keyevent", keycode]);
  }

  if (action === "tap" && Number.isFinite(Number(params.x)) && Number.isFinite(Number(params.y))) {
    return runCmd("adb", [
      "-s",
      PHONE_ADB_TARGET,
      "shell",
      "input",
      "tap",
      String(Math.round(Number(params.x))),
      String(Math.round(Number(params.y))),
    ]);
  }

  if (
    action === "swipe" &&
    Number.isFinite(Number(params.x1)) &&
    Number.isFinite(Number(params.y1)) &&
    Number.isFinite(Number(params.x2)) &&
    Number.isFinite(Number(params.y2))
  ) {
    const args = [
      "-s",
      PHONE_ADB_TARGET,
      "shell",
      "input",
      "swipe",
      String(Math.round(Number(params.x1))),
      String(Math.round(Number(params.y1))),
      String(Math.round(Number(params.x2))),
      String(Math.round(Number(params.y2))),
    ];
    if (params.durationMs !== undefined && Number.isFinite(Number(params.durationMs))) {
      args.push(String(Math.max(50, Math.round(Number(params.durationMs)))));
    }
    return runCmd("adb", args);
  }

  if (action === "text") {
    const raw = typeof params.text === "string" ? params.text : "";
    if (!raw) return { ok: false, error: "Text is required" };
    const escaped = raw
      .replace(/\\/g, "\\\\")
      .replace(/ /g, "%s")
      .replace(/(["'()&|;<>*?$!`])/g, "\\$1");
    return runCmd("adb", ["-s", PHONE_ADB_TARGET, "shell", "input", "text", escaped]);
  }

  if (action === "launch") {
    if (!isValidPackageName(params.package)) {
      return { ok: false, error: "Invalid package name" };
    }
    return runCmd("adb", [
      "-s",
      PHONE_ADB_TARGET,
      "shell",
      "monkey",
      "-p",
      params.package,
      "-c",
      "android.intent.category.LAUNCHER",
      "1",
    ]);
  }

  if (action === "stop") {
    if (!isValidPackageName(params.package)) {
      return { ok: false, error: "Invalid package name" };
    }
    return runCmd("adb", ["-s", PHONE_ADB_TARGET, "shell", "am", "force-stop", params.package]);
  }

  return { ok: false, error: `Unknown action: ${action}` };
}
