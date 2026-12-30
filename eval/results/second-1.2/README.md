# Results of Second 1.2

The data behind [`eval/reports/Second-1.2.md`](../../reports/Second-1.2.md) and [`docs/TRAINING_1_2.md`](../../../docs/TRAINING_1_2.md).

| Files | What they are |
|---|---|
| `q4-*` | Texts of the 4-bit browser files on the 600 positions of [`eval/measure-1.2.jsonl`](../../measure-1.2.jsonl), with their scores |
| `full-*` | The same for the full weights. `-sft` is the model after fine-tuning, before RL. `-round1` is the model after the first RL round. |
| `runs/*-grpo.json` | RL log of each training run |
| `runs/*-round2-steps.json` | Scores of the versions that were saved during the second RL round, on 387 other positions |
| `runs/*.summary.json` | Scores of 0.8B runs 1 to 3 on the same positions |
| `reviews/*.jsonl` | Labels of the blind reviews: `old` is 1.1, `new` is 1.2. In `*-round2-vs-round1`, `old` is the model after its first RL round and `new` after its second one. The released 2B is the new one, the released 0.8B the old one. |

All scores come from the same version of the claim check (`claim_check_sha256` in each summary).

The files `reviews/0.8b-run1` to `run4` compare the plain model texts. `reviews/0.8b-guard-*` and `reviews/final-*` compare the texts as the extension shows them, after its claim check. All reviewers were AI models with an engine (Claude or Gemini). They did not know which model wrote a text.

```bash
python eval/score_blind_review.py eval/results/second-1.2/reviews/*.jsonl
python -m training.measure_claims --texts eval/results/second-1.2/q4-1.2-2b.jsonl \
  --prompts eval/measure-1.2.jsonl --output rescored.jsonl
```
