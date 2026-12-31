# Second — Roadmap & Settled Decisions

> Historical build logs for completed Phases 0–11 live in git history and [`eval/reports/`](eval/reports/). Executable contracts (types, Python/TS parity, architecture boundaries, license hygiene, fair-play lock proofs) live in [`tests/`](tests/) and [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Current Status (`v1.2` Shipped, `v1.3` Ready for Review)

- **Models:** `Second-1.1-27B` (teacher) distilled to `0.8B`, `2B`, and `4B` (`Q4_K_M` GGUF on Hugging Face). `v1.0` is frozen at `Second-1.0-2B`.
- **Recipe 1.2:** `Second-1.2-0.8B` and `Second-1.2-2B`, trained on new 27B texts with Reward v4 (claim check + substance score). There is no 1.2 `4B`; it stays at 1.1. See [`docs/TRAINING_1_2.md`](docs/TRAINING_1_2.md) and [`eval/reports/Second-1.2.md`](eval/reports/Second-1.2.md).
- **Recipe 1.3:** code finds and proves the reason, `Second-1.3-0.8B` only words it, and code checks every text. One model instead of two. See [`docs/TRAINING_1_3.md`](docs/TRAINING_1_3.md).
- **Extension (`v1.2.0`):** Chrome, Edge and desktop Firefox side panel running local Stockfish WASM + `wllama` with a fail-closed live-game lock for Lichess and Chess.com.
- **Demo Space:** Static in-browser demo in [`demo_space/static/`](demo_space/static/).
- **Active Launch:** Follow [`docs/LAUNCH_CALENDAR.md`](docs/LAUNCH_CALENDAR.md) and [`docs/RELEASE_PLAN.md`](docs/RELEASE_PLAN.md).

## Next (after `v1.3`)

1. Collect opt-in exported thumbs-up/down ratings from users to expand `eval/devset` and `eval/testset` for the next recipe cycle.

## Irreducible Decisions (Non-Negotiable)

- **One version = one recipe:** Facts, data, rewards, and model family stay locked within a major.minor version.
- **Stockfish supplies chess truth; the LLM explains:** Never ask the model to calculate variations beyond provided facts.
- **Open-weight training hygiene:** Training/distillation uses Apache 2.0 / MIT open-weight models only (enforced in [`tests/test_architecture_and_policies.py`](tests/test_architecture_and_policies.py)); Gemini is strictly offline evaluation only.
- **Dual licensing:** Apache 2.0 for models, core, training, rewards, and eval; **GPLv3** for [`extension/`](extension/) (bundles Stockfish).
- **Zero telemetry & fail-closed fair play:** No analytics; analysis unlocks only on `/analysis`, valid `/study/{id}`, and finished games that Lichess or Chess.com confirms (enforced in [`extension/test/lock.property.test.ts`](extension/test/lock.property.test.ts) and [`tests/test_formal_invariants.py`](tests/test_formal_invariants.py)).
- **Browser runtime:** Local CPU WebAssembly (`wllama`); thinking mode stays disabled in the extension.
- **Out of scope for now:** Non-English languages, additional rating tiers, LLM judge inside the RL loop.
