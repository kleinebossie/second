#!/usr/bin/env bash
# Merge an adapter into the model and make the 4-bit file for the browser, with an importance matrix.
# LLAMA is the folder of llama.cpp b13665 (with convert_hf_to_gguf.py and the built programs).
# bash training/second_1_3/export_gguf.sh <model folder> <adapter folder> <calibration text> <output name>
set -euo pipefail
model=$1 adapter=$2 calibration=$3 name=$4
python - "$model" "$adapter" "$name" <<'PY'
import sys

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

model, adapter, name = sys.argv[1:]
merged = PeftModel.from_pretrained(AutoModelForCausalLM.from_pretrained(model, dtype=torch.bfloat16), adapter).merge_and_unload()
merged.save_pretrained(name)
AutoTokenizer.from_pretrained(model).save_pretrained(name)
PY
python "$LLAMA/convert_hf_to_gguf.py" "$name" --no-mtp --outtype f16 --outfile "$name-f16.gguf"
"$LLAMA/llama-imatrix" -m "$name-f16.gguf" -f "$calibration" -o "$name-imatrix.gguf" -c 512 -ngl 99 --chunks 60
"$LLAMA/llama-quantize" --imatrix "$name-imatrix.gguf" "$name-f16.gguf" "$name-Q4_K_M.gguf" Q4_K_M
rm "$name-f16.gguf"
