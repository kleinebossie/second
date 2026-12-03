# Second `v1.1` Release & Go-To-Market Plan

> **Scope & Truthfulness Guardrail:** This plan covers the public launch of **Second `v1.1`** — the open-source, zero-telemetry, post-game chess move explainer Chrome/Edge side-panel extension for Lichess (`extension/`), the `Second-1.1` open-weight model family (`27B` flagship/teacher, `4B` performance tier, `2B` browser default, and `0.8B` fast/weak-laptop tier), and the static browser Demo Space ([`joebos/second-chess-demo`](https://huggingface.co/spaces/joebos/second-chess-demo)).
>
> All benchmarks below strictly separate shipped **`Second-1.0-2B`** ([`eval/reports/Second-1.0-2B.md`](../eval/reports/Second-1.0-2B.md)), dev **`Second-1.1-27B-dev`** ([`eval/reports/Second-1.1-27B-dev.md`](../eval/reports/Second-1.1-27B-dev.md)), and verified frozen `testset-1.1` (`320` items, Reward v3 + `gemini-3.8-flash` judge) runs for **`Second-1.1-0.8B`** (`2.81%` hard-fail, `0.9519` mean reward, `99.48%` verdict, `3.54/5` rubric; [`eval/reports/Second-1.1-0.8B.md`](../eval/reports/Second-1.1-0.8B.md)), **`Second-1.1-2B`** (`2.81%` hard-fail, `0.9530` mean reward, `100.0%` verdict, `3.60/5` rubric; [`eval/reports/Second-1.1-2B.md`](../eval/reports/Second-1.1-2B.md)), and **`Second-1.1-4B`** (`3.75%` hard-fail, `0.9418` mean reward, `99.44%` verdict, `3.75/5` rubric, `155W–88L–77T` / `60.49%` LC-WR vs `2B`; [`eval/reports/Second-1.1-4B.md`](../eval/reports/Second-1.1-4B.md)).

---

## Executive Summary & Core Thesis

Second has a rare structural advantage over every "AI chess coach" indie launch that got roasted and banned on Reddit and Hacker News:

1. **It is not a ChatGPT wrapper.** Stockfish (`stockfish.wasm` or optional Lichess Cloud Eval) plus a deterministic Python/TypeScript fact extractor (`260` golden byte-parity positions) computes legal moves, pins, forks, hanging pieces, recapture centralization, and positional tension *first*. The `GRPO`/`DAPO`-trained Qwen 3.5 model only translates verified engine facts into 2–4 plain-English sentences under `11` deterministic checks (`Reward v3`).
2. **It enforces a fail-closed fair-play lock.** [`extension/src/lock.ts`](../extension/src/lock.ts) disables both Stockfish and the LLM during live games, `/training` puzzles, and failed/ambiguous API checks.
3. **It is free, open-source (`Apache 2.0` + `GPLv3`), and zero-telemetry.** No subscription, no API keys, no server bills.

### The 3 Ways `v1.1` Would Still Flop
1. **Shipping the 1.2 GB cold-start cliff without deploying the instant web demo:** A cold visitor faces ~6 consecutive friction gates (~0.8%–1.5% estimated activation) if the live Space still demands a `~1.2 GB` download before showing any output. The `<100 ms` preset scaffold is built in [`demo_space/static/src/presets.ts`](../demo_space/static/src/presets.ts), but it must be updated to `Second-1.1-2B` outputs and pushed to `joebos/second-chess-demo` before launch.
2. **Getting banned or dogpiled by launching like a SaaS marketer:** Cold-posting promotional links on `r/chessbeginners`, `r/opensource`, `Lichess Feedback`, `General Chess Discussion`, or unprepared `r/chess` triggers immediate removals, permanent bans, or "AI slop" pile-ons.
3. **Launching to chess players *before* technical validation:** Chess communities forgive rough UX much less than developers do, and suspect any extension touching Lichess of enabling cheating. Launching **Wave 1 (Technical / Local-AI)** first earns GitHub stars, bugfixes, and `CWS` reviews so **Wave 2 (Chess Ecosystem)** lands with proof.

---

## 1. Brand Persona, Positioning & Anti-AI-Slop Rules

### 1.1 Two-Layer Voice Architecture

Second speaks to two skeptical tribes: **chess players** (who distrust "AI" hype and suspect every browser extension of cheating) and **local-AI engineers** (who spot wrappers and inflated benchmarks immediately). Keep product UI and founder outreach strictly separated:

| Layer | Where It Lives | Voice Rules | Never Put Here |
| :--- | :--- | :--- | :--- |
| **Layer 1: Product Voice** *(The quiet second beside the board)* | Side panel UI, banners, `extension/store/description.txt`, `docs/`, model cards, top of `README.md` | [`docs/BRAND.md`](BRAND.md) Section 5 **ASD-STE100 Simplified Technical English**: ≤ 25 words per sentence, active voice, condition before action (*"When an active game is open, Second disables analysis"*), zero `"I"`/`"we"`, zero hype verbs or exclamation marks, explicit local vs. network state. | Casual anecdotes, student origin stories, emojis, excuses. |
| **Layer 2: Founder Voice** *(Joe / `kleinebossie`)* | `Show HN`, `r/LocalLLaMA`, `r/chessprogramming`, `r/lichess`, dedicated Lichess Team Forum, human-written Lichess Blog, GitHub Issues, release notes | **2nd-year TU Delft Mechanical Engineering student** building on Colab GPUs. Talks in constraints, measurements, and failure modes (`WebLLM`/`Transformers.js` WGSL failure on Qwen 3.5's `depthwise_conv1d_kernel`, `wllama` WASM at `14.38 tok/s` for 2B Q4, `26.3` Colab units for `v1.0`). Leads with failures (`dev_054`, `dev_101`) alongside wins. | Corporate `"we"`, VC slogans, hiding bugs, LLM-written marketing cadence. |

### 1.2 Positioning Wedge & Framing AI for Chess Players
> **Chess.com's Coach is paywalled cloud text. ChatGPT hallucinates illegal moves and wrong squares. Second is a grounded, local, post-game chess analyst you can inspect and run offline.**

When addressing chess audiences:
1. **Call it a "post-game move explainer" or "chess second" in headlines** — mention the local `2B` model in the body as an implementation detail, not the hook.
2. **State the division of labor by line 2:** *"Stockfish supplies the chess truth and legal lines; a small local model just turns those engine facts into plain English."*
3. **Lead with the fail-closed lock, don't bury it:** Show the red live-game lock before pitching features.
4. **Target under-~2000 Elo improvers** reviewing finished games — never claim GM insight.

### 1.3 The Anti-AI-Slop Ruleset

**Instant Delete Triggers (Words & Structures):**
- **Banned words:** *unlock, elevate, unleash, revolutionize, empower, transform, reimagine, supercharge, democratize, game-changer, cutting-edge, next-gen, state-of-the-art (unless quoting a published baseline), seamless, effortlessly, robust, holistic, delve, tapestry, paradigm, deep dive / dive into, level up, harness the power of.*
- **Banned structures:**
  1. *Problem-Agitate-Introduce:* `"Tired of staring at confusing engine numbers? Meet Second!"`
  2. *False binary:* `"It's not just an extension. It's a chess companion."`
  3. *Hollow rule-of-three triads:* `"Fast, private, and intelligent."`
  4. *Bold-lead bullet hype:* `- **Blazing-Fast Local Inference:** Experience zero-latency...`
  5. *Fake LinkedIn gratitude:* `"I'm thrilled/humbled to announce..."`
  6. *Decorative emojis (`🚀✨♟️🔥💡`)* and triple em-dash (`—`) dramatic pivots.

#### Side-by-Side: Slop vs. Second Voice

| Context | Slop (Do Not Ship) | Human / Second Voice (Ship This) |
| :--- | :--- | :--- |
| **Hero Summary** | *"Unlock grandmaster-level insights with Second — the revolutionary, privacy-first AI chess coach that seamlessly transforms raw engine numbers into actionable wisdom."* | *"Second explains Stockfish evaluations in plain English inside the Lichess side panel. Everything runs locally in your browser, and it locks during live games."* |
| **Fair-Play Note** | *"We're deeply committed to fair play! Our robust safeguard ensures a 100% ethical, cheat-free chess experience you can trust."* | *"Second is off during live games and puzzles. `lock.ts` only unlocks `/analysis`, `/study`, and game URLs after `lichess.org/game/export/{id}` confirms the game ended. If the check fails or times out, it stays locked."* |
| **Eval Honesty** | *"Our state-of-the-art model crushes proprietary giants like Gemini Flash with 91% win rates and near-zero hallucinations!"* | *"In `v1.0`, our 2B model beat Gemini Flash 202W–20L (`74.5%` LC-WR) on our 300-item test set, with a `4.67%` hard-check fail rate. Still misses quiet positional nuances and occasionally swaps origin/destination squares (`dev_101`), which `v1.1` targets."* |
| **HN / Reddit Opener** | *"Hey HN! 🚀 As a passionate chess player and student, I noticed existing tools were either paywalled or broken. So I built Second to democratize chess coaching!"* | *"Hi HN — I'm a 2nd-year mechanical engineering student at TU Delft. I built Second because Stockfish gives me `+1.4` instead of explaining why a move works, and pasting FENs into ChatGPT kept inventing illegal moves."* |

**90-Second Pre-Post Audit:** (1) Ctrl+F banned words; (2) cut rhetorical-question openers; (3) replace adjectives with measurements (`14.38 tok/s`, `1,204.9 MiB`, `4.67%` hard-fail); (4) state at least one real flaw (`1.2 GB` download, `dev_101` square slip, Lichess-only); (5) kill bold-lead bullet walls; (6) read aloud to verify Joe would actually say it at the TU Delft library.

### 1.4 Skepticism & Objection Pre-Emption Matrix

| Skeptic Comment | Underlying Worry | Disarming Reply | Repo Proof |
| :--- | :--- | :--- | :--- |
| **1. "Will Lichess ban me for this?"** | Account ban from an extension bundling Stockfish. | Only `/analysis`, `/study/...`, and finished games verified by `/game/export/{id}` unlock. Live games, `/training`, and failed checks fail closed and block both Stockfish and the LLM. Never trust a stranger's word—read the 452-line lock or use the standalone web Demo Space with no extension installed. | [`extension/src/lock.ts`](../extension/src/lock.ts), [`extension/sidepanel.html`](../extension/sidepanel.html) |
| **2. "Why download 1.2 GB instead of pasting FEN into ChatGPT?"** | Bandwidth friction vs. an open tab. | Base LLMs invent illegal captures and misread squares (`Nxf7` when `f7` is defended). Second runs Stockfish + a deterministic fact extractor first, then constrains the model to verified facts. Once cached (`~1.2 GB` for `2B`, `~508 MB` for `0.8B`), it works offline with zero API calls—or test 1 position instantly in the static Demo Space. | [`core/ts/src/facts.ts`](../core/ts/src/facts.ts), [`docs/privacy.md`](privacy.md) |
| **3. "2B models hallucinate chess moves."** | Small LLMs fabricating tactics. | A raw 2B model *does* hallucinate—base Qwen 3.5 2B lost `293–0` (`86.2%` LC-WR) to our GRPO model. Second doesn't search in weights: Stockfish computes lines, and `Reward v3` penalizes illegal/ungrounded moves and wrong piece-on-square claims (`-0.50`). `v1.0-2B` hit `4.67%` hard-fail (`1.00%` illegal moves), and both `Second-1.1-2B` and `Second-1.1-0.8B` dropped that to `2.81%` (`9/320`) on `testset-1.1`; even `v1.1-27B-dev` tripped on `dev_101` (`f4` vs `f3` pawn origin). All failure reports are public. | [`eval/reports/Second-1.0-2B.md`](../eval/reports/Second-1.0-2B.md), [`eval/reports/Second-1.1-27B-dev.md`](../eval/reports/Second-1.1-27B-dev.md), [`rewards/checks.py`](../rewards/checks.py), [`rewards/claims.py`](../rewards/claims.py) |
| **4. "Why Lichess-only? Where's Chess.com / Firefox?"** | Looks incomplete. | Solo student project, one platform at a time. Lichess exposes clean public `/game/export/{id}` and Cloud Eval endpoints for a reliable fail-closed lock without fragile DOM scraping. Chess.com DOM support and Firefox are next in `v1.2`. Edge already installs directly from the Chrome Web Store. | [`PLAN.md`](../PLAN.md) |
| **5. "Is this just an LLM wrapper?"** | Tired of 100-line GPT wrappers. | Zero API keys and zero cloud LLMs. Includes a Python (`python-chess`) / TypeScript (`chessops`) fact extractor at 260-case byte parity, 11 deterministic `Reward v3` checks, an SFT + DAPO/GRPO training pipeline, debiased pairwise/LC-WR evals, and a custom `Q4_K_M` GGUF export running via `wllama` + Stockfish WASM. | [`core/golden/`](../core/golden), [`training/configs/second-1.1-recipe.yaml`](../training/configs/second-1.1-recipe.yaml) |
| **6. "Why `scripting` and `lichess.org/*` permissions?"** | Malicious session scraping. | `lichess.org/*` reads board moves, verifies finished games via `/game/export/{id}`, and queries optional Cloud Eval (toggleable off). `scripting` attaches `content.js` to already-open Lichess tabs without forcing a reload. `huggingface.co/*` / `hf.co/*` only fetch GGUF shards after explicit user consent. Zero `web_accessible_resources`, zero telemetry, `GPLv3` inspectable source. | [`extension/manifest.json`](../extension/manifest.json), [`extension/store/SUBMISSION.md`](../extension/store/SUBMISSION.md) |

---

## 2. Verified Channel Rules & Distribution Playbook

### 2.1 Do NOT Do This (Banned / Backfire Table)

Every rule below was verified against current platform guidelines and past indie chess/AI launches:

| Channel / Tactic | Exact Rule or Failure Mode | Consequence |
| :--- | :--- | :--- |
| **`r/chessbeginners`** (promo posts) | Rules 3 & 5 explicitly ban advertising websites/tools/coaching; promo-only accounts receive **permanent bans**; active moderator crackdown on AI coach wrappers. | Post deleted + **permanent ban** + hostile comments. |
| **`r/opensource`** (any post) | Hard ban on **"Any software built with AI, utilizing AI, or intended for AI applications"**, plus ≥ 1 yr project age, ≥ 3 contributors, ≥ 1 yr account age. | Instant removal / ban. |
| **`r/TournamentChess`** (promo) | Total ban on self-promotion, spam, and restricted link posts. | Instant removal. |
| **`r/AnarchyChess`** (serious promo) | Rule 1 ("No advertisement / self-promo"); promo-only accounts permanently banned. | Post deleted + permanent ban. |
| **Lichess Main Subforums** (`General Chess Discussion`, `Lichess Feedback`, `Game Analysis`) | [Lichess Forum Etiquette](https://lichess.org/page/forum-etiquette) bans all external ads (`"Keep all advertisements outside of the platform"`); `Lichess Feedback` is strictly for Lichess site bugs/features. | Thread deleted + account action. |
| **Chess.com Forums / Chat / DMs** | [Community Policy](https://www.chess.com/legal/community) prohibits advertising external tools or competing platforms (Lichess). | Thread deletion, mute, or closure. |
| **`r/MachineLearning` Main Feed** | Self-promo confined strictly to official `[D] Self-Promotion Threads`. | **Permanent ban** + post purge. |
| **Lobste.rs** (new account self-submit) | Accounts < 70 days old cannot self-promote; annual self-promo must be < 25% of activity. | Submission blocked / flagged. |
| **Cold-dropping `r/chess`** (no history / no modmail) | `r/chess` Rule 6 (10% rule, genuine history, modmail pre-clearance recommended) + player hostility to unvetted AI coaches. | AutoMod/mod removal or "AI slop" dogpile. |
| **LLM-written posts on `r/LocalLLaMA` or Lichess Blog** | `r/LocalLLaMA` bans LLM-generated post text; Lichess Blog etiquette bans mostly-AI-generated posts. | Post removal / moderation action. |
| **Soliciting HN upvotes/comments** | [Show HN rules](https://news.ycombinator.com/showhn.html) forbid vote/comment rings. | HN **auto-penalizes / kills** the post. |
| **Linking `Show HN` to Chrome Web Store without an instant web demo** | HN requires immediate try-ability without install/signup walls; forcing a 1.2 GB download triggers massive bounce. | 1-point death / `"can't try on Firefox/mobile"` thread. |

### 2.2 Proven Indie Launch Precedents (What Worked & What Backfired)
- **LiChess Tools (Siderite):** Never spammed Lichess main forums. Created a dedicated **Lichess Team (`L1Chess Tools Users Team`) + Team Forum** for support/bugs, respected live-play boundaries, and earned organic `r/chess` / `r/lichess` recommendations.
- **OpeningTree:** Launched with authentic solo-builder framing and **zero-signup instant utility** (type username → immediate repertoire tree). Proves Second's static web Demo Space must show value *before* any download.
- **En Croissant (`~2.1k` stars):** Won on *"free, open-source alternative to paywalled legacy tools"* positioning, but HN/Linux users immediately hammered install friction — proving Second's `1.2 GB` / `0.8B` onboarding UX is make-or-break.
- **Noctie (`Show HN`, `134` pts / `102` comments) & ChessMonitor (`111` pts):** Specific, verifiable hooks outperformed vague `"chess AI"` pitches, and HN stress-tested calibration immediately — proving Second must pre-emptively disclose `eval/reports/` limits (`dev_101`).
- **In-Browser WASM (`Goku` with `wllama`, `BrowserBee`) & `r/LocalLLaMA` small-model GRPO:** Upvoted for solving MV3 `COOP`/`COEP` + sub-500 MB sharding + real tokens/sec and task evals showing where `2B` beats frontier models *and* where it still fails.

### 2.3 Tiered Channel Playbook

#### Tier 1 — Primary Launch Channels
1. **TU Delft / Dutch Chess Beta (`Uknighted`, Delftsche Schaakclub, *Schaken Nederland*):** *Pre-launch (T-14 to T-7).* Peer invite to 15–30 players (800–2000 Elo) to break the extension on real laptops and seed initial Chrome Web Store installs, honest reviews, and `second_ratings_*.json` exports.
2. **Hugging Face Hub & Static Space (`joebos/second-chess-demo` + `Second-1.1` GGUFs):** *T-3 days.* Polish the **`sdk: static`** Space ([`demo_space/static/`](../demo_space/static/README.md) — zero Python backend to sleep/OOM on HN spikes) with instant `<100 ms` pre-cached `Second-1.1-2B` blunder presets + optional live `wllama` PGN/FEN analysis, and complete Model Cards for `27B`, `4B`, `2B`, and `0.8B`. *(Note: [`demo_space/app.py`](../demo_space/app.py) is strictly for optional local Gradio self-hosting, never the public HF link.)*
3. **Hacker News (`Show HN`):** *Wave 1 (Tue–Thu, 14:00–15:00 CET / morning US ET on a lecture-free afternoon, only after CWS `v1.1.0` is live).* Link to the GitHub Pages landing page or README with the 12s GIF + 1-click static Demo Space at the top, followed immediately by Joe's factual maker comment.
4. **`r/LocalLLaMA`:** *Wave 1 (24–48h staggered from HN).* Human-written technical release post with upfront affiliation disclosure: `Reward v3` (`11` checks), Colab RFT/SFT/GRPO recipe, `wllama` WASM `Q4_K_M` tokens/sec, `v1.0` vs. `v1.1` evals, and honest failure cases.
5. **`r/chessprogramming`:** *Wave 1 (T+2 to T+3).* Engineering devlog on grounding `0.8B–2B` models with Stockfish PV lines + `260`-case parity facts + `Reward v3` to eliminate illegal-move hallucinations.
6. **`r/lichess`:** *Wave 2 (T+8 to T+10, after HN bugfixes & CWS reviews).* 12s GIF showing the **red live-game lock** → finished game unlock → explanation, plus `lock.ts` and `GPLv3` transparency.

#### Tier 2 — High-Leverage Amplifiers
7. **Dedicated `Second Chess Coach Users` Lichess Team + Team Forum & Human-Written Lichess Blog:** *Wave 2 (T+8 to T+10).* Modeled directly on Siderite's `L1Chess Tools Users Team` so Lichess support stays 100% compliant outside main subforums. Any Lichess Blog post must be 100% written by Joe (zero AI text).
8. **`r/chess` (Strictly Modmail-Gated):** *Wave 2 (T+14 to T+18).* Build genuine comment history first, message `r/chess` modmail with `lock.ts`, HN/CWS validation, and *"Show, Don't Sell"* chess-position framing (`dev_096` / `test_301`) before posting.
9. **`ngxson/wllama` Discussions & X / Bluesky (`#LocalLLaMA`, `#buildinpublic`):** *Wave 1 (T+0 to T+3).* Share MV3 `sidePanel` + `COOP`/`COEP` + sub-500 MB sharding learnings in `wllama` Discussions; post the 12s clip on X/Bluesky tagging `@huggingface`.
10. **`r/SideProject`:** *Wave 2 (T+4 to T+7).* Candid TU Delft student + Colab GPU budget story once initial HN/CWS numbers exist.

#### Tier 3 — Conditional Only
- **`r/MachineLearning`:** Official `[D] Self-Promotion Thread` only.
- **`r/selfhosted`:** "New Project Megathread" or Wednesday Exception only if pitching local offline Gradio self-hosting (`demo_space/app.py`).
- **Lobste.rs & HF Daily Papers:** Passive/conditional only (never create a new Lobste.rs account to self-submit; HF Daily Papers only if Joe publishes an arXiv paper within 14 days).

### 2.4 Lichess Fair-Play & Ecosystem Trust Protocol

Lichess bans all live play/move-assistance extensions ([Fair Play](https://lichess.org/page/fair-play)) and has no formal third-party approval badge. Protect player trust and Lichess compliance before Wave 2:

1. **Verify `boardOverlay.ts` + `lock.ts` cleanup:** Confirm [`content.ts`](../extension/src/content.ts) calls `destroyBoardOverlay()` immediately whenever `lock.ts` evaluates `allowed === false` (live games, `/training`, storm, racer, streak, TV, or failed/timed-out `/game/export/{id}`) so `#second-board-overlay` arrows can never linger onto a live game tab. Keep `web_accessible_resources` empty in [`extension/manifest.json`](../extension/manifest.json), and document `isLocalDev` (`localhost` test harness) transparently.
2. **Lichess JS Public API for Browser Extensions (`window.lichess`, Nov 2026):**
   - **What Lichess shipped:** On **Nov 11, 2026**, Thibault published Lichess's official [JS public API for browser extensions](https://lichess.org/@/thibault/blog/js-public-api-for-browser-extensions/I3LhBIIs) (`lichess-org/lila`: `ui/lib/src/api.ts` + `registerPublicApi` in `ui/analyse/src/util.ts`). It exposes `window.lichess` with read/event hooks (`ply`, `analysis.change`, `analysis.eval`, `analysis.navigate`, `chessground`) and intentionally **refuses to register `window.lichess.analysis` on live games or ongoing correspondence analysis (`if (ctrl.forecast) return;`)**.
   - **Current Second integration (shipped):** [`extension/src/lichessBridge.ts`](../extension/src/lichessBridge.ts) runs a minimal `MAIN`-world listener declared in [`extension/manifest.json`](../extension/manifest.json) (`world: "MAIN"`, zero `web_accessible_resources`, zero `playUci` / `chessground` / `chat` calls). It subscribes only to `analysis.change` + `ply` events and relays safe `analysis.navigate.{prev,next,first,last}` calls via origin-checked `window.postMessage` to [`extension/src/content.ts`](../extension/src/content.ts), while [`extension/src/lock.ts`](../extension/src/lock.ts) remains the fail-closed primary gate. This fixes FEN extraction on `/study/...` pages even when the Share tab is closed and replaces synthetic keyboard navigation on analysis boards.
3. **Pre-launch API hygiene check in Lichess Discord (`#lichess-api-support`):** Politely confirm `/game/export/{id}` caching, `429` backoff, and Cloud Eval request pacing follow Lichess API etiquette (do *not* ask mods for an official endorsement).
4. **Optional Courtesy Notice (`lichess.org/contact`):** Once `v1.1.0` is live on CWS, send a 3-line factual notice linking [`extension/src/lock.ts`](../extension/src/lock.ts) and [`docs/privacy.md`](privacy.md) so moderators have a clear paper trail if a confused player reports the extension.

---

## 3. Conversion Funnel & Zero-Telemetry Product Loops

### 3.1 Solving the 1.2 GB Cold-Start Trap

Currently, ~98.5%–99.2% of cold visitors drop off across 6 friction gates (developer-heavy `README.md` → `demo_space/static/` demanding a `1.2 GB` download before showing any output → Chromium-only CWS gate → permission prompt → live/home tab lock → slow download/WASM load). Fix this with **$0 server spend**:

1. **Deploy Instant `<100 ms` Zero-Download Mode in `joebos/second-chess-demo`:** Five pre-computed presets (`test_010`, `test_001`, `test_016`, `test_011`, and `dev_001` with Stockfish eval bar, SVG board/pieces, and best-move arrow) are already scaffolded in [`demo_space/static/src/presets.ts`](../demo_space/static/src/presets.ts) (currently showing `Second-1.0-2B` + `27B-dev`). Swap them to final `Second-1.1-2B` outputs and push `demo_space/dist_static/` so visitors see real explanations in `<100 ms` on mobile or desktop *before* seeing the *"Analyze your own PGN: load `0.8B` (~508 MB) or `2B` (~1.2 GB)"* prompt.
2. **Promote `Second-1.1-0.8B` (`~508 MB`) as the Fast Onboarding Tier & `Second-1.1-4B` (`~2.5 GB`) as Performance:** `Second-1.1-0.8B` passed `testset-1.1` at `2.81%` hard-fail (`0.9519` reward, `100.0%` length-in-band). Re-enable `btn-switch-08b` ([`extension/sidepanel.html`](../extension/sidepanel.html)) to auto-select `0.8B` when `checkHardwareCapabilities()` detects `isWeakDevice === true` (cutting first-run download by ~58%) with 1-click upgrade to `2B` (`~1.2 GB`). Ship `Second-1.1-4B-GGUF` on Hugging Face for local desktop runners (`llama.cpp` / Ollama / LM Studio), and expose it as an opt-in Performance tier in the extension only if `wllama` WASM speed passes laptop QA.
3. **Single-Page GitHub Pages Landing Site (`kleinebossie.github.io/second`) + 12s Autoplay Demo:** Keep `README.md` clean for devs while giving CWS/podcasts/chess players a fast Monograph-themed page with the 12-second looping demo video, instant Demo Space link, CWS button (noting Edge works via CWS since Edge Add-ons was skipped per `PLAN.md`), and zero-install PGN/browser-fallback strip.
4. **Zero-Telemetry Capture for Chess.com & Firefox Demand:** Add a slim footer linking to two pinned GitHub Issues (`Chess.com DOM support tracker` and `Firefox Sidebar port tracker`) asking visitors to click `Subscribe / 👍`, plus a 1-line tip to paste Chess.com PGNs into Lichess Analysis or the Demo Space today.

### 3.2 Built-In Growth Loops & `v1.2` Data Flywheel

1. **Upgrade "Copy Commentary" (`C`) into Shareable Position Cards:** Extend `copyCurrentCommentary()` ([`extension/src/sidepanel/main.ts`](../extension/src/sidepanel/main.ts)) with (a) **Copy for Lichess Study / PGN (`{ ... }`)** and (b) **Copy Share Card (Discord/Forum Markdown)** including move, verdict, FEN, explanation, and a subtle toggleable attribution link (*"Explained locally with Second"*). Turns ChessDojo/club Discord position discussions into organic discovery.
2. **Hugging Face ↔ Static Space ↔ CWS Cross-Link Triangle:** Top 5 lines of every `Second-1.1-*` Model Card link directly to the zero-install Demo Space and CWS; the Demo Space banner links to the CWS extension.
3. **Close the `v1.2` Thumbs-Down Flywheel:** [`eval/build_eval_v1_1.py`](../eval/build_eval_v1_1.py) already ingests `second_ratings_*.json` (`UserRating` in [`extension/src/storage/ratings.ts`](../extension/src/storage/ratings.ts) stores only FEN, move, prompt, output, level, detail, model — zero usernames or URLs). When a user clicks thumbs-down (`👎`) for the 1st time or hits 3+ downvotes, show a tiny inline link: `Saved locally. Export & share on GitHub to fix this in v1.2 →` opening a pre-filled `.github/ISSUE_TEMPLATE/bad_explanation.yml` form.
4. **Policy-Compliant CWS Review Prompt & ASO:** Use **`Second - Local AI Chess Coach for Lichess`** across [`docs/BRAND.md`](BRAND.md), [`extension/manifest.json`](../extension/manifest.json), [`extension/store/SUBMISSION.md`](../extension/store/SUBMISSION.md), and [`extension/store/description.txt`](../extension/store/description.txt) to capture direct Lichess search intent, pair it with the 107-char Short Description below, and show a **non-gated, non-incentivized** neutral prompt after a user's **10th completed explanation**: `[Leave Review]` `[Report Bug]` `[Dismiss]`.
5. **Milestone-Tied GitHub Sponsors:** In `SPONSORS.md` and the Settings modal footer, tie `$50/mo` to `testset-1.1` / `testset-1.2` eval and judge runs and `$200/mo` to Colab A100 compute for `Second-1.2` (`9B`/larger flagship, WebGPU once Qwen 3.5 WGSL support stabilizes) + Chess.com/Firefox work.

---

## 4. Targeted Creator, Newsletter & Ecosystem Outreach

**Rule:** Zero cold emails to 1M+ mega-channels (GothamChess, Hikaru). Run two sequenced waves where a solo TU Delft student building local, fair-play-locked chess AI is a genuinely compelling pitch.

### Wave 1 — Technical, Local-AI & Open-Source Builders (`T+0` to `T+7`)

| Target | Contact / Surface | Pitch Hook | Expected Reply Rate |
| :--- | :--- | :--- | :--- |
| **Simon Willison** | `contact@simonwillison.net` / Bluesky | 4-sentence note with instant static Demo Space + `core/python`↔`core/ts` parity & `Reward v3` link. | **10–20%** |
| **Console.dev** | `hello@console.dev` | Zero-telemetry OSS dev/chess tool: 260 golden parity tests, `Reward v3`, dual WASM MV3 extension, live static demo. | **15–25%** |
| **Hugging Face Community Blog** | Self-published HF Blog + Spotlight | *"Distilling a 27B Chess Teacher into 0.8B–4B Browser Models with Deterministic RL Rewards"*. | Self-published (**15–30%** social pickup if HN/Hub spikes) |
| **Changelog News** | `changelog.com/news` submission | Solo student OSS release solving LLM chess hallucinations with Stockfish + deterministic RL. | **10–15%** |
| **Local-LLM YouTubers** (`Fahd Mirza`, `@SamWitteveen`, `Alex Ziskind`) | YouTube / X / email | 30-second test position (`test_301` / `dev_001`) showing base Qwen 3.5 hallucinating vs. `Second-1.1-2B` GGUF in browser WASM. | **10–20%** |
| **Latent Space & TLDR AI** | `tips@latent.space`, `dan@tldr.tech` | **Only after HN/`r/LocalLLaMA` traction:** share HN/HF proof + small-model RL beating Gemini Flash (`v1.0` `202W–20L`). | **5–10%** |

### Wave 2 — Chess Educators, Lichess Builders & Improvers (`T+7` to `T+21`, *After* Tech Proof)

| Target | Contact / Surface | Pitch Hook | Expected Reply Rate |
| :--- | :--- | :--- | :--- |
| **Siderite (`LiChess Tools`)** | Lichess Team Forum / Discord (`discord.gg/5PUycBFpzq`) | Peer-to-peer dev check: share `lock.ts` and ask if he spots Lichess DOM edge cases or `LiChess Tools` conflicts. | **40–60%** |
| **En Croissant (`franciscoBSalgueiro`) & ChessTech (`chesstech.org`)** | GitHub / `chesstech.org` | Shared OSS chess ethos (`En Croissant`); fair-play-locked local AI coaching story (`ChessTech`). | **20–35%** |
| **Perpetual Chess Podcast (`Ben Johnson`)** | `ben@perpetualchesspod.com` | 2-minute tool mention for adult improvers tired of raw `-1.4` evals and paywalls; zero live-game cheating risk. | **10–15%** |
| **ChessDojo & `NoseKnowsAll`** | `chessdojo.club/contact`, Dojo Discord, `@/NoseKnowsAll` | Post-game study focus + *"Copy for Lichess Study"* workflow; invite critique of `beginner` vs. `club` prose. | **15–25%** (Discord) / **5–10%** (form) |
| **IM Andras Toth (`ChessCoach Andras`) & GM Noël Studer (`Next Level Chess`)** | YouTube / `nextlevelchess.com` | 12s clip of a classic amateur blunder explanation + open invitation to tear apart a weak example. | **10–20%** |
| **Mid/Large Chess Channels** (`ChessNetwork`, `IM Alex Banzea`, `Chess Vibes`, `Hanging Pawns`) | Email (only after `500+` stars & `20+` CWS reviews) | 3-line note with CWS rating, fair-play lock, and instant Demo Space link (upside bonus only). | **2–8%** |
| **Delftsche Schaakclub (DSC) & `Uknighted` (TU Delft)** | Monday club nights (`Koornmarkt 48G`) / student Discord | In-person pre-launch beta (`15–30` players) for hardware QA, CWS reviews, and ratings JSONs. | **60–80%** |

---

## 5. Ready-to-Ship Launch Assets, Copy & Cleanup Checklist

> **Reminder:** All `Second-1.1-0.8B`, `2B`, and `4B` frozen `eval/testset-1.1.jsonl` numbers (automatic Reward v3 + `gemini-3.8-flash` rubric & pairwise) are filled in below. Replace `[CWS_URL]` brackets before publishing, and rewrite all drafts in your own voice.

### 5.1 `Show HN` Title Options & Maker First Comment

**Titles (all `<80` chars; Option 2 recommended):**
1. `Show HN: Second – Post-game chess explainer in Wasm (Qwen 3.5 + Stockfish)` *(74 chars)*
2. `Show HN: Local chess move explainer in a Chrome side panel (GRPO + wllama Wasm)` *(79 chars)*
3. `Show HN: Second – Training a 2B Qwen model on Stockfish facts to explain chess` *(78 chars)*

**Maker First Comment (Ready to Paste):**
> Hi HN — I'm Joe, a 2nd-year mechanical engineering student at TU Delft. I built Second as a side project on Colab GPUs because Stockfish only gives me centipawns (`+1.4`) without explaining the plan, Chess.com's Coach is paywalled, and pasting FENs into ChatGPT keeps inventing illegal moves.
>
> **How it works (and why it isn't asking a 2B model to calculate chess):**
> Small language models cannot calculate tactics reliably. So Second splits the job:
> 1. Stockfish (local `stockfish.wasm`, or Lichess Cloud Eval when cached and enabled) finds the evaluation, best line, and candidate moves.
> 2. A deterministic fact extractor written in both Python (`python-chess`) and TypeScript (`chessops`) computes legal checks, hanging pieces, pins/forks, recapture centralization, and space/tension facts—tested to exact byte-for-byte prompt parity across 260 golden positions (plus 480 `v1.1` eval items).
> 3. A fine-tuned Qwen 3.5 model turns those structured facts into 2–4 sentences tailored to `beginner` or `club` level.
>
> **Why `wllama` WASM instead of WebGPU:**
> Qwen 3.5 uses a hybrid Gated DeltaNet + standard attention architecture. In my Phase 0 browser tests (`docs/decisions/runtime.md`), both Transformers.js and WebLLM choked compiling WebGPU WGSL shaders (`depthwise_conv1d_kernel`) for Qwen 3.5. `wllama` (`llama.cpp` compiled to WASM on CPU) ran reliably inside a Manifest V3 Chrome side panel at `14.38 tok/s` for the `Q4_K_M` 2B model (`1,204.9 MiB`, split into three `<500 MB` shards so browser caching works) and `28.11 tok/s` for `0.8B` (`507.8 MB`).
>
> **Training & `v1.0` vs. `v1.1`:**
> In `v1.0`, I trained `Second-1.0-2B` with SFT + DAPO GRPO using 9 deterministic chess rule checks (`legal_moves`, `grounded_moves`, `piece_on_square`, `verdict_tone`, `opening_claims`, `relational_claims`, etc.) and zero LLM-judge calls in the RL loop. On the frozen 300-item `testset-1.0.jsonl`, `Second-1.0-2B` hit a `4.67%` hard-fail rate (`4.00%` on the 100-item `Q4_K_M` GGUF check) and beat Gemini Flash `202W–20L` (`74.5%` length-controlled win rate, debiased pairwise judge).
>
> `v1.0` had two clear weaknesses: noisy check facts when Stockfish didn't care about a random check, and thin explanations on quiet positional moves (like `6... exd4` releasing central tension vs. `6... e4` in `test_301`). For `v1.1`, I upgraded the fact extractor, added two positional/boilerplate hard checks (`Reward v3`, 11 checks total), trained a `27B` teacher via open-weight verified self-training (`RFT` + `SFT` + `GRPO` on Colab A100), distilled `6,000` verified examples using 4-bit AWQ + native `vLLM` LoRA on a 24 GB L4, and trained `2B`, `0.8B`, and `4B` students with SFT + 3-stream GDPO GRPO. On the frozen 320-item `eval/testset-1.1.jsonl`:
> - **`Second-1.1-2B` (browser default):** `2.81%` hard-fail (`9/320`), `0.953` mean reward, `100.0%` verdict accuracy, `100.0%` length-in-band.
> - **`Second-1.1-0.8B` (fast / weak-laptop):** `2.81%` hard-fail (`9/320`), `0.9519` mean reward, `99.48%` verdict accuracy, `100.0%` length-in-band.
> - **`Second-1.1-4B` (performance / desktop):** `3.75%` hard-check fail (`12/320`), `0.9418` mean reward, `99.44%` verdict accuracy, `100.0%` length-in-band, `3.75/5.0` `gemini-3.8-flash` rubric (`+0.15` over `2B`), and `155W–88L–77T` (`60.49%` LC-WR, `80.0%` swap agreement) head-to-head vs `Second-1.1-2B`.
>
> **Honest limits & fair play:**
> - **It still makes mistakes.** Even our `27B` dev run (`5.6%` hard-fail on `devset-1.1`) failed `dev_101` by writing *"white pawn on f4 moves forward"* when the pawn was on `f3` moving *to* `f4+`. All eval reports and failure examples live in `eval/reports/`.
> - **1.2 GB download** on first use for the `2B` weights (`0.8B` is a `~508 MB` fast option; `4B` is `~2.5 GB` for desktop/high-RAM runners). You can try the static browser Demo Space (`joebos/second-chess-demo`, running `wllama` + Stockfish client-side in-browser with pre-loaded examples) without installing the extension.
> - **Fail-closed fair-play lock:** Works only on `/analysis`, `/study/...`, and finished Lichess games verified via `lichess.org/game/export/{id}`. On live games and puzzles, it locks itself off.
> - **Lichess + Chrome/Edge only for now** (Chess.com and Firefox are next). Apache 2.0 for models/core/training; GPLv3 for `extension/` because it bundles Stockfish.
>
> Repo: https://github.com/kleinebossie/second | Demo Space (no install): https://huggingface.co/spaces/joebos/second-chess-demo

### 5.2 `r/LocalLLaMA` Technical Release Post

**Title:** `Second-1.1-2B: Training a 2B Qwen 3.5 model with DAPO/GRPO + 11 deterministic chess checks (runs in-browser via wllama WASM, Q4_K_M)`

**Body:**
> I'm an engineering student at TU Delft building **Second** (`github.com/kleinebossie/second`), an open-source post-game chess explainer that runs Stockfish + a fine-tuned Qwen 3.5 model completely locally inside a Chrome side panel.
>
> Sharing the RL + browser quantization setup because small-model verifiable rewards worked much better here than I expected—and because getting Qwen 3.5 running inside MV3 Chrome had a few nasty gotchas.
>
> ### 1. Grounding a 2B model so it stops hallucinating chess
> Base LLMs fail at chess because they try to do board-state search in weights. Second offloads 100% of search and legality to Stockfish + a deterministic fact extractor (`core/python/facts.py` and `core/ts/src/facts.ts`, verified to exact byte parity across 260 golden positions + 480 `v1.1` eval items). The model receives the FEN, Stockfish win-chance swing, best line, and computed facts (pins, forks, hanging pieces, recapture centralization, space/tension), and outputs 2–4 sentences in `short` (25–80w) or `long` (80–200w) mode.
>
> ### 2. Verifiable RL (`Reward v3` + DAPO / 3-stream GDPO GRPO, no LLM judge in the loop)
> Instead of an LLM reward model, we run 11 deterministic chess checks (`rewards/checks.py`, `rewards/claims.py`, and `rewards/scorer.py`):
> - `legal_moves`, `grounded_moves`, `piece_on_square` (`-0.50` fatal penalty per hallucination)
> - `verdict_tone`, `format`, `beginner_jargon`, `coach_voice`, `opening_claims`, `relational_claims`
> - **New in `v1.1` (`Reward v3`):** `vague_boilerplate` (rejects hollow filler like *"improves coordination and harmony"*) and `positional_grounding` (requires mentioning active positional facts when there's no overriding tactic).
>
> ### 3. Shipped `v1.0` numbers vs. `v1.1` release
> To be strict about what's measured:
> - **Shipped `Second-1.0-2B` (frozen 300-item `testset-1.0.jsonl`, Reward v2):** `4.67%` hard-fail rate (`14/300`), `0.00%` first-person diary voice (down from `51.3%` in iter 1), `1.0000` better-move counterfactual score, `3.96 / 5.0` debiased Gemini Flash rubric, and **`202W–20L` (`74.5%` LC-WR)** pairwise against `gemini-flash` (`293W–0L` against base Qwen 3.5 2B).
> - **Quantized `Q4_K_M` check (`v1.0-2B`):** Merged, stripped the vision tower (`visual.*`, `vision_tower.*`, `mm_projector.*`), quantized to `1,204.91 MiB` (`5.37 BPW`), and verified `4.00%` hard-fail on 100 test prompts before shipping.
> - **`v1.1` pipeline:** Top-down open-weight self-training (`RFT -> SFT -> GRPO` on Colab A100/L4, zero proprietary teacher APIs). On `eval/devset-1.1.jsonl` (160 items, Reward v3), the `27B` teacher hit `3.12%` hard-fail after SFT (`0.9327` reward) and `5.62%` after GRPO (`0.9888` soft score, `0.0%` illegal moves, `0.0%` ungrounded moves, `1.2%` `piece_on_square`—still tripped on `dev_101` by confusing destination square `f4+` with origin square `f3`), `3.1%` `positional_grounding`, `1.2%` `vague_boilerplate`. When A100 slots ran dry, I distilled `6,000` verified examples (`91.4%` prompt pass rate, `0.28%` illegal moves across `16,000` candidates) from the trained `27B` LoRA using 4-bit AWQ (`cyankiwi/Qwen3.5-27B-AWQ-4bit`) + native `vLLM` LoRA on a single 24 GB L4, then trained `2B`, `0.8B`, and `4B` students on L4.
> - **Frozen `eval/testset-1.1.jsonl` (320 items, Reward v3):**
>   - `Second-1.1-2B`: `2.81%` hard-fail (`9/320`), `0.953` mean reward, `100.0%` verdict accuracy, `100.0%` length-in-band.
>   - `Second-1.1-0.8B`: `2.81%` hard-fail (`9/320`), `0.9519` mean reward, `99.48%` verdict accuracy, `100.0%` length-in-band.
>   - `Second-1.1-4B`: `3.75%` hard-fail (`12/320`), `0.9418` mean reward, `99.44%` verdict, `100.0%` length-in-band, `3.75/5.0` `gemini-3.8-flash` rubric (`3.77` correctness, `4.19` clarity, `3.13` usefulness, `3.90` level fit), `155W–88L–77T` (`60.49%` LC-WR) vs `2B`. (For comparison: `2B` scored `3.60/5.0` rubric and `119W–122L–79T` / `49.53%` LC-WR vs `0.8B`; `0.8B` scored `3.54/5.0` rubric.)
>
> ### 4. In-browser `wllama` WASM notes (why not WebGPU)
> - **Hybrid attention broke WebGPU:** Both Transformers.js and WebLLM failed WGSL shader compilation on Qwen 3.5's `depthwise_conv1d_kernel`. `wllama` (WASM on CPU) worked out of the box in MV3 (`14.38 tok/s` for 2B Q4 on an Ultra 7 255H laptop; `28.11 tok/s` for `0.8B`).
> - **Sub-500 MB sharding:** Chrome extension storage behaves poorly with >500 MB single blobs, so `llama-gguf-split` chunks the `1.2 GB` GGUF into 3 shards (`469 MB`, `453 MB`, `295 MB` in `v1.0`).
> - **GGUF header patch:** `extension/src/runtime/modelRunner.ts` patches `qwen35.nextn_predict_layers` / `block_count` in-browser when an export includes extra MTP metadata so `wllama` loads cleanly.
>
> GitHub: `https://github.com/kleinebossie/second` | HF: `https://huggingface.co/joebos` | Static Demo: `https://huggingface.co/spaces/joebos/second-chess-demo`

### 5.3 Chess-Community Native Pitch (Dedicated Lichess Team Forum, Human-Written Lichess Blog, `r/lichess`, Modmail-Gated `r/chess`)

> **Never post this in `Lichess Feedback`, `General Chess Discussion`, `r/chessbeginners`, or unapproved `r/chess`.**

**Title:** `[Open Source] Second v1.1 – Plain-English post-game move explanations on Lichess (local Stockfish + fail-closed live-game lock)`

> Hi everyone,
>
> When I review my own games on Lichess, the eval bar tells me `-2.4` or "Inaccuracy", and the engine line gives me five moves of notation—but it doesn't tell me the *idea* I missed, especially in quiet middlegames where nothing hangs right away.
>
> So I built **Second**, a free, open-source Chrome/Edge side-panel tool for reviewing finished Lichess games and studies.
>
> **Fair-play first (how the lock works):**
> I never want this anywhere near a live game. Second only enables on `/analysis`, `/study/...`, and game URLs where `lichess.org/game/export/{id}` confirms the game has already ended. During any active game or puzzle (`/training`), a red lock banner disables both Stockfish and the explainer. The lock code is open source (`extension/src/lock.ts`) if you want to check it yourself.
>
> **What changed in `v1.1` (and what it actually does):**
> - **Stockfish does the chess, not the text model:** Local Stockfish WASM (or Lichess Cloud Eval if you leave it toggled on) finds the evaluation and best lines. A small local language model (`~508 MB` for `0.8B` Fast, `~1.2 GB` for `2B` Recommended, or `~2.5 GB` for `4B` Performance on desktop/high-RAM setups, cached once) just turns those verified engine facts into 2–4 plain-English sentences.
> - **Two explanation levels:** `Beginner` (no heavy jargon, avoids raw centipawn numbers) and `Club` (mentions motifs, central tension, open files, and candidate lines).
> - **Positional upgrade in `v1.1`:** `v1.0` handled tactical blunders (`gxf4` walking into `Rxe1+`) but was weak on quiet positional inaccuracies (like `6... exd4` releasing central tension instead of pushing `6... e4` for space). `v1.1` now extracts recapture centralization, space, and line comparisons.
>
> **What I'd love chess feedback on:**
> - Are the `Beginner` explanations actually helpful for players under ~1200, or still too dry?
> - If you spot a bad or confusing explanation on a specific position, there's a local thumbs-up/down button in the side panel that lets you export a JSON file (`Settings -> Export Ratings`)—no telemetry or accounts, everything stays on your machine until you choose to share it.
>
> Try it without installing (static in-browser demo): `https://huggingface.co/spaces/joebos/second-chess-demo` | GitHub: `https://github.com/kleinebossie/second` | Chrome Web Store (works on Chrome & Edge): `[CWS_URL]` *(Lichess only for now; Chess.com and Firefox are next.)*

### 5.4 Visual Storyboards (Anchored to Verified Repo Positions)
- **Tactical position (`dev_096`):** FEN `2brr1k1/p4ppp/1pP5/3P4/P4bn1/1B4P1/1P3PP1/3RR1K1 w - - 0 26` — `26. gxf4` (**Blunder**, `+2.2 → -2.8`, `70% → 26%`, best `26. Rxe8+`).
- **Positional position (`test_301`):** FEN `rnb1k2r/ppppqppp/5n2/4p3/1bPP4/5NP1/PP1BPPBP/RN1QK2R b KQkq - 1 6` — `6... exd4` (**Inaccuracy**, `53% → 44%`, best `6... e4`).

**12-Second Looping GIF (README / Landing Page / HN / X):**
- **0.0–2.5s:** Finished game at `26. gxf4` (`dev_096`), eval bar at `-2.8`, caption: `"Raw engine: -2.8 (Rxe1+). Why?"`
- **2.5–8.5s:** Click `Explain Move` → streams `Beginner` explanation + board arrow `Rxe8+` (1.5× speed if needed, labeled `1.5x`), tag: `"100% local in-browser (wllama WASM + Stockfish)"`.
- **8.5–11.5s:** Switch tab to active live Lichess game → panel snaps to coral-red **Fair-Play Lock Active** banner (`"Live game? Fail-closed Fair-Play Lock."`).
- **11.5–12.0s:** Hard cut back to analysis board for seamless loop.

**60-Second Video (CWS Listing / Showcase — Joe's natural voice or silent text cards, zero synthwave/AI voiceover):**
`0:00–0:08` Raw `-2.8` hook on `dev_096` → `0:08–0:22` `Beginner` explanation + board arrow (`Rxe8+`) → `0:22–0:38` Switch to `Club` on `test_301` (`6... exd4` vs `6... e4` positional tension) → `0:38–0:50` Settings modal (`Cloud Eval` off for 100% offline, `Export Ratings`, `Delete Weights`) → `0:50–0:60` Live game & `/training` red Fair-Play Lock + URLs.

### 5.5 Store & README Above-the-Fold Upgrades + Repo Doc Cleanup Status

- **Proposed `README.md` above-the-fold change (for `v1.1` release commit):** Move the internal `Phases 0–9` / `Stage T6` benchmark wall *below* the fold; lead immediately with the 2-sentence plain-English pitch, horizontal action links (`Demo Space` · `Install for Chrome / Edge` · `Latest Eval Report` · `Sponsor GPU Runs`), the 12s GIF, the 1-line Fair-Play Lock quote, and one concrete before/after (`26. gxf4`) example.
- **Canonical CWS Title & Short Description (`extension/store/description.txt`, `SUBMISSION.md`, `manifest.json`, `BRAND.md`):**
  - Title: `Second - Local AI Chess Coach for Lichess`
  - Short Description (107 chars): `Plain-English chess move explanations on Lichess, run locally in your browser. Active only after games end.`

**Stale Repo Docs Cleanup Status:**
1. [x] [`PLAN.md`](../PLAN.md) (`L3`, `L31`, `L351`, `L516`, `L576`, `L689`): Updated stale WebGPU runtime claims to `wllama` WASM and updated unqualified `r/chess` / `Lichess forum` launch notes to reference [`docs/RELEASE_PLAN.md`](RELEASE_PLAN.md).
2. [x] [`extension/store/SUBMISSION.md`](../extension/store/SUBMISSION.md): Updated title to `Second - Local AI Chess Coach for Lichess`, marked Microsoft Edge Add-ons as skipped (`PLAN.md` Phase 10 #6), updated Short Description, and updated launch holding note. *(Note: bump remaining `Second-1.0-2B` / `v1.0.0.zip` strings in Sections 4, 6, and 7 to `Second-1.1` / `v1.1.0.zip` right before CWS upload.)*
3. [x] [`SPONSORS.md`](../SPONSORS.md) & [`docs/sponsors_profile.md`](sponsors_profile.md): Replaced stale `Second-1.0-0.8B`/`4B`/`9B` and `Edge Add-ons` references with `Second-1.1` / `v1.2` milestones and Chrome Web Store only.
4. [x] [`demo_space/README.md`](../demo_space/README.md): Clarified that [`demo_space/static/`](../demo_space/static/README.md) (`sdk: static`) powers the live Hugging Face Space and [`demo_space/app.py`](../demo_space/app.py) is optional local Gradio self-hosting.

---

## 6. Launch Calendar (`T-21` to `T+30`), Risk Playbook & Zero-Telemetry KPIs

*Budgeted for a solo TU Delft student at ~6–10 hrs/week (`$0` ad spend).*

### 6.1 Sequenced Launch Calendar

| Phase & Window | Key Actions | Exit Gate |
| :--- | :--- | :--- |
| **Phase A: Pre-Launch Hardening**<br>`T-21` to `T-14` | Train/eval `Second-1.1` (`27B`, `2B`, `0.8B` **done & passed**; finish `4B` + optional Gemini Judge); swap instant `<100 ms` presets in `demo_space/static/` to `Second-1.1-2B` and verify cleanly. | `2B`, `0.8B`, and `4B` pass `testset-1.1` gates; static Demo Space works on mobile & desktop. |
| `T-14` to `T-10` | Export `2B`/`0.8B`/`4B`/`27B` to HF; add Markdown/Study copy card, `0.8B` weak-device onboarding (plus optional `4B` if laptop QA passes), `👎` → GitHub Issue link; record 12s GIF + 60s video; launch GitHub Pages landing site; package `v1.1.0`. | Full manual pass on `extension/TESTING.md` (including `boardOverlay` destroy on lock). |
| `T-10` to `T-7` | Submit `v1.1.0` to **Chrome Web Store** (3–7 day review buffer); ask `#lichess-api-support` API etiquette check + peer-check `lock.ts` with Siderite. | CWS `v1.1.0` approved and live; zero API/fair-play issues. |
| `T-7` to `T-1` | Quiet beta with **15–30 players** (Delftsche Schaakclub, TU Delft `Uknighted`, `v1.0` testers); collect `second_ratings_*.json` + honest CWS reviews. | **5–10 real CWS reviews**, zero P0 bugs, verified `0.8B`/`2B` speeds on student laptops. |
| **Phase B: Technical Wave**<br>`T+0` to `T+3` | **T+0 (Tue–Thu 14:00–15:00 CET, lecture-free afternoon):** `Show HN` + X/Bluesky 12s clip (4h active comment duty). **T+1:** `r/LocalLLaMA` + HF Community Blog. **T+2–3:** `r/chessprogramming` + `ngxson/wllama` Discussions + Wave 1 outreach (`Simon Willison`, `Console.dev`, `Changelog News`, `Fahd Mirza`/`Sam Witteveen`). | HN/Reddit questions answered transparently; static Demo Space handles spike cleanly. |
| `T+4` to `T+7` | **`r/SideProject`** story + `TLDR AI` / `Latent Space` pitches (only if HN/LocalLLaMA hit traction); ship **`v1.1.1` hotfix** for any browser/hardware edge cases. | Extension stable for non-technical chess users. |
| **Phase C: Chess Wave**<br>`T+8` to `T+21` | **T+8–10:** Launch **`Second Chess Coach Users` Lichess Team + Forum**, human-written Lichess Blog, and `r/lichess` clip + courteous `lichess.org/contact` notice. **T+10–14:** Wave 2 outreach (`Perpetual Chess`, `ChessTech`, `En Croissant`, `ChessDojo`, `Coach Andras`, `Noël Studer`). **T+14–18:** Modmail-approved `r/chess` post (with prior comment history). **T+18–21:** Optional `ChessNetwork`/`Banzea`/`Hanging Pawns` emails if social proof is strong. | Zero moderation removals or bans; steady organic CWS install growth. |
| **Phase D: Retention & `v1.2`**<br>`T+22` to `T+30` | Ship `v1.1.x` polish; ingest community `second_ratings_*.json` via `eval/build_eval_v1_1.py` and publish *"What Community Thumbs-Down Reports Caught"*; tally `👍` reactions on Chess.com vs. Firefox tracker issues to pick the first `v1.2` sprint. | `v1.2` training/eval regression set seeded from real users. |

### 6.2 Crisis & Risk Playbook

| Crisis | Immediate Response (First 2 Hours) | Recovery / Prevention |
| :--- | :--- | :--- |
| **Lichess Fair-Play Rumor / 1-Star Spike** | Reply calmly with direct links to `extension/src/lock.ts` and `manifest.json` (fail-closed lock, zero move automation). Never argue defensively. | Pin a "Fair-Play Verification" block + 4s live-lock clip at top of README/landing page; hotfix any URL edge case within 24h. |
| **Viral Screenshot of a Hallucinated Move** | Own it immediately (`"Yes, piece_on_square failed ~1.2% on 27B dev—here is the exact check in rewards/checks.py"`). | Ask for the FEN/move, commit it to `eval/testset-1.2.jsonl`, and link the commit publicly. |
| **CWS Rejection or >7-Day Review Delay** | Check exact permission rejection (`scripting`, `unlimitedStorage`, `wasm-unsafe-eval`). **Hold `Show HN` until CWS is live.** | Slide `T+0` by 1 week rather than launching HN to a broken store link. |
| **HF Hub Throttling on HN Spike** | Static Space (`sdk: static`) cannot OOM/sleep, and pre-cached blunder presets keep working with zero downloads. | Temporarily switch default web-demo download prompt to `0.8B` (`~508 MB`) to cut egress `>2.4x`, or mirror shards to GitHub Releases. |
| **"AI Slop" Pile-On** | Reply with 3 verifiable facts: Stockfish truth (`facts.ts`), `Reward v3` (`check_vague_boilerplate`), offline WASM / zero telemetry + public failure reports. | Zero buzzwords in replies; let code and evals answer. |

### 6.3 Zero-Telemetry KPI Dashboard (100% Platform-Native Counters)

| Metric (Zero Telemetry) | Source | `T+7` Target | `T+30` Target | Fix / Pivot Trigger |
| :--- | :--- | :--- | :--- | :--- |
| **CWS Store Conversion** | CWS Developer Dashboard | ≥ 15% views → installs; ≥ 250 installs | ≥ 1,000 installs | `< 8%` conversion → redo above-the-fold screenshot & Fair-Play badge. |
| **CWS Churn & WAU** | CWS Dashboard (`Uninstalls/Installs`, 7d WAU) | < 45% 7d uninstall ratio; ≥ 120 WAU | < 40% uninstall; ≥ 450 WAU | `> 60%` 48h uninstall → promote `0.8B` (`~508 MB`) as default onboarding tier. |
| **CWS Rating** | Public CWS Listing | ≥ 10 reviews, ≥ 4.3 ★ | ≥ 25 reviews, ≥ 4.4 ★ | `< 3.8 ★` or ≥ 2 fair-play complaints → pause outreach, ship `v1.1.x` fix. |
| **HF Model Downloads** | HF Hub 30-day aggregate repo `downloads` (`27B`, `4B`, `2B`, & `0.8B`) + private Publisher Analytics | ≥ 500 aggregate | ≥ 2,500 aggregate | High `2B` clicks + high 48h CWS uninstalls → default users to `0.8B`. |
| **Demo Space Engagement** | HF Space `likes` & comments | ≥ 30 likes | ≥ 75 likes | High HN clicks + `< 10` likes → make pre-cached presets more prominent. |
| **GitHub & Flywheel** | Stars, Issues, `second_ratings_*.json` PRs/issues | ≥ 250 stars; ≥ 5 user issues | ≥ 500 stars; ≥ 15 ratings batches (≥ 50 positions) | `< 5` rating exports by T+21 → simplify into a 1-click single-position GitHub Issue URL. |
| **Roadmap Demand & Sponsors** | `👍` on Chess.com / Firefox issues; GitHub Sponsors MRR | ≥ 25 tracker `👍`; ≥ \$15/mo | ≥ 75 tracker `👍`; ≥ \$50/mo (Goal 1) | Whichever tracker hits ≥ 40 `👍` first wins the first `v1.2` sprint. |
