"""Unit tests for training/phase12_utils.py, eval join, and cached GDPO streams.

Verify Qwen 3.5 loader fallback, text-only LoRA, and safe vision stripping.
Verify default adapter saving, live subprocess streaming, and full eval joins.
Verify 1x cached GDPO scoring, CMDP weight sync, and TRL batch guards.
All docstrings follow ASD-STE100 Simplified Technical English.
"""

from __future__ import annotations

import json
import subprocess
import sys
import types
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from eval.metrics import evaluate_completions
from eval.run_eval import _merge_outputs_with_testset, run_eval
from rewards.api import extract_pedagogy_score, extract_style_score, score_completion
from rewards.scorer import RewardResult
from training.grpo_data import (
    MonitoredGRPOReward,
    build_multi_objective_reward_funcs,
    sync_cmdp_grounding_weight,
)
from training.phase12_utils import (
    attach_text_lora,
    build_eval_output_record,
    check_ram_and_disk_for_merge,
    find_latest_valid_checkpoint,
    generate_and_save_eval_outputs,
    load_last_cmdp_lambda,
    load_qwen35_model_and_tokenizer,
    load_trainable_lora_adapter,
    make_realistic_smoke_sft_records,
    persist_grpo_telemetry,
    resolve_sft_val_path,
    run_streaming_subprocess,
    save_default_lora_adapter,
    strip_vision_module,
    validate_trl_grpo_kwargs,
)


def _load_dev_item(target_id: str) -> dict[str, Any]:
    """Load one item by id from eval/devset-1.1.jsonl."""
    for line in Path("eval/devset-1.1.jsonl").read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        item = json.loads(line)
        if item.get("id") == target_id:
            return item
    raise AssertionError(f"Item {target_id} not found in eval/devset-1.1.jsonl")


def test_strip_vision_module_handles_nested_and_readonly_property() -> None:
    """Delete model.model.visual safely without crashing on read-only visual properties."""

    class _Inner:
        def __init__(self) -> None:
            self._modules = {"visual": object(), "layers": object()}

    class _FakeVLM:
        def __init__(self) -> None:
            self.model = _Inner()
            self._modules = {"model": self.model}

        @property
        def visual(self) -> Any:
            return self.model._modules.get("visual")

    fake = _FakeVLM()
    assert strip_vision_module(fake) is True
    assert "visual" not in fake.model._modules
    assert fake.visual is None


def test_load_qwen35_model_fallback_and_attach_text_lora() -> None:
    """Test AutoModelForImageTextToText fallback and text-only LoRA on model.named_modules()."""

    class _Linear:
        def __init__(self) -> None:
            self.weight = object()

    _Linear.__name__ = "Linear"

    class _FakeModel:
        def __init__(self) -> None:
            self.config = types.SimpleNamespace(use_cache=True)
            self.model = types.SimpleNamespace(_modules={"visual": object()})
            self._modules = {"model": self.model}
            self.gc_kwargs: dict[str, Any] | None = None
            self.input_grads_enabled = False

        def named_modules(self) -> list[tuple[str, Any]]:
            return [
                ("model.layers.0.self_attn.q_proj", _Linear()),
                ("model.layers.0.mlp.gate_proj", _Linear()),
                ("model.visual.blocks.0.attn.qkv", _Linear()),
                ("lm_head", _Linear()),
            ]

        def gradient_checkpointing_enable(
            self,
            gradient_checkpointing_kwargs: dict[str, Any] | None = None,
        ) -> None:
            self.gc_kwargs = gradient_checkpointing_kwargs

        def enable_input_require_grads(self) -> None:
            self.input_grads_enabled = True

    fake_model = _FakeModel()
    fake_tok = types.SimpleNamespace(pad_token=None, eos_token="<|endoftext|>", padding_side="left")

    fake_transformers = types.ModuleType("transformers")
    fake_transformers.AutoTokenizer = types.SimpleNamespace(
        from_pretrained=lambda *a, **kw: fake_tok
    )
    fake_transformers.AutoModelForCausalLM = types.SimpleNamespace(
        from_pretrained=MagicMock(side_effect=ValueError("Unrecognized configuration class for CausalLM"))
    )
    fake_transformers.AutoModelForImageTextToText = types.SimpleNamespace(
        from_pretrained=MagicMock(return_value=fake_model)
    )
    fake_torch = types.SimpleNamespace(bfloat16="bf16")

    captured_lora_cfg: dict[str, Any] = {}

    def _fake_lora_config(**kwargs: Any) -> dict[str, Any]:
        captured_lora_cfg.update(kwargs)
        return kwargs

    fake_peft = types.ModuleType("peft")
    fake_peft.LoraConfig = _fake_lora_config
    fake_peft.TaskType = types.SimpleNamespace(CAUSAL_LM="CAUSAL_LM")
    fake_peft.get_peft_model = lambda m, cfg: m

    with patch.dict(
        sys.modules,
        {"torch": fake_torch, "transformers": fake_transformers, "peft": fake_peft},
    ):
        loaded, tok = load_qwen35_model_and_tokenizer(
            "Qwen/Qwen3.5-27B",
            padding_side="right",
            strip_vision=True,
        )
        assert loaded is fake_model
        assert tok.pad_token == "<|endoftext|>"
        assert "visual" not in fake_model.model._modules

        peft_m = attach_text_lora(
            loaded,
            lora_r=32,
            lora_alpha=64,
            target_modules="all-linear",
        )
        assert peft_m is fake_model
        assert sorted(captured_lora_cfg["target_modules"]) == ["gate_proj", "q_proj"]
        assert "qkv" not in captured_lora_cfg["target_modules"]
        assert fake_model.gc_kwargs == {"use_reentrant": False}
        assert fake_model.input_grads_enabled is True
        assert fake_model.config.use_cache is False

    # Verify qwen3_5 ModuleNotFoundError yields a clear upgrade RuntimeError
    fake_transformers.AutoModelForCausalLM = types.SimpleNamespace(
        from_pretrained=MagicMock(
            side_effect=ModuleNotFoundError("No module named 'transformers.models.qwen3_5'")
        )
    )
    with patch.dict(sys.modules, {"torch": fake_torch, "transformers": fake_transformers}):
        with pytest.raises(RuntimeError, match="qwen3_5"):
            load_qwen35_model_and_tokenizer("Qwen/Qwen3.5-27B")

    # Verify CUDA OOM / RuntimeError fails immediately without retrying VLM download
    vlm_spy = MagicMock()
    fake_transformers.AutoModelForCausalLM = types.SimpleNamespace(
        from_pretrained=MagicMock(side_effect=RuntimeError("CUDA out of memory"))
    )
    fake_transformers.AutoModelForImageTextToText = types.SimpleNamespace(
        from_pretrained=vlm_spy
    )
    with patch.dict(sys.modules, {"torch": fake_torch, "transformers": fake_transformers}):
        with pytest.raises(RuntimeError, match="CUDA out of memory"):
            load_qwen35_model_and_tokenizer("Qwen/Qwen3.5-27B")
    assert vlm_spy.call_count == 0

    # Verify transformers>=5.0 uses dtype= and single CUDA GPU pins device_map={"": 0}
    captured_v5: dict[str, Any] = {}

    def _capture_v5(model_id: str, **kwargs: Any) -> Any:
        captured_v5.update(kwargs)
        return fake_model

    fake_transformers.__version__ = "5.0.0"
    fake_transformers.AutoModelForCausalLM = types.SimpleNamespace(from_pretrained=_capture_v5)
    fake_torch_gpu = types.SimpleNamespace(
        bfloat16="bf16",
        cuda=types.SimpleNamespace(
            is_available=lambda: True,
            device_count=lambda: 1,
            empty_cache=lambda: None,
        ),
    )
    with patch.dict(sys.modules, {"torch": fake_torch_gpu, "transformers": fake_transformers}):
        load_qwen35_model_and_tokenizer("Qwen/Qwen3.5-27B", device_map="auto")
    assert captured_v5["dtype"] == "bf16"
    assert "torch_dtype" not in captured_v5
    assert captured_v5["device_map"] == {"": 0}

    # Verify load_in_4bit=True attaches NF4 BitsAndBytesConfig
    captured_4bit: dict[str, Any] = {}

    def _capture_4bit(model_id: str, **kwargs: Any) -> Any:
        captured_4bit.update(kwargs)
        return fake_model

    fake_transformers.BitsAndBytesConfig = lambda **kw: kw
    fake_transformers.AutoModelForCausalLM = types.SimpleNamespace(from_pretrained=_capture_4bit)
    with patch.dict(sys.modules, {"torch": fake_torch_gpu, "transformers": fake_transformers}):
        load_qwen35_model_and_tokenizer("Qwen/Qwen3.5-27B", load_in_4bit=True)
    assert captured_4bit["quantization_config"]["load_in_4bit"] is True
    assert captured_4bit["quantization_config"]["bnb_4bit_quant_type"] == "nf4"
    assert captured_4bit["quantization_config"]["bnb_4bit_use_double_quant"] is True


def test_load_trainable_lora_save_default_and_generate_eval(tmp_path: Path) -> None:
    """Verify trainable LoRA load, default-only save, and full-metadata greedy eval export."""
    adapter_dir = tmp_path / "sft_adapter"
    adapter_dir.mkdir()
    (adapter_dir / "adapter_config.json").write_text("{}", encoding="utf-8")

    class _FakePeftModel:
        def __init__(self) -> None:
            self.device = "cpu"
            self.config = types.SimpleNamespace(use_cache=True)
            self.peft_config = {"default": object(), "ref": object()}
            self.saved_selected: list[str] | None = None
            self.gc_kwargs: dict[str, Any] | None = None
            self.input_grads = False
            self.gc_disabled = False

        def gradient_checkpointing_enable(
            self,
            gradient_checkpointing_kwargs: dict[str, Any] | None = None,
        ) -> None:
            self.gc_kwargs = gradient_checkpointing_kwargs

        def gradient_checkpointing_disable(self) -> None:
            self.gc_disabled = True

        def enable_input_require_grads(self) -> None:
            self.input_grads = True

        def eval(self) -> None:
            pass

        def save_pretrained(
            self,
            save_directory: str,
            selected_adapters: list[str] | None = None,
        ) -> None:
            self.saved_selected = selected_adapters
            Path(save_directory).mkdir(parents=True, exist_ok=True)

        def generate(self, **kwargs: Any) -> list[list[int]]:
            assert kwargs["max_new_tokens"] == 300
            assert kwargs["do_sample"] is False
            return [[10, 11, 20, 21] for _ in kwargs["input_ids"]]

    class _BatchInputs(dict[str, Any]):
        def to(self, device: Any) -> _BatchInputs:
            return self

    class _FakeTok:
        def __init__(self) -> None:
            self.pad_token = "<pad>"
            self.eos_token = "<eos>"
            self.pad_token_id = 0
            self.padding_side = "right"
            self.saved_dir: str | None = None

        def save_pretrained(self, save_directory: str) -> None:
            self.saved_dir = save_directory

        def __call__(self, prompts: list[str], **kwargs: Any) -> _BatchInputs:
            return _BatchInputs(input_ids=[[10, 11] for _ in prompts])

        def decode(self, ids: list[int], skip_special_tokens: bool = True) -> str:
            return "Clear grounded explanation."

    fake_peft_m = _FakePeftModel()
    fake_tok = _FakeTok()

    class _NoGrad:
        def __enter__(self) -> None:
            return None

        def __exit__(self, *args: Any) -> None:
            return None

    fake_torch = types.SimpleNamespace(bfloat16="bf16", no_grad=lambda: _NoGrad())
    fake_transformers = types.ModuleType("transformers")
    fake_transformers.AutoTokenizer = types.SimpleNamespace(
        from_pretrained=lambda *a, **kw: fake_tok
    )
    fake_peft = types.ModuleType("peft")
    fake_peft.PeftModel = types.SimpleNamespace(
        from_pretrained=lambda base, path, is_trainable=True: fake_peft_m
    )

    with (
        patch.dict(
            sys.modules,
            {"torch": fake_torch, "transformers": fake_transformers, "peft": fake_peft},
        ),
        patch(
            "training.phase12_utils.load_qwen35_model_and_tokenizer",
            return_value=(object(), fake_tok),
        ),
    ):
        loaded_m, loaded_tok = load_trainable_lora_adapter("Qwen/Qwen3.5-27B", adapter_dir)
        assert loaded_m is fake_peft_m
        assert fake_peft_m.gc_kwargs == {"use_reentrant": False}
        assert fake_peft_m.input_grads is True

        out_adapter = save_default_lora_adapter(loaded_m, loaded_tok, tmp_path / "saved_default")
        assert fake_peft_m.saved_selected == ["default"]
        assert fake_tok.saved_dir == str(out_adapter)

        dev_006 = _load_dev_item("dev_006")
        ds_file = tmp_path / "mini_dev.jsonl"
        ds_file.write_text(json.dumps(dev_006) + "\n", encoding="utf-8")
        out_file = tmp_path / "mini_out.jsonl"
        recs = generate_and_save_eval_outputs(loaded_m, loaded_tok, ds_file, out_file, batch_size=2)
        assert len(recs) == 1
        assert recs[0]["id"] == "dev_006"
        assert recs[0]["task"] == "explain_position"
        assert recs[0]["detail"] == "long"
        assert recs[0]["completion"] == "Clear grounded explanation."


def test_run_streaming_subprocess_streams_and_raises_on_error() -> None:
    """Stream subprocess output live and raise CalledProcessError on non-zero exit."""
    rc, out = run_streaming_subprocess(
        [sys.executable, "-c", "print('stream-ok')"],
        check=True,
    )
    assert rc == 0
    assert "stream-ok" in out

    with pytest.raises(subprocess.CalledProcessError) as exc_info:
        run_streaming_subprocess(
            [sys.executable, "-c", "import sys; print('boom'); sys.exit(2)"],
            check=True,
        )
    assert exc_info.value.returncode == 2
    assert "boom" in (exc_info.value.output or "")


def test_build_eval_output_record_and_run_eval_join_preserve_dev_item_fields(
    tmp_path: Path,
) -> None:
    """Verify dev_006 scores accurately with full, minimal, or falsy-key output JSONL."""
    dev_006 = _load_dev_item("dev_006")
    assert dev_006["task"] == "explain_position"
    assert dev_006["detail"] == "long"

    sample_comp = "This position favors active piece placement and safe king shelter over the next moves."

    full_rec = build_eval_output_record(dev_006, sample_comp)
    assert full_rec["task"] == "explain_position"
    assert full_rec["detail"] == "long"
    assert full_rec["fen"] == dev_006["fen"]
    assert "eval_before" not in full_rec
    assert "eval_after" not in full_rec

    full_metrics = evaluate_completions([full_rec], reward_version="v3")
    assert full_metrics.items[0].task == "explain_position"
    assert full_metrics.items[0].detail == "long"

    # Explicit falsy keys must not erase enriched testset metadata
    merged = _merge_outputs_with_testset(
        [{"id": "dev_006", "completion": sample_comp, "facts": [], "user_message": ""}],
        "eval/devset-1.1.jsonl",
    )
    assert merged[0]["task"] == "explain_position"
    assert merged[0]["detail"] == "long"
    assert len(merged[0]["facts"]) > 0
    assert "FEN:" in merged[0]["user_message"]

    minimal_path = tmp_path / "minimal_outputs.jsonl"
    minimal_path.write_text(
        json.dumps({"id": "dev_006", "completion": sample_comp}) + "\n",
        encoding="utf-8",
    )
    eval_out = run_eval(
        model_name="test-minimal-join",
        outputs_path=minimal_path,
        testset_path="eval/devset-1.1.jsonl",
        output_dir=tmp_path / "results",
        report_dir=tmp_path / "reports",
        skip_judge=True,
        reward_version="v3",
    )
    item_metric = eval_out["automatic_metrics"]["items"][0]
    assert item_metric["task"] == "explain_position"
    assert item_metric["detail"] == "long"


def test_cached_multi_objective_reward_funcs_order_independent_reset_and_cmdp_sync() -> None:
    """Score once across any stream order, reset after 3 streams, and sync CMDP stream weight."""
    monitor = MonitoredGRPOReward(
        log_interval_batches=10,
        reward_version="v3",
        group_size=2,
        use_cmdp_primal_dual=True,
        lambda_rule_init=1.5,
    )
    grounding_fn, pedagogy_fn, style_fn = build_multi_objective_reward_funcs(monitor)

    fake_fail = RewardResult(
        reward=-0.5,
        passed_all_hard=False,
        hard_checks={},
        soft_scores={"key_point": 0.0, "better_move": 0.0, "length_multiplier": 1.0},
    )
    fake_pass = RewardResult(
        reward=0.80,
        passed_all_hard=True,
        hard_checks={},
        soft_scores={
            "key_point": 1.0,
            "better_move": 1.0,
            "level_fit": 1.0,
            "not_copied": 1.0,
            "no_repeats": 1.0,
            "length_multiplier": 0.80,
        },
    )

    prompts = ["prompt_1", "prompt_2"]
    completions = ["bad_comp", "good_comp"]

    # Batch 1: invoke out-of-order (pedagogy -> style -> grounding)
    with patch(
        "training.grpo_data.score_completion",
        side_effect=[fake_fail, fake_pass, fake_fail, fake_pass],
    ) as mock_sc:
        p1 = pedagogy_fn(prompts, completions)
        s1 = style_fn(prompts, completions)
        g1 = grounding_fn(prompts, completions)
        assert mock_sc.call_count == 2
        assert monitor.call_count == 1

        # Batch 2: identical batch must NOT hit stale cache; scores fresh once more
        g2 = grounding_fn(prompts, completions)
        p2 = pedagogy_fn(prompts, completions)
        s2 = style_fn(prompts, completions)
        assert mock_sc.call_count == 4
        assert monitor.call_count == 2

    assert g1 == [-0.5, 0.0] and g2 == [-0.5, 0.0]
    assert p1[1] > 0.0 and p2[1] > 0.0
    assert s1[1] > 0.0 and s2[1] > 0.0

    # CMDP weight sync scales grounding stream weight on both list and 1D tensor-like objects
    class _FakeTensor1D:
        def __init__(self, values: list[float]) -> None:
            self._data = list(values)

        def __getitem__(self, idx: int) -> float:
            return self._data[idx]

        def __setitem__(self, idx: int, val: float) -> None:
            self._data[idx] = float(val)

    fake_trainer = types.SimpleNamespace(
        reward_weights=_FakeTensor1D([1.5, 1.0, 0.5]),
        args=types.SimpleNamespace(reward_weights=[1.5, 1.0, 0.5]),
    )
    updated_w = sync_cmdp_grounding_weight(fake_trainer, monitor, [1.5, 1.0, 0.5])
    assert updated_w == round(1.5 * monitor.lambda_rule, 4)
    assert fake_trainer.reward_weights[0] == updated_w
    assert fake_trainer.args.reward_weights[0] == updated_w

    # Verify cmdp_update_interval and scale_logged_reward=False keep logged Reward v3 clean
    smooth_monitor = MonitoredGRPOReward(
        log_interval_batches=10,
        reward_version="v3",
        group_size=2,
        use_cmdp_primal_dual=True,
        lambda_rule_init=2.0,
        eta_lambda=0.2,
        cmdp_update_interval=2,
        scale_logged_reward=False,
    )
    with patch(
        "training.grpo_data.score_completion",
        side_effect=[fake_fail, fake_pass, fake_fail, fake_pass],
    ):
        smooth_monitor(prompts, completions)
        # Interval not reached yet -> lambda stays at 2.0, logged reward is unscaled -0.5
        assert smooth_monitor.lambda_rule == 2.0
        assert smooth_monitor.current_window[0]["reward"] == -0.5
        smooth_monitor(prompts, completions)
        # Interval reached on batch 2 -> lambda updates once using 50% violation rate
        assert smooth_monitor.lambda_rule > 2.0


def test_extract_pedagogy_and_style_respect_substantiation_cap() -> None:
    """Cap pedagogy and style streams proportionally when RewardResult hits the 0.15 floor."""
    capped_res = RewardResult(
        reward=0.15,
        passed_all_hard=True,
        hard_checks={},
        soft_scores={
            "key_point": 0.0,
            "better_move": 1.0,
            "level_fit": 1.0,
            "not_copied": 1.0,
            "no_repeats": 1.0,
            "length_multiplier": 1.0,
        },
    )
    ped = extract_pedagogy_score(capped_res)
    sty = extract_style_score(capped_res)
    assert round(ped + sty, 3) <= 0.151


def test_validate_trl_grpo_kwargs_bounds_generation_and_checks_support() -> None:
    """Bound steps_per_generation even when per_device == num_generations and enforce TRL support."""

    class _ModernGRPOConfig:
        def __init__(
            self,
            loss_type: str = "grpo",
            multi_objective_aggregation: str = "sum_then_normalize",
            reward_weights: list[float] | None = None,
            steps_per_generation: int = 1,
        ) -> None:
            pass

    # Full-group case: per_device=8, grad_accum=8, num_generations=8 -> steps_per_generation MUST be 1
    extra_2b = validate_trl_grpo_kwargs(
        _ModernGRPOConfig,
        per_device_train_batch_size=8,
        gradient_accumulation_steps=8,
        num_generations=8,
        loss_type="dapo",
        multi_objective_aggregation="normalize_then_sum",
        reward_weights=[1.5, 1.0, 0.5],
    )
    assert extra_2b["steps_per_generation"] == 1
    assert extra_2b["reward_weights"] == [1.5, 1.0, 0.5]

    # A100 27B / L4 2B+0.8B case: per_device=4, grad_accum=8, num_generations=8 -> steps_per_generation == 2
    extra_27b = validate_trl_grpo_kwargs(
        _ModernGRPOConfig,
        per_device_train_batch_size=4,
        gradient_accumulation_steps=8,
        num_generations=8,
        loss_type="dapo",
        multi_objective_aggregation="normalize_then_sum",
        reward_weights=[1.5, 1.0, 0.5],
    )
    assert extra_27b["steps_per_generation"] == 2

    # Non-divisor batch size (3 does not divide 8) must fail loudly
    with pytest.raises(ValueError, match="must divide"):
        validate_trl_grpo_kwargs(
            _ModernGRPOConfig,
            per_device_train_batch_size=3,
            gradient_accumulation_steps=8,
            num_generations=8,
            loss_type="dapo",
            multi_objective_aggregation="normalize_then_sum",
        )

    class _OldGRPOConfig:
        def __init__(self, output_dir: str = ".") -> None:
            pass

    with pytest.raises(RuntimeError, match="loss_type"):
        validate_trl_grpo_kwargs(
            _OldGRPOConfig,
            per_device_train_batch_size=8,
            gradient_accumulation_steps=1,
            num_generations=8,
            loss_type="dapo",
            multi_objective_aggregation="sum_then_normalize",
        )

    with pytest.raises(RuntimeError, match="multi_objective_aggregation"):
        validate_trl_grpo_kwargs(
            _OldGRPOConfig,
            per_device_train_batch_size=8,
            gradient_accumulation_steps=1,
            num_generations=8,
            loss_type="grpo",
            multi_objective_aggregation="normalize_then_sum",
        )

    if Path("data/processed/rft_prompts_v1_1.jsonl").is_file():
        smoke_rows = make_realistic_smoke_sft_records("data/processed/rft_prompts_v1_1.jsonl", count=20)
        assert len(smoke_rows) == 20
        long_rows = [r for r in smoke_rows if r.get("detail") == "long"]
        short_rows = [r for r in smoke_rows if r.get("detail") != "long"]
        assert len(long_rows) == 10
        assert len(short_rows) == 10
        assert all(len(r["explanation"].split()) >= 90 for r in long_rows)

    preflight = check_ram_and_disk_for_merge(required_ram_gb=0.01, required_disk_gb=0.01, target_dir=".")
    assert preflight["free_disk_gb"] > 0.0


def test_resolve_val_path_valid_checkpoint_telemetry_and_fast_mode_think_guard(
    tmp_path: Path,
) -> None:
    """Verify val aliasing guard, valid checkpoint filter, telemetry append, and Fast-mode think guard."""
    # 1. Custom train path without '_train.jsonl' must NEVER alias val_path == train_path
    custom_train = tmp_path / "custom_data.jsonl"
    custom_train.write_text('{"id": "1"}\n', encoding="utf-8")
    fallback_val = tmp_path / "fallback_val.jsonl"
    fallback_val.write_text('{"id": "v"}\n', encoding="utf-8")
    assert resolve_sft_val_path(custom_train, fallback_val) == fallback_val

    # 2. 0-byte sibling _val.jsonl falls back cleanly; non-empty sibling is selected
    std_train = tmp_path / "sft_v1_1_27b_train.jsonl"
    std_val = tmp_path / "sft_v1_1_27b_val.jsonl"
    std_train.write_text('{"id": "1"}\n', encoding="utf-8")
    std_val.write_text("", encoding="utf-8")
    assert resolve_sft_val_path(std_train, fallback_val) == fallback_val
    std_val.write_text('{"id": "v2"}\n', encoding="utf-8")
    assert resolve_sft_val_path(std_train, fallback_val) == std_val

    # 3. find_latest_valid_checkpoint ignores incomplete checkpoint-200 without trainer_state.json
    ckpt_root = tmp_path / "ckpts"
    (ckpt_root / "checkpoint-100").mkdir(parents=True)
    (ckpt_root / "checkpoint-100" / "trainer_state.json").write_text("{}", encoding="utf-8")
    (ckpt_root / "checkpoint-200").mkdir(parents=True)
    assert find_latest_valid_checkpoint(ckpt_root) == str(ckpt_root / "checkpoint-100")

    # 4. persist_grpo_telemetry deduplicates global_step and load_last_cmdp_lambda restores lambda
    tel_dir = tmp_path / "tel"
    assert load_last_cmdp_lambda(tel_dir, default_lambda=1.0) == 1.0
    persist_grpo_telemetry(
        tel_dir, [{"global_step": 25, "mean_reward": 0.7, "lambda_rule": 1.25}], {25: [{"id": "a"}]}
    )
    # Re-persisting global_step=25 must update in place without duplicating
    persist_grpo_telemetry(
        tel_dir, [{"global_step": 25, "mean_reward": 0.72, "lambda_rule": 1.30}], {25: [{"id": "a"}]}
    )
    tel_p, sam_p = persist_grpo_telemetry(
        tel_dir, [{"global_step": 50, "mean_reward": 0.85, "lambda_rule": 1.75}], {50: [{"id": "b"}]}
    )
    loaded_tel = json.loads(tel_p.read_text(encoding="utf-8"))
    assert len(loaded_tel) == 2
    assert [row["global_step"] for row in loaded_tel] == [25, 50]
    assert loaded_tel[0]["mean_reward"] == 0.72
    assert set(json.loads(sam_p.read_text(encoding="utf-8")).keys()) == {"25", "50"}
    assert load_last_cmdp_lambda(tel_dir, default_lambda=1.0) == 1.75

    # 5. Fast-mode prompt already closing </think> rejects re-opened <think>...</think> in API & eval
    dev_006 = _load_dev_item("dev_006")
    fast_prompt = dev_006["chat_prompt"]
    assert "</think>" in fast_prompt
    leaked_comp = (
        "<think>Private scratchpad reasoning.</think>\n\n"
        "This position favors active piece placement and safe king shelter over the next moves."
    )
    res_leaked = score_completion(fast_prompt, leaked_comp, reward_version="v3")
    assert res_leaked.passed_all_hard is False
    assert res_leaked.hard_checks["format"].passed is False

    # End-to-end eval/metrics.py and eval/run_eval.py must enforce the exact same Fast-mode guard
    leaked_rec = build_eval_output_record(dev_006, leaked_comp)
    leaked_metrics = evaluate_completions([leaked_rec], reward_version="v3")
    assert leaked_metrics.items[0].passed_all_hard is False
    assert leaked_metrics.items[0].hard_checks["format"] is False

    leaked_path = tmp_path / "leaked_outputs.jsonl"
    leaked_path.write_text(json.dumps(leaked_rec) + "\n", encoding="utf-8")
    leaked_eval = run_eval(
        model_name="test-fast-think-leak",
        outputs_path=leaked_path,
        testset_path="eval/devset-1.1.jsonl",
        output_dir=tmp_path / "leak_results",
        report_dir=tmp_path / "leak_reports",
        skip_judge=True,
        reward_version="v3",
    )
    leaked_item = leaked_eval["automatic_metrics"]["items"][0]
    assert leaked_item["passed_all_hard"] is False
    assert leaked_item["hard_checks"]["format"] is False


def test_load_trainable_lora_merge_for_kl_ref_and_base_tok_reuse(tmp_path: Path) -> None:
    """Merge SFT adapter using adapter_config.json rank/alpha and reuse base tokenizer."""
    adapter_dir = tmp_path / "sft_no_tok"
    adapter_dir.mkdir()
    (adapter_dir / "adapter_config.json").write_text(
        json.dumps({"r": 16, "lora_alpha": 32}), encoding="utf-8"
    )

    base_tok = types.SimpleNamespace(pad_token="<pad>", eos_token="<eos>", padding_side="left")
    merged_obj = object()
    fresh_lora_obj = object()

    class _FakePeftWrapper:
        def merge_and_unload(self) -> Any:
            return merged_obj

    fake_torch = types.SimpleNamespace(bfloat16="bf16")
    fake_peft = types.ModuleType("peft")
    fake_peft.PeftModel = types.SimpleNamespace(
        from_pretrained=MagicMock(return_value=_FakePeftWrapper())
    )
    tok_spy = MagicMock()
    fake_transformers = types.ModuleType("transformers")
    fake_transformers.AutoTokenizer = types.SimpleNamespace(from_pretrained=tok_spy)

    with (
        patch.dict(
            sys.modules,
            {"torch": fake_torch, "peft": fake_peft, "transformers": fake_transformers},
        ),
        patch(
            "training.phase12_utils.load_qwen35_model_and_tokenizer",
            return_value=(object(), base_tok),
        ),
        patch(
            "training.phase12_utils.attach_text_lora",
            return_value=fresh_lora_obj,
        ) as mock_attach,
    ):
        model_out, tok_out = load_trainable_lora_adapter(
            "Qwen/Qwen3.5-27B",
            adapter_dir,
            merge_for_kl_ref=True,
        )
        assert model_out is fresh_lora_obj
        assert tok_out is base_tok
        assert tok_spy.call_count == 0
        mock_attach.assert_called_once()
        assert mock_attach.call_args.args[0] is merged_obj
        assert mock_attach.call_args.kwargs["lora_r"] == 16
        assert mock_attach.call_args.kwargs["lora_alpha"] == 32


def test_reward_v3_false_positive_fixes_and_hallucination_guards() -> None:
    """Verify Best-line legality, hypothetical best-move piece placement, and square contexts."""
    dev_064 = _load_dev_item("dev_064")
    res_064 = score_completion(
        dev_064["chat_prompt"],
        (
            "White must play Bxh7+ to win. This move checks the black king and attacks the queen. "
            "Black must move the king to h7. Then White takes the queen with Qxd4. "
            "Black loses the queen while White only loses a bishop."
        ),
        reward_version="v3",
    )
    assert res_064.passed_all_hard is True

    # Real illegal move and true negative tone must still fail
    bad_064_move = score_completion(
        dev_064["chat_prompt"],
        "White must play Bxh7+ and then play Qxe8 to win immediately.",
        reward_version="v3",
    )
    assert bad_064_move.hard_checks["legal_moves"].passed is False
    bad_064_tone = score_completion(
        dev_064["chat_prompt"],
        "Playing Bxh7+ loses the game immediately.",
        reward_version="v3",
    )
    assert bad_064_tone.hard_checks["verdict_tone"].passed is False

    # Hypothetical piece square after grounded best move passes only when that move is named
    dev_155 = _load_dev_item("dev_155")
    res_155 = score_completion(
        dev_155["chat_prompt"],
        (
            "The move h3 is an inaccuracy. Black can reply with Na6. "
            "The best move is Ne5. The knight on e5 creates immediate threats that h3 does not."
        ),
        reward_version="v3",
    )
    assert res_155.hard_checks["piece_on_square"].passed is True

    bad_155 = score_completion(
        dev_155["chat_prompt"],
        "The move h3 is an inaccuracy. The knight on e5 creates immediate threats.",
        reward_version="v3",
    )
    assert bad_155.hard_checks["piece_on_square"].passed is False

    # Square references after 'between', 'against', and 'rook takes' are not bare pawn moves
    dev_020 = _load_dev_item("dev_020")
    res_020 = score_completion(
        dev_020["chat_prompt"],
        (
            "Black plays g4+ to force the white king to h4. "
            "Black follows up with rook takes h2 for checkmate in two moves."
        ),
        reward_version="v3",
    )
    assert res_020.hard_checks["legal_moves"].passed is True
    assert res_020.hard_checks["grounded_moves"].passed is True

    dev_123 = _load_dev_item("dev_123")
    res_123 = score_completion(
        dev_123["chat_prompt"],
        (
            "The move Nbd7 is a solid choice. White's best reply is e3. "
            "The central tension between c4 and d5 stays active while material stays equal."
        ),
        reward_version="v3",
    )
    assert res_123.hard_checks["legal_moves"].passed is True

    dev_158 = _load_dev_item("dev_158")
    res_158 = score_completion(
        dev_158["chat_prompt"],
        (
            "The move d4 is a mistake because Black replies with Nxd4. "
            "While d4 creates tension against e5, the best move is c3 to avoid losing a pawn."
        ),
        reward_version="v3",
    )
    assert res_158.hard_checks["legal_moves"].passed is True
    assert res_158.hard_checks["grounded_moves"].passed is True

    # Comma-separated candidate moves like 'Top candidate moves: h7, c5, a5.' are grounded
    dev_015 = _load_dev_item("dev_015")
    res_015 = score_completion(
        dev_015["chat_prompt"],
        (
            "White holds a strong winning chance despite being down a pawn. "
            "The move h7 is best, while other moves like c5 or a5 are slower. "
            "The open d-file helps White's rook control key squares."
        ),
        reward_version="v3",
    )
    assert res_015.hard_checks["grounded_moves"].passed is True
