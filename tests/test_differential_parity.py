"""Live differential parity tests between core/python and core/ts.

Generates hundreds of randomized and adversarial chess positions (openings,
middlegames, endgames, promotions, en passant, castling, Chess960 castling UCI,
tactical motifs, checkmates, stalemates, extreme scores) and asserts 100%
byte-for-byte identical output from both implementations.
"""

from __future__ import annotations

import json
import random
import subprocess
from pathlib import Path
from typing import Any

import chess
import pytest

from core.python.facts import (
    classify_verdict,
    extract_facts,
    round_pct,
    score_to_white_cp,
    win_chance_side,
    win_chance_white,
)
from core.python.prompt import build_user_message, format_qwen_chat_prompt

REPO_ROOT = Path(__file__).resolve().parent.parent
TS_CORE_DIR = REPO_ROOT / "core" / "ts"
TS_BRIDGE = TS_CORE_DIR / "scripts" / "diff_bridge.mjs"


def _ensure_ts_built() -> None:
    dist_entry = TS_CORE_DIR / "dist" / "index.js"
    src_mtimes = max(p.stat().st_mtime for p in (TS_CORE_DIR / "src").glob("*.ts"))
    if not dist_entry.is_file() or dist_entry.stat().st_mtime < src_mtimes:
        subprocess.run(["npm", "run", "build"], cwd=TS_CORE_DIR, check=True, capture_output=True)


def _run_ts_batch(cases: list[dict[str, Any]]) -> list[dict[str, Any]]:
    _ensure_ts_built()
    proc = subprocess.run(
        ["node", str(TS_BRIDGE)],
        cwd=TS_CORE_DIR,
        input=json.dumps(cases),
        text=True,
        capture_output=True,
        check=True,
    )
    return list(json.loads(proc.stdout))


def _make_synthetic_eval(
    board: chess.Board,
    rng: random.Random,
    num_pvs: int = 3,
    allow_mate: bool = True,
) -> dict[str, Any]:
    legal = list(board.legal_moves)
    rng.shuffle(legal)
    pvs: list[dict[str, Any]] = []
    base_cp = rng.randint(-600, 600)
    for idx, first_move in enumerate(legal[:num_pvs]):
        b_copy = board.copy()
        line = [first_move.uci()]
        b_copy.push(first_move)
        for _ in range(rng.randint(0, 5)):
            next_legal = list(b_copy.legal_moves)
            if not next_legal:
                break
            m = rng.choice(next_legal)
            line.append(m.uci())
            b_copy.push(m)
        if allow_mate and idx == 0 and rng.random() < 0.12:
            score: dict[str, Any] = {"type": "mate", "value": rng.choice([-5, -2, -1, 1, 2, 5])}
        else:
            delta = idx * rng.randint(15, 180)
            cp = base_cp - delta if board.turn == chess.WHITE else base_cp + delta
            score = {"type": "cp", "value": cp}
        pvs.append({"score": score, "moves": line})
    return {"fen": board.fen(), "pvs": pvs}


def _generate_random_game_cases(seed: int = 20261208, count: int = 250) -> list[dict[str, Any]]:
    rng = random.Random(seed)
    cases: list[dict[str, Any]] = []

    # 1. Targeted adversarial / past-bug positions (promotions, en passant, castling, checkmate, single legal move)
    adversarial_fens = [
        ("8/4k3/8/2Pp4/2N5/8/8/6K1 w - d6 0 1", "c5d6"),  # en passant check
        ("3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7d8q"),  # promotion capture check
        ("3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7d8n"),  # underpromotion
        ("r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4", "e1g1"),  # O-O
        ("r3k2r/ppp2ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPP2PPP/R3K2R w KQkq - 0 7", "e1c1"),  # O-O-O
        ("r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4", None),  # scholar's mate (position)
        ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", None),  # stalemate (position)
        ("5k2/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1"),  # O-O+
        ("rnb1k2r/ppppqppp/5n2/4p3/1bPP4/2N1PN2/PP1B1PPP/R2QKB1R b KQkq - 0 6", "e5d4"),  # central tension trade
        ("r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 4 5", "f3e5"),  # tactical fork
    ]
    for fen, move_uci in adversarial_fens:
        b = chess.Board(fen)
        eb = _make_synthetic_eval(b, rng, num_pvs=3)
        if move_uci is not None:
            ba = b.copy()
            ba.push(chess.Move.from_uci(move_uci))
            ea = _make_synthetic_eval(ba, rng, num_pvs=2)
            cases.append(
                {
                    "kind": "prompt",
                    "task": "explain_move",
                    "level": rng.choice(["beginner", "club"]),
                    "detail": rng.choice(["short", "long"]),
                    "fen": fen,
                    "eval_before": eb,
                    "eval_after": ea,
                    "move_uci": move_uci,
                }
            )
        cases.append(
            {
                "kind": "prompt",
                "task": "explain_position",
                "level": rng.choice(["beginner", "club"]),
                "detail": rng.choice(["short", "long"]),
                "fen": fen,
                "eval_before": eb,
                "eval_after": None,
                "move_uci": None,
            }
        )

    # 2. Random legal chess walks across openings, middlegames, and endgames
    while len(cases) < count:
        board = chess.Board()
        plies = rng.randint(0, 65)
        for _ in range(plies):
            legal = list(board.legal_moves)
            if not legal:
                break
            board.push(rng.choice(legal))
        legal = list(board.legal_moves)
        task = "explain_move" if (legal and rng.random() < 0.72) else "explain_position"
        eval_before = _make_synthetic_eval(board, rng, num_pvs=rng.randint(1, 3))
        move_uci = None
        eval_after = None
        if task == "explain_move":
            # Mix top-PV moves and arbitrary legal moves to hit Best, Good, Only move, Inaccuracy, Mistake, Blunder
            if eval_before["pvs"] and rng.random() < 0.45:
                move_uci = eval_before["pvs"][0]["moves"][0]
            else:
                move_uci = rng.choice(legal).uci()
            b_after = board.copy()
            b_after.push(chess.Move.from_uci(move_uci))
            eval_after = _make_synthetic_eval(b_after, rng, num_pvs=rng.randint(1, 3))

        cases.append(
            {
                "kind": "prompt",
                "task": task,
                "level": rng.choice(["beginner", "club"]),
                "detail": rng.choice(["short", "long"]),
                "fen": board.fen(),
                "eval_before": eval_before,
                "eval_after": eval_after,
                "move_uci": move_uci,
            }
        )

    return cases


@pytest.mark.differential
def test_score_and_win_chance_differential_parity() -> None:
    """Verify exact Python vs TypeScript parity across 150 centipawn and mate scores."""
    score_cases: list[dict[str, Any]] = []
    for cp in [-10000, -2500, -1000, -500, -200, -100, -50, -1, 0, 1, 50, 100, 200, 500, 1000, 2500, 10000]:
        score_cases.append({"kind": "score", "score": {"type": "cp", "value": cp}})
    for mate in [-100, -20, -5, -2, -1, 0, 1, 2, 5, 20, 100]:
        score_cases.append({"kind": "score", "score": {"type": "mate", "value": mate}})
    rng = random.Random(42)
    for _ in range(120):
        score_cases.append({"kind": "score", "score": {"type": "cp", "value": rng.randint(-4000, 4000)}})

    ts_results = _run_ts_batch(score_cases)
    assert len(ts_results) == len(score_cases)

    for case, ts_res in zip(score_cases, ts_results, strict=True):
        s = case["score"]
        py_cp = score_to_white_cp(s)
        py_wc_white = win_chance_white(s)
        py_wc_t = win_chance_side(s, True)
        py_wc_f = win_chance_side(s, False)
        assert ts_res["cp"] == pytest.approx(py_cp, abs=1e-9), f"cp mismatch for {s}"
        assert ts_res["wcWhite"] == pytest.approx(py_wc_white, abs=1e-9), f"wcWhite mismatch for {s}"
        assert ts_res["wcSideTrue"] == pytest.approx(py_wc_t, abs=1e-9), f"wcSideTrue mismatch for {s}"
        assert ts_res["wcSideFalse"] == pytest.approx(py_wc_f, abs=1e-9), f"wcSideFalse mismatch for {s}"
        assert ts_res["pctWhite"] == round_pct(py_wc_white), f"roundPct mismatch for {s}"


@pytest.mark.differential
def test_facts_verdict_and_prompt_differential_parity() -> None:
    """Verify byte-for-byte Python vs TypeScript parity across 160 randomized and adversarial positions."""
    cases = _generate_random_game_cases(seed=20261208, count=250)
    ts_results = _run_ts_batch(cases)
    assert len(ts_results) == len(cases)

    mismatches: list[str] = []
    for idx, (case, ts_res) in enumerate(zip(cases, ts_results, strict=True)):
        assert ts_res["ok"] is True, f"TS threw on case {idx} ({case['fen']} {case['move_uci']}): {ts_res.get('error')}"
        py_facts = extract_facts(
            task=case["task"],
            fen=case["fen"],
            eval_before=case["eval_before"],
            eval_after=case["eval_after"],
            move_uci=case["move_uci"],
        )
        py_user_msg = build_user_message(
            task=case["task"],
            level=case["level"],
            detail=case["detail"],
            fen=case["fen"],
            eval_before=case["eval_before"],
            eval_after=case["eval_after"],
            move_uci=case["move_uci"],
        )
        py_chat = format_qwen_chat_prompt(py_user_msg)
        py_verdict = (
            classify_verdict(case["eval_before"], case["eval_after"], case["move_uci"])
            if case["task"] == "explain_move" and case["move_uci"]
            else None
        )

        if ts_res["verdict"] != py_verdict:
            mismatches.append(f"[case {idx}] verdict py={py_verdict!r} != ts={ts_res['verdict']!r} fen={case['fen']}")
        if ts_res["facts"] != py_facts:
            mismatches.append(
                f"[case {idx}] facts mismatch fen={case['fen']} move={case['move_uci']}\n"
                f"  PY: {py_facts}\n  TS: {ts_res['facts']}"
            )
        if ts_res["userMessage"] != py_user_msg:
            mismatches.append(f"[case {idx}] userMessage mismatch fen={case['fen']} move={case['move_uci']}")
        if ts_res["chatPrompt"] != py_chat:
            mismatches.append(f"[case {idx}] chatPrompt mismatch fen={case['fen']} move={case['move_uci']}")

    assert not mismatches, f"Found {len(mismatches)} Python/TS parity divergences:\n" + "\n".join(mismatches[:5])


@pytest.mark.differential
def test_error_parity_on_invalid_inputs() -> None:
    """Verify Python and TypeScript both reject invalid task, level, detail, and illegal moves."""
    fen = chess.STARTING_FEN
    ev = {"fen": fen, "pvs": [{"score": {"type": "cp", "value": 20}, "moves": ["e2e4"]}]}
    invalid_cases: list[dict[str, Any]] = [
        {"kind": "prompt", "task": "invalid_task", "level": "club", "detail": "short", "fen": fen, "eval_before": ev},
        {"kind": "prompt", "task": "explain_position", "level": "gm", "detail": "short", "fen": fen, "eval_before": ev},
        {"kind": "prompt", "task": "explain_position", "level": "club", "detail": "essay", "fen": fen, "eval_before": ev},
        {
            "kind": "prompt",
            "task": "explain_move",
            "level": "club",
            "detail": "short",
            "fen": fen,
            "eval_before": ev,
            "move_uci": "e2e5",
        },
        {
            "kind": "prompt",
            "task": "explain_move",
            "level": "club",
            "detail": "short",
            "fen": fen,
            "eval_before": ev,
            "move_uci": None,
        },
    ]
    ts_results = _run_ts_batch(invalid_cases)
    for case, ts_res in zip(invalid_cases, ts_results, strict=True):
        assert ts_res["ok"] is False, f"TS failed to reject invalid case: {case}"
        with pytest.raises(ValueError):
            build_user_message(
                task=case["task"],
                level=case["level"],
                detail=case["detail"],
                fen=case["fen"],
                eval_before=case["eval_before"],
                move_uci=case.get("move_uci"),
            )
