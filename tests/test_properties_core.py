"""Hypothesis property-based tests for core chess math, fact extraction, and prompt contracts.

Converts the rules documented in docs/prompt_format.md and past bug-fix regressions
into executable properties checked over randomly generated chess positions.
"""

from __future__ import annotations

import copy
import math
import random
from typing import Any

import chess
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from core.python.facts import (
    VALID_DETAILS,
    VALID_LEVELS,
    VALID_TASKS,
    classify_verdict,
    extract_facts,
    round_pct,
    score_to_white_cp,
    win_chance_side,
    win_chance_white,
)
from core.python.prompt import SYSTEM_MESSAGE, build_user_message, format_qwen_chat_prompt
from rewards.api import parse_prompt
from rewards.checks import check_piece_on_square

VALID_VERDICTS = frozenset({"Best", "Only move", "Good", "Inaccuracy", "Mistake", "Blunder"})


def _board_from_seed(seed: int, max_plies: int = 50) -> chess.Board:
    rng = random.Random(seed)
    board = chess.Board()
    plies = rng.randint(0, max_plies)
    for _ in range(plies):
        legal = list(board.legal_moves)
        if not legal:
            break
        board.push(rng.choice(legal))
    return board


def _eval_for_board(board: chess.Board, seed: int) -> dict[str, Any]:
    rng = random.Random(seed)
    legal = list(board.legal_moves)
    rng.shuffle(legal)
    pvs: list[dict[str, Any]] = []
    base = rng.randint(-500, 500)
    for idx, mv in enumerate(legal[:3]):
        b2 = board.copy()
        line = [mv.uci()]
        b2.push(mv)
        for _ in range(rng.randint(0, 4)):
            nxt = list(b2.legal_moves)
            if not nxt:
                break
            m2 = rng.choice(nxt)
            line.append(m2.uci())
            b2.push(m2)
        cp = base - idx * rng.randint(10, 150) if board.turn == chess.WHITE else base + idx * rng.randint(10, 150)
        pvs.append({"score": {"type": "cp", "value": cp}, "moves": line})
    return {"fen": board.fen(), "pvs": pvs}


@pytest.mark.property
@given(cp=st.integers(min_value=-20000, max_value=20000))
@settings(max_examples=150, deadline=None)
def test_win_chance_symmetry_and_bounds_for_cp(cp: int) -> None:
    """White and Black win chances sum to 100% and stay bounded in [0, 100]."""
    score = {"type": "cp", "value": cp}
    wc_w = win_chance_side(score, True)
    wc_b = win_chance_side(score, False)
    assert 0.0 <= wc_w <= 100.0
    assert 0.0 <= wc_b <= 100.0
    assert math.isfinite(wc_w) and math.isfinite(wc_b)
    assert wc_w + wc_b == pytest.approx(100.0, abs=1e-9)
    assert 0 <= round_pct(wc_w) <= 100


@pytest.mark.property
@given(
    cp1=st.integers(min_value=-10000, max_value=10000),
    cp2=st.integers(min_value=-10000, max_value=10000),
)
@settings(max_examples=150, deadline=None)
def test_win_chance_monotonic_in_centipawns(cp1: int, cp2: int) -> None:
    """Higher White centipawn scores never decrease White win chance."""
    lo, hi = (cp1, cp2) if cp1 <= cp2 else (cp2, cp1)
    assert win_chance_white({"type": "cp", "value": lo}) <= win_chance_white({"type": "cp", "value": hi})


@pytest.mark.property
@given(
    m1=st.integers(min_value=1, max_value=200),
    m2=st.integers(min_value=1, max_value=200),
)
@settings(max_examples=100, deadline=None)
def test_mate_score_ordering_and_symmetry(m1: int, m2: int) -> None:
    """Faster forced mates strictly dominate slower mates; positive mates beat negative mates."""
    short_m, long_m = (m1, m2) if m1 <= m2 else (m2, m1)
    pos_short = score_to_white_cp({"type": "mate", "value": short_m})
    pos_long = score_to_white_cp({"type": "mate", "value": long_m})
    neg_short = score_to_white_cp({"type": "mate", "value": -short_m})
    assert pos_short >= pos_long > 0.0 > neg_short
    assert win_chance_side({"type": "mate", "value": m1}, True) + win_chance_side(
        {"type": "mate", "value": m1}, False
    ) == pytest.approx(100.0, abs=1e-9)


@pytest.mark.property
@given(
    seed=st.integers(min_value=0, max_value=100000),
    level=st.sampled_from(VALID_LEVELS),
    detail=st.sampled_from(VALID_DETAILS),
)
@settings(max_examples=80, deadline=None)
def test_prompt_contract_roundtrip_and_fact_grounding(
    seed: int,
    level: str,
    detail: str,
) -> None:
    """Enforce docs/prompt_format.md invariants across arbitrary generated chess boards.

    1. Header schema order (`task`, `level`, `detail`, blank line, `FEN:`, ..., `Facts:`).
    2. Lossless round-trip via `rewards.api.parse_prompt`.
    3. Pure determinism and zero mutation of input eval dicts.
    4. Piece-on-square honesty: emitted facts never fabricate a piece on an empty/wrong square.
    """
    board = _board_from_seed(seed)
    legal = list(board.legal_moves)
    eval_before = _eval_for_board(board, seed + 1)
    eval_before_snapshot = copy.deepcopy(eval_before)

    if legal:
        task = "explain_move"
        move = legal[seed % len(legal)]
        move_uci: str | None = move.uci()
        b_after = board.copy()
        b_after.push(move)
        eval_after: dict[str, Any] | None = _eval_for_board(b_after, seed + 2)
        eval_after_snapshot = copy.deepcopy(eval_after)
    else:
        task = "explain_position"
        move_uci = None
        eval_after = None
        eval_after_snapshot = None

    facts1 = extract_facts(task, board.fen(), eval_before, eval_after, move_uci)
    facts2 = extract_facts(task, board.fen(), eval_before, eval_after, move_uci)
    assert facts1 == facts2, "extract_facts must be strictly deterministic"
    assert len(facts1) == len(set(facts1)), "extract_facts must not emit duplicate facts"
    assert eval_before == eval_before_snapshot, "extract_facts mutated eval_before"
    assert eval_after == eval_after_snapshot, "extract_facts mutated eval_after"

    user_msg = build_user_message(task, level, detail, board.fen(), eval_before, eval_after, move_uci)
    lines = user_msg.splitlines()
    assert lines[0] == f"task: {task}"
    assert lines[1] == f"level: {level}"
    assert lines[2] == f"detail: {detail}"
    assert lines[3] == ""
    assert lines[4] == f"FEN: {board.fen()}"
    assert "Facts:" in lines

    chat_prompt = format_qwen_chat_prompt(user_msg)
    assert SYSTEM_MESSAGE in chat_prompt
    assert "<|im_start|>assistant\n<think>\n\n</think>\n\n" in chat_prompt

    parsed = parse_prompt(chat_prompt)
    assert parsed.task == task
    assert parsed.level == level
    assert parsed.detail == detail
    assert parsed.fen == board.fen()
    assert parsed.facts == facts1
    if task == "explain_move" and move_uci is not None:
        expected_verdict = classify_verdict(eval_before, eval_after, move_uci)
        assert expected_verdict in VALID_VERDICTS
        assert parsed.verdict == expected_verdict
        assert parsed.move_uci == move_uci

    # Rule 9 from docs/prompt_format.md: every piece-on-square claim in extracted facts
    # must actually exist before or after the played move (or in best line).
    best_move_san = parsed.best_move_san or ""
    extra_lines = [" ".join(parsed.best_line)] if parsed.best_line else None
    for fact in facts1:
        pos_check = check_piece_on_square(
            text=fact,
            fen=board.fen(),
            move_uci=move_uci,
            best_move_san=best_move_san,
            facts=facts1,
            extra_lines=extra_lines,
        )
        assert pos_check.passed, f"Fact violated Rule 9 piece-on-square grounding: {fact!r} ({pos_check.reason})"


@pytest.mark.property
@given(
    task=st.text(min_size=1, max_size=20).filter(lambda s: s not in VALID_TASKS),
)
@settings(max_examples=30, deadline=None)
def test_invalid_task_always_rejected(task: str) -> None:
    """Any task outside VALID_TASKS raises ValueError."""
    ev = {"fen": chess.STARTING_FEN, "pvs": [{"score": {"type": "cp", "value": 0}, "moves": ["e2e4"]}]}
    with pytest.raises(ValueError):
        build_user_message(task, "club", "short", chess.STARTING_FEN, ev)
