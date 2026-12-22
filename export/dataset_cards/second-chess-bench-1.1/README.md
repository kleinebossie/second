---
license: apache-2.0
language:
- en
pretty_name: Second Chess Bench 1.1
task_categories:
- text-generation
tags:
- chess
- lichess
- stockfish
- grpo
- rlvr
- verifiable-rewards
- evaluation
- benchmark
- local-llm
size_categories:
- 1K<n<10K
configs:
- config_name: test
  default: true
  data_files:
  - split: test
    path: data/testset-1.1.jsonl
- config_name: rl_prompts
  data_files:
  - split: train
    path: data/rl_prompts_v1_1.jsonl
- config_name: model_outputs
  data_files:
  - split: second_1_1_0_8b
    path: data/Second-1.1-0.8B_test_outputs.jsonl
  - split: second_1_1_2b
    path: data/Second-1.1-2B_test_outputs.jsonl
  - split: second_1_1_4b
    path: data/Second-1.1-4B_test_outputs.jsonl
---

# Second Chess Bench 1.1 (`joebos/second-chess-bench-1.1`)

Verifiable-RL prompts, frozen evaluation benchmark (`testset-1.1`), and full test outputs for the **Second v1.1** chess move explainer models (`0.8B`, `2B`, and `4B`).

- **Try in Browser (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome / Edge Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Landing Page:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Source Code, Reward v3 & Eval Harness:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)
- **Models:** [Second-1.1-0.8B-GGUF](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF) · [Second-1.1-2B-GGUF](https://huggingface.co/joebos/Second-1.1-2B-GGUF) · [Second-1.1-4B-GGUF](https://huggingface.co/joebos/Second-1.1-4B-GGUF) · [Second-1.1-27B](https://huggingface.co/joebos/Second-1.1-27B)

---

## Subsets & Splits

Every row in this dataset is verified `redistributable: true`.

| Config (`name`) | Split | File | Rows | Breakdown & Source |
| :--- | :--- | :--- | ---: | :--- |
| `test` (default) | `test` | `data/testset-1.1.jsonl` | 320 | 264 `explain_move`, 56 `explain_position`; 160 `club`, 160 `beginner`; 300 Lichess Open Game Database (CC0) + 20 curated v1.1 regression positions |
| `rl_prompts` | `train` | `data/rl_prompts_v1_1.jsonl` | 4,685 | 4,125 `explain_move`, 560 `explain_position`; 100% Lichess Open Game Database (CC0) with extracted Stockfish facts |
| `model_outputs` | `second_1_1_0_8b` | `data/Second-1.1-0.8B_test_outputs.jsonl` | 320 | Frozen `testset-1.1` completions from `joebos/Second-1.1-0.8B` |
| `model_outputs` | `second_1_1_2b` | `data/Second-1.1-2B_test_outputs.jsonl` | 320 | Frozen `testset-1.1` completions from `joebos/Second-1.1-2B` |
| `model_outputs` | `second_1_1_4b` | `data/Second-1.1-4B_test_outputs.jsonl` | 320 | Frozen `testset-1.1` completions from `joebos/Second-1.1-4B` |

---

## Frozen `testset-1.1` Benchmark Summary (320 Items, Reward v3)

All models are evaluated deterministically against the 11 chess hard checks in [`rewards/`](https://github.com/kleinebossie/second/tree/main/rewards) (move legality, fact grounding, piece-on-square accuracy, verdict tone, format, beginner jargon, coach voice, opening claims, relational claims, boilerplate, and positional grounding) plus a debiased `gemini-3.8-flash` rubric judge.

| Model | Hard-Fail Rate | Mean Reward | Verdict Accuracy | Length in Band | Rubric (`gemini-3.8-flash`) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `Second-1.1-0.8B` (Default) | `2.81%` (`9/320`) | `0.9519` | `99.48%` | `100.0%` | `3.54 / 5.0` |
| `Second-1.1-2B` (Larger) | `2.81%` (`9/320`) | `0.9530` | `100.0%` | `100.0%` | `3.60 / 5.0` |
| `Second-1.1-4B` (Desktop) | `3.75%` (`12/320`) | `0.9418` | `99.44%` | `100.0%` | `3.75 / 5.0` |

Hard-fail counts only errors a script can prove, not every wrong detail. Full per-check reports live in [`eval/reports/`](https://github.com/kleinebossie/second/tree/main/eval/reports).

---

## Quick Usage

```python
from datasets import load_dataset

# Frozen 320-item test benchmark (default config)
bench = load_dataset("joebos/second-chess-bench-1.1", "test", split="test")

# 4,685 verifiable-RL prompts (GRPO / DAPO)
rl_prompts = load_dataset("joebos/second-chess-bench-1.1", "rl_prompts", split="train")

# Pre-generated model completions on testset-1.1
outputs_2b = load_dataset("joebos/second-chess-bench-1.1", "model_outputs", split="second_1_1_2b")
```

---

## Data Provenance & License Hygiene

- **Included sources only:** Lichess Open Game Database (CC0 1.0 Public Domain) positions enriched with deterministic Stockfish facts, plus 20 author-curated regression positions (`curated_v1_1`).
- **Explicit exclusions:** `eval/devset-1.1.jsonl` is excluded from this public release because 28 of its 160 rows (`17` GameKnot annotations and `11` non-open Lichess Studies) carry `redistributable: false`. See [`docs/data_sources.md`](https://github.com/kleinebossie/second/blob/main/docs/data_sources.md) for the full licensing audit.
- **License:** Apache License 2.0.

---

## Citation

```bibtex
@software{bos2026second,
  author       = {Bos, Joe},
  title        = {Second: Local Stockfish-Grounded Chess Move Explainer and Verifiable-RL Benchmark},
  version      = {1.1.0},
  year         = {2026},
  url          = {https://github.com/kleinebossie/second},
  license      = {Apache-2.0}
}
```
