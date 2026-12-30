"""Tests for Reward v4 and the bridge to the claim check."""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

import pytest

from rewards.api import score_completion
from rewards.claim_check import DEFAULT_SCRIPT, ClaimChecker, ClaimCheckStoppedError, ClaimResult
from rewards.scorer import (
    V4_WEIGHTS,
    compute_claim_penalty,
    compute_reward,
    compute_v4_length_multiplier,
    score_v4_better_move,
)
from rewards.substance import score_substance
from training.grpo_data import MonitoredGRPOReward

FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
FACTS = ["e4 gives White more central space.", "Material: equal.", "Phase: opening."]
TEXT = "The move e4 is a strong start. It takes space in the center and opens lines for the queen and the bishop on f1. Material is equal here."
ENGINE = {
    "fen": FEN,
    "move_uci": "e2e4",
    "eval_before": {"fen": FEN, "pvs": [{"score": {"type": "cp", "value": 30}, "moves": ["e2e4", "e7e5"]}]},
    "eval_after": {
        "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        "pvs": [{"score": {"type": "cp", "value": 30}, "moves": ["e7e5", "g1f3"]}],
    },
    "facts": FACTS,
    "verdict": "Best",
}
PROMPT = (
    f"task: explain_move\nlevel: club\ndetail: short\n\nFEN: {FEN}\nWhite to move, move 1.\nMove played: e4.\n"
    "Verdict: Best.\nBest move: e4.\nBest line: e4 e5.\nFacts:\n" + "\n".join(f"- {f}" for f in FACTS)
)
CLEAN = ClaimResult(3, (), ())
# CI and scripts/verify.py build the check and set this, so that these tests cannot be skipped there
needs_node = pytest.mark.skipif(
    not os.environ.get("SECOND_REQUIRE_CLAIM_CHECK") and (not DEFAULT_SCRIPT.is_file() or shutil.which("node") is None),
    reason="claim check is not built",
)


def _reward(claims: ClaimResult | None, text: str = TEXT):
    return compute_reward(
        text=text, fen=FEN, verdict="Best", move_uci="e2e4", best_move_san="e4", facts=FACTS, reward_version="v4", claims=claims
    )


def test_v4_needs_claims() -> None:
    """Never score v4 silently without the claim check."""
    with pytest.raises(ValueError):
        _reward(None)
    with pytest.raises(ValueError):
        score_completion(PROMPT, TEXT, reward_version="v4")


def test_each_false_sentence_costs_more() -> None:
    """A clean text earns a positive reward, and each false sentence lowers it."""
    one = _reward(ClaimResult(3, ("a",), ("material",)))
    two = _reward(ClaimResult(3, ("a", "b"), ("material", "file")))
    assert _reward(CLEAN).reward > 0 > one.reward > two.reward
    assert not one.hard_checks["claim_check"].passed
    assert compute_claim_penalty(0) == 0


def test_v4_does_not_force_positional_facts() -> None:
    """Forcing a positional idea made models invent reasons."""
    assert "positional_grounding" not in _reward(CLEAN).hard_checks


@pytest.mark.parametrize(("words", "detail", "full"), [(40, "short", True), (85, "short", False), (80, "long", True), (12, "short", False)])
def test_v4_length_bands(words: int, detail: str, full: bool) -> None:
    """Short texts get the full score at 30 to 65 words, long ones at 60 to 120."""
    assert (compute_v4_length_multiplier("word " * words, detail) == 1.0) is full


def test_substance_wants_the_reason_and_not_empty_sentences() -> None:
    """Naming the reply is not enough: say what it does."""
    facts = ["After Nd2, White's best reply is Qh3.", "Qh3 attacks the pawn on h7.", "Best move Nxe5 captures the knight on e5."]
    concrete = "The move Nd2 lets White play Qh3, which attacks the h7 pawn. Better is Nxe5, which takes the knight."
    vague = "The move Nd2 lets White play Qh3. This weakens Black's position and lowers winning chances. The best move is Nxe5."
    assert score_substance(concrete, facts) == 1.0
    assert score_substance(vague, facts) == 0.0
    assert score_substance("The position is equal.", ["Material: equal."]) == 1.0


def test_v4_weights_sum_to_one() -> None:
    """The reward streams assume a total of 1.0."""
    assert sum(V4_WEIGHTS.values()) == pytest.approx(1.0)


@needs_node
def test_claim_check_finds_false_material() -> None:
    """The real check flags a wrong material claim and keeps the true text."""
    checker = ClaimChecker()
    try:
        clean, wrong = checker.check(ENGINE, [TEXT, "The move e4 is a strong start. White is up a queen."])
        assert clean.dropped == ()
        assert wrong.dropped == ("White is up a queen.",)
        with pytest.raises(RuntimeError):
            checker.check({**ENGINE, "fen": "nonsense"}, [TEXT])
        assert checker.check(ENGINE, [TEXT]) == [clean]
    finally:
        checker.close()


@needs_node
def test_claim_check_starts_again_after_a_crash() -> None:
    """One crash costs nothing. RL must not go on with rewards of a dead process."""
    checker = ClaimChecker()
    try:
        before = checker.check(ENGINE, [TEXT])
        checker._process.kill()
        assert checker.check(ENGINE, [TEXT]) == before
    finally:
        checker.close()


def test_claim_check_stops_when_it_keeps_failing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A process that never answers raises an error that training does not catch."""
    if shutil.which("node") is None:
        pytest.skip("needs Node")
    script = tmp_path / "hangs.mjs"
    script.write_text("setInterval(() => {}, 1000);")
    checker = ClaimChecker(script, timeout=0.5)
    try:
        with pytest.raises(ClaimCheckStoppedError):
            checker.check(ENGINE, [TEXT])
    finally:
        checker.close()

    def stopped(*args: object, **kwargs: object) -> None:
        raise ClaimCheckStoppedError("stopped")

    monkeypatch.setattr("training.grpo_data.score_completion", stopped)
    with pytest.raises(ClaimCheckStoppedError):
        MonitoredGRPOReward(reward_version="v4")([PROMPT], [TEXT])


def test_many_failed_scores_stop_training(monkeypatch: pytest.MonkeyPatch) -> None:
    """A few failed scores are a warning, a long row of them is an error."""

    def fails(*args: object, **kwargs: object) -> None:
        raise ValueError("broken")

    monkeypatch.setattr("training.grpo_data.score_completion", fails)
    monitor = MonitoredGRPOReward(reward_version="v4")
    assert monitor([PROMPT] * 8, [TEXT] * 8) == [-1.0] * 8
    with pytest.raises(RuntimeError, match="in a row"):
        monitor([PROMPT] * 32, [TEXT] * 32)


@needs_node
def test_score_completion_reads_the_engine_column() -> None:
    """GRPO passes the engine lines as one JSON string per prompt."""
    engine = json.dumps({k: ENGINE[k] for k in ("fen", "move_uci", "eval_before", "eval_after")})
    good = score_completion(PROMPT, TEXT, reward_version="v4", engine=engine)
    bad = score_completion(PROMPT, TEXT + " White is up a queen.", reward_version="v4", engine=engine)
    assert good.hard_checks["claim_check"].passed
    assert not bad.hard_checks["claim_check"].passed


def test_good_move_text_names_the_stronger_move() -> None:
    """A Good move that is not the best scores higher when the text names the best move."""
    assert score_v4_better_move("Solid, but e4 is stronger.", "Good", "e4", FEN, "a2a3") == 1.0
    assert score_v4_better_move("A solid move.", "Good", "e4", FEN, "a2a3") == 0.4
    assert score_v4_better_move("A solid move.", "Good", "e4", FEN, "e2e4") == 1.0
    assert score_v4_better_move("A solid move.", "Best", "e4", FEN, "e2e4") == 1.0
    assert score_v4_better_move("A bad move.", "Mistake", "e4", FEN, "a2a3") == 0.0
