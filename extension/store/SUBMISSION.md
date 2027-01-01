# Browser Store Submission Guide

This guide covers submission to the Chrome Web Store (Sections 1 to 7), Microsoft Edge Add-ons (Section 8) and Firefox Add-ons (Section 9).

## 1. Files to Upload

- **Extension package:** `extension/release/second-extension-v<version>.zip` (`npm run package` in `extension/`). Firefox: `second-extension-v<version>-firefox.zip` (`npm run package:firefox`).
- **Store icon (`128x128`):** `extension/public/icons/icon128.png`.
- **Screenshots (`1280x800`, 5 slides, captured from the real extension with [`media/tools`](../../media/tools/README.md)):**
  - `extension/store/assets/screenshot-1-explanation-1280x800.png`
  - `extension/store/assets/screenshot-2-game-review-1280x800.png`
  - `extension/store/assets/screenshot-3-fair-play-lock-1280x800.png`
  - `extension/store/assets/screenshot-4-tactics-1280x800.png`
  - `extension/store/assets/screenshot-5-settings-1280x800.png`
- **Small promo tile (`440x280`):** `extension/store/assets/promo-small-440x280.png`.
- **Marquee promo tile (`1400x560`):** `extension/store/assets/promo-marquee-1400x560.png`.
- **Store text:** `extension/store/locales/<language>.txt`, one file per listing language. The name and short description come from `extension/public/_locales/`.
- **Demo video (YouTube URL for slide #1):** Upload `media/second-demo-showcase.mp4` to YouTube, say in its description that the board is a local demo board, and paste the video URL into the Chrome Web Store listing media section.

## 2. Listing Metadata

- **Name and short description:** read from the package. Store search weighs the name heavily: on December 22, extensions with 7 to 70 users were on the first page for "chess coach" because their name starts with it, and Second was not. Keep search words first and the brand last. Firefox gets `extNameShort`, because Mozilla allows 45 characters.
- **Category:** `Education`. It has fewer chess extensions than `Tools` or `Games`.
- **Languages:** choose each language in the listing's language menu and paste its file from `extension/store/locales/`. Screenshots are shared.
- **Homepage URL:** `https://kleinebossie.github.io/second`
- **Support URL:** `https://github.com/kleinebossie/second/issues`
- **Privacy Policy URL:** `https://github.com/kleinebossie/second/blob/main/docs/privacy.md`

## 3. Single Purpose Statement

Use this text in the Chrome Web Store **Privacy practices** tab:

> Second explains chess moves and positions on analysis boards, studies, and finished games on Lichess and Chess.com using Stockfish and a local WebAssembly AI model.

## 4. Permission Justifications

Copy these answers when the store form asks why `manifest.json` requests each permission:

- **`sidePanel`:** Opens the side panel interface next to the chess board.
- **`storage`:** Saves local user settings (Cloud Eval, board arrows, auto-explain), thumbs up/down ratings, game reviews, and the mistakes to practice again.
- **`unlimitedStorage`:** Caches the ~510 MB `Second-1.3-0.8B` GGUF model weights in browser storage after explicit user consent.
- **`activeTab`:** Reads the URL of the active Lichess or Chess.com tab to confirm that the page is an analysis board, study, or finished game before unlocking.
- **`scripting`:** Injects `content.js` and a page script (`lichessBridge.js` or `chesscomBridge.js`) into the open Lichess or Chess.com tab when the user opens the side panel. The page script reads the position on the board and steps through existing moves. It never plays a move.
- **Host permission `https://lichess.org/*`:** Reads board moves from Lichess pages, verifies game completion via `/game/export/{id}`, and queries optional Lichess Cloud Eval.
- **Optional host permission `https://www.chess.com/*`:** Requested only after the user clicks **Use Second on Chess.com**. Reads board moves from Chess.com pages, and asks `/callback/{live|daily}/game/{id}`, the address that the Chess.com board itself loads, if the open game has finished.
- **Host permissions `https://huggingface.co/*`, `https://*.huggingface.co/*`, `https://*.hf.co/*`:** Downloads the `Second-1.3-0.8B` GGUF model file after user consent.

## 5. Privacy Practices (Data Use)

- **What data does the extension handle?** It reads the chess position, the moves and the address of the open Lichess or Chess.com page, and works on them on the user's computer. It sends three things: the position (FEN) to `lichess.org`, when Cloud Eval is on (the default); the position of a mistake to `lichess.org`, when the user practices an old one, or one from a page where the pieces do not move, and its analysis board opens; and the ID of the open game to the site it is on (`lichess.org` or `www.chess.com`), to check that it has finished. The game check comes from the open page (on Lichess, the side panel sends it when the page does not answer), so the browser can add the user's own cookies for that site. Second does not read them. The developer receives nothing.
- **Remote code?** No. All JavaScript and WebAssembly files (`wllama.wasm`, the Stockfish files) are bundled inside the zip package. Model weights are static GGUF data files, not executable code.
- **Data disclosures:** Select **Website content** and no other category. Google asks for disclosure [even when data stays on the user's device](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), and Second reads positions and moves from the Lichess or Chess.com page. Then certify the three statements: no sale of data, no unrelated use, no use for creditworthiness.

## 6. Reviewer Test Notes

Paste these notes in the **Notes for certification** (Edge) and **Notes to reviewer** (Firefox) fields. For the **Test instructions** tab of the Chrome Web Store, use a shorter version:

> Second enforces a fail-closed fair-play lock. It stays disabled on live games and puzzles.
>
> To test:
> 1. Open `https://lichess.org/analysis` and open the Second side panel.
> 2. Confirm the fair-play lock stays hidden. Click **Download** (~510 MB) when prompted.
> 3. Play or select any move on the board, then click **Explain move**.
> 4. Open a live game or `https://lichess.org/training` to confirm the red lock banner disables analysis.
> 5. For Chess.com, open `https://www.chess.com/analysis`, click **Use Second on Chess.com** in the panel and accept the browser's question (Firefox asks for both sites at install). Then play a move on the board and explain it. `https://www.chess.com/puzzles` stays locked.
> 6. While the panel is open on a board, it also runs a small check inside other open Lichess and Chess.com tabs (the `scripting` permission) to see if the user is playing a game there. If so, it locks. The result stays in the browser.
> 7. For the game review, open any finished game, for example from `https://lichess.org/games/search`, and click **Review game**. This needs no download. Then click **Practice**. If the pieces on the page cannot be moved, Practice opens the position on `https://lichess.org/analysis`.

## 7. Submit to Chrome Web Store (Step 5)

1. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
2. If you do not have a developer account yet, pay the one-time $5 registration fee.
3. Open the existing Second item, then **Package** > **Upload new package**, and select `extension/release/second-extension-v<version>.zip`. Do not click **New Item**: that makes a second listing.
4. Fill in **Store listing**, **Privacy practices**, and **Distribution** (set visibility to **Unlisted** for quiet beta, or **Public**).
5. Submit for review.

## 8. Submit to Microsoft Edge Add-ons

Edge Add-ons policy 1.1.2 says a listing or extension [must not reference other browsers](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies). Keep "Chrome" and "Firefox" out of every field; messages in the panel name only the browser in use. Since the Edge build of v1.1.2, the panel's review button opens the store the copy was installed from, so later versions can use one zip for both stores.

1. Open the [Partner Center Edge dashboard](https://partner.microsoft.com/dashboard/microsoftedge/overview). First time: **Create new extension**. Update: open the existing item, then **Packages**.
2. **Packages:** upload the same zip as for Chrome. Only v1.1.2 had its own Edge zip.
3. **Availability:** **Public**, all markets.
4. **Properties:** category **Education** if listed, otherwise **Productivity**. Website and support URLs from Section 2. Leave **Mature content** off.
5. **Privacy:** same answers as Sections 3 to 5, and the privacy policy URL from Section 2.
6. **Store listings > English:**
   - **Description:** `extension/store/locales/en.txt`. Edge also requires a description and a logo for every other language in the package; use **Duplicate** for the images.
   - **Extension logo:** `extension/store/assets/edge-logo-300x300.png`.
   - Tiles, screenshots, and video from Section 1. Turn off ads on the YouTube video.
   - **Search terms** (at most 7 terms and 21 words): `lichess`, `chess analysis`, `stockfish`, `chess coach`, `chess game review`, `ai chess`, `learn chess`.
7. **Publish**, then paste the notes from Section 6 in **Notes for certification**, without "(Firefox asks for both sites at install)". Review takes up to seven business days.

### Update from the command line

`extension/store/edge.mjs` does steps 2 and 7 through the [update API](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api). The store texts, images and privacy answers have no API: change those by hand in Partner Center, before `publish`.

```sh
node extension/store/edge.mjs check            # do the credentials work? changes nothing
node extension/store/edge.mjs upload extension/release/second-extension-v<version>.zip
node extension/store/edge.mjs publish <file with the notes for certification>
```

- **Agents: ask the owner before `upload` and before `publish`.** `publish` sends the version to all users once the review passes.
- It fails with `InProgressSubmission` while another version is in review. The API cannot show the review status; Partner Center does.
- The credentials are in `~/.local/share/second/edge-api.json` on the owner's laptop, never in the repository. The script warns 21 days before the API key expires. For a new key: Partner Center > **Publish API** > **Create API credentials**, then `edge.mjs save` with four files (client ID, API key, product ID, expiry date as `YYYY-MM-DD`), so no value ends up in a command or a chat.

## 9. Submit to Firefox Add-ons

Listed since v1.1.3 at [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/second-ai-chess-coach/). For an update, open the add-on in the [Developer Hub](https://addons.mozilla.org/developers/addons), choose **Upload New Version**, follow steps 1, 3 and 4, and paste the release notes and the notes to reviewer again. Change the description, screenshots and privacy policy on the product page. Steps 2 and 5 are for a first submission.

1. Make the two files. The code is bundled, so Mozilla [requires the source code](https://extensionworkshop.com/documentation/publish/source-code-submission/) with build steps ([`BUILDING.md`](../BUILDING.md)):

   ```bash
   (cd extension && npm run package:firefox)
   git archive -o extension/release/second-source-v<version>.zip HEAD extension core/ts LICENSE
   ```

2. Sign in with a Mozilla account and open [Submit a New Add-on](https://addons.mozilla.org/developers/addon/submit/distribution). Choose **On this site**.
3. Upload `second-extension-v<version>-firefox.zip`. Select **Firefox** only, not Firefox for Android.
4. Answer **Yes** to the source code question and upload `second-source-v<version>.zip`.
5. Fill in the listing:
   - **Name and summary:** read from the package.
   - **Description:** run `node extension/store/firefox-listing.mjs` and paste the texts from `extension/release/firefox-listing/`, one per language. They are the store texts with the Firefox shortcuts and without the sentence about the permission for Chess.com (Firefox asks for both sites at install).
   - **Categories:** **Games & Entertainment**. Mozilla has no education category.
   - **Support website, homepage and privacy policy:** Section 2. Mozilla asks for the policy text: paste `docs/privacy.md`.
   - **License:** GNU General Public License v3.0.
   - **Notes to reviewer:** Section 6, plus: `Build steps are in extension/BUILDING.md in the source archive. The add-on loads no remote code. The model is a GGUF data file from Hugging Face, downloaded after the user clicks Download.` Also explain the warnings that Mozilla's linter gives (`innerHTML`, `sidePanel`), with their current numbers.
6. Submit, then add the screenshots from Section 1 on the listing's edit page.

The package declares `websiteContent` as required data, because the board position goes to Lichess while Cloud Eval is on. Firefox shows this at install.

The add-on ID `second@kleinebossie.github.io` can never change after the first upload.

## 10. Release Launch

After a store listing approves:

1. Upload all 5 `1280x800` screenshots and link the landing page (`https://kleinebossie.github.io/second`) in the CWS Developer Dashboard.
2. Follow the verified `v1.1` launch sequence in [`docs/RELEASE_PLAN.md`](../../docs/RELEASE_PLAN.md) (never cold-post to `r/chess` or Lichess main subforums).
