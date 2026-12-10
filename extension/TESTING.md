# Second Extension Manual Browser QA (`v1.1.0`)

URL classification, fail-closed lock logic, HTTP 429 cooldowns, caching, move resolution, and UI state transitions are covered automatically by `cd extension && npm test`. Run this short checklist in real Chrome before packaging a Chrome Web Store release to cover what jsdom cannot verify.

## 1. Load Unpacked Build

1. Run `cd extension && npm run build`.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → `extension/dist`.
3. Confirm **Second - Local AI Chess Coach for Lichess** loads as version `1.1.0` with zero console/CSP errors.

## 2. Live Browser Checks

- **Live Game Fair-Play Lock & Overlay Cleanup:** Open a live Lichess game → red lock banner appears immediately, controls stay disabled, and any board arrow overlays from a previous tab are removed. Once the game ends, verify unlocking via `/game/export/{id}`.
- **Lichess DOM & Variation Tracking:** On `/analysis` and a public `/study/{id}`, step through mainline moves, ply `0`, and a side variation; confirm the move pill, board arrows, and `Alt+Shift+E` shortcut stay synced.
- **Real WASM Model Download & Streaming (`0.8B` / `2B`):** Clear cached weights in Settings, download a model, verify progress bar updates, stream a `Short` and `Longer` explanation, and test clicking **Stop** and closing/reopening the side panel mid-stream.
- **Feedback & Export:** Test thumbs up/down, **Export Ratings (JSON)**, and the `👎` GitHub Issue pre-filled report link.
