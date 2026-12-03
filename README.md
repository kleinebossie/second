<p align="center">
  <img src="docs/brand/banner.svg" alt="Second — Local chess move explainer" width="100%" />
</p>

# Second

Plain-English chess move explanations in the Lichess Chrome/Edge side panel. Runs locally in WebAssembly (`wllama` + Stockfish), with zero telemetry and a fail-closed live-game lock.

[Try Web Demo (No Install)](https://huggingface.co/spaces/joebos/second-chess-demo) · [Models on Hugging Face](https://huggingface.co/joebos) · [Eval Reports](eval/reports/) · [Privacy](docs/privacy.md) · [Sponsor](SPONSORS.md)

## How It Works

1. **Stockfish** (local WASM, or optional Lichess Cloud Eval) computes the evaluation and best lines.
2. **Deterministic fact extraction** (`core/python` and `core/ts`, byte-identical across 260 golden positions) computes legal checks, hanging pieces, pins, forks, and positional tension.
3. **Second-1.1** (fine-tuned Qwen 3.5 running locally via `wllama`) turns those verified facts into 2–4 sentences.

## Fair-Play Lock

Second disables analysis during live games and puzzles. [`extension/src/lock.ts`](extension/src/lock.ts) unlocks only on `/analysis`, `/study/...`, and finished Lichess games confirmed via `/game/export/{id}`. If verification fails or times out, it stays locked.

## `Second-1.1` Models (`testset-1.1`, 320 Items)

| Model | Size (`Q4_K_M`) | Hard-Fail (`Reward v3`) | Verdict Acc. | Rubric (`gemini-3.8-flash`) | Report |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`Second-1.1-0.8B`](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF) (Fast) | ~508 MB | `2.81%` (9/320) | `99.48%` | `3.54 / 5.0` | [Report](eval/reports/Second-1.1-0.8B.md) |
| [`Second-1.1-2B`](https://huggingface.co/joebos/Second-1.1-2B-GGUF) (Default) | ~1.2 GB | `2.81%` (9/320) | `100.0%` | `3.60 / 5.0` | [Report](eval/reports/Second-1.1-2B.md) |
| [`Second-1.1-4B`](https://huggingface.co/joebos/Second-1.1-4B-GGUF) (Desktop) | ~2.5 GB | `3.75%` (12/320) | `99.44%` | `3.75 / 5.0` | [Report](eval/reports/Second-1.1-4B.md) |

All three student models were distilled from [`Second-1.1-27B`](https://huggingface.co/joebos/Second-1.1-27B) and trained with SFT + GRPO under 11 deterministic chess checks.

## Development

```bash
# Python tests (fact extractor, rewards, eval, export)
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
pytest core/python data/sources data/pipeline rewards eval export

# TypeScript core parity tests
cd core/ts && npm ci && npm test

# Chrome extension build, test & package
cd extension && npm ci && npm run build && npm test && npm run package
```

## Licenses

- **Models, core, training, eval:** [Apache 2.0](LICENSE)
- **Browser extension (`extension/`):** [GPLv3](extension/LICENSE) (bundles Stockfish)
