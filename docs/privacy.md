# Privacy Policy — Second

**Last updated:** December 3, 2026

## 1. No Data Collection

Second does not collect, store remotely, or sell personal data, browsing history, or user credentials. There is no telemetry or analytics.

## 2. Local Processing

Board analysis, fact extraction, and language model inference run locally in WebAssembly inside your browser. Chess games and generated commentary are never sent to external AI servers.

## 3. External Network Requests

Second makes only three types of network requests:

1. **Model weights (`huggingface.co` / `hf.co`):** After you click Download, the extension fetches quantized `Second-1.1` GGUF weights (~1.2 GB for `2B`, ~508 MB for `0.8B`) and caches them in browser storage.
2. **Lichess game check (`lichess.org/game/export/...`):** Confirms a game has ended before unlocking, and fetches finished game moves and opening metadata.
3. **Lichess Cloud Eval (`lichess.org/api/cloud-eval`):** Optional (on by default). Sends only the board FEN to check for a cached Lichess evaluation; falls back to local Stockfish if unavailable or disabled in Settings.

## 4. Local Storage

- Settings and thumbs-up/down ratings are stored locally via `chrome.storage.local`.
- Export ratings anytime via **Settings -> Export Ratings**.
- Remove cached model weights anytime via **Settings -> Delete Weights**.

## 5. Fair Play

Second works only on `/analysis`, `/study`, and finished Lichess games. Live games and puzzles are locked.
