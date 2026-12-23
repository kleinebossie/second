# Second Extension Manual Browser QA (`v1.1.2`)

URL classification, fail-closed lock logic, HTTP 429 cooldowns, caching, move resolution, and UI state transitions are covered automatically by `cd extension && npm test`. Then run the browser check (`media/tools/check.mjs`, see [`media/tools/README.md`](../media/tools/README.md)). It loads the built extension in Chrome and checks the lock and the engine result. Run this short checklist in real Chrome before packaging a Chrome Web Store release to cover what jsdom cannot verify.

## 1. Load Unpacked Build

1. Run `cd extension && npm run build`.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → `extension/dist`.
3. Confirm **Second - Local AI Chess Coach for Lichess** loads as version `1.1.2` with zero console/CSP errors.

## 2. Live Browser Checks

- **Live Game Fair-Play Lock & Overlay Cleanup:** Open a live Lichess game → red lock banner appears immediately, controls stay disabled, and any board arrow overlays from a previous tab are removed. Once the game ends, verify unlocking via `/game/export/{id}`.
- **Lichess DOM & Variation Tracking:** On `/analysis` and a public `/study/{id}`, step through mainline moves, ply `0`, and a side variation; confirm the move pill, board arrows, and explain shortcut (`Ctrl+Shift+9` on Windows, `Alt+Shift+E` on Linux and macOS) stay synced.
- **Real WASM Model Download & Streaming (`0.8B` / `2B`):** Clear cached weights in Settings, download a model, verify progress bar updates, stream a `Short` and `Longer` explanation, and test clicking **Stop** and closing/reopening the side panel mid-stream.
- **Shortcuts:** `Ctrl+Shift+2` (Windows) or `Alt+Shift+S` (Linux and macOS) opens the panel. Check `chrome://extensions/shortcuts` after an update from `v1.1.1`: Chrome can keep the old keys.
- **Update from `v1.1.1`:** With `2B` downloaded, the update keeps `2B` and does not download again. Without a finished download, the panel offers `0.8B`.
- **Resume:** Cancel a download halfway, close the panel, open it again. The button says **Resume download** and the progress starts where it stopped.
- **WebGPU (Windows):** Explain one move with WebGPU on and one with it off. Both finish. The badge in Settings shows the mode.
- **Feedback & Export:** Test thumbs up/down, **Export Ratings (JSON)**, and the `👎` GitHub Issue pre-filled report link.
