---
license: apache-2.0
language:
- en
library_name: transformers
pipeline_tag: text-generation
base_model: Qwen/Qwen3.5-4B
base_model_relation: finetune
datasets:
- joebos/second-chess-bench-1.1
model_name: Second-1.1-4B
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

# Second-1.1-4B

Desktop model for **Second**, based on `Qwen/Qwen3.5-4B`. Distilled from [`Second-1.1-27B`](https://huggingface.co/joebos/Second-1.1-27B) and trained with SFT + 3-stream GDPO GRPO under 11 deterministic `Reward v3` checks. Explanations come from a small AI model and can still get details wrong; trust Stockfish for the evaluation, verdict, and best move.

- **Try without installing (Web Demo):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Quantized GGUF (`llama.cpp`):** [joebos/Second-1.1-4B-GGUF](https://huggingface.co/joebos/Second-1.1-4B-GGUF)
- **Benchmark & RL Dataset:** [joebos/second-chess-bench-1.1](https://huggingface.co/datasets/joebos/second-chess-bench-1.1)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Quick Run (`llama.cpp`)

Run the `Q4_K_M` quantization directly from Hugging Face with `llama-cli`:

```bash
llama-cli -hf joebos/Second-1.1-4B-GGUF --hf-file Second-1.1-4B-Q4_K_M.gguf -c 1024 --temp 0.0
```

See [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) for the exact structured input prompt and non-thinking template.

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

Hard-fail counts only errors a script can prove, not every wrong detail.

- **Hard-Fail Rate:** `3.75%` (`12 / 320`)
- **Mean Reward:** `0.9418`
- **Verdict Accuracy:** `99.44%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.75 / 5.0`
- **Head-to-Head vs `Second-1.1-2B`:** `155W–88L–77T` (`60.49%` LC-WR, `80.0%` swap agreement)
- **Full Report:** [eval/reports/Second-1.1-4B.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-4B.md)

---

## Fair Play & License

Second is for post-game chess review and study only. The browser extension fails closed on live games, puzzles, and unverified pages in the Lichess tab next to the panel ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)). The lock does not check other tabs or windows.

Apache License 2.0.
