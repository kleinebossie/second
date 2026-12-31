---
license: apache-2.0
language:
- en
library_name: gguf
pipeline_tag: text-generation
base_model: joebos/Second-1.3-0.8B
base_model_relation: quantized
model_name: Second-1.3-0.8B-GGUF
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

# Second-1.3-0.8B-GGUF

`Q4_K_M` GGUF (`~510 MB`) of **Second-1.3-0.8B**, the local model of the Second browser extension. It runs with [`wllama`](https://github.com/ngxson/wllama) (WebAssembly) or `llama.cpp`. Code and Stockfish find the reason why a move is good or bad, and this model puts it into natural words. A text can still be wrong, so trust Stockfish for the evaluation, verdict and best move.

- **Try it without installing:** [web demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Chrome and Edge extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/second-local-ai-chess-coa/ddckghabjikodlmagijjaljbdcebeglb)
- **Site:** [kleinebossie.github.io/second](https://kleinebossie.github.io/second)
- **Full weights:** [joebos/Second-1.3-0.8B](https://huggingface.co/joebos/Second-1.3-0.8B)
- **Code and evaluation reports:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

## What it does

Since version 1.3, the model does not look for the reason of a move any more. Code and Stockfish do that, and write it down as short notes. The model only puts those notes into natural words. After that, code checks every move, square, piece, threat and evaluation in its text against the notes. When four tries fail, or when there is no model, the reader sees the text from code.

| Task | Input | Output |
| :--- | :--- | :--- |
| `say_it` | Notes about a move that was played | 1 to 4 sentences |
| `say_position` | Notes about a position and its best move | 1 to 3 sentences |
| `go_on` | Notes about the moves that follow | 2 to 5 sentences |

Without those notes and that check, this model is not useful. It cannot find chess facts itself.

## Results

| Blind test on 193 short texts | 1.2 | 1.3 |
| :--- | ---: | ---: |
| Texts with a false claim | 38% | 7% |
| Texts that give the real reason | 41% | 85% |
| Sounds like a human coach (1 to 5) | 3.2 | 3.9 |
| Preferred text (number of positions) | 44 | 145 |

An AI reviewer (Gemini 4 Neon) with an engine compared the texts on new positions, without knowing which version wrote them. Both versions used their default 0.8B model and their own check. These numbers are for the whole extension: the notes, the model and the check together. The text from code alone has fewer false claims (3%), but sounds much more like a machine (2.1). All texts are in the [report](https://github.com/kleinebossie/second/blob/main/eval/reports/Second-1.3.md).

The model gets a text through the check on the first try in 119 of 129 moves and 127 of 129 positions, and within four tries in 122 and 128. No strong human player rated the texts.

## Training

The model started from [`Second-1.2-0.8B`](https://huggingface.co/joebos/Second-1.2-0.8B). First it learned from texts by [Gemma 4 26B](https://huggingface.co/google/gemma-4-26B-A4B-it) (Apache 2.0). After that, it learned from its own texts with preference training (DPO): code and Gemma sorted them into good and bad ones. The details, the scripts and the limits are in [docs/TRAINING_1_3.md](https://github.com/kleinebossie/second/blob/main/docs/TRAINING_1_3.md).

## Run it with llama.cpp

```bash
llama-cli -hf joebos/Second-1.3-0.8B-GGUF --hf-file Second-1.3-0.8B-Q4_K_M.gguf -c 1536 --temp 0.0
```

The input looks like this, with the system message from [docs/prompt_format.md](https://github.com/kleinebossie/second/blob/main/docs/prompt_format.md) and without thinking:

```text
task: say_it
Black played Nec5, a blunder.
MAIN POINT: The move Nec5 is a blunder because it loses a knight. White takes the knight on c5 with Bxc5.
BETTER MOVE: The best move is Ndc5, which keeps the position about equal.
EVALUATION: White is now winning.
```

## Files

| File | Use |
| :--- | :--- |
| `Second-1.3-0.8B-Q4_K_M.gguf` | One file (`~510 MB`) for the browser and for `llama.cpp`. |

## Fair play and license

Second is for studying finished games. The extension locks on live games, puzzles and pages that it cannot verify ([`lock.ts`](https://github.com/kleinebossie/second/blob/main/extension/src/lock.ts)), and while you play a game in another Lichess or Chess.com tab of the same browser. It cannot see other browsers, phones or apps.

Apache License 2.0.
