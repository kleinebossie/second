"""Data pipeline for Second 1.2: prompts with the v1.1.4 facts and texts without false claims.

The `prompts` command keeps the v1.1 selection of positions, which is already checked against
the eval splits. It adds the engine lines again and rebuilds the facts.
The `filter` command picks the best text per prompt with Reward v4, which includes the claim check
of the extension. It also tries each text without its last sentences, because those are wrong most often.
It only removes sentences. All words come from an open-weight model.
The `split` command writes the training and validation texts, and a set of unseen prompts to measure models on.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
from collections import Counter
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from core.python.prompt import format_qwen_chat_prompt, rebuild_v1_1_record
from data.pipeline.rft_v1_1 import (
    MIN_RFT_BETTER_MOVE,
    MIN_RFT_KEY_POINT,
    MIN_RFT_NOT_COPIED,
    MIN_RFT_REWARD,
    validate_open_weight_model,
)
from data.pipeline.synthesize_teacher import parse_teacher_completion
from rewards.checks import is_bad_verdict
from rewards.claim_check import ClaimChecker, ClaimResult, get_claim_checker
from rewards.scorer import RewardResult, compute_reward

FACT_VERSION = "1.1.4"
MIN_SUBSTANCE = 0.75
# A check that is spelled out, such as Rd8 plus
PLUS_RE = re.compile(r"\b([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?) plus\b")
# The text says who stands better
STANDING_RE = re.compile(r"\b(?:winning|better|equal|advantage|ahead)\b")
SENTENCE_END_RE = re.compile(r"(?<!\d\.)(?<=[.!?])\s+(?=[A-Z])")

# v1.1 file, v1.2 file
SPLITS: tuple[tuple[str, str], ...] = (
    ("rft_prompts_v1_1.jsonl", "rft_prompts_v1_2.jsonl"),
    ("rl_prompts_v1_1.jsonl", "rl_prompts_v1_2.jsonl"),
)
ENGINE_SOURCES: tuple[str, ...] = ("teacher_prompts.jsonl", "rl_prompts.jsonl", "sft_train.jsonl", "sft_val.jsonl")


def read_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    """Yield the JSON objects of a JSONL file."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)


def write_jsonl(path: Path, rows: Iterable[dict[str, Any]]) -> None:
    """Write records to a JSONL file and create its folder."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def _position_key(row: dict[str, Any]) -> tuple[str, str]:
    return str(row["fen"]), str(row.get("move_uci") or "")


def load_engine_lines(paths: Iterable[Path]) -> dict[tuple[str, str], dict[str, Any]]:
    """Map each position and move to its eval_before and eval_after."""
    lines: dict[tuple[str, str], dict[str, Any]] = {}
    for path in paths:
        for row in read_jsonl(path):
            if row.get("eval_before"):
                lines.setdefault(
                    _position_key(row), {"eval_before": row["eval_before"], "eval_after": row.get("eval_after")}
                )
    return lines


def rebuild_rows(
    rows: Iterable[dict[str, Any]],
    engine_lines: dict[tuple[str, str], dict[str, Any]],
) -> tuple[list[dict[str, Any]], int]:
    """Rebuild facts and prompts with the current fact code. Return the rows and the count without engine lines."""
    rebuilt: list[dict[str, Any]] = []
    missing = 0
    for row in rows:
        lines = engine_lines.get(_position_key(row))
        if lines is None:
            missing += 1
            continue
        rebuilt.append({**rebuild_v1_1_record({**row, **lines}), "fact_version": FACT_VERSION})
    return rebuilt, missing


def shorter_versions(text: str) -> list[str]:
    """Return the text and all versions of it without the last sentences, longest first."""
    parts = SENTENCE_END_RE.split(text.strip())
    ends: list[str] = []
    position = 0
    stripped = text.strip()
    for part in parts:
        position = stripped.index(part, position) + len(part)
        ends.append(stripped[:position])
    return ends[::-1]


def restore_checks(row: dict[str, Any], text: str) -> str:
    """Write "Rd8 plus" as "Rd8+" when the prompt has the move Rd8+. The teacher sometimes spells out the sign."""
    known = set(re.findall(r"[\w=-]+(?=\+)", str(row["user_message"])))
    return PLUS_RE.sub(lambda m: f"{m[1]}+" if m[1] in known else m[0], text)


def score_text(row: dict[str, Any], text: str, claims: ClaimResult) -> RewardResult:
    """Score one text for a rebuilt prompt with Reward v4."""
    return compute_reward(
        text=text,
        fen=row["fen"],
        level=row["level"],
        detail=row["detail"],
        verdict=row.get("verdict"),
        move_uci=row.get("move_uci"),
        best_move_san=str(row.get("best_move_san") or ""),
        facts=row["facts"],
        prompt_text=row["user_message"],
        reward_version="v4",
        claims=claims,
    )


def failed_gates(row: dict[str, Any], result: RewardResult) -> list[str]:
    """Return the names of the gates that a text fails."""
    gates = [name for name, check in result.hard_checks.items() if not check.passed]
    soft = result.soft_scores
    if result.reward < MIN_RFT_REWARD:
        gates.append("min_reward")
    if soft["key_point"] < MIN_RFT_KEY_POINT:
        gates.append("min_key_point")
    if is_bad_verdict(row.get("verdict")) and soft["better_move"] < MIN_RFT_BETTER_MOVE:
        gates.append("min_better_move")
    if soft["substance"] < MIN_SUBSTANCE:
        gates.append("min_substance")
    if soft["not_copied"] < MIN_RFT_NOT_COPIED:
        gates.append("min_not_copied")
    return gates


def select_text(
    row: dict[str, Any],
    candidates: list[str],
    checker: ClaimChecker | None = None,
) -> tuple[str | None, float, Counter[str]]:
    """Pick the text with the highest Reward v4. On a tie, a text that says who stands better wins, then the shortest.

    Return the text or None, its reward, and the failed gates of the full candidates.
    """
    gates: Counter[str] = Counter()
    full = [str(parse_teacher_completion(c).get("explanation", "")).strip() for c in candidates]
    full = [restore_checks(row, text) for text in full]
    texts = [version for text in full if text for version in shorter_versions(text)]
    best: tuple[float, bool, int, str] | None = None
    claims = (checker or get_claim_checker()).check(row, texts) if texts else []
    for text, claim in zip(texts, claims, strict=True):
        result = score_text(row, text, claim)
        failed = failed_gates(row, result)
        if text in full:
            gates.update(failed)
        if not failed:
            key = (result.reward, bool(STANDING_RE.search(text)), -len(text.split()), text)
            best = key if best is None else max(best, key)
    return (best[3], best[0], gates) if best else (None, 0.0, gates)


def filter_candidates(prompts_path: Path, candidates_path: Path, output_path: Path, model: str) -> dict[str, Any]:
    """Join candidates with the v1.2 prompts by id, keep the best clean text and write SFT records."""
    label = validate_open_weight_model(model)
    prompts = {str(r["id"]): r for r in read_jsonl(prompts_path)}
    gates: Counter[str] = Counter()
    kept: list[dict[str, Any]] = []
    total = 0
    for item in read_jsonl(candidates_path):
        row = prompts.get(str(item["id"]))
        if row is None:
            continue
        total += 1
        text, reward, failed = select_text(row, [str(c) for c in item.get("candidates") or [item["explanation"]]])
        gates.update(failed)
        if text is None:
            continue
        record = {k: v for k, v in row.items() if k not in ("eval_before", "eval_after")}
        record.update(
            comment=text,
            explanation=text,
            assistant_response=f"<think>\n\n</think>\n\n{text}",
            chat_prompt=format_qwen_chat_prompt(row["user_message"]),
            thinking_mode="off",
            reward=reward,
            reward_version="v4",
            rft_model=label,
            word_count=len(text.split()),
        )
        kept.append(record)
    write_jsonl(output_path, kept)
    return {"prompts": total, "kept": len(kept), "failed_gates_full_texts": dict(gates.most_common())}


def split_data(
    verified: list[dict[str, Any]],
    devset: list[dict[str, Any]],
    rl_prompts: list[dict[str, Any]],
    val_games: int = 150,
    measure_rl: int = 440,
    seed: int = 42,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Return training texts, validation texts and prompts to measure on. They share no games."""
    rng = random.Random(seed)
    rows = rng.sample(verified, len(verified))
    held_out = {r["game_id"] for r in rows[:val_games]}
    train = [r for r in rows if r["game_id"] not in held_out]
    val = [r for r in rows if r["game_id"] in held_out]
    used = {r["game_id"] for r in rows}
    unseen = [r for r in rng.sample(rl_prompts, len(rl_prompts)) if r["game_id"] not in used]
    return train, val, devset + unseen[:measure_rl]


def main() -> None:
    """Run one of the commands."""
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    p_prompts = commands.add_parser("prompts", help="Rebuild the v1.1 prompt sets with the current facts.")
    p_prompts.add_argument("--source-dir", type=Path, default=PROJECT_ROOT / "data/processed")
    p_prompts.add_argument("--output-dir", type=Path, default=PROJECT_ROOT / "data/processed")
    p_filter = commands.add_parser("filter", help="Pick the best clean text per prompt.")
    p_filter.add_argument("--prompts", type=Path, required=True)
    p_filter.add_argument("--candidates", type=Path, required=True)
    p_filter.add_argument("--output", type=Path, required=True)
    p_filter.add_argument("--model", required=True, help="Open-weight model that wrote the candidates.")
    p_split = commands.add_parser("split", help="Write the train, validation and measuring sets.")
    p_split.add_argument("--verified", type=Path, required=True)
    p_split.add_argument("--devset", type=Path, default=PROJECT_ROOT / "eval/devset-1.1.jsonl")
    p_split.add_argument("--data-dir", type=Path, default=PROJECT_ROOT / "data/processed")
    args = parser.parse_args()

    if args.command == "split":
        folder: Path = args.data_dir
        rl_prompts = list(read_jsonl(folder / "rl_prompts_v1_2.jsonl"))
        parts = split_data(list(read_jsonl(args.verified)), list(read_jsonl(args.devset)), rl_prompts)
        names = ("sft_v1_2_train.jsonl", "sft_v1_2_val.jsonl", "measure_v1_2.jsonl")
        for name, rows in zip(names, parts, strict=True):
            write_jsonl(folder / name, rows)
            print(f"{name}: {len(rows)} rows")
        return
    if args.command == "filter":
        print(json.dumps(filter_candidates(args.prompts, args.candidates, args.output, args.model), indent=2))
        return
    lines = load_engine_lines(args.source_dir / name for name in ENGINE_SOURCES)
    for source, target in SPLITS:
        rows, missing = rebuild_rows(read_jsonl(args.source_dir / source), lines)
        write_jsonl(args.output_dir / target, rows)
        print(f"{target}: {len(rows)} rows, {missing} without engine lines")


if __name__ == "__main__":
    main()
