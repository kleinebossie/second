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
base_model: Qwen/Qwen3.5-2B
model_name: Second-1.1-2B
pipeline_tag: text-generation
---

# Second-1.1-2B: Grounded Chess Explanation Model (Browser Default)

**Second** is an open-source, zero-telemetry post-game chess explainer based on `Qwen/Qwen3.5-2B`. It converts deterministic Stockfish and position facts into 2–4 plain-English sentences.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Browser GGUF Weights (`wllama` WASM):** [joebos/Second-1.1-2B-GGUF](https://huggingface.co/joebos/Second-1.1-2B-GGUF)
- **Source Code & Chrome Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

Evaluated on `eval/testset-1.1.jsonl` with 11 deterministic checks (`Reward v3`) and the debiased `gemini-3.8-flash` judge:

| Metric | `Second-1.1-0.8B` (Fast) | `Second-1.1-2B` (Default) | `Second-1.1-4B` (Performance) |
|---|---|---|---|
| **Hard-Fail Rate (`Reward v3`)** | 2.81% (9/320) | **2.81% (9/320)** | 3.75% (12/320) |
| **Mean Reward** | 0.9519 | **0.9530** | 0.9418 |
| **Verdict Accuracy** | 99.48% | **100.0%** | 99.44% |
| **Length in Target Band** | 100.0% | **100.0%** | 100.0% |
| **Debiased Rubric (`gemini-3.8-flash`)** | 3.54 / 5.0 | **3.60 / 5.0** | 3.75 / 5.0 |

---

## Training Pipeline (`v1.1`)

1. **Teacher & Verified RFT Distillation:** Trained `Second-1.1-27B` on `Qwen/Qwen3.5-27B` and distilled `6,087` verified training rows (`91.4%` prompt pass rate, `0.28%` illegal moves) using 4-bit AWQ + native `vLLM` LoRA on a 24 GB L4.
2. **Student SFT + 3-Stream GDPO GRPO:** Fine-tuned `Qwen/Qwen3.5-2B` with SFT followed by GDPO GRPO under 11 deterministic `Reward v3` checks (no LLM judge in the RL loop).

---

## Fair Play & License

Second is designed strictly for post-game chess review and study. The official browser extension fails closed on live games and puzzles (`extension/src/lock.ts`).

Apache License 2.0.
