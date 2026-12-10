"""Unit tests for v1.1 dataset building, SFT mixing, RFT resume, and Phase 12 configs.

Verify zero-contamination exclusions and RFT/RL game disjointness.
Verify near-duplicate SFT mixing, resilient RFT resume, and five v1.1 YAML configs.
Verify Python syntax across all four Phase 12 Colab notebooks.
All docstrings follow ASD-STE100 Simplified Technical English.
"""

from __future__ import annotations

import ast
import json
import random
import sys
import types
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from data.pipeline.build_v1_1_datasets import (
    DEFAULT_EXCLUSION_FILES,
    EVAL_ONLY_EXCLUSION_FILES,
    build_all_v1_1_datasets,
    has_v1_1_positional_fact,
    load_v1_1_exclusion_sets,
    verify_zero_contamination,
)
from data.pipeline.build_v1_1_sft_mix import _split_game_disjoint_val, build_v1_1_sft_mix
from data.pipeline.rft_v1_1 import (
    RFT_SYSTEM_PROMPT,
    _resolve_vllm_engine_kwargs,
    evaluate_rft_candidate,
    filter_rft_dataset,
    format_rft_prompt_text,
    generate_rft_candidates,
)
from data.pipeline.splits import normalize_fen
from rewards.checks import check_format
from training.build_colab_bundle import DEFAULT_PHASE12_OUTPUT_ZIP, collect_bundle_files
from training.grpo_data import load_grpo_config
from training.sft_data import load_sft_config
from training.sft_v2_data import load_sft_v2_config, load_sft_v2_records


def _make_eval_record(
    rec_id: str,
    game_id: str,
    fen: str,
    move_uci: str = "e2e4",
    comment: str = "Pushing e4 claims central space and prepares piece development.",
) -> dict[str, Any]:
    """Create a minimal analyzed chess record for dataset builder unit tests."""
    return {
        "id": rec_id,
        "game_id": game_id,
        "task": "explain_move",
        "level": "club",
        "detail": "short",
        "fen": fen,
        "move_uci": move_uci,
        "comment": comment,
        "eval_before": {
            "fen": fen,
            "pvs": [{"score": {"type": "cp", "value": 25}, "moves": [move_uci, "e7e5"]}],
        },
        "eval_after": {
            "fen": fen,
            "pvs": [{"score": {"type": "cp", "value": 25}, "moves": ["e7e5"]}],
        },
    }


def test_build_all_v1_1_datasets_enforces_zero_contamination_and_strict_exclusions(
    tmp_path: Path,
) -> None:
    """Exclude overlapping games and FENs, enforce RFT/RL disjointness, and reject missing files."""
    eval_dir = tmp_path / "eval"
    proc_dir = tmp_path / "data" / "processed"
    eval_dir.mkdir(parents=True)
    proc_dir.mkdir(parents=True)

    fen_excl = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    fen_val = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    fen_rft = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
    fen_rl = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2"
    fen_hum = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"

    (eval_dir / "devset-1.1.jsonl").write_text(
        json.dumps({"id": "dev_1", "game_id": "game_excl", "fen": fen_excl}) + "\n",
        encoding="utf-8",
    )
    (proc_dir / "sft_val.jsonl").write_text(
        json.dumps(_make_eval_record("val_1", "game_val", fen_val, move_uci="e7e5")) + "\n",
        encoding="utf-8",
    )
    (proc_dir / "teacher_prompts.jsonl").write_text(
        "\n".join([
            json.dumps(_make_eval_record("t_bad", "game_excl", fen_excl, move_uci="e2e4")),
            json.dumps(_make_eval_record("t_ok", "game_rft_1", fen_rft, move_uci="g1f3")),
        ]) + "\n",
        encoding="utf-8",
    )
    (proc_dir / "rl_prompts.jsonl").write_text(
        "\n".join([
            json.dumps(_make_eval_record("rl_shared_game", "game_rft_1", fen_rl, move_uci="b8c6")),
            json.dumps(_make_eval_record("rl_fresh", "game_rl_1", fen_rl, move_uci="b8c6")),
        ]) + "\n",
        encoding="utf-8",
    )
    (proc_dir / "sft_train.jsonl").write_text(
        "\n".join([
            json.dumps(_make_eval_record("h_bad", "game_excl", fen_excl, move_uci="e2e4")),
            json.dumps(_make_eval_record("h_rft_overlap", "game_h_dup", fen_rft, move_uci="g1f3")),
            json.dumps(_make_eval_record("h_ok", "game_hum_1", fen_hum, move_uci="f1b5")),
        ]) + "\n",
        encoding="utf-8",
    )

    summary = build_all_v1_1_datasets(
        root=tmp_path,
        output_dir=proc_dir,
        rft_target=1,
        rl_target=5,
        exclusion_files=("eval/devset-1.1.jsonl", "data/processed/sft_val.jsonl"),
        eval_exclusion_files=("eval/devset-1.1.jsonl",),
    )
    assert summary["zero_contamination_verified"] is True
    assert summary["rft_rl_shared_game_ids"] == 0
    assert summary["rft_prompts_v1_1"]["count"] == 1
    assert summary["rl_prompts_v1_1"]["count"] == 1
    assert summary["sft_human_v1_1_train"]["count"] == 1
    assert summary["sft_v1_1_val"]["count"] == 1

    # Missing exclusion file raises FileNotFoundError in strict mode
    with pytest.raises(FileNotFoundError):
        load_v1_1_exclusion_sets(
            exclusion_files=("eval/does_not_exist.jsonl",),
            root=tmp_path,
            strict=True,
        )

    # Explicit contamination checks fail on both game_id and FEN-only overlap
    excl_g, excl_f = load_v1_1_exclusion_sets(
        exclusion_files=("eval/devset-1.1.jsonl",),
        root=tmp_path,
        strict=True,
    )
    with pytest.raises(ValueError, match="game_id"):
        verify_zero_contamination([{"game_id": "game_excl", "fen": fen_rft}], excl_g, excl_f, "test")
    with pytest.raises(ValueError, match="FEN"):
        verify_zero_contamination([{"game_id": "clean_game", "fen": fen_excl}], excl_g, excl_f, "test")


def test_real_generated_v1_1_datasets_have_zero_contamination() -> None:
    """Audit the real generated data/processed/*_v1_1.jsonl files on disk."""
    if not Path("data/processed/sft_val.jsonl").is_file() or not Path("data/processed/rft_prompts_v1_1.jsonl").is_file():
        pytest.skip("Local gitignored data/processed/ files not present in clean checkout")
    excl_games, excl_fens = load_v1_1_exclusion_sets(
        exclusion_files=DEFAULT_EXCLUSION_FILES,
        strict=True,
    )
    eval_games, eval_fens = load_v1_1_exclusion_sets(
        exclusion_files=EVAL_ONLY_EXCLUSION_FILES,
        strict=True,
    )

    def _load(rel: str) -> list[dict[str, Any]]:
        return [
            json.loads(line)
            for line in Path(rel).read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

    rft_rows = _load("data/processed/rft_prompts_v1_1.jsonl")
    rl_rows = _load("data/processed/rl_prompts_v1_1.jsonl")
    val_rows = _load("data/processed/sft_v1_1_val.jsonl")
    hum_rows = _load("data/processed/sft_human_v1_1_train.jsonl")

    assert len(rft_rows) == 8000
    assert len(rl_rows) >= 4000
    assert len(val_rows) == 137
    assert len(hum_rows) >= 2000

    verify_zero_contamination(rft_rows, excl_games, excl_fens, "real_rft_prompts_v1_1")
    verify_zero_contamination(rl_rows, excl_games, excl_fens, "real_rl_prompts_v1_1")
    verify_zero_contamination(hum_rows, excl_games, excl_fens, "real_sft_human_v1_1")
    verify_zero_contamination(val_rows, eval_games, eval_fens, "real_sft_v1_1_val")

    rft_games = {str(r.get("game_id") or "") for r in rft_rows if r.get("game_id")}
    rl_games = {str(r.get("game_id") or "") for r in rl_rows if r.get("game_id")}
    hum_games = {str(r.get("game_id") or "") for r in hum_rows if r.get("game_id")}
    rft_fens = {normalize_fen(str(r.get("fen") or "")) for r in rft_rows if r.get("fen")}
    rl_fens = {normalize_fen(str(r.get("fen") or "")) for r in rl_rows if r.get("fen")}
    hum_fens = {normalize_fen(str(r.get("fen") or "")) for r in hum_rows if r.get("fen")}
    assert len(rft_games & rl_games) == 0
    assert len(rft_games & hum_games) == 0
    assert len(rl_games & hum_games) == 0
    assert len(rft_fens & hum_fens) == 0
    assert len(rl_fens & hum_fens) == 0
    assert all(r.get("concept_tier") for r in rl_rows)
    assert all(r.get("id") and r.get("assistant_response") for r in val_rows)
    assert all(r.get("id") for r in hum_rows)


def test_rft_resume_recovers_truncated_line_and_skips_model_load_when_done(
    tmp_path: Path,
) -> None:
    """Recover a truncated JSONL line on resume and exit early with zero remaining prompts."""
    assert has_v1_1_positional_fact(["Best move e4 keeps central space and tension."]) is True
    assert has_v1_1_positional_fact(["Material: equal.", "Phase: opening."]) is False

    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    prompts_p = tmp_path / "p.jsonl"
    out_p = tmp_path / "out.jsonl"
    rows = [
        {"id": "p1", "task": "explain_move", "level": "club", "detail": "short", "fen": fen, "move_uci": "e2e4", "facts": ["Phase: opening."], "user_message": "u1"},
        {"id": "p2", "task": "explain_move", "level": "club", "detail": "short", "fen": fen, "move_uci": "d2d4", "facts": ["Phase: opening."], "user_message": "u2"},
    ]
    prompts_p.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    s1 = generate_rft_candidates(
        prompts_p,
        out_p,
        num_samples=2,
        mock=True,
        limit=1,
        model_label="Second-1.1-27B",
    )
    assert s1["prompts_processed"] == 1
    assert s1["model"] == "Second-1.1-27B"

    # Append a corrupted truncated trailing line simulating a Colab disconnect
    with open(out_p, "a", encoding="utf-8") as f:
        f.write('{"id": "p2", "candidates": ["truncated...')

    s2 = generate_rft_candidates(
        prompts_p,
        out_p,
        num_samples=2,
        mock=True,
        resume=True,
        model_label="Second-1.1-27B",
    )
    assert s2["dropped_corrupt_lines"] == 1
    assert s2["prompts_processed"] == 2
    assert s2["prompts_generated_this_run"] == 1

    # When all prompts are done, resume with backend="vllm" exits early without importing vllm
    s3 = generate_rft_candidates(
        prompts_p,
        out_p,
        num_samples=2,
        backend="vllm",
        mock=False,
        resume=True,
        model_label="Second-1.1-27B",
    )
    assert s3["prompts_generated_this_run"] == 0
    assert s3["load_elapsed_s"] == 0.0
    out_lines = [json.loads(line) for line in out_p.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert [r["id"] for r in out_lines] == ["p1", "p2"]
    assert all(r["model"] == "Second-1.1-27B" for r in out_lines)

    # Resume when file ends with valid JSON but NO trailing newline must not merge JSON objects
    out_no_nl = tmp_path / "no_nl.jsonl"
    out_no_nl.write_text(json.dumps({"id": "p1", "candidates": ["ok"]}), encoding="utf-8")
    s4 = generate_rft_candidates(prompts_p, out_no_nl, num_samples=1, mock=True, resume=True)
    assert s4["prompts_processed"] == 2
    parsed_no_nl = [json.loads(l) for l in out_no_nl.read_text(encoding="utf-8").splitlines() if l.strip()]
    assert [r["id"] for r in parsed_no_nl] == ["p1", "p2"]


def test_vllm_kwargs_forwarding_for_lora_and_multimodal(tmp_path: Path) -> None:
    """Validate vLLM EngineArgs flags for multimodal vs text-only models, LoRA, and think leaks."""
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    prompts_p = tmp_path / "vllm_p.jsonl"
    out_p = tmp_path / "vllm_out.jsonl"
    prompts_p.write_text(
        json.dumps({"id": "v1", "fen": fen, "user_message": "FEN: " + fen}) + "\n",
        encoding="utf-8",
    )

    captured_llm_kwargs: dict[str, Any] = {}
    captured_sampling: dict[str, Any] = {}
    captured_gen_kwargs: dict[str, Any] = {}

    @dataclass
    class _FakeEngineArgs:
        model: str = ""
        language_model_only: bool = False
        limit_mm_per_prompt: dict[str, int] | None = None
        enable_lora: bool = False
        max_lora_rank: int = 16
        max_loras: int = 1
        max_num_seqs: int = 256
        max_num_batched_tokens: int = 8192
        quantization: str | None = None
        load_format: str = "auto"
        enforce_eager: bool = False
        qlora_adapter_name_or_path: str | None = None

    class _FakeLLM:
        def __init__(self, model: str, **kwargs: Any) -> None:
            captured_llm_kwargs["model"] = model
            captured_llm_kwargs.update(kwargs)

        def generate(self, prompts: list[str], sampling_params: Any, **kwargs: Any) -> list[Any]:
            captured_gen_kwargs.update(kwargs)
            return [
                types.SimpleNamespace(outputs=[types.SimpleNamespace(text="Pushing e4 claims center.")])
                for _ in prompts
            ]

    class _FakeSamplingParams:
        def __init__(self, **kwargs: Any) -> None:
            captured_sampling.update(kwargs)

    class _FakeLoRARequest:
        def __init__(self, name: str, lora_int_id: int, lora_path: str) -> None:
            self.name = name
            self.lora_int_id = lora_int_id
            self.lora_path = lora_path

    fake_vllm = types.ModuleType("vllm")
    fake_vllm.LLM = _FakeLLM
    fake_vllm.SamplingParams = _FakeSamplingParams
    fake_vllm_engine = types.ModuleType("vllm.engine")
    fake_vllm_arg_utils = types.ModuleType("vllm.engine.arg_utils")
    fake_vllm_arg_utils.EngineArgs = _FakeEngineArgs
    fake_vllm_lora = types.ModuleType("vllm.lora")
    fake_vllm_lora_req = types.ModuleType("vllm.lora.request")
    fake_vllm_lora_req.LoRARequest = _FakeLoRARequest
    fake_transformers = types.ModuleType("transformers")
    fake_transformers.AutoTokenizer = types.SimpleNamespace(
        from_pretrained=lambda *a, **kw: types.SimpleNamespace()
    )
    fake_transformers.AutoConfig = types.SimpleNamespace(
        from_pretrained=lambda *a, **kw: types.SimpleNamespace(
            vision_config={"hidden_size": 1152}, model_type="qwen3_5"
        )
    )

    stats_json = tmp_path / "vllm_stats.json"
    with patch.dict(
        sys.modules,
        {
            "vllm": fake_vllm,
            "vllm.engine": fake_vllm_engine,
            "vllm.engine.arg_utils": fake_vllm_arg_utils,
            "vllm.lora": fake_vllm_lora,
            "vllm.lora.request": fake_vllm_lora_req,
            "transformers": fake_transformers,
        },
    ):
        stats = generate_rft_candidates(
            prompts_p,
            out_p,
            model_name="Qwen/Qwen3.5-27B",
            model_label="Second-1.1-27B",
            lora_path="/content/fake_adapter",
            prompt_style="trained",
            num_samples=2,
            backend="vllm",
            mock=False,
            seed=123,
            stats_json_path=stats_json,
        )

        # Pure-text model must receive NEITHER language_model_only NOR limit_mm_per_prompt
        fake_transformers.AutoConfig = types.SimpleNamespace(
            from_pretrained=lambda *a, **kw: types.SimpleNamespace(
                vision_config=None, model_type="qwen3_text"
            )
        )
        text_only_kwargs = _resolve_vllm_engine_kwargs(
            "Qwen/Qwen3.5-27B",
            dtype="bfloat16",
            gpu_memory_utilization=0.9,
            max_model_len=1536,
            lora_path=None,
            llm_cls=_FakeLLM,
        )
        awq_4bit_kwargs = _resolve_vllm_engine_kwargs(
            "cyankiwi/Qwen3.5-27B-AWQ-4bit",
            dtype="bfloat16",
            gpu_memory_utilization=0.90,
            max_model_len=1536,
            lora_path="/content/fake_adapter",
            llm_cls=_FakeLLM,
            load_in_4bit=True,
        )

    assert stats["model"] == "Second-1.1-27B"
    assert captured_llm_kwargs["language_model_only"] is True
    assert "limit_mm_per_prompt" not in captured_llm_kwargs
    assert captured_llm_kwargs["enable_lora"] is True
    assert captured_llm_kwargs["max_lora_rank"] == 64
    assert captured_sampling["stop"] == ["<|im_end|>", "<|endoftext|>"]
    assert captured_sampling["seed"] == 123
    assert captured_gen_kwargs["lora_request"].lora_path == "/content/fake_adapter"
    assert json.loads(stats_json.read_text(encoding="utf-8"))["model"] == "Second-1.1-27B"
    assert "language_model_only" not in text_only_kwargs
    assert "limit_mm_per_prompt" not in text_only_kwargs
    assert awq_4bit_kwargs["enforce_eager"] is True
    assert "quantization" not in awq_4bit_kwargs
    assert awq_4bit_kwargs["enable_lora"] is True
    assert awq_4bit_kwargs["max_lora_rank"] == 32
    assert awq_4bit_kwargs["max_num_seqs"] == 32
    assert awq_4bit_kwargs["max_num_batched_tokens"] == 2048
    assert awq_4bit_kwargs["max_loras"] == 1

    # Legacy Qwen tokenizer raising TypeError on enable_thinking still gets Fast-mode empty think block
    class _LegacyQwenTok:
        def apply_chat_template(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
            if "enable_thinking" in kwargs:
                raise TypeError("unexpected keyword argument 'enable_thinking'")
            return "<|im_start|>assistant\n"

    legacy_rendered = format_rft_prompt_text(_LegacyQwenTok(), "FEN: x", prompt_style="rft")
    assert legacy_rendered.endswith("<think>\n\n</think>\n\n")

    # Verify RFT_SYSTEM_PROMPT encodes key Reward v3 gates and unclosed <think> fails format check
    assert "Never use Markdown" in RFT_SYSTEM_PROMPT
    assert "Best move SAN" in RFT_SYSTEM_PROMPT
    assert "beginner" in RFT_SYSTEM_PROMPT
    assert check_format("<think>Still thinking about e4 and d4 without closing tag").passed is False
    unclosed_ev = evaluate_rft_candidate(
        {
            "fen": fen,
            "task": "explain_move",
            "level": "club",
            "detail": "short",
            "move_uci": "e2e4",
            "verdict": "Good",
            "facts": ["Phase: opening."],
            "user_message": "Move played: e4.\nVerdict: Good.\nBest move: e4.\nFacts:\n- Phase: opening.",
        },
        "<think>Thinking about e4 without closing tag and never finishing.",
    )
    assert unclosed_ev["passed"] is False
    assert "hard_format" in unclosed_ev["failed_gates"]

    # Verify filter_rft_dataset records think_leak_count for leaked scratchpad tags
    leak_in = tmp_path / "leak_cands.jsonl"
    leak_out = tmp_path / "leak_filt.jsonl"
    leak_in.write_text(
        json.dumps({
            "id": "lk1",
            "fen": fen,
            "task": "explain_move",
            "level": "club",
            "detail": "short",
            "move_uci": "e2e4",
            "verdict": "Good",
            "facts": ["Phase: opening."],
            "user_message": "Move played: e4.\nVerdict: Good.\nBest move: e4.\nFacts:\n- Phase: opening.",
            "candidates": ["<think>Scratchpad.</think> Playing e4 claims center."],
        }) + "\n",
        encoding="utf-8",
    )
    leak_stats = filter_rft_dataset(leak_in, leak_out, model_name="Qwen/Qwen3.5-27B")
    assert leak_stats["think_leak_count"] == 1

    # Verify batched 4-bit transformers fallback groups num_samples per prompt cleanly
    hf_in = tmp_path / "hf_3.jsonl"
    hf_out = tmp_path / "hf_out.jsonl"
    hf_in.write_text(
        "\n".join(
            json.dumps({"id": f"h{i}", "fen": fen, "user_message": f"FEN: {fen} #{i}"})
            for i in range(3)
        ) + "\n",
        encoding="utf-8",
    )
    batch_sizes_seen: list[int] = []
    captured_hf_load: dict[str, Any] = {}

    class _FakeTensor2D(list):
        @property
        def shape(self) -> tuple[int, int]:
            return (len(self), len(self[0]) if self else 0)

    class _FakeBatchInputs(dict):
        def to(self, device: Any) -> _FakeBatchInputs:
            return self

    class _FakeHFModel:
        device = "cpu"

        def eval(self) -> None:
            pass

        def generate(self, **kwargs: Any) -> list[list[int]]:
            n_prompts = len(kwargs["input_ids"])
            n_ret = kwargs["num_return_sequences"]
            batch_sizes_seen.append(n_prompts)
            return [[1, 2, 100 + p * 10 + s] for p in range(n_prompts) for s in range(n_ret)]

    class _FakeHFTok:
        pad_token_id = 0

        def __call__(self, prompts: list[str], **kwargs: Any) -> _FakeBatchInputs:
            return _FakeBatchInputs(input_ids=_FakeTensor2D([[1, 2] for _ in prompts]))

        def decode(self, ids: list[int], skip_special_tokens: bool = True) -> str:
            return f"cand-{ids[0]}"

    class _NoGrad:
        def __enter__(self) -> None:
            return None

        def __exit__(self, *args: Any) -> None:
            return None

    fake_torch_hf = types.SimpleNamespace(
        bfloat16="bf16",
        manual_seed=lambda s: None,
        no_grad=lambda: _NoGrad(),
    )

    def _fake_load_qwen(model_id: str, **kwargs: Any) -> tuple[Any, Any]:
        captured_hf_load.update(kwargs)
        return _FakeHFModel(), _FakeHFTok()

    with (
        patch.dict(sys.modules, {"torch": fake_torch_hf}),
        patch("training.phase12_utils.load_qwen35_model_and_tokenizer", side_effect=_fake_load_qwen),
    ):
        hf_stats = generate_rft_candidates(
            hf_in,
            hf_out,
            model_name="Qwen/Qwen3.5-27B",
            model_label="Second-1.1-27B",
            prompt_style="trained",
            num_samples=2,
            backend="transformers",
            mock=False,
            load_in_4bit=True,
            batch_size=2,
        )
    assert hf_stats["prompts_processed"] == 3
    assert captured_hf_load["load_in_4bit"] is True
    assert batch_sizes_seen == [2, 1]
    hf_rows = [json.loads(l) for l in hf_out.read_text(encoding="utf-8").splitlines() if l.strip()]
    assert [r["id"] for r in hf_rows] == ["h0", "h1", "h2"]
    assert all(len(r["candidates"]) == 2 for r in hf_rows)
    assert hf_rows[0]["candidates"] == ["cand-100", "cand-101"]
    assert hf_rows[1]["candidates"] == ["cand-110", "cand-111"]


def test_build_v1_1_sft_mix_near_dupes_opener_cap_and_game_disjoint_val(
    tmp_path: Path,
) -> None:
    """Verify exact/near-duplicate removal, opener caps on both sources, and val splitting."""
    rft_p = tmp_path / "rft_ver.jsonl"
    hum_p = tmp_path / "human.jsonl"
    train_out = tmp_path / "train_mix.jsonl"
    val_out = tmp_path / "val_mix.jsonl"

    fens = [
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2",
        "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
        "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
        "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
        "r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 1 4",
    ]
    rft_rows = [
        {"id": "r1", "game_id": "g1", "task": "explain_move", "detail": "short", "fen": fens[0], "explanation": "Pushing e4 takes central space cleanly and prepares active development for White pieces.", "reward": 0.96},
        # Near-duplicate (high 3-gram Jaccard overlap with r1)
        {"id": "r1_near", "game_id": "g2", "task": "explain_move", "detail": "short", "fen": fens[1], "explanation": "Pushing e4 takes central space cleanly and prepares active development for White pieces now.", "reward": 0.95},
        # Opener cap test: same 3-word opener ("Pushing e4 takes") as r1, max_per_opener=1
        {"id": "r_opener", "game_id": "g3", "task": "explain_move", "detail": "short", "fen": fens[2], "explanation": "Pushing e4 takes another square far away with completely different reasoning and endgame ideas.", "reward": 0.94},
        {"id": "r2", "game_id": "g4", "task": "explain_position", "detail": "long", "fen": fens[3], "explanation": "White holds strong control of central squares while Black must watch the exposed king shelter.", "reward": 0.93},
        {"id": "r3", "game_id": "g5", "task": "explain_move", "detail": "short", "fen": fens[4], "explanation": "Developing Nf3 attacks the central e5 pawn immediately and prepares quick kingside castling.", "reward": 0.92},
    ]
    hum_rows = [
        # Same opener as r1 -> blocked by opener cap on human rows too
        {"id": "h_cap", "game_id": "gh1", "task": "explain_move", "detail": "short", "fen": fens[5], "comment": "Pushing e4 takes full initiative across the board against passive black defenders.", "passed_all_hard_v3": True, "reward_v3": 0.88},
        # FEN overlaps r3 -> skipped
        {"id": "h_fen_dup", "game_id": "gh2", "task": "explain_move", "detail": "short", "fen": fens[4], "comment": "Unique opening phrasing here to confirm FEN dedup blocks overlap.", "passed_all_hard_v3": True, "reward_v3": 0.87},
        # Clean human row -> kept
        {"id": "h_ok", "game_id": "gh3", "task": "explain_move", "detail": "short", "fen": fens[6], "comment": "Retreating the bishop to a4 preserves the pin and keeps pressure on c6.", "passed_all_hard_v3": True, "reward_v3": 0.85},
    ]
    rft_p.write_text("\n".join(json.dumps(r) for r in rft_rows) + "\n", encoding="utf-8")
    hum_p.write_text("\n".join(json.dumps(r) for r in hum_rows) + "\n", encoding="utf-8")

    stats = build_v1_1_sft_mix(
        rft_p,
        train_out,
        hum_p,
        val_output_path=val_out,
        val_count=1,
        max_rft=10,
        max_human=5,
        max_opener_share=0.20,  # min(10, 5) * 0.20 == 1
        near_dup_threshold=0.70,
    )
    assert stats["max_per_opener"] == 1
    assert stats["rft_dropped_opener_cap"] >= 1
    assert stats["human_dropped_opener_cap"] == 1
    assert stats["human_examples"] == 1
    assert stats["val_examples"] == 1

    train_items = [json.loads(l) for l in train_out.read_text(encoding="utf-8").splitlines() if l.strip()]
    val_items = [json.loads(l) for l in val_out.read_text(encoding="utf-8").splitlines() if l.strip()]
    train_games = {str(r.get("game_id")) for r in train_items}
    val_games = {str(r.get("game_id")) for r in val_items}
    assert len(train_games & val_games) == 0

    # When kept RFT rows <= val_count, do NOT write a 0-byte val file
    empty_val_out = tmp_path / "should_not_exist_val.jsonl"
    small_stats = build_v1_1_sft_mix(
        rft_p,
        tmp_path / "small_train.jsonl",
        hum_p,
        val_output_path=empty_val_out,
        val_count=200,
        max_rft=10,
        max_human=5,
        max_opener_share=0.20,
    )
    assert small_stats["val_examples"] == 0
    assert small_stats["val_output_path"] is None
    assert not empty_val_out.exists()

    # Verify proportional stratification does not drain a rare stratum
    skewed_rows = [
        {"id": f"c_{i}", "game_id": f"gc_{i}", "task": "explain_move", "detail": "short", "level": "club"}
        for i in range(80)
    ] + [
        {"id": f"r_{i}", "game_id": f"gr_{i}", "task": "explain_position", "detail": "long", "level": "advanced"}
        for i in range(4)
    ]
    tr_split, va_split = _split_game_disjoint_val(skewed_rows, val_count=10, rng=random.Random(42))
    rare_in_val = sum(1 for r in va_split if r["task"] == "explain_position")
    rare_in_train = sum(1 for r in tr_split if r["task"] == "explain_position")
    assert len(va_split) == 10
    assert rare_in_val == 1
    assert rare_in_train == 3


def test_all_five_v1_1_configs_notebooks_and_phase12_bundle() -> None:
    """Verify all five v1.1 configs (including 9B), notebook Python syntax, and Phase 12 bundle."""
    expected_configs = (
        ("training/configs/second-1.1-27b.yaml", "Qwen/Qwen3.5-27B"),
        ("training/configs/second-1.1-2b.yaml", "Qwen/Qwen3.5-2B"),
        ("training/configs/second-1.1-0.8b.yaml", "Qwen/Qwen3.5-0.8B"),
        ("training/configs/second-1.1-4b.yaml", "Qwen/Qwen3.5-4B"),
        ("training/configs/second-1.1-recipe.yaml", "Qwen/Qwen3.5-9B"),
    )
    for cfg_file, expected_base in expected_configs:
        sft_cfg = load_sft_config(cfg_file)
        sft_v2_cfg = load_sft_v2_config(cfg_file)
        grpo_cfg = load_grpo_config(cfg_file)
        assert sft_cfg.base_model == expected_base
        assert sft_v2_cfg.base_model == expected_base
        assert sft_v2_cfg.devset_path == "eval/devset-1.1.jsonl"
        assert grpo_cfg.base_model == expected_base
        assert grpo_cfg.reward_version == "v3"
        assert grpo_cfg.loss_type == "dapo"
        assert grpo_cfg.beta == 0.0
        assert grpo_cfg.multi_objective_aggregation == "normalize_then_sum"
        assert grpo_cfg.reward_weights == [1.5, 1.0, 0.5]

    # Verify prompt_style="trained" uses exact Second chat prompt contract
    class _DummyTok:
        def apply_chat_template(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
            return f"rft:{messages[0]['content'][:15]}"

    assert format_rft_prompt_text(_DummyTok(), "FEN: x", prompt_style="trained").startswith("<|im_start|>system\n")
    assert format_rft_prompt_text(_DummyTok(), "FEN: x", prompt_style="rft").startswith("rft:")
    with pytest.raises(ValueError):
        format_rft_prompt_text(_DummyTok(), "FEN: x", prompt_style="invalid")

    # Verify all four Phase 12 notebooks are valid JSON with clean Python syntax in every code cell
    notebooks = (
        "training/phase12_27b_smoke.ipynb",
        "training/phase12_1_rft_synthesis.ipynb",
        "training/phase12_2_sft_v1_1.ipynb",
        "training/phase12_3_grpo_v1_1.ipynb",
    )
    for nb_file in notebooks:
        nb = json.loads(Path(nb_file).read_text(encoding="utf-8"))
        assert nb["nbformat"] == 4
        for idx, cell in enumerate(nb["cells"]):
            if cell.get("cell_type") != "code":
                continue
            cleaned_lines: list[str] = []
            skip_shell = False
            for raw_line in cell.get("source", []):
                stripped = raw_line.lstrip()
                if stripped.startswith("!"):
                    skip_shell = raw_line.rstrip().endswith("\\")
                    continue
                if skip_shell:
                    skip_shell = raw_line.rstrip().endswith("\\")
                    continue
                cleaned_lines.append(raw_line)
            ast.parse("".join(cleaned_lines), filename=f"{nb_file}:cell_{idx}")

    has_local_v1_1_data = Path("data/processed/sft_v1_1_val.jsonl").is_file()
    if has_local_v1_1_data:
        val_records = load_sft_v2_records("data/processed/sft_v1_1_val.jsonl", max_examples=20)
        assert len(val_records) == 20
        assert all("user_message" in r and "assistant_response" in r for r in val_records)

    entries = collect_bundle_files(Path.cwd(), phase=12)
    arc_names = {arc for _, arc in entries}
    required_tracked = (
        "training/configs/second-1.1-27b.yaml",
        "training/configs/second-1.1-2b.yaml",
        "training/configs/second-1.1-0.8b.yaml",
        "training/configs/second-1.1-4b.yaml",
        "training/configs/second-1.1-recipe.yaml",
        "training/phase12_27b_smoke.ipynb",
        "training/phase12_1_rft_synthesis.ipynb",
        "training/phase12_2_sft_v1_1.ipynb",
        "training/phase12_3_grpo_v1_1.ipynb",
        "data/pipeline/build_v1_1_sft_mix.py",
        "training/phase12_utils.py",
    )
    required_local_data = (
        "data/processed/rft_prompts_v1_1.jsonl",
        "data/processed/rl_prompts_v1_1.jsonl",
        "data/processed/sft_v1_1_val.jsonl",
    )
    for required in required_tracked + (required_local_data if has_local_v1_1_data else ()):
        assert required in arc_names, f"Missing {required} from Phase 12 bundle"

    # Verify ALL files in the on-disk Phase 12 zip match current source tree byte-for-byte
    if DEFAULT_PHASE12_OUTPUT_ZIP.is_file():
        import zipfile

        with zipfile.ZipFile(DEFAULT_PHASE12_OUTPUT_ZIP, "r") as zf:
            names = zf.namelist()
            assert len(names) >= 100
            assert set(names) == arc_names
            for arc_name in names:
                assert zf.read(arc_name) == Path(arc_name).read_bytes(), f"Stale zip entry: {arc_name}"
