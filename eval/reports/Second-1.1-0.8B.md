# Evaluation Report: Second-1.1-0.8B

- **Model**: Second-1.1-0.8B
- **Date**: 2026-12-03 07:42:29 UTC
- **Test Set**: `eval/testset-1.1.jsonl`
- **Reward Version**: `v3`
- **Total Items**: 320

## 1. Executive Summary

| Metric | Result | Target / Standard |
|---|---|---|
| Total Test Items | 320 | Fixed test set |
| Hard Check Failure Rate | **2.8%** | Lower is better (0% ideal) |
| Mean Reward | **0.9519** | Range -1.0 to 1.0 |
| Mean Soft Score (All) | 0.9912 | Range 0.0 to 1.0 |
| Mean Soft Score (Passing) | 0.9910 | Range 0.0 to 1.0 |
| Verdict Accuracy (Covered) | 99.5% | Concordance with engine |
| Length in Target Band | 100.0% | Correct detail word count |
| Judge Rubric Overall | **3.54 / 5.0** | Gemini Flash evaluation |

## 2. Hard Check Hallucination Metrics

Hard check failures in v3 apply graded penalties up to -1.0. Penalties are -0.50 per fatal hallucination check, -0.35 for one style fault, and -0.70 for two or more.

| Check Name | Failure Rate (%) | Outcome Description |
|---|---|---|
| `legal_moves` | 0.0% | Clean |
| `grounded_moves` | 0.0% | Clean |
| `piece_on_square` | 0.6% | 0.6% failed |
| `verdict_tone` | 0.3% | 0.3% failed |
| `format` | 0.0% | Clean |
| `beginner_jargon` | 0.0% | Clean |
| `coach_voice` | 0.0% | Clean |
| `opening_claims` | 0.0% | Clean |
| `relational_claims` | 0.3% | 0.3% failed |
| `vague_boilerplate` | 1.2% | 1.2% failed |
| `positional_grounding` | 0.3% | 0.3% failed |

## 3. Soft Score Breakdown

Soft scores reward key points, clear suggestions, style fit, and phrasing.

| Soft Metric | Weight | Average Score (0.0 - 1.0) |
|---|---|---|
| `key_point` | 0.42 | 0.9878 |
| `better_move` | 0.23 | 1.0000 |
| `length` | multiplier | 1.0000 |
| `level_fit` | 0.15 | 1.0000 |
| `not_copied` | 0.10 | 0.9910 |
| `no_repeats` | 0.10 | 0.9953 |

## 4. Subgroup Breakdowns

### 4.1 Task Slices

| Task | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `explain_move` | 264 | 2.6% | 0.9547 | 68.9 | 100.0% |
| `explain_position` | 56 | 3.6% | 0.9387 | 69.4 | 100.0% |

### 4.2 Level Slices

| Level | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `beginner` | 160 | 2.5% | 0.9551 | 68.1 | 100.0% |
| `club` | 160 | 3.1% | 0.9486 | 69.9 | 100.0% |

### 4.3 Detail Length Slices

| Detail Mode | Target Band | Count | Avg Words | In Target Band (%) |
|---|---|---|---|---|
| `short` | 25–80 words | 271 | 63.5 | 100.0% |
| `long` | 80–200 words | 49 | 99.3 | 100.0% |

### 4.4 Move Verdict Metrics

- Items with verdict: 264
- Explicit verdict mention rate: 72.7%
- Overall verdict accuracy: 72.3%
- Accuracy among mentions: 99.5%
- Verdict tone check pass rate: 99.6%

## 5. LLM Judge Results

### 5.1 Rubric Ratings (1 to 5 scale)

| Dimension | Average Score (1 to 5) | Description |
|---|---|---|
| `correctness` | 3.46 | Move and fact accuracy |
| `clarity` | 3.99 | Simple and readable text |
| `usefulness` | 2.98 | Chess advice quality |
| `level_fit` | 3.73 | Appropriate depth and vocabulary |
| **Overall Average** | **3.54** | Arithmetic mean of dimensions |

### 5.2 Pairwise Matches (Swap-Consistent)

The judge evaluates each pair twice with swapped order.
If picks disagree across orders, the judge records a tie.

| Opponent Baseline | Total Pairs | Wins | Losses | Ties | Win Rate (%) | LC-WR (%) | Win+Tie (%) | Swap Agreement (%) |
|---|---|---|---|---|---|---|---|---|
| *None* | 0 | 0 | 0 | 0 | 0.0% | 0.0% | 0.0% | 0.0% |

*Note: No opponent baseline files were available for pairwise comparisons.*

## 6. Sample Outputs

### 6.1 Highest Scoring Examples

#### Item `test_002` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 66
```text
The move Be6 is a solid choice that develops the bishop to a strong central square. This setup immediately attacks the white bishop on c4, creating immediate pressure. Black also prepares to threaten a check with Bb4+. Although the engine suggests Nf6 is slightly better, Be6 remains a good move. It keeps the position balanced while forcing White to decide how to handle the developing piece.
```

#### Item `test_003` (Reward: 1.0000)
- **Task**: `explain_position`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 67
```text
The black queen on h5 lacks any defenders, creating a direct threat. White must retreat the queen immediately to safety. The best move is Qd1, which keeps the queen active while avoiding immediate danger. Other options like Qh3 or Qe2 are playable but less precise. Retreating ensures the position remains balanced with equal material. This simple defensive step is crucial in the opening phase to maintain stability.
```

#### Item `test_004` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `beginner`, **Detail**: `long`
- **Passed All Hard**: `True`
- **Word Count**: 90
```text
The move e5 is a blunder because it ignores a better chance. White should play Nxd5 instead. This captures the black pawn and keeps the attack strong. After e5, Black can reply with Nc6 to defend well. This reply makes Black's position much safer. White loses the advantage and the game becomes equal. The best move is clearly Nxd5. It wins material and keeps White ahead. Playing e5 gives Black too much time to organize. White should have taken the pawn immediately. This simple capture leads to a winning position.
```

### 6.2 Lowest Scoring Examples

#### Item `test_050` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 66
```text
White plays Rxd3 to capture the knight and secure a winning advantage. This move leaves the black queen on h6 completely undefended. White now threatens to take the e5 pawn with the knight. Black must respond with Re6 to defend the queen. White holds more central space and is already up a knight. This sequence keeps White in a dominant position with ninety-two percent winning chances.
```

#### Item `test_099` (Reward: -0.5000)
- **Task**: `explain_position`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 67
```text
White holds a winning advantage with an extra bishop. The best move is Rxf6+ to force a sequence. This check wins the queen because the black queen cannot capture the rook. After the exchange, White delivers another check with the queen. The black king must move to d7, allowing White to take the h8 pawn. This tactical line secures a full point for White in the middlegame.
```

#### Item `test_273` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `relational_claims`
- **Word Count**: 64
```text
The move Be2 is a mistake because it allows Black to play Qxf4. This capture wins a pawn and pins the white queen to the king. The best move is f5. This advance gains central space and avoids losing material. It keeps the tension in the center while threatening a quick checkmate. Playing f5 maintains White's winning chances better than the premature bishop retreat.
```
