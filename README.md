<p align="center">
  <img src="extension/store/assets/promo-marquee-1400x560.png" alt="Second explains why 3. e3 is a blunder, next to the board" width="100%" />
</p>

# Second

Second is a free, open-source browser side panel for Lichess and Chess.com. Stockfish computes the evaluation and best move, and a small AI model running in your browser (`wllama` WebAssembly) writes a short plain-English explanation. It runs on Chrome, Edge, and desktop Firefox (153 or newer), with no account, API key, or telemetry.

[Try Web Demo (No Install)](https://huggingface.co/spaces/joebos/second-chess-demo) · [Site](https://kleinebossie.github.io/second) · [Install (Chrome / Edge)](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb) · [Firefox (from source)](#where-it-works) · [HF Collection](https://huggingface.co/collections/joebos/second-11-local-chess-move-explainers-6b1a6652fa898c3e551234ec) · [Eval Reports](eval/reports/) · [Privacy](docs/privacy.md) · [Sponsor](SPONSORS.md)

<p align="center">
  <img src="media/second-demo-12s.gif" alt="Second explaining the blunder 3. e3 in the side panel, then locking on a live game" width="100%" />
</p>

> **Fair-play lock:** [`extension/src/lock.ts`](extension/src/lock.ts) locks first and only unlocks on analysis boards, Lichess studies, and games confirmed as finished by Lichess or Chess.com (requiring both a finished flag and a real result on Chess.com). Live games, unfinished daily or correspondence games, puzzles, broadcasts, and any page or game that cannot be verified stay locked, and an active board stays locked regardless of the server response. The lock checks only the tab next to the panel, not your other tabs or windows, so do not use Second while a live game is open elsewhere.

> **Accuracy:** Trust Stockfish for the evaluation, verdict, and best move; a small local AI model writes the words and can get details wrong. Second checks each sentence against the board and engine and removes ones proved false ([`claimGuard.ts`](extension/src/core/claimGuard.ts)), but more than half of the explanations still have a wrong detail when judged strictly. In blind tests on new Lichess positions (AI reviewers with an engine), explanations with a false claim fell from 74 (v1.1.3) to 59 of 100 with `0.8B`, and from 44 to 38 of 60 with `2B`. Reviewers preferred the new text 57 to 32 and 35 to 13. These were earlier v1.1.4 builds, and with the engine settings of the extension 59 could be up to 62 ([data and notes](eval/reports/claim-check-v1.1.4.json)).

## Example (Trompowsky Attack, `Second-1.1-0.8B`)

After `1. d4 Nf6 2. Bg5 c6`, White plays `3. e3`.

- **Stockfish:** `Blunder`, `-4.4`, best move `Nd2`.
- **Second:** *"The move e3 is a blunder because it ignores the immediate threat of Qa5+. This check forks the white king and bishop, forcing White to lose the g5 bishop. The best move is Nd2, which develops the knight safely and avoids this tactical disaster. Playing Nd2 keeps material equal and allows White to continue the game without falling behind in the opening phase."*

This is a clean example. More than half of the explanations still contain at least one wrong detail when judged strictly, as noted above.

## Models (`testset-1.1`, 320 Items)

Measured on December 3 with that build's fact extractor. Run again with the v1.1.4 facts and claim check, `0.8B` fails 6 of 320 items and `2B` fails 14. With v1.1.3 that was 5 and 10, so v1.1.4 is not better on this scripted test: its gains show in the blind tests above ([data](eval/reports/hard-fail-v1.1.4.json)). Six of the 14 fail only because they name no positional idea. `4B` was not re-measured.

Hard-fail counts only errors a script can prove, so it is much lower than the share of explanations with any wrong detail. The extension ships with `0.8B` (default) and `2B` (larger); `4B` is on Hugging Face for desktop runners.

| Model | Size (`Q4_K_M`) | Hard-Fail (`Reward v3`) | Verdict Acc. | Rubric (`gemini-3.8-flash`) | Report |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`Second-1.1-0.8B`](https://huggingface.co/joebos/Second-1.1-0.8B-GGUF) (Default) | ~508 MB | `2.81%` (9/320) | `99.48%` | `3.54 / 5.0` | [Report](eval/reports/Second-1.1-0.8B.md) |
| [`Second-1.1-2B`](https://huggingface.co/joebos/Second-1.1-2B-GGUF) | ~1.2 GB | `2.81%` (9/320) | `100.0%` | `3.60 / 5.0` | [Report](eval/reports/Second-1.1-2B.md) |
| [`Second-1.1-4B`](https://huggingface.co/joebos/Second-1.1-4B-GGUF) (Desktop) | ~2.5 GB | `3.75%` (12/320) | `99.44%` | `3.75 / 5.0` | [Report](eval/reports/Second-1.1-4B.md) |

All three were distilled from [`Second-1.1-27B`](https://huggingface.co/joebos/Second-1.1-27B) and trained with SFT + GRPO under 11 deterministic chess checks (using byte-identical [`core/python`](core/python/) / [`core/ts`](core/ts/) fact extraction). Failure cases are public in [`eval/reports/`](eval/reports/).

## Where it works

Second supports standard chess and Chess960 on **Lichess** (analysis boards, studies, and finished games) and **Chess.com** (finished live and daily games on both the game and game review pages, plus the analysis board with side variations). On Chess.com, studies/lessons/library, events and broadcasts, and bot games on the play page are not supported. Second is not affiliated with Lichess or Chess.com.

- **Chrome and Edge:** Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb). Lichess works without extra permissions; Chess.com access is optional. On a Chess.com page, click **Use Second on Chess.com** in the panel to grant access once, and you can revoke it anytime in your browser's extension settings.
- **Firefox:** Desktop Firefox 153 or newer (not Firefox for Android). Second opens as a sidebar with the same engine, models, and lock (shortcuts: `Alt+Shift+J` opens it, `Alt+Shift+Q` explains the move); access to both sites is included at install and can be withdrawn per site. The add-on is not on Mozilla Add-ons yet. Until it is listed, build it from source below and load `extension/dist-firefox/manifest.json` temporarily via `about:debugging`.

## Development

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
(cd core/ts && npm ci) && (cd extension && npm ci)
python scripts/verify.py

# Build (extension/dist) and package for Chrome / Edge
(cd extension && npm run build && npm run package)

# Build (extension/dist-firefox) and package for Firefox
(cd extension && npm run build:firefox && npm run package:firefox)

# Build GitHub Pages site locally (site/dist/)
python3 site/build.py
```

## Licenses

- **Models, core, training, eval:** [Apache 2.0](LICENSE)
- **Browser extension (`extension/`):** [GPLv3](extension/LICENSE) (bundles Stockfish)
