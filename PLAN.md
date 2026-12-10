# Second — Roadmap & Settled Decisions

> Historical build logs for completed Phases 0–11 live in git history and [`eval/reports/`](eval/reports/). Executable contracts (types, Python/TS parity, architecture boundaries, license hygiene, fair-play lock proofs) live in [`tests/`](tests/) and [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Current Status (`v1.1` Shipped)

- **Models:** `Second-1.1-27B` (teacher) distilled to `0.8B`, `2B`, and `4B` (`Q4_K_M` GGUF on Hugging Face). `v1.0` is frozen at `Second-1.0-2B`.
- **Extension (`v1.1.0`):** Chrome/Edge MV3 side panel running local Stockfish WASM + `wllama` with a fail-closed Lichess live-game lock.
- **Demo Space:** Static in-browser demo in [`demo_space/static/`](demo_space/static/).
- **Active Launch:** Follow [`docs/LAUNCH_CALENDAR.md`](docs/LAUNCH_CALENDAR.md) and [`docs/RELEASE_PLAN.md`](docs/RELEASE_PLAN.md).

## Next (`v1.2+`)

1. Collect opt-in exported thumbs-up/down ratings from `v1.1` users to expand `eval/devset` and `eval/testset` for the next recipe cycle.
2. Add **Chess.com** DOM support with the same fail-closed live-game lock guarantees.
3. Port the extension to **Firefox**.

## Irreducible Decisions (Non-Negotiable)

- **One version = one recipe:** Facts, data, rewards, and model family stay locked within a major.minor version.
- **Stockfish supplies chess truth; the LLM explains:** Never ask the model to calculate variations beyond provided facts.
- **Open-weight training hygiene:** Training/distillation uses Apache 2.0 / MIT open-weight models only (enforced in [`tests/test_architecture_and_policies.py`](tests/test_architecture_and_policies.py)); Gemini is strictly offline evaluation only.
- **Dual licensing:** Apache 2.0 for models, core, training, rewards, and eval; **GPLv3** for [`extension/`](extension/) (bundles Stockfish).
- **Zero telemetry & fail-closed fair play:** No analytics; analysis unlocks only on `/analysis`, valid `/study/{id}`, and Lichess-API-confirmed finished games (enforced in [`extension/test/lock.property.test.ts`](extension/test/lock.property.test.ts) and [`tests/test_formal_invariants.py`](tests/test_formal_invariants.py)).
- **Browser runtime:** Local CPU WebAssembly (`wllama`); thinking mode stays disabled in the extension.
- **Out of scope for now:** Non-English languages, additional rating tiers, LLM judge inside the RL loop.
