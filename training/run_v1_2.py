"""Run the whole Second 1.2 recipe for one model size on a fresh Colab GPU.

Steps: a short test, fine-tuning, RL with Reward v4, and measuring each model on unseen prompts.
It skips steps that are already done, so it can be started again after a problem.
See docs/TRAINING_1_2.md for the commands.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

PACKAGES = ("transformers==5.27.1", "peft==0.22.0", "trl==1.20.0", "accelerate==1.16.0", "datasets==5.2.0", "chess==1.11.2", "pyyaml", "langdetect==1.0.9", "zstandard")
NODE_URL = "https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz"
MEASURE = "data/processed/measure_v1_2.jsonl"
CHOOSE = "data/processed/choose_v1_2.jsonl"


def shell(command: str) -> None:
    """Run a setup command and stop if it fails."""
    subprocess.run(command, shell=True, check=True)


def run(module: str, *args: object) -> None:
    """Run one training script. Its output goes to this script's output."""
    print(f"\n### {time.strftime('%H:%M:%S')} {module} {' '.join(map(str, args))}", flush=True)
    subprocess.run([sys.executable, "-u", "-m", module, *map(str, args)], check=True)


def prepare() -> None:
    """Install the tested package versions, and Node 20 or newer for the claim check."""
    shell(f"{sys.executable} -m pip uninstall -y -q torchao || true")
    shell(f"{sys.executable} -m pip install -q " + " ".join(f'"{p}"' for p in PACKAGES))
    found = shutil.which("node") and subprocess.run(["node", "--version"], capture_output=True, text=True).stdout
    if not found or int(found.lstrip("v").split(".")[0]) < 20:
        shell(f"curl -fsSL {NODE_URL} | tar -xJ -C /usr/local --strip-components=1")
    os.environ.update(PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True", TOKENIZERS_PARALLELISM="false")


def more_rl(config: str, adapter: Path, out: Path, steps: int, learning_rate: float, base: str) -> None:
    """Continue RL with other prompts, and measure the saved adapters.

    The 387 validation positions choose the best adapter, so the measuring set stays unused for that choice.
    """
    options = ("--config", config, "--exclude", MEASURE, "--seed", 43, "--learning-rate", learning_rate)
    if not (out / "test-more/final_adapter/adapter_config.json").is_file():
        run("training.run_grpo", *options, "--adapter", adapter, "--output", out / "test-more", "--max-steps", 2, "--save-steps", 1)
        test = ("--adapter", out / "test-more/checkpoint-2", "--limit", 16, "--output", out / "test-more/m.jsonl")
        run("training.measure_claims", "--model", base, "--prompts", CHOOSE, *test)
        print("### All steps work", flush=True)
    rl = out / "rl2"
    if not (rl / "final_adapter/adapter_config.json").is_file():
        run("training.run_grpo", *options, "--adapter", adapter, "--output", rl, "--max-steps", steps, "--save-steps", 50)
    found = {"start": adapter} | {f"step-{p.name[11:]}": p for p in sorted(rl.glob("checkpoint-*"))}
    for name, folder in found.items():
        if name != "start":
            shutil.copytree(folder, out / "adapters" / name, dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.pt", "*.pth", "*.bin"))
        summary = out / f"choose-{name}.summary.json"
        if not summary.is_file():
            files = ("--output", out / f"choose-{name}.jsonl", "--summary", summary)
            run("training.measure_claims", "--model", base, "--adapter", folder, "--prompts", CHOOSE, "--batch-size", 32, *files)
        print(f"### {name}", json.dumps(json.loads(summary.read_text())), flush=True)


def main() -> None:
    """Run all steps for one model size."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", choices=("0.8B", "2B"), required=True)
    parser.add_argument("--output", type=Path, default=Path("/content/out"))
    parser.add_argument("--more-rl", type=Path, help="Give this RL adapter a second round instead of the whole recipe.")
    parser.add_argument("--steps", type=int, default=400, help="RL steps of the second round.")
    parser.add_argument("--learning-rate", type=float, default=1e-5, help="Learning rate of the second round.")
    args = parser.parse_args()

    prepare()
    config = f"training/configs/second-1.2-{args.size.lower()}.yaml"
    base = f"Qwen/Qwen3.5-{args.size}"
    out: Path = args.output / args.size.lower()
    sft, rl, test = out / "sft", out / "rl", out / "test"

    def measure(name: str, *model: object) -> None:
        summary = out / f"{name}.summary.json"
        if not summary.is_file():
            files = ("--output", out / f"{name}.jsonl", "--summary", summary)
            run("training.measure_claims", *model, "--prompts", MEASURE, "--batch-size", 32, *files)

    if args.more_rl:
        more_rl(config, args.more_rl, out, args.steps, args.learning_rate, base)
        return

    if not sft.exists():
        if not (test / "sft/final_adapter/adapter_config.json").is_file():
            run("training.run_sft", "--config", config, "--output", test / "sft", "--max-steps", 2)
        rl_files = ("--adapter", test / "sft/final_adapter", "--output", test / "rl", "--exclude", MEASURE)
        run("training.run_grpo", "--config", config, *rl_files, "--max-steps", 2)
        model = ("--model", base, "--adapter", test / "rl/final_adapter")
        run("training.measure_claims", *model, "--prompts", MEASURE, "--limit", 16, "--output", test / "m.jsonl")
        print("### All steps work", flush=True)

    measure("released-1.1", "--model", f"joebos/Second-1.1-{args.size}")
    if not (sft / "final_adapter/adapter_config.json").is_file():
        run("training.run_sft", "--config", config, "--output", sft)
    measure("sft", "--model", base, "--adapter", sft / "final_adapter")
    if not (rl / "final_adapter/adapter_config.json").is_file():
        run("training.run_grpo", "--config", config, "--adapter", sft / "final_adapter", "--output", rl, "--exclude", MEASURE)
    measure("rl", "--model", base, "--adapter", rl / "final_adapter")

    for name in ("released-1.1", "sft", "rl"):
        print(f"### {name}", json.dumps(json.loads((out / f"{name}.summary.json").read_text())))


if __name__ == "__main__":
    main()
