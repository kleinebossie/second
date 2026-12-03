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
base_model: joebos/Second-1.1-2B
model_name: Second-1.1-2B-GGUF
pipeline_tag: text-generation
---

# Second-1.1-2B-GGUF: In-Browser Quantized Chess Model (Recommended)

`Q4_K_M` GGUF weights and `< 500 MB` browser shards for **Second-1.1-2B**, built for client-side execution with **[wllama](https://github.com/ngxson/wllama)** (WebAssembly), `llama.cpp`, Ollama, and LM Studio.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Safetensors & LoRA Base:** [joebos/Second-1.1-2B](https://huggingface.co/joebos/Second-1.1-2B)
- **Source Code & Chrome Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Model Files & Browser Shards

| File Name | Purpose |
|---|---|
| `Second-1.1-2B-Q4_K_M.gguf` | Monolithic `Q4_K_M` (~1.2 GB) for `llama.cpp`, Ollama, and LM Studio. |
| `Second-1.1-2B-Q4_K_M-00001-of-00003.gguf` | Browser shard 1 of 3 (`< 500 MB` for Chrome/OPFS caching). |
| `Second-1.1-2B-Q4_K_M-00002-of-00003.gguf` | Browser shard 2 of 3. |
| `Second-1.1-2B-Q4_K_M-00003-of-00003.gguf` | Browser shard 3 of 3. |

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `2.81%` (`9 / 320`)
- **Mean Reward:** `0.9530`
- **Verdict Accuracy:** `100.0%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.60 / 5.0`

---

## Fair Play & License

Second is strictly for post-game review and study (`extension/src/lock.ts` fails closed during live games and puzzles).

Apache License 2.0.
