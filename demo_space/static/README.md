---
title: Second - Local Chess Move Explainer
emoji: ♟️
colorFrom: gray
colorTo: yellow
sdk: static
app_file: index.html
pinned: false
license: apache-2.0
short_description: Local Stockfish + Second-1.3-0.8B chess explainer in WASM
models:
  - joebos/Second-1.3-0.8B-GGUF
  - joebos/Second-1.2-2B-GGUF
  - joebos/Second-1.2-0.8B-GGUF
  - joebos/Second-1.2-2B
  - joebos/Second-1.2-0.8B
  - joebos/Second-1.1-2B-GGUF
  - joebos/Second-1.1-0.8B-GGUF
  - joebos/Second-1.1-4B-GGUF
  - joebos/Second-1.1-2B
  - joebos/Second-1.1-0.8B
  - joebos/Second-1.1-4B
  - joebos/Second-1.1-27B
  - joebos/Second-1.0-2B-GGUF
  - joebos/Second-1.0-2B
  - mradermacher/Second-1.1-4B-GGUF
  - mradermacher/Second-1.1-2B-GGUF
  - mradermacher/Second-1.1-0.8B-GGUF
  - mradermacher/Second-1.0-2B-GGUF
tags:
  - chess
  - lichess
  - stockfish
  - wllama
  - webassembly
  - gguf
  - local-llm
  - qwen3.5
  - grpo
---

# Second Demo

Saved `Second-1.2-2B` examples plus explanations for any PGN or FEN in the browser. Stockfish and code find the reason, and `Second-1.3-0.8B` (`wllama`, optional) puts it into natural words, with shareable `#preset=` and `#fen=&move=` links. No telemetry. Explanations come from a small AI model and can get details wrong.

- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Source Code & Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)
- **Models:** [Second-1.3-0.8B-GGUF](https://huggingface.co/joebos/Second-1.3-0.8B-GGUF) (Extension and demo) · [Second-1.1-4B-GGUF](https://huggingface.co/joebos/Second-1.1-4B-GGUF) (Desktop)
