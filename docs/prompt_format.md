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

## The 1.3 Tasks

Version 1.3 sends notes instead of facts. [`coachNotes.ts`](../extension/src/core/coachNotes.ts) writes them, and [`coachCheck.ts`](../extension/src/core/coachCheck.ts) checks the answer. The system message is `You are Second, a chess assistant. You explain chess positions and moves clearly using the provided facts.` The answer starts after an empty `<think>` block.

```text
task: say_it
Black played Nec5, a blunder.
MAIN POINT: The move Nec5 is a blunder because it loses a knight. White takes the knight on c5 with Bxc5.
BETTER MOVE: The best move is Ndc5, which keeps the position about equal.
EVALUATION: White is now winning.
```

```text
task: say_position
Black is to move.
WHO IS BETTER: White is winning.
BEST MOVE: The best move is h6, which prepares g5.
REPLY (optional): White's best reply is f3, which attacks the knight on e4.
```

```text
task: go_on
Black played Bxc3+, a fine move.
ALREADY SAID: Black takes the knight on c3 with Bxc3+, and White takes back with bxc3.
WHAT COMES NEXT: After Rd8, White gives check and attacks the pawn on h6 with Qh7+, and Black steps out of the check with Kf8.
WITH THE BETTER MOVE: With Rd8 instead, White moves the bishop out of danger with Bg3.
```

## Irreducible Style Guidelines (Model Output)

- **`beginner`**: Short sentences (prefer ≤ 15 words), no advanced chess jargon, focus on immediate threats and piece safety.
- **`club`**: Standard tactical and strategic chess terminology and deeper positional plans.
- **Fact authoring rule**: When adding a new fact template, update Python and TypeScript together, use fixed SAN/lowercase-square templates with no raw centipawns, and never claim a piece stands on a square unless it stands there before or after the played move.
