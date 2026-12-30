"""Tests for the training scripts without a GPU: the options they pass on, and the steps they run."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest

from rewards.claim_check import ClaimResult
from training import measure_claims, run_grpo, run_sft, run_v1_2

ROOT = Path(__file__).resolve().parents[1]
CONFIG = str(ROOT / "training/configs/second-1.2-2b.yaml")
POSITIONS = ROOT / "eval/measure-1.2.jsonl"


def fake_module(monkeypatch: pytest.MonkeyPatch, name: str, **members: Any) -> None:
    """Put a stand-in for a heavy package in sys.modules."""
    module = ModuleType(name)
    module.__dict__.update(members)
    monkeypatch.setitem(sys.modules, name, module)


def test_grpo_leaves_out_the_measuring_games_and_uses_the_config(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """RL never sees a game of the measuring set, and the reward weights and options reach the trainer."""
    seen: dict[str, Any] = {}

    class Config:
        def __init__(
            self, loss_type: Any = 0, multi_objective_aggregation: Any = 0, reward_weights: Any = 0,
            steps_per_generation: Any = 0, **other: Any,
        ) -> None:  # fmt: skip
            seen.update(other, loss_type=loss_type, aggregation=multi_objective_aggregation, weights=reward_weights)
            seen["steps_per_generation"] = steps_per_generation

    class Trainer:
        def __init__(self, train_dataset: Any, reward_funcs: Any, **_: Any) -> None:
            seen.update(data=train_dataset, reward_funcs=reward_funcs)

        def train(self, resume_from_checkpoint: Any) -> None:
            seen["resume"] = resume_from_checkpoint

    games = [("a", "g1"), ("b", "g2"), ("c", "g3")]
    prompts = [{"id": i, "game_id": g, "prompt": "p", "engine": "{}"} for i, g in games]
    monkeypatch.setattr(run_grpo, "load_rl_prompt_records", lambda path, keep_engine: prompts)
    monkeypatch.setattr(run_grpo, "get_claim_checker", lambda: None)
    monkeypatch.setattr(run_grpo, "load_trainable_lora_adapter", lambda base, adapter: (base, adapter))
    monkeypatch.setattr(run_grpo, "save_default_lora_adapter", lambda model, tokenizer, folder: seen.update(saved=folder))
    fake_module(monkeypatch, "datasets", Dataset=SimpleNamespace(from_list=list))
    fake_module(monkeypatch, "transformers", TrainerCallback=object)
    fake_module(monkeypatch, "trl", GRPOConfig=Config, GRPOTrainer=Trainer)
    measuring = tmp_path / "measure.jsonl"
    measuring.write_text('{"game_id": "g2"}\n', encoding="utf-8")
    options = ["--config", CONFIG, "--adapter", "sft", "--output", str(tmp_path / "rl"), "--exclude", str(measuring)]
    monkeypatch.setattr(sys, "argv", ["run_grpo", *options, "--learning-rate", "1e-5", "--seed", "43", "--save-steps", "50"])
    run_grpo.main()

    assert [row["id"] for row in seen["data"]] == ["a", "c"]
    assert (seen["weights"], seen["aggregation"], seen["loss_type"]) == ([1.5, 1.0, 0.5], "normalize_then_sum", "dapo")
    assert len(seen["reward_funcs"]) == 3
    assert (seen["learning_rate"], seen["seed"], seen["save_steps"], seen["max_steps"]) == (1e-5, 43, 50, 200)
    assert seen["steps_per_generation"] == seen["gradient_accumulation_steps"] == 16
    assert seen["saved"] == tmp_path / "rl/final_adapter"


def test_sft_refuses_a_micro_batch_that_changes_the_step_size(monkeypatch: pytest.MonkeyPatch) -> None:
    """A full step has 8 texts, so passes of 3 are not possible. The error comes before the model loads."""
    fake_module(monkeypatch, "torch", bfloat16=None)
    fake_module(monkeypatch, "transformers", Trainer=None, TrainingArguments=None)
    monkeypatch.setattr(sys, "argv", ["run_sft", "--config", CONFIG, "--micro-batch", "3"])
    with pytest.raises(ValueError, match="must divide 8"):
        run_sft.main()


def fake_steps(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """Replace the training steps by functions that only write the files the next step needs."""
    calls: list[list[str]] = []

    def run(module: str, *args: object) -> None:
        a = [module, *map(str, args)]
        calls.append(a)
        value = {k: v for k, v in zip(a[1:], a[2:], strict=False) if k.startswith("--")}
        if module == "training.measure_claims":
            if "--summary" in value:
                Path(value["--summary"]).write_text("{}", encoding="utf-8")
            return
        last, every = int(value.get("--max-steps", 0)), int(value.get("--save-steps", 1))
        for name in ("final_adapter", *(f"checkpoint-{i}" for i in range(every, last + 1, every))):
            folder = Path(value["--output"]) / name
            folder.mkdir(parents=True, exist_ok=True)
            for file in ("adapter_config.json", "optimizer.pt"):
                (folder / file).write_text("{}", encoding="utf-8")

    monkeypatch.setattr(run_v1_2, "run", run)
    monkeypatch.setattr(run_v1_2, "prepare", lambda: None)
    return calls


def test_the_recipe_runs_every_step_once(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Test, fine-tune, RL from the fine-tuned adapter without the measuring set, and measure. A second start does nothing."""
    calls = fake_steps(monkeypatch)
    monkeypatch.setattr(sys, "argv", ["run_v1_2", "--size", "0.8B", "--output", str(tmp_path)])
    run_v1_2.main()
    names = [c[0].removeprefix("training.") for c in calls]
    test, real = names[:3], names[3:]
    assert test == ["run_sft", "run_grpo", "measure_claims"]
    assert real == ["measure_claims", "run_sft", "measure_claims", "run_grpo", "measure_claims"]
    rl = calls[6]
    assert str(tmp_path / "0.8b/sft/final_adapter") in rl
    assert rl[rl.index("--exclude") + 1] == run_v1_2.MEASURE
    calls.clear()
    run_v1_2.main()
    assert calls == []


def test_the_second_rl_round_measures_every_saved_adapter(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Each saved adapter gets a score. The kept copies have no optimizer files."""
    calls = fake_steps(monkeypatch)
    options = ["--size", "2B", "--output", str(tmp_path), "--more-rl", "first", "--steps", "100"]
    monkeypatch.setattr(sys, "argv", ["run_v1_2", *options])
    run_v1_2.main()
    out = tmp_path / "2b"
    measured = {f"choose-{a}.summary.json" for a in ("start", "step-50", "step-100")}
    assert {p.name for p in out.glob("*.summary.json")} == measured
    assert sorted(p.relative_to(out / "adapters").as_posix() for p in (out / "adapters").rglob("*.*")) == [
        "step-100/adapter_config.json",
        "step-50/adapter_config.json",
    ]
    assert all("--seed" in c for c in calls if c[0] == "training.run_grpo")


def test_measuring_counts_false_texts_and_sentences(monkeypatch: pytest.MonkeyPatch) -> None:
    """One false sentence of four in one text of two gives 50% false texts and 25% false sentences."""
    rows = [json.loads(line) for line in POSITIONS.read_text(encoding="utf-8").splitlines()[:2]]
    results = {"one": ClaimResult(2, ("wrong",), ("reason",)), "two": ClaimResult(2, (), ())}
    checker = SimpleNamespace(check=lambda row, texts: [results[t] for t in texts])
    monkeypatch.setattr(measure_claims, "get_claim_checker", lambda: checker)
    summary, records = measure_claims.summarize(rows, ["one", "two"])
    assert (summary["texts"], summary["texts_with_false_claim_pct"], summary["false_sentence_pct"]) == (2, 50.0, 25.0)
    assert summary["failed_checks"]["claim_check"] == 1
    assert [r["false"] for r in records] == [["wrong"], []]
