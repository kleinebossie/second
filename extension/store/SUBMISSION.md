# Browser Store Submission Guide

This guide covers submission to the Chrome Web Store (Sections 1 to 7) and Microsoft Edge Add-ons (Section 8).

## 1. Files to Upload

- **Extension package:** `extension/release/second-extension-v<version>.zip` (`npm run package` in `extension/`).
- **Store icon (`128x128`):** `extension/public/icons/icon128.png`.
- **Screenshots (`1280x800`, 5 slides, captured from the real extension with [`media/tools`](../../media/tools/README.md)):**
  - `extension/store/assets/screenshot-1-explanation-1280x800.png`
  - `extension/store/assets/screenshot-2-tactics-1280x800.png`
  - `extension/store/assets/screenshot-3-fair-play-lock-1280x800.png`
  - `extension/store/assets/screenshot-4-share-export-1280x800.png`
  - `extension/store/assets/screenshot-5-settings-1280x800.png`
- **Small promo tile (`440x280`):** `extension/store/assets/promo-small-440x280.png`.
- **Marquee promo tile (`1400x560`):** `extension/store/assets/promo-marquee-1400x560.png`.
- **Store text:** Copy from `extension/store/description.txt`.
- **Demo video (YouTube URL for slide #1):** Upload `media/second-demo-showcase.mp4` to YouTube, say in its description that the board is a local demo board, and paste the video URL into the Chrome Web Store listing media section.

## 2. Listing Metadata

- **Name:** `Second - Local AI Chess Coach for Lichess`
- **Summary / Short description:** `Free, open-source Lichess side panel for post-game review. Explains Stockfish in plain English locally. Off during live games.`
- **Category:** `Education` or `Productivity` (Edge: `Productivity`).
- **Language:** `English`
- **Homepage URL:** `https://kleinebossie.github.io/second`
- **Support URL:** `https://github.com/kleinebossie/second/issues`
- **Privacy Policy URL:** `https://github.com/kleinebossie/second/blob/main/docs/privacy.md`

## 3. Single Purpose Statement

Use this text in the Chrome Web Store **Privacy practices** tab:

> Second explains chess moves and positions on Lichess analysis boards, studies, and finished games using Stockfish and a local WebAssembly AI model.

## 4. Permission Justifications

Copy these answers when the store form asks why `manifest.json` requests each permission:

- **`sidePanel`:** Opens the side panel interface next to the Lichess board.
- **`storage`:** Saves local user settings (model, Cloud Eval, board arrows, auto-explain) and thumbs up/down ratings.
- **`unlimitedStorage`:** Caches the ~508 MB `Second-1.1-0.8B` (or ~1.2 GB `Second-1.1-2B`) GGUF model weights in browser storage after explicit user consent.
- **`activeTab`:** Reads the active Lichess tab URL to confirm that the page is an analysis board, study, or finished game before unlocking.
- **`scripting`:** Injects `content.js` and the read-only Lichess public API listener `lichessBridge.js` into already-open allowed Lichess tabs when the user opens the side panel without reloading the tab.
- **Host permission `https://lichess.org/*`:** Reads board moves from Lichess pages, verifies game completion via `/game/export/{id}`, and queries optional Lichess Cloud Eval.
- **Host permissions `https://huggingface.co/*`, `https://*.huggingface.co/*`, `https://*.hf.co/*`:** Downloads the `Second-1.1` GGUF model shards after user consent.

## 5. Privacy Practices (Data Use)

- **What data does the extension handle?** It reads the chess position, the moves and the address of the open Lichess page, and works on them on the user's computer. It sends two things, only to `lichess.org`: the position (FEN), when Cloud Eval is on (the default), and the ID of the open game, to check that it has finished. The game check comes from the Lichess page, so the browser can add the user's own Lichess cookies. Second does not read them. The developer receives nothing.
- **Remote code?** No. All JavaScript and WebAssembly files (`wllama.wasm`, `stockfish.wasm`) are bundled inside the zip package. Model weights are static GGUF data files, not executable code.
- **Data disclosures:** Select **Website content** and no other category. Google asks for disclosure [even when data stays on the user's device](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), and Second reads positions and moves from the Lichess page. Then certify the three statements: no sale of data, no unrelated use, no use for creditworthiness.

## 6. Reviewer Test Notes

Paste these notes in the **Reviewer notes** field:

> Second enforces a fail-closed fair-play lock. It stays disabled on live games and puzzles.
>
> To test:
> 1. Open `https://lichess.org/analysis` and open the Second side panel.
> 2. Confirm the fair-play lock stays hidden. Click **Download** (~508 MB) when prompted.
> 3. Play or select any move on the board, then click **Explain move**.
> 4. Open a live game or `https://lichess.org/training` to confirm the red lock banner disables analysis.

## 7. Submit to Chrome Web Store (Step 5)

1. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
2. If you do not have a developer account yet, pay the one-time $5 registration fee.
3. Open the existing Second item, then **Package** > **Upload new package**, and select `extension/release/second-extension-v1.1.2.zip`. Do not click **New Item**: that makes a second listing.
4. Fill in **Store listing**, **Privacy practices**, and **Distribution** (set visibility to **Unlisted** for quiet beta, or **Public**).
5. Submit for review.

## 8. Submit to Microsoft Edge Add-ons

Edge Add-ons policy 1.1.2 says a listing or extension [must not reference other browsers](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies). Keep "Chrome" out of every field. Since the Edge build of v1.1.2, the panel's review button opens the store the copy was installed from, so later versions can use one zip for both stores.

1. Open the [Partner Center Edge dashboard](https://partner.microsoft.com/dashboard/microsoftedge/overview). First time: **Create new extension**. Update: open the existing item, then **Packages**.
2. **Packages:** for v1.1.2, upload `extension/release/second-extension-v1.1.2-edge.zip`.
3. **Availability:** **Public**, all markets.
4. **Properties:** category **Education** if listed, otherwise **Productivity**. Website and support URLs from Section 2. Leave **Mature content** off.
5. **Privacy:** same answers as Sections 3 to 5, and the privacy policy URL from Section 2.
6. **Store listings > English:**
   - **Description:** the detailed description from `description.txt`, with "Chrome and Edge side panel" changed to "Microsoft Edge side panel".
   - **Extension logo:** `extension/store/assets/edge-logo-300x300.png`.
   - Tiles, screenshots, and video from Section 1. Turn off ads on the YouTube video.
   - **Search terms** (at most 7 terms and 21 words): `lichess`, `chess analysis`, `stockfish`, `chess coach`, `chess game review`, `ai chess`, `learn chess`.
7. **Publish**, then paste the notes from Section 6 in **Notes for certification**. Review takes up to seven business days.

## 9. Release Launch

After a store listing approves:

1. Upload all 5 `1280x800` screenshots and link the landing page (`https://kleinebossie.github.io/second`) in the CWS Developer Dashboard.
2. Follow the verified `v1.1` launch sequence in [`docs/RELEASE_PLAN.md`](../../docs/RELEASE_PLAN.md) (never cold-post to `r/chess` or Lichess main subforums).
