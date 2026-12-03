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
base_model: Qwen/Qwen3.5-4B
model_name: Second-1.1-4B
pipeline_tag: text-generation
---

# Second-1.1-4B: Performance-Tier Grounded Chess Explainer

**Second-1.1-4B** is the performance tier of Second based on `Qwen/Qwen3.5-4B`. Distilled from `Second-1.1-27B` and trained with SFT + 3-stream GDPO GRPO under 11 deterministic `Reward v3` checks.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **GGUF Weights (`llama.cpp` / Ollama / LM Studio):** [joebos/Second-1.1-4B-GGUF](https://huggingface.co/joebos/Second-1.1-4B-GGUF)
- **Source Code & Chrome Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `3.75%` (`12 / 320`)
- **Mean Reward:** `0.9418`
- **Verdict Accuracy:** `99.44%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.75 / 5.0`
- **Head-to-Head vs `Second-1.1-2B`:** `155W–88L–77T` (`60.49%` LC-WR, `80.0%` swap agreement)

---

## Fair Play & License

Second is designed strictly for post-game chess review and study. The official browser extension fails closed on live games and puzzles (`extension/src/lock.ts`).

Apache License 2.0.
