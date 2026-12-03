---
license: apache-2.0
language:
- en
tags:
- chess
- gguf
- llama-cpp
- ollama
- quantized
- q4_k_m
base_model: joebos/Second-1.1-4B
model_name: Second-1.1-4B-GGUF
pipeline_tag: text-generation
---

# Second-1.1-4B-GGUF: Performance-Tier Quantized Chess Model

`Q4_K_M` GGUF (`~2.5 GB`) and `< 500 MB` shards for **Second-1.1-4B**, built for local desktop runners (`llama.cpp`, Ollama, LM Studio) and high-RAM browser environments.

- **Try without installing (Static Demo Space):** [joebos/second-chess-demo](https://huggingface.co/spaces/joebos/second-chess-demo)
- **Safetensors & LoRA Base:** [joebos/Second-1.1-4B](https://huggingface.co/joebos/Second-1.1-4B)
- **Source Code & Chrome Extension:** [github.com/kleinebossie/second](https://github.com/kleinebossie/second)

---

## Frozen `testset-1.1` Benchmarks (320 Items, Reward v3)

- **Hard-Fail Rate:** `3.75%` (`12 / 320`)
- **Mean Reward:** `0.9418`
- **Verdict Accuracy:** `99.44%`
- **Length in Target Band:** `100.0%`
- **Debiased Rubric (`gemini-3.8-flash`):** `3.75 / 5.0`
- **Head-to-Head vs `Second-1.1-2B`:** `155W–88L–77T` (`60.49%` LC-WR)

---

## Fair Play & License

Second is strictly for post-game review and study.

Apache License 2.0.
