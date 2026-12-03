"""Verified open-weight RFT data pipeline for Second v1.1.

This module rebuilds prompts with v1.1 facts and filters open-weight completions.
It rejects proprietary model names so training never uses Gemini or closed APIs.
It scores candidates with Reward v3 and outputs Fast-mode training records.
All docstrings follow ASD-STE100 Simplified Technical English.
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
import logging
from pathlib import Path
import re
import sys
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import chess

from core.python.prompt import build_user_message, format_qwen_chat_prompt, rebuild_v1_1_record
from data.pipeline.synthesize_teacher import parse_teacher_completion
from rewards.checks import is_bad_verdict
from rewards.scorer import compute_reward

LOGGER = logging.getLogger(__name__)

DEFAULT_OPEN_WEIGHT_MODEL: str = "Qwen/Qwen3.5-27B"

APPROVED_OPEN_WEIGHT_PREFIXES: tuple[str, ...] = (
    "qwen/",
    "unsloth/",
    "cyankiwi/qwen3.5-",
    "quanttrio/qwen3.5-",
    "axteam/qwen3.5-",
    "joebos/second-",
    "second-",
    "mistralai/",
    "deepseek-ai/",
    "huggingfacetb/",
)

PROPRIETARY_MODEL_RE: re.Pattern[str] = re.compile(
    r"(?:gemini|openai|anthropic|claude|chatgpt|\bgpt(?:[-_]?[0-9]|\b)|\bo[134](?:[-_]|$)|google/gemini|cohere|palm)",
    re.IGNORECASE,
)

MIN_RFT_REWARD: float = 0.82
MIN_RFT_KEY_POINT: float = 0.75
MIN_RFT_BETTER_MOVE: float = 1.00
MIN_RFT_NOT_COPIED: float = 0.85

SHORT_MIN_WORDS: int = 35
SHORT_MAX_WORDS: int = 75
LONG_MIN_WORDS: int = 90
LONG_MAX_WORDS: int = 180

RFT_SYSTEM_PROMPT: str = (
    "You are Second, an expert chess coach. "
    "Explain the move or position clearly in Fast mode with no thinking block. "
    "Follow these rules strictly:\n"
    "1. Write plain prose only. Never use Markdown bold, italics, backticks, headings, or bullet lists.\n"
    "2. Ground every move, square, piece, and opening claim in the Facts block. Paraphrase naturally and never copy fact lines verbatim.\n"
    "3. Match the verdict tone. For Inaccuracy, Mistake, or Blunder, explain why the move is weak and explicitly name the exact Best move SAN. For Good, Best, or Only move, use a positive tone.\n"
    "4. If no tactic exists in the Facts, explain the positional facts such as "
    "central space, pawn tension, piece centralization, king safety, or open files.\n"
    "5. If level is beginner, use plain language with short sentences (15 words or fewer) and never use engine jargon or decimal evaluation numbers.\n"
    "6. Never use vague filler phrases such as blocks coordination, maintains harmony, "
    "or unnecessary weaknesses without a concrete square and reason.\n"
    "7. Never use first-person words such as I, me, or my.\n"
    "8. Match the requested length: 35 to 75 words for detail short, "
    "or 90 to 180 words for detail long."
)


def validate_open_weight_model(model_name: str) -> str:
    """Validate that candidate synthesis uses an approved open-weight model.

    Reject proprietary models such as Gemini, GPT, or Claude with ValueError.
    Allow approved open-weight prefixes and local checkpoint paths.
    """
    cleaned = model_name.strip()
    if not cleaned:
        raise ValueError("Model name must not be empty.")
    if PROPRIETARY_MODEL_RE.search(cleaned):
        raise ValueError(
            f"Proprietary API model rejected for v1.1 training data: {cleaned!r}. "
            "Use an open-weight Qwen model instead."
        )
    lowered = cleaned.lower()
    is_local_path = cleaned.startswith(("/", "./", "../")) or Path(cleaned).exists()
    if not is_local_path and not any(lowered.startswith(prefix) for prefix in APPROVED_OPEN_WEIGHT_PREFIXES):
        raise ValueError(
            f"Model {cleaned!r} is not in the approved open-weight allowlist: "
            f"{', '.join(APPROVED_OPEN_WEIGHT_PREFIXES)}"
        )
    return cleaned


def _resolve_best_move_san(prompt_item: dict[str, Any], board: chess.Board | None = None) -> str:
    """Resolve the engine best move SAN from item metadata, eval_before PVs, or prompt text."""
    best_move_san = str(prompt_item.get("best_move_san") or "").strip()
    if best_move_san:
        return best_move_san

    eval_before = prompt_item.get("eval_before") or {}
    pvs = eval_before.get("pvs") or []
    if pvs and pvs[0].get("moves"):
        try:
            active_board = board or chess.Board(str(prompt_item.get("fen", chess.STARTING_FEN)))
            best_m = chess.Move.from_uci(str(pvs[0]["moves"][0]))
            if best_m in active_board.legal_moves:
                return active_board.san(best_m)
        except ValueError:
            pass

    m_best = re.search(
        r"^Best move:\s*([^\s.]+)\.",
        str(prompt_item.get("user_message", "")),
        re.MULTILINE,
    )
    return m_best.group(1) if m_best else ""


def _resolve_user_message(prompt_item: dict[str, Any]) -> str:
    """Return user_message or rebuild it from eval_before when missing."""
    user_msg = str(prompt_item.get("user_message", "")).strip()
    if user_msg:
        return user_msg
    if prompt_item.get("eval_before") is not None:
        return build_user_message(
            task=str(prompt_item.get("task", "explain_move")),
            level=str(prompt_item.get("level", "club")),
            detail=str(prompt_item.get("detail", "short")),
            fen=str(prompt_item.get("fen", chess.STARTING_FEN)),
            eval_before=prompt_item["eval_before"],
            eval_after=prompt_item.get("eval_after"),
            move_uci=prompt_item.get("move_uci"),
            facts=prompt_item.get("facts"),
        )
    return ""


def _apply_chat_template_no_thinking(
    tokenizer: Any,
    messages: list[dict[str, str]],
) -> str:
    """Format chat messages with enable_thinking set to False.

    If enable_thinking raises TypeError, call apply_chat_template without it.
    """
    try:
        return str(
            tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=True,
                enable_thinking=False,
            )
        )
    except TypeError:
        rendered = str(
            tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=True,
            )
        )
        if "<|im_start|>assistant" in rendered and "</think>" not in rendered:
            rendered = f"{rendered}<think>\n\n</think>\n\n"
        return rendered


def build_rft_messages(user_message: str) -> list[dict[str, str]]:
    """Build Fast-mode chat messages for open-weight RFT candidate synthesis."""
    return [
        {"role": "system", "content": RFT_SYSTEM_PROMPT},
        {"role": "user", "content": user_message},
    ]


def format_rft_prompt_text(
    tokenizer: Any,
    user_message: str,
    prompt_style: str = "rft",
) -> str:
    """Format one prompt for either untuned RFT synthesis or trained Second distillation.

    If prompt_style is 'trained', use the exact Second chat prompt contract.
    Otherwise format RFT_SYSTEM_PROMPT with thinking disabled.
    """
    if prompt_style == "trained":
        return format_qwen_chat_prompt(user_message)
    if prompt_style != "rft":
        raise ValueError(f"Unsupported prompt_style: {prompt_style!r}. Expected 'rft' or 'trained'.")
    return _apply_chat_template_no_thinking(tokenizer, build_rft_messages(user_message))


def evaluate_rft_candidate(
    prompt_item: dict[str, Any],
    raw_completion: str,
) -> dict[str, Any]:
    """Evaluate one RFT candidate completion against Reward v3 and length gates."""
    parsed = parse_teacher_completion(raw_completion)
    explanation = parsed.get("explanation", "").strip()
    words = explanation.split()
    word_count = len(words)

    fen = str(prompt_item.get("fen", chess.STARTING_FEN))
    level = str(prompt_item.get("level", "club"))
    detail = str(prompt_item.get("detail", "short")).lower()
    verdict = prompt_item.get("verdict")
    move_uci = prompt_item.get("move_uci")
    facts = list(prompt_item.get("facts", []))
    user_msg = str(prompt_item.get("user_message", ""))

    best_move_san = _resolve_best_move_san(prompt_item)

    reward_res = compute_reward(
        text=explanation,
        fen=fen,
        level=level,
        detail=detail,
        verdict=verdict,
        move_uci=move_uci,
        best_move_san=best_move_san,
        facts=facts,
        prompt_text=user_msg,
        reward_version="v3",
    )

    failed_gates: list[str] = []
    if not reward_res.passed_all_hard:
        for check_name, chk in reward_res.hard_checks.items():
            if not chk.passed:
                failed_gates.append(f"hard_{check_name}")

    if detail == "long":
        if not (LONG_MIN_WORDS <= word_count <= LONG_MAX_WORDS):
            failed_gates.append("word_count_long")
    else:
        if not (SHORT_MIN_WORDS <= word_count <= SHORT_MAX_WORDS):
            failed_gates.append("word_count_short")

    if reward_res.reward < MIN_RFT_REWARD:
        failed_gates.append("min_reward")
    if reward_res.soft_scores.get("key_point", 0.0) < MIN_RFT_KEY_POINT:
        failed_gates.append("min_key_point")
    if is_bad_verdict(verdict):
        if reward_res.soft_scores.get("better_move", 0.0) < MIN_RFT_BETTER_MOVE:
            failed_gates.append("min_better_move")
    if reward_res.soft_scores.get("not_copied", 0.0) < MIN_RFT_NOT_COPIED:
        failed_gates.append("min_not_copied")

    return {
        "passed": len(failed_gates) == 0,
        "failed_gates": failed_gates,
        "reward": reward_res.reward,
        "explanation": explanation,
        "word_count": word_count,
        "hard_checks": {k: v.passed for k, v in reward_res.hard_checks.items()},
        "soft_scores": dict(reward_res.soft_scores),
    }


def select_best_rft_candidate(
    prompt_item: dict[str, Any],
    candidates: list[str],
    model_name: str = DEFAULT_OPEN_WEIGHT_MODEL,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Select the highest-scoring passing candidate for one prompt item."""
    validated_model = validate_open_weight_model(model_name)

    user_msg = _resolve_user_message(prompt_item)
    working_item = dict(prompt_item)
    working_item["user_message"] = user_msg

    gate_counts: Counter[str] = Counter()
    passing: list[dict[str, Any]] = []

    for raw in candidates:
        ev = evaluate_rft_candidate(working_item, raw)
        if ev["passed"]:
            passing.append(ev)
        else:
            for gate in ev["failed_gates"]:
                gate_counts[gate] += 1

    telemetry = {
        "candidates_total": len(candidates),
        "candidates_passed": len(passing),
        "gate_rejections": dict(gate_counts),
    }
    if not passing:
        return None, telemetry

    best = max(
        passing,
        key=lambda ev: (
            ev["reward"],
            ev["soft_scores"].get("key_point", 0.0),
            ev["soft_scores"].get("not_copied", 0.0),
        ),
    )

    explanation = best["explanation"]
    record = dict(working_item)
    record.update({
        "user_message": user_msg,
        "comment": explanation,
        "explanation": explanation,
        "assistant_response": f"<think>\n\n</think>\n\n{explanation}",
        "chat_prompt": format_qwen_chat_prompt(user_msg),
        "thinking_mode": "off",
        "reward": best["reward"],
        "reward_version": "v3",
        "rft_model": validated_model,
        "word_count": best["word_count"],
    })
    return record, telemetry


def filter_rft_dataset(
    input_path: Path | str,
    output_path: Path | str,
    model_name: str = DEFAULT_OPEN_WEIGHT_MODEL,
) -> dict[str, Any]:
    """Filter Best-of-K open-weight candidate records using Reward v3 gates."""
    validated_model = validate_open_weight_model(model_name)
    in_p = Path(input_path)
    out_p = Path(output_path)

    total_prompts = 0
    total_candidates = 0
    accepted = 0
    think_leak_count = 0
    gate_totals: Counter[str] = Counter()
    selected_records: list[dict[str, Any]] = []

    with open(in_p, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            item = json.loads(s)
            total_prompts += 1

            raw_cands = item.get("candidates")
            if isinstance(raw_cands, list):
                candidates = [str(c) for c in raw_cands]
            elif item.get("completion") or item.get("output") or item.get("raw_completion"):
                candidates = [
                    str(item.get("raw_completion") or item.get("completion") or item.get("output"))
                ]
            else:
                candidates = []

            total_candidates += len(candidates)
            for cand_txt in candidates:
                low_cand = cand_txt.lower()
                if "<think>" in low_cand or "</think>" in low_cand:
                    think_leak_count += 1
            item_model = str(item.get("model") or validated_model)
            rec, tel = select_best_rft_candidate(item, candidates, model_name=item_model)
            for gate, count in tel["gate_rejections"].items():
                gate_totals[gate] += count
            if rec is not None:
                rec.pop("candidates", None)
                selected_records.append(rec)
                accepted += 1

    out_p.parent.mkdir(parents=True, exist_ok=True)
    with open(out_p, "w", encoding="utf-8") as f:
        for rec in selected_records:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    return {
        "model": validated_model,
        "total_prompts": total_prompts,
        "total_candidates": total_candidates,
        "accepted_prompts": accepted,
        "think_leak_count": think_leak_count,
        "gate_rejections": dict(gate_totals),
    }


def _build_mock_rft_candidate(prompt_item: dict[str, Any], variant_idx: int) -> str:
    """Create a deterministic Fast-mode candidate completion for offline pipeline checks."""
    fen = str(prompt_item.get("fen", chess.STARTING_FEN))
    board = chess.Board(fen)
    move_uci = prompt_item.get("move_uci")
    move_san = str(prompt_item.get("move_san") or "").strip()
    if not move_san and move_uci:
        try:
            m = chess.Move.from_uci(str(move_uci))
            if m in board.legal_moves:
                move_san = board.san(m)
        except ValueError:
            move_san = ""

    best_san = _resolve_best_move_san(prompt_item, board=board)
    facts_list = [str(f) for f in prompt_item.get("facts", [])]
    first_reply = ""
    extra_fact_cues: list[str] = []
    for fact in facts_list:
        m_rep = re.search(r"best reply is\s+([^\s.]+)\.", fact)
        if m_rep and not first_reply:
            first_reply = m_rep.group(1)
        m_chk = re.search(r"has a check:\s+([^\s.]+)\.", fact)
        if m_chk:
            extra_fact_cues.append(f"the check {m_chk.group(1)}")
        m_cap = re.search(r"can capture .*?\swith\s+([^\s.]+)\.", fact)
        if m_cap:
            extra_fact_cues.append(f"the capture {m_cap.group(1)}")
        m_thr = re.search(r"threatens\s+([^\s.]+)\.", fact)
        if m_thr:
            extra_fact_cues.append(f"the threat {m_thr.group(1)}")
        m_kchk = re.search(r"king is in check on ([a-h][1-8])\.", fact)
        if m_kchk:
            extra_fact_cues.append(f"the check on {m_kchk.group(1)}")
        m_of = re.search(r"The ([a-h])-file is open\.", fact)
        if m_of:
            extra_fact_cues.append(f"the open {m_of.group(1)}-file")
        m_pt = re.search(r"Central pawn tension exists between ([a-h][1-8]) and ([a-h][1-8])\.", fact)
        if m_pt:
            extra_fact_cues.append(f"pawn tension near {m_pt.group(1)} and {m_pt.group(2)}")
        m_dev = re.search(r"(White|Black) leads in piece development\.", fact)
        if m_dev:
            extra_fact_cues.append(f"{m_dev.group(1)} holds a development lead")
        m_spc = re.search(r"(White|Black) has more central space\.", fact)
        if m_spc:
            extra_fact_cues.append(f"{m_spc.group(1)} holds more central space")
        m_hang = re.search(r"The (pawn|knight|bishop|rook|queen) on ([a-h][1-8]) is not defended\.", fact)
        if m_hang:
            extra_fact_cues.append(f"the {m_hang.group(1)} resting on {m_hang.group(2)} lacks protection")
        m_cas = re.search(r"(White|Black) has not castled\.", fact)
        if m_cas:
            extra_fact_cues.append(f"{m_cas.group(1)} has uncastled safety risks")
        m_mat = re.search(r"(White|Black) is up (?:a|two|the) ([a-z ]+?)(?:\s+in material)?\.", fact)
        if m_mat:
            extra_fact_cues.append(f"{m_mat.group(1)} holds an extra {m_mat.group(2)}")

    verdict = str(prompt_item.get("verdict") or "Good")
    facts_text = " ".join(facts_list).lower()
    detail = str(prompt_item.get("detail", "short")).lower()

    concept_phrases: list[str] = []
    if "centraliz" in facts_text or "recapture" in facts_text:
        concept_phrases.append("guides pieces toward the center")
    if any(k in facts_text for k in ("central space", "central tension", "tension", "instead of trading", "central pawn", "challenges the center", "gains space")):
        concept_phrases.append("holds central space and pawn tension")
    if any(k in facts_text for k in ("activity", "active pieces", "develops", "piece development")):
        concept_phrases.append("brings pieces out into active play")
    if any(k in facts_text for k in ("castles to", "king safety", "prepares castling")):
        concept_phrases.append("supports castling and king safety")
    if "-file" in facts_text or "open file" in facts_text or "half-open file" in facts_text:
        concept_phrases.append("contests open files cleanly")
    if not concept_phrases:
        concept_phrases.append("keeps central control and active pieces")

    concept_clause = " and ".join(concept_phrases[:2])
    side_name = "White" if board.turn == chess.WHITE else "Black"
    opp_name = "Black" if board.turn == chess.WHITE else "White"
    opp_concept = (
        "piece moves toward the center"
        if "centraliz" in facts_text or "recapture" in facts_text
        else "central space and active play"
    )
    if first_reply:
        reply_clause = f" After {first_reply}, {opp_name} gains pressure."
        cue_clause = f" Also note {extra_fact_cues[0]}." if extra_fact_cues else ""
    elif extra_fact_cues:
        reply_clause = f" Also note {extra_fact_cues[0]}."
        cue_clause = f" Notice {extra_fact_cues[1]}." if len(extra_fact_cues) >= 2 else ""
    else:
        reply_clause = ""
        cue_clause = ""

    if move_san:
        verdict_phrase = verdict.lower() if is_bad_verdict(verdict) else "sound choice"
        article = "an" if verdict_phrase.startswith(("a", "e", "i", "o", "u")) else "a"
        lead_openers = (
            f"Playing {move_san} is {article} {verdict_phrase}. It {concept_clause}.{reply_clause}",
            f"Choosing {move_san} is {article} {verdict_phrase}. It {concept_clause}.{reply_clause}",
            f"The move {move_san} is {article} {verdict_phrase}. It {concept_clause}.{reply_clause}",
            f"Here {move_san} is {article} {verdict_phrase}. It {concept_clause}.{reply_clause}",
        )
        lead = lead_openers[variant_idx % len(lead_openers)]
    else:
        pos_openers = (
            f"{side_name} faces a key moment. The plan {concept_clause}.{reply_clause}",
            f"In this position, {side_name} {concept_clause}.{reply_clause}",
            f"{side_name} can guide the game cleanly. This setup {concept_clause}.{reply_clause}",
            f"Here {side_name}'s main plan {concept_clause}.{reply_clause}",
        )
        lead = pos_openers[variant_idx % len(pos_openers)]

    if best_san and is_bad_verdict(verdict):
        alt = (
            f"Instead, {side_name} should play {best_san}. "
            f"That move guards targets, supports {opp_concept}, and limits {opp_name}."
        )
    elif best_san:
        alt = (
            f"Continuing with {best_san} keeps balanced pieces. "
            f"It protects the king safely and limits {opp_name}."
        )
    else:
        alt = (
            f"{side_name} should focus on active pieces and king safety. "
            f"Steady central pressure keeps {opp_name} contained."
        )

    if detail == "long":
        long_tails = (
            (
                f"Over the next few moves, careful piece placement matters most. "
                f"{side_name} should avoid giving {opp_name} free targets or open files. "
                f"Check forcing captures and checks before picking the next move. "
                f"Safe king shelter lets {side_name} build pressure step by step."
            ),
            (
                f"Pay close attention to open files and safe squares for every piece. "
                f"Keep {side_name}'s pieces active without letting {opp_name} find easy replies. "
                f"Always check forcing moves first before choosing a quiet plan. "
                f"Patient play turns small gains into lasting pressure."
            ),
        )
        long_mid = long_tails[variant_idx % len(long_tails)]
        combined = f"{lead}{cue_clause} {alt}\n\n{long_mid}".strip()
        pad_sentences = [
            f"Steady development and king safety remain main goals for {side_name}.",
            f"Guard key central squares before starting a direct attack against {opp_name}.",
            f"Clear calculation prevents missed replies and keeps every piece useful.",
            f"Each move should protect weak spots while preparing an active follow-up.",
        ]
        p_idx = 0
        while len(combined.split()) < 105 and p_idx < len(pad_sentences):
            combined = f"{combined} {pad_sentences[p_idx]}"
            p_idx += 1
        explanation = combined
    else:
        short_base = f"{lead}{cue_clause} {alt}".strip()
        short_pads = (
            "Careful piece placement and clear calculation guide the next moves.",
            "Keep checking forcing captures and checks before picking the follow-up.",
        )
        sp_idx = 0
        while len(short_base.split()) < 42 and sp_idx < len(short_pads):
            short_base = f"{short_base} {short_pads[sp_idx]}"
            sp_idx += 1
        words_now = short_base.split()
        if len(words_now) > 68:
            short_base = " ".join(words_now[:66]).rstrip(",;:") + "."
        explanation = short_base

    return f"<think>\n\n</think>\n\n{explanation}"


def _load_valid_resume_records(path: Path) -> tuple[list[str], set[str], int]:
    """Read valid JSONL lines from an interrupted output file.

    Skip any truncated trailing line and return valid raw lines, keys, and dropped count.
    """
    valid_lines: list[str] = []
    completed_keys: set[str] = set()
    dropped = 0
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            try:
                rec = json.loads(s)
            except json.JSONDecodeError:
                dropped += 1
                LOGGER.warning("Skipped truncated JSONL line during resume in %s.", path)
                continue
            key = str(rec.get("id") or rec.get("fen") or "")
            if key:
                completed_keys.add(key)
            valid_lines.append(s)
    return valid_lines, completed_keys, dropped


def _resolve_vllm_engine_kwargs(
    model_name: str,
    *,
    dtype: str,
    gpu_memory_utilization: float,
    max_model_len: int,
    lora_path: str | None,
    llm_cls: Any,
    load_in_4bit: bool = False,
) -> dict[str, Any]:
    """Build vLLM LLM kwargs validated against EngineArgs and model modality.

    Inspect EngineArgs dataclass fields when available so unsupported flags are omitted.
    If the model config has vision_config, pass language_model_only=True when supported.
    If load_in_4bit is True, enable bitsandbytes 4-bit loading and eager mode for 24 GB GPUs.
    Avoid passing limit_mm_per_prompt alongside language_model_only or on text-only models.
    """
    import dataclasses
    import inspect

    supported_args: set[str] = set()
    try:
        from vllm.engine.arg_utils import EngineArgs

        if dataclasses.is_dataclass(EngineArgs):
            supported_args = {f.name for f in dataclasses.fields(EngineArgs)}
        else:
            supported_args = set(inspect.signature(EngineArgs.__init__).parameters.keys())
    except Exception:
        supported_args = set()

    llm_sig = inspect.signature(llm_cls.__init__)
    supported_args.update(llm_sig.parameters.keys())
    has_var_kw_only = (not supported_args or supported_args <= {"self", "model", "kwargs"}) and any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in llm_sig.parameters.values()
    )

    def _supports(flag: str) -> bool:
        return has_var_kw_only or (flag in supported_args)

    is_multimodal = False
    try:
        from transformers import AutoConfig

        cfg = AutoConfig.from_pretrained(model_name, trust_remote_code=True)
        is_multimodal = bool(
            getattr(cfg, "vision_config", None) is not None
            or "vl" in str(getattr(cfg, "model_type", "")).lower()
        )
    except Exception:
        is_multimodal = "qwen3.5" in model_name.lower() or "qwen3_5" in model_name.lower()

    llm_kwargs: dict[str, Any] = {
        "model": model_name,
        "dtype": dtype,
        "gpu_memory_utilization": gpu_memory_utilization,
        "max_model_len": max_model_len,
        "trust_remote_code": True,
    }
    if is_multimodal:
        if _supports("language_model_only"):
            llm_kwargs["language_model_only"] = True
        elif _supports("limit_mm_per_prompt"):
            llm_kwargs["limit_mm_per_prompt"] = {"image": 0, "video": 0}

    if load_in_4bit:
        if _supports("enforce_eager"):
            llm_kwargs["enforce_eager"] = True
        if _supports("max_num_seqs"):
            llm_kwargs["max_num_seqs"] = 32
        if _supports("max_num_batched_tokens"):
            llm_kwargs["max_num_batched_tokens"] = 2048

    if lora_path:
        if _supports("enable_lora"):
            llm_kwargs["enable_lora"] = True
        if _supports("max_loras") and load_in_4bit:
            llm_kwargs["max_loras"] = 1
        if _supports("max_lora_rank"):
            resolved_rank = 32 if load_in_4bit else 64
            cfg_file = Path(lora_path) / "adapter_config.json"
            if cfg_file.is_file():
                try:
                    ad_cfg = json.loads(cfg_file.read_text(encoding="utf-8"))
                    if isinstance(ad_cfg, dict) and isinstance(ad_cfg.get("r"), int) and ad_cfg["r"] > 0:
                        resolved_rank = ad_cfg["r"]
                except (OSError, json.JSONDecodeError):
                    pass
            llm_kwargs["max_lora_rank"] = resolved_rank

    return llm_kwargs


def generate_rft_candidates(
    prompts_path: Path | str,
    output_path: Path | str,
    model_name: str = DEFAULT_OPEN_WEIGHT_MODEL,
    num_samples: int = 4,
    backend: str = "vllm",
    mock: bool = False,
    limit: int | None = None,
    dtype: str = "bfloat16",
    gpu_memory_utilization: float = 0.90,
    max_model_len: int = 1536,
    chunk_size: int = 500,
    resume: bool = False,
    prompt_style: str = "rft",
    lora_path: str | None = None,
    model_label: str | None = None,
    seed: int = 42,
    stats_json_path: Path | str | None = None,
    load_in_4bit: bool = False,
    batch_size: int = 8,
) -> dict[str, Any]:
    """Generate Fast-mode candidate completions using an approved open-weight model."""
    import inspect
    import time

    validated_model = validate_open_weight_model(model_name)
    recorded_model = (
        validate_open_weight_model(model_label)
        if model_label
        else validated_model
    )
    in_p = Path(prompts_path)
    out_p = Path(output_path)

    items: list[dict[str, Any]] = []
    with open(in_p, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            items.append(json.loads(s))
            if limit is not None and len(items) >= limit:
                break

    if not mock and backend not in ("vllm", "transformers"):
        raise ValueError(f"Unsupported backend: {backend!r}. Expected 'vllm' or 'transformers'.")

    completed_keys: set[str] = set()
    existing_count = 0
    dropped_corrupt_lines = 0
    if resume and out_p.is_file():
        import os

        valid_lines, completed_keys, dropped_corrupt_lines = _load_valid_resume_records(out_p)
        existing_count = len(valid_lines)
        if dropped_corrupt_lines > 0:
            tmp_p = out_p.with_suffix(out_p.suffix + ".tmp")
            with open(tmp_p, "w", encoding="utf-8") as f:
                for raw_line in valid_lines:
                    f.write(raw_line + "\n")
            os.replace(tmp_p, out_p)
        items = [
            item
            for item in items
            if str(item.get("id") or item.get("fen") or "") not in completed_keys
        ]
        LOGGER.info(
            "Resuming RFT generation: %d done, %d remaining, %d corrupt lines removed.",
            existing_count,
            len(items),
            dropped_corrupt_lines,
        )
        if not items:
            LOGGER.info("All prompts are already complete. Skipping model load.")
            early_stats = {
                "model": recorded_model,
                "backend": "mock" if mock else backend,
                "prompts_processed": existing_count,
                "prompts_generated_this_run": 0,
                "candidates_per_prompt": max(1, num_samples),
                "load_elapsed_s": 0.0,
                "generation_elapsed_s": 0.0,
                "dropped_corrupt_lines": dropped_corrupt_lines,
            }
            if stats_json_path:
                sp = Path(stats_json_path)
                sp.parent.mkdir(parents=True, exist_ok=True)
                sp.write_text(json.dumps(early_stats, indent=2), encoding="utf-8")
            return early_stats

    out_p.parent.mkdir(parents=True, exist_ok=True)
    write_mode = "a" if (resume and out_p.is_file()) else "w"
    if write_mode == "a" and out_p.stat().st_size > 0:
        with open(out_p, "rb+") as f_chk:
            f_chk.seek(-1, 2)
            if f_chk.read(1) != b"\n":
                f_chk.write(b"\n")
    processed_now = 0
    load_elapsed_s = 0.0
    generation_elapsed_s = 0.0

    if mock:
        t_gen = time.time()
        with open(out_p, write_mode, encoding="utf-8") as f:
            for item in items:
                cands = [_build_mock_rft_candidate(item, idx) for idx in range(max(1, num_samples))]
                out_rec = dict(item)
                out_rec["model"] = recorded_model
                out_rec["candidates"] = cands
                f.write(json.dumps(out_rec, ensure_ascii=False) + "\n")
                processed_now += 1
        generation_elapsed_s = time.time() - t_gen
    elif backend == "vllm":
        from transformers import AutoTokenizer
        from vllm import LLM, SamplingParams

        t_load = time.time()
        tokenizer = AutoTokenizer.from_pretrained(validated_model, trust_remote_code=True)
        llm_kwargs = _resolve_vllm_engine_kwargs(
            validated_model,
            dtype=dtype,
            gpu_memory_utilization=gpu_memory_utilization,
            max_model_len=max_model_len,
            lora_path=lora_path,
            llm_cls=LLM,
            load_in_4bit=load_in_4bit,
        )
        lora_request = None
        if lora_path:
            from vllm.lora.request import LoRARequest

            lora_request = LoRARequest("second_v1_1_teacher", 1, str(lora_path))

        llm = LLM(**llm_kwargs)
        load_elapsed_s = time.time() - t_load

        sp_kwargs: dict[str, Any] = {
            "n": max(1, num_samples),
            "temperature": 0.7,
            "top_p": 0.9,
            "max_tokens": 320,
            "stop": ["<|im_end|>", "<|endoftext|>"],
        }
        sp_sig = inspect.signature(SamplingParams.__init__)
        sp_has_var_kw = any(
            p.kind == inspect.Parameter.VAR_KEYWORD
            for p in sp_sig.parameters.values()
        )
        if sp_has_var_kw or "seed" in sp_sig.parameters:
            sp_kwargs["seed"] = seed
        sampling_params = SamplingParams(**sp_kwargs)
        step = max(1, chunk_size)
        t_gen = time.time()
        with open(out_p, write_mode, encoding="utf-8") as f:
            for start in range(0, len(items), step):
                chunk = items[start : start + step]
                prompts_text = [
                    format_rft_prompt_text(
                        tokenizer,
                        _resolve_user_message(item),
                        prompt_style=prompt_style,
                    )
                    for item in chunk
                ]
                if lora_request is not None:
                    outputs = llm.generate(prompts_text, sampling_params, lora_request=lora_request)
                else:
                    outputs = llm.generate(prompts_text, sampling_params)
                for item, req_out in zip(chunk, outputs):
                    out_rec = dict(item)
                    out_rec["model"] = recorded_model
                    out_rec["candidates"] = [cand.text for cand in req_out.outputs]
                    f.write(json.dumps(out_rec, ensure_ascii=False) + "\n")
                    processed_now += 1
                f.flush()
                LOGGER.info(
                    "vLLM RFT progress: %d / %d prompts written.",
                    existing_count + processed_now,
                    existing_count + len(items),
                )
        generation_elapsed_s = time.time() - t_gen
    else:
        import torch
        from training.phase12_utils import load_qwen35_model_and_tokenizer

        t_load = time.time()
        torch.manual_seed(seed)
        if hasattr(torch, "cuda") and callable(getattr(torch.cuda, "is_available", None)) and torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)
        model, tokenizer = load_qwen35_model_and_tokenizer(
            validated_model,
            torch_dtype=torch.bfloat16,
            device_map="auto",
            padding_side="left",
            strip_vision=True,
            load_in_4bit=load_in_4bit,
        )
        if lora_path:
            from peft import PeftModel

            model = PeftModel.from_pretrained(model, str(lora_path), is_trainable=False)
        model.eval()
        load_elapsed_s = time.time() - t_load

        n_samples = max(1, num_samples)
        b_step = max(1, batch_size)
        t_gen = time.time()
        with open(out_p, write_mode, encoding="utf-8") as f:
            for start in range(0, len(items), b_step):
                batch = items[start : start + b_step]
                prompts_text = [
                    format_rft_prompt_text(
                        tokenizer,
                        _resolve_user_message(item),
                        prompt_style=prompt_style,
                    )
                    for item in batch
                ]
                inputs = tokenizer(
                    prompts_text,
                    return_tensors="pt",
                    padding=True,
                    truncation=True,
                ).to(model.device)
                with torch.no_grad():
                    gen_out = model.generate(
                        **inputs,
                        max_new_tokens=320,
                        do_sample=True,
                        temperature=0.7,
                        top_p=0.9,
                        num_return_sequences=n_samples,
                        pad_token_id=tokenizer.pad_token_id,
                    )
                prompt_len = inputs["input_ids"].shape[1]
                decoded = [
                    tokenizer.decode(seq[prompt_len:], skip_special_tokens=True)
                    for seq in gen_out
                ]
                for b_idx, item in enumerate(batch):
                    out_rec = dict(item)
                    out_rec["model"] = recorded_model
                    out_rec["candidates"] = decoded[
                        b_idx * n_samples : (b_idx + 1) * n_samples
                    ]
                    f.write(json.dumps(out_rec, ensure_ascii=False) + "\n")
                    processed_now += 1
                f.flush()
                elapsed_now = max(0.001, time.time() - t_gen)
                sec_per_prompt = elapsed_now / max(1, processed_now)
                LOGGER.info(
                    "transformers RFT progress: %d / %d prompts written (%.2fs/prompt).",
                    existing_count + processed_now,
                    existing_count + len(items),
                    sec_per_prompt,
                )
        generation_elapsed_s = time.time() - t_gen

    final_stats = {
        "model": recorded_model,
        "backend": "mock" if mock else backend,
        "prompts_processed": existing_count + processed_now,
        "prompts_generated_this_run": processed_now,
        "candidates_per_prompt": max(1, num_samples),
        "load_elapsed_s": round(load_elapsed_s, 2),
        "generation_elapsed_s": round(generation_elapsed_s, 2),
        "dropped_corrupt_lines": dropped_corrupt_lines,
    }
    if stats_json_path:
        sp = Path(stats_json_path)
        sp.parent.mkdir(parents=True, exist_ok=True)
        sp.write_text(json.dumps(final_stats, indent=2), encoding="utf-8")
    return final_stats


def rebuild_v1_1_prompts(
    input_path: Path | str,
    output_path: Path | str,
) -> int:
    """Re-extract v1.1 facts and prompts from analyzed JSONL records."""
    in_p = Path(input_path)
    out_p = Path(output_path)
    rebuilt: list[dict[str, Any]] = []

    with open(in_p, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            rec = json.loads(s)
            rebuilt.append(rebuild_v1_1_record(rec))

    out_p.parent.mkdir(parents=True, exist_ok=True)
    with open(out_p, "w", encoding="utf-8") as f:
        for rec in rebuilt:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    return len(rebuilt)


def main() -> None:
    """Parse CLI arguments and run v1.1 prompt rebuilding, candidate generation, or RFT filtering."""
    parser = argparse.ArgumentParser(description="Second v1.1 open-weight RFT pipeline.")
    parser.add_argument(
        "--mode",
        choices=("rebuild-prompts", "generate", "filter"),
        required=True,
        help="Pipeline mode: rebuild-prompts, generate, or filter.",
    )
    parser.add_argument("--input", required=True, help="Input JSONL file path.")
    parser.add_argument("--output", required=True, help="Output JSONL file path.")
    parser.add_argument(
        "--model",
        default=DEFAULT_OPEN_WEIGHT_MODEL,
        help="Open-weight generator model name.",
    )
    parser.add_argument(
        "--num-samples",
        type=int,
        default=4,
        help="Number of candidate completions per prompt for generate mode.",
    )
    parser.add_argument(
        "--backend",
        choices=("vllm", "transformers"),
        default="vllm",
        help="Inference backend for generate mode.",
    )
    parser.add_argument(
        "--mock",
        action="store_true",
        help="Use deterministic offline mock generation in generate mode.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Optional prompt count limit in generate mode.",
    )
    parser.add_argument(
        "--dtype",
        default="bfloat16",
        help="Model precision for vLLM generate mode (default: bfloat16).",
    )
    parser.add_argument(
        "--gpu-memory-utilization",
        type=float,
        default=0.90,
        help="Fraction of GPU VRAM reserved by vLLM (default: 0.90).",
    )
    parser.add_argument(
        "--max-model-len",
        type=int,
        default=1536,
        help="Maximum sequence length for vLLM KV cache (default: 1536).",
    )
    parser.add_argument(
        "--chunk-size",
        type=int,
        default=500,
        help="Prompts per incremental flush chunk in vLLM generate mode (default: 500).",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Resume generate mode by skipping IDs already written to output.",
    )
    parser.add_argument(
        "--prompt-style",
        choices=("rft", "trained"),
        default="rft",
        help="Prompt format: 'rft' for base Qwen3.5 synthesis, 'trained' for trained Second distillation.",
    )
    parser.add_argument(
        "--lora-path",
        default=None,
        help="Path to a trained LoRA adapter for native vLLM or transformers inference.",
    )
    parser.add_argument(
        "--model-label",
        default=None,
        help="Clean open-weight model label saved in output records (for example Second-1.1-27B).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Sampling seed for reproducible vLLM generation (default: 42).",
    )
    parser.add_argument(
        "--stats-json",
        default=None,
        help="Optional output path to save structured generation timing JSON.",
    )
    parser.add_argument(
        "--load-in-4bit",
        action="store_true",
        help="Load base model weights in 4-bit NF4 via bitsandbytes (fits 27B on 24 GB L4).",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=8,
        help="Prompts per batch for the transformers generate backend (default: 8).",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

    if args.mode == "rebuild-prompts":
        count = rebuild_v1_1_prompts(args.input, args.output)
        print(f"Rebuilt {count} v1.1 prompts to {args.output}.")
    elif args.mode == "generate":
        stats = generate_rft_candidates(
            args.input,
            args.output,
            model_name=args.model,
            num_samples=args.num_samples,
            backend=args.backend,
            mock=args.mock,
            limit=args.limit,
            dtype=args.dtype,
            gpu_memory_utilization=args.gpu_memory_utilization,
            max_model_len=args.max_model_len,
            chunk_size=args.chunk_size,
            resume=args.resume,
            prompt_style=args.prompt_style,
            lora_path=args.lora_path,
            model_label=args.model_label,
            seed=args.seed,
            stats_json_path=args.stats_json,
            load_in_4bit=args.load_in_4bit,
            batch_size=args.batch_size,
        )
        print(json.dumps(stats, indent=2))
    else:
        stats = filter_rft_dataset(args.input, args.output, model_name=args.model)
        print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
