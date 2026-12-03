# Evaluation Report: Second-1.1-27B-dev

- **Model**: Second-1.1-27B-dev
- **Date**: 2026-11-23 05:35:25 UTC
- **Test Set**: `eval/devset-1.1.jsonl`
- **Reward Version**: `v3`
- **Total Items**: 160

## 1. Executive Summary

| Metric | Result | Target / Standard |
|---|---|---|
| Total Test Items | 160 | Fixed test set |
| Hard Check Failure Rate | **5.6%** | Lower is better (0% ideal) |
| Mean Reward | **0.9112** | Range -1.0 to 1.0 |
| Mean Soft Score (All) | 0.9888 | Range 0.0 to 1.0 |
| Mean Soft Score (Passing) | 0.9883 | Range 0.0 to 1.0 |
| Verdict Accuracy (Covered) | 100.0% | Concordance with engine |
| Length in Target Band | 100.0% | Correct detail word count |

## 2. Hard Check Hallucination Metrics

Hard check failures in v3 apply graded penalties up to -1.0. Penalties are -0.50 per fatal hallucination check, -0.35 for one style fault, and -0.70 for two or more.

| Check Name | Failure Rate (%) | Outcome Description |
|---|---|---|
| `legal_moves` | 0.0% | Clean |
| `grounded_moves` | 0.0% | Clean |
| `piece_on_square` | 1.2% | 1.2% failed |
| `verdict_tone` | 0.0% | Clean |
| `format` | 0.0% | Clean |
| `beginner_jargon` | 0.0% | Clean |
| `coach_voice` | 0.0% | Clean |
| `opening_claims` | 0.0% | Clean |
| `relational_claims` | 0.0% | Clean |
| `vague_boilerplate` | 1.2% | 1.2% failed |
| `positional_grounding` | 3.1% | 3.1% failed |

## 3. Soft Score Breakdown

Soft scores reward key points, clear suggestions, style fit, and phrasing.

| Soft Metric | Weight | Average Score (0.0 - 1.0) |
|---|---|---|
| `key_point` | 0.42 | 0.9850 |
| `better_move` | 0.23 | 1.0000 |
| `length` | multiplier | 1.0000 |
| `level_fit` | 0.15 | 1.0000 |
| `not_copied` | 0.10 | 0.9751 |
| `no_repeats` | 0.10 | 0.9938 |

## 4. Subgroup Breakdowns

### 4.1 Task Slices

| Task | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `explain_move` | 132 | 5.3% | 0.9152 | 69.5 | 100.0% |
| `explain_position` | 28 | 7.1% | 0.8918 | 69.8 | 100.0% |

### 4.2 Level Slices

| Level | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `beginner` | 80 | 6.2% | 0.8976 | 69.1 | 100.0% |
| `club` | 80 | 5.0% | 0.9247 | 69.9 | 100.0% |

### 4.3 Detail Length Slices

| Detail Mode | Target Band | Count | Avg Words | In Target Band (%) |
|---|---|---|---|---|
| `short` | 25–80 words | 135 | 63.0 | 100.0% |
| `long` | 80–200 words | 25 | 104.5 | 100.0% |

### 4.4 Move Verdict Metrics

- Items with verdict: 132
- Explicit verdict mention rate: 65.9%
- Overall verdict accuracy: 65.9%
- Accuracy among mentions: 100.0%
- Verdict tone check pass rate: 100.0%

## 5. LLM Judge Results

*The runner skipped LLM judge evaluation for this run.*
To enable judge evaluation, provide GEMINI_API_KEY in environment or .env file.

## 6. Sample Outputs

### 6.1 Highest Scoring Examples

#### Item `dev_001` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 59
```text
The move b5 is an inaccuracy that weakens Black's position. White responds best with e4 to seize central space. This allows White to maintain their lead in piece development. The better choice is Nh5. This move keeps Black's pieces active and challenges White's bishop immediately. Playing Nh5 leads to a more dynamic game where Black fights for equality effectively.
```

#### Item `dev_002` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 55
```text
The move d3 is the best choice here. It supports the e4 pawn and prepares to develop the bishop. Black usually responds with Be7 to finish castling. The tension between the e4 and d5 pawns remains active. Material stays equal in this opening phase. This setup keeps White's position solid and flexible for the middlegame.
```

#### Item `dev_003` (Reward: 1.0000)
- **Task**: `explain_position`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 62
```text
Black should play d4 to seize central space and challenge White immediately. This move creates strong tension against the e4 pawn while expanding control. Alternatives like dxe4 or a6 are less ambitious and allow White to equalize easily. Pushing the d-pawn forward forces White to react and keeps Black's winning chances above fifty percent. This active approach defines the opening phase effectively.
```

### 6.2 Lowest Scoring Examples

#### Item `dev_159` (Reward: -0.3500)
- **Task**: `explain_position`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `vague_boilerplate`
- **Word Count**: 64
```text
White should play Bb3 to keep the bishop safe and active. Capturing the knight with Nxc6 is possible but less strong. The position has equal material in the middlegame. Moving the bishop to b3 avoids trouble and prepares for future attacks. This move gives White the best chance to win. Other moves like Be2 are slower and do not improve the position as well.
```

#### Item `dev_054` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 68
```text
White must play Bxf7+ immediately to exploit the undefended f7 square. This sacrifice forces the black king to capture on f7, exposing it to danger. The follow-up knight checks drive the king further back while White gains a strong central knight on e6. This sequence creates lasting pressure and development advantages that justify the material loss. No other move offers such a decisive initiative in this opening phase.
```

#### Item `dev_101` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 64
```text
White must play Rxe5+ to win. This move checks the black king and takes the pawn. Black has no choice but to capture the rook with the king. Now the white pawn on f4 moves forward to check again. The black king runs away, and the white king takes the undefended rook on d4. This sequence wins material and secures the victory for White.
```
