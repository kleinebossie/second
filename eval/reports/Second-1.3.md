# Evaluation Report: Second-1.3 (0.8B)

- **Date:** 2026-12-31
- **File tested:** `Second-1.3-0.8B-Q4_K_M.gguf`, the file that the browser uses
- **Data:** [`blind-test-v1.3.0.json`](blind-test-v1.3.0.json): all texts, the labels of the reviewers and a link to each game
- **Training:** [`docs/TRAINING_1_3.md`](../../docs/TRAINING_1_3.md)

In 1.3, code finds the reason and proves it with the board and Stockfish. The model only puts it into natural words, and code checks the result. So this report tests the whole extension, not the model alone.

## 1. Blind test

129 positions from Lichess games that were never used for training or tuning. For each one, an AI reviewer (Gemini 4 Neon) with an engine saw three texts in random order, without knowing where they came from:

- **Code:** the text of 1.3 without the model
- **1.2:** the text of extension v1.2.0 with its default model, `Second-1.2-0.8B`, after its claim check
- **1.3:** the text of 1.3 with the new model, after its check. When the model fails four times this is the text from code, as in the extension.

Short texts: 129 about the move that was played and 64 about the position (193 in total).

| | Code | 1.2 | 1.3 |
| :--- | ---: | ---: | ---: |
| Texts with a false claim | 3% | 38% | 7% |
| Texts with a serious false claim | 3% | 23% | 4% |
| Texts that give the real reason | 88% | 41% | 85% |
| Sounds like a human coach (1 to 5) | 2.1 | 3.2 | 3.9 |
| Words per text | 31 | 43 | 25 |

Longer texts, for 63 of the same moves:

| | Code | 1.2 | 1.3 |
| :--- | ---: | ---: | ---: |
| Texts with a false claim | 5% | 29% | 13% |
| Texts with a serious false claim | 3% | 17% | 6% |
| Texts that give the real reason | 84% | 51% | 79% |
| Sounds like a human coach (1 to 5) | 2.0 | 3.4 | 3.4 |

Which text would the reviewer give to a club player? Equal ranks are left out.

| | Better | Worse | Chance if both were equally good |
| :--- | ---: | ---: | ---: |
| Short: 1.3 against 1.2 | 145 | 44 | less than 0.1% |
| Short: 1.3 against code | 165 | 20 | less than 0.1% |
| Longer: 1.3 against 1.2 | 43 | 20 | 0.5% |
| Longer: 1.3 against code | 57 | 6 | less than 0.1% |

For short texts about moves alone, 1.3 has a false claim in 10% and 1.2 in 26%. About positions it is 0 of 64 and 39 of 64.

What this means:

- The model makes the text from code much more pleasant to read, and costs a little accuracy: 13 instead of 6 short texts with a false claim.
- 5 of those 13 were already in the text from code. The other 8 are words of the model that the check missed.
- After the test, checks were added for the mistakes that it showed. They reject 6 of the 193 short texts, and each of those 6 had a false claim. The tables show the texts before that change.
- After that, the notes were changed too. A mistake without another reason now tells what the best reply does or leads to, and a check that wins nothing tells what it prepares. When a move stops another one, the text tells how. Skewers, forks, discovered attacks, trapped pieces, a removed defender and mate on the back rank are named. In 657 mistakes from other games, the ones without any reason went from 145 to 99. After another review by a player, the code also plays the same replies after the played and the better move, and tells which capture only works in one of them. It names a pawn that cannot take back because of the rook behind it, pawns that run at a king on the other wing, a piece that keeps the king from castling, a piece that stands in the way of its own pawn or queen, a centre pawn that is traded or pushed too early, and good habits: do not move the same piece again while others are at home, do not trade queens with less material, do not open the centre when the other king is safe first, and castle before you push pawns at the other king. That brought the 657 mistakes from 99 to 81 without a reason, and 423 mistakes that were not used to make the rules from 68 to 59.
- A second blind test compared 98 texts that changed because of this, old against new. The new text explained better in 71, the old one in 13, and 14 were equal. Each side had a false claim in 6 texts. The checks had been made stricter after a first round on 73 of these texts, where the new ones had 13 false claims against 4. On the 25 texts that were not in that round, it was 3 against 1. New checks reject the 6 false texts that were left. The tables do not include these changes.

## 2. How often the model gets it right

The same 129 positions. "First try" means that the checks find nothing wrong in the first text.

| | First try | Within four tries |
| :--- | ---: | ---: |
| Short, move | 119 of 129 | 122 of 129 |
| Short, position | 127 of 129 | 128 of 129 |
| Longer | 217 of 238 | 228 of 238 |

The rest show the text from code. The model trained with these checks, so this table alone does not show that the texts are right. That is what the blind test is for.

## 3. Limits

- The reasons come from rules. They can name a small reason and miss the real one, mostly in quiet positions and endgames.
- An AI reviewer also makes mistakes. Compare the columns with each other, not with other tests: other positions and another reviewer give other numbers.
- With 193 texts, each percentage can be off by about 4 to 7 points, and with 63 texts by up to 12.
- The larger `Second-1.2-2B` was not in this test. In the [test of 1.2](Second-1.2.md) it had fewer false claims than the 0.8B (28% against 38%).
- No strong human player rated the texts.
