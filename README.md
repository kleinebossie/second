<p align="center">
  <img src="extension/store/assets/promo-marquee-1400x560.png" alt="Second explains why 3. e3 is a blunder, next to the board" width="100%" />
</p>

# Second

Second is a free, open-source browser side panel for Lichess and Chess.com. Stockfish computes the evaluation and best move, code works out why a move is good or bad, and a small AI model running in your browser (`wllama` WebAssembly) puts that into plain English. It runs on Chrome, Edge, and desktop Firefox (153 or newer), with no account, API key, or telemetry. **Review game** goes through a finished game with Stockfish, and **Practice** lets you replay your own mistakes.

[Try Web Demo (No Install)](https://huggingface.co/spaces/joebos/second-chess-demo) · [Site](https://kleinebossie.github.io/second) · [Install (Chrome / Edge)](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb) · [Firefox](https://addons.mozilla.org/firefox/addon/second-ai-chess-coach/) · [HF Collection](https://huggingface.co/collections/joebos/second-12-local-chess-move-explainers-6b2f8c683319fd33e8aa3847) · [Eval Reports](eval/reports/) · [Privacy](docs/privacy.md) · [Sponsor](SPONSORS.md)

<p align="center">
  <img src="media/second-demo-12s.gif" alt="Second explaining the blunder 3. e3 in the side panel, then locking on a live game" width="100%" />
</p>

> **Fair-play lock:** [`extension/src/lock.ts`](extension/src/lock.ts) locks first and unlocks only on analysis boards, Lichess studies, and confirmed finished Lichess or Chess.com games (requiring a finished flag and real result on Chess.com). Live games, unfinished daily or correspondence games, puzzles, broadcasts, unverified pages, and active boards (regardless of server response) stay locked. It also locks while you play in another Lichess or Chess.com tab of the same browser, without sending tab data anywhere. It cannot see other browsers, private windows without the extension, phones, or apps, so do not use Second during a game.

> **Accuracy:** Trust Stockfish for the score, verdict, and best move. Code finds the reason with the board and short Stockfish searches, and the AI model only puts it into other words. When its text does not match the facts ([`coachCheck.ts`](extension/src/core/coachCheck.ts)), or when there is no model, you see the text from code. Details can still be wrong. In our [blind test](eval/reports/Second-1.3.md), 7% of the short texts had a false claim, against 38% in version 1.2.

## Example

Black played 5... Bb7, and Stockfish calls it a blunder. Code finds the reason and writes it down:

> The move Bb7 is a blunder because it loses the queen for a bishop. The queen on d8 was already under attack, and White takes it with Bxd8. White is now winning. The best move is Be7, which offers a bishop trade, stops the threat of Bxd8 and keeps the position about equal.

The model says it like a person would, and code checks that nothing changed:

> That Bb7 move just hangs the queen for a bishop after White plays Bxd8. The queen on d8 was already targeted, so White is winning. Be7 was better to offer a trade, stop that threat, and keep it equal.

## Models

The extension uses one model, [`Second-1.3-0.8B`](https://huggingface.co/joebos/Second-1.3-0.8B-GGUF) (`Q4_K_M`, ~510 MB), and there is nothing to choose. It is optional: without it, you see the text from code.

| Blind test on 193 short texts | 1.2 | 1.3 |
| :--- | ---: | ---: |
| Texts with a false claim | 38% | 7% |
| Texts that give the real reason | 41% | 85% |
| Sounds like a human coach (1 to 5) | 3.2 | 3.9 |
| Preferred text (number of positions) | 44 | 145 |

An AI reviewer (Gemini 4 Neon) with an engine compared the texts on new positions, without knowing which version wrote them. Both versions used their default 0.8B model and their own check.

The model learned from texts by Gemma 4 26B (Apache 2.0) and then from its own mistakes, with preference training (DPO). See [how 1.3 was trained](docs/TRAINING_1_3.md) and the [report](eval/reports/Second-1.3.md). Older models stay on Hugging Face: [`Second-1.2-0.8B`](https://huggingface.co/joebos/Second-1.2-0.8B-GGUF) and [`Second-1.2-2B`](https://huggingface.co/joebos/Second-1.2-2B-GGUF) ([report](eval/reports/Second-1.2.md)), and [`Second-1.1-4B`](https://huggingface.co/joebos/Second-1.1-4B-GGUF) for desktop programs ([report](eval/reports/Second-1.1-4B.md)). They need another prompt than 1.3.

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
