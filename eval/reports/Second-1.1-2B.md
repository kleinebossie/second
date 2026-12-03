# Evaluation Report: Second-1.1-2B

- **Model**: Second-1.1-2B
- **Date**: 2026-12-03 07:48:31 UTC
- **Test Set**: `eval/testset-1.1.jsonl`
- **Reward Version**: `v3`
- **Total Items**: 320

## 1. Executive Summary

| Metric | Result | Target / Standard |
|---|---|---|
| Total Test Items | 320 | Fixed test set |
| Hard Check Failure Rate | **2.8%** | Lower is better (0% ideal) |
| Mean Reward | **0.9530** | Range -1.0 to 1.0 |
| Mean Soft Score (All) | 0.9930 | Range 0.0 to 1.0 |
| Mean Soft Score (Passing) | 0.9928 | Range 0.0 to 1.0 |
| Verdict Accuracy (Covered) | 100.0% | Concordance with engine |
| Length in Target Band | 100.0% | Correct detail word count |
| Judge Rubric Overall | **3.60 / 5.0** | Gemini Flash evaluation |

## 2. Hard Check Hallucination Metrics

Hard check failures in v3 apply graded penalties up to -1.0. Penalties are -0.50 per fatal hallucination check, -0.35 for one style fault, and -0.70 for two or more.

| Check Name | Failure Rate (%) | Outcome Description |
|---|---|---|
| `legal_moves` | 0.0% | Clean |
| `grounded_moves` | 0.0% | Clean |
| `piece_on_square` | 0.6% | 0.6% failed |
| `verdict_tone` | 0.0% | Clean |
| `format` | 0.0% | Clean |
| `beginner_jargon` | 0.0% | Clean |
| `coach_voice` | 0.0% | Clean |
| `opening_claims` | 0.0% | Clean |
| `relational_claims` | 0.0% | Clean |
| `vague_boilerplate` | 0.6% | 0.6% failed |
| `positional_grounding` | 1.9% | 1.9% failed |

## 3. Soft Score Breakdown

Soft scores reward key points, clear suggestions, style fit, and phrasing.

| Soft Metric | Weight | Average Score (0.0 - 1.0) |
|---|---|---|
| `key_point` | 0.42 | 0.9859 |
| `better_move` | 0.23 | 1.0000 |
| `length` | multiplier | 1.0000 |
| `level_fit` | 0.15 | 1.0000 |
| `not_copied` | 0.10 | 0.9956 |
| `no_repeats` | 0.10 | 0.9953 |

## 4. Subgroup Breakdowns

### 4.1 Task Slices

| Task | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `explain_move` | 264 | 1.9% | 0.9698 | 68.0 | 100.0% |
| `explain_position` | 56 | 7.1% | 0.8738 | 71.4 | 100.0% |

### 4.2 Level Slices

| Level | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `beginner` | 160 | 3.8% | 0.9354 | 68.5 | 100.0% |
| `club` | 160 | 1.9% | 0.9707 | 68.7 | 100.0% |

### 4.3 Detail Length Slices

| Detail Mode | Target Band | Count | Avg Words | In Target Band (%) |
|---|---|---|---|---|
| `short` | 25–80 words | 271 | 61.6 | 100.0% |
| `long` | 80–200 words | 49 | 107.6 | 100.0% |

### 4.4 Move Verdict Metrics

- Items with verdict: 264
- Explicit verdict mention rate: 69.7%
- Overall verdict accuracy: 69.7%
- Accuracy among mentions: 100.0%
- Verdict tone check pass rate: 100.0%

## 5. LLM Judge Results

### 5.1 Rubric Ratings (1 to 5 scale)

| Dimension | Average Score (1 to 5) | Description |
|---|---|---|
| `correctness` | 3.59 | Move and fact accuracy |
| `clarity` | 4.05 | Simple and readable text |
| `usefulness` | 2.99 | Chess advice quality |
| `level_fit` | 3.75 | Appropriate depth and vocabulary |
| **Overall Average** | **3.60** | Arithmetic mean of dimensions |

### 5.2 Pairwise Matches (Swap-Consistent)

The judge evaluates each pair twice with swapped order.
If picks disagree across orders, the judge records a tie.

| Opponent Baseline | Total Pairs | Wins | Losses | Ties | Win Rate (%) | LC-WR (%) | Win+Tie (%) | Swap Agreement (%) |
|---|---|---|---|---|---|---|---|---|
| `Second-1.1-0.8B_test_outputs` | 320 | 119 | 122 | 79 | 37.2% | 49.5% | 61.9% | 77.5% |

## 6. Sample Outputs

### 6.1 Highest Scoring Examples

#### Item `test_001` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 62
```text
The move Nf6 is a blunder because it ignores the immediate threat to the queen. White simply plays Bxd7+ to win material. The best move is Qa5+, which saves the queen and keeps Black's winning chances high. Developing the knight here allows White to capture the undefended queen or check the king. Always prioritize piece safety over premature development in the opening.
```

#### Item `test_002` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 68
```text
The move Be6 is a solid choice that develops the bishop while attacking the white piece on c4. This creates immediate pressure and threatens a check with Bb4. Although Nf6 is technically the best option, Be6 remains a good move. White will likely respond by capturing the bishop with Bxe6 to remove the threat. The position stays balanced with equal material as the game enters the opening phase.
```

#### Item `test_003` (Reward: 1.0000)
- **Task**: `explain_position`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 57
```text
The white queen sits on h5 without any defenders. This exposed piece creates immediate danger and wastes time. The best move is Qd1 to retreat safely. This keeps the position balanced and avoids unnecessary risks. Other moves like Qh3 or Qe2 are less precise. Retreating the queen allows white to develop other pieces while maintaining equal material.
```

### 6.2 Lowest Scoring Examples

#### Item `test_293` (Reward: -0.3500)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `positional_grounding`
- **Word Count**: 65
```text
The move Nbd2 is a mistake because it misses a strong attack. White should play Bg6+ immediately to force the black king back. This check starts a winning sequence where White keeps the initiative. By choosing Nbd2, White allows Black to reply with Qc8, which reduces White's winning chances significantly. The position remains equal in material, but White loses the advantage by not striking now.
```

#### Item `test_177` (Reward: -0.5000)
- **Task**: `explain_position`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 62
```text
Black should play f5 plus to check the white king. This move forces White to capture with the g pawn. After White takes, Black recaptures and wins the rook on b4. The open e-file helps Black attack. Black is already up one pawn. This check leads to a winning endgame for Black. Other moves like b3 or Rb5 are not as strong.
```

#### Item `test_135` (Reward: -0.8500)
- **Task**: `explain_position`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square, positional_grounding`
- **Word Count**: 64
```text
White should play Bxe4 to take the black knight. This move wins a piece because the knight has no safe squares. After White captures, Black must recapture with a pawn. Then White plays Qb3 to attack the queen. Black moves the queen away, and White takes the rook on b7. This sequence leaves White with extra material and a strong advantage in the opening.
```
