"""Write the text that tells llama-imatrix which weights matter most, before the 4-bit compression.

It has 500 random training prompts with their answers. The compression then keeps the weights that Second uses
more exact, at the same file size. See docs/TRAINING_1_2.md for the commands.
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path


def calibration_text(train: Path, count: int = 500, seed: int = 7) -> str:
    """Return random training texts in the format that the model reads."""
    rows = [json.loads(line) for line in train.read_text(encoding="utf-8").splitlines() if line.strip()]
    random.Random(seed).shuffle(rows)
    return "".join(f"{r['chat_prompt']}{r['assistant_response']}<|im_end|>\n" for r in rows[:count])


def main() -> None:
    """Write the calibration text to a file."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", type=Path, default=Path("data/processed/sft_v1_2_train.jsonl"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.write_text(calibration_text(args.train), encoding="utf-8")


if __name__ == "__main__":
    main()
