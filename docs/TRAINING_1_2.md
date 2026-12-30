# Training Second 1.2

Of the texts that trained the 1.1 models, 35% had at least one provably false sentence, and the models copied that. The 1.2 recipe removes those sentences from the training texts and takes points off for them during reinforcement learning (RL).

The final blind tests are in [`eval/reports/Second-1.2.md`](../eval/reports/Second-1.2.md). The texts, scores, RL logs and review labels of the runs are in [`eval/results/second-1.2`](../eval/results/second-1.2). Three things here cannot be checked with public files, because they use the private 1.1 training data: the 35% above, the 22% in the first table, and the test of the 27B texts.

## What is different from 1.1

| Part | 1.1 | 1.2 |
|---|---|---|
| Facts in the prompt | v1.1 (22% of the prompts had a false fact) | v1.1.4 |
| Filter for training texts | Reward v3 | Reward v4: the claim check of the extension must find nothing, and the substance score must be 0.75 or higher |
| Length | 35-75 or 90-180 words | 30-65 or 60-120 words, because later sentences are wrong more often |
| Texts | 27B teacher, one text per prompt | New texts from Second-1.1-27B with the v1.1.4 facts, two per prompt. The filter keeps the best one, cuts off bad endings and writes "Rd8 plus" as "Rd8+". No words are added. |
| RL reward | Reward v3 | Reward v4: -0.40 for one false sentence, -0.20 for each further one |

Reward v4 no longer forces a text to mention a positional fact, because that made models invent reasons.

RL gets the reward as three separate scores per text:

| Score | Weight | What it measures |
|---|---|---|
| Truth | 1.5 | 0 without errors, negative for false sentences and other failed checks |
| Content | 1.0 | Key point, substance and better move. 0 if a check failed. |
| Style | 0.5 | Fits the level, not copied from the facts, no repeated words. 0 if a check failed. |

Texts outside the target length get less for content and style. The model writes 8 texts per prompt. For each score, the 8 values are first scaled to the same mean and spread, then added with the weights (`normalize_then_sum` in TRL). So a text gets credit for being better than the other 7 texts about the same move.

## Four runs of the 0.8B

| | 1.1 | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---|---|---|---|---|
| Training texts | 1.1 texts | 3,366 of the 1.1 texts | same | same | 6,403 new |
| New in Reward v4 | | claim check | substance score | better move for Good moves | |
| Provably false texts after fine-tuning | | 22.5% | 21.8% | 24.2% | 12.3% |
| Provably false texts after RL | 27.8% | 9.8% | 9.0% | 8.8% | **5.8%** |
| Substance score after RL | 0.85 | 0.73 | 0.86 | 0.84 | **0.94** |

These are the full weights on 600 positions from games that the 1.2 models did not train on. This was not checked for 1.1.

Run 1 shows why the claim check alone is not enough. RL learned that an empty sentence such as "this weakens White's position" is never punished. [`rewards/substance.py`](../rewards/substance.py) counts how many facts a text explains and takes points off for empty sentences.

After each run, an AI reviewer with an engine compared 51 pairs of texts without knowing which model wrote them:

| 1.1 against 1.2 | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---|---|---|---|
| Texts with a false claim | 33, 21 | 34, 22 | 26, 21 | 32, 12 |
| False sentences | 20%, 14% | 19%, 14% | 13%, 16% | 16%, 6% |
| Texts with a serious false claim | 27, 12 | 22, 16 | 21, 13 | 24, 5 |
| Gives the real reason | 43, 36 | 37, 34 | 44, 42 | 43, 45 |
| Preferred | 22, 28 | 21, 20 | 22, 22 | 6, 34 |

Runs 1 to 3 had fewer texts with a false claim, but their texts were also shorter. Per sentence, run 3 was not better than 1.1, and the reviewer did not prefer any of the three. Run 4 with the new texts was preferred clearly. It does not give the real reason more often than 1.1: 45 against 43 is no real difference. 51 positions are few, so the final test uses 293.

## The 2B

The 2B uses the recipe and the texts of run 4, with 200 RL steps instead of 250. After that it got a second RL round.

| 2B, full weights | 1.1 | After fine-tuning | After RL | After the second round |
|---|---|---|---|---|
| Provably false texts | 23.5% | 11.0% | 8.3% | **2.0%** |
| Substance score | 0.86 | 0.93 | 0.93 | 0.95 |

After the first round, the 2B was not better than the much smaller 0.8B in this table. A blind comparison on the same 261 positions did show fewer mistakes: 84 texts with a false claim against 108.

## The second RL round

The first round stopped while the reward was still rising. The second round starts from its result, with a learning rate of 1e-5 instead of 5e-6, another random seed and a newer version of the claim check. The model is saved every 50 steps. Every saved version wrote texts for 387 validation positions, and those scores chose the version to release. The 600 positions in the tables were not used for that choice. The scores below are the ones that made the choice, from claim check `bfb7afcb9cc7`.

| 2B, steps in the second round | 0 | 50 | 100 | 150 | 200 | 250 | 300 | 350 | 400 |
|---|---|---|---|---|---|---|---|---|---|
| Texts with a false sentence | 7.5% | 3.9% | 1.8% | 3.1% | 2.8% | 2.1% | 2.3% | 2.3% | 2.6% |
| Substance | 0.96 | 0.97 | 0.96 | 0.97 | 0.97 | 0.96 | 0.97 | 0.97 | 0.97 |

Most of the gain came in the first 100 steps. The released version is step 350, which had the best mix of truth and content. The texts did not get shorter or more alike.

The 0.8B got the same second round, with 300 steps. Its scores improved too: step 250 had a provably false sentence in 3.1% of the 387 texts, against 5.7% at the start. As a browser file on the 600 positions of the tables below, that was 3.0% against 7.0%. But a blind comparison of 167 positions, with the claim check of the extension, found no difference: 61 texts with a false claim against 59 before, and 66 preferences against 61. The extension already removes most of the sentences that this round learned to avoid. So the released 0.8B is the one after the first round.

## The browser files

The browser uses 4-bit files (`Q4_K_M`), which can behave differently from the trained model.

| Browser file | Provably false texts | Provably false sentences | Words |
|---|---|---|---|
| Second-1.1-0.8B | 33.0% | 7.0% | 73 |
| Second-1.2-0.8B | 7.0% | 1.7% | 51 |
| Second-1.1-2B | 24.3% | 4.6% | 69 |
| Second-1.2-2B | 2.2% | 0.6% | 50 |



The compression matters. A plain `Q4_K_M` file of the 0.8B gave 38 provably false texts on 387 other positions, against 26 for the full 16-bit file. The released files are compressed with an importance matrix, which tells the tool which weights matter most for these texts. That lowered it to 25, with the same file size.

## Versions of the claim check

The claim check kept improving during this work. So the check that trained the models is not exactly the one in the extension:

| Version | Used for |
|---|---|
| `ca616d683318` | Choosing the training texts, and the first RL rounds |
| `bfb7afcb9cc7` | The second RL rounds, and the texts in the final blind tests |
| `fd1f3462bfed` | Every percentage on this page unless it says otherwise |
| `25d2734da927` | The extension. It adds checks of the reasons in a text, such as "it ignores the immediate check" |

Version `fd1f3462bfed` finds a false sentence in 159 of the 6,403 training texts (2.5%), which the first version missed. The version is in `made_with` in each summary file.

## What these numbers do not show

- **The claim check cannot prove every mistake.** The models also trained with it as a reward, so the count of provably false texts favors 1.2. The blind tests find more false claims in both versions.
- **The substance score only looks for words that belong to a fact.** It does not see a missing "not", and a text can collect points by naming many facts. It stays the same for all 1.2 models, so their scores can be compared.
- **The reviewers are AI models.** No strong human player checked the texts. The labels are published, so you can check them.
- **Each run happened once.** Another random seed can give a somewhat different result.
- **1.1 and 1.2 differ in many ways** (facts, texts, length, reward). Only the four runs above separate some of them.

## Which 27B texts to use

Test with 100 prompts with the v1.1.4 facts and 8 texts per prompt, on an L4 with 4-bit weights. These percentages come from an earlier version of the claim check.

| Writer | Provably false | Usable prompts with 1, 2, 4 and 8 texts | Seconds per text |
|---|---|---|---|
| Old 1.1 texts (one per prompt) | 37% | 60 | |
| Plain 27B, new instructions | 14% | 44, 55, 72, 82 | 1.2 |
| Plain 27B, 1.1 instructions | 17% | 56, 76, 87, 89 | 1.5 |
| Second-1.1-27B | 18% | 80, 86, 89, 92 | 3.1 |

Usable means that the text passes the filter, sometimes after its last sentences are cut.

The full run wrote two texts for each of the 8,000 prompts with Second-1.1-27B, at about 5.5 seconds per prompt on an L4. 6,790 prompts (85%) got a usable text: 6,403 for training and 387 for validation.

## Repeat the training

Versions of the released models: TRL 1.20.0, Transformers 5.27.1, PEFT 0.22.0, PyTorch 2.14.1 (CUDA 13.0), Datasets 5.2.0, vLLM 0.35.0, llama.cpp b13665. [`training/sft_data.py`](../training/sft_data.py) pins the exact Qwen3.5 version. [`generate_v1_2.py`](../data/pipeline/generate_v1_2.py) pins the 27B teacher and its adapter. GPU training is not exactly repeatable, so expect small differences.

### 1. Get the data

Download the [Second 1.2 training data](https://huggingface.co/datasets/joebos/second-1.2-training) into `data/processed/` and build the claim check:

```bash
(cd extension && npm ci && npm run build:claim-check)
hf download joebos/second-1.2-training --repo-type dataset --revision v1.2.0 --local-dir data/processed
```

The public files miss 601 texts that may not be published (see the dataset card). They also miss 28 measuring positions from the same sources. Those were already public in the 1.1 development set, so [`eval/measure-1.2.jsonl`](../eval/measure-1.2.jsonl) has the complete measuring set. Its field `chat_prompt` is the prompt from when the set was made. `measure_claims` does not use it, but builds each prompt again with the current code.

<details>
<summary>How the data was made</summary>

These steps need the 1.1 files in `data/processed/`, which are not public. `prompts` takes the 1.1 prompts and gives them the v1.1.4 facts.

```bash
python -m data.pipeline.build_v1_2_datasets prompts

# On a Colab L4 with vLLM 0.35.0
python data/pipeline/generate_v1_2.py --prompts data/processed/rft_prompts_v1_2.jsonl --output-dir texts \
  --styles second --samples 2 --max-len 832 --max-seqs 8 --gpu-memory 0.96 --safe

python -m data.pipeline.build_v1_2_datasets filter --prompts data/processed/rft_prompts_v1_2.jsonl \
  --candidates texts/second.jsonl --output data/processed/verified_v1_2.jsonl --model joebos/second-1.1-27b
python -m data.pipeline.build_v1_2_datasets split --verified data/processed/verified_v1_2.jsonl
cp eval/measure-1.2.jsonl data/processed/measure_v1_2.jsonl
```

The measuring set was made for run 1 and stayed the same for every run, so the last command puts it back. It has 160 development positions and 440 RL prompts that RL never uses.

</details>

### 2. Train on Colab

Install the official tool with `uv tool install google-colab-cli`. The first command asks you to sign in. Tick the Colab permission.

```bash
python -m training.build_colab_bundle --phase 13
colab new -s second12 --gpu L4
colab upload -s second12 data/processed/second_1_2_bundle.zip /content/bundle.zip
echo '!mkdir -p /content/Second && cd /content/Second && unzip -qo ../bundle.zip && python training/run_v1_2.py --size 0.8B 2>&1 | tee /content/run.log' | colab exec -s second12 --timeout 0
colab stop -s second12
```

[`training/run_v1_2.py`](../training/run_v1_2.py) first tests every step for a few minutes, then trains and measures. Run it again after a problem: it continues where it stopped. Download `/content/out` before `colab stop`, because that deletes the machine.

### 3. Make the model files

The commands for the 2B, with [llama.cpp](https://github.com/ggml-org/llama.cpp) b13665. The 0.8B file is not split.

```bash
python export/merge_lora.py --base-model Qwen/Qwen3.5-2B --revision 15852e8c16360a2fea060d615a32b45270f8a8fc \
  --adapter-dir out/2b/rl/final_adapter --output-dir models/Second-1.2-2B
python llama.cpp/convert_hf_to_gguf.py models/Second-1.2-2B --no-mtp --outtype f16 --outfile f16.gguf
python export/calibration_text.py --output calibration.txt
llama-imatrix -m f16.gguf -f calibration.txt -o models/Second-1.2-2B-imatrix.gguf --parse-special -ngl 99 -c 1024
llama-quantize --imatrix models/Second-1.2-2B-imatrix.gguf f16.gguf models/Second-1.2-2B-Q4_K_M.gguf Q4_K_M
llama-gguf-split --split --split-max-size 480M models/Second-1.2-2B-Q4_K_M.gguf models/Second-1.2-2B-Q4_K_M
```

### 4. Measure and publish

```bash
llama-server -m models/Second-1.2-2B-Q4_K_M.gguf -ngl 99 -c 16384 -np 8 --port 8099
python -m training.measure_claims --server http://127.0.0.1:8099 --prompts eval/measure-1.2.jsonl --output texts.jsonl
python -m export.release_v1_2 --export-dir models   # add --upload to publish
```

[`export/release_v1_2.py`](../export/release_v1_2.py) checks the files, uploads them and gives them the version tag that the extension downloads. A release also needs a blind review of new positions.
