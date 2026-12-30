"""Recompute the results of a blind review of two models from its labels.

Usage: python eval/score_blind_review.py eval/results/second-1.2/reviews/*.jsonl
"""

from __future__ import annotations

import json
import sys
from math import comb
from pathlib import Path
from typing import Any

SIDES = ("old", "new")


def chance(only_old: int, only_new: int) -> float:
    """Return the probability of a difference this large or larger if both models were equally good (sign test)."""
    n = only_old + only_new
    tail = sum(comb(n, i) for i in range(max(only_old, only_new), n + 1)) / 2**n
    return min(1.0, 2 * tail)


def score(rows: list[dict[str, Any]]) -> dict[str, dict[str, float]]:
    """Count texts per model for each question. The chance value compares only positions where the models differ."""
    questions = {
        "false claim": lambda r, s: any(x["label"] == "false" for x in r[s]),
        "serious false claim": lambda r, s: any(x["label"] == "false" and x["serious"] for x in r[s]),
        "gives the real reason": lambda r, s: r["reason_ok"][s],
        "preferred": lambda r, s: r["preferred"] == s,
    }
    result = {}
    for name, answer in questions.items():
        pairs = [(bool(answer(r, "old")), bool(answer(r, "new"))) for r in rows]
        result[name] = {
            "old": sum(old for old, _ in pairs),
            "new": sum(new for _, new in pairs),
            "chance": chance(sum(old and not new for old, new in pairs), sum(new and not old for old, new in pairs)),
        }
    return result


def false_sentences(rows: list[dict[str, Any]]) -> dict[str, tuple[int, int]]:
    """Return the number of false sentences and of all sentences per model."""
    labels = {s: [x["label"] for r in rows for x in r[s]] for s in SIDES}
    return {s: (labels[s].count("false"), len(labels[s])) for s in SIDES}


def main() -> None:
    """Print one table per file."""
    for path in map(Path, sys.argv[1:]):
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        print(f"\n{path.stem}: {len(rows)} positions\n{'texts':24}{'old':>5}{'new':>5}  chance")
        for name, r in score(rows).items():
            print(f"{name:24}{r['old']:5}{r['new']:5}  {r['chance']:.2%}")
        counts = "   ".join(f"{side} {false} of {n} ({false / n:.0%})" for side, (false, n) in false_sentences(rows).items())
        print(f"false sentences: {counts}")


if __name__ == "__main__":
    main()
