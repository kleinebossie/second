"""Assemble deduplicated v1.1 SFT training and validation sets.

This module combines Reward-v3-verified open-weight RFT outputs with gold human rows.
It removes exact duplicates, near-duplicate 3-gram matches, and repetitive openers.
It can split a game-disjoint, stratified v1.1 validation set for SFT loss tracking.
All docstrings follow ASD-STE100 Simplified Technical English.
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
import logging
from pathlib import Path
import random
import re
import sys
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from data.pipeline.splits import normalize_fen

LOGGER = logging.getLogger(__name__)

DEFAULT_HUMAN_PATH = Path("data/processed/sft_human_v1_1_train.jsonl")


def _normalize_text(text: str) -> str:
    """Convert text to lowercase and collapse whitespace for duplicate checks."""
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", "", text.lower())).strip()


def _opening_trigram(text: str) -> str:
    """Return the first three normalized words to cap repetitive openers."""
    words = _normalize_text(text).split()
    return " ".join(words[:3])


def _word_trigrams(text: str) -> set[str]:
    """Extract normalized word 3-grams for Jaccard near-duplicate filtering."""
    words = _normalize_text(text).split()
    if len(words) < 3:
        return {" ".join(words)} if words else set()
    return {" ".join(words[i : i + 3]) for i in range(len(words) - 2)}


def _is_near_duplicate(
    trigrams: set[str],
    existing_sets: list[set[str]],
    threshold: float = 0.70,
) -> bool:
    """Return True when Jaccard 3-gram overlap meets or exceeds threshold."""
    if not trigrams:
        return False
    size_a = len(trigrams)
    for other in existing_sets:
        size_b = len(other)
        # Fast length-ratio bound skips impossible Jaccard pairs
        if min(size_a, size_b) / max(size_a, size_b) < threshold:
            continue
        inter = len(trigrams & other)
        union = size_a + size_b - inter
        if union > 0 and (inter / union) >= threshold:
            return True
    return False


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    """Read all non-empty JSON objects from a JSONL file."""
    rows: list[dict[str, Any]] = []
    with open(path, "r", encoding="utf-8") as f:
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
        for rec in rows:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def _split_game_disjoint_val(
    records: list[dict[str, Any]],
    val_count: int,
    rng: random.Random,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Carve out a game-ID-disjoint validation slice proportional to stratum sizes.

    Allocate validation targets proportionally across (task, detail, level) strata
    with a small floor so rare slices keep most rows for training.
    """
    if val_count <= 0 or len(records) <= val_count:
        return records, []

    strata: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for rec in records:
        key = (
            str(rec.get("task", "explain_move")),
            str(rec.get("detail", "short")),
            str(rec.get("level", "club")),
        )
        strata.setdefault(key, []).append(rec)

    for grp in strata.values():
        rng.shuffle(grp)

    total = len(records)
    keys = sorted(strata.keys())
    targets: dict[tuple[str, str, str], int] = {}
    for k in keys:
        grp_len = len(strata[k])
        raw_share = int(round(val_count * (grp_len / total)))
        floor_k = min(4, max(1, grp_len // 10)) if val_count >= len(keys) else 0
        targets[k] = min(grp_len, max(floor_k, raw_share))

    # Adjust proportional quotas so sum(targets) == val_count
    while sum(targets.values()) > val_count:
        largest = max(keys, key=lambda k: targets[k])
        if targets[largest] <= 0:
            break
        targets[largest] -= 1
    while sum(targets.values()) < val_count:
        eligible = [k for k in keys if targets[k] < len(strata[k])]
        if not eligible:
            break
        pick = max(eligible, key=lambda k: (len(strata[k]) - targets[k]))
        targets[pick] += 1

    val_rows: list[dict[str, Any]] = []
    val_games: set[str] = set()
    val_ids: set[int] = set()

    for k in keys:
        needed = targets[k]
        taken = 0
        for cand in strata[k]:
            if taken >= needed or len(val_rows) >= val_count:
                break
            gid = str(cand.get("game_id") or "").strip()
            if gid and gid in val_games:
                continue
            val_rows.append(cand)
            val_ids.add(id(cand))
            if gid:
                val_games.add(gid)
            taken += 1

    # Top up if shared game IDs prevented a stratum from meeting its quota
    if len(val_rows) < val_count:
        for k in sorted(keys, key=lambda kk: len(strata[kk]), reverse=True):
            for cand in strata[k]:
                if len(val_rows) >= val_count:
                    break
                if id(cand) in val_ids:
                    continue
                gid = str(cand.get("game_id") or "").strip()
                if gid and gid in val_games:
                    continue
                val_rows.append(cand)
                val_ids.add(id(cand))
                if gid:
                    val_games.add(gid)

    train_rows = [
        rec
        for rec in records
        if id(rec) not in val_ids
        and (not str(rec.get("game_id") or "").strip() or str(rec.get("game_id")).strip() not in val_games)
    ]
    return train_rows, val_rows


def build_v1_1_sft_mix(
    rft_verified_path: Path | str,
    output_path: Path | str,
    human_data_path: Path | str | None = DEFAULT_HUMAN_PATH,
    *,
    val_output_path: Path | str | None = None,
    val_count: int = 200,
    max_rft: int = 6000,
    max_human: int = 150,
    min_human_reward: float = 0.65,
    max_opener_share: float = 0.04,
    near_dup_threshold: float = 0.70,
    seed: int = 42,
) -> dict[str, Any]:
    """Combine verified RFT outputs with gold Reward-v3 human comments.

    Sort RFT records by descending Reward v3 score and deduplicate by FEN and text.
    If val_output_path is set, hold out a game-disjoint stratified validation split
    before applying training opener caps and near-duplicate filters.
    Apply the three-word opener cap to both RFT and human training rows.
    """
    rng = random.Random(seed)
    rft_path = Path(rft_verified_path)
    out_path = Path(output_path)

    rft_raw = _read_jsonl(rft_path)
    rft_raw.sort(
        key=lambda r: (
            float(r.get("reward", 0.0)),
            1 if r.get("has_positional_fact") else 0,
        ),
        reverse=True,
    )

    # First pass: exact text + FEN dedup before carving out game-disjoint validation
    unique_rft: list[dict[str, Any]] = []
    pre_seen_fens: set[str] = set()
    pre_seen_texts: set[str] = set()
    dropped_dupes = 0
    for rec in rft_raw:
        expl = str(rec.get("explanation") or rec.get("comment") or "").strip()
        if not expl:
            continue
        norm_txt = _normalize_text(expl)
        fen_norm = normalize_fen(str(rec.get("fen") or ""))
        if norm_txt in pre_seen_texts or (fen_norm and fen_norm in pre_seen_fens):
            dropped_dupes += 1
            continue
        pre_seen_texts.add(norm_txt)
        if fen_norm:
            pre_seen_fens.add(fen_norm)
        clean = dict(rec)
        clean["explanation"] = expl
        clean["comment"] = expl
        clean["assistant_response"] = f"<think>\n\n</think>\n\n{expl}"
        clean["thinking_mode"] = "off"
        clean["mix_source"] = "rft_verified"
        unique_rft.append(clean)

    val_rows: list[dict[str, Any]] = []
    val_games: set[str] = set()
    val_fens: set[str] = set()
    val_texts: set[str] = set()
    resolved_val_output: str | None = None
    train_rft_pool = unique_rft
    if val_output_path is not None and val_count > 0:
        train_rft_pool, val_rows = _split_game_disjoint_val(unique_rft, val_count, rng)
        val_p = Path(val_output_path)
        if val_rows:
            val_games = {str(r.get("game_id") or "").strip() for r in val_rows if r.get("game_id")}
            val_fens = {normalize_fen(str(r.get("fen") or "")) for r in val_rows if r.get("fen")}
            val_texts = {_normalize_text(str(r["explanation"])) for r in val_rows}
            _write_jsonl(val_p, val_rows)
            resolved_val_output = str(val_p)
        else:
            if val_p.is_file() and val_p.stat().st_size == 0:
                val_p.unlink()
            LOGGER.warning(
                "Skipped writing empty validation file (%d unique RFT rows <= val_count %d).",
                len(unique_rft),
                val_count,
            )

    # Second pass: opener diversity + 3-gram near-duplicate filter on training pool only
    effective_rft_cap = min(max_rft, len(train_rft_pool)) if train_rft_pool else max_rft
    max_per_opener = max(1, int(effective_rft_cap * max_opener_share))

    seen_fens: set[str] = set(val_fens)
    seen_texts: set[str] = set(val_texts)
    trigram_index: dict[str, list[set[str]]] = {}
    opener_counts: Counter[str] = Counter()

    kept_rft: list[dict[str, Any]] = []
    dropped_near_dupes = 0
    dropped_opener_cap = 0

    for clean in train_rft_pool:
        if len(kept_rft) >= max_rft:
            break
        expl = str(clean["explanation"])
        norm_txt = _normalize_text(expl)
        fen_norm = normalize_fen(str(clean.get("fen") or ""))
        opener = _opening_trigram(expl)
        if opener and opener_counts[opener] >= max_per_opener:
            dropped_opener_cap += 1
            continue
        bucket_key = f"{clean.get('task', 'explain_move')}:{clean.get('detail', 'short')}"
        tgrams = _word_trigrams(expl)
        bucket_sets = trigram_index.setdefault(bucket_key, [])
        if _is_near_duplicate(tgrams, bucket_sets, threshold=near_dup_threshold):
            dropped_near_dupes += 1
            continue

        seen_texts.add(norm_txt)
        if fen_norm:
            seen_fens.add(fen_norm)
        if opener:
            opener_counts[opener] += 1
        bucket_sets.append(tgrams)
        kept_rft.append(clean)

    kept_human: list[dict[str, Any]] = []
    human_dropped_opener = 0
    if human_data_path and max_human > 0:
        h_path = Path(human_data_path)
        if not h_path.is_file() and (PROJECT_ROOT / h_path).is_file():
            h_path = PROJECT_ROOT / h_path
        if h_path.is_file():
            human_raw = _read_jsonl(h_path)
            eligible = [
                r
                for r in human_raw
                if r.get("passed_all_hard_v3") is True
                and float(r.get("reward_v3", 0.0)) >= min_human_reward
            ]
            eligible.sort(key=lambda r: float(r.get("reward_v3", 0.0)), reverse=True)
            for rec in eligible:
                if len(kept_human) >= max_human:
                    break
                gid = str(rec.get("game_id") or "").strip()
                if gid and gid in val_games:
                    continue
                expl = str(rec.get("explanation") or rec.get("comment") or "").strip()
                if not expl:
                    continue
                norm_txt = _normalize_text(expl)
                fen_norm = normalize_fen(str(rec.get("fen") or ""))
                if norm_txt in seen_texts or (fen_norm and fen_norm in seen_fens):
                    continue
                opener = _opening_trigram(expl)
                if opener and opener_counts[opener] >= max_per_opener:
                    human_dropped_opener += 1
                    continue
                bucket_key = f"{rec.get('task', 'explain_move')}:{rec.get('detail', 'short')}"
                tgrams = _word_trigrams(expl)
                bucket_sets = trigram_index.setdefault(bucket_key, [])
                if _is_near_duplicate(tgrams, bucket_sets, threshold=near_dup_threshold):
                    continue

                seen_texts.add(norm_txt)
                if fen_norm:
                    seen_fens.add(fen_norm)
                if opener:
                    opener_counts[opener] += 1
                bucket_sets.append(tgrams)

                clean = dict(rec)
                clean["explanation"] = expl
                clean["comment"] = expl
                clean["assistant_response"] = f"<think>\n\n</think>\n\n{expl}"
                clean["thinking_mode"] = "off"
                clean["mix_source"] = "gold_human"
                kept_human.append(clean)

    combined = kept_rft + kept_human
    rng.shuffle(combined)
    _write_jsonl(out_path, combined)

    stats = {
        "output_path": str(out_path),
        "val_output_path": resolved_val_output,
        "val_examples": len(val_rows),
        "total_examples": len(combined),
        "rft_examples": len(kept_rft),
        "human_examples": len(kept_human),
        "max_per_opener": max_per_opener,
        "rft_dropped_duplicates": dropped_dupes,
        "rft_dropped_near_duplicates": dropped_near_dupes,
        "rft_dropped_opener_cap": dropped_opener_cap,
        "human_dropped_opener_cap": human_dropped_opener,
        "top_openers": opener_counts.most_common(5),
    }
    LOGGER.info("Built v1.1 SFT mix: %s", json.dumps(stats))
    return stats


def main() -> None:
    """Parse CLI arguments and assemble a deduplicated v1.1 SFT training file."""
    parser = argparse.ArgumentParser(
        description="Combine verified v1.1 RFT examples with gold Reward-v3 human comments."
    )
    parser.add_argument("--rft-verified", required=True, help="Verified RFT JSONL path.")
    parser.add_argument("--output", required=True, help="Output SFT training JSONL path.")
    parser.add_argument(
        "--val-output",
        default=None,
        help="Output path for a game-disjoint stratified v1.1 validation split.",
    )
    parser.add_argument(
        "--val-count",
        type=int,
        default=200,
        help="Target validation rows when --val-output is set (default: 200).",
    )
    parser.add_argument(
        "--human-data",
        default=str(DEFAULT_HUMAN_PATH),
        help="Rebuilt human SFT JSONL path.",
    )
    parser.add_argument("--max-rft", type=int, default=6000, help="Maximum RFT examples.")
    parser.add_argument("--max-human", type=int, default=150, help="Maximum gold human examples.")
    parser.add_argument(
        "--min-human-reward",
        type=float,
        default=0.65,
        help="Minimum Reward v3 score for gold human examples.",
    )
    parser.add_argument(
        "--max-opener-share",
        type=float,
        default=0.04,
        help="Maximum share of examples sharing one three-word opening phrase.",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed.")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

    stats = build_v1_1_sft_mix(
        rft_verified_path=args.rft_verified,
        output_path=args.output,
        human_data_path=args.human_data,
        val_output_path=args.val_output,
        val_count=args.val_count,
        max_rft=args.max_rft,
        max_human=args.max_human,
        min_human_reward=args.min_human_reward,
        max_opener_share=args.max_opener_share,
        seed=args.seed,
    )
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
