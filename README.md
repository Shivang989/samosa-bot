---
title: Samosa Bot
emoji: 🥟
colorFrom: yellow
colorTo: red
sdk: gradio
sdk_version: 5.23.3
app_file: app.py
pinned: false
---

# Samosa Bot — Multi-User Telegram Runtime & Unified Help Center

Modular TypeScript/Node.js Telegram Bot & Userbot platform with AES-256-GCM encryption, English (`en`) + Hindi (`hi`) Help Center, live health/smoke diagnostics, and background supervision for Termux/Android and Linux.

## Operational Commands

| Command | Purpose |
| :--- | :--- |
| `npm run typecheck` | Run strict TypeScript type check (`tsc --noEmit`). |
| `npm test` | Compile and run all unit and integration test suites. |
| `npm run build` | Compile TypeScript into `dist/`. |
| `npm run smoke` | Run health, database, and Help Center smoke checks. |
| `npm run smoke -- --require-running` | Probe an already-running instance on `127.0.0.1:${PORT}`. |
| `npm run smoke -- --offline` | Verify startup checklist, seeders, HTTP `/live`, and `/help` offline. |
| `npm run service:start` | Start background supervisor (`termux-wake-lock` + log rotation + watchdogs). |
| `npm run service:status` | Check supervisor/worker PIDs, RSS memory, restarts, and `/live` status. |
| `npm run service:logs` | View recent rotated logs (`supervisor.log`, `samosa.out.log`, `samosa.err.log`). |
| `npm run service:restart` | Gracefully restart the supervised background worker. |
| `npm run service:stop` | Stop the supervised worker and release `termux-wake-lock`. |
| `npm run service:recover-test` | Run `SIGKILL` crash-recovery drill and verify automatic respawn. |
| `./scripts/install-termux-boot.sh` | Install `~/.termux/boot/start-samosa.sh` for auto-start on Android boot. |
| `pm2 start ecosystem.config.cjs` | Alternative PM2 config (mutually exclusive with `npm run service:start`). |

## Environment Variables

- **Required:** `API_ID`, `API_HASH`, `BOT_TOKEN`, `ENCRYPTION_KEY` (16+ chars), `OWNER_IDS`, `MONGO_PRIMARY_URI` (`MONGODB_URI` / `MONGO_URI` aliases supported).
- **Optional Databases:** `MONGO_SECONDARY_URI`, `POSTGRES_PRIMARY_URL`, `POSTGRES_SECONDARY_URL`, `REDIS_CACHE_URL`, `REDIS_LIMIT_URL`, `REDIS_QUEUE_URL`, `REDIS_FLOW_URL`.
- **Runtime & Telegram:** `NODE_ENV` (`production`), `PORT` (`7860`), `LOG_LEVEL` (`info`), `TIMEZONE` (`Asia/Kolkata`), `USERBOT_PREFIXES` (`. #`), `STRING_SESSION`, `TG_2FA_PASSWORD`, `GEMINI_API_KEY`.
- **Termux & Supervisor:** `DNS_SERVERS` (`1.1.1.1,8.8.8.8,1.0.0.1,8.8.4.4`), `SMOKE_BASE_URL`, `SAMOSA_MAX_MEMORY_MB` (`380`), `SAMOSA_LOG_MAX_BYTES` (`5242880`), `SAMOSA_LOG_MAX_FILES` (`5`), `SAMOSA_DISABLE_WAKELOCK` (`0`).
