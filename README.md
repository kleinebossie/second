<p align="center">
  <img src="extension/store/assets/promo-marquee-1400x560.png" alt="Second explains why 3. e3 is a blunder, next to the board" width="100%" />
</p>

# Second

Second is a free, open-source browser side panel for Lichess and Chess.com. Stockfish computes the evaluation and best move, and a small AI model running in your browser (`wllama` WebAssembly) writes a short plain-English explanation. It runs on Chrome, Edge, and desktop Firefox (153 or newer), with no account, API key, or telemetry. **Review game** goes through a finished game with Stockfish, and **Practice** lets you replay your own mistakes.

[Try Web Demo (No Install)](https://huggingface.co/spaces/joebos/second-chess-demo) · [Site](https://kleinebossie.github.io/second) · [Install (Chrome / Edge)](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb) · [Firefox](https://addons.mozilla.org/firefox/addon/second-ai-chess-coach/) · [HF Collection](https://huggingface.co/collections/joebos/second-12-local-chess-move-explainers-6b2f8c683319fd33e8aa3847) · [Eval Reports](eval/reports/) · [Privacy](docs/privacy.md) · [Sponsor](SPONSORS.md)

<p align="center">
  <img src="media/second-demo-12s.gif" alt="Second explaining the blunder 3. e3 in the side panel, then locking on a live game" width="100%" />
</p>

> **Fair-play lock:** [`extension/src/lock.ts`](extension/src/lock.ts) locks first and unlocks only on analysis boards, Lichess studies, and confirmed finished Lichess or Chess.com games (requiring a finished flag and real result on Chess.com). Live games, unfinished daily or correspondence games, puzzles, broadcasts, unverified pages, and active boards (regardless of server response) stay locked. It also locks while you play in another Lichess or Chess.com tab of the same browser, without sending tab data anywhere. It cannot see other browsers, private windows without the extension, phones, or apps, so do not use Second during a game.

> **Accuracy:** Trust Stockfish for the score, verdict, and best move. In version 1.3, code works out the facts of an explanation, and a small local AI model only puts them into other words. When its text does not match the facts in [`coachCheck.ts`](extension/src/core/coachCheck.ts), or when there is no model, you see the text from code. Details can still be wrong, and version 1.3 is not measured yet. In version 1.2 the model wrote the explanation itself, and more than one in three had a wrong detail when judged strictly. Comparing v1.2.0 (1.2 models) against v1.1.4 (1.1 models) in a blind test on 293 new Lichess positions (AI reviewers with an engine), explanations with a false claim fell from 186 to 111 for `0.8B` (new text preferred 186 to 77) ([data and notes](eval/reports/claim-check-v1.2.0.json)).

## Example (Trompowsky Attack, `Second-1.2-0.8B`)

After `1. d4 Nf6 2. Bg5 c6`, White plays `3. e3`.

- **Stockfish:** `Blunder`, `-4.3`, best move `Nf3`.
- **Second:** *"The move e3 is a blunder because it ignores the immediate threat. Black replies with Qa5+, checking the king and attacking the bishop on g5. This fork wins the bishop and leaves Black winning. The best move is Nf3. This develops the knight safely and prepares for castling. Unlike e3, playing Nf3 keeps White slightly better and avoids losing material."*

This is a clean example from version 1.2. More than one in three of its explanations had a wrong detail when judged strictly, as noted above.

## Models

Version 1.3 of the extension uses one model, [`Second-1.3-0.8B`](https://huggingface.co/joebos/Second-1.3-0.8B-GGUF) (~510 MB), and there is nothing to choose. `Second-1.1-4B` stays on Hugging Face for desktop programs. The measurements below are of the older models. The provably false column tests the released files on 600 unseen positions without the claim check of extension 1.2, and the blind column compares v1.2.0 with the 1.2 models against v1.1.4 with 1.1 on 293 new Lichess positions.

| Model | Size (`Q4_K_M`) | Provably false texts | Blind test: texts with a false claim | Report |
| :--- | :--- | :--- | :--- | :--- |
| [`Second-1.2-0.8B`](https://huggingface.co/joebos/Second-1.2-0.8B-GGUF) (extension 1.2) | ~510 MB | 7.0% (was 33.0%) | 111 of 293 (was 186) | [Report](eval/reports/Second-1.2.md) |
| [`Second-1.2-2B`](https://huggingface.co/joebos/Second-1.2-2B-GGUF) (extension 1.2, larger) | ~1.2 GB | 2.2% (was 24.3%) | 81 of 293 (was 180) | [Report](eval/reports/Second-1.2.md) |
| [`Second-1.1-4B`](https://huggingface.co/joebos/Second-1.1-4B-GGUF) (Desktop) | ~2.5 GB | not measured | not measured | [Report](eval/reports/Second-1.1-4B.md) |

In 1.1, 35% of training texts had a provably false sentence, which the models copied. For 1.2, the 27B teacher wrote new texts (two each for 8,000 prompts) and only those without a provably false sentence were kept (6,790 prompts). Reinforcement learning (GRPO) then penalized provably false sentences and empty ones that say nothing about the position, with a stricter second round for `2B`, and the 4-bit files now use importance-matrix compression. See [how 1.2 was trained](docs/TRAINING_1_2.md) and the [report](eval/reports/Second-1.2.md).

## Where it works

Second supports standard chess and Chess960 on **Lichess** (analysis boards, studies, and finished games) and **Chess.com** (finished live and daily games on both the game and game review pages, plus the analysis board with side variations). On Chess.com, studies/lessons/library, events and broadcasts, and bot games on the play page are not supported. Second is not affiliated with Lichess or Chess.com.

- **Chrome and Edge:** Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb). Lichess works without extra permissions; Chess.com access is optional. On a Chess.com page, click **Use Second on Chess.com** in the panel to grant access once, and you can revoke it anytime in your browser's extension settings.
- **Firefox:** Install from [Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/second-ai-chess-coach/). Desktop Firefox 153 or newer (not Firefox for Android). Second opens as a sidebar with the same engine, model, and lock (shortcuts: `Alt+Shift+J` opens it, `Alt+Shift+Q` explains the move); access to both sites is included at install and can be withdrawn per site. Firefox gives add-ons one processor thread, so writing takes longer: about 20 seconds on a laptop where Chrome needs 4 (measured with version 1.2).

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
- **Browser extension (`extension/`):** [GPLv3](extension/LICENSE) (bundles Stockfish, and the cburnett chess pieces by Colin M.L. Burnett, GPLv2+)
