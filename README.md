# BMO-Mobile

**Personal AI Assistant & Remote Phone/Server Command Center** powered by [`omp`](https://github.com/can1357/oh-my-pi), **Tailscale**, and **Android ADB + Termux**.

BMO-Mobile turns a Linux host into a persistent, mobile-first AI command center with a BMO-themed web & Android WebView client that stays connected even when you lock your phone or switch apps.

---

## Features

- **Warm `omp` RPC Worker Pool**: Keeps `omp --mode=rpc` workers warm per session with a configurable idle TTL (default 30 minutes) for instant follow-up responses and automatic session resume.
- **Background Runs & Seamless Reconnect**: `POST /api/chat` starts a detached run and streams events over `GET /api/runs/:runId/stream` (with event replay on reconnect via `GET /api/runs/active`).
- **`/btw` Parallel Side-Queries**: Ask quick side questions (`POST /api/btw`) while a main task is still running, without interrupting or blocking the active run.
- **Image Attachments**: Attach images via file picker (`📎`) or clipboard paste (`Ctrl+V`) in the chat composer.
- **Editable Roles & System Prompts**: Create, edit, and switch between custom assistant roles (`GET/POST/DELETE /api/prompts`) plus per-request `cwd`, `tools`, and `systemPrompt` overrides.
- **Mode Switcher & Per-Project Persistence**: Quick `Small` / `Fast` / `Slow` mode pills, full model & thinking controls in **Options**, and per-session + per-project (`cwd`) model memory.
- **Phone Command Center (`Phone` tab + `jake-phone` CLI)**:
  - Live telemetry (Battery, Temperature, Screen state, Foreground App, RAM, `/sdcard` Storage, ADB & Termux SSH health)
  - Interactive ADB Screen Mirror with auto-refresh (`Off` / `2s` / `5s`), tap-to-click, swipe D-pad, text input, and hardware keys
  - Searchable App Manager (`launch` / `force-stop`)
  - Termux Quick Console (`ssh phone`)
- **Activity Monitor (`Activity` tab)**: Track all active and recent background runs with live status, duration, token/cost metrics, and Stop / Open Session controls.
- **Native Android APK (`android/`)**: Full-screen WebView wrapper with a Foreground Service that monitors `/api/runs/active` in the background and fires high-priority completion notifications.

---

## Architecture

```text
+-------------------+       Tailscale / LAN        +-------------------------+
|  Android APK /    |  <------------------------>  |  Linux Host (Node.js)   |
|  Mobile Browser   |    HTTP :8787 + SSE Stream   |  server/index.js        |
+-------------------+                              |  - Warm omp RPC pool    |
                                                   |  - runManager & prompts |
                                                   +------------+------------+
                                                                |
                                            ADB (:5555) + SSH (Termux)
                                                                |
                                                   +------------v------------+
                                                   |  Android Phone          |
                                                   |  - ADB over TCP/IP      |
                                                   |  - Termux sshd (:8022)  |
                                                   +-------------------------+
```

---

## Prerequisites

- **Linux Server**: Node.js >= 18, `omp` CLI installed and authenticated, `adb` (`android-tools-adb`), OpenSSH client, Tailscale.
- **Android Phone**: Termux (with `openssh` and `termux-api` optional), USB Debugging / Wireless ADB (`adb tcpip 5555`), Tailscale.
- **Android APK Build** (optional): JDK 17+, Android SDK (Platform 34, Build-Tools 34.0.0), Gradle 8.x.

---

## Installation & Configuration

### 1. Server Setup

```bash
git clone <your-repo-url> bmo-mobile
cd bmo-mobile
cp .env.example .env
# Edit .env with your Tailscale/LAN IPs and preferences
```

Start the server:

```bash
node server/index.js
```

Install the `jake-phone` CLI helper on your server:

```bash
chmod +x scripts/jake-phone
sudo ln -sf "$(pwd)/scripts/jake-phone" /usr/local/bin/jake-phone
```

For `systemd`, create a unit file pointing `EnvironmentFile` to your `.env` file and running `node /path/to/bmo-mobile/server/index.js`.

### 2. Phone Setup (ADB + Termux)

1. Enable **USB Debugging** on your Android device, connect via USB once, and enable TCP/IP mode:
   ```bash
   adb tcpip 5555
   ```
2. In **Termux**, start `sshd` (port `8022`) and add your server's SSH public key to `~/.ssh/authorized_keys`, then add a `Host phone` entry in `~/.ssh/config` on the server.

### 3. Android APK Setup

1. Create `android/local.properties`:
   ```properties
   sdk.dir=/path/to/android-sdk
   BMO_SERVER_URL=http://your-server-ip:8787
   ```
2. Build and install the debug APK:
   ```bash
   cd android
   gradle assembleDebug
   adb install -r app/build/outputs/apk/debug/app-debug.apk
   ```
