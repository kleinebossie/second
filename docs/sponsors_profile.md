# GitHub Sponsors Setup Kit for Second

This file holds the profile copy and tier drafts for **Second** (`kleinebossie/second`) on GitHub Sponsors.

---

## 1. Quick Profile Details

| Field | Content |
|---|---|
| **Sponsorship Account** | Individual (`kleinebossie`) |
| **Short Description (Bio)** *(Max 160 chars)* | `Building Second: a free, open-source Lichess side panel that runs Stockfish and a small local AI model in your browser for post-game review.` |
| **Repository with Sponsors button** | Enabled via `.github/FUNDING.yml` |

---

## 2. Profile Overview Markdown

*Copy and paste the markdown below into the Introduction field on GitHub Sponsors:*

```markdown
### Hi, I'm Joe. I build Second.

**Second** is a free, open-source browser side panel for reviewing finished Lichess and Chess.com games.

Stockfish gives you an evaluation (`+1.4`, `-3.2`) and a line of moves, but it does not explain the idea in plain English. Second pairs Stockfish with a small fine-tuned Qwen 3.5 model running locally in your browser (`wllama` WebAssembly) so you can read short post-game explanations without subscriptions, accounts, or API keys.

- **Open weights and open source:** `Second-1.1` models (`0.8B`, `2B`, `4B`, and the `27B` teacher adapter) trained with SFT and GRPO under deterministic chess checks, released under Apache 2.0 (extension under GPLv3).
- **Local in the browser:** Stockfish and the language model run on your computer via WebAssembly. Turn off optional Lichess Cloud Eval in Settings to evaluate positions offline after the model download.
- **Post-game only:** Active only on `/analysis`, `/study/...`, and finished games confirmed by Lichess. Locked during live games and puzzles on the active Lichess tab.

---

### What sponsorships pay for

Second is a solo student side project with no ads, paywalls, or investors. Training and testing language models still costs money:

1. **GPU compute:** Renting GPUs (Colab, RunPod, Lambda) for SFT and GRPO runs on `v1.2` models.
2. **Evaluation runs:** Running automated judge checks on the `320`-item `testset-1.1` benchmark and future test sets.
3. **Distribution:** Chrome Web Store fees and basic hosting costs.

Everything goes toward compute, evaluations, and keeping Second free and open source.
```

---

## 3. Recommended Sponsorship Tiers

### Monthly Tiers

#### Tier 1: $3 / month (Pawn)
- **Description:**
  > Help cover basic project and evaluation costs.
  >
  > - Your name listed in `SPONSORS.md` (if you want)
  > - GitHub Sponsor badge on your profile
- **Welcome Message:**
  > Thanks for sponsoring Second. It helps cover benchmark runs and project upkeep.

#### Tier 2: $10 / month (Knight)
- **Description:**
  > Helps fund test runs and extension releases.
  >
  > - All Pawn perks
  > - Early access to pre-release GGUF builds when testing new checkpoints
  > - Input on roadmap priorities
- **Welcome Message:**
  > Thanks for backing Second. Let me know if there are positions or features you want me to look at.

#### Tier 3: $25 / month (Bishop)
- **Description:**
  > Covers rented cloud GPU hours for SFT and GRPO training runs.
  >
  > - All Knight perks
  > - Funds roughly 10 to 15 hours of rented GPU time
  > - Credit in release notes and Hugging Face model cards
- **Welcome Message:**
  > Thanks for backing Second. This goes directly toward GPU hours for training runs.

#### Tier 4: $50 / month (Rook)
- **Description:**
  > Helps fund larger model experiments (`4B` and up) and multi-browser work.
  >
  > - All Bishop perks
  > - Direct feedback channel for test positions you want evaluated
  > - Credit on a release checkpoint or benchmark update
- **Welcome Message:**
  > Thanks for the support. Feel free to send over test positions or bug reports anytime.

#### Tier 5: $250 / month (Queen / Organization)
- **Description:**
  > For clubs or organizations that want to sponsor open-source chess tooling.
  >
  > - All Rook perks
  > - Logo and link in `README.md` and `SPONSORS.md`
- **Welcome Message:**
  > Thanks for sponsoring Second. Reach out with the logo and link you would like listed.

---

### One-Time Tiers

- **$5:** One-time tip to help cover project costs.
- **$25:** Covers a few hours of cloud GPU time for training experiments.
- **$100:** Covers a full fine-tuning and evaluation run.
- **$500:** Credit in the release notes of the next major release.

---

## 4. Sponsorship Goals

- **Goal 1: $50 / month (Eval and Store Costs)**
  > Covers monthly automated judge runs on the `320`-item benchmark and store fees.
- **Goal 2: $200 / month (Training Compute for `v1.2`)**
  > Covers cloud GPU compute for `v1.2` model training alongside Chess.com and Firefox work.
- **Goal 3: $500 / month (Larger Experiments and Multi-Platform)**
  > Covers larger model checkpoints and ongoing Firefox/multi-site support.

---

## 5. Sponsor Update Template

```markdown
**Title:** Second Update: [Milestone Name]

Hi everyone,

Here is what sponsorships funded this month:
- **Models:** [e.g. Tested Second-1.1-0.8B with updated board facts and claim check on 100 fresh positions]
- **Extension:** [e.g. Shipped v1.1.2 with 0.8B default and Windows WebGPU stability fixes]
- **Compute:** [e.g. X GPU hours on Colab/RunPod for training and evaluation]

Next up:
- [Next milestone, e.g. Chess.com or Firefox support for v1.2]

Thanks for the support,
Joe
```
