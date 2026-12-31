---
title: Second — Chess Move Explainer
emoji: ♟️
colorFrom: gray
colorTo: yellow
sdk: gradio
sdk_version: 5.16.0
app_file: app.py
pinned: false
license: apache-2.0
short_description: Explain any chess move or position with a small local AI model
---

# Second Demo Space

> **Live Public Space (`joebos/second-chess-demo`):** The live Hugging Face Space uses [`demo_space/static/`](static/README.md) (`sdk: static`), running `wllama` + Stockfish completely client-side in the user's browser with zero Python backend.
>
> This root [`app.py`](app.py) Gradio application is strictly for optional **local Gradio self-hosting** (or dedicated CPU Space deployments).

This Gradio app runs **Second** (`Q4_K_M` GGUF) on CPU with Stockfish.
Paste a PGN or FEN, pick a move, and read a coaching explanation.

## Deploy Gradio App Locally or to a Dedicated Space

1. Create a new Gradio Space on Hugging Face (or run `python -m demo_space.app` locally).
2. Run `python -m demo_space.prepare_hf_space` from the repository root.
3. Upload the staged folder `demo_space/dist/` to your Space repository.
