# Second Extension Manual Browser QA (`v1.2.0`)

URL classification, fail-closed lock logic, HTTP 429 cooldowns, caching, move resolution, and UI state transitions are covered automatically by `cd extension && npm test`. Then run the browser checks (`node check.mjs` for Chrome and `node check-firefox.mjs` for Firefox in `media/tools/`; see [`media/tools/README.md`](../media/tools/README.md)). They load the built extension and check the lock and the engine result. Run this short checklist in real Chrome/Edge and Firefox before packaging a release to cover what jsdom cannot verify.

## 1. Load Unpacked Build (Chrome / Edge)

1. Run `cd extension && npm run build`.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → `extension/dist`.
3. Confirm **AI Chess Coach: Game Review for Lichess & Chess.com - Second** loads as version `1.2.0` with zero console/CSP errors.

## 2. Chrome / Edge Browser Checks

- **Lichess Live Game Lock & Overlay Cleanup:** Open a live Lichess game → red lock banner appears immediately, controls stay disabled, and any board arrow overlays from a previous tab are removed. Once the game ends, verify unlocking via `/game/export/{id}`.
- **Lichess DOM & Variation Tracking:** On `/analysis` and a public `/study/{id}`, step through mainline moves, ply `0`, and a side variation; confirm the move pill, board arrows, and explain shortcut (`Ctrl+Shift+9` on Windows, `Alt+Shift+E` on Linux and macOS) stay synced.
- **Chess960 Castling:** Open a finished Chess960 game on Lichess where a king that does not start on the e-file castles. Step to that move and explain it: the panel shows `O-O` or `O-O-O`, not a king move, and the best-move chip and the arrow match Stockfish. Then explain a normal king move in the same game.
- **Chess.com Permission Button (Chrome / Edge):** Open a Chess.com page before granting site access. Confirm Lichess works without it, the panel shows **Use Second on Chess.com**, clicking it opens the browser's permission prompt once, and taking access back in extension settings returns the prompt.
- **Chess.com Finished Live Game:** Open a finished live game on Chess.com (both the game page and its game review page). Confirm Second verifies the game, unlocks, tracks moves, and draws arrows cleanly.
- **Chess.com Finished Daily Game:** Open a finished daily game on Chess.com and confirm it unlocks and tracks moves as expected.
- **Chess.com Analysis Board & Side Variation:** Open the Chess.com analysis board, step through mainline moves and a side variation, and confirm the move pill, board arrows, and explain shortcut stay synced.
- **Chess.com Live Game Lock:** Open an active live game (and an unfinished daily game) on Chess.com → red lock banner appears immediately, controls stay disabled, and any arrows from a previous tab are removed.
- **Review Game:** Open a finished game of your own on Lichess and on Chess.com, and click **Review game**. The graph fills, the accuracy of both players appears, and a click on a move or on the graph moves the board there. Start a live game in another tab during a review: the panel locks and the review disappears. Close and reopen the panel: the review is back.
- **Practice:** On the analysis board of a reviewed game, click **Practice**. Play a bad move, a good move, and use **Hint** and **Show answer**. The arrows appear only on the position that they belong to. On Chess.com, in a Lichess study and on the page of a game that just ended, each position opens on Lichess's analysis board. Chess960 games there ask for the analysis board instead.
- **Old mistakes:** In Practice, use **Show answer** on a mistake. Set the clock of the computer a day ahead and open an empty analysis board. **Practice past mistakes (1)** appears, opens the position on lichess.org, and shows the same best move as the review. On a finished game it appears only after a practice, and it opens a new tab. Settings has **Delete game reviews**, which also deletes these mistakes.
- **Explanations without a model:** Clear cached weights in Settings. **Explain move** and **Longer** still show a text, and **Regenerate** leads to the download.
- **Real WASM Model Download:** Download the model and verify progress bar updates. The text on screen is written again by the model. Then explain a move, press **Longer**, and test clicking **Stop** and closing/reopening the side panel during **Writing...**.
- **Shortcuts:** `Ctrl+Shift+2` (Windows) or `Alt+Shift+S` (Linux and macOS) opens the panel. Check `chrome://extensions/shortcuts` after an update from `v1.1.1` or older: Chrome can keep the old keys.
- **Update from `v1.1.4`:** Load the `v1.1.4` build, download a model and rate one explanation. Replace the files with this build and reload. The browser shows no permission prompt and does not switch the extension off, and the settings and ratings are still there. The panel asks to update the model (the 1.1 file does not work with this version). After the download, the old file is gone and the browser storage of the extension holds one model. Lichess works at once, also on a page that was already open (`check-update.mjs` in `media/tools/` tests this), and Chess.com only after **Use Second on Chess.com**.
- **Resume:** Cancel a download halfway, close the panel, open it again. The button says **Resume download** and the progress starts where it stopped.
- **WebGPU (Windows):** Explain one move with WebGPU on and one with it off. Both finish. The badge in Settings shows the mode.
- **Feedback & Export:** Test thumbs up/down, **Export Ratings (JSON)**, and the `👎` GitHub Issue pre-filled report link.

## 3. Firefox Checks (Desktop Firefox 153+)

1. Run `cd extension && npm run build:firefox`.
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and choose `extension/dist-firefox/manifest.json`. Confirm **AI Chess Coach: Lichess & Chess.com - Second** (the short name, because Mozilla allows 45 characters) loads as version `1.2.0` with zero console/CSP errors.
3. Open and close the sidebar with the toolbar button, then open it with the shortcut (`Alt+Shift+J`) and verify the explain shortcut (`Alt+Shift+Q`). Both are the same on Windows, Linux, and macOS.
4. On a supported Lichess or Chess.com board, download a model and explain a move. Confirm progress updates, the explanation appears, and board arrows match the move.
5. Open a live game and confirm the sidebar locks immediately.

## Firefox Speed Measurements

One move with the `0.8B` model, measured on December 22, 2026 on one Linux laptop (Intel Core Ultra 7 255H) with Firefox 162 and Chrome. "First" is the first explanation after the model loads, "repeat" explains the same move again. Other programs were running, so the numbers are approximate.

| Setup | First token (first / repeat) | Speed | Whole answer (first / repeat) |
| :--- | :--- | :--- | :--- |
| Firefox, CPU, 1 thread | 7.7 s / 0.2 s | 17 tokens/s | 13.0 s / 5.4 s |
| Firefox, WebGPU (off by default on Linux) | 1.9 s / 0.5 s | 15 tokens/s | 7.8 s / 6.3 s |
| Chrome, CPU, 12 threads | 1.0 s / 0.05 s | 43 to 66 tokens/s | 3.0 s / 1.4 s |
