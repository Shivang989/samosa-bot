---
title: Samosa Bot
emoji: 🥟
colorFrom: yellow
colorTo: red
sdk: docker
app_port: 7860
pinned: false
---

# Samosa Bot (CPU-Only Container Runtime)

Modular, multi-user Telegram userbot and onboarding bot runtime built with TypeScript, GramJS, MongoDB, PostgreSQL, and `SpeedEngine`. Designed for free CPU-only container hosting (`sdk: docker`, port `7860`) with zero GPU or Gradio dependencies.

## Hugging Face Space Setup

1. In **Space Settings → Hardware**, select **CPU basic (2 vCPU · 16 GB RAM · Free)** — do **not** select ZeroGPU.
2. Ensure **Space SDK** is **Docker** (`app_port: 7860`).
3. Configure required **Secrets**: `API_ID`, `API_HASH`, `BOT_TOKEN`, `ENCRYPTION_KEY`, `OWNER_IDS`, `MONGO_PRIMARY_URI` (and optional `POSTGRES_PRIMARY_URI`, `GEMINI_API_KEY`).
