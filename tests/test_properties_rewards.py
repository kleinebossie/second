"""Hypothesis property-based tests for the Second reward engine (v1 to v4).

Fuzzes `compute_reward`, `compute_length_multiplier`, and `compute_graded_hard_penalty`
with arbitrary completion strings to prove crash freedom, bounded outputs, hard-fail
separation, and monotonic check-set containment (`v1 < v2 < v3`).
"""

from __future__ import annotations

import math

import chess
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from core.python.prompt import build_user_message
from rewards.checks import CheckResult
from rewards.claim_check import ClaimResult
from rewards.scorer import (
    FATAL_HALLUCINATION_CHECKS,
    STYLE_FORMAT_CHECKS,
    VALID_REWARD_VERSIONS,
    compute_graded_hard_penalty,
    compute_length_multiplier,
    compute_reward,
)

SAMPLE_FEN = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4"
SAMPLE_EVAL_BEFORE = {
    "fen": SAMPLE_FEN,
    "pvs": [
        {"score": {"type": "cp", "value": 25}, "moves": ["d2d3", "f8c5", "c2c3"]},
        {"score": {"type": "cp", "value": 15}, "moves": ["f3g5", "d7d5", "e4d5"]},
    ],
}
SAMPLE_EVAL_AFTER = {
    "fen": "r1bqkb1r/pppp1ppp/2n2n2/4p1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 5 4",
    "pvs": [{"score": {"type": "cp", "value": 15}, "moves": ["d7d5", "e4d5", "c6a5"]}],
}
SAMPLE_FACTS = [
    "Ng5 attacks the pawn on f7 together with the bishop on c4.",
    "After Ng5, Black's best reply is d5.",
    "Material: equal.",
    "Phase: opening.",
]
SAMPLE_PROMPT = build_user_message(
    task="explain_move",
    level="club",
    detail="short",
    fen=SAMPLE_FEN,
    eval_before=SAMPLE_EVAL_BEFORE,
    eval_after=SAMPLE_EVAL_AFTER,
    move_uci="f3g5",
    facts=SAMPLE_FACTS,
)

FUZZ_COMPLETIONS = st.one_of(
    st.text(min_size=0, max_size=400),
    st.from_regex(r"[A-Za-z0-9 .,!?\-\+\*#:\n]{0,250}", fullmatch=True),
    st.sampled_from(
        [
            "",
            "   ",
            "Ng5 attacks the pawn on f7 together with the bishop on c4, putting immediate pressure on Black. Black should answer with d5 to blunt the diagonal.",
            "I played Ng5 because I wanted to attack f7 and win the game quickly.",
            "**Bold markdown** with +0.25 centipawns and stockfish eval!",
            "e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6 dxc6 bxc6",
            "Qxh7# forces checkmate on h7 immediately after the illegal move Ke9.",
            "This move improves the position and develops a piece nicely.",
        ]
    ),
)


@pytest.mark.property
@given(
    text=FUZZ_COMPLETIONS,
    level=st.sampled_from(["beginner", "club"]),
    detail=st.sampled_from(["short", "long"]),
    verdict=st.sampled_from(["Best", "Only move", "Good", "Inaccuracy", "Mistake", "Blunder", None]),
    version=st.sampled_from(VALID_REWARD_VERSIONS),
)
@settings(max_examples=120, deadline=None)
def test_compute_reward_invariants_under_fuzzing(
    text: str,
    level: str,
    detail: str,
    verdict: str | None,
    version: str,
) -> None:
    """Reward computation never crashes, always stays in [-1, 1], and separates hard fails from passes."""
    res = compute_reward(
        text=text,
        fen=SAMPLE_FEN,
        level=level,
        detail=detail,
        verdict=verdict,
        move_uci="f3g5",
        best_move_san="d3",
        facts=SAMPLE_FACTS,
        prompt_text=SAMPLE_PROMPT,
        reward_version=version,
        claims=ClaimResult(1, (), ()),
    )

    assert math.isfinite(res.reward)
    assert -1.0 <= res.reward <= 1.0
    assert res.passed_all_hard == all(chk.passed for chk in res.hard_checks.values())

    if res.passed_all_hard:
        assert res.reward >= 0.0, f"Passing completion had negative reward: {res.reward}"
    else:
        assert res.reward < 0.0, f"Failing completion had non-negative reward: {res.reward}"

    for name, val in res.soft_scores.items():
        assert math.isfinite(val), f"Non-finite soft score {name}: {val}"
        assert 0.0 <= val <= 1.0, f"Soft score {name} out of [0, 1]: {val}"


@pytest.mark.property
@given(
    text=st.text(min_size=0, max_size=500),
    detail=st.sampled_from(["short", "long"]),
)
@settings(max_examples=100, deadline=None)
def test_length_multiplier_bounds(text: str, detail: str) -> None:
    """Length multiplier is always strictly within [0.2, 1.0]."""
    mult = compute_length_multiplier(text, detail)
    assert math.isfinite(mult)
    assert 0.2 <= mult <= 1.0


@pytest.mark.property
@given(
    fatal_fails=st.sets(st.sampled_from(sorted(FATAL_HALLUCINATION_CHECKS))),
    style_fails=st.sets(st.sampled_from(sorted(STYLE_FORMAT_CHECKS))),
)
@settings(max_examples=100, deadline=None)
def test_graded_hard_penalty_separation_and_bounds(
    fatal_fails: set[str],
    style_fails: set[str],
) -> None:
    """Zero failures gives 0.0; any failure gives strictly negative penalty in [-1.0, -0.35]."""
    all_checks = FATAL_HALLUCINATION_CHECKS | STYLE_FORMAT_CHECKS
    results = {
        name: CheckResult(passed=(name not in fatal_fails and name not in style_fails), reason="")
        for name in all_checks
    }
    penalty = compute_graded_hard_penalty(results)
    if not fatal_fails and not style_fails:
        assert penalty == 0.0
    else:
        assert -1.0 <= penalty <= -0.35


@pytest.mark.property
@given(text=FUZZ_COMPLETIONS)
@settings(max_examples=60, deadline=None)
def test_reward_version_check_containment(text: str) -> None:
    """Reward versions form a strict superseding hierarchy: v1 checks < v2 checks < v3 checks."""
    r1 = compute_reward(text=text, fen=SAMPLE_FEN, move_uci="f3g5", facts=SAMPLE_FACTS, prompt_text=SAMPLE_PROMPT, reward_version="v1")
    r2 = compute_reward(text=text, fen=SAMPLE_FEN, move_uci="f3g5", facts=SAMPLE_FACTS, prompt_text=SAMPLE_PROMPT, reward_version="v2")
    r3 = compute_reward(text=text, fen=SAMPLE_FEN, move_uci="f3g5", facts=SAMPLE_FACTS, prompt_text=SAMPLE_PROMPT, reward_version="v3")

    assert set(r1.hard_checks) < set(r2.hard_checks) < set(r3.hard_checks)
    if r3.passed_all_hard:
        assert r2.passed_all_hard
        assert r1.passed_all_hard


def test_length_multiplier_exact_knots_and_ramps() -> None:
    """Pin all short and long piecewise-linear knots so length-collapse regressions fail immediately."""
    def prose(n: int) -> str:
        return " ".join(["chess"] * n)

    # Short mode: <=15 -> 0.2, 25 -> 0.6, 35..75 -> 1.0, >=110 -> 0.3
    assert compute_length_multiplier(prose(5), "short") == pytest.approx(0.2)
    assert compute_length_multiplier(prose(15), "short") == pytest.approx(0.2)
    assert compute_length_multiplier(prose(25), "short") == pytest.approx(0.6)
    assert compute_length_multiplier(prose(35), "short") == pytest.approx(1.0)
    assert compute_length_multiplier(prose(75), "short") == pytest.approx(1.0)
    assert compute_length_multiplier(prose(110), "short") == pytest.approx(0.3)
    assert compute_length_multiplier(prose(160), "short") == pytest.approx(0.3)

    # Long mode: <=40 -> 0.2, 65 -> 0.6, 90..180 -> 1.0, >=240 -> 0.3
    assert compute_length_multiplier(prose(20), "long") == pytest.approx(0.2)
    assert compute_length_multiplier(prose(40), "long") == pytest.approx(0.2)
    assert compute_length_multiplier(prose(65), "long") == pytest.approx(0.6)
    assert compute_length_multiplier(prose(90), "long") == pytest.approx(1.0)
    assert compute_length_multiplier(prose(180), "long") == pytest.approx(1.0)
    assert compute_length_multiplier(prose(240), "long") == pytest.approx(0.3)


def test_unknown_reward_version_raises() -> None:
    """Invalid reward_version fails loudly instead of silently falling back."""
    with pytest.raises(ValueError, match="Unknown reward_version"):
        compute_reward(text="Good move.", fen=chess.STARTING_FEN, reward_version="v99")
