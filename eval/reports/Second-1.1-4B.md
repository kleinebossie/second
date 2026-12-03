# Evaluation Report: Second-1.1-4B

- **Model**: Second-1.1-4B
- **Date**: 2026-12-03 07:54:43 UTC
- **Test Set**: `eval/testset-1.1.jsonl`
- **Reward Version**: `v3`
- **Total Items**: 320

## 1. Executive Summary

| Metric | Result | Target / Standard |
|---|---|---|
| Total Test Items | 320 | Fixed test set |
| Hard Check Failure Rate | **3.8%** | Lower is better (0% ideal) |
| Mean Reward | **0.9418** | Range -1.0 to 1.0 |
| Mean Soft Score (All) | 0.9935 | Range 0.0 to 1.0 |
| Mean Soft Score (Passing) | 0.9941 | Range 0.0 to 1.0 |
| Verdict Accuracy (Covered) | 99.4% | Concordance with engine |
| Length in Target Band | 100.0% | Correct detail word count |
| Judge Rubric Overall | **3.75 / 5.0** | Gemini Flash evaluation |

## 2. Hard Check Hallucination Metrics

Hard check failures in v3 apply graded penalties up to -1.0. Penalties are -0.50 per fatal hallucination check, -0.35 for one style fault, and -0.70 for two or more.

| Check Name | Failure Rate (%) | Outcome Description |
|---|---|---|
| `legal_moves` | 0.0% | Clean |
| `grounded_moves` | 0.0% | Clean |
| `piece_on_square` | 0.9% | 0.9% failed |
| `verdict_tone` | 0.3% | 0.3% failed |
| `format` | 0.0% | Clean |
| `beginner_jargon` | 0.0% | Clean |
| `coach_voice` | 0.0% | Clean |
| `opening_claims` | 0.0% | Clean |
| `relational_claims` | 0.3% | 0.3% failed |
| `vague_boilerplate` | 1.2% | 1.2% failed |
| `positional_grounding` | 0.9% | 0.9% failed |

## 3. Soft Score Breakdown

Soft scores reward key points, clear suggestions, style fit, and phrasing.

| Soft Metric | Weight | Average Score (0.0 - 1.0) |
|---|---|---|
| `key_point` | 0.42 | 0.9887 |
| `better_move` | 0.23 | 1.0000 |
| `length` | multiplier | 1.0000 |
| `level_fit` | 0.15 | 1.0000 |
| `not_copied` | 0.10 | 0.9937 |
| `no_repeats` | 0.10 | 1.0000 |

## 4. Subgroup Breakdowns

### 4.1 Task Slices

| Task | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `explain_move` | 264 | 2.6% | 0.9577 | 68.6 | 100.0% |
| `explain_position` | 56 | 8.9% | 0.8668 | 68.7 | 100.0% |

### 4.2 Level Slices

| Level | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `beginner` | 160 | 4.4% | 0.9313 | 68.1 | 100.0% |
| `club` | 160 | 3.1% | 0.9523 | 69.1 | 100.0% |

### 4.3 Detail Length Slices

| Detail Mode | Target Band | Count | Avg Words | In Target Band (%) |
|---|---|---|---|---|
| `short` | 25–80 words | 271 | 62.4 | 100.0% |
| `long` | 80–200 words | 49 | 103.1 | 100.0% |

### 4.4 Move Verdict Metrics

- Items with verdict: 264
- Explicit verdict mention rate: 68.2%
- Overall verdict accuracy: 67.8%
- Accuracy among mentions: 99.4%
- Verdict tone check pass rate: 99.6%

## 5. LLM Judge Results

### 5.1 Rubric Ratings (1 to 5 scale)

| Dimension | Average Score (1 to 5) | Description |
|---|---|---|
| `correctness` | 3.77 | Move and fact accuracy |
| `clarity` | 4.19 | Simple and readable text |
| `usefulness` | 3.13 | Chess advice quality |
| `level_fit` | 3.90 | Appropriate depth and vocabulary |
| **Overall Average** | **3.75** | Arithmetic mean of dimensions |

### 5.2 Pairwise Matches (Swap-Consistent)

The judge evaluates each pair twice with swapped order.
If picks disagree across orders, the judge records a tie.

| Opponent Baseline | Total Pairs | Wins | Losses | Ties | Win Rate (%) | LC-WR (%) | Win+Tie (%) | Swap Agreement (%) |
|---|---|---|---|---|---|---|---|---|
| `Second-1.1-2B_test_outputs` | 320 | 155 | 88 | 77 | 48.4% | 60.5% | 72.5% | 80.0% |

## 6. Sample Outputs

### 6.1 Highest Scoring Examples

#### Item `test_001` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 61
```text
The move Nf6 is a blunder because it ignores the undefended queen on h5. White replies with Bxd7+, forcing Black to lose time or material. This simple check ruins Black's position and drops winning chances significantly. The best move is Qa5+, which safely relocates the queen while keeping pressure. Developing the knight here is too slow when a direct check exists.
```

#### Item `test_002` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 63
```text
The move Be6 is a solid choice that develops the bishop while attacking the white piece on c4. This creates immediate tension and forces White to respond carefully. Although the engine suggests Nf6 is slightly better, Be6 remains a good option. It prepares for future play and keeps the position balanced with equal material. Black maintains a flexible setup in this opening phase.
```

#### Item `test_003` (Reward: 1.0000)
- **Task**: `explain_position`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 62
```text
The white queen sits on h5 without any defenders. This exposes it to immediate danger from black pieces. The best move is Qd1 to retreat the queen safely. This move keeps the position balanced and avoids losing material. Other options like Qh3 or Qe2 are less precise. Retreating allows white to develop other pieces while maintaining equal material in this opening phase.
```

### 6.2 Lowest Scoring Examples

#### Item `test_134` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `relational_claims`
- **Word Count**: 57
```text
Black plays Nxc2 to win the rook. This move is the best choice. White must reply with Bxf1 to stop a quick check. Black is already winning because of extra material. The open e-file helps Black attack. White cannot defend the rook on a1. This simple capture secures a huge advantage. Black controls the game easily now.
```

#### Item `test_171` (Reward: -0.5000)
- **Task**: `explain_position`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 55
```text
White plays Qh6+ to win. This move checks the black king. The black queen must move to h7. White then takes the rook on d6. Black recaptures with the queen. White trades queens and keeps the extra pawns. This simple plan secures a clear win. The undefended queen on g6 helps create this strong attack.
```

#### Item `test_198` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 51
```text
The move c3 is a solid choice for White. It prepares to control the center safely. Black holds an extra bishop right now. Black will likely push the e pawn next. This keeps the game balanced. White plays well by supporting the d4 pawn. The position remains equal after this move.
```
