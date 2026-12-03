# Evaluation Report: Second-1.1-27B-SFT-dev

- **Model**: Second-1.1-27B-SFT-dev
- **Date**: 2026-11-23 05:35:23 UTC
- **Test Set**: `eval/devset-1.1.jsonl`
- **Reward Version**: `v3`
- **Total Items**: 160

## 1. Executive Summary

| Metric | Result | Target / Standard |
|---|---|---|
| Total Test Items | 160 | Fixed test set |
| Hard Check Failure Rate | **3.1%** | Lower is better (0% ideal) |
| Mean Reward | **0.9327** | Range -1.0 to 1.0 |
| Mean Soft Score (All) | 0.9768 | Range 0.0 to 1.0 |
| Mean Soft Score (Passing) | 0.9761 | Range 0.0 to 1.0 |
| Verdict Accuracy (Covered) | 99.0% | Concordance with engine |
| Length in Target Band | 96.9% | Correct detail word count |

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
| `vague_boilerplate` | 0.6% | 0.6% failed |
| `positional_grounding` | 1.2% | 1.2% failed |

## 3. Soft Score Breakdown

Soft scores reward key points, clear suggestions, style fit, and phrasing.

| Soft Metric | Weight | Average Score (0.0 - 1.0) |
|---|---|---|
| `key_point` | 0.42 | 0.9831 |
| `better_move` | 0.23 | 0.9969 |
| `length` | multiplier | 0.9984 |
| `level_fit` | 0.15 | 0.9999 |
| `not_copied` | 0.10 | 0.9560 |
| `no_repeats` | 0.10 | 0.9906 |

## 4. Subgroup Breakdowns

### 4.1 Task Slices

| Task | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `explain_move` | 132 | 3.0% | 0.9349 | 69.9 | 97.0% |
| `explain_position` | 28 | 3.6% | 0.9226 | 69.5 | 96.4% |

### 4.2 Level Slices

| Level | Count | Hard Fail (%) | Mean Reward | Avg Words | In Band (%) |
|---|---|---|---|---|---|
| `beginner` | 80 | 3.8% | 0.9246 | 68.2 | 98.8% |
| `club` | 80 | 2.5% | 0.9409 | 71.4 | 95.0% |

### 4.3 Detail Length Slices

| Detail Mode | Target Band | Count | Avg Words | In Target Band (%) |
|---|---|---|---|---|
| `short` | 25–80 words | 135 | 65.9 | 97.0% |
| `long` | 80–200 words | 25 | 90.9 | 96.0% |

### 4.4 Move Verdict Metrics

- Items with verdict: 132
- Explicit verdict mention rate: 74.2%
- Overall verdict accuracy: 73.5%
- Accuracy among mentions: 99.0%
- Verdict tone check pass rate: 100.0%

## 5. LLM Judge Results

*The runner skipped LLM judge evaluation for this run.*
To enable judge evaluation, provide GEMINI_API_KEY in environment or .env file.

## 6. Sample Outputs

### 6.1 Highest Scoring Examples

#### Item `dev_001` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 65
```text
The move b5 is an inaccuracy because it neglects piece activity while White already leads in development. Pushing the b-pawn too early allows White to strike with e4, gaining central space. The best move is Nh5, which keeps Black's pieces active and prepares to challenge White's bishop. This approach maintains better chances by focusing on piece play rather than premature pawn advances on the flank.
```

#### Item `dev_002` (Reward: 1.0000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 63
```text
The move d3 is the best choice here. It supports the e4 pawn and prepares to develop the bishop. Black faces central tension between the e4 and d5 pawns. The most natural reply for Black is Be7. This setup keeps material equal while White prepares a solid kingside fianchetto. The position remains balanced with equal chances for both sides in this opening phase.
```

#### Item `dev_003` (Reward: 1.0000)
- **Task**: `explain_position`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `True`
- **Word Count**: 69
```text
Black should play d4 to seize central space and challenge White immediately. This move creates strong tension against the e4 pawn and restricts White's piece development. Alternatives like dxe4 or a6 are less effective because they allow White to equalize easily. By advancing the d-pawn, Black takes control of the center and forces White to react defensively. This aggressive approach gives Black a slight edge in the opening phase.
```

### 6.2 Lowest Scoring Examples

#### Item `dev_159` (Reward: -0.3500)
- **Task**: `explain_position`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `vague_boilerplate`
- **Word Count**: 64
```text
White should play Bb3 to keep the bishop safe and active. Capturing the knight with Nxc6 is possible but less strong. The position has equal material in the middlegame. Moving the bishop to b3 avoids trouble and prepares for future attacks. This move gives White the best chances to win. Other moves like Be2 are slower and do not improve the position as well.
```

#### Item `dev_041` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `beginner`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 66
```text
Black must play Rb1 to attack the undefended rook on g1. This is the only move that keeps the winning chances alive. White will likely capture the bishop on a2 next. If Black does not move the rook, White will simply take the rook on b1. The open d-file helps the black king move forward. This active rook move creates a strong threat against White's pieces.
```

#### Item `dev_054` (Reward: -0.5000)
- **Task**: `explain_move`, **Level**: `club`, **Detail**: `short`
- **Passed All Hard**: `False`
- **Failed Checks**: `piece_on_square`
- **Word Count**: 66
```text
White must play Bxf7+ immediately to exploit the undefended f7 square. This sacrifice forces the black king to capture on f7, removing its safety. The follow-up knight check on g5 drives the king further back to e8. White then places the knight on e6 with a strong central presence. This sequence creates lasting pressure and development advantages that justify the material loss in the opening phase.
```
