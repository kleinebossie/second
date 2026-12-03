---
license: apache-2.0
language:
- en
tags:
- chess
- gguf
- wllama
- llama-cpp
- webassembly
- quantized
- q4_k_m
base_model: joebos/Second-1.1-0.8B
model_name: Second-1.1-0.8B-GGUF
pipeline_tag: text-generation
---

# Second-1.1-0.8B-GGUF: Fast In-Browser Quantized Chess Model

Single-file `Q4_K_M` GGUF (`~508 MB`) for **Second-1.1-0.8B**, designed for fast browser onboarding and low-memory laptops via **[wllama](https://github.com/ngxson/wllama)** (WebAssembly) or `llama.cpp`.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Safetensors & LoRA Base:** [joebos/Second-1.1-0.8B](https://huggingface.co/joebos/Second-1.1-0.8B)
- **Source Code & Chrome Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Model Files

| File Name | Purpose |
|---|---|
| `Second-1.1-0.8B-Q4_K_M.gguf` | Single `Q4_K_M` file (`~508 MB`) for both in-browser `wllama` WASM and `llama.cpp` CLI. |

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `2.81%` (`9 / 320`)
- **Mean Reward:** `0.9519`
- **Verdict Accuracy:** `99.48%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.54 / 5.0`

---

## Fair Play & License

Second is strictly for post-game review and study (`extension/src/lock.ts` fails closed during live games and puzzles).

Apache License 2.0.
