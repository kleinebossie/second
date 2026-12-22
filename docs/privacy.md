# Privacy Policy (Second)

**Last updated:** December 21, 2026

## 1. No Data Collection

Second has no telemetry, analytics or user accounts. The developer receives no data from the extension.

## 2. Local Processing

Stockfish and the language model run on your device, in WebAssembly or WebGPU inside your browser. To explain a move, Second reads the position, the moves and the address of the open Lichess page. Your games and explanations are never sent to an AI server.

## 3. Network Requests

Second makes three types of network requests:

1. **Model download (`huggingface.co`, `hf.co`):** After you click Download, Second fetches the model (~508 MB for `0.8B`, ~1.2 GB for `2B`) and stores it in your browser.
2. **Game check (`lichess.org/game/export/...`):** When you open a Lichess game, Second asks Lichess if the game has ended. For finished games it also reads the moves, player names and opening. The request normally comes from the Lichess page. If that page does not answer, the side panel sends it. In both cases your browser can include your Lichess cookies. Second does not read those cookies.
3. **Lichess Cloud Eval (`lichess.org/api/cloud-eval`):** Sends the board position to Lichess to look up an evaluation. This is on by default. If you turn it off in Settings, Second uses only the local Stockfish.

## 4. Local Storage

Second stores this data in your browser:

- Your settings.
- Your ratings, with the position, move and explanation. You can export them in Settings.
- Up to 120 recent explanations, so you can open them again without waiting.
- The downloaded model. You can delete it in Settings.

If you remove the extension, your browser deletes all of this data.

## 5. Reports You Choose to Send

If you click a report button, Second opens a GitHub page in a new tab. For a bad explanation, the page address contains the position, move, model and explanation text. GitHub receives that address when the page opens. The issue becomes public only if you submit it.

## 6. Fair Play

Second works only on analysis boards, studies and finished Lichess games. It is off during live games, puzzles and broadcasts.

The lock checks the tab next to the side panel. It does not check your other tabs or windows. If you have a live game open in one of them, do not use Second until that game ends.
