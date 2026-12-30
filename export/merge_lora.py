"""LoRA adapter merge and text causal language model export module.

This module loads base causal language models and merges trained LoRA adapters.
It removes vision tower weights if present to minimize download size.
It saves merged model weights in safetensors format with tokenizer files.
"""

from __future__ import annotations

import argparse
import inspect
import json
import logging
import sys
from pathlib import Path
from typing import Any

LOGGER = logging.getLogger(__name__)

DEFAULT_BASE_MODEL = "Qwen/Qwen3.5-2B"
DEFAULT_ADAPTER_DIR = Path("/content/drive/MyDrive/second/checkpoints/grpo_v2_b2/final_adapter")
DEFAULT_OUTPUT_DIR = Path("export/merged_safetensors")

VISION_PREFIXES: tuple[str, ...] = (
    "visual.",
    "vision_tower.",
    "mm_projector.",
    "transformer.visual.",
    "model.visual.",
)


def apply_torchao_workaround() -> None:
    """Disable torchao and torchaudio detection to avoid Google Colab binary conflicts."""
    # Block broken torchaudio C++ extensions from attempting to load libc10_cuda.so
    sys.modules["torchaudio"] = None  # type: ignore[assignment]

    try:
        import transformers.utils.import_utils

        transformers.utils.import_utils.is_torchaudio_available = lambda: False
    except Exception:
        pass

    try:
        import peft.import_utils

        peft.import_utils.is_torchao_available = lambda: False
        LOGGER.info("Applied torchao/torchaudio workaround.")
    except (ImportError, AttributeError):
        pass


def _resolve_causal_architecture(
    config_dict_or_obj: dict[str, Any] | Any,
    model: Any = None,
) -> list[str]:
    """Resolve the causal LM architecture name without clobbering Qwen3.5."""
    if isinstance(config_dict_or_obj, dict):
        raw_arch = config_dict_or_obj.get("architectures")
        model_type = str(config_dict_or_obj.get("model_type") or "").lower()
    else:
        raw_arch = getattr(config_dict_or_obj, "architectures", None)
        model_type = str(getattr(config_dict_or_obj, "model_type", "") or "").lower()

    current_arch = [a for a in raw_arch if isinstance(a, str)] if isinstance(raw_arch, list) else []
    model_cls_name = type(model).__name__ if model is not None else ""

    is_qwen35 = (
        any(a.startswith("Qwen3_5") for a in current_arch)
        or model_type.startswith("qwen3_5")
        or model_cls_name.startswith("Qwen3_5")
    )
    if is_qwen35:
        is_moe = (
            any("Moe" in a for a in current_arch)
            or "moe" in model_type
            or "Moe" in model_cls_name
        )
        return ["Qwen3_5MoeForCausalLM" if is_moe else "Qwen3_5ForCausalLM"]

    if current_arch and not any("ConditionalGeneration" in a for a in current_arch):
        return current_arch

    return ["Qwen2ForCausalLM"]


def _resolve_dtype_kwarg(_transformers_mod: Any, model_cls: Any) -> str:
    """Use `dtype` when supported by newer transformers, else `torch_dtype`."""
    try:
        params = inspect.signature(model_cls.from_pretrained).parameters
        if "dtype" in params and "torch_dtype" not in params:
            return "dtype"
    except (TypeError, ValueError):
        pass
    return "torch_dtype"


def strip_vision_parameters(
    state_dict: dict[str, Any],
    config_dict: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], int]:
    """Remove vision tower weights and configuration entries from model dictionary.

    Find all state dictionary keys starting with vision prefixes.
    Remove those keys from the state dictionary.
    Update configuration dictionary to ensure text causal LM architecture.
    Return updated state dictionary and count of removed parameters.
    """
    keys_to_remove = [
        key
        for key in state_dict
        if any(key.startswith(prefix) for prefix in VISION_PREFIXES)
    ]
    for key in keys_to_remove:
        del state_dict[key]

    if config_dict is not None:
        if "visual" in config_dict:
            del config_dict["visual"]
        if "vision_config" in config_dict:
            del config_dict["vision_config"]
        if "mtp_num_hidden_layers" in config_dict:
            config_dict["mtp_num_hidden_layers"] = 0
        if isinstance(config_dict.get("text_config"), dict) and "mtp_num_hidden_layers" in config_dict["text_config"]:
            config_dict["text_config"]["mtp_num_hidden_layers"] = 0
        config_dict["architectures"] = _resolve_causal_architecture(config_dict)

    LOGGER.info("Stripped %d vision parameters from state dictionary.", len(keys_to_remove))
    return state_dict, len(keys_to_remove)


def stop_after_answer(model: Any, tokenizer: Any) -> None:
    """Let the model stop at the end of its answer. The base model only stops at the end of a document."""
    config = getattr(model, "generation_config", None)
    stop_ids = tokenizer.convert_tokens_to_ids(["<|im_end|>", "<|endoftext|>"])
    if config is not None and all(isinstance(i, int) for i in stop_ids):
        config.eos_token_id = stop_ids


def merge_and_export_lora(
    base_model_path: str = DEFAULT_BASE_MODEL,
    adapter_dir: Path | str = DEFAULT_ADAPTER_DIR,
    output_dir: Path | str = DEFAULT_OUTPUT_DIR,
    strip_vision: bool = True,
    torch_dtype: str = "bfloat16",
    device_map: str = "cpu",
    dry_run: bool = False,
    revision: str | None = None,
) -> Path:
    """Load base model, merge LoRA adapter, strip vision layers, and save safetensors.

    Load the base transformer model in bfloat16.
    Load the PEFT LoRA adapter and merge with base weights.
    Remove vision layers if strip_vision is True.
    Save model weights in safetensors format and save tokenizer assets.
    Return the destination output path.
    """
    adapter_path = Path(adapter_dir)
    out_path = Path(output_dir)
    out_path.mkdir(parents=True, exist_ok=True)

    LOGGER.info("Preparing to merge base model '%s' with adapter '%s'...", base_model_path, adapter_path)

    if dry_run:
        LOGGER.info("Dry-run mode active. Simulating merge and export...")
        dummy_manifest = {
            "base_model": base_model_path,
            "adapter_dir": str(adapter_path),
            "output_dir": str(out_path),
            "torch_dtype": torch_dtype,
            "strip_vision": strip_vision,
            "status": "simulated",
        }
        manifest_path = out_path / "export_manifest.json"
        manifest_path.write_text(json.dumps(dummy_manifest, indent=2), encoding="utf-8")
        return out_path

    # Apply Colab workaround before importing torch/peft
    apply_torchao_workaround()

    try:
        import torch
        import transformers
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer
    except ImportError as exc:
        raise RuntimeError(
            "Missing PyTorch, Transformers, or PEFT packages. "
            "Install required packages or run this script in the Colab GPU environment."
        ) from exc

    dtype_map = {
        "bfloat16": torch.bfloat16,
        "float16": torch.float16,
        "float32": torch.float32,
    }
    resolved_dtype = dtype_map.get(torch_dtype, torch.bfloat16)

    LOGGER.info("Loading tokenizer from '%s'...", base_model_path)
    tokenizer = AutoTokenizer.from_pretrained(base_model_path, trust_remote_code=True, revision=revision)

    causal_dtype_key = _resolve_dtype_kwarg(transformers, AutoModelForCausalLM)
    try:
        base_model = AutoModelForCausalLM.from_pretrained(
            base_model_path,
            **{causal_dtype_key: resolved_dtype},
            device_map=device_map,
            trust_remote_code=True,
            revision=revision,
        )
    except ModuleNotFoundError as exc:
        if "qwen3_5" in str(exc).lower():
            raise RuntimeError(
                f"Failed to load '{base_model_path}' because the installed transformers package lacks Qwen3.5 architecture support ({exc}).\n"
                "Please run: !pip install --upgrade git+https://github.com/huggingface/transformers.git\n"
                "and restart your Colab runtime session."
            ) from exc
        raise
    except Exception as exc:
        LOGGER.warning("AutoModelForCausalLM failed (%s); attempting VLM loader fallback...", exc)
        vlm_cls = getattr(transformers, "AutoModelForConditionalGeneration", None) or getattr(
            transformers, "AutoModelForImageTextToText", None
        )
        if vlm_cls is None:
            raise exc
        vlm_dtype_key = _resolve_dtype_kwarg(transformers, vlm_cls)
        base_model = vlm_cls.from_pretrained(
            base_model_path,
            **{vlm_dtype_key: resolved_dtype},
            device_map=device_map,
            trust_remote_code=True,
            revision=revision,
        )

    if strip_vision:
        _strip_vision_submodules(base_model)

    LOGGER.info("Loading LoRA adapter from '%s'...", adapter_path)
    peft_model = PeftModel.from_pretrained(
        base_model,
        str(adapter_path),
        is_trainable=False,
    )

    LOGGER.info("Merging LoRA weights with base model...")
    merged_model = peft_model.merge_and_unload()
    merged_model.eval()
    stop_after_answer(merged_model, tokenizer)

    resolved_arch = (
        _resolve_causal_architecture(merged_model.config, merged_model)
        if hasattr(merged_model, "config")
        else ["Qwen2ForCausalLM"]
    )

    removed_count = 0
    if strip_vision:
        # 1. Delete visual submodules from PyTorch model hierarchy safely
        _strip_vision_submodules(merged_model)

        # 2. Extract state dict, clean any remaining vision keys, and remap language_model.* -> model.*
        raw_state = merged_model.state_dict()
        clean_state, removed_count = strip_vision_parameters(
            raw_state,
            config_dict=merged_model.config.to_dict() if hasattr(merged_model, "config") else {},
        )
        remapped_state: dict[str, Any] = {}
        remapped_count = 0
        for k, v in clean_state.items():
            if k.startswith("model.language_model."):
                remapped_state["model." + k[len("model.language_model."):]] = v
                remapped_count += 1
            elif k.startswith("language_model."):
                remapped_state["model." + k[len("language_model."):]] = v
                remapped_count += 1
            else:
                remapped_state[k] = v
        clean_state = remapped_state
        LOGGER.info(
            "strip_vision_parameters verified %d non-text parameters removed (%d language_model keys remapped).",
            removed_count,
            remapped_count,
        )

        if hasattr(merged_model, "config"):
            merged_model.config.architectures = resolved_arch
            for vision_attr in ("visual", "vision_config", "vision_tower", "mm_projector"):
                if hasattr(merged_model.config, vision_attr):
                    delattr(merged_model.config, vision_attr)
            model_type_str = str(getattr(merged_model.config, "model_type", "") or "").lower()
            if hasattr(merged_model.config, "mtp_num_hidden_layers") or model_type_str.startswith("qwen3_5"):
                merged_model.config.mtp_num_hidden_layers = 0
            if hasattr(merged_model.config, "text_config") and (
                hasattr(merged_model.config.text_config, "mtp_num_hidden_layers")
                or model_type_str.startswith("qwen3_5")
            ):
                merged_model.config.text_config.mtp_num_hidden_layers = 0

        # 3. If any vision parameters were stripped or keys remapped, save clean state directly
        if removed_count > 0 or remapped_count > 0:
            import safetensors.torch

            LOGGER.info("Saving stripped safetensors directly to guarantee zero vision overhead...")
            safetensors.torch.save_file(
                _detach_shared_tensors(clean_state),
                out_path / "model.safetensors",
            )
            merged_model.config.save_pretrained(str(out_path))
            tokenizer.save_pretrained(str(out_path))
            if hasattr(merged_model, "generation_config") and merged_model.generation_config is not None:
                merged_model.generation_config.save_pretrained(str(out_path))

            _sanitize_saved_config(out_path / "config.json", resolved_arch)

            manifest = {
                "base_model": base_model_path,
                "adapter_dir": str(adapter_path),
                "output_dir": str(out_path),
                "torch_dtype": torch_dtype,
                "strip_vision": strip_vision,
                "removed_vision_parameters": removed_count,
                "architectures": resolved_arch,
                "status": "completed",
            }
            manifest_path = out_path / "export_manifest.json"
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            return out_path

    LOGGER.info("Saving merged model to '%s' in safetensors format...", out_path)
    merged_model.save_pretrained(
        str(out_path),
        safe_serialization=True,
        max_shard_size="5GB",
    )
    tokenizer.save_pretrained(str(out_path))
    if strip_vision:
        _sanitize_saved_config(out_path / "config.json", resolved_arch)

    manifest = {
        "base_model": base_model_path,
        "adapter_dir": str(adapter_path),
        "output_dir": str(out_path),
        "torch_dtype": torch_dtype,
        "strip_vision": strip_vision,
        "architectures": resolved_arch,
        "status": "completed",
    }
    manifest_path = out_path / "export_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    LOGGER.info("Merge completed successfully. Artifacts saved to %s", out_path)
    return out_path


def _strip_vision_submodules(model: Any) -> int:
    """Safely remove vision submodules via _modules without failing on @property."""
    removed = 0
    for mod in (getattr(model, "model", None), model):
        if mod is None:
            continue
        modules_dict = getattr(mod, "_modules", None)
        for attr_name in ("visual", "vision_tower", "mm_projector"):
            if isinstance(modules_dict, dict) and attr_name in modules_dict:
                LOGGER.info("Deleting '%s' submodule from _modules...", attr_name)
                del modules_dict[attr_name]
                removed += 1
            elif hasattr(mod, attr_name) and not isinstance(
                getattr(type(mod), attr_name, None), property
            ):
                try:
                    delattr(mod, attr_name)
                    removed += 1
                except AttributeError:
                    pass
    return removed


def _detach_shared_tensors(state_dict: dict[str, Any]) -> dict[str, Any]:
    """Clone tensors that share storage (e.g. tied embeddings) so safetensors can save them."""
    seen_ptrs: set[tuple[int, int, str, str]] = set()
    detached: dict[str, Any] = {}
    for key, tensor in state_dict.items():
        if hasattr(tensor, "data_ptr"):
            sig = (int(tensor.data_ptr()), int(tensor.numel()), str(tensor.dtype), str(tensor.device))
            if sig in seen_ptrs:
                tensor = tensor.clone()
            else:
                seen_ptrs.add(sig)
            if not tensor.is_contiguous():
                tensor = tensor.contiguous()
        detached[key] = tensor
    return detached


def _sanitize_saved_config(config_path: Path, resolved_arch: list[str]) -> None:
    """Ensure saved config.json keeps the causal LM architecture and disables missing MTP layers."""
    if not config_path.is_file():
        return
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    if isinstance(cfg.get("text_config"), dict):
        text_cfg = dict(cfg["text_config"])
        for meta_key in (
            "transformers_version",
            "eos_token_id",
            "bos_token_id",
            "pad_token_id",
            "tie_word_embeddings",
            "dtype",
            "torch_dtype",
        ):
            if meta_key in cfg and meta_key not in text_cfg:
                text_cfg[meta_key] = cfg[meta_key]
        cfg = text_cfg
    cfg["architectures"] = resolved_arch
    for vision_key in (
        "visual",
        "vision_config",
        "vision_tower",
        "mm_projector",
        "image_token_id",
        "video_token_id",
        "vision_start_token_id",
        "vision_end_token_id",
    ):
        cfg.pop(vision_key, None)
    model_type = str(cfg.get("model_type") or "").lower()
    if model_type == "qwen3_5":
        cfg["model_type"] = "qwen3_5_text"
        model_type = "qwen3_5_text"
    if "mtp_num_hidden_layers" in cfg or model_type.startswith("qwen3_5"):
        cfg["mtp_num_hidden_layers"] = 0
    config_path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    """CLI entry point for merging LoRA adapter with base model."""
    parser = argparse.ArgumentParser(
        description="Merge LoRA adapter into base model and export safetensors."
    )
    parser.add_argument(
        "--base-model",
        type=str,
        default=DEFAULT_BASE_MODEL,
        help="Hugging Face model ID or path to base causal language model",
    )
    parser.add_argument(
        "--adapter-dir",
        type=str,
        default=str(DEFAULT_ADAPTER_DIR),
        help="Path to trained LoRA adapter directory",
    )
    parser.add_argument(
        "--output-dir",
        type=str,
        default=str(DEFAULT_OUTPUT_DIR),
        help="Output directory for merged safetensors model",
    )
    parser.add_argument(
        "--strip-vision",
        action="store_true",
        default=True,
        help="Strip visual encoder and multi-modal layers",
    )
    parser.add_argument(
        "--torch-dtype",
        type=str,
        choices=["bfloat16", "float16", "float32"],
        default="bfloat16",
        help="PyTorch tensor datatype",
    )
    parser.add_argument(
        "--device-map",
        type=str,
        default="cpu",
        help="Device mapping (e.g., 'cpu', 'auto', 'cuda:0')",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Simulate execution without loading large model weights",
    )
    parser.add_argument("--revision", help="Exact version of the base model on Hugging Face")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

    merge_and_export_lora(
        base_model_path=args.base_model,
        adapter_dir=args.adapter_dir,
        output_dir=args.output_dir,
        strip_vision=args.strip_vision,
        torch_dtype=args.torch_dtype,
        device_map=args.device_map,
        dry_run=args.dry_run,
        revision=args.revision,
    )


if __name__ == "__main__":
    main()
