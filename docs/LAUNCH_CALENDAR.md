# Second `v1.1` Personal Launch Calendar (Dec 2, 2026 -> Jan 14, 2027)

> **Launch `T+0`:** **Thursday, Dec 17, 2026** (Show HN launched with low views / zero CWS spike; plan revised Dec 21 around verified organic CWS traction and zero-larp channels).
> **Full strategy & copy guardrails:** [`docs/RELEASE_PLAN.md`](RELEASE_PLAN.md)
> **Verified CWS Diagnostic (Nov 20 - Dec 19, 2026):**
> - **Store views:** `89` real page views (`~60` in last 12 days).
> - **Installs:** `823` total, ~88% Romania bot scrapers (flat 25-29/day), leaving `~32` real human installs (`~36%` page-to-install conversion).
> - **Active users & churn:** `13` organic WAU (climbing from 2-3 in late Nov; US 58%, PH ~13%, Windows 37%) and `19` real uninstalls (`~59%` churn), with **`16/19` (84%) of uninstalls on Windows**. Action: fix Windows performance/polish and default onboarding to `0.8B` in `v1.1.2`; defer Microsoft Edge Add-ons until after `v1.1.2`.
> **Verified frozen `testset-1.1` stats (`320` items, Reward v3 + `gemini-3.8-flash` judge):**
> - **`Second-1.1-0.8B` (Fast):** `2.81%` hard-fail (`9/320`), `0.9519` mean reward, `99.48%` verdict accuracy, `100.0%` length-in-band, `3.54/5.0` rubric.
> - **`Second-1.1-2B` (Recommended):** `2.81%` hard-fail (`9/320`), `0.9530` mean reward, `100.0%` verdict accuracy, `100.0%` length-in-band, `3.60/5.0` rubric (`119W-122L-79T` / `49.53%` LC-WR vs `0.8B`).
> - **`Second-1.1-4B` (Performance):** `3.75%` hard-fail (`12/320`), `0.9418` mean reward, `99.44%` verdict accuracy, `100.0%` length-in-band, `3.75/5.0` rubric (`155W-88L-77T` / `60.49%` LC-WR vs `2B`).

---

## At-a-Glance Runway

| Phase | Dates | Core Goal | Hard Exit Gate |
| :--- | :--- | :--- | :--- |
| **A1 - Build & Export** | Wed Dec 2 - Mon Dec 7 | Train `4B` (+ Gemini Judge), export `2B`/`0.8B`/`4B`/`27B` to HF, ship UX/demo upgrades, record GIF/video | `2B`, `0.8B`, `4B` (+ `27B`) live on HF; Demo Space updated |
| **A2 - Store & Peer Check** | Tue Dec 8 - Thu Dec 10 | Submit CWS `v1.1.0`, Lichess Discord + LiChess Tools check, GitHub Pages | CWS `v1.1.0` submitted |
| **A3 - Pre-Flight & Polish** | Fri Dec 11 - Wed Dec 16 | Demo Space upgrade, benchmark dataset, AlternativeTo, CWS `v1.1.1` live | **CWS `v1.1.1` LIVE** + Demo Space ready |
| **B - Initial Launch & Audit** | Thu Dec 17 - Sun Dec 20 | `Show HN` launched Dec 17 (low views); skipped rest of old Phase B & pivoted to organic CWS/HF audit | Real traction diagnosed (13 WAU, 84% Windows churn) |
| **C1 - Passive Compounding & Break** | Mon Dec 21 - Sun Jan 3 | Ship ASO, SEO, HF/Demo conversion fixes, YouTube slide #1, Lichess support home, then true rest | Passive funnels live over Christmas; zero burnout |
| **C2 & D - Windows `v1.1.2` & Chess Wave** | Mon Jan 4 - Thu Jan 14 | Ship Windows perf + `0.8B` default (`v1.1.2`), Lichess Blog+Study, Dutch/TU Delft wave, chess Substacks/creators, Dev.to tail | Done before **Tata Steel (Jan 15)** & **Q2 Exams (Jan 18)** |

---

## Phase A1 - Build, Export & Assets (`Wed Dec 2 - Mon Dec 7`)

### Completed (`Nov 22 - Dec 3`)
- [x] Trained `Second-1.1-27B` teacher on Colab A100 and distilled `6,087` verified student training rows (`91.4%` prompt pass rate, `0.28%` illegal moves) using 4-bit AWQ + native `vLLM` LoRA on a 24 GB L4.
- [x] Trained & evaluated `Second-1.1-0.8B`, `Second-1.1-2B`, and `Second-1.1-4B` on frozen `eval/testset-1.1.jsonl` (`320` items, Reward v3).
- [x] Ran debiased `gemini-3.8-flash` (`thinkingBudget: 0`) rubric + swap-consistent pairwise evaluation across `0.8B` (`3.54/5`), `2B` (`3.60/5`), and `4B` (`3.75/5`, `155W-88L-77T` / `60.49%` LC-WR vs `2B`), saved all reports to `eval/reports/` & `eval/results/`, and updated [`docs/RELEASE_PLAN.md`](RELEASE_PLAN.md).

### Thu Dec 3 (`HF Export & Extension Verification`)
- [x] Reload `extension/dist/` in `chrome://extensions` and verify the `window.lichess` bridge on `/analysis`, `/study/` (Share tab closed), and live game lock.
- [x] Export & quantize to Hugging Face (`Q4_K_M` GGUFs + merged/LoRA weights):
  - `joebos/Second-1.1-2B-GGUF` (3 shards `<= 512 MB`, `1.20 GB`, `3.0%` hard-fail)
  - `joebos/Second-1.1-0.8B-GGUF` (`510 MB`, `3.0%` hard-fail)
  - `joebos/Second-1.1-4B-GGUF` (`2.55 GB`, `1.0%` hard-fail, desktop/local GGUF + 7 shards)
  - Plus `Second-1.1-27B` LoRA adapter + `0.8B` / `2B` / `4B` merged text-only safetensors repos.

### Thu Dec 3 - Fri Dec 4 (`Extension v1.1.0 & Demo Space Polish`)
- [x] Point [`extension/src/runtime/modelMetadata.ts`](../extension/src/runtime/modelMetadata.ts) to `Second-1.1-2B-GGUF` and `Second-1.1-0.8B-GGUF`; re-enable the `0.8B` fast/weak-device selector in [`extension/sidepanel.html`](../extension/sidepanel.html) and [`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts) (auto-selecting `0.8B` when `isWeakDevice === true`).
- [x] Add two small high-leverage loops in [`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts):
  - [x] Upgrade Copy (`C`) with **Lichess Study (`{ ... }`)** and **Discord Share Card** (move + verdict + FEN + toggleable subtle Second link).
  - [x] Add inline thumbs-down prompt (`Saved locally. Export & share on GitHub to fix in v1.2 ->`) + neutral, non-gated CWS review prompt after 10th explanation (`[Leave Review]` `[Report Bug]` `[Dismiss]`).
- [x] Add `.github/ISSUE_TEMPLATE/bad_explanation.yml` + pin two GitHub tracker issues (`Chess.com DOM support tracker` and `Firefox Sidebar port tracker`).
- [x] Swap [`demo_space/static/src/presets.ts`](../demo_space/static/src/presets.ts) to real `Second-1.1-2B` outputs, run `node demo_space/static/build.js`, and push `demo_space/dist_static/` to `joebos/second-chess-demo`.

### Sat Dec 5 - Mon Dec 7 (`Rewrite Store Copy, Media, Packaging & QA`)
- [x] **Rewrite in your own voice:** CWS description rewritten by hand (0% AI on Pangram) & `SUBMISSION.md` updated to `v1.1.0`.
- [x] Record the **12-second looping GIF/WebM** (`dev_096` `26. gxf4` blunder -> live `Second-1.1-2B` explanation + `Rxe8+` arrow -> tab switch to live game red Fair-Play Lock) per [`RELEASE_PLAN.md` §5.4](RELEASE_PLAN.md#54-visual-storyboards-anchored-to-verified-repo-positions).
- [x] Record the **60-second demo video** (`media/second-demo-showcase.mp4`: `dev_096` Beginner -> `test_301` Club -> Settings offline toggle -> Fair-Play Lock).
- [x] Bump version to `1.1.0` in [`extension/manifest.json`](../extension/manifest.json) & [`extension/package.json`](../extension/package.json), run `cd extension && npm run build && npm test && npm run package`, and verify extension.

---

## Phase A2 - Store Submission & Trust Prep (`Tue Dec 8 - Thu Dec 10`)

- [x] **Submitted early (Dec 3):** Submitted `extension/release/second-extension-v1.1.0.zip` to the **Chrome Web Store**.
- [x] **Wed Dec 9:** Asked in Lichess Discord **`#lichess-api-support`** to sanity-check `/game/export/{id}` & Cloud Eval rate-limit hygiene - confirmed (*"That's reasonable yes"*).
- [x] **Wed Dec 9:** Tested side-by-side compatibility with **LiChess Tools** in Chrome (`/analysis`, `/study/`, finished game) - works cleanly with zero errors.
- [x] **Thu Dec 10:** Rewrote & published single-page **GitHub Pages** site (`kleinebossie.github.io/second`), top-of-fold [`README.md`](../README.md), and HF Model Card intros (cross-linking HF, Static Demo Space, GitHub, and CWS).
- [x] **Thu Dec 10:** **HF Graph & GitHub Discovery Polish:** added `models:` & `tags:` YAML to [`demo_space/static/README.md`](../demo_space/static/README.md), added `base_model_relation` + tested `llama-cli -hf` snippet to all 7 model cards, created public HF Collection for `Second-1.1`, uploaded [`social-preview-1280x640.png`](../extension/store/assets/social-preview-1280x640.png), set Homepage (`https://kleinebossie.github.io/second`), and added GitHub repo Topics.

---

## Phase A3 - Pre-Flight & Polish (`Fri Dec 11 - Wed Dec 16`)

- [x] **Fri Dec 11 - Sun Dec 13:** Submitted free listing on **AlternativeTo** (`alternativeto.net`, Open Source / Chrome Extension, mapped as alternative to DecodeChess & Chess.com).
- [x] **Fri Dec 11:** Packaged and submitted **`v1.1.1`** (`second-extension-v1.1.1.zip` with polished UI, board overlay hardening, and Demo Space `#fen=&move=` Discord share links), uploaded all 5 new `1280x800` screenshots, and pointed CWS Homepage URL to `https://kleinebossie.github.io/second`.
- [x] **Fri Dec 11 - Tue Dec 15:** **Static Demo Space Shareability Upgrade:** added `#preset=` / `#fen=&move=` hash deep-links + "Copy Position Link", exposed `Second-1.1-0.8B` (~508 MB) alongside `2B`, added `og:*` tags + CWS install button, and pushed `joebos/second-chess-demo`.
- [x] **Fri Dec 11 - Tue Dec 15:** **Published Verifiable-RL Benchmark Dataset (`joebos/second-chess-bench-1.1`) + `CITATION.cff`:** Apache 2.0 HF Dataset with verified redistributable splits, cross-linked `datasets:` in all 7 model cards, and added root `CITATION.cff`.
- [x] **Wed Dec 16:** **Pre-Flight Verified:** CWS `v1.1.1` live (Dec 12), Demo Space clean on mobile & desktop (Dec 12), and GitHub Release `v1.1.1` published (Dec 12).

---

## Phase B - Initial Launch & Traction Audit (`Thu Dec 17 - Sun Dec 20`)

### Thu Dec 17 - Sun Dec 20 (`Show HN & Diagnostic Pivot`)
- [x] **Thu Dec 17:** Submitted **`Show HN`** + maker comment (received almost no views and zero CWS spike; skipped the remaining old Phase B items due to fatigue and the `r/LocalLLaMA` karma/contribution gate).
- [x] **Sun Dec 20 - Mon Dec 21:** Completed CWS & HF traction audit: confirmed `13` real organic CWS WAU (`89` real store views, `~32` real installs after filtering Romania bot scrapers, `~36%` conversion, `19` real uninstalls with **`84%` on Windows**), separated real HF humans (`~50-250`) from `mradermacher`/bot amplification (`~18.8k`), and shifted to a zero-larp, low-burnout plan.

---

## Phase C1 - Passive Compounding & Holiday Break (`Mon Dec 21 - Sun Jan 3`)

### Mon Dec 21 (`Local Repo Funnel & ASO Fixes - Completed Locally`)
- [x] **Mon Dec 21:** Patched Demo Space & HF cards locally: added all `mradermacher/Second-*` and missing `joebos/Second-*` repos to `models:` in [`demo_space/static/README.md`](../demo_space/static/README.md), added bottom CWS install CTA + Chess.com PGN paste tip in [`demo_space/static/index.html`](../demo_space/static/index.html) and rebuilt `demo_space/dist_static/`, removed `- reinforcement-learning` from `tags:` in `export/model_cards/`, and added a v1.1 redirect banner to `Second-1.0-2B*`.
- [x] **Mon Dec 21:** Updated landing page SEO & CWS copy locally: added `sitemap.xml` and `robots.txt` generation in [`site/build.py`](../site/build.py), updated [`site/index.html`](../site/index.html) title/H1/JSON-LD (`SoftwareApplication`) + Chess.com PGN tip, and updated [`extension/store/description.txt`](../extension/store/description.txt) (ASD-STE100 voice with high-intent CWS keywords).

### Mon Dec 21 - Wed Dec 23 (`Manual Pushes & Zero-Stress Seeding - ~2 hrs total`)
- [x] **Mon Dec 21:** Pushed git updates (`site/` live on GitHub Pages), pushed `demo_space/dist_static/` to HF Space (`joebos/second-chess-demo`), and synced 6 updated `export/model_cards/` to HF Hub. GitHub Release `v1.1.1` was already published on Dec 12.
- [ ] **Mon Dec 21 - Wed Dec 23:** Submit `https://kleinebossie.github.io/second/sitemap.xml` in Google Search Console.
- [ ] **Mon Dec 21 - Wed Dec 23:** Upload `media/second-demo-showcase.mp4` (46s) to YouTube with a plain, searchable title (*"Second: Free local Stockfish move explainer for Lichess"*), note in the description that the board is a local demo board, paste the YouTube URL into CWS Dashboard (playable Slide #1), and paste updated [`extension/store/description.txt`](../extension/store/description.txt) into CWS Detailed Description (no extension zip rebuild needed). Until `v1.1.2` is live, use `extension/release/cws-detailed-description-v1.1.1.txt` (`Alt+Shift+S/E` and `2B` as default).
- [ ] **Mon Dec 21 - Wed Dec 23:** Post a brief helpful HF Community note/PR on `mradermacher/Second-1.1-{4B,2B,0.8B}-GGUF` flagging the `reinforcement-learning` -> `text-generation` tag fix and noting the Stockfish prompt + free Demo Space/extension.
- [ ] **Mon Dec 21 - Wed Dec 23:** Lichess housekeeping: create `Second Chess Coach Users` Team + Team Forum (compliant support home), send 3-line courtesy notice via `lichess.org/contact`, and send 1 polite factual note to **CyberShredder**'s Open-Source Chess Software List (`lichess.org/@/CyberShredder/blog/open-source-chess-software-list/viWFcTCo`).
- [ ] **Mon Dec 21 - Wed Dec 23:** *(Optional, 20 min)* Check repo criteria first and open clean PRs to `torch2424/made-with-webassembly`, `awesome-chess`, or `awesome-local-ai` only where Second qualifies.

### Thu Dec 24 - Sun Jan 3 (`Christmas / New Year Break - True Rest`)
- [ ] **Dec 24 - Jan 3:** True rest. Zero cold outreach, zero blog/Reddit launches, zero code pushes. Optional 5-min glance at GitHub Issues & CWS reviews every 3-4 days.

---

## Phase C2 & D - Windows `v1.1.2`, Chess Wave & Pre-Exam Wrap (`Mon Jan 4 - Thu Jan 14`)

*(Finished before **Tata Steel Chess starts Fri Jan 15** and **TU Delft Q2 exams start Mon Jan 18**.)*

### Mon Jan 4 - Wed Jan 6 (`Windows v1.1.2 Fix & Lichess Native Content`)
- [ ] **Jan 4 - Jan 6:** *(Code prepared Dec 21 on branch `release/v1.1.2`; left: Windows smoke test, merge, CWS submit, then re-sync HF model cards and Demo Space labels.)* Fix Windows performance/polish (addressing 84% Windows uninstall churn) and ship **`v1.1.2`** to CWS: make `Second-1.1-0.8B` the default onboarding model, show the feedback prompt at most twice, and only after a thumbs-up or a copy (`[Write a review]` `[Report a bug]` `[No thanks]` in [`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts)), and update [`extension/manifest.json`](../extension/manifest.json) short description (126 chars).
- [ ] **Jan 6:** *(After `v1.1.2` is live, 15-min hard cap)* Retry Microsoft Partner Center once for **Microsoft Edge Add-ons**; drop immediately if account verification is still blocked.
- [ ] **Jan 4 - Jan 6:** Publish 100% human-written **Lichess Community Blog** (`lichess.org/blog`) paired with an interactive public **Lichess Study** (5-10 quiet middlegame mistakes explained using `{ ... }` annotations hand-edited by Joe, with one subtle credit line; zero main-forum spam).

### Tue Jan 5 - Fri Jan 8 (`Dutch / TU Delft Wave & Adult-Improver Creators`)
- [ ] **Jan 5 - Jan 8:** **Dutch / TU Delft home-field push (ahead of Tata Steel Jan 15):** Send 3-4 short Dutch emails to **Uknighted** (`uknighted.info@gmail.com`), **Delftse Schaakclub** (`secretaris@delftseschaakclub.nl`), **Schaaksite.nl** (`redactieschaaksite@gmail.com`), and **TU Delta** (`s.m.bonger@tudelft.nl` / `delta@tudelft.nl`).
- [ ] **Jan 5 - Jan 8:** **Personalized chess outreach (pick top 6-8, 3-4 human sentences each):**
  - [ ] Adult-improver Substacks & micro-YouTubers: **Dan Bock** (*The Chess Improvement Lab*), **FM Nate Solon** (*Zwischenzug*), **FM Dalton Perrine** (*Chess Chatter*), **CM Can Kabadayi** (*Dr. Can's Chess Clinic*).
  - [ ] Core chess ecosystem: **Perpetual Chess** (`ben@perpetualchesspod.com`), **ChessTech** (`cs@chesstech.org` / `sl@chesstech.org`), **En Croissant** Discord (`discord.com/invite/tdYzfDbSSW`), **ChessDojo** / `NoseKnowsAll`, **IM Andras Toth** (`ChessCoach Andras`), **GM Noel Studer** (`Next Level Chess`), and **Siderite** peer check.
- [ ] **Jan 7 - Jan 8:** **Accessibility Check (`NSVG`):** Run a 15-20 min manual QA on `/analysis` with Lichess Blind Mode (NVUI) + keyboard/screen reader. *Only if clean*, send 1 humble Dutch email to **NSVG** (`info@nsvg.nl` / `webmaster@nsvg.nl`).

### Wed Jan 6 - Sun Jan 10 (`Low-Energy Dev Tail - Optional`)
- [ ] **Jan 6 - Jan 8:** Publish 1 technical **Dev.to** writeup (*Qwen 3.5 + Stockfish dual-WASM in Chrome MV3 + GRPO verifiable rewards*, free replacement for PRO-gated HF Community Blog), then reuse that link for:
  - [ ] **WebAssembly Weekly** (`wasmweekly.news`), **Simon Willison** (`contact@simonwillison.net`), and **Changelog News** (`changelog.com/news/submit`).
  - [ ] **GitHub Discussions (`Show and tell`)** on `ggml-org/llama.cpp` and `niklasf/python-chess`.
  - [ ] **`r/chessprogramming`** technical devlog (and optional `r/WebAssembly` if energy permits).
  - [ ] *(Optional, 2 min)* Polite email to `hn@ycombinator.com` asking to add the Dec 17 `Show HN` (or new Dev.to post) to the **HN Second-Chance Pool**.
- [ ] **Jan 8 - Jan 10:** *(Optional, 30 min)* Upload a 2-min YouTube walkthrough (*"Analyzing a Chess.com PGN locally with Second"*).

### Mon Jan 11 - Thu Jan 14 (`Wrap-Up Before Tata Steel & Q2 Exams`)
- [ ] **Jan 11 - Jan 14:** Ship any `v1.1.x` hotfix for chess-wave bug reports.
- [ ] **Jan 11 - Jan 14:** Ingest community-submitted `second_ratings_*.json` files via `eval/build_eval_v1_1.py --ratings-files ...` and publish a short *"What thumbs-down reports caught"* update on GitHub Discussions & Sponsors.
- [ ] **Jan 11 - Jan 14:** Check thumbs-up counts on the pinned **Chess.com** vs. **Firefox** tracker issues to lock post-exam `v1.2` priority.
- [ ] **Jan 15:** Pause active marketing during **Tata Steel Chess (Jan 15)** and **TU Delft Q2 exams (Jan 18-29)**.

---

## Quick Do-Not-Do & Dropped Channels (Crossed Off Guilt-Free)
- **Never post launch promos to (banned / rule-violating):** `r/chess` (modmail confirmed no self-promo, no exceptions), `r/lichess` (explicit ban on AI-reliant self-promo tools), `r/chessbeginners` (permaban), `r/opensource` (AI ban), `r/TournamentChess`, `r/AnarchyChess`, `Lichess Feedback` / `General Chess Discussion`, Chess.com forums, `r/MachineLearning` main feed, or a new `Lobste.rs` account.
- **Dropped completely (gated, paywalled, or poor ROI):** `r/LocalLLaMA` (karma/contribution gate; zero larping), Hugging Face Community Blog & HF Social Posts (60-day HF PRO paywall), `ngxson/wllama` Discussions (disabled on repo), `Product Hunt` (AI launch flood / high burnout), `Console.dev` / `TLDR AI` / `Latent Space` / `Bytes.dev` (poor fit or traction/paid gate), `Opera Add-ons` (untested / tiny share), `OpenAlternative` (months-long free waitlist), `r/SideProject` & `r/chrome_extensions` (low chess WAU / babysitting drag), CWS Featured badge self-nomination (retired Aug 2026), and mid/large Chess YouTubers (`ChessNetwork`, `Banzea`, `Hanging Pawns`, `Chess Vibes`).
- **Never:** solicit HN upvotes/comments, gate CWS reviews by rating, or publish AI-written prose on Lichess Blog.
