---
license: apache-2.0
language:
- en
library_name: peft
pipeline_tag: text-generation
base_model: Qwen/Qwen3.5-27B
base_model_relation: adapter
datasets:
- joebos/second-chess-bench-1.1
model_name: Second-1.1-27B
tags:
- chess
- lichess
- stockfish
- qwen
- qwen3.5
- grpo
- dapo
- verifiable-rewards
- lora
- peft
---

# Second-1.1-27B

LoRA teacher adapter for the **Second `v1.1`** models, trained from `Qwen/Qwen3.5-27B` with SFT + GRPO under `Reward v3` on Colab A100. It generated the `6,087` verified distillation rows (`91.4%` prompt pass rate, `0.28%` illegal moves) used to train `Second-1.1-0.8B`, `Second-1.1-2B`, and `Second-1.1-4B`. Explanations can still get details wrong; trust Stockfish for the evaluation, verdict, and best move.

- **Try without installing (Web Demo):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Distilled GGUF Student Models:** [Second-1.1-2B-GGUF](https://huggingface.co/joebos/Second-1.1-2B-GGUF) · [Second-1.1-0.8B-GGUF](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF) · [Second-1.1-4B-GGUF](https://huggingface.co/joebos/Second-1.1-4B-GGUF)
- **Benchmark & RL Dataset:** [joebos/second-chess-bench-1.1](https://huggingface.co/datasets/joebos/second-chess-bench-1.1)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Quick Run

This repository holds a PEFT LoRA adapter (`adapter_model.safetensors`) for `Qwen/Qwen3.5-27B`. Load it with `peft` or `vLLM --enable-lora` against `Qwen/Qwen3.5-27B` (or `cyankiwi/Qwen3.5-27B-AWQ-4bit` on a 24 GB GPU).

To try the distilled `Second-1.1` student models locally with `llama.cpp`:

```bash
# Larger browser 2B tier (~1.2 GB)
llama-cli -hf joebos/Second-1.1-2B-GGUF --hf-file Second-1.1-2B-Q4_K_M.gguf -c 1024 --temp 0.0

# Desktop 4B tier (~2.5 GB)
llama-cli -hf joebos/Second-1.1-4B-GGUF --hf-file Second-1.1-4B-Q4_K_M.gguf -c 1024 --temp 0.0
```

See [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) for the exact structured input prompt and non-thinking template.

---

## Devset & Distillation Stats

- **Devset (`eval/devset-1.1.jsonl`, 160 items, Reward v3):** `5.6%` hard-fail (`0.0%` illegal moves, `0.0%` ungrounded moves, `0.9888` mean soft score, `100.0%` verdict accuracy, `100.0%` length-in-band). Full report: [eval/reports/Second-1.1-27B-dev.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-27B-dev.md).
- **RFT Student Distillation (4-bit AWQ + native `vLLM` LoRA on 24 GB L4):** `6,087` verified rows across `91.4%` prompt pass rate and `0.28%` illegal moves.

---

## Fair Play & License

Second is for post-game chess review and study only. The browser extension fails closed on live games, puzzles, and unverified pages in the Lichess tab next to the panel ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)). The lock does not check other tabs or windows.

Apache License 2.0.
