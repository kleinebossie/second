# Second `v1.1` Personal Launch Calendar (Dec 2, 2026 → Jan 14, 2027)

> **Target `T+0`:** **Thursday, Dec 17, 2026** (`14:00–15:00 CET`).
> **Full strategy, copy & outreach details:** [`docs/RELEASE_PLAN.md`](RELEASE_PLAN.md)
> **Verified frozen `testset-1.1` stats (`320` items, Reward v3 + `gemini-3.8-flash` judge):**
> - **`Second-1.1-0.8B` (Fast):** `2.81%` hard-fail (`9/320`), `0.9519` mean reward, `99.48%` verdict accuracy, `100.0%` length-in-band, `3.54/5.0` rubric.
> - **`Second-1.1-2B` (Recommended):** `2.81%` hard-fail (`9/320`), `0.9530` mean reward, `100.0%` verdict accuracy, `100.0%` length-in-band, `3.60/5.0` rubric (`119W–122L–79T` / `49.53%` LC-WR vs `0.8B`).
> - **`Second-1.1-4B` (Performance):** `3.75%` hard-fail (`12/320`), `0.9418` mean reward, `99.44%` verdict accuracy, `100.0%` length-in-band, `3.75/5.0` rubric (`155W–88L–77T` / `60.49%` LC-WR vs `2B`).

---

## At-a-Glance Runway

| Phase | Dates | Core Goal | Hard Exit Gate |
| :--- | :--- | :--- | :--- |
| **A1 — Build & Export** | Wed Dec 2 – Mon Dec 7 | Train `4B` (+ optional Gemini Judge), export `2B`/`0.8B`/`4B`/`27B` to HF, ship UX/demo upgrades, record GIF/video | `2B`, `0.8B`, `4B` (+ `27B`) live on HF; Demo Space updated |
| **A2 — Store & Peer Check** | Tue Dec 8 – Thu Dec 10 | Submit CWS `v1.1.0`, Lichess Discord + Siderite check, GitHub Pages | CWS `v1.1.0` submitted (8–9 day review buffer) |
| **A3 — Delft Beta** | Fri Dec 11 – Wed Dec 16 | Quiet beta (`Uknighted` + DSC Mon Dec 14) → seed reviews & QA | **CWS `v1.1.0` LIVE** + 5–10 real reviews |
| **B — Tech Wave (`T+0`)** | Thu Dec 17 – Mon Dec 21 | `Show HN`, `r/LocalLLaMA`, `r/chessprogramming`, Wave 1 outreach + hotfix | `v1.1.1` clean before chess players arrive |
| **C1 — Holiday Lichess Wave** | Tue Dec 22 – Wed Dec 23 | Lichess Team + human-written Blog (zero main-forum spam) | Zero mod flags; holiday player organic growth |
| **Holiday Quiet Window** | Thu Dec 24 – Sun Jan 3 | Passive issue/review watch only (no cold outreach) | — |
| **C2 & D — Creators & `v1.2`** | Mon Jan 4 – Thu Jan 14 | Wave 2 podcasts/YouTubers & ratings ingestion | Done before **Tata Steel (Jan 15)** & **Q2 Exams (Jan 18)** |

---

## Phase A1 — Build, Export & Assets (`Wed Dec 2 – Mon Dec 7`)

### Completed (`Nov 22 – Dec 3`)
- [x] Trained `Second-1.1-27B` teacher on Colab A100 and distilled `6,087` verified student training rows (`91.4%` prompt pass rate, `0.28%` illegal moves) using 4-bit AWQ + native `vLLM` LoRA on a 24 GB L4.
- [x] Trained & evaluated `Second-1.1-0.8B`, `Second-1.1-2B`, and `Second-1.1-4B` on frozen `eval/testset-1.1.jsonl` (`320` items, Reward v3).
- [x] Ran debiased `gemini-3.8-flash` (`thinkingBudget: 0`) rubric + swap-consistent pairwise evaluation across `0.8B` (`3.54/5`), `2B` (`3.60/5`), and `4B` (`3.75/5`, `155W–88L–77T` / `60.49%` LC-WR vs `2B`), saved all reports to `eval/reports/` & `eval/results/`, and updated [`docs/RELEASE_PLAN.md`](RELEASE_PLAN.md).

### Thu Dec 3 (`HF Export & Extension Verification`)
- [x] Reload `extension/dist/` in `chrome://extensions` and verify the `window.lichess` bridge on `/analysis`, `/study/` (Share tab closed), and live game lock.
- [x] Export & quantize to Hugging Face (`Q4_K_M` GGUFs + merged/LoRA weights):
  - `joebos/Second-1.1-2B-GGUF` (3 shards `≤ 512 MB`, `1.20 GB`, `3.0%` hard-fail)
  - `joebos/Second-1.1-0.8B-GGUF` (`510 MB`, `3.0%` hard-fail)
  - `joebos/Second-1.1-4B-GGUF` (`2.55 GB`, `1.0%` hard-fail, desktop/local GGUF + 7 shards)
  - Plus `Second-1.1-27B` LoRA adapter + `0.8B` / `2B` / `4B` merged text-only safetensors repos.
- [x] **Start warm-up habit (Dec 2–16):** Leave 1–2 normal, zero-link chess comments every couple days on `r/chess` (or `r/lichess`) so your account meets `r/chess`'s participation rule. *(No warm-up needed for `r/LocalLLaMA` — open-source model releases are welcome directly as long as you write the post yourself.)*

### Thu Dec 3 – Fri Dec 4 (Extension `v1.1.0` & Demo Space Polish)
- [x] Point [`extension/src/runtime/modelMetadata.ts`](../extension/src/runtime/modelMetadata.ts) to `Second-1.1-2B-GGUF` and `Second-1.1-0.8B-GGUF`; re-enable the `0.8B` fast/weak-device selector in [`extension/sidepanel.html`](../extension/sidepanel.html) and [`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts) (auto-selecting `0.8B` when `isWeakDevice === true`).
- [x] Add two small high-leverage loops in [`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts):
  - [x] Upgrade Copy (`C`) with **Lichess Study (`{ ... }`)** and **Discord Share Card** (move + verdict + FEN + toggleable subtle Second link).
  - [x] Add inline `👎` prompt (`Saved locally. Export & share on GitHub to fix in v1.2 →`) + neutral, non-gated CWS review prompt after 10th explanation (`[Leave Review]` `[Report Bug]` `[Dismiss]`).
- [x] Add `.github/ISSUE_TEMPLATE/bad_explanation.yml` + pin two GitHub tracker issues (`Chess.com DOM support tracker` and `Firefox Sidebar port tracker`).
- [x] Swap [`demo_space/static/src/presets.ts`](../demo_space/static/src/presets.ts) to real `Second-1.1-2B` outputs, run `node demo_space/static/build.js`, and push `demo_space/dist_static/` to `joebos/second-chess-demo`.

### Sat Dec 5 – Mon Dec 7 (Rewrite Store Copy, Media, Packaging & QA)
- [x] **Rewrite in your own voice:** CWS description rewritten by hand (0% AI on Pangram) & `SUBMISSION.md` updated to `v1.1.0`.
- [x] Record the **12-second looping GIF/WebM** (`dev_096` `26. gxf4` blunder → live `Second-1.1-2B` explanation + `Rxe8+` arrow → tab switch to live game red Fair-Play Lock) per [`RELEASE_PLAN.md` §5.4](RELEASE_PLAN.md#54-visual-storyboards-anchored-to-verified-repo-positions).
- [x] Record the **60-second demo video** (`dev_096` Beginner → `test_301` Club → Settings offline toggle → Fair-Play Lock).
- [x] Bump version to `1.1.0` in [`extension/manifest.json`](../extension/manifest.json) & [`extension/package.json`](../extension/package.json), run `cd extension && npm run build && npm test && npm run package`, and verify extension.

---

## Phase A2 — Store Submission & Trust Prep (`Tue Dec 8 – Thu Dec 10`)

- [x] **Submitted early (Dec 3):** Submitted `extension/release/second-extension-v1.1.0.zip` to the **Chrome Web Store**!
- [x] **Wed Dec 9:** Asked in Lichess Discord **`#lichess-api-support`** to sanity-check `/game/export/{id}` & Cloud Eval rate-limit hygiene — confirmed (*"That's reasonable yes"*).
- [x] **Wed Dec 9:** Tested side-by-side compatibility with **LiChess Tools** in Chrome (`/analysis`, `/study/`, finished game) — works cleanly with zero errors.
- [x] **Thu Dec 10:** **Rewrite in your own voice** & publish: single-page **GitHub Pages** site (`kleinebossie.github.io/second`), top-of-fold [`README.md`](../README.md) (`RELEASE_PLAN.md` §5.5), and HF Model Card intros (cross-linking HF ↔ Static Demo Space ↔ GitHub ↔ CWS).
- [x] **Thu Dec 10:** **HF Graph & GitHub Discovery Polish:** add `models:` & `tags:` YAML to [`demo_space/static/README.md`](../demo_space/static/README.md) (re-push Space), add `base_model_relation` + tested `llama-cli -hf` snippet to all 7 model cards (skip untested `ollama` commands on sharded GGUF repos), create a public HF Collection for `Second-1.1` (models + Space + dataset), and in GitHub Settings upload [`social-preview-1280x640.png`](../extension/store/assets/social-preview-1280x640.png), set Homepage (`https://kleinebossie.github.io/second`), and add repo Topics (`chess`, `lichess`, `stockfish`, `chrome-extension`, `webassembly`, `wllama`, `gguf`, `qwen`, `grpo`, `local-llm`, `verifiable-rewards`).

---

## Phase A3 — Quiet Delft Beta & Pre-Flight (`Fri Dec 11 – Wed Dec 16`)

- [ ] **Fri Dec 11 – Sun Dec 13:** Once CWS `v1.1.0` approves, share the live CWS link quietly with **15–30 testers** (`Uknighted` TU Delft Discord, `v1.0` testers, friends). Ask for honest, unincentivized CWS reviews + `Export Ratings (JSON)`.
- [ ] **Fri Dec 11 – Sun Dec 13:** Submit free listing on **AlternativeTo** (`alternativeto.net`, Open Source / Chrome Extension, mapped as alternative to DecodeChess & Chess.com — slow free moderation queue).
- [ ] **Fri Dec 11 – Tue Dec 15:** **Static Demo Space Shareability Upgrade:** in [`demo_space/static/src/main.ts`](../demo_space/static/src/main.ts) & [`index.html`](../demo_space/static/index.html), add client-side `#preset=` / `#fen=&move=` hash deep-links + "Copy Position Link", expose `Second-1.1-0.8B` (~508 MB) alongside `2B`, and add `og:*` tags + CWS install button; re-push `joebos/second-chess-demo`.
- [ ] **Fri Dec 11 – Tue Dec 15:** **Publish Verifiable-RL Benchmark Dataset (`joebos/second-chess-bench-1.1`) + `CITATION.cff`:** Apache 2.0 HF Dataset with *only* verified redistributable splits ([`eval/testset-1.1.jsonl`](../eval/testset-1.1.jsonl), [`data/processed/rl_prompts_v1_1.jsonl`](../data/processed/rl_prompts_v1_1.jsonl), and `0.8B`/`2B`/`4B` test outputs — explicitly exclude the 28 `redistributable: false` items in `devset-1.1.jsonl`), cross-link `datasets:` in all 7 model cards, and add root `CITATION.cff`.
- [ ] **Mon Dec 14 (Evening):** Bring Second to **Delftsche Schaakclub (Koornmarkt 48G)** / `Uknighted` club night — test on 3–5 mixed student laptops (`0.8B` vs `2B`, plus `4B` if included in browser) and verify zero P0 crashes.
- [ ] **Tue Dec 15 – Wed Dec 16 (Polish, Rewrite Wave 1 Copy & Pre-Flight):**
  - [ ] Fix any quick UX bugs spotted at DSC on Mon night.
  - [ ] **Rewrite all Wave 1 posts & pitches in your own voice** (use `RELEASE_PLAN.md` §5 strictly as a fact/bullet outline, never copy-paste; include verified `0.8B`, `2B`, and `4B` `testset-1.1` numbers + Gemini Judge if run):
    - [ ] `Show HN` title + maker first comment + X/Bluesky clip caption
    - [ ] `r/LocalLLaMA` technical release post *(must be human-written per sub rules; include the 4-bit AWQ + native `vLLM` LoRA L4 distillation note)*
    - [ ] Hugging Face Community Blog post
    - [ ] `r/chessprogramming` devlog, `r/WebAssembly` dual-WASM post, `ngxson/wllama` / `niklasf/python-chess` / `ggml-org/llama.cpp` Discussions, and `r/SideProject` story
    - [ ] Wave 1 short 4-sentence emails (`Simon Willison`, `Console.dev`, `Changelog News`, `Fahd Mirza` / `@SamWitteveen`, optional `TLDR AI` / `Latent Space`)
  - [ ] Run the 90-second Anti-Slop Checklist (`RELEASE_PLAN.md` §1.3) on every draft and publish GitHub Release `v1.1.0` (with your own release notes + unpacked zip).
  - [ ] **HARD GATE (Wed Dec 16 night):** Confirm CWS `v1.1.0` is live, Demo Space renders instant presets on mobile & desktop, and `>= 5` honest CWS reviews are up. *(If CWS review is still pending, hold `Show HN` — never launch HN to a dead store link.)*

---

## Phase B — Technical & Local-AI Wave (`Thu Dec 17 – Mon Dec 21`)

### Thu Dec 17 — LAUNCH DAY (`T+0`)
- [ ] **14:00–15:00 CET:** Submit **`Show HN`** (`Show HN: Local chess move explainer in a Chrome side panel (GRPO + wllama Wasm)`) linking to GitHub Pages / README (with 1-click Demo Space + 12s GIF above the fold).
- [ ] **14:01 CET (immediately):** Post Joe's factual maker first comment (`RELEASE_PLAN.md` §5.1). **Never ask anyone to upvote or comment.**
- [ ] **14:15 CET:** Post 12s lock-to-explanation video clip on **X & Bluesky** (`#LocalLLaMA`, `#buildinpublic`, tagging `@huggingface`).
- [ ] **14:00–18:00 CET:** Stay active answering HN technical comments candidly (link `lock.ts`, `eval/reports/`, and honest `dev_101` failure examples).

### Fri Dec 18 (`T+1`)
- [ ] Post the **`r/LocalLLaMA`** technical release breakdown (`RELEASE_PLAN.md` §5.2 — written by hand, upfront affiliation disclosure, `0.8B`/`2B`/`4B` `testset-1.1` results, 4-bit AWQ L4 distillation, + `wllama` WASM sharding notes).
- [ ] Publish the **Hugging Face Community Blog** post (*"Distilling a 27B Chess Teacher into 0.8B–4B Browser Models with Deterministic RL Rewards"*) cross-linking models & Demo Space.
- [ ] Send **Wave 1 direct emails before the weekend/holiday cutoff** (short, 4 sentences, zero hype):
  - [ ] Simon Willison (`contact@simonwillison.net`)
  - [ ] Console.dev (`hello@console.dev`)
  - [ ] Changelog News (`changelog.com/news`)
  - [ ] Hands-on Qwen/GGUF YouTubers (`Fahd Mirza`, `@SamWitteveen`, `Alex Ziskind`)
  - [ ] *If HN hit strong traction on Thursday:* include a 3-line tip to **TLDR AI** (`dan@tldr.tech`) & **Latent Space** (`tips@latent.space`).

### Sat Dec 19 (`T+2`)
- [ ] Post technical devlog to **`r/chessprogramming`** (Stockfish fact extraction + 260-case parity + `Reward v3` / GRPO anti-hallucination).
- [ ] Post dual-WASM technical breakdown on **`r/WebAssembly`** (`stockfish.wasm` + `wllama` in a Chrome MV3 side panel after Qwen 3.5's `depthwise_conv1d_kernel` broke WebGPU WGSL shaders, linking instant Demo Space).
- [ ] Open showcase Discussions in upstream dependency repos:
  - [ ] **`ngxson/wllama`** (MV3 `sidePanel` + `COOP`/`COEP` + sub-500 MB sharding + `qwen35.nextn_predict_layers` header patch)
  - [ ] **`niklasf/python-chess`** (`Show and tell`: 260-case `python-chess` ↔ `chessops` byte parity + Reward v3 grounding)
  - [ ] **`ggml-org/llama.cpp`** (`Show and tell`: Qwen 3.5 vision-tower stripping, `<500 MB` `llama-gguf-split` OPFS sharding, desktop `Q4_K_M` GGUFs)
- [ ] Post builder story on **`r/SideProject`** (TU Delft student + Colab GPU budget + early HN/CWS numbers).
- [ ] *(Optional)* Drop a 3-line factual blurb in `r/MachineLearning`'s official **`[D] Self-Promotion Thread`** only.

### Sun Dec 20 – Mon Dec 21 (`T+3` – `T+4`)
- [ ] Triage GitHub Issues from HN/Reddit and ship a quick **`v1.1.1` hotfix** to CWS if any browser/hardware edge cases appeared — bundle the 5-line `formatDiscordShareCard` tweak in [`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts) so the opt-in link opens that exact position via Demo Space `#fen=&move=`.
- [ ] *(Optional CWS listing polish)* Fill all 5 `1280×800` CWS screenshots (add Fair-Play Lock, `Beginner` vs `Club` on `test_301`, Study/Discord copy + `0.8B`/`2B` toggle), attach recorded 60s YouTube video (`media/second-demo-showcase.mp4`), and point CWS Homepage URL to `https://kleinebossie.github.io/second`.
- [ ] Check CWS Dashboard KPIs (`RELEASE_PLAN.md` §6.3): if 48h uninstall churn `> 60%`, make `0.8B` the default onboarding button before Wave 2.
- [ ] **Rewrite all Phase C1 Lichess copy in your own voice:** `Second Chess Coach Users` Team description, `lichess.org/contact` courtesy note, and **Lichess Community Blog** post *(must be human-written per Lichess Blog rules)*.

---

## Phase C1 — Holiday Lichess Wave (`Tue Dec 22 – Wed Dec 23`)

- [ ] **Tue Dec 22:** Create dedicated **`Second Chess Coach Users` Lichess Team + Team Forum** (Siderite pattern — never post in `Lichess Feedback` or `General Chess Discussion`).
- [ ] **Tue Dec 22:** Send your 3-line courtesy notice via `lichess.org/contact` linking `lock.ts`, `lichessBridge.ts`, and `docs/privacy.md`.
- [ ] **Tue Dec 22:** Publish your human-written **Lichess Community Blog** post (`lichess.org/blog`).
- [ ] **Tue Dec 22 – Wed Dec 23:** **Evergreen OSS Directories:** send a polite 3-sentence factual note to **CyberShredder**'s Lichess Open-Source Chess Software List (`lichess.org/@/CyberShredder/blog/open-source-chess-software-list/viWFcTCo`, never main forums), and check inclusion rules *first* before opening any PRs to `torch2424/made-with-webassembly`, `janhq/awesome-local-ai`, `glincker/awesome-selfhosted-ai`, or `hkirat/awesome-chess` (skip any list whose star/age/criteria Second doesn't yet meet).

### Thu Dec 24 – Sun Jan 3 (Christmas / New Year Break)
- [ ] Enjoy break. Passively check GitHub Issues & CWS reviews once every 2–3 days; no cold pitches.

---

## Phase C2 & D — Chess Creators & `v1.2` Prep (`Mon Jan 4 – Thu Jan 14`)

*(Finished before **Tata Steel Chess starts Fri Jan 15** and **TU Delft Q2 exams start Mon Jan 18**.)*

### Mon Jan 4 – Wed Jan 6 (Rewrite & Send Wave 2 Chess Outreach)
- [ ] **Rewrite in your own voice** before sending:
  - [ ] Personalized 3–4 line emails/DMs for each Wave 2 target (referencing something specific about their show/channel + CWS rating + fair-play lock + instant Demo Space link)
- [ ] Send **Wave 2 personalized pitches**:
  - [ ] Perpetual Chess (`ben@perpetualchesspod.com`)
  - [ ] ChessTech (`chesstech.org`) & En Croissant community
  - [ ] ChessDojo Discord / `NoseKnowsAll`
  - [ ] IM Andras Toth (`ChessCoach Andras`) & GM Noël Studer (`Next Level Chess`)

### Thu Jan 7 – Fri Jan 8
- [ ] **Accessibility / Screen-Reader Check (`NSVG`):** Run a 15–20 min manual QA on `/analysis` with **Lichess Blind Mode (NVUI)** + keyboard/screen reader. *Only if it works cleanly*, send one humble Dutch email to **NSVG** (`nsvg.nl` — `info@nsvg.nl` / `webmaster@nsvg.nl`) sharing the free offline tool and inviting accessibility feedback.
- [ ] *Optional upside wave (only if `>= 500` stars & `>= 20` CWS reviews):* 3-line emails to `ChessNetwork`, `IM Alex Banzea`, `Hanging Pawns`, `Chess Vibes`.

### Sat Jan 9 – Thu Jan 14 (Wrap-Up Before Q2 Exams)
- [ ] Ship `v1.1.x` polish for any chess-wave bug reports.
- [ ] Ingest all community-submitted `second_ratings_*.json` files via `eval/build_eval_v1_1.py --ratings-files ...` and publish a short *"What Community Thumbs-Down Reports Caught"* update on GitHub Discussions & Sponsors.
- [ ] Check `👍` counts on the pinned **Chess.com** vs. **Firefox** tracker issues to lock in your post-exam `v1.2` priority.
- [ ] **Fri Jan 15 onward:** Pause active marketing during Tata Steel + **TU Delft Q2 exams (Jan 18–29)**.

---

## Quick Do-Not-Do Guardrails (Check Before Every Post)
- **Never post launch promos to:** `r/chess` (modmail confirmed no self-promo, no exceptions), `r/lichess`, `r/chessbeginners` (permaban), `r/opensource` (AI ban), `r/TournamentChess`, `r/AnarchyChess`, `Lichess Feedback` / `General Chess Discussion`, Chess.com forums, `r/MachineLearning` main feed, or a new `Lobste.rs` account.
- **Never:** solicit HN upvotes/comments, gate CWS reviews by rating, or paste LLM-written promo text on `r/LocalLLaMA` / Lichess Blog.
