<p align="center">
  <img src="docs/brand/banner.svg" alt="Second: Local chess move explainer" width="100%" />
</p>

# Second

Second is a Chrome and Edge side panel for Lichess that explains moves like a coach would, using Stockfish as guidance. It runs locally on practically any device in WebAssembly (`wllama` + Stockfish), with no logins, API keys, or telemetry.

[Try Web Demo (No Install)](https://huggingface.co/spaces/joebos/second-chess-demo) · [Site](https://kleinebossie.github.io/second) · [Install (Chrome / Edge)](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb) · [HF Collection](https://huggingface.co/collections/joebos/second-11-local-chess-move-explainers-6b1a6652fa898c3e551234ec) · [Eval Reports](eval/reports/) · [Privacy](docs/privacy.md) · [Sponsor](SPONSORS.md)

<p align="center">
  <img src="media/second-demo-12s.gif" alt="Second explaining the blunder 3. e3 in the side panel, then locking on a live game" width="100%" />
</p>

> **Can you cheat with this?** It is built to prevent that. [`extension/src/lock.ts`](extension/src/lock.ts) keeps Second off everywhere except on `/analysis`, `/study/...`, and games confirmed as finished via Lichess. Live games, puzzles, broadcasts, and failed checks stay locked. The lock checks the tab next to the panel, not your other tabs or windows, so don't use Second while you have a live game open elsewhere.

> **Is it always right?** No. Stockfish sets the evaluation, verdict and best move. A small model writes the words. Second drops sentences that it can prove false on the board ([`claimGuard.ts`](extension/src/core/claimGuard.ts)), but a wrong detail can still get through. On 100 fresh positions, a blind check by an AI reviewer found at least one false claim in 46 of the `0.8B` explanations. Before v1.1.2 it was 67. After the test, the check changed 7 of the 100 texts by one sentence ([data](eval/reports/claim-check-v1.1.2.json)).

## Example (Trompowsky Attack, `Second-1.1-0.8B`)

After `1. d4 Nf6 2. Bg5 c6`, White plays `3. e3`.

- **Stockfish:** `Blunder`, `-4.4`, best move `Nd2`.
- **Second:** *"The move e3 is a blunder because it ignores the immediate threat of Qa5+. This check forks the white king and bishop, forcing White to lose the g5 bishop. The best move is Nd2, which develops the knight safely and avoids this tactical disaster. Playing Nd2 keeps material equal and allows White to continue the game without falling behind in the opening phase."*

This is one of the good ones. Almost half have a wrong detail, as the note above says.

## Models (`testset-1.1`, 320 Items)

Measured on December 3 with the facts of that build. With the v1.1.2 facts, `0.8B` has the same hard-fail rate ([data](eval/reports/hard-fail-v1.1.2-0.8B.json)); `2B` and `4B` were not measured again.

The hard-fail rate counts only errors that a script can prove, so it is much lower than the share of explanations with a wrong detail. The extension ships with `0.8B` (default) and `2B` (larger); `4B` is on Hugging Face for desktop runners.

| Model | Size (`Q4_K_M`) | Hard-Fail (`Reward v3`) | Verdict Acc. | Rubric (`gemini-3.8-flash`) | Report |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`Second-1.1-0.8B`](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF) (Default) | ~508 MB | `2.81%` (9/320) | `99.48%` | `3.54 / 5.0` | [Report](eval/reports/Second-1.1-0.8B.md) |
| [`Second-1.1-2B`](https://huggingface.co/joebos/Second-1.1-2B-GGUF) | ~1.2 GB | `2.81%` (9/320) | `100.0%` | `3.60 / 5.0` | [Report](eval/reports/Second-1.1-2B.md) |
| [`Second-1.1-4B`](https://huggingface.co/joebos/Second-1.1-4B-GGUF) (Desktop) | ~2.5 GB | `3.75%` (12/320) | `99.44%` | `3.75 / 5.0` | [Report](eval/reports/Second-1.1-4B.md) |

All three were distilled from [`Second-1.1-27B`](https://huggingface.co/joebos/Second-1.1-27B) and trained with SFT + GRPO under 11 deterministic chess checks (using byte-identical [`core/python`](core/python/) / [`core/ts`](core/ts/) fact extraction). Failure cases are public in [`eval/reports/`](eval/reports/).

## Roadmap (`v1.2`)

Lichess + Chrome/Edge only for now (you can still paste Chess.com PGNs into [Lichess Analysis](https://lichess.org/paste) or the [Web Demo](https://huggingface.co/spaces/joebos/second-chess-demo)). Upvote the trackers to pick what's next:

- [Chess.com support (#1)](https://github.com/kleinebossie/second/issues/1)
- [Firefox port (#2)](https://github.com/kleinebossie/second/issues/2)

## Development

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
(cd core/ts && npm ci) && (cd extension && npm ci)
python scripts/verify.py

# Package Chrome extension
cd extension && npm run build && npm run package

# Build GitHub Pages site locally (site/dist/)
python3 site/build.py
```

## Licenses

- **Models, core, training, eval:** [Apache 2.0](LICENSE)
- **Browser extension (`extension/`):** [GPLv3](extension/LICENSE) (bundles Stockfish)
