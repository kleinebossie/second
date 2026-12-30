"""Tests for the blind review score."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from eval.score_blind_review import chance, false_sentences, score

REVIEWS = Path(__file__).parent / "results/second-1.2/reviews"


def test_chance_is_a_two_sided_sign_test() -> None:
    """Equal counts are pure chance, and 6 against 0 has a chance of 2 in 64."""
    assert chance(5, 5) == 1.0
    assert chance(0, 0) == 1.0
    assert chance(6, 0) == pytest.approx(2 / 64)


def test_published_labels_give_the_published_numbers() -> None:
    """The labels of run 4 give the numbers in docs/TRAINING_1_2.md."""
    rows = [json.loads(line) for line in (REVIEWS / "0.8b-run4.jsonl").read_text(encoding="utf-8").splitlines()]
    result = score(rows)
    assert [(r["old"], r["new"]) for r in result.values()] == [(32, 12), (24, 5), (43, 45), (6, 34)]
    assert false_sentences(rows) == {"old": (48, 298), "new": (12, 202)}
