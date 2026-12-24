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
- verifiable-rewards
- local-llm
---

# Second-1.1-0.8B

Default browser model for **Second**, based on `Qwen/Qwen3.5-0.8B`. Stockfish computes the evaluation and best lines; `Second-1.1-0.8B` turns those board facts into 2 to 4 plain-English sentences in a single `~508 MB` `Q4_K_M` download. Because it is a small AI model, explanations can still get details wrong; trust Stockfish for the evaluation, verdict, and best move.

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

Hard-fail counts only errors a script can prove. In a blind review of 100 fresh positions (`v1.1.2`), an AI reviewer still found at least one wrong detail in 46 of the `0.8B` explanations ([data](https://github.com/kleinebossie/second/blob/main/eval/reports/claim-check-v1.1.2.json)). Stricter reviewers of `v1.1.4` found one in 56 of 100 ([data](https://github.com/kleinebossie/second/blob/main/eval/reports/claim-check-v1.1.4.json)), so more than half of the explanations can still contain a wrong detail.

- **Hard-Fail Rate:** `2.81%` (`9 / 320`)
- **Mean Reward:** `0.9519`
- **Verdict Accuracy:** `99.48%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.54 / 5.0` (`119W–122L–79T` / `49.53%` LC-WR vs `Second-1.1-2B`)
- **Full Report:** [eval/reports/Second-1.1-0.8B.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-0.8B.md)

---

## Fair Play & License

Second is for post-game chess review and study only. The browser extension fails closed on live games, puzzles, and unverified pages in the Lichess tab next to the panel ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)). The lock does not check other tabs or windows.

Apache License 2.0.
