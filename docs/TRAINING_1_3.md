# Training Second 1.3

In 1.2, a model read the facts about a move and wrote the explanation. More than one in three explanations had a wrong detail. In 1.3 the work is split:

1. **Code finds the reason.** It uses the board and short Stockfish searches, and writes a correct but dry text (the notes).
2. **The model only says it in other words.** It is still the 0.8B, so it is a small download.
3. **Code checks the result.** Every move, square, piece, threat and evaluation in the text must be in the notes. If a text fails four times, the user sees the text from code.

So a model error can no longer add chess that nobody checked. It can still word something badly, and the notes themselves can name a small reason instead of the real one.

In a blind test on 193 short texts, 7% had a false claim, against 38% in 1.2, and the reviewer preferred 1.3 in 145 cases and 1.2 in 44. See the [report](../eval/reports/Second-1.3.md).

## The three tasks

| Task | When | Words |
|---|---|---|
| `say_it` | The short text about a move | 20-45 |
| `say_position` | The short text about a position | 18-40 |
| `go_on` | "Tell me more": the moves that follow | 15-70 |

An example of the notes:

```text
task: say_it
Black played Nec5, a blunder.
MAIN POINT: The move Nec5 is a blunder because it loses a knight. White takes the knight on c5 with Bxc5.
BETTER MOVE: The best move is Ndc5, which keeps the position about equal.
EVALUATION: White is now winning.
```

## Step 1: texts from a teacher

[Gemma 4 26B](https://huggingface.co/google/gemma-4-26B-A4B-it) (Apache 2.0) wrote three versions for each item. The checks of the extension threw out the wrong ones. Then Gemma read each remaining text next to its notes and answered "ok" or "wrong". 15,637 of the 18,528 texts that passed the checks also passed that. The model trained on 12,338 of them, at most two for each item.

No text from a closed model was used for training. Closed models (Claude Opus 5.6 and Gemini 4 Neon) only reviewed texts and tested the result.

## Step 2: learning from its own mistakes

More teacher texts helped little after that. What did help was preference training (DPO) on the model's own texts:

1. The model writes five texts for each item.
2. The checks sort them, and Gemma scores the ones that pass.
3. Each pair has a good text and a bad one for the same notes. In some pairs both are right, and the good one copies the notes less.
4. The model learns to prefer the good one.

A round takes about half an hour of training on a laptop with 8 GB of graphics memory. Between the rounds, reviewers read the new texts and compared them with the notes. Each kind of mistake that they found more than once became a new check, so the next round learned from it too.

| Test on 130 positions: right on the first try | Short, move | Short, position | Longer |
|---|---|---|---|
| Teacher texts only | 106 of 130 | 109 of 130 | 144 of 235 |
| After rounds 1 and 2 | 122 of 130 | 128 of 130 | 226 of 236 |
| *The same model, with stricter checks* | 118 of 130 | 126 of 130 | 218 of 237 |
| After round 3 (7,047 pairs) | 122 of 130 | 130 of 130 | 229 of 238 |
| After round 4 (3,267 pairs) | 122 of 130 | 127 of 130 | 230 of 239 |
| *The same model, with the word list and more checks* | 113 of 130 | 125 of 130 | 220 of 239 |
| Final: rounds 3 to 5 averaged | 114 of 130 | 127 of 130 | 222 of 239 |

The checks became stricter each time, so rows with other checks cannot be compared. Rounds 4 and 5 did not make the model much better on this test. What they showed is a side effect of preference training: now and then the model wrote a word that does not exist ("to4", "keepSaving"). Three things were done about that:

- The extension only accepts words from a list of about 1,200 that occur in good texts, plus moves and squares.
- Round 5 (3,491 pairs) got broken texts as bad examples and stayed closer to the good texts.
- The final model is an average: first of rounds 3 and 4, then of that average and round 5.

With up to four tries, 123 of 130 moves, 130 of 130 positions and 231 of 239 longer texts are worded by the model. The rest show the text from code.

These 130 positions were used to choose between versions, so they are not a fair final test. On 129 new positions that were used for nothing else, the final model was right on the first try for 119 moves, 127 positions and 217 of 238 longer texts, and after four tries for 122, 128 and 228.

## The notes matter most

The model cannot be better than its notes. So reviewers also checked the code texts, each time on positions that had not been used before. An Opus reviewer with Stockfish looked for sentences that are false, or that name something that is not the real purpose of a move.

| Review of 140 code texts | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
|---|---|---|---|---|---|---|---|
| False sentences | 31 | 30 | 29 | 20 | 24 | 25 | 25 |

After each review the rules were fixed, so every next review found other cases. The last three reviews had one reviewer and about 70 texts each, so half the size: 5, 6 and 6 false sentences, of which 7 in total would mislead a player. Many of the others are true on the board but are not why the move was played.

## What these numbers do not show

- **The reviewers are AI models.** No strong human player checked the texts.
- **"Right on the first try" means that the checks find nothing.** The model also trained with those checks. That is why there is a separate blind test.
- **Each run happened once.** Another random seed can give a somewhat different result.

## Repeat the training

You need Stockfish 18, [llama.cpp](https://github.com/ggml-org/llama.cpp) b13665, PyTorch, Transformers 5.27.1 and PEFT. GPU training is not exactly repeatable, so expect small differences.

`positions.json` is a list of positions from games: `id`, `fen`, `fen_after`, `move_uci`, and `eval_before` and `eval_after` with the lines of Stockfish.

```bash
# 1. Notes from code, and texts from the teacher (Gemma in llama-server on port 8096)
cd extension && export STOCKFISH=/path/to/stockfish JOBS=8
npx tsx scripts/coach/notes.mts positions.json items.json
cd .. && python -m training.second_1_3.teacher items.json drafts.jsonl
(cd extension && npx tsx scripts/coach/sort.mts items.json drafts.jsonl texts.jsonl)
(cd extension && npx tsx scripts/coach/nextNotes.mts items.json texts.jsonl next.json)   # the longer texts go on after a short one
python -m training.second_1_3.judge texts.jsonl scores.jsonl
python -m training.second_1_3.train_texts Second-1.2-0.8B texts.jsonl adapters/teacher --scores scores.jsonl

# 2. One round on its own texts (our model in llama-server on port 8099)
(cd extension && npx tsx scripts/coach/sample.mts items.json own.jsonl)
python -m training.second_1_3.judge own.jsonl own-scores.jsonl
python -m training.second_1_3.make_pairs pairs.jsonl own.jsonl --scores own-scores.jsonl
python -m training.second_1_3.train_pairs Second-1.2-0.8B adapters/teacher pairs.jsonl adapters/round-1   # round 5 used --keep 1.0
python -m training.second_1_3.average adapters/average adapters/round-3 adapters/round-4   # only at the end

# 3. The file for the browser
LLAMA=/path/to/llama.cpp bash training/second_1_3/export_gguf.sh Second-1.2-0.8B adapters/round-1 calibration.txt Second-1.3-0.8B
```

`next.json` goes through the teacher, `sort.mts` and the judge in the same way. The model starts from [`Second-1.2-0.8B`](https://huggingface.co/joebos/Second-1.2-0.8B), as full weights. `calibration.txt` has prompts and good texts from the training set.
