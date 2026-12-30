---
license: apache-2.0
language:
- en
library_name: gguf
pipeline_tag: text-generation
base_model: joebos/Second-1.2-2B
base_model_relation: quantized
datasets:
- joebos/second-1.2-training
- joebos/second-chess-bench-1.1
model_name: Second-1.2-2B-GGUF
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

# Second-1.2-2B-GGUF

`Q4_K_M` GGUF (`~1.2 GB`) of **Second-1.2-2B**, the larger browser model for Second. It runs locally with [`wllama`](https://github.com/ngxson/wllama) (WebAssembly) or `llama.cpp`. It is a small AI model and still makes mistakes, so trust Stockfish for the evaluation, verdict and best move.

- **Try it without installing:** [web demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome and Edge extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Site:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Full weights:** [joebos/Second-1.2-2B](https://huggingface.co/joebos/Second-1.2-2B)
- **Training data:** [joebos/second-1.2-training](https://huggingface.co/datasets/joebos/second-1.2-training)
- **Code and evaluation reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

## What changed since 1.1

- **New training texts.** 35% of the 1.1 training texts had a provably false sentence. For 1.2, `Second-1.1-27B` wrote new texts, and only texts without a provably false sentence were kept.
- **A reward for truth and substance.** During reinforcement learning (GRPO), a provably false sentence costs points, and so does a sentence that says nothing about the position.
- **Shorter texts:** about 50 words instead of 69.

## Results

All numbers are for the `Q4_K_M` file.

| | `Second-1.1-2B` | `Second-1.2-2B` |
| :--- | ---: | ---: |
| Texts with a provably false sentence (600 positions, without the claim check of the extension) | 24.3% | 2.2% |
| Blind test: texts with a false claim (293 positions, as shown in the extension) | 61% | 28% |
| Blind test: texts with a serious false claim | 41% | 16% |
| Blind test: texts that give the real reason | 74% | 80% |
| Blind test: preferred text | 73 | 199 |
| Hard fails on `testset-1.1` (320 items, Reward v3) | 13 | 5 |

The blind test compares what a user sees: extension v1.1.4 with `Second-1.1-2B` against extension v1.2.0 with `Second-1.2-2B`. So the better claim check of v1.2.0 is part of the difference, not only the model. The reviewers are AI models with an engine, and they did not know which text was which. 3 of the 5 hard fails only miss a positional idea, which the 1.2 training no longer asks for. The [report](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.2.md) has the details and the data.

## Run it with llama.cpp

```bash
llama-cli -hf joebos/Second-1.2-2B-GGUF --hf-file Second-1.2-2B-Q4_K_M.gguf -c 1024 --temp 0.0
```

The model expects the exact prompt from [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md), with facts from Stockfish and without thinking.

## Files

| File | Use |
| :--- | :--- |
| `Second-1.2-2B-Q4_K_M.gguf` | One file (`~1.2 GB`) for `llama.cpp` and desktop programs. |
| `Second-1.2-2B-Q4_K_M-00001-of-00003.gguf` | Part 1 of 3 for the browser (each under 500 MB). |
| `Second-1.2-2B-Q4_K_M-00002-of-00003.gguf` | Part 2 of 3 for the browser (each under 500 MB). |
| `Second-1.2-2B-Q4_K_M-00003-of-00003.gguf` | Part 3 of 3 for the browser (each under 500 MB). |

## Fair play and license

Second is for studying finished games. The extension locks on live games, puzzles and pages that it cannot verify ([`lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)), and while you play a game in another Lichess or Chess.com tab of the same browser. It cannot see other browsers, phones or apps.

Apache License 2.0.
