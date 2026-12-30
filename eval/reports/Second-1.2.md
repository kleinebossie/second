# Evaluation Report: Second-1.2 (0.8B and 2B)

- **Date:** 2026-12-25
- **Files tested:** the `Q4_K_M` files that the browser uses, for 1.1 and 1.2
- **Data:** [`claim-check-v1.2.0.json`](claim-check-v1.2.0.json) (blind test), [`hard-fail-v1.2.0.json`](hard-fail-v1.2.0.json) (test set) and [`eval/results/second-1.2`](../results/second-1.2) (all texts of section 1)
- **Training:** [`docs/TRAINING_1_2.md`](../../docs/TRAINING_1_2.md)

## 1. Provably false claims

600 positions from games that the 1.2 models did not train on. The score counts a claim as false only if the board or Stockfish proves it. These are the raw model texts, before the claim check of the extension removes anything.

| | 0.8B, 1.1 | 0.8B, 1.2 | 2B, 1.1 | 2B, 1.2 |
| :--- | ---: | ---: | ---: | ---: |
| Texts with a provably false sentence | 33.0% | 7.0% | 24.3% | 2.2% |
| 95% range of the row above | 29 to 37% | 5 to 9% | 21 to 28% | 1 to 4% |
| Sentences that are provably false | 7.0% | 1.7% | 4.6% | 0.6% |
| Words per text | 73 | 51 | 69 | 50 |

The 1.2 models trained with this kind of check as a reward, so this number alone is not enough. That is why there is a blind test.

## 2. Blind test

293 new positions that were never used for training or tuning. For each position, an AI reviewer (Gemini 4 Neon) with an engine saw the text of extension v1.1.4 with the 1.1 model and the text of extension v1.2.0 with the 1.2 model, in random order and without knowing which was which. The texts are as the user sees them, after the claim check. The method was written down before the scoring: [`METHOD.md`](../results/second-1.2/reviews/METHOD.md). After these tests, a few more checks were added to the claim check. They change 9 of the 0.8B texts: each had a false sentence that is now gone or replaced, and two true sentences that followed on a false one went with it. They change 3 of the 2B texts: two lost a false sentence, and one got two true sentences back. The table shows the texts before that change.

| | 0.8B, 1.1 | 0.8B, 1.2 | 2B, 1.1 | 2B, 1.2 |
| :--- | ---: | ---: | ---: | ---: |
| Texts with a false claim | 63% | 38% | 61% | 28% |
| Texts with a serious false claim | 43% | 23% | 41% | 16% |
| Texts that give the real reason | 79% | 85% | 74% | 80% |
| Preferred text (number of positions) | 77 | 186 | 73 | 199 |

No preference: 30 positions for the 0.8B and 21 for the 2B. If both versions were equally good, a difference in preference this large or larger would come up by chance with a probability of less than 0.1% (0.8B) and less than 0.1% (2B). With 293 positions, each percentage in this table can be off by about 6 points.

An AI reviewer also makes mistakes, and it was strict: one wrong detail counts as a false claim. Compare the columns with each other, not with other tests.

### Which 1.2 model?

Both tests used the same 293 positions, so the two 1.2 columns can be compared, although other reviewers labeled them: 111 texts with a false claim for the 0.8B and 81 for the 2B. The 2B makes fewer mistakes. It needs a larger download (~1.2 GB instead of ~510 MB) and writes more slowly.

## 3. Hard fails on `testset-1.1`

320 items, Reward v3, with the claim check of the same extension version.

| | 0.8B, 1.1 | 0.8B, 1.2 | 2B, 1.1 | 2B, 1.2 |
| :--- | ---: | ---: | ---: | ---: |
| Hard fails | 6 | 13 | 13 | 5 |
| Of which only: no positional idea | 2 | 5 | 6 | 3 |

Reward v3 fails a text that does not name a positional idea when the facts have one. The 1.2 recipe no longer asks for that, because it made models invent reasons. With so few fails in 320 texts, these differences can be chance.

## 4. Limits

- The models still make mistakes. The most common ones are about what the reply or the best move does.
- There is no 1.2 version of the 4B. It stays at 1.1.
- These numbers have no human ratings.
