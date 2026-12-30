"""Shared Colab runtime helpers for Second v1.1 Phase 12 notebooks.

This module loads Qwen 3.5 models, attaches text-only LoRA adapters,
validates TRL GRPO settings, streams subprocess output, and runs checked eval.
"""

from __future__ import annotations

import inspect
import json
import logging
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from core.python.prompt import format_qwen_chat_prompt
from training.sft_data import BASE_MODEL_REVISIONS, resolve_text_linear_modules

LOGGER = logging.getLogger(__name__)

EVAL_OUTPUT_METADATA_KEYS: tuple[str, ...] = (
    "id",
    "task",
    "level",
    "detail",
    "fen",
    "move_uci",
    "move_san",
    "verdict",
    "best_move_san",
    "facts",
    "user_message",
    "chat_prompt",
    "game_id",
    "concept_tier",
)

DEFAULT_GDPO_REWARD_WEIGHTS: list[float] = [1.5, 1.0, 0.5]


def disable_torchao_for_colab() -> None:
    """Disable torchao checks so PEFT loads cleanly on Google Colab."""
    try:
        import peft.import_utils

        peft.import_utils.is_torchao_available = lambda: False
    except Exception:
        pass
    try:
        import peft.tuners.lora.torchao

        peft.tuners.lora.torchao.is_torchao_available = lambda: False
    except Exception:
        pass


def strip_vision_module(model: Any) -> bool:
    """Remove vision submodules from a loaded model without failing on properties.

    Check nested model.model.visual first, then direct visual attributes.
    Return True when this function removes at least one vision submodule.
    """
    removed = False
    inner = getattr(model, "model", None)
    if inner is not None:
        inner_modules = getattr(inner, "_modules", None)
        if isinstance(inner_modules, dict) and "visual" in inner_modules:
            del inner_modules["visual"]
            removed = True
        elif hasattr(inner, "visual") and not isinstance(
            getattr(type(inner), "visual", None), property
        ):
            try:
                delattr(inner, "visual")
                removed = True
            except AttributeError:
                pass

    top_modules = getattr(model, "_modules", None)
    if isinstance(top_modules, dict) and "visual" in top_modules:
        del top_modules["visual"]
        removed = True
    elif hasattr(model, "visual") and not isinstance(
        getattr(type(model), "visual", None), property
    ):
        try:
            delattr(model, "visual")
            removed = True
        except AttributeError:
            pass

    return removed


def _resolve_dtype_kwarg(transformers_mod: Any, loader_cls: Any) -> str:
    """Return 'dtype' on transformers>=5.0 or explicit signature support, else 'torch_dtype'."""
    for cls in (loader_cls, getattr(transformers_mod, "PreTrainedModel", None)):
        if cls is None or not hasattr(cls, "from_pretrained"):
            continue
        try:
            if "dtype" in inspect.signature(cls.from_pretrained).parameters:
                return "dtype"
        except (TypeError, ValueError):
            continue
    ver = str(getattr(transformers_mod, "__version__", "") or "")
    if ver:
        try:
            if int(ver.split(".", 1)[0]) >= 5:
                return "dtype"
        except ValueError:
            pass
    return "torch_dtype"


def load_qwen35_model_and_tokenizer(
    model_id: str,
    *,
    torch_dtype: Any = None,
    device_map: str | dict[str, Any] = "auto",
    padding_side: str = "right",
    strip_vision: bool = False,
    low_cpu_mem_usage: bool = True,
    load_in_4bit: bool = False,
) -> tuple[Any, Any]:
    """Load a Qwen 3.5 model and tokenizer with VLM fallback and optional 4-bit NF4.

    If AutoModelForCausalLM fails for a VLM checkpoint, try AutoModelForImageTextToText.
    If transformers lacks qwen3_5 support, raise RuntimeError with upgrade steps.
    If strip_vision is True, remove visual submodules safely to save memory.
    If load_in_4bit is True, quantize base weights to 4-bit NF4 via bitsandbytes.
    On a single GPU with device_map='auto', pin to GPU 0 to prevent silent CPU offload.
    """
    import torch
    import transformers
    from transformers import AutoModelForCausalLM, AutoTokenizer

    disable_torchao_for_colab()
    resolved_dtype = torch_dtype if torch_dtype is not None else torch.bfloat16

    revision = BASE_MODEL_REVISIONS.get(model_id)
    tokenizer = AutoTokenizer.from_pretrained(model_id, trust_remote_code=True, revision=revision)
    tokenizer.padding_side = padding_side
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    resolved_device_map: Any = device_map
    cuda_mod = getattr(torch, "cuda", None)
    if (
        device_map == "auto"
        and cuda_mod is not None
        and callable(getattr(cuda_mod, "is_available", None))
        and cuda_mod.is_available()
        and callable(getattr(cuda_mod, "device_count", None))
        and cuda_mod.device_count() == 1
    ):
        resolved_device_map = {"": 0}

    base_kwargs: dict[str, Any] = {
        "device_map": resolved_device_map,
        "trust_remote_code": True,
        "revision": revision,
        "low_cpu_mem_usage": low_cpu_mem_usage,
    }
    if load_in_4bit:
        bnb_cls = getattr(transformers, "BitsAndBytesConfig", None)
        if bnb_cls is None:
            raise RuntimeError(
                "4-bit loading requires transformers.BitsAndBytesConfig and bitsandbytes."
            )
        base_kwargs["quantization_config"] = bnb_cls(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=resolved_dtype,
            bnb_4bit_use_double_quant=True,
        )
    causal_kwargs = {
        **base_kwargs,
        _resolve_dtype_kwarg(transformers, AutoModelForCausalLM): resolved_dtype,
    }
    try:
        model = AutoModelForCausalLM.from_pretrained(model_id, **causal_kwargs)
    except ModuleNotFoundError as exc:
        if "qwen3_5" in str(exc).lower():
            raise RuntimeError(
                f"Cannot load {model_id}: transformers lacks qwen3_5 support ({exc}). "
                "Install transformers>=5.0.0 or upgrade from git, then restart the runtime."
            ) from exc
        raise
    except (ValueError, KeyError) as exc:
        vlm_cls = getattr(transformers, "AutoModelForImageTextToText", None)
        if vlm_cls is None:
            raise
        LOGGER.warning(
            "AutoModelForCausalLM failed (%s). Retrying with AutoModelForImageTextToText.",
            exc,
        )
        vlm_kwargs = {
            **base_kwargs,
            _resolve_dtype_kwarg(transformers, vlm_cls): resolved_dtype,
        }
        model = vlm_cls.from_pretrained(model_id, **vlm_kwargs)

    if strip_vision and strip_vision_module(model):
        import gc

        gc.collect()
        if cuda_mod is not None and callable(getattr(cuda_mod, "is_available", None)) and cuda_mod.is_available():
            cuda_mod.empty_cache()
        LOGGER.info("Removed visual module from %s.", model_id)

    return model, tokenizer


def attach_text_lora(
    model: Any,
    *,
    lora_r: int,
    lora_alpha: int,
    lora_dropout: float = 0.05,
    target_modules: str | list[str] = "all-linear",
) -> Any:
    """Attach a text-only LoRA adapter and enable non-reentrant gradient checkpointing.

    If target_modules is 'all-linear', pass model.named_modules() to resolve text layers.
    Enable input gradients so PEFT gradient checkpointing works cleanly.
    """
    from peft import LoraConfig, TaskType, get_peft_model

    disable_torchao_for_colab()
    if target_modules == "all-linear":
        resolved_targets: str | list[str] = resolve_text_linear_modules(
            model.named_modules()
        )
    else:
        resolved_targets = target_modules

    peft_config = LoraConfig(
        task_type=TaskType.CAUSAL_LM,
        r=lora_r,
        lora_alpha=lora_alpha,
        lora_dropout=lora_dropout,
        target_modules=resolved_targets,
        bias="none",
    )
    peft_model = get_peft_model(model, peft_config)
    peft_model.gradient_checkpointing_enable(
        gradient_checkpointing_kwargs={"use_reentrant": False}
    )
    if hasattr(peft_model, "enable_input_require_grads"):
        peft_model.enable_input_require_grads()
    peft_model.config.use_cache = False
    return peft_model


def load_trainable_lora_adapter(
    base_model_id: str,
    adapter_dir: Path | str,
    *,
    strip_vision: bool = True,
    merge_for_kl_ref: bool = False,
    lora_r: int = 32,
    lora_alpha: int = 64,
) -> tuple[Any, Any]:
    """Load a base Qwen 3.5 model and attach a trainable LoRA adapter for GRPO.

    If merge_for_kl_ref is True, merge the SFT adapter into base weights and
    attach a fresh text-only LoRA adapter so disable_adapter() restores SFT.
    If adapter_dir has tokenizer files, load that tokenizer; otherwise reuse base.
    """
    import torch
    from peft import PeftModel
    from transformers import AutoTokenizer

    adapter_path = Path(adapter_dir)
    if not (adapter_path / "adapter_config.json").is_file():
        raise FileNotFoundError(f"Adapter config not found at {adapter_path}.")

    base_model, base_tokenizer = load_qwen35_model_and_tokenizer(
        base_model_id,
        torch_dtype=torch.bfloat16,
        device_map="auto",
        padding_side="left",
        strip_vision=strip_vision,
    )
    has_adapter_tok = (
        (adapter_path / "tokenizer_config.json").is_file()
        or (adapter_path / "tokenizer.json").is_file()
    )
    if has_adapter_tok:
        tokenizer = AutoTokenizer.from_pretrained(str(adapter_path), trust_remote_code=True)
        tokenizer.padding_side = "left"
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token
    else:
        tokenizer = base_tokenizer

    if merge_for_kl_ref:
        cfg_r = lora_r
        cfg_alpha = lora_alpha
        try:
            adapter_cfg = json.loads(
                (adapter_path / "adapter_config.json").read_text(encoding="utf-8")
            )
            if isinstance(adapter_cfg, dict):
                if isinstance(adapter_cfg.get("r"), int) and adapter_cfg["r"] > 0:
                    cfg_r = adapter_cfg["r"]
                if (
                    isinstance(adapter_cfg.get("lora_alpha"), int)
                    and adapter_cfg["lora_alpha"] > 0
                ):
                    cfg_alpha = adapter_cfg["lora_alpha"]
        except (OSError, json.JSONDecodeError):
            pass
        merged_base = PeftModel.from_pretrained(
            base_model,
            str(adapter_path),
            is_trainable=False,
        ).merge_and_unload()
        model = attach_text_lora(
            merged_base,
            lora_r=cfg_r,
            lora_alpha=cfg_alpha,
            target_modules="all-linear",
        )
        return model, tokenizer

    model = PeftModel.from_pretrained(base_model, str(adapter_path), is_trainable=True)
    model.gradient_checkpointing_enable(
        gradient_checkpointing_kwargs={"use_reentrant": False}
    )
    if hasattr(model, "enable_input_require_grads"):
        model.enable_input_require_grads()
    model.config.use_cache = False
    return model, tokenizer


def save_default_lora_adapter(
    model: Any,
    tokenizer: Any,
    save_dir: Path | str,
) -> Path:
    """Save only the active 'default' LoRA adapter and exclude TRL's 'ref' adapter."""
    out_dir = Path(save_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    save_sig = inspect.signature(model.save_pretrained)
    peft_cfg = getattr(model, "peft_config", None)
    if (
        "selected_adapters" in save_sig.parameters
        and isinstance(peft_cfg, dict)
        and "default" in peft_cfg
    ):
        model.save_pretrained(str(out_dir), selected_adapters=["default"])
    else:
        model.save_pretrained(str(out_dir))
    tokenizer.save_pretrained(str(out_dir))
    return out_dir


def build_eval_output_record(
    item: dict[str, Any],
    completion: str,
) -> dict[str, Any]:
    """Build one full-metadata completion record for eval/run_eval.py.

    Copy required prompt, FEN, verdict, and facts fields from item.
    Omit heavy eval_before and eval_after arrays.
    """
    record: dict[str, Any] = {}
    for key in EVAL_OUTPUT_METADATA_KEYS:
        if key in item:
            record[key] = item[key]
    record["completion"] = completion
    return record


def generate_and_save_eval_outputs(
    model: Any,
    tokenizer: Any,
    dataset_path: Path | str,
    output_path: Path | str,
    *,
    batch_size: int = 8,
    max_new_tokens: int = 300,
) -> list[dict[str, Any]]:
    """Run greedy decoding on a dev or test JSONL file and save full eval records."""
    import torch

    model.eval()
    model.config.use_cache = True
    if hasattr(model, "gradient_checkpointing_disable"):
        model.gradient_checkpointing_disable()
    tokenizer.padding_side = "left"

    with open(dataset_path, encoding="utf-8") as f:
        items = [json.loads(line) for line in f if line.strip()]

    records: list[dict[str, Any]] = []
    for start in range(0, len(items), batch_size):
        batch = items[start : start + batch_size]
        prompts = [format_qwen_chat_prompt(it["user_message"]) for it in batch]
        inputs = tokenizer(
            prompts,
            return_tensors="pt",
            padding=True,
            truncation=True,
        ).to(model.device)
        with torch.no_grad():
            outputs = model.generate(
                **inputs,
                max_new_tokens=max_new_tokens,
                do_sample=False,
                pad_token_id=tokenizer.pad_token_id,
            )
        for it, out_ids, in_ids in zip(batch, outputs, inputs["input_ids"]):
            comp = tokenizer.decode(out_ids[len(in_ids) :], skip_special_tokens=True).strip()
            records.append(build_eval_output_record(it, comp))

    out_p = Path(output_path)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    with open(out_p, "w", encoding="utf-8") as f:
        for rec in records:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    LOGGER.info("Saved %d full eval records to %s.", len(records), out_p)
    return records


def run_streaming_subprocess(
    cmd: list[str],
    *,
    check: bool = True,
) -> tuple[int, str]:
    """Run a subprocess and stream merged stdout and stderr live to notebook output.

    If check is True and exit code is non-zero, raise CalledProcessError with output.
    Return (returncode, full_output).
    """
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    collected: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        print(line, end="", flush=True)
        collected.append(line)
    rc = proc.wait()
    output_text = "".join(collected)
    if check and rc != 0:
        raise subprocess.CalledProcessError(rc, cmd, output=output_text)
    return rc, output_text


def run_eval_cli_checked(
    *,
    model_name: str,
    outputs_path: Path | str,
    testset_path: Path | str,
    reward_version: str = "v3",
    use_gemini_judge: bool = False,
) -> str:
    """Run eval.run_eval with live output streaming and strict exit checking."""
    judge_flag = "--skip-judge-if-no-key" if use_gemini_judge else "--skip-judge"
    cmd = [
        sys.executable,
        "-m",
        "eval.run_eval",
        "--model-name",
        model_name,
        "--outputs",
        str(outputs_path),
        "--testset",
        str(testset_path),
        "--reward-version",
        reward_version,
        judge_flag,
    ]
    LOGGER.info("Executing checked eval: %s", " ".join(cmd))
    _, output_text = run_streaming_subprocess(cmd, check=True)
    return output_text


def validate_trl_grpo_kwargs(
    grpo_config_cls: Any,
    *,
    per_device_train_batch_size: int,
    gradient_accumulation_steps: int,
    num_generations: int,
    loss_type: str,
    multi_objective_aggregation: str,
    reward_weights: list[float] | None = None,
) -> dict[str, Any]:
    """Validate TRL GRPOConfig parameter support and return bounded generation kwargs.

    If TRL lacks loss_type, multi_objective_aggregation, reward_weights, or
    sub-group batch support, raise RuntimeError.
    Always set steps_per_generation (or generation_batch_size) to bound one group.
    """
    sig = inspect.signature(grpo_config_cls.__init__)
    params = sig.parameters
    extra: dict[str, Any] = {}

    if loss_type != "grpo":
        if "loss_type" not in params:
            raise RuntimeError(
                f"Installed TRL lacks GRPOConfig.loss_type needed for {loss_type!r}. "
                "Upgrade to trl>=0.17.0."
            )
        extra["loss_type"] = loss_type

    if multi_objective_aggregation == "normalize_then_sum":
        if "multi_objective_aggregation" not in params:
            raise RuntimeError(
                "Installed TRL lacks GRPOConfig.multi_objective_aggregation needed for 3-stream GDPO. "
                "Upgrade to trl>=0.17.0."
            )
        extra["multi_objective_aggregation"] = multi_objective_aggregation

    if reward_weights is not None:
        if "reward_weights" not in params:
            raise RuntimeError(
                "Installed TRL lacks GRPOConfig.reward_weights. Upgrade to trl>=0.17.0."
            )
        extra["reward_weights"] = [float(w) for w in reward_weights]

    eff_batch = per_device_train_batch_size * gradient_accumulation_steps
    if eff_batch % num_generations != 0:
        raise ValueError(
            f"Effective batch ({eff_batch}) must divide evenly by num_generations ({num_generations})."
        )
    if (
        per_device_train_batch_size < num_generations
        and num_generations % per_device_train_batch_size != 0
    ):
        raise ValueError(
            f"per_device_train_batch_size ({per_device_train_batch_size}) must divide "
            f"num_generations ({num_generations}) evenly."
        )

    # Always bound generation batch to one prompt group (num_generations) to prevent L4/A100 OOM
    if "steps_per_generation" in params:
        extra["steps_per_generation"] = max(1, num_generations // per_device_train_batch_size)
    elif "generation_batch_size" in params:
        extra["generation_batch_size"] = max(per_device_train_batch_size, num_generations)
    elif per_device_train_batch_size < num_generations:
        raise RuntimeError(
            f"Installed TRL requires per_device_train_batch_size ({per_device_train_batch_size}) "
            f">= num_generations ({num_generations}). Upgrade to trl>=0.17.0."
        )

    return extra


def check_ram_and_disk_for_merge(
    *,
    required_ram_gb: float = 65.0,
    required_disk_gb: float = 65.0,
    target_dir: str | Path = "/content",
) -> dict[str, Any]:
    """Check available system RAM and free disk space before a CPU weight merge."""
    free_disk_gb = shutil.disk_usage(str(target_dir)).free / (1024**3)
    avail_ram_gb = 0.0
    meminfo = Path("/proc/meminfo")
    if meminfo.is_file():
        for line in meminfo.read_text(encoding="utf-8").splitlines():
            if line.startswith("MemAvailable:"):
                parts = line.split()
                if len(parts) >= 2:
                    avail_ram_gb = int(parts[1]) / (1024**2)
                break
    return {
        "available_ram_gb": round(avail_ram_gb, 1),
        "free_disk_gb": round(free_disk_gb, 1),
        "ram_ok": avail_ram_gb >= required_ram_gb,
        "disk_ok": free_disk_gb >= required_disk_gb,
        "ok": avail_ram_gb >= required_ram_gb and free_disk_gb >= required_disk_gb,
    }


def resolve_sft_val_path(
    train_path: Path | str,
    fallback_val_path: Path | str,
) -> Path:
    """Resolve the matching RFT validation split without aliasing train_path.

    If train_path ends with '_train.jsonl' and its sibling '_val.jsonl' exists
    with non-zero size, return the sibling path. Otherwise return fallback_val_path.
    """
    t_path = Path(train_path)
    if t_path.name.endswith("_train.jsonl"):
        val_name = t_path.name[: -len("_train.jsonl")] + "_val.jsonl"
        candidate = t_path.parent / val_name
        if (
            candidate != t_path
            and candidate.is_file()
            and candidate.stat().st_size > 0
        ):
            return candidate
    return Path(fallback_val_path)


def find_latest_valid_checkpoint(checkpoint_dir: Path | str) -> str | None:
    """Return the newest complete checkpoint-* folder that has trainer_state.json."""
    ckpt_root = Path(checkpoint_dir)
    if not ckpt_root.is_dir():
        return None
    valid: list[tuple[int, Path]] = []
    for child in ckpt_root.iterdir():
        if not child.is_dir() or not child.name.startswith("checkpoint-"):
            continue
        step_str = child.name.split("-")[-1]
        if not step_str.isdigit():
            continue
        if (child / "trainer_state.json").is_file():
            valid.append((int(step_str), child))
    if not valid:
        return None
    valid.sort(key=lambda pair: pair[0])
    return str(valid[-1][1])


def load_last_cmdp_lambda(
    drive_results_dir: Path | str,
    default_lambda: float = 1.0,
) -> float:
    """Restore the latest CMDP lambda_rule from grpo_telemetry.json on resume."""
    tel_path = Path(drive_results_dir) / "grpo_telemetry.json"
    if not tel_path.is_file():
        return float(default_lambda)
    try:
        loaded = json.loads(tel_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return float(default_lambda)
    if not isinstance(loaded, list):
        return float(default_lambda)
    for entry in reversed(loaded):
        if isinstance(entry, dict) and isinstance(entry.get("lambda_rule"), (int, float)):
            return max(0.2, min(3.0, float(entry["lambda_rule"])))
    return float(default_lambda)


def persist_grpo_telemetry(
    drive_results_dir: Path | str,
    step_summaries: list[dict[str, Any]],
    sampled_outputs: dict[int, list[dict[str, Any]]],
) -> tuple[Path, Path]:
    """Persist GRPO telemetry summaries and sampled rollouts without duplicate steps.

    If a summary carries global_step, update any matching global_step entry in place.
    Preserve sampled rollouts keyed by step string across Colab resumes.
    """
    out_dir = Path(drive_results_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    tel_path = out_dir / "grpo_telemetry.json"
    sam_path = out_dir / "grpo_sampled_rollouts.json"

    existing_tel: list[dict[str, Any]] = []
    if tel_path.is_file():
        try:
            loaded = json.loads(tel_path.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                existing_tel = loaded
        except json.JSONDecodeError:
            existing_tel = []

    step_index: dict[int, int] = {}
    for idx, item in enumerate(existing_tel):
        if isinstance(item, dict) and isinstance(item.get("global_step"), int):
            step_index[item["global_step"]] = idx

    for entry in step_summaries:
        g_step = entry.get("global_step") if isinstance(entry, dict) else None
        if isinstance(g_step, int) and g_step in step_index:
            existing_tel[step_index[g_step]] = entry
        else:
            if isinstance(g_step, int):
                step_index[g_step] = len(existing_tel)
            existing_tel.append(entry)

    tel_path.write_text(json.dumps(existing_tel, indent=2), encoding="utf-8")

    existing_sam: dict[str, Any] = {}
    if sam_path.is_file():
        try:
            loaded_s = json.loads(sam_path.read_text(encoding="utf-8"))
            if isinstance(loaded_s, dict):
                existing_sam = loaded_s
        except json.JSONDecodeError:
            existing_sam = {}
    for k, v in sampled_outputs.items():
        existing_sam[str(k)] = v
    sam_path.write_text(json.dumps(existing_sam, indent=2), encoding="utf-8")
    return tel_path, sam_path


def make_realistic_smoke_sft_records(
    prompts_path: Path | str,
    count: int = 32,
) -> list[dict[str, Any]]:
    """Build mixed short and long Fast-mode records for realistic SFT VRAM smoke tests."""
    from data.pipeline.rft_v1_1 import _build_mock_rft_candidate

    rows: list[dict[str, Any]] = []
    with open(prompts_path, encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            rows.append(json.loads(s))

    short_rows = [r for r in rows if str(r.get("detail", "short")).lower() != "long"]
    long_rows = [r for r in rows if str(r.get("detail", "short")).lower() == "long"]

    half = max(1, count // 2)
    selected = long_rows[:half] + short_rows[: max(0, count - half)]
    if len(selected) < count:
        selected = rows[:count]

    smoke_records: list[dict[str, Any]] = []
    for idx, item in enumerate(selected):
        raw_cand = _build_mock_rft_candidate(item, idx)
        expl = raw_cand.split("</think>", 1)[-1].strip()
        rec = dict(item)
        rec["explanation"] = expl
        rec["comment"] = expl
        rec["assistant_response"] = raw_cand
        rec["thinking_mode"] = "off"
        smoke_records.append(rec)
    return smoke_records
