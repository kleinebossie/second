---
license: apache-2.0
language:
- en
tags:
- chess
- qwen
- qwen3.5
- grpo
- dapo
- reinforcement-learning
- lichess
base_model: Qwen/Qwen3.5-0.8B
model_name: Second-1.1-0.8B
pipeline_tag: text-generation
---

# Second-1.1-0.8B: Fast / Weak-Device Grounded Chess Explainer

**Second-1.1-0.8B** is the fast, lightweight browser tier of Second based on `Qwen/Qwen3.5-0.8B`. It turns verified Stockfish and position facts into 2–4 plain-English sentences while fitting in a single `~508 MB` download.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Browser GGUF Weights (`wllama` WASM):** [joebos/Second-1.1-0.8B-GGUF](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF)
- **Source Code & Chrome Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `2.81%` (`9 / 320`)
- **Mean Reward:** `0.9519`
- **Verdict Accuracy:** `99.48%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.54 / 5.0` (`119W–122L–79T` / `49.53%` LC-WR vs `Second-1.1-2B`)

---

## Fair Play & License

Second is designed strictly for post-game chess review and study. The official browser extension fails closed on live games and puzzles (`extension/src/lock.ts`).

Apache License 2.0.
