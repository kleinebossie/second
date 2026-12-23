# Prompt Format Contract

Python ([`core/python/prompt.py`](../core/python/prompt.py), [`core/python/facts.py`](../core/python/facts.py)) and TypeScript ([`core/ts/src/prompt.ts`](../core/ts/src/prompt.ts), [`core/ts/src/facts.ts`](../core/ts/src/facts.ts)) are the single source of truth for prompt formatting and fact templates.

Byte-for-byte cross-language parity, header schema order, round-trip parsing (`rewards/api.py:parse_prompt`), and piece-on-square grounding are mechanically enforced by:

- 260 golden cases in [`core/golden/`](../core/golden/)
- Live differential parity fuzzing in [`tests/test_differential_parity.py`](../tests/test_differential_parity.py)
- Property-based contract tests in [`tests/test_properties_core.py`](../tests/test_properties_core.py)

## Canonical `explain_move` Example

```text
task: explain_move
level: club
detail: long

FEN: r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4
White to move, move 4.
Move played: d3.
Verdict: Best.
White's winning chances: 51% → 51%.
Best move: d3.
Best line: d3 Bc5 O-O O-O Nc3 h6.
Facts:
- After d3, the position is about equal.
- After d3, Black's best reply is Bc5.
- Bc5 develops the bishop toward the center.
- d3 defends the pawn on e4.
- Material: equal.
- Phase: opening.
- Opening: Italian Game, Two Knights Defense.
```

## Irreducible Style Guidelines (Model Output)

- **`beginner`**: Short sentences (prefer ≤ 15 words), no advanced chess jargon, focus on immediate threats and piece safety.
- **`club`**: Standard tactical and strategic chess terminology and deeper positional plans.
- **Fact authoring rule**: When adding a new fact template, update Python and TypeScript together, use fixed SAN/lowercase-square templates with no raw centipawns, and never claim a piece stands on a square unless it stands there before or after the played move.
