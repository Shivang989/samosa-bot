---
title: Samosa Bot
emoji: 🥟
colorFrom: yellow
colorTo: orange
sdk: docker
app_port: 7860
pinned: false
---

# Samosa Bot

Modular, multi-user Telegram userbot and onboarding bot runtime built with TypeScript, GramJS, MongoDB, PostgreSQL, and `SpeedEngine`.

## Hugging Face Space Configuration

1. Set the Space SDK to **Docker** (`app_port: 7860`).
2. Add the following repository **Secrets** in Space Settings:
   - `API_ID`
   - `API_HASH`
   - `BOT_TOKEN`
   - `ENCRYPTION_KEY` (minimum 16 characters; 64-char hex recommended)
   - `OWNER_IDS` (comma-separated Telegram numeric user IDs)
   - `MONGO_PRIMARY_URI`
   - `POSTGRES_PRIMARY_URI` (optional if running Mongo-only)
   - `GEMINI_API_KEY` (optional; enables `.assist` and agent tools)
3. The container exposes `/healthz` and `/readyz` on port `7860` as a non-root `node` user.
