---
title: Samosa Bot
emoji: 🥟
colorFrom: yellow
colorTo: red
sdk: gradio
app_file: app.py
pinned: false
---

# Samosa Bot — Gradio Control Center & Multi-User Telegram Runtime

Modular TypeScript/Node.js Telegram userbot and onboarding bot supervised by a structured Gradio Control Center (`app.py` on port `7860`, internal Node health server on `127.0.0.1:7861`).

## Features
- **ZeroGPU & CPU-Basic Compatible:** Runs under Hugging Face `sdk: gradio` without configuration errors.
- **Live Controls:** Start, restart, stop, and auto-recover the Node.js runtime from the Space UI.
- **Redacted Live Logs & Build Runner:** Filter runtime console logs and run `typecheck`, `build`, or unit tests directly from the panel.
