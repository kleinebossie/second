"""Build zero-contamination Second v1.1 training and RL datasets.

This module rebuilds prompts with Phase 11 v1.1 facts and Reward v3 metadata.
It excludes every game ID and normalized FEN from all v1.0 and v1.1 eval splits.
It enforces game-ID disjointness between RFT prompts and GRPO RL prompts.
It writes four JSONL splits under data/processed/.
All docstrings follow ASD-STE100 Simplified Technical English.
"""

from __future__ import annotations

import argparse
import json
import logging
import random
import sys
from collections import Counter
from pathlib import Path
from typing import Any

import chess

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from core.python.prompt import rebuild_v1_1_record
from data.pipeline.splits import normalize_fen
from eval.concept_tags import classify_concept_tier
from rewards.scorer import compute_reward

LOGGER = logging.getLogger(__name__)

EVAL_ONLY_EXCLUSION_FILES: tuple[str, ...] = (
    "eval/devset-1.0.jsonl",
    "eval/testset-1.0.jsonl",
    "eval/devset-1.1.jsonl",
    "eval/testset-1.1.jsonl",
)

DEFAULT_EXCLUSION_FILES: tuple[str, ...] = (
    "eval/devset-1.0.jsonl",
    "eval/testset-1.0.jsonl",
    "eval/devset-1.1.jsonl",
    "eval/testset-1.1.jsonl",
    "data/processed/sft_val.jsonl",
    "data/processed/sft_test_pool.jsonl",
    "data/processed/eval_pool.jsonl",
)

POSITIONAL_FACT_KEYWORDS: tuple[str, ...] = (
    "centraliz",
    "central space",
    "central tension",
    "instead of trading",
    "open file",
    "-file is open",
    "-file is half-open",
    "piece development",
    "piece activity",
    "active pieces",
    "castles to",
    "prepares castling",
)

HARD_RL_VERDICTS: set[str] = {"Blunder", "Mistake", "Inaccuracy", "Only move"}


def _resolve_path(path: Path | str, root: Path = PROJECT_ROOT) -> Path:
    """Resolve a relative path against root first.

    If the file does not exist under root, return the original path.
    """
    p = Path(path)
    if p.is_absolute():
        return p
    candidate = root / p
    if candidate.exists():
        return candidate
    return p


def _extract_best_move_san(rec: dict[str, Any]) -> str:
    """Extract the engine best move in SAN from eval_before."""
    eval_before = rec.get("eval_before") or {}
    pvs = eval_before.get("pvs") or []
    if pvs and pvs[0].get("moves"):
        try:
            board = chess.Board(str(rec.get("fen", chess.STARTING_FEN)))
            best_m = chess.Move.from_uci(str(pvs[0]["moves"][0]))
            if best_m in board.legal_moves:
                return board.san(best_m)
        except ValueError:
            pass
    return str(rec.get("best_move_san") or "")


def has_v1_1_positional_fact(facts: list[str]) -> bool:
    """Return True when the facts list contains at least one v1.1 positional cue."""
    joined = " ".join(facts).lower()
    return any(kw in joined for kw in POSITIONAL_FACT_KEYWORDS)


def load_v1_1_exclusion_sets(
    exclusion_files: tuple[str | Path, ...] = DEFAULT_EXCLUSION_FILES,
    root: Path = PROJECT_ROOT,
    *,
    strict: bool = True,
) -> tuple[set[str], set[str]]:
    """Load all excluded game IDs and normalized FENs across eval splits.

    If strict is True and any exclusion file is missing, raise FileNotFoundError.
    """
    excluded_games: set[str] = set()
    excluded_fens: set[str] = set()

    for rel in exclusion_files:
        path = _resolve_path(rel, root=root)
        if not path.is_file():
            if strict:
                raise FileNotFoundError(f"Required exclusion file not found: {path}")
            LOGGER.warning("Exclusion file not found: %s", path)
            continue
        with open(path, encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if not s:
                    continue
                item = json.loads(s)
                gid = str(item.get("game_id") or "").strip()
                fen = str(item.get("fen") or "").strip()
                if gid:
                    excluded_games.add(gid)
                if fen:
                    excluded_fens.add(normalize_fen(fen))

    LOGGER.info(
        "Loaded v1.1 exclusions: %d games, %d unique normalized FENs.",
        len(excluded_games),
        len(excluded_fens),
    )
    return excluded_games, excluded_fens


def _rebuild_compact_record(
    rec: dict[str, Any],
    *,
    drop_evals: bool = True,
) -> dict[str, Any]:
    """Rebuild one record with v1.1 facts and concept tier metadata.

    If drop_evals is True, remove eval_before and eval_after arrays.
    """
    rebuilt = rebuild_v1_1_record(rec)
    rebuilt["best_move_san"] = _extract_best_move_san(rec)
    facts = rebuilt.get("facts", [])
    rebuilt["has_positional_fact"] = has_v1_1_positional_fact(facts)
    rebuilt["concept_tier"] = classify_concept_tier(rebuilt)
    rebuilt["fact_version"] = "1.1"
    if drop_evals:
        rebuilt.pop("eval_before", None)
        rebuilt.pop("eval_after", None)
    return rebuilt


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    """Read all non-empty JSON objects from a JSONL file."""
    rows: list[dict[str, Any]] = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if s:
                rows.append(json.loads(s))
    return rows


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    """Write JSONL records to disk.

    If the parent directory does not exist, create it first.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def _summarize_split(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute distribution counts for one rebuilt v1.1 dataset split."""
    tasks = Counter(str(r.get("task", "unknown")) for r in rows)
    levels = Counter(str(r.get("level", "unknown")) for r in rows)
    details = Counter(str(r.get("detail", "unknown")) for r in rows)
    verdicts = Counter(str(r.get("verdict") or "None") for r in rows)
    tiers = Counter(str(r.get("concept_tier") or "unknown") for r in rows)
    pos_count = sum(1 for r in rows if r.get("has_positional_fact"))
    return {
        "count": len(rows),
        "positional_fact_count": pos_count,
        "positional_fact_pct": round(100.0 * pos_count / max(1, len(rows)), 1),
        "tasks": dict(tasks),
        "levels": dict(levels),
        "details": dict(details),
        "verdicts": dict(verdicts),
        "concept_tiers": dict(tiers),
    }


def verify_zero_contamination(
    rows: list[dict[str, Any]],
    excluded_games: set[str],
    excluded_fens: set[str],
    split_name: str,
) -> None:
    """If any record overlaps excluded game IDs or normalized FENs, raise ValueError."""
    for idx, rec in enumerate(rows):
        gid = str(rec.get("game_id") or "").strip()
        fen = str(rec.get("fen") or "").strip()
        if gid and gid in excluded_games:
            raise ValueError(f"Contamination in {split_name} row {idx}: excluded game_id {gid!r}")
        if fen and normalize_fen(fen) in excluded_fens:
            raise ValueError(f"Contamination in {split_name} row {idx}: excluded FEN {fen!r}")


def _rl_difficulty_priority(rec: dict[str, Any]) -> int:
    """Rank RL candidate difficulty so GRPO focuses on informative positions.

    Return 0 for hard tactical or positional mistakes, 1 for explain_position or
    positional quiet moves, and 2 for routine easy moves.
    """
    verdict = str(rec.get("verdict") or "")
    has_pos = bool(rec.get("has_positional_fact"))
    tier = str(rec.get("concept_tier") or "")
    if verdict in HARD_RL_VERDICTS or tier in ("tier_2_motifs", "tier_3_calculation", "tier_5_endgame"):
        return 0
    if rec.get("task") == "explain_position" or has_pos or rec.get("detail") == "long":
        return 1
    return 2


def build_all_v1_1_datasets(
    *,
    root: Path = PROJECT_ROOT,
    output_dir: Path | str | None = None,
    rft_target: int = 8000,
    rl_target: int = 6000,
    seed: int = 42,
    exclusion_files: tuple[str | Path, ...] = DEFAULT_EXCLUSION_FILES,
    eval_exclusion_files: tuple[str | Path, ...] | None = None,
) -> dict[str, Any]:
    """Rebuild all v1.1 prompt and validation datasets with zero eval contamination.

    Build four JSONL files under output_dir:
    1. sft_v1_1_val.jsonl: rebuilt human validation split verified against eval files.
    2. rft_prompts_v1_1.jsonl: prompts for 27B self-RFT and student distillation.
    3. rl_prompts_v1_1.jsonl: difficulty-curated, game-disjoint prompts for GRPO v3.
    4. sft_human_v1_1_train.jsonl: FEN-deduplicated human SFT rows scored with Reward v3.
    """
    out_dir = Path(output_dir) if output_dir else (root / "data" / "processed")
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)

    excluded_games, excluded_fens = load_v1_1_exclusion_sets(
        exclusion_files=exclusion_files,
        root=root,
        strict=True,
    )
    val_eval_files = (
        eval_exclusion_files
        if eval_exclusion_files is not None
        else tuple(p for p in exclusion_files if "sft_val" not in str(p))
    )
    eval_only_games, eval_only_fens = load_v1_1_exclusion_sets(
        exclusion_files=val_eval_files,
        root=root,
        strict=True,
    )

    # 1. Rebuild sft_v1_1_val.jsonl and verify zero overlap with eval splits
    val_src = _resolve_path("data/processed/sft_val.jsonl", root=root)
    val_rows: list[dict[str, Any]] = []
    if val_src.is_file():
        for idx, rec in enumerate(_read_jsonl(val_src), 1):
            if rec.get("eval_before") is None:
                continue
            try:
                rebuilt = _rebuild_compact_record(rec, drop_evals=True)
            except Exception as exc:
                LOGGER.warning("Skipped val record: %s", exc)
                continue
            if not rebuilt.get("id"):
                rebuilt["id"] = f"sft_val_v1_1_{idx:04d}"
            comment = str(rebuilt.get("comment") or rebuilt.get("explanation") or "").strip()
            if not comment:
                continue
            rebuilt["explanation"] = comment
            rebuilt["assistant_response"] = f"<think>\n\n</think>\n\n{comment}"
            rebuilt["thinking_mode"] = "off"
            val_rows.append(rebuilt)
    verify_zero_contamination(val_rows, eval_only_games, eval_only_fens, "sft_v1_1_val")
    val_out = out_dir / "sft_v1_1_val.jsonl"
    _write_jsonl(val_out, val_rows)

    # 2. Rebuild rft_prompts_v1_1.jsonl from teacher_prompts.jsonl (+ top-up from rl_prompts.jsonl)
    rft_rows: list[dict[str, Any]] = []
    rft_seen_fens: set[str] = set(excluded_fens)
    rft_seen_ids: set[str] = set()
    rft_game_ids: set[str] = set()
    rft_skipped_contam = 0
    rft_errors = 0

    teacher_src = _resolve_path("data/processed/teacher_prompts.jsonl", root=root)
    if teacher_src.is_file():
        for rec in _read_jsonl(teacher_src):
            if len(rft_rows) >= rft_target:
                break
            gid = str(rec.get("game_id") or "").strip()
            rec_id = str(rec.get("id") or "").strip()
            fen_norm = normalize_fen(str(rec.get("fen") or ""))
            if (gid and gid in excluded_games) or (fen_norm in rft_seen_fens) or (rec_id and rec_id in rft_seen_ids):
                rft_skipped_contam += 1
                continue
            if rec.get("eval_before") is None:
                continue
            try:
                rebuilt = _rebuild_compact_record(rec, drop_evals=True)
            except Exception as exc:
                rft_errors += 1
                LOGGER.warning("Skipped teacher prompt %s: %s", rec.get("id"), exc)
                continue
            rft_seen_fens.add(fen_norm)
            if rec_id:
                rft_seen_ids.add(rec_id)
            if gid:
                rft_game_ids.add(gid)
            rft_rows.append(rebuilt)

    rl_v1_src = _resolve_path("data/processed/rl_prompts.jsonl", root=root)
    rl_v1_pool: list[dict[str, Any]] = []
    if rl_v1_src.is_file():
        rl_v1_pool = _read_jsonl(rl_v1_src)
        rng.shuffle(rl_v1_pool)

    # Top up RFT prompts if contamination filtering dropped rows below rft_target
    if len(rft_rows) < rft_target and rl_v1_pool:
        for rec in rl_v1_pool:
            if len(rft_rows) >= rft_target:
                break
            gid = str(rec.get("game_id") or "").strip()
            rec_id = str(rec.get("id") or "").strip()
            fen_norm = normalize_fen(str(rec.get("fen") or ""))
            if (gid and gid in excluded_games) or (fen_norm in rft_seen_fens) or (rec_id and rec_id in rft_seen_ids):
                continue
            if rec.get("eval_before") is None:
                continue
            try:
                rebuilt = _rebuild_compact_record(rec, drop_evals=True)
            except Exception:
                rft_errors += 1
                continue
            rft_seen_fens.add(fen_norm)
            if rec_id:
                rft_seen_ids.add(rec_id)
            if gid:
                rft_game_ids.add(gid)
            rft_rows.append(rebuilt)

    verify_zero_contamination(rft_rows, excluded_games, excluded_fens, "rft_prompts_v1_1")
    rft_out = out_dir / "rft_prompts_v1_1.jsonl"
    _write_jsonl(rft_out, rft_rows)

    # 3. Rebuild rl_prompts_v1_1.jsonl: game-disjoint from RFT and curated by difficulty
    rl_candidates: list[dict[str, Any]] = []
    rl_seen_fens: set[str] = set(excluded_fens)
    rl_errors = 0

    for rec in rl_v1_pool:
        gid = str(rec.get("game_id") or "").strip()
        fen_norm = normalize_fen(str(rec.get("fen") or ""))
        if (
            (gid and (gid in excluded_games or gid in rft_game_ids))
            or (fen_norm in rft_seen_fens)
            or (fen_norm in rl_seen_fens)
        ):
            continue
        if rec.get("eval_before") is None:
            continue
        try:
            rebuilt = _rebuild_compact_record(rec, drop_evals=True)
        except Exception:
            rl_errors += 1
            continue
        rl_seen_fens.add(fen_norm)
        rebuilt["difficulty_priority"] = _rl_difficulty_priority(rebuilt)
        rl_candidates.append(rebuilt)

    # Curate: prioritize hard tactical/positional errors (bucket 0), then bucket 1, then bucket 2
    buckets: dict[int, list[dict[str, Any]]] = {0: [], 1: [], 2: []}
    for cand in rl_candidates:
        buckets[int(cand["difficulty_priority"])].append(cand)
    for b_list in buckets.values():
        rng.shuffle(b_list)

    # Target ~60% bucket 0 (hard/tactical), ~30% bucket 1 (positional/explain_position), ~10% bucket 2
    rl_rows: list[dict[str, Any]] = []
    quotas = [
        (0, int(rl_target * 0.60)),
        (1, int(rl_target * 0.30)),
        (2, rl_target - int(rl_target * 0.60) - int(rl_target * 0.30)),
    ]
    used_ids: set[int] = set()
    for b_key, quota in quotas:
        for cand in buckets[b_key][:quota]:
            rl_rows.append(cand)
            used_ids.add(id(cand))

    # Fill any remaining shortfall from leftover buckets in priority order
    if len(rl_rows) < rl_target:
        for b_key in (0, 1, 2):
            for cand in buckets[b_key]:
                if len(rl_rows) >= rl_target:
                    break
                if id(cand) not in used_ids:
                    rl_rows.append(cand)
                    used_ids.add(id(cand))

    rng.shuffle(rl_rows)
    for idx, row in enumerate(rl_rows):
        row["rl_v1_1_index"] = idx

    verify_zero_contamination(rl_rows, excluded_games, excluded_fens, "rl_prompts_v1_1")
    rl_game_ids = {str(r.get("game_id") or "").strip() for r in rl_rows if r.get("game_id")}
    rl_game_overlap = len(rl_game_ids & rft_game_ids)
    rl_out = out_dir / "rl_prompts_v1_1.jsonl"
    _write_jsonl(rl_out, rl_rows)

    # 4. Rebuild sft_human_v1_1_train.jsonl (FEN/game disjoint from eval, RFT, and RL)
    human_src = _resolve_path("data/processed/sft_train.jsonl", root=root)
    human_rows: list[dict[str, Any]] = []
    human_seen_fens: set[str] = set(excluded_fens) | set(rft_seen_fens) | set(rl_seen_fens)
    human_excluded_games: set[str] = set(excluded_games) | rft_game_ids | rl_game_ids
    human_pass_v3 = 0
    human_errors = 0
    human_dupes_skipped = 0
    if human_src.is_file():
        for rec in _read_jsonl(human_src):
            gid = str(rec.get("game_id") or "").strip()
            fen_norm = normalize_fen(str(rec.get("fen") or ""))
            if (gid and gid in human_excluded_games) or (fen_norm in human_seen_fens):
                human_dupes_skipped += 1
                continue
            if rec.get("eval_before") is None:
                continue
            try:
                rebuilt = _rebuild_compact_record(rec, drop_evals=True)
            except Exception:
                human_errors += 1
                continue
            comment = str(rebuilt.get("comment") or "").strip()
            if not comment:
                continue
            res = compute_reward(
                text=comment,
                fen=str(rebuilt["fen"]),
                level=str(rebuilt.get("level", "club")),
                detail=str(rebuilt.get("detail", "short")),
                verdict=rebuilt.get("verdict"),
                move_uci=rebuilt.get("move_uci"),
                best_move_san=str(rebuilt.get("best_move_san") or ""),
                facts=rebuilt.get("facts", []),
                prompt_text=rebuilt.get("user_message", ""),
                reward_version="v3",
            )
            human_seen_fens.add(fen_norm)
            if not rebuilt.get("id"):
                rebuilt["id"] = f"human_v1_1_{len(human_rows) + 1:05d}"
            rebuilt["explanation"] = comment
            rebuilt["assistant_response"] = f"<think>\n\n</think>\n\n{comment}"
            rebuilt["thinking_mode"] = "off"
            rebuilt["reward_v3"] = round(res.reward, 4)
            rebuilt["passed_all_hard_v3"] = bool(res.passed_all_hard)
            if res.passed_all_hard:
                human_pass_v3 += 1
            human_rows.append(rebuilt)

    verify_zero_contamination(human_rows, excluded_games, excluded_fens, "sft_human_v1_1_train")
    human_out = out_dir / "sft_human_v1_1_train.jsonl"
    _write_jsonl(human_out, human_rows)

    summary = {
        "zero_contamination_verified": True,
        "excluded_games_count": len(excluded_games),
        "excluded_fens_count": len(excluded_fens),
        "rft_rl_shared_game_ids": rl_game_overlap,
        "sft_v1_1_val": {
            "path": str(val_out),
            **_summarize_split(val_rows),
        },
        "rft_prompts_v1_1": {
            "path": str(rft_out),
            "skipped_contamination_or_dupes": rft_skipped_contam,
            "rebuild_errors": rft_errors,
            **_summarize_split(rft_rows),
        },
        "rl_prompts_v1_1": {
            "path": str(rl_out),
            "rebuild_errors": rl_errors,
            "difficulty_buckets": dict(Counter(int(r["difficulty_priority"]) for r in rl_rows)),
            **_summarize_split(rl_rows),
        },
        "sft_human_v1_1_train": {
            "path": str(human_out),
            "passed_all_hard_v3": human_pass_v3,
            "pass_rate_v3_pct": round(100.0 * human_pass_v3 / max(1, len(human_rows)), 1),
            "skipped_dupes_or_rft_overlap": human_dupes_skipped,
            "rebuild_errors": human_errors,
            **_summarize_split(human_rows),
        },
    }
    return summary


def main() -> None:
    """Parse CLI arguments and rebuild all v1.1 datasets locally."""
    parser = argparse.ArgumentParser(
        description="Rebuild Second v1.1 RFT, RL, validation, and human SFT datasets."
    )
    parser.add_argument(
        "--rft-target",
        type=int,
        default=8000,
        help="Target number of RFT synthesis prompts (default: 8000).",
    )
    parser.add_argument(
        "--rl-target",
        type=int,
        default=6000,
        help="Target number of GRPO RL prompts (default: 6000).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Random seed for deterministic sampling (default: 42).",
    )
    parser.add_argument(
        "--output-dir",
        type=str,
        default=None,
        help="Output directory path (default: data/processed).",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

    summary = build_all_v1_1_datasets(
        output_dir=args.output_dir,
        rft_target=args.rft_target,
        rl_target=args.rl_target,
        seed=args.seed,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
