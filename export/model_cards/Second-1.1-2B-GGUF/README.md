---
license: apache-2.0
language:
- en
library_name: gguf
pipeline_tag: text-generation
base_model: joebos/Second-1.1-2B
base_model_relation: quantized
datasets:
- joebos/second-chess-bench-1.1
model_name: Second-1.1-2B-GGUF
tags:
- chess
- lichess
- stockfish
- gguf
- wllama
- llama-cpp
- webassembly
- quantized
- q4_k_m
- local-llm
---

# Second-1.1-2B-GGUF

`Q4_K_M` GGUF weights and `< 500 MB` browser shards for **Second-1.1-2B**, the larger browser model for Second (`0.8B` is the default). Runs locally in Chrome and Edge via [`wllama`](https://github.com/ngxson/wllama) WebAssembly or on desktop with `llama.cpp`.

- **Try without installing (Web Demo):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Merged Safetensors Base:** [joebos/Second-1.1-2B](https://huggingface.co/joebos/Second-1.1-2B)
- **Benchmark & RL Dataset:** [joebos/second-chess-bench-1.1](https://huggingface.co/datasets/joebos/second-chess-bench-1.1)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Quick Run (`llama.cpp`)

Because this repo includes both the monolithic GGUF and three `< 500 MB` browser shards, specify `--hf-file` explicitly:

```bash
llama-cli -hf joebos/Second-1.1-2B-GGUF --hf-file Second-1.1-2B-Q4_K_M.gguf -c 1024 --temp 0.0
```

See [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) for the exact structured input prompt and non-thinking template.

---

## Model Files & Browser Shards

| File Name | Purpose |
| :--- | :--- |
| `Second-1.1-2B-Q4_K_M.gguf` | Monolithic `Q4_K_M` (~1.2 GB) for `llama.cpp` and desktop runners. |
| `Second-1.1-2B-Q4_K_M-00001-of-00003.gguf` | Browser shard 1 of 3 (`< 500 MB` for Chrome/OPFS caching in `wllama`). |
| `Second-1.1-2B-Q4_K_M-00002-of-00003.gguf` | Browser shard 2 of 3. |
| `Second-1.1-2B-Q4_K_M-00003-of-00003.gguf` | Browser shard 3 of 3. |

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `2.81%` (`9 / 320`)
- **Mean Reward:** `0.9530`
- **Verdict Accuracy:** `100.0%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.60 / 5.0`
- **Full Report:** [eval/reports/Second-1.1-2B.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-2B.md)

---

## Fair Play & License

Second is strictly for post-game review and study. The browser extension fails closed during live games and puzzles ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)).

Apache License 2.0.
