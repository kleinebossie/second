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
detail: short

FEN: r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4
White to move, move 4.
Move played: Ng5.
Verdict: Good.
White's winning chances: 54% → 53%.
Best move: d3.
Best line: d3 Bc5 c3 d6.
Facts:
- Ng5 attacks the pawn on f7 together with the bishop on c4.
- After Ng5, Black's best reply is d5.
- White threatens Bxf7+.
- Material: equal.
- Phase: opening.
- Opening: Italian Game, Two Knights Defense.
```

## Irreducible Style Guidelines (Model Output)

- **`beginner`**: Short sentences (prefer ≤ 15 words), no advanced chess jargon, focus on immediate threats and piece safety.
- **`club`**: Standard tactical and strategic chess terminology and deeper positional plans.
- **Fact authoring rule**: When adding a new fact template, update Python and TypeScript together, use fixed SAN/lowercase-square templates with no raw centipawns, and never claim a piece stands on a square unless it stands there before or after the played move.
