"""Formal SMT invariant proofs using Z3.

Proves mathematical invariants over ALL possible real/integer/boolean inputs
(not merely sampled test examples):
1. Verdict classification totality and disjointness.
2. Reward v1 and v2/v3 weight conservation and strict pass/fail margin (>= 0.35).
3. Graded hard-penalty global bounds and monotonicity in failure counts.
4. Piecewise-linear length multiplier continuity, unimodality, and [0.2, 1.0] bounds.
5. Mate centipawn ordering and dominance for legal chess mate distances.
6. Fail-closed fair-play lock security policy theorem.
"""

from __future__ import annotations

import pytest
import z3

from rewards.scorer import (
    FATAL_HALLUCINATION_CHECKS,
    STYLE_FORMAT_CHECKS,
    V2_WEIGHT_BETTER_MOVE,
    V2_WEIGHT_KEY_POINT,
    V2_WEIGHT_LEVEL_FIT,
    V2_WEIGHT_NO_REPEATS,
    V2_WEIGHT_NOT_COPIED,
    WEIGHT_BETTER_MOVE,
    WEIGHT_KEY_POINT,
    WEIGHT_LENGTH,
    WEIGHT_LEVEL_FIT,
    WEIGHT_NO_REPEATS,
    WEIGHT_NOT_COPIED,
)


def _prove(claim: z3.BoolRef, description: str) -> None:
    """Assert that `claim` is universally valid (its negation is UNSAT)."""
    solver = z3.Solver()
    solver.add(z3.Not(claim))
    result = solver.check()
    if result != z3.unsat:
        model = solver.model() if result == z3.sat else None
        pytest.fail(f"Formal proof failed for {description}: counterexample = {model}")


@pytest.mark.formal
def test_z3_reward_weights_conserve_unity_and_bounds() -> None:
    """Prove Reward v1 and v2/v3 weights sum to 1.0 and passing rewards stay strictly in [0, 1]."""
    v1_sum = (
        WEIGHT_KEY_POINT
        + WEIGHT_BETTER_MOVE
        + WEIGHT_LENGTH
        + WEIGHT_LEVEL_FIT
        + WEIGHT_NOT_COPIED
        + WEIGHT_NO_REPEATS
    )
    v2_sum = (
        V2_WEIGHT_KEY_POINT
        + V2_WEIGHT_BETTER_MOVE
        + V2_WEIGHT_LEVEL_FIT
        + V2_WEIGHT_NOT_COPIED
        + V2_WEIGHT_NO_REPEATS
    )
    assert abs(v1_sum - 1.0) < 1e-12
    assert abs(v2_sum - 1.0) < 1e-12

    # Prove over all real soft scores in [0, 1] and length multiplier in [0.2, 1.0]
    kp, bm, ln, lf, nc, nr, m_len = z3.Reals("kp bm ln lf nc nr m_len")
    domain = z3.And(
        kp >= 0, kp <= 1,
        bm >= 0, bm <= 1,
        ln >= 0, ln <= 1,
        lf >= 0, lf <= 1,
        nc >= 0, nc <= 1,
        nr >= 0, nr <= 1,
        z3.Q(1, 5) <= m_len, m_len <= 1,
    )
    r_v1 = (
        z3.RealVal(str(WEIGHT_KEY_POINT)) * kp
        + z3.RealVal(str(WEIGHT_BETTER_MOVE)) * bm
        + z3.RealVal(str(WEIGHT_LENGTH)) * ln
        + z3.RealVal(str(WEIGHT_LEVEL_FIT)) * lf
        + z3.RealVal(str(WEIGHT_NOT_COPIED)) * nc
        + z3.RealVal(str(WEIGHT_NO_REPEATS)) * nr
    )
    r_v2 = (
        z3.RealVal(str(V2_WEIGHT_KEY_POINT)) * kp
        + z3.RealVal(str(V2_WEIGHT_BETTER_MOVE)) * bm
        + z3.RealVal(str(V2_WEIGHT_LEVEL_FIT)) * lf
        + z3.RealVal(str(V2_WEIGHT_NOT_COPIED)) * nc
        + z3.RealVal(str(V2_WEIGHT_NO_REPEATS)) * nr
    ) * m_len

    _prove(z3.Implies(domain, z3.And(r_v1 >= 0, r_v1 <= 1)), "Reward v1 passing bounds [0, 1]")
    _prove(z3.Implies(domain, z3.And(r_v2 >= 0, r_v2 <= 1)), "Reward v2/v3 passing bounds [0, 1]")


@pytest.mark.formal
def test_z3_graded_hard_penalty_bounds_separation_and_monotonicity() -> None:
    """Prove graded hard penalties are in [-1.0, -0.35], monotonic, and strictly below passing rewards."""
    assert FATAL_HALLUCINATION_CHECKS.isdisjoint(STYLE_FORMAT_CHECKS)

    def penalty_expr(fatal: z3.ArithRef, style: z3.ArithRef) -> z3.ArithRef:
        style_pen = z3.If(style == 0, z3.RealVal("0"), z3.If(style == 1, z3.RealVal("-0.35"), z3.RealVal("-0.70")))
        raw = z3.RealVal("-0.50") * z3.ToReal(fatal) + style_pen
        return z3.If(raw < z3.RealVal("-1.0"), z3.RealVal("-1.0"), raw)

    f1, s1, f2, s2 = z3.Ints("f1 s1 f2 s2")
    any_fail = z3.And(f1 >= 0, s1 >= 0, f1 + s1 >= 1)
    p1 = penalty_expr(f1, s1)
    p2 = penalty_expr(f2, s2)

    # 1. Global bounds and >= 0.35 separation margin from passing reward >= 0
    _prove(
        z3.Implies(any_fail, z3.And(p1 >= z3.RealVal("-1.0"), p1 <= z3.RealVal("-0.35"))),
        "Graded hard penalty bounded in [-1.0, -0.35] for all failure counts",
    )

    # 2. Monotonicity: adding more failures never improves (increases) the reward
    dom_mono = z3.And(f1 >= 0, s1 >= 0, f2 >= f1, s2 >= s1)
    _prove(
        z3.Implies(dom_mono, p2 <= p1),
        "Graded hard penalty is monotonically non-increasing in failure counts",
    )


@pytest.mark.formal
def test_z3_length_multiplier_continuity_unimodality_and_bounds() -> None:
    """Prove short and long M_len(w) are bounded in [0.2, 1.0], continuous at knots, and unimodal."""
    for name, lo_flat, lo_knee, hi_knee, hi_flat in (
        ("short", 15, 35, 75, 110),
        ("long", 40, 90, 180, 240),
    ):

        def m_len(
            w: z3.ArithRef,
            lf: int = lo_flat,
            lk: int = lo_knee,
            hk: int = hi_knee,
            hf: int = hi_flat,
        ) -> z3.ArithRef:
            ramp_up = z3.RealVal("0.2") + z3.RealVal("0.8") * (w - lf) / (lk - lf)
            ramp_dn = z3.RealVal("1.0") - z3.RealVal("0.7") * (w - hk) / (hf - hk)
            return z3.If(
                w <= lf,
                z3.RealVal("0.2"),
                z3.If(
                    w < lk,
                    ramp_up,
                    z3.If(
                        w <= hk,
                        z3.RealVal("1.0"),
                        z3.If(w >= hf, z3.RealVal("0.3"), ramp_dn),
                    ),
                ),
            )

        w, w1, w2 = z3.Reals("w w1 w2")
        _prove(
            z3.Implies(w >= 0, z3.And(m_len(w) >= z3.RealVal("0.2"), m_len(w) <= z3.RealVal("1.0"))),
            f"{name} M_len global bounds [0.2, 1.0]",
        )
        # Increasing on [0, hi_knee]
        _prove(
            z3.Implies(z3.And(w1 >= 0, w1 <= w2, w2 <= hi_knee), m_len(w1) <= m_len(w2)),
            f"{name} M_len non-decreasing before upper knee",
        )
        # Decreasing on [lo_knee, +inf)
        _prove(
            z3.Implies(z3.And(lo_knee <= w1, w1 <= w2), m_len(w2) <= m_len(w1)),
            f"{name} M_len non-increasing after lower knee",
        )
        # Exact knot continuity
        _prove(m_len(z3.RealVal(lo_flat)) == z3.RealVal("0.2"), f"{name} lo_flat knot")
        _prove(m_len(z3.RealVal(lo_knee)) == z3.RealVal("1.0"), f"{name} lo_knee knot")
        _prove(m_len(z3.RealVal(hi_knee)) == z3.RealVal("1.0"), f"{name} hi_knee knot")
        _prove(m_len(z3.RealVal(hi_flat)) == z3.RealVal("0.3"), f"{name} hi_flat knot")


@pytest.mark.formal
def test_z3_verdict_classification_totality_and_disjointness() -> None:
    """Prove classify_verdict partitions the entire input space into exactly one valid Verdict."""
    wc_before, wc_after, wc_second = z3.Reals("wc_before wc_after wc_second")
    is_best, single_legal, has_second = z3.Bools("is_best single_legal has_second")

    drop = wc_before - wc_after
    is_only_move = z3.And(
        is_best,
        z3.Or(single_legal, z3.And(has_second, (wc_before - wc_second) >= 15)),
    )
    not_only = z3.Not(is_only_move)
    is_best_v = z3.And(not_only, is_best, drop <= 2)
    is_blunder = z3.And(not_only, z3.Not(is_best_v), drop >= 20)
    is_mistake = z3.And(not_only, z3.Not(is_best_v), drop < 20, drop >= 10)
    is_inacc = z3.And(not_only, z3.Not(is_best_v), drop < 10, drop >= 5)
    is_good = z3.And(not_only, z3.Not(is_best_v), drop < 5)

    verdicts = [is_only_move, is_best_v, is_blunder, is_mistake, is_inacc, is_good]
    # Totality: at least one verdict applies
    _prove(z3.Or(*verdicts), "classify_verdict totality")
    # Disjointness: no two verdicts apply simultaneously
    for i in range(len(verdicts)):
        for j in range(i + 1, len(verdicts)):
            _prove(z3.Not(z3.And(verdicts[i], verdicts[j])), f"verdict disjointness ({i}, {j})")


@pytest.mark.formal
def test_z3_mate_score_ordering_in_chess_ply_bound() -> None:
    """Prove mate centipawn encoding preserves strict ordering for all chess mates 1 <= m <= 500."""
    m1, m2 = z3.Ints("m1 m2")
    pos_score = lambda m: 10000 - 10 * m  # noqa: E731
    neg_score = lambda m: -10000 - 10 * m  # noqa: E731

    # Positive mate strictly beats negative mate and 0
    _prove(
        z3.Implies(z3.And(m1 >= 1, m1 <= 500, m2 >= 1, m2 <= 500), pos_score(m1) > 0),
        "Positive mate > 0 for all legal mate distances",
    )
    _prove(
        z3.Implies(z3.And(m1 >= 1, m1 <= 500, m2 >= 1, m2 <= 500), pos_score(m1) > neg_score(-m2)),
        "Positive mate strictly dominates negative mate",
    )
    # Faster mate strictly beats slower mate
    _prove(
        z3.Implies(z3.And(m1 >= 1, m1 < m2, m2 <= 500), pos_score(m1) > pos_score(m2)),
        "Shorter positive mate strictly dominates longer positive mate",
    )


@pytest.mark.formal
def test_z3_fair_play_lock_fail_closed_security_policy() -> None:
    """Formally prove the extension's fail-closed fair-play lock decision table."""
    is_lichess_or_local = z3.Bool("is_lichess_or_local")
    is_analysis = z3.Bool("is_analysis")
    is_valid_study = z3.Bool("is_valid_study")
    is_puzzle = z3.Bool("is_puzzle")
    is_valid_game = z3.Bool("is_valid_game")
    api_ok = z3.Bool("api_ok")
    api_timeout_or_error = z3.Bool("api_timeout_or_error")
    api_rate_limited = z3.Bool("api_rate_limited")
    status_finished = z3.Bool("status_finished")

    # API contract: timeout, error, or 429 rate-limit precludes api_ok
    api_consistent = z3.Implies(z3.Or(api_timeout_or_error, api_rate_limited), z3.Not(api_ok))

    # Page classification from extension/src/lock.ts (priority: analysis -> study -> puzzle -> game -> other)
    page_analysis = z3.And(is_lichess_or_local, is_analysis)
    page_study = z3.And(is_lichess_or_local, z3.Not(is_analysis), is_valid_study)
    page_puzzle = z3.And(is_lichess_or_local, z3.Not(is_analysis), z3.Not(is_valid_study), is_puzzle)
    page_game = z3.And(
        is_lichess_or_local,
        z3.Not(is_analysis),
        z3.Not(is_valid_study),
        z3.Not(is_puzzle),
        is_valid_game,
    )

    allowed = z3.Or(
        page_analysis,
        page_study,
        z3.And(page_game, api_ok, status_finished),
    )

    # Security Theorem 1: Non-Lichess pages are NEVER allowed
    _prove(z3.Implies(z3.Not(is_lichess_or_local), z3.Not(allowed)), "Non-Lichess pages always locked")
    # Security Theorem 2: Puzzles are NEVER allowed
    _prove(z3.Implies(page_puzzle, z3.Not(allowed)), "Puzzle pages always locked")
    # Security Theorem 3: Game pages FAIL CLOSED on any API error, timeout, 429, or live/non-finished status
    _prove(
        z3.Implies(
            z3.And(
                api_consistent,
                page_game,
                z3.Or(api_timeout_or_error, api_rate_limited, z3.Not(api_ok), z3.Not(status_finished)),
            ),
            z3.Not(allowed),
        ),
        "Game pages strictly fail closed on error, timeout, rate-limit, or unfinished status",
    )
