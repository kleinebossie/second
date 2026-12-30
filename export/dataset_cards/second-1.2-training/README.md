---
license: apache-2.0
language:
- en
pretty_name: Second 1.2 Training Data
task_categories:
- text-generation
tags:
- chess
- lichess
- stockfish
- grpo
- verifiable-rewards
- local-llm
size_categories:
- 10K<n<100K
configs:
- config_name: sft
  default: true
  data_files:
  - split: train
    path: sft_v1_2_train.jsonl
  - split: validation
    path: sft_v1_2_val.jsonl
- config_name: rl_prompts
  data_files:
  - split: train
    path: rl_prompts_v1_2.jsonl
- config_name: measure
  data_files:
  - split: test
    path: measure_v1_2.jsonl
---

# Second 1.2 Training Data

The texts and prompts behind [Second-1.2-0.8B](https://huggingface.co/joebos/Second-1.2-0.8B) and [Second-1.2-2B](https://huggingface.co/joebos/Second-1.2-2B), two small models that explain chess moves from Stockfish facts.

| Config | Rows | What it is |
| :--- | ---: | :--- |
| `sft` | {train} train, {val} validation | Explanations written by `Second-1.1-27B`. A script kept only texts in which it could prove no false sentence. |
| `rl_prompts` | {rl} | Prompts for GRPO, with the engine lines that the reward checks against. |
| `measure` | {measure} | Positions for measuring false claims. Neither training step used games from this set. |

The texts are written by a model. The script cannot prove every mistake, so some false sentences are left.

## Missing rows

The models trained on {all_train} texts and used {all_val} for validation. The {studies} training texts and {val_studies} validation texts about positions from Lichess Studies are not in this dataset, because the study authors keep their rights. For the same reason, `measure` misses {private} of its 600 positions, which come from Lichess Studies and GameKnot.

## Sources and license

- [Lichess open database](https://database.lichess.org/): CC0.
- [MATE dataset](https://huggingface.co/datasets/OutFlankShu/MATE_DATASET) (Wang et al., NAACL 2025): MIT License, copyright of its authors.
- Texts and facts of this project: Apache License 2.0.

How the data was made and used: [docs/TRAINING_1_2.md](https://github.com/kleinebossie/second/blob/main/docs/TRAINING_1_2.md).
