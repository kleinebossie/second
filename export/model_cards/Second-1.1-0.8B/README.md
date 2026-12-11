---
license: apache-2.0
language:
- en
library_name: transformers
pipeline_tag: text-generation
base_model: Qwen/Qwen3.5-0.8B
base_model_relation: finetune
datasets:
- joebos/second-chess-bench-1.1
model_name: Second-1.1-0.8B
tags:
- chess
- lichess
- stockfish
- qwen
- qwen3.5
- grpo
- dapo
- reinforcement-learning
- verifiable-rewards
- local-llm
---

# Second-1.1-0.8B

Fast, lightweight browser-tier model for **Second**, based on `Qwen/Qwen3.5-0.8B`. Stockfish computes the evaluation and best lines; `Second-1.1-0.8B` turns those verified facts into 2 to 4 plain-English sentences while fitting in a single `~508 MB` `Q4_K_M` download.

- **Try without installing (Web Demo):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Quantized GGUF (`wllama` / `llama.cpp`):** [joebos/Second-1.1-0.8B-GGUF](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF)
- **Benchmark & RL Dataset:** [joebos/second-chess-bench-1.1](https://huggingface.co/datasets/joebos/second-chess-bench-1.1)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Quick Run (`llama.cpp`)

Run the `Q4_K_M` quantization directly from Hugging Face with `llama-cli`:

```bash
llama-cli -hf joebos/Second-1.1-0.8B-GGUF --hf-file Second-1.1-0.8B-Q4_K_M.gguf -c 1024 --temp 0.0
```

See [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) for the exact structured input prompt and non-thinking template.

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `2.81%` (`9 / 320`)
- **Mean Reward:** `0.9519`
- **Verdict Accuracy:** `99.48%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.54 / 5.0` (`119W–122L–79T` / `49.53%` LC-WR vs `Second-1.1-2B`)
- **Full Report:** [eval/reports/Second-1.1-0.8B.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-0.8B.md)

---

## Fair Play & License

Second is strictly for post-game chess review and study. The browser extension fails closed on live games and puzzles ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)).

Apache License 2.0.
