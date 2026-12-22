---
license: apache-2.0
language:
- en
library_name: gguf
pipeline_tag: text-generation
base_model: joebos/Second-1.1-4B
base_model_relation: quantized
datasets:
- joebos/second-chess-bench-1.1
model_name: Second-1.1-4B-GGUF
tags:
- chess
- lichess
- stockfish
- gguf
- llama-cpp
- wllama
- quantized
- q4_k_m
- local-llm
---

# Second-1.1-4B-GGUF

`Q4_K_M` GGUF (`~2.5 GB`) and `< 500 MB` browser shards for **Second-1.1-4B**, intended for desktop local inference with `llama.cpp` and higher-RAM machines. Explanations come from a small AI model and can still get details wrong; trust Stockfish for the evaluation, verdict, and best move.

- **Try without installing (Web Demo):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Merged Safetensors Base:** [joebos/Second-1.1-4B](https://huggingface.co/joebos/Second-1.1-4B)
- **Benchmark & RL Dataset:** [joebos/second-chess-bench-1.1](https://huggingface.co/datasets/joebos/second-chess-bench-1.1)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Quick Run (`llama.cpp`)

Because this repo includes both the monolithic GGUF and seven `< 500 MB` browser shards, specify `--hf-file` explicitly:

```bash
llama-cli -hf joebos/Second-1.1-4B-GGUF --hf-file Second-1.1-4B-Q4_K_M.gguf -c 1024 --temp 0.0
```

See [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) for the exact structured input prompt and non-thinking template.

---

## Model Files & Browser Shards

| File Name | Purpose |
| :--- | :--- |
| `Second-1.1-4B-Q4_K_M.gguf` | Monolithic `Q4_K_M` (~2.5 GB) for `llama.cpp` and desktop runners. |
| `Second-1.1-4B-Q4_K_M-00001-of-00007.gguf` .. `00007-of-00007.gguf` | Seven `< 500 MB` shards for browser OPFS caching (`wllama`). |

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

Hard-fail counts only errors a script can prove, not every wrong detail.

- **Hard-Fail Rate:** `3.75%` (`12 / 320`)
- **Mean Reward:** `0.9418`
- **Verdict Accuracy:** `99.44%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.75 / 5.0`
- **Head-to-Head vs `Second-1.1-2B`:** `155W–88L–77T` (`60.49%` LC-WR)
- **Full Report:** [eval/reports/Second-1.1-4B.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-4B.md)

---

## Fair Play & License

Second is for post-game review and study only. The browser extension fails closed on live games, puzzles, and unverified pages in the Lichess tab next to the panel ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)). The lock does not check other tabs or windows.

Apache License 2.0.
