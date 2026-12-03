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
- lora
- lichess
base_model: Qwen/Qwen3.5-27B
model_name: Second-1.1-27B
pipeline_tag: text-generation
---

# Second-1.1-27B: Flagship Teacher Model & LoRA Adapter

**Second-1.1-27B** is the flagship teacher model of the Second `v1.1` family, trained from `Qwen/Qwen3.5-27B` with SFT + GRPO under `Reward v3` on Colab A100. It generated the `6,087` verified distillation rows (`91.4%` prompt pass rate, `0.28%` illegal moves) used to train `Second-1.1-0.8B`, `Second-1.1-2B`, and `Second-1.1-4B`.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Browser Student Models:** [Second-1.1-2B-GGUF](https://huggingface.co/joebos/Second-1.1-2B-GGUF) · [Second-1.1-0.8B-GGUF](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF) · [Second-1.1-4B-GGUF](https://huggingface.co/joebos/Second-1.1-4B-GGUF)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Devset & Distillation Stats

- **Devset (`eval/devset-1.1.jsonl`, 160 items, Reward v3):** `5.6%` hard-fail (`0.0%` illegal moves, `0.0%` ungrounded moves, `0.9888` mean soft score, `100.0%` verdict accuracy, `100.0%` length-in-band).
- **RFT Student Distillation (4-bit AWQ + native `vLLM` LoRA on 24 GB L4):** `6,087` verified rows across `91.4%` prompt pass rate and `0.28%` illegal moves.

---

## Fair Play & License

Second is designed strictly for post-game chess review and study.

Apache License 2.0.
