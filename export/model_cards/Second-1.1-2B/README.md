---
license: apache-2.0
language:
- en
library_name: transformers
pipeline_tag: text-generation
base_model: Qwen/Qwen3.5-2B
base_model_relation: finetune
datasets:
- joebos/second-chess-bench-1.1
model_name: Second-1.1-2B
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

# Second-1.1-2B

Larger browser model for **Second**, a local post-game chess move explainer for Lichess. Stockfish computes the evaluation and best lines; `Second-1.1-2B` turns those board facts into 2 to 4 plain-English sentences. Because it is a small AI model, explanations can still get details wrong; trust Stockfish for the evaluation, verdict, and best move.

- **Try without installing (Web Demo):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Quantized GGUF & Browser Shards (`wllama`):** [joebos/Second-1.1-2B-GGUF](https://huggingface.co/joebos/Second-1.1-2B-GGUF)
- **Benchmark & RL Dataset:** [joebos/second-chess-bench-1.1](https://huggingface.co/datasets/joebos/second-chess-bench-1.1)
- **Source Code & Eval Reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Quick Run (`llama.cpp`)

Run the `Q4_K_M` quantization directly from Hugging Face with `llama-cli`:

```bash
llama-cli -hf joebos/Second-1.1-2B-GGUF --hf-file Second-1.1-2B-Q4_K_M.gguf -c 1024 --temp 0.0
```

See [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) for the exact structured input prompt and non-thinking template.

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

Evaluated on `eval/testset-1.1.jsonl` with 11 deterministic chess checks (`Reward v3`) and the debiased `gemini-3.8-flash` rubric judge. Hard-fail counts only errors a script can prove, not every wrong detail.

| Metric | `Second-1.1-0.8B` (Default) | `Second-1.1-2B` (Larger) | `Second-1.1-4B` (Desktop) |
| :--- | :--- | :--- | :--- |
| **Hard-Fail Rate (`Reward v3`)** | 2.81% (9/320) | **2.81% (9/320)** | 3.75% (12/320) |
| **Mean Reward** | 0.9519 | **0.9530** | 0.9418 |
| **Verdict Accuracy** | 99.48% | **100.0%** | 99.44% |
| **Length in Target Band** | 100.0% | **100.0%** | 100.0% |
| **Debiased Rubric (`gemini-3.8-flash`)** | 3.54 / 5.0 | **3.60 / 5.0** | 3.75 / 5.0 |

Full report: [eval/reports/Second-1.1-2B.md](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.1-2B.md).

---

## Training Pipeline (`v1.1`)

1. **Teacher Distillation:** Trained [`Second-1.1-27B`](https://huggingface.co/joebos/Second-1.1-27B) on `Qwen/Qwen3.5-27B` and distilled `6,087` verified rows (`91.4%` prompt pass rate, `0.28%` illegal moves) using 4-bit AWQ + native `vLLM` LoRA on a 24 GB L4.
2. **Student SFT + GDPO GRPO:** Fine-tuned `Qwen/Qwen3.5-2B` with SFT followed by 3-stream GDPO GRPO under 11 deterministic `Reward v3` checks (no LLM judge in the RL loop).

---

## Fair Play & License

Second is for post-game chess review and study only. The browser extension fails closed on live games, puzzles, and unverified pages in the Lichess tab next to the panel ([`extension/src/lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)). The lock does not check other tabs or windows.

Apache License 2.0.
