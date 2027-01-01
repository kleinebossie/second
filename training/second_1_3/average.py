"""The average of two or more adapters of the same line of training. It keeps what the rounds have in common.

python -m training.second_1_3.average <output folder> <adapter> <adapter> [...]
"""

from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from safetensors.torch import load_file, save_file

WEIGHTS = "adapter_model.safetensors"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("adapters", type=Path, nargs="+")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for file in args.adapters[0].iterdir():
        if file.is_file() and file.suffix != ".safetensors":
            shutil.copy(file, args.output)
    all_weights = [load_file(adapter / WEIGHTS) for adapter in args.adapters]
    average = {name: sum(weights[name].float() for weights in all_weights) / len(all_weights) for name in all_weights[0]}
    save_file(average, args.output / WEIGHTS, metadata={"format": "pt"})


if __name__ == "__main__":
    main()
