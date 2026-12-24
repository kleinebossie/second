"""Fact extractor for chess positions.

This module computes deterministic facts from chess positions and engine evaluations.
It exports functions to evaluate winning chances, classify moves, and extract facts.
"""

from __future__ import annotations

import math
from typing import Any, Final, Literal, NamedTuple, TypedDict

import chess

from .openings import lookup_opening

TaskType = Literal["explain_move", "explain_position"]
LevelType = Literal["beginner", "club"]
DetailType = Literal["short", "long"]
Verdict = Literal["Best", "Only move", "Good", "Inaccuracy", "Mistake", "Blunder"]

VALID_TASKS: Final[tuple[TaskType, ...]] = ("explain_move", "explain_position")
VALID_LEVELS: Final[tuple[LevelType, ...]] = ("beginner", "club")
VALID_DETAILS: Final[tuple[DetailType, ...]] = ("short", "long")


class EngineScore(TypedDict):
    type: Literal["cp", "mate"]
    value: int


class EnginePv(TypedDict):
    moves: list[str]
    score: EngineScore


class EngineEval(TypedDict, total=False):
    fen: str
    pvs: list[EnginePv]
    depth: int

PIECE_NAMES: dict[chess.PieceType, str] = {
    chess.PAWN: "pawn",
    chess.KNIGHT: "knight",
    chess.BISHOP: "bishop",
    chess.ROOK: "rook",
    chess.QUEEN: "queen",
    chess.KING: "king",
}

PIECE_VALUES: dict[chess.PieceType, int] = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
    chess.KING: 0,
}

CENTRAL_SQUARES: frozenset[int] = frozenset({chess.D4, chess.E4, chess.D5, chess.E5})
EXTENDED_CENTER_SQUARES: frozenset[int] = frozenset(
    chess.square(f, r) for f in range(2, 6) for r in range(2, 6)
)
CENTER_45_SQUARES: frozenset[int] = frozenset(
    chess.square(f, r) for f in range(2, 6) for r in range(3, 5)
)
WING_CENTER_45_SQUARES: frozenset[int] = frozenset({chess.C4, chess.F4, chess.C5, chess.F5})
WHITE_START_MINORS: tuple[int, ...] = (chess.B1, chess.C1, chess.F1, chess.G1)
BLACK_START_MINORS: tuple[int, ...] = (chess.B8, chess.C8, chess.F8, chess.G8)
FILE_LETTERS: str = "abcdefgh"


def _piece_mobility(board: chess.Board, sq: int) -> int:
    """Count squares that the piece on sq attacks, excluding friendly pieces."""
    piece = board.piece_at(sq)
    if piece is None:
        return 0
    return sum(
        1
        for t_sq in board.attacks(sq)
        if (target := board.piece_at(t_sq)) is None or target.color != piece.color
    )


def _count_pawns_on_file(
    board: chess.Board,
    file_idx: int,
    color: chess.Color | None = None,
) -> int:
    """Count pawns on a file for one color or both colors."""
    if color is not None:
        return sum(
            1
            for sq in board.pieces(chess.PAWN, color)
            if chess.square_file(sq) == file_idx
        )
    return sum(
        1
        for c in (chess.WHITE, chess.BLACK)
        for sq in board.pieces(chess.PAWN, c)
        if chess.square_file(sq) == file_idx
    )


def _classify_rook_file_move(
    board_before: chess.Board,
    board_after: chess.Board,
    from_sq: int,
    to_sq: int,
    mover_color: chess.Color,
) -> str | None:
    """Classify whether a rook move claims an open or half-open file.

    If the destination file has friendly pawns or matches the source file, return None.
    When moving from a closed or half-open file to a file with no enemy pawns after, return open.
    When moving from a closed file to a file with enemy pawns remaining, return half-open.
    """
    from_file = chess.square_file(from_sq)
    to_file = chess.square_file(to_sq)
    if from_file == to_file:
        return None
    if _count_pawns_on_file(board_before, to_file, mover_color) > 0:
        return None

    opp_color = not mover_color
    from_friendly = _count_pawns_on_file(board_before, from_file, mover_color)
    from_enemy = _count_pawns_on_file(board_before, from_file, opp_color)
    to_enemy = _count_pawns_on_file(board_after, to_file, opp_color)

    if to_enemy == 0 and (from_friendly >= 1 or from_enemy >= 1):
        return "open"
    if to_enemy >= 1 and from_friendly >= 1:
        return "half-open"
    return None


def _is_pawn_takes_pawn(board_before: chess.Board, move: chess.Move) -> bool:
    """Return True when move is a pawn capturing an enemy pawn or en passant."""
    mover = board_before.piece_at(move.from_square)
    if mover is None or mover.piece_type != chess.PAWN:
        return False
    if not board_before.is_capture(move):
        return False
    if board_before.is_en_passant(move):
        return True
    target = board_before.piece_at(move.to_square)
    return target is not None and target.piece_type == chess.PAWN


class _Chess960Board(chess.Board):
    """A Chess960 board that also knows "e1g1" for a king on e1 with a rook on h1.

    python-chess can play that move on a Chess960 board, but its legality check knows only "e1h1".
    """

    def is_pseudo_legal(self, move: chess.Move) -> bool:
        return super().is_pseudo_legal(self._to_chess960(move))


def board_from_fen(fen: str) -> chess.Board:
    """Read a FEN. Castling rights that only Chess960 allows switch the board to Chess960 rules."""
    board = chess.Board(fen)
    if board.castling_rights != board.clean_castling_rights():
        return _Chess960Board(fen, chess960=True)
    return board


def _is_king_takes_friendly_rook(board: chess.Board, move: chess.Move) -> bool:
    """Return True when move encodes castling as king onto a friendly piece square."""
    p = board.piece_at(move.from_square)
    t = board.piece_at(move.to_square)
    return bool(p is not None and p.piece_type == chess.KING and t is not None and t.color == p.color)


def is_castling_alias(board: chess.Board, move: chess.Move) -> bool:
    """Return True for e1h1, which is a second spelling of e1g1.

    A king or rook on another square, as in Chess960, has only the king-takes-rook spelling.
    """
    return (
        _is_king_takes_friendly_rook(board, move)
        and chess.square_file(move.from_square) == 4
        and chess.square_file(move.to_square) in (0, 7)
    )


def _canonical_move_uci(board: chess.Board, uci: str) -> str:
    """Write "e1h1" as "e1g1". Other Chess960 castling moves have no second spelling."""
    if not uci:
        return uci
    try:
        move = chess.Move.from_uci(uci)
    except ValueError:
        return uci
    if not is_castling_alias(board, move):
        return uci
    return f"{uci[:2]}{'g' if move.to_square > move.from_square else 'c'}{uci[3]}"


def score_to_white_cp(score: dict[str, Any]) -> float:
    """Convert an engine score to White centipawns.

    If score type is cp, return the centipawn value.
    If score type is mate, compute a bounded centipawn value.
    When score type is unknown, return zero.
    """
    score_type = score.get("type", "cp")
    if score_type == "cp":
        return float(score.get("value", 0))
    if score_type == "mate":
        m = int(score.get("value", 0))
        if m > 0:
            return 10000.0 - m * 10.0
        if m < 0:
            return -10000.0 - m * 10.0
        return 0.0
    return 0.0


def win_chance_white(score: dict[str, Any]) -> float:
    """Calculate the White winning chance percentage.

    This function uses the standard Lichess winning chances formula.
    """
    cp = max(-10000.0, min(10000.0, score_to_white_cp(score)))
    return 50.0 + 50.0 * (2.0 / (1.0 + math.exp(-0.00368208 * cp)) - 1.0)


def win_chance(score: dict[str, Any], is_white: bool = True) -> float:
    """Calculate the winning chance percentage for one side.

    If is_white is true, return the White winning chance.
    Otherwise, return one hundred minus the White winning chance.
    """
    w = win_chance_white(score)
    return w if is_white else (100.0 - w)


win_chance_side = win_chance


def round_pct(val: float) -> int:
    """Round a percentage value to the nearest integer.

    This function rounds half values upward.
    """
    return int(math.floor(val + 0.5))


def _allowed_mate_verdict(
    score_before: dict[str, Any],
    eval_after: dict[str, Any] | None,
    is_white: bool,
) -> Verdict | None:
    """Grade a move that lets the opponent force mate, as Lichess does.

    Win chance barely moves in lost positions, so the drop alone calls these moves Good.
    If the opponent already had a forced mate, return None.
    """
    if not (eval_after and eval_after.get("pvs") and "score" in eval_after["pvs"][0]):
        return None

    def opponent_mates(score: dict[str, Any]) -> bool:
        value = score.get("value", 0)
        return score.get("type") == "mate" and (value < 0 if is_white else value > 0)

    if opponent_mates(score_before) or not opponent_mates(eval_after["pvs"][0]["score"]):
        return None
    white_cp = score_to_white_cp(score_before)
    own_cp = white_cp if is_white else -white_cp
    if own_cp < -999:
        return "Inaccuracy"
    if own_cp < -700:
        return "Mistake"
    return "Blunder"


def classify_verdict(
    eval_before: dict[str, Any],
    eval_after: dict[str, Any] | None,
    move_uci: str,
) -> Verdict:
    """Classify the quality of a played move.

    If the move is best and other moves lose win chance, return Only move.
    If the win chance drop is at least twenty percent, return Blunder.
    If the drop is at least ten percent, return Mistake.
    If the drop is at least five percent, return Inaccuracy.
    If the move lets the opponent force mate, grade it by the score before the move.
    When the drop is small, return Best or Good.
    """
    board = board_from_fen(eval_before["fen"])
    is_white = (board.turn == chess.WHITE)
    pvs = eval_before.get("pvs", [])
    best_move_uci = pvs[0]["moves"][0] if (pvs and pvs[0].get("moves")) else ""
    norm_move_uci = _canonical_move_uci(board, move_uci)
    norm_best_uci = _canonical_move_uci(board, best_move_uci)
    wc_before = win_chance_side(pvs[0]["score"], is_white) if (pvs and "score" in pvs[0]) else 50.0

    if eval_after and eval_after.get("pvs") and "score" in eval_after["pvs"][0]:
        wc_after = win_chance_side(eval_after["pvs"][0]["score"], is_white)
    else:
        wc_after = wc_before

    if norm_move_uci == norm_best_uci:
        if board.legal_moves.count() == 1:
            return "Only move"
        if len(pvs) >= 2 and "score" in pvs[1]:
            wc_second = win_chance_side(pvs[1]["score"], is_white)
            if (wc_before - wc_second) >= 15.0:
                return "Only move"

    drop = wc_before - wc_after
    if norm_move_uci == norm_best_uci and drop <= 2.0:
        return "Best"
    if norm_move_uci != norm_best_uci and pvs and "score" in pvs[0]:
        mate_verdict = _allowed_mate_verdict(pvs[0]["score"], eval_after, is_white)
        if mate_verdict:
            return mate_verdict
    if drop >= 20.0:
        return "Blunder"
    if drop >= 10.0:
        return "Mistake"
    if drop >= 5.0:
        return "Inaccuracy"
    return "Good"


def uci_line_to_san(fen: str, uci_moves: list[str], max_plies: int = 6) -> list[str]:
    """Convert a sequence of UCI moves to SAN strings.

    If a move is illegal on the board, stop processing.
    Return at most max_plies SAN strings.
    """
    board = board_from_fen(fen)
    san_list: list[str] = []
    for uci in uci_moves[:max_plies]:
        try:
            move = chess.Move.from_uci(uci)
        except ValueError:
            break
        if move not in board.legal_moves:
            break
        san_list.append(board.san(move))
        board.push(move)
    return san_list


_COUNT_WORDS = {1: "a", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight"}


def compute_material_fact(board: chess.Board) -> str:
    """Compute the material balance fact.

    When material is equal, return material equal.
    When one side has more material, name the advantage.
    """
    white_pts = sum(
        PIECE_VALUES[p.piece_type]
        for p in board.piece_map().values()
        if p.color == chess.WHITE and p.piece_type != chess.KING
    )
    black_pts = sum(
        PIECE_VALUES[p.piece_type]
        for p in board.piece_map().values()
        if p.color == chess.BLACK and p.piece_type != chess.KING
    )

    diff = white_pts - black_pts
    if diff == 0:
        return "Material: equal."

    winner_name = "White" if diff > 0 else "Black"
    winner_color = chess.WHITE if diff > 0 else chess.BLACK
    loser_color = chess.BLACK if diff > 0 else chess.WHITE
    adv = abs(diff)

    def count_piece(c: chess.Color, pt: chess.PieceType) -> int:
        return len(board.pieces(pt, c))

    net_p = max(0, count_piece(winner_color, chess.PAWN) - count_piece(loser_color, chess.PAWN))
    net_n = max(0, count_piece(winner_color, chess.KNIGHT) - count_piece(loser_color, chess.KNIGHT))
    net_b = max(0, count_piece(winner_color, chess.BISHOP) - count_piece(loser_color, chess.BISHOP))
    net_r = max(0, count_piece(winner_color, chess.ROOK) - count_piece(loser_color, chess.ROOK))
    net_q = max(0, count_piece(winner_color, chess.QUEEN) - count_piece(loser_color, chess.QUEEN))

    loser_net_p = max(0, count_piece(loser_color, chess.PAWN) - count_piece(winner_color, chess.PAWN))
    loser_net_n = max(0, count_piece(loser_color, chess.KNIGHT) - count_piece(winner_color, chess.KNIGHT))
    loser_net_b = max(0, count_piece(loser_color, chess.BISHOP) - count_piece(winner_color, chess.BISHOP))
    loser_net_r = max(0, count_piece(loser_color, chess.ROOK) - count_piece(winner_color, chess.ROOK))
    loser_net_q = max(0, count_piece(loser_color, chess.QUEEN) - count_piece(winner_color, chess.QUEEN))

    # A bishop for a knight is an even swap
    swap = min(net_b, loser_net_n)
    net_b, loser_net_n = net_b - swap, loser_net_n - swap
    swap = min(net_n, loser_net_b)
    net_n, loser_net_b = net_n - swap, loser_net_b - swap

    # Exchange advantage
    if (
        adv == 2
        and net_r == 1
        and (loser_net_n + loser_net_b == 1)
        and net_p == 0
        and loser_net_p == 0
        and net_q == 0
        and loser_net_q == 0
    ):
        return f"{winner_name} is up the exchange."

    # Pieces against pawns or other pieces: "up a pawn" would hide what each side really has
    if loser_net_p + loser_net_n + loser_net_b + loser_net_r + loser_net_q > 0:
        return f"{winner_name} is ahead in material."

    surplus = [
        f"{_COUNT_WORDS.get(count, count)} {name}{'s' if count > 1 else ''}"
        for name, count in (
            ("queen", net_q),
            ("rook", net_r),
            ("bishop", net_b),
            ("knight", net_n),
            ("pawn", net_p),
        )
        if count > 0
    ]
    if len(surplus) > 2:
        return f"{winner_name} is far ahead in material."
    suffix = "" if len(surplus) == 1 else " in material"
    return f"{winner_name} is up {' and '.join(surplus)}{suffix}."


def compute_phase_fact(board: chess.Board) -> str:
    """Compute the current game phase fact.

    When piece count is low, return endgame.
    When early moves have undeveloped back ranks, return opening.
    Otherwise, return middlegame.
    """
    major_minor = 0
    for color in (chess.WHITE, chess.BLACK):
        for piece_type in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
            major_minor += len(board.pieces(piece_type, color))

    initial_minors = [
        (chess.B1, chess.Piece(chess.KNIGHT, chess.WHITE)),
        (chess.C1, chess.Piece(chess.BISHOP, chess.WHITE)),
        (chess.F1, chess.Piece(chess.BISHOP, chess.WHITE)),
        (chess.G1, chess.Piece(chess.KNIGHT, chess.WHITE)),
        (chess.B8, chess.Piece(chess.KNIGHT, chess.BLACK)),
        (chess.C8, chess.Piece(chess.BISHOP, chess.BLACK)),
        (chess.F8, chess.Piece(chess.BISHOP, chess.BLACK)),
        (chess.G8, chess.Piece(chess.KNIGHT, chess.BLACK)),
    ]
    backrank_developed = 0
    for sq, p in initial_minors:
        if board.piece_at(sq) != p:
            backrank_developed += 1

    if major_minor <= 6:
        return "Phase: endgame."
    if board.fullmove_number <= 10 and major_minor >= 12 and backrank_developed < 6:
        return "Phase: opening."
    return "Phase: middlegame."


def compute_king_safety_facts(board: chess.Board) -> list[str]:
    """Compute king safety facts for both kings.

    If a king is in check, return a check fact.
    If a king has not castled after move nine, return a castling fact.
    """
    facts: list[str] = []
    for color, side_name, start_sq in [
        (chess.WHITE, "White", chess.E1),
        (chess.BLACK, "Black", chess.E8),
    ]:
        ksq = board.king(color)
        if board.turn == color and board.is_check():
            if ksq is not None:
                facts.append(f"{side_name} king is in check on {chess.square_name(ksq)}.")
        elif board.fullmove_number >= 10:
            if ksq == start_sq and board.has_castling_rights(color):
                facts.append(f"{side_name} has not castled.")
    return facts


def compute_hanging_facts(board: chess.Board) -> list[str]:
    """Find undefended pieces that enemy pieces attack.

    Return at most two facts for hanging pieces.
    """
    facts: list[str] = []
    for sq in range(64):
        p = board.piece_at(sq)
        if p is None or p.piece_type in (chess.PAWN, chess.KING):
            continue
        enemy = not p.color
        friendly = p.color
        if board.is_attacked_by(enemy, sq) and not board.is_attacked_by(friendly, sq):
            p_name = PIECE_NAMES.get(p.piece_type, "piece")
            facts.append(f"The {p_name} on {chess.square_name(sq)} is not defended.")
    return facts[:2]


def _move_order(move: chess.Move) -> tuple[int, int, int]:
    """Order legal moves deterministically with higher promotions first."""
    return (move.from_square, move.to_square, -(move.promotion or 0))


def _taken_value(board: chess.Board, move: chess.Move) -> int:
    """Value of what a move takes, including the piece that a promotion adds."""
    if not board.is_capture(move):
        return 0
    target = board.piece_type_at(move.to_square)
    promoted = PIECE_VALUES[move.promotion] - PIECE_VALUES[chess.PAWN] if move.promotion else 0
    return PIECE_VALUES[target or chess.PAWN] + promoted


def _exchange_gain(board: chess.Board, move: chess.Move) -> int:
    """Points that a capture wins after all sensible recaptures on the same square."""
    after = board.copy(stack=False)
    after.push(move)
    recapture: chess.Move | None = None
    cheapest = math.inf
    for m in sorted(after.legal_moves, key=_move_order):
        if m.to_square != move.to_square or not after.is_capture(m):
            continue
        role = after.piece_type_at(m.from_square) or chess.PAWN
        cost = 100 if role == chess.KING else PIECE_VALUES[role]
        if cost < cheapest:
            cheapest = cost
            recapture = m
    lost = max(0, _exchange_gain(after, recapture)) if recapture else 0
    return _taken_value(board, move) - lost


def _safe_gain(board: chess.Board, move: chess.Move) -> int:
    """Points that a capture really wins.

    The best capture that the other side then has, anywhere on the board, counts against it.
    """
    gain = _exchange_gain(board, move)
    if gain <= 0:
        return gain
    after = board.copy(stack=False)
    after.push(move)
    answers = [_exchange_gain(after, m) for m in after.legal_moves if after.is_capture(m)]
    return _taken_value(board, move) - max([0, *answers])


def _is_en_prise(board: chess.Board, sq: int) -> bool:
    """Return true when the other side could win the piece on sq if it were to move."""
    piece = board.piece_at(sq)
    if piece is None:
        return False
    temp = board.copy(stack=False)
    temp.turn = not piece.color
    temp.ep_square = None
    if not temp.is_valid():
        return False
    return any(m.to_square == sq and _exchange_gain(temp, m) > 0 for m in temp.legal_moves)


def _mates_with_check(board: chess.Board, depth: int) -> bool:
    """Return true when the side to move mates in at most `depth` moves that all give check."""
    for m in list(board.legal_moves):
        if not board.gives_check(m):
            continue
        after = board.copy(stack=False)
        after.push(m)
        replies = list(after.legal_moves)
        if not replies:
            return True
        if depth > 1 and all(_mates_after(after, reply, depth - 1) for reply in replies):
            return True
    return False


def _mates_after(board: chess.Board, reply: chess.Move, depth: int) -> bool:
    """Return true when the other side still mates with checks after this reply."""
    after = board.copy(stack=False)
    after.push(reply)
    return _mates_with_check(after, depth)


def _allows_mate(board: chess.Board, move: chess.Move) -> bool:
    """Return true when a move lets the other side mate in one or two moves with checks."""
    after = board.copy(stack=False)
    after.push(move)
    return _mates_with_check(after, 2)


def _is_engine_candidate(
    board: chess.Board, move: chess.Move, engine_eval: dict[str, Any] | None
) -> bool:
    """Return true when the engine lists the move close to the best one, or gives no lines."""
    pvs = (engine_eval or {}).get("pvs") or []
    if not pvs:
        return True
    is_white = board.turn == chess.WHITE
    best = win_chance(pvs[0]["score"], is_white) if pvs[0].get("score") else 50.0
    for pv in pvs:
        first = _parse_line_move(pv.get("moves") or [], 0)
        if first is None or (first.from_square, first.to_square) != (move.from_square, move.to_square):
            continue
        if not pv.get("score") or best - win_chance(pv["score"], is_white) < 10.0:
            return True
    return False


def _parse_line_move(moves: list[str], idx: int) -> chess.Move | None:
    """Parse one move of an engine line."""
    if idx >= len(moves):
        return None
    try:
        return chess.Move.from_uci(moves[idx])
    except ValueError:
        return None


def _get_qualifying_pv_check(
    board: chess.Board,
    engine_eval: dict[str, Any] | None,
) -> chess.Move | None:
    """Return the top Stockfish PV check if within one hundred centipawns of PV zero."""
    if not engine_eval:
        return None
    pvs = engine_eval.get("pvs", [])
    if not pvs:
        return None

    side_sign = 1.0 if board.turn == chess.WHITE else -1.0
    pv0_score = pvs[0].get("score")
    pv0_cp = score_to_white_cp(pv0_score) * side_sign if pv0_score is not None else None

    for idx, pv in enumerate(pvs[:3]):
        moves = pv.get("moves") or []
        if not moves:
            continue
        if idx > 0:
            pv_score = pv.get("score")
            if pv0_cp is None or pv_score is None:
                continue
            pv_cp = score_to_white_cp(pv_score) * side_sign
            if (pv0_cp - pv_cp) > 100.0:
                continue
        try:
            pv_move = chess.Move.from_uci(moves[0])
        except ValueError:
            continue
        if pv_move in board.legal_moves and board.gives_check(pv_move):
            return pv_move
    return None


def _is_forcing_check(board: chess.Board, move: chess.Move) -> tuple[bool, bool]:
    """Check if a legal check forces mate, wins material, or wins a clear advantage.

    Return a tuple of (is_mate, qualifies_tactically).
    """
    mover_piece = board.piece_at(move.from_square)
    if mover_piece is None:
        return (False, False)

    side = board.turn
    opp = not side
    orig_mover_val = PIECE_VALUES.get(mover_piece.piece_type, 0)
    effective_mover = move.promotion or mover_piece.piece_type
    mover_val = PIECE_VALUES.get(effective_mover, 0)

    is_cap = board.is_capture(move)
    target_val = 0
    if is_cap:
        if board.is_en_passant(move):
            target_val = PIECE_VALUES[chess.PAWN]
        else:
            target = board.piece_at(move.to_square)
            if target is not None:
                target_val = PIECE_VALUES.get(target.piece_type, 0)

    after = board.copy(stack=False)
    after.push(move)
    if after.is_checkmate():
        return (True, True)

    opp_legal = list(after.legal_moves)
    recaptures = [r for r in opp_legal if r.to_square == move.to_square]

    # Priority 2: captures material safely or wins an exchange or piece
    if is_cap and (not recaptures or target_val > orig_mover_val):
        return (False, True)

    # Confirm the checking piece is safe before evaluating non-winning-capture forcing checks
    if not recaptures:
        is_safe = True
    else:
        defended = len(after.attackers(side, move.to_square)) >= len(recaptures)
        all_ge = True
        for r in recaptures:
            rp = after.piece_at(r.from_square)
            if rp is None or PIECE_VALUES.get(rp.piece_type, 0) < mover_val:
                all_ge = False
                break
        is_safe = defended and all_ge

    if not is_safe:
        return (False, False)

    # Priority 3a: royal fork or double attack against an undefended or higher-value piece
    recapturer_from_sqs = {r.from_square for r in recaptures}
    for t_sq in after.attacks(move.to_square):
        t_piece = after.piece_at(t_sq)
        if t_piece is None or t_piece.color != opp:
            continue
        if t_piece.piece_type in (chess.PAWN, chess.KING):
            continue
        if t_sq in recapturer_from_sqs:
            continue
        is_undefended = not after.is_attacked_by(opp, t_sq)
        is_higher = PIECE_VALUES.get(t_piece.piece_type, 0) > mover_val
        if is_undefended or is_higher:
            return (False, True)

    # Priority 3b: safe check strips castling rights by forcing a king move
    if after.has_castling_rights(opp) and opp_legal:
        if all(
            (rp := after.piece_at(r.from_square)) is not None and rp.piece_type == chess.KING
            for r in opp_legal
        ):
            return (False, True)

    return (False, False)


def compute_checks_and_captures_facts(
    board: chess.Board,
    engine_eval: dict[str, Any] | None = None,
) -> list[str]:
    """Find Stockfish-supported or forcing checks and high value captures.

    If Stockfish top lines include a check within 100 centipawns, report that check.
    If no PV check qualifies, report a check only when it wins an advantage.
    If a capture of a non-pawn piece wins material, record the top capture. A capture that only
    trades pieces, or that loses the capturing piece, reads as a gain and misleads the model.
    """
    side_name = "White" if board.turn == chess.WHITE else "Black"
    facts: list[str] = []
    check_move_san: str | None = None
    check_move_from_to: tuple[int, int] | None = None

    pv_check = _get_qualifying_pv_check(board, engine_eval)
    if pv_check is not None:
        check_move_san = board.san(pv_check)
        check_move_from_to = (pv_check.from_square, pv_check.to_square)
        facts.append(f"{side_name} has a check: {check_move_san}.")
    else:
        checks = [m for m in board.legal_moves if board.gives_check(m)]
        checks.sort(key=lambda m: (m.from_square, m.to_square, -(m.promotion or 0)))
        first_forcing: chess.Move | None = None
        mate_move: chess.Move | None = None
        for m in checks:
            is_mate, qualifies = _is_forcing_check(board, m)
            if is_mate:
                mate_move = m
                break
            if qualifies and first_forcing is None:
                first_forcing = m
        chosen_check = mate_move or first_forcing
        if chosen_check is not None:
            check_move_san = board.san(chosen_check)
            check_move_from_to = (chosen_check.from_square, chosen_check.to_square)
            facts.append(f"{side_name} has a check: {check_move_san}.")

    captures: list[tuple[int, int, int, int, chess.Move, chess.Piece]] = []
    for m in board.legal_moves:
        if board.is_capture(m):
            target = board.piece_at(m.to_square)
            if target is not None and target.piece_type != chess.PAWN:
                target_val = PIECE_VALUES.get(target.piece_type, 0)
                captures.append((
                    -target_val,
                    m.from_square,
                    m.to_square,
                    -(m.promotion or 0),
                    m,
                    target,
                ))

    captures.sort(key=lambda item: (item[0], item[1], item[2], item[3]))
    for item in captures:
        m = item[4]
        target = item[5]
        if check_move_from_to is not None and (m.from_square, m.to_square) == check_move_from_to:
            continue
        if not _is_engine_candidate(board, m, engine_eval) or _safe_gain(board, m) <= 0:
            continue
        san = board.san(m)
        if san != check_move_san:
            cap_name = PIECE_NAMES.get(target.piece_type, "piece")
            sq_name = chess.square_name(m.to_square)
            facts.append(f"{side_name} can capture the {cap_name} on {sq_name} with {san}.")
            break

    return facts


# A threat wins at least the exchange, or a pawn with check. Other pawn wins are too small.
MIN_THREAT_GAIN = 2


def compute_threat_fact(
    board_state: chess.Board,
    color: chess.Color,
    engine_eval: dict[str, Any] | None = None,
) -> str | None:
    """Find the most dangerous threat for the specified color.

    A threat is a move that mates or wins a piece when the other side does nothing about it.
    When the engine gives a reply, the threat must also survive a look at that line: if the reply
    leaves the winning capture on the board and the engine still does not play it, it wins nothing.
    A capture that lets the other side mate with checks is no threat either.
    """
    if board_state.is_check():
        return None

    temp = board_state.copy(stack=False)
    temp.turn = color
    temp.ep_square = None
    if not temp.is_valid():
        return None

    color_name = "White" if color == chess.WHITE else "Black"
    legal_moves = sorted(temp.legal_moves, key=_move_order)

    for m in legal_moves:
        if not temp.gives_check(m):
            continue
        temp.push(m)
        is_mate = temp.is_checkmate()
        temp.pop()
        if is_mate:
            return f"{color_name} threatens {temp.san(m)}."

    best_gain = 0
    best_move: chess.Move | None = None
    for m in legal_moves:
        target = temp.piece_at(m.to_square)
        if target is None or target.color == color:
            continue
        gain = _safe_gain(temp, m)
        if gain < (1 if temp.gives_check(m) else MIN_THREAT_GAIN):
            continue
        if gain <= best_gain or _is_ignored_by_engine(board_state, color, m, engine_eval):
            continue
        if not _allows_mate(temp, m):
            best_gain = gain
            best_move = m
    return f"{color_name} threatens {temp.san(best_move)}." if best_move else None


def _is_ignored_by_engine(
    board: chess.Board,
    color: chess.Color,
    capture: chess.Move,
    engine_eval: dict[str, Any] | None,
) -> bool:
    """Return true when the reply leaves a capture possible and the engine plays something else."""
    if board.turn == color:
        return False
    pvs = (engine_eval or {}).get("pvs") or []
    line = pvs[0].get("moves") or [] if pvs else []
    reply, following = _parse_line_move(line, 0), _parse_line_move(line, 1)
    if reply is None or following is None or reply not in board.legal_moves:
        return False
    if (following.from_square, following.to_square) == (capture.from_square, capture.to_square):
        return False
    after = board.copy(stack=False)
    after.push(reply)
    return capture in after.legal_moves and after.is_capture(capture) and _safe_gain(after, capture) > 0


def compute_moved_piece_attack_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
) -> str | None:
    """Find enemy pieces that the moved piece attacks.

    If another friendly piece supports the attack, mention that piece.
    When no attacked piece exists, return None.
    """
    if board_after.is_check():
        return None

    mover_piece = board_before.piece_at(move.from_square)
    if mover_piece is not None and mover_piece.piece_type == chess.KING:
        return None

    mover_color = board_before.turn
    to_sq = move.to_square
    move_san = board_before.san(move)
    attacks = board_after.attacks(to_sq)
    attacked_before = board_before.attacks(move.from_square)

    candidates: list[tuple[int, int, str]] = []
    for sq in attacks:
        # The piece attacked this target before the move too
        if sq in attacked_before:
            continue
        target = board_after.piece_at(sq)
        if target is not None and target.color != mover_color and target.piece_type != chess.KING:
            target_val = PIECE_VALUES.get(target.piece_type, 0)
            other_attackers = [s for s in board_after.attackers(mover_color, sq) if s != to_sq]
            other_non_pawns = [
                s for s in other_attackers
                if (other_piece := board_after.piece_at(s)) is not None
                and other_piece.piece_type not in (chess.PAWN, chess.KING)
            ]
            other_non_pawns.sort()
            if other_non_pawns:
                other_sq = other_non_pawns[0]
                other_p = board_after.piece_at(other_sq)
                if other_p is not None:
                    target_name = PIECE_NAMES.get(target.piece_type, "piece")
                    other_name = PIECE_NAMES.get(other_p.piece_type, "piece")
                    text = f"{move_san} attacks the {target_name} on {chess.square_name(sq)} together with the {other_name} on {chess.square_name(other_sq)}."
                    candidates.append((-target_val, sq, text))
            elif target.piece_type != chess.PAWN:
                target_name = PIECE_NAMES.get(target.piece_type, "piece")
                text = f"{move_san} attacks the {target_name} on {chess.square_name(sq)}."
                candidates.append((-target_val, sq, text))

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1]))
    return candidates[0][2]


class _ReplyFacts(NamedTuple):
    """What the engine reply does to the material."""

    fact: str
    """After Nf6, White's best reply is e5."""
    capture: str | None = None
    """The reply itself takes a piece and keeps it."""
    win: str | None = None
    """The reply wins a piece on the next move."""


def _describe_reply(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> _ReplyFacts | None:
    """Identify the opponent best reply, and trace the engine line to detect material gain."""
    pvs = (eval_after or {}).get("pvs") or []
    pvs_moves: list[str] = pvs[0].get("moves") or [] if pvs else []
    reply_move = _parse_line_move(pvs_moves, 0)
    if reply_move is None or reply_move not in board_after.legal_moves:
        return None

    opp_color = board_after.turn
    opp_name = "White" if opp_color == chess.WHITE else "Black"
    move_san = board_before.san(move)
    reply_san = board_after.san(reply_move)

    fact = f"After {move_san}, {opp_name}'s best reply is {reply_san}."

    def get_net_pts(b: chess.Board) -> int:
        opp_pts = sum(
            PIECE_VALUES[p.piece_type]
            for p in b.piece_map().values()
            if p.color == opp_color and p.piece_type != chess.KING
        )
        mover_pts = sum(
            PIECE_VALUES[p.piece_type]
            for p in b.piece_map().values()
            if p.color != opp_color and p.piece_type != chess.KING
        )
        return opp_pts - mover_pts

    initial_net = get_net_pts(board_after)

    sim = board_after.copy(stack=False)
    cap = sim.piece_at(reply_move.to_square)
    cap_sq_idx = reply_move.to_square
    if cap is None and board_after.is_en_passant(reply_move):
        cap_sq_idx = reply_move.to_square + (-8 if opp_color == chess.WHITE else 8)
        cap = sim.piece_at(cap_sq_idx)
    sim.push(reply_move)

    for uci in pvs_moves[1:3]:
        try:
            m = chess.Move.from_uci(uci)
            if m in sim.legal_moves:
                sim.push(m)
            else:
                break
        except ValueError:
            break

    # Case 1: reply_move captures a piece
    if cap is not None and cap.color != opp_color and cap.piece_type != chess.KING:
        cap_val = PIECE_VALUES.get(cap.piece_type, 0)
        net_gain = get_net_pts(sim) - initial_net
        if net_gain >= cap_val:
            cap_name = PIECE_NAMES.get(cap.piece_type, "piece")
            cap_sq = chess.square_name(cap_sq_idx)
            capture = f"After {move_san}, {opp_name} captures the {cap_name} on {cap_sq} with {reply_san}."
            return _ReplyFacts(fact, capture=capture)

    # Case 2: reply_move does not capture a non-pawn piece
    if (cap is None or cap.piece_type == chess.PAWN) and len(pvs_moves) >= 3:
        sim2 = board_after.copy(stack=False)
        sim2.push(reply_move)
        try:
            m1 = chess.Move.from_uci(pvs_moves[1])
            if m1 in sim2.legal_moves:
                sim2.push(m1)
                m2 = chess.Move.from_uci(pvs_moves[2])
                if m2 in sim2.legal_moves:
                    cap3 = sim2.piece_at(m2.to_square)
                    if cap3 is not None and cap3.color != opp_color and cap3.piece_type not in (chess.PAWN, chess.KING):
                        sim2.push(m2)
                        if len(pvs_moves) >= 4:
                            try:
                                m3 = chess.Move.from_uci(pvs_moves[3])
                                if m3 in sim2.legal_moves:
                                    sim2.push(m3)
                            except ValueError:
                                pass
                        net_gain = get_net_pts(sim2) - initial_net
                        if net_gain >= 2:
                            cap_name = PIECE_NAMES.get(cap3.piece_type, "piece")
                            sq_name = chess.square_name(m2.to_square)
                            p_before = board_before.piece_at(m2.to_square)
                            p_after = board_after.piece_at(m2.to_square)
                            stood_on_sq = (
                                (
                                    p_before is not None
                                    and p_before.piece_type == cap3.piece_type
                                    and p_before.color == cap3.color
                                )
                                or (
                                    p_after is not None
                                    and p_after.piece_type == cap3.piece_type
                                    and p_after.color == cap3.color
                                )
                            )
                            where = f" on {sq_name}" if stood_on_sq else ""
                            return _ReplyFacts(fact, win=f"After {reply_san}, {opp_name} wins the {cap_name}{where}.")
        except ValueError:
            pass

    return _ReplyFacts(fact)


def compute_reply_and_material_change_facts(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> list[str]:
    """Return the facts of _describe_reply() as a list."""
    facts = _describe_reply(board_before, move, board_after, eval_after)
    return [f for f in facts if f] if facts else []


def is_between(sq_mid: int, sq1: int, sq2: int) -> bool:
    """Check if a square lies between two squares on a line.

    If the three squares align, check the intermediate square.
    Return true when the square lies between the endpoints.
    """
    r1, c1 = divmod(sq1, 8)
    rm, cm = divmod(sq_mid, 8)
    r2, c2 = divmod(sq2, 8)
    dr, dc = r2 - r1, c2 - c1

    if dr == 0 and dc != 0:
        return r1 == rm and min(c1, c2) < cm < max(c1, c2)
    if dc == 0 and dr != 0:
        return c1 == cm and min(r1, r2) < rm < max(r1, r2)
    if abs(dr) == abs(dc) and dr != 0:
        drm, dcm = rm - r1, cm - c1
        if abs(drm) != abs(dcm):
            return False
        if (dr > 0) != (drm > 0) or (dc > 0) != (dcm > 0):
            return False
        return abs(drm) < abs(dr)
    return False


def _get_ray_directions(piece_type: chess.PieceType) -> list[tuple[int, int]]:
    """Return direction vectors for sliding pieces.

    Bishops move diagonally.
    Rooks move orthogonally.
    Queens move in all eight directions.
    """
    diag = [(1, 1), (1, -1), (-1, 1), (-1, -1)]
    orth = [(1, 0), (-1, 0), (0, 1), (0, -1)]
    if piece_type == chess.BISHOP:
        return diag
    if piece_type == chess.ROOK:
        return orth
    if piece_type == chess.QUEEN:
        return diag + orth
    return []


def _scan_ray(
    board: chess.Board,
    start_sq: int,
    dr: int,
    dc: int,
) -> tuple[int | None, chess.Piece | None, int | None, chess.Piece | None]:
    """Scan along a direction vector for the first two pieces.

    Trace squares step by step.
    Record the first two pieces encountered on the ray.
    """
    r = start_sq // 8 + dr
    c = start_sq % 8 + dc
    first_sq: int | None = None
    first_p: chess.Piece | None = None
    second_sq: int | None = None
    second_p: chess.Piece | None = None

    while 0 <= r < 8 and 0 <= c < 8:
        sq = r * 8 + c
        p = board.piece_at(sq)
        if p is not None:
            if first_sq is None:
                first_sq = sq
                first_p = p
            elif second_sq is None:
                second_sq = sq
                second_p = p
                break
        r += dr
        c += dc

    return first_sq, first_p, second_sq, second_p


def _can_be_won(board: chess.Board, sq: int, *, equal_trade_counts: bool) -> bool:
    """Return true when the side to move can take the piece on sq and profit.

    A fork, pin, or skewer by a piece that can simply be taken is not a real threat.
    """
    piece = board.piece_at(sq)
    if piece is None:
        return False
    capturers = [m.from_square for m in board.legal_moves if m.to_square == sq]
    if not capturers:
        return False
    if not board.attackers(piece.color, sq):
        return True
    piece_val = PIECE_VALUES.get(piece.piece_type, 0)
    cheapest = min(PIECE_VALUES.get(board.piece_type_at(f) or 0, 0) for f in capturers)
    return cheapest <= piece_val if equal_trade_counts else cheapest < piece_val


def _check_fork_on_board(
    board: chess.Board,
    attacker_sq: int,
    attacker_color: chess.Color,
) -> tuple[tuple[chess.Piece, int], tuple[chess.Piece, int]] | None:
    """Find the top two enemy pieces forked by the piece on attacker_sq."""
    attacker_piece = board.piece_at(attacker_sq)
    if attacker_piece is None or attacker_piece.piece_type == chess.KING:
        return None
    if _can_be_won(board, attacker_sq, equal_trade_counts=True):
        return None
    attacker_val = PIECE_VALUES.get(attacker_piece.piece_type, 0)
    opp_color = not attacker_color
    attacks = board.attacks(attacker_sq)

    candidates: list[tuple[chess.Piece, int]] = []
    for sq in attacks:
        target = board.piece_at(sq)
        if target is None or target.color != opp_color:
            continue
        if target.piece_type == chess.KING:
            candidates.append((target, sq))
        else:
            target_val = PIECE_VALUES.get(target.piece_type, 0)
            is_undefended = not board.is_attacked_by(opp_color, sq)
            is_higher_val = target_val > attacker_val
            if is_undefended or is_higher_val:
                candidates.append((target, sq))

    if not candidates:
        return None

    # A pawn is never the point of a fork
    candidates = [
        t
        for t in candidates
        if t[0].piece_type == chess.KING or PIECE_VALUES.get(t[0].piece_type, 0) >= 3
    ]

    if len(candidates) < 2:
        return None

    candidates.sort(
        key=lambda item: (
            -(100 if item[0].piece_type == chess.KING else PIECE_VALUES.get(item[0].piece_type, 0)),
            item[1],
        )
    )
    return candidates[0], candidates[1]


def compute_fork_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Detect a fork by the moved piece or the best reply piece.

    A fork attacks two or more high value or undefended pieces.
    If the moved piece forks, return the fork fact.
    If the best reply forks, return the reply fork fact.
    """
    mover_color = board_before.turn
    pair = _check_fork_on_board(board_after, move.to_square, mover_color)
    if pair is not None:
        move_san = board_before.san(move)
        p1_name = PIECE_NAMES.get(pair[0][0].piece_type, "piece")
        sq1_name = chess.square_name(pair[0][1])
        p2_name = PIECE_NAMES.get(pair[1][0].piece_type, "piece")
        sq2_name = chess.square_name(pair[1][1])
        return f"{move_san} forks the {p1_name} on {sq1_name} and the {p2_name} on {sq2_name}."

    if eval_after and eval_after.get("pvs") and eval_after["pvs"][0].get("moves"):
        reply_uci = eval_after["pvs"][0]["moves"][0]
        try:
            reply_move = chess.Move.from_uci(reply_uci)
            if reply_move in board_after.legal_moves:
                sim = board_after.copy(stack=False)
                sim.push(reply_move)
                pair_reply = _check_fork_on_board(sim, reply_move.to_square, not mover_color)
                if pair_reply is not None:
                    reply_san = board_after.san(reply_move)
                    p1_name = PIECE_NAMES.get(pair_reply[0][0].piece_type, "piece")
                    sq1_name = chess.square_name(pair_reply[0][1])
                    p2_name = PIECE_NAMES.get(pair_reply[1][0].piece_type, "piece")
                    sq2_name = chess.square_name(pair_reply[1][1])
                    return f"{reply_san} forks the {p1_name} on {sq1_name} and the {p2_name} on {sq2_name}."
        except ValueError:
            pass

    return None


def _check_pin_on_board(
    board: chess.Board,
    slider_sq: int,
    slider_color: chess.Color,
) -> tuple[int, chess.Piece, int, chess.Piece] | None:
    """Find the highest priority enemy piece pinned along a ray from slider_sq."""
    slider = board.piece_at(slider_sq)
    if slider is None or slider.piece_type not in (chess.BISHOP, chess.ROOK, chess.QUEEN):
        return None
    if _can_be_won(board, slider_sq, equal_trade_counts=False):
        return None

    opp_color = not slider_color
    directions = _get_ray_directions(slider.piece_type)
    candidates: list[tuple[int, int, chess.Piece, int, chess.Piece]] = []

    for dr, dc in directions:
        f_sq, f_p, s_sq, s_p = _scan_ray(board, slider_sq, dr, dc)
        if f_sq is None or f_p is None or f_p.color != opp_color:
            continue
        if f_p.piece_type == chess.KING:
            continue
        if s_sq is None or s_p is None or s_p.color != opp_color:
            continue

        f_val = PIECE_VALUES.get(f_p.piece_type, 0)
        s_val = PIECE_VALUES.get(s_p.piece_type, 0)

        is_absolute = (s_p.piece_type == chess.KING)
        is_relative = s_p.piece_type in (chess.QUEEN, chess.ROOK) and s_val > f_val >= 3

        if is_absolute or is_relative:
            target_rank = 100 if is_absolute else s_val
            candidates.append((-target_rank, f_sq, f_p, s_sq, s_p))

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1]))
    top = candidates[0]
    return top[1], top[2], top[3], top[4]


def compute_pin_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Detect a pin by the moved piece or the best reply piece.

    A pin holds a piece in front of a more valuable piece.
    If the moved piece pins, return the pin fact.
    If the best reply pins, return the reply pin fact.
    """
    mover_color = board_before.turn
    res = _check_pin_on_board(board_after, move.to_square, mover_color)
    if res is not None:
        move_san = board_before.san(move)
        f_sq, f_p, s_sq, s_p = res
        p_name = PIECE_NAMES.get(f_p.piece_type, "piece")
        sq_name = chess.square_name(f_sq)
        tgt_name = PIECE_NAMES.get(s_p.piece_type, "piece")
        tgt_sq = chess.square_name(s_sq)
        return f"{move_san} pins the {p_name} on {sq_name} to the {tgt_name} on {tgt_sq}."

    if eval_after and eval_after.get("pvs") and eval_after["pvs"][0].get("moves"):
        reply_uci = eval_after["pvs"][0]["moves"][0]
        try:
            reply_move = chess.Move.from_uci(reply_uci)
            if reply_move in board_after.legal_moves:
                sim = board_after.copy(stack=False)
                sim.push(reply_move)
                res_reply = _check_pin_on_board(sim, reply_move.to_square, not mover_color)
                if res_reply is not None:
                    reply_san = board_after.san(reply_move)
                    f_sq, f_p, s_sq, s_p = res_reply
                    p_name = PIECE_NAMES.get(f_p.piece_type, "piece")
                    sq_name = chess.square_name(f_sq)
                    tgt_name = PIECE_NAMES.get(s_p.piece_type, "piece")
                    tgt_sq = chess.square_name(s_sq)
                    return f"{reply_san} pins the {p_name} on {sq_name} to the {tgt_name} on {tgt_sq}."
        except ValueError:
            pass

    return None


def _check_skewer_on_board(
    board: chess.Board,
    slider_sq: int,
    slider_color: chess.Color,
) -> tuple[int, chess.Piece, int, chess.Piece] | None:
    """Find the highest priority enemy piece skewered along a ray from slider_sq."""
    slider = board.piece_at(slider_sq)
    if slider is None or slider.piece_type not in (chess.BISHOP, chess.ROOK, chess.QUEEN):
        return None
    if _can_be_won(board, slider_sq, equal_trade_counts=False):
        return None

    opp_color = not slider_color
    directions = _get_ray_directions(slider.piece_type)
    candidates: list[tuple[int, int, int, chess.Piece, int, chess.Piece]] = []

    for dr, dc in directions:
        f_sq, f_p, s_sq, s_p = _scan_ray(board, slider_sq, dr, dc)
        if f_sq is None or f_p is None or f_p.color != opp_color:
            continue
        if f_p.piece_type not in (chess.KING, chess.QUEEN, chess.ROOK):
            continue
        if s_sq is None or s_p is None or s_p.color != opp_color:
            continue
        if s_p.piece_type == chess.KING:
            continue

        f_val = 100 if f_p.piece_type == chess.KING else PIECE_VALUES.get(f_p.piece_type, 0)
        s_val = PIECE_VALUES.get(s_p.piece_type, 0)

        if 3 <= s_val <= f_val:
            candidates.append((-f_val, -s_val, f_sq, f_p, s_sq, s_p))

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    top = candidates[0]
    return top[2], top[3], top[4], top[5]


def compute_skewer_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Detect a skewer by the moved piece or the best reply piece.

    A skewer attacks a high value piece with a piece behind it.
    If the moved piece skewers, return the skewer fact.
    If the best reply skewers, return the reply skewer fact.
    """
    mover_color = board_before.turn
    res = _check_skewer_on_board(board_after, move.to_square, mover_color)
    if res is not None:
        move_san = board_before.san(move)
        f_sq, f_p, s_sq, s_p = res
        p1_name = PIECE_NAMES.get(f_p.piece_type, "piece")
        sq1_name = chess.square_name(f_sq)
        p2_name = PIECE_NAMES.get(s_p.piece_type, "piece")
        sq2_name = chess.square_name(s_sq)
        return f"{move_san} skewers the {p1_name} on {sq1_name} and the {p2_name} on {sq2_name}."

    if eval_after and eval_after.get("pvs") and eval_after["pvs"][0].get("moves"):
        reply_uci = eval_after["pvs"][0]["moves"][0]
        try:
            reply_move = chess.Move.from_uci(reply_uci)
            if reply_move in board_after.legal_moves:
                sim = board_after.copy(stack=False)
                sim.push(reply_move)
                res_reply = _check_skewer_on_board(sim, reply_move.to_square, not mover_color)
                if res_reply is not None:
                    reply_san = board_after.san(reply_move)
                    f_sq, f_p, s_sq, s_p = res_reply
                    p1_name = PIECE_NAMES.get(f_p.piece_type, "piece")
                    sq1_name = chess.square_name(f_sq)
                    p2_name = PIECE_NAMES.get(s_p.piece_type, "piece")
                    sq2_name = chess.square_name(s_sq)
                    return f"{reply_san} skewers the {p1_name} on {sq1_name} and the {p2_name} on {sq2_name}."
        except ValueError:
            pass

    return None


def compute_discovered_attack_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
) -> str | None:
    """Detect a discovered attack created by moving a piece.

    Moving a piece unblocks a friendly sliding piece attack.
    If an attack opens against a king, queen, rook, or undefended minor piece, return the fact.
    """
    mover_color = board_before.turn
    opp_color = not mover_color
    from_sq = move.from_square
    to_sq = move.to_square

    candidates: list[tuple[int, int, chess.Piece, int, chess.Piece]] = []

    for sq1 in board_after.piece_map():
        slider = board_after.piece_at(sq1)
        if slider is None or slider.color != mover_color:
            continue
        if slider.piece_type not in (chess.BISHOP, chess.ROOK, chess.QUEEN):
            continue
        if sq1 == to_sq:
            continue

        for sq2 in board_after.attacks(sq1):
            target = board_after.piece_at(sq2)
            if target is None or target.color != opp_color:
                continue

            if target.piece_type == chess.KING:
                target_val = 100
            elif target.piece_type in (chess.QUEEN, chess.ROOK):
                target_val = PIECE_VALUES.get(target.piece_type, 0)
                # An equal, defended target is only a trade offer
                if target_val <= PIECE_VALUES.get(
                    slider.piece_type, 0
                ) and board_after.is_attacked_by(opp_color, sq2):
                    continue
            elif target.piece_type in (chess.BISHOP, chess.KNIGHT):
                if not board_after.is_attacked_by(opp_color, sq2):
                    target_val = PIECE_VALUES.get(target.piece_type, 0)
                else:
                    continue
            else:
                continue

            if is_between(from_sq, sq1, sq2):
                if sq2 not in board_before.attacks(sq1):
                    candidates.append((-target_val, sq1, slider, sq2, target))

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1]))
    top = candidates[0]
    move_san = board_before.san(move)
    slider_name = PIECE_NAMES.get(top[2].piece_type, "piece")
    sq1_name = chess.square_name(top[1])
    target_name = PIECE_NAMES.get(top[4].piece_type, "piece")
    sq2_name = chess.square_name(top[3])
    return f"{move_san} opens a discovered attack from the {slider_name} on {sq1_name} against the {target_name} on {sq2_name}."


def compute_mate_threat_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Detect a forced checkmate or checkmate threat from engine evaluations.

    If the mover has forced mate, report the moves to mate.
    If the opponent has forced mate, report the checkmate threat.
    """
    if not eval_after or not eval_after.get("pvs"):
        return None
    pvs = eval_after["pvs"]
    if not pvs or "score" not in pvs[0]:
        return None
    score = pvs[0]["score"]
    if score.get("type") != "mate":
        return None
    val = int(score.get("value", 0))
    if val == 0:
        return None
    moves = pvs[0].get("moves", [])
    if not moves:
        return None
    try:
        reply_move = chess.Move.from_uci(moves[0])
        if reply_move not in board_after.legal_moves:
            return None
    except ValueError:
        return None

    reply_san = board_after.san(reply_move)
    mover_color = board_before.turn
    mover_name = "White" if mover_color == chess.WHITE else "Black"
    opp_name = "Black" if mover_color == chess.WHITE else "White"
    mover_has_mate = (val > 0 if mover_color == chess.WHITE else val < 0)
    n = abs(val)
    moves_str = "move" if n == 1 else "moves"

    if mover_has_mate:
        claim = f"{mover_name} has a forced checkmate in {n} {moves_str}"
        board_next = board_after.copy(stack=False)
        board_next.push(reply_move)
        try:
            next_move = chess.Move.from_uci(moves[1]) if len(moves) > 1 else None
        except ValueError:
            next_move = None
        if next_move is None or next_move not in board_next.legal_moves:
            return f"{claim}."
        return f"{claim} starting with {board_next.san(next_move)}."
    if n > 1:
        return f"{opp_name} can force checkmate in {n} moves with {reply_san}."
    return f"{opp_name} threatens checkmate with {reply_san}."


def compute_recapture_activity_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Detect whether an opponent recapture centralizes or activates a piece.

    Check whether the played move is a capture and the top reply recaptures there.
    When that recapture enters the center or gains activity, return a fact.
    """
    if not board_before.is_capture(move):
        return None
    if not eval_after or not eval_after.get("pvs"):
        return None
    pvs = eval_after["pvs"]
    if not pvs or not pvs[0].get("moves"):
        return None

    try:
        reply_move = chess.Move.from_uci(pvs[0]["moves"][0])
    except ValueError:
        return None
    if reply_move not in board_after.legal_moves:
        return None
    if reply_move.to_square != move.to_square or not board_after.is_capture(reply_move):
        return None

    recap_piece = board_after.piece_at(reply_move.from_square)
    if recap_piece is None or recap_piece.piece_type not in (
        chess.KNIGHT,
        chess.BISHOP,
        chess.ROOK,
        chess.QUEEN,
    ):
        return None

    move_san = board_before.san(move)
    reply_san = board_after.san(reply_move)
    opp_color = board_after.turn
    opp_name = "White" if opp_color == chess.WHITE else "Black"
    piece_name = PIECE_NAMES.get(recap_piece.piece_type, "piece")

    if (
        reply_move.to_square in CENTRAL_SQUARES
        and reply_move.from_square not in CENTRAL_SQUARES
    ):
        return f"After {move_san}, {opp_name}'s recapture {reply_san} centralizes the {piece_name}."

    mobility_before = _piece_mobility(board_after, reply_move.from_square)
    sim_reply = board_after.copy(stack=False)
    sim_reply.push(reply_move)
    mobility_after = _piece_mobility(sim_reply, reply_move.to_square)

    back_rank = 0 if opp_color == chess.WHITE else 7
    developed_from_back = (
        chess.square_rank(reply_move.from_square) == back_rank
        and reply_move.to_square in EXTENDED_CENTER_SQUARES
    )
    if developed_from_back or mobility_after >= mobility_before + 2:
        return f"After {move_san}, {opp_name}'s recapture {reply_san} increases {piece_name} activity."

    return None


def compute_refutation_reason_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_before: dict[str, Any],
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Explain what the best move accomplishes when the played move is bad.

    When the verdict is Inaccuracy, Mistake, or Blunder, check the best move.
    Report tactical gains, central pawn space or tension, king safety, or activity.
    """
    verdict = classify_verdict(eval_before, eval_after, move.uci())
    _ = board_after
    if verdict not in ("Inaccuracy", "Mistake", "Blunder"):
        return None

    pvs = eval_before.get("pvs", [])
    if not pvs or not pvs[0].get("moves"):
        return None
    best_uci = pvs[0]["moves"][0]
    if _canonical_move_uci(board_before, best_uci) == move.uci():
        return None

    try:
        best_move = chess.Move.from_uci(best_uci)
        if best_move not in board_before.legal_moves:
            return None
    except ValueError:
        return None

    best_san = board_before.san(best_move)
    if best_san == board_before.san(move):
        return None
    mover_color = board_before.turn
    opp_color = not mover_color
    best_to = best_move.to_square
    best_piece = board_before.piece_at(best_move.from_square)

    # 1. Best move ends the game, or captures a piece
    board_best = board_before.copy(stack=False)
    board_best.push(best_move)
    if board_best.is_checkmate():
        return f"Best move {best_san} is checkmate."
    if board_before.is_capture(best_move):
        cap_sq = best_to
        target = board_before.piece_at(best_to)
        if target is None and board_before.is_en_passant(best_move):
            cap_sq = best_to + (-8 if mover_color == chess.WHITE else 8)
            target = board_before.piece_at(cap_sq)
        if target is not None:
            target_name = PIECE_NAMES.get(target.piece_type, "piece")
            sq_name = chess.square_name(cap_sq)
            return f"Best move {best_san} captures the {target_name} on {sq_name}."

    forked = _check_fork_on_board(board_best, best_to, mover_color)
    if forked is not None:
        one, two = (f"{PIECE_NAMES[p.piece_type]} on {chess.square_name(sq)}" for p, sq in forked)
        return f"Best move {best_san} forks the {one} and the {two}."

    # 2. Best move defends a hanging piece
    defended_candidates: list[tuple[int, int, chess.Piece]] = []
    for sq in board_best.attacks(best_to):
        if sq != best_to:
            p = board_best.piece_at(sq)
            if p and p.color == mover_color and p.piece_type != chess.KING:
                if board_before.is_attacked_by(opp_color, sq) and not board_before.is_attacked_by(mover_color, sq):
                    defended_candidates.append((PIECE_VALUES.get(p.piece_type, 0), sq, p))

    if defended_candidates:
        defended_candidates.sort(key=lambda item: (-item[0], item[1]))
        top_p = defended_candidates[0][2]
        top_sq = defended_candidates[0][1]
        piece_name = PIECE_NAMES.get(top_p.piece_type, "piece")
        sq_name = chess.square_name(top_sq)
        return f"Best move {best_san} defends the {piece_name} on {sq_name}."

    # 3. Best move develops a piece and prepares castling
    if board_before.has_castling_rights(mover_color) and board_before.fullmove_number <= 12:
        if best_piece and best_piece.piece_type in (chess.KNIGHT, chess.BISHOP):
            start_sqs = WHITE_START_MINORS if mover_color == chess.WHITE else BLACK_START_MINORS
            if best_move.from_square in start_sqs:
                piece_name = PIECE_NAMES.get(best_piece.piece_type, "piece")
                return f"Best move {best_san} develops the {piece_name} and prepares castling."

    # 4. Central pawn advance: space, tension, or pawn attack on a piece
    if best_piece and best_piece.piece_type == chess.PAWN:
        played_is_pawn_capture = _is_pawn_takes_pawn(board_before, move)
        played_to = move.to_square
        played_to_sq = chess.square_name(played_to)

        # 4a. Central pawn advance attacking an enemy non-pawn, non-king piece
        if best_to in EXTENDED_CENTER_SQUARES:
            attacked_targets: list[tuple[int, int, chess.Piece]] = []
            for t_sq in board_best.attacks(best_to):
                target = board_best.piece_at(t_sq)
                if (
                    target is not None
                    and target.color == opp_color
                    and target.piece_type not in (chess.PAWN, chess.KING)
                    and board_before.piece_at(t_sq) is not None
                ):
                    attacked_targets.append((PIECE_VALUES.get(target.piece_type, 0), t_sq, target))
            if attacked_targets:
                attacked_targets.sort(key=lambda item: (-item[0], item[1]))
                top_target = attacked_targets[0][2]
                t_sq_name = chess.square_name(attacked_targets[0][1])
                target_name = PIECE_NAMES.get(top_target.piece_type, "piece")
                if best_to in CENTER_45_SQUARES:
                    if played_is_pawn_capture and played_to in CENTRAL_SQUARES:
                        return (
                            f"Best move {best_san} gains space and attacks the "
                            f"{target_name} on {t_sq_name} instead of trading in the center."
                        )
                    return f"Best move {best_san} gains central space and attacks the {target_name} on {t_sq_name}."
                return f"Best move {best_san} attacks the {target_name} on {t_sq_name}."

        # 4b. Space-gaining central or 4th/5th-rank pawn push
        if best_to in CENTER_45_SQUARES:
            if played_is_pawn_capture and played_to in EXTENDED_CENTER_SQUARES:
                return f"Best move {best_san} keeps central space and tension instead of trading on {played_to_sq}."
            if best_to in CENTRAL_SQUARES:
                return f"Best move {best_san} claims central space on {chess.square_name(best_to)}."
            return f"Best move {best_san} gains space and challenges the center."

        # 4c. Solid tension-holding pawn move
        if best_to in EXTENDED_CENTER_SQUARES and played_is_pawn_capture and played_to in CENTRAL_SQUARES:
            return f"Best move {best_san} maintains central tension instead of trading on {played_to_sq}."

    # 5. Best move castles to keep the king safe
    if board_before.is_castling(best_move):
        return f"Best move {best_san} castles to keep the king safe."

    # 6. Best move saves an attacked piece
    if best_piece and best_piece.piece_type in (
        chess.KNIGHT,
        chess.BISHOP,
        chess.ROOK,
        chess.QUEEN,
    ):
        piece_name = PIECE_NAMES.get(best_piece.piece_type, "piece")
        if (
            board_before.is_attacked_by(opp_color, best_move.from_square)
            and not board_best.is_attacked_by(opp_color, best_to)
            and _is_en_prise(board_before, best_move.from_square)
        ):
            return f"Best move {best_san} moves the attacked {piece_name} to safety."

        # 7. Piece centralization, open file, or activity gain
        if best_to in CENTRAL_SQUARES and best_move.from_square not in CENTRAL_SQUARES:
            return f"Best move {best_san} centralizes the {piece_name}."

        if best_piece.piece_type == chess.ROOK:
            rook_file_kind = _classify_rook_file_move(
                board_before, board_best, best_move.from_square, best_to, mover_color
            )
            if rook_file_kind == "open":
                return f"Best move {best_san} places the rook on an open file."
            if rook_file_kind == "half-open":
                return f"Best move {best_san} places the rook on a half-open file."

        mobility_before = _piece_mobility(board_before, best_move.from_square)
        mobility_after = _piece_mobility(board_best, best_to)
        if mobility_after >= mobility_before + 2:
            return f"Best move {best_san} increases {piece_name} activity."

    return None


def _mover_net_material(board: chess.Board, mover_color: chess.Color) -> int:
    """Compute material point difference from mover_color perspective."""
    net = 0
    for p in board.piece_map().values():
        if p.piece_type == chess.KING:
            continue
        val = PIECE_VALUES.get(p.piece_type, 0)
        net += val if p.color == mover_color else -val
    return net


def _count_mover_central_pawns(board: chess.Board, mover_color: chess.Color) -> int:
    """Count mover pawns on the center squares and fifth-rank extended center."""
    rank_5 = 4 if mover_color == chess.WHITE else 3
    count = 0
    for sq in board.pieces(chess.PAWN, mover_color):
        if sq in CENTRAL_SQUARES or (
            chess.square_rank(sq) == rank_5 and 2 <= chess.square_file(sq) <= 5
        ):
            count += 1
    return count


def _net_piece_mobility(board: chess.Board, mover_color: chess.Color) -> int:
    """Compute net non-pawn, non-king mobility difference for mover_color."""
    opp_color = not mover_color
    mover_mob = 0
    opp_mob = 0
    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        for sq in board.pieces(pt, mover_color):
            mover_mob += _piece_mobility(board, sq)
        for sq in board.pieces(pt, opp_color):
            opp_mob += _piece_mobility(board, sq)
    return mover_mob - opp_mob


def _settled_material(
    states_meta: list[tuple[chess.Board, bool, int]],
    pv_moves: list[str],
    common_plies: int,
    mover_color: chess.Color,
    next_pv_idx: int,
) -> int:
    """Settle one recapture ply when the horizon ends in a capture."""
    eq_board, was_cap, cap_to_sq = states_meta[common_plies - 1]
    if was_cap and 0 <= next_pv_idx < len(pv_moves):
        try:
            next_move = chess.Move.from_uci(pv_moves[next_pv_idx])
        except ValueError:
            next_move = None
        if (
            next_move is not None
            and next_move in eq_board.legal_moves
            and not _is_king_takes_friendly_rook(eq_board, next_move)
            and eq_board.is_capture(next_move)
            and next_move.to_square == cap_to_sq
        ):
            settled = eq_board.copy(stack=False)
            settled.push(next_move)
            return _mover_net_material(settled, mover_color)
    return _mover_net_material(eq_board, mover_color)


def compute_line_comparison_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_before: dict[str, Any],
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Compare key positional or material differences between played and best lines.

    Simulate up to four plies from board_before for both lines on bad moves.
    Report the highest priority concrete difference.
    """
    verdict = classify_verdict(eval_before, eval_after, move.uci())
    if verdict not in ("Inaccuracy", "Mistake", "Blunder"):
        return None
    if not eval_after:
        return None

    pvs_before = eval_before.get("pvs", [])
    pvs_after = eval_after.get("pvs", [])
    if not pvs_before or not pvs_before[0].get("moves"):
        return None
    if not pvs_after or not pvs_after[0].get("moves"):
        return None

    best_uci = pvs_before[0]["moves"][0]
    if _canonical_move_uci(board_before, best_uci) == move.uci():
        return None
    try:
        best_move = chess.Move.from_uci(best_uci)
        if best_move not in board_before.legal_moves:
            return None
    except ValueError:
        return None

    mover_color = board_before.turn
    opp_color = not mover_color
    mover_name = "White" if mover_color == chess.WHITE else "Black"
    move_san = board_before.san(move)
    best_san = board_before.san(best_move)
    if best_san == move_san:
        return None

    played_pv_moves = list(pvs_after[0]["moves"])
    played_sim = board_after.copy(stack=False)
    mover_castled_played = board_before.is_castling(move)
    played_states_meta: list[tuple[chess.Board, bool, int]] = [
        (played_sim.copy(stack=False), board_before.is_capture(move), move.to_square)
    ]
    played_castled_at_ply: list[bool] = [mover_castled_played]
    for uci in played_pv_moves[:3]:
        try:
            m = chess.Move.from_uci(uci)
        except ValueError:
            break
        if m not in played_sim.legal_moves:
            break
        if played_sim.turn == mover_color and played_sim.is_castling(m):
            mover_castled_played = True
        was_cap = played_sim.is_capture(m)
        played_sim.push(m)
        played_states_meta.append((played_sim.copy(stack=False), was_cap, m.to_square))
        played_castled_at_ply.append(mover_castled_played)

    best_pv_moves = list(pvs_before[0]["moves"])
    best_sim = board_before.copy(stack=False)
    best_states_meta: list[tuple[chess.Board, bool, int]] = []
    for uci in best_pv_moves[:4]:
        try:
            m = chess.Move.from_uci(uci)
        except ValueError:
            break
        if m not in best_sim.legal_moves:
            break
        was_cap = best_sim.is_capture(m)
        best_sim.push(m)
        best_states_meta.append((best_sim.copy(stack=False), was_cap, m.to_square))

    if not best_states_meta:
        return None

    # 0. Checkmate delivered or avoided
    best_final = best_states_meta[-1][0]
    played_final = played_states_meta[-1][0]
    best_mate_by_mover = best_final.is_checkmate() and best_final.turn == opp_color
    played_mate_by_mover = played_final.is_checkmate() and played_final.turn == opp_color
    played_mate_by_opp = played_final.is_checkmate() and played_final.turn == mover_color
    best_mate_by_opp = best_final.is_checkmate() and best_final.turn == mover_color

    if best_mate_by_mover and not played_mate_by_mover:
        return f"Unlike {move_san}, the best line with {best_san} leads to checkmate."
    if played_mate_by_opp and not best_mate_by_opp:
        return f"Unlike {move_san}, {best_san} avoids checkmate."

    # Equalize ply count across simulated lines before comparing state metrics
    common_plies = min(len(played_states_meta), len(best_states_meta))
    if common_plies % 2 == 1:
        common_plies -= 1
    if common_plies < 2:
        return None

    played_eq = played_states_meta[common_plies - 1][0]
    best_eq = best_states_meta[common_plies - 1][0]
    mover_castled_played = played_castled_at_ply[common_plies - 1]

    # 1. Material difference (settle 1 immediate recapture ply when horizon ends in a capture)
    mat_before = _mover_net_material(board_before, mover_color)
    mat_played = _settled_material(
        played_states_meta, played_pv_moves, common_plies, mover_color, common_plies - 1
    )
    mat_best = _settled_material(
        best_states_meta, best_pv_moves, common_plies, mover_color, common_plies
    )
    mat_diff = mat_best - mat_played
    if mat_diff >= 1:
        if mat_diff >= 2:
            if mat_played < mat_before:
                return f"Unlike {move_san}, the best line with {best_san} avoids losing material."
            return f"Unlike {move_san}, the best line with {best_san} wins material."
        if mat_played < mat_before:
            return f"Unlike {move_san}, the best line with {best_san} avoids losing a pawn."
        return f"Unlike {move_san}, the best line with {best_san} wins a pawn."

    # 2. Mover central pawn control, when the best move itself is the central pawn move
    if board_before.piece_type_at(best_move.from_square) == chess.PAWN and _count_mover_central_pawns(
        best_eq, mover_color
    ) > _count_mover_central_pawns(played_eq, mover_color):
        return f"Unlike {move_san}, {best_san} keeps stronger central pawn control."

    # 3. King safety, when the best move itself castles or the played line ends in check
    played_in_check = played_eq.turn == mover_color and played_eq.is_check()
    best_in_check = best_eq.turn == mover_color and best_eq.is_check()
    if (board_before.is_castling(best_move) and not mover_castled_played) or (
        played_in_check and not best_in_check
    ):
        return f"Unlike {move_san}, {best_san} gives {mover_name} better king safety."

    # 4. Piece activity
    if _net_piece_mobility(best_eq, mover_color) - _net_piece_mobility(played_eq, mover_color) >= 4:
        return f"Unlike {move_san}, {best_san} leaves {mover_name} with more active pieces."

    return None


def compute_move_positional_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
) -> str | None:
    """Compute a positional fact describing what a quiet or strategic move does."""
    move_san = board_before.san(move)
    mover_color = board_before.turn
    piece = board_before.piece_at(move.from_square)
    if piece is None:
        return None

    if board_before.is_castling(move):
        return f"{move_san} castles to safeguard the king."

    to_sq = move.to_square
    to_sq_name = chess.square_name(to_sq)

    if piece.piece_type == chess.PAWN:
        is_cap = board_before.is_capture(move)
        if _is_pawn_takes_pawn(board_before, move) and to_sq in CENTRAL_SQUARES:
            return f"{move_san} releases central tension on {to_sq_name}."
        if not is_cap and to_sq in CENTRAL_SQUARES:
            return f"{move_san} claims central space on {to_sq_name}."
        if not is_cap and to_sq in WING_CENTER_45_SQUARES:
            return f"{move_san} gains space and challenges the center."
        return None

    piece_name = PIECE_NAMES.get(piece.piece_type, "piece")
    if piece.piece_type in (chess.KNIGHT, chess.BISHOP):
        start_sqs = WHITE_START_MINORS if mover_color == chess.WHITE else BLACK_START_MINORS
        if move.from_square in start_sqs and to_sq in EXTENDED_CENTER_SQUARES:
            return f"{move_san} develops the {piece_name} toward the center."

    if piece.piece_type in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        if to_sq in CENTRAL_SQUARES and move.from_square not in CENTRAL_SQUARES:
            return f"{move_san} centralizes the {piece_name}."

    if piece.piece_type == chess.ROOK:
        rook_file_kind = _classify_rook_file_move(board_before, board_after, move.from_square, to_sq, mover_color)
        if rook_file_kind is not None:
            file_letter = FILE_LETTERS[chess.square_file(to_sq)]
            if rook_file_kind == "open":
                return f"{move_san} places the rook on the open {file_letter}-file."
            return f"{move_san} places the rook on the half-open {file_letter}-file."

    return None


def compute_position_structure_fact(board: chess.Board) -> str | None:
    """Compute one structural or positional fact about the current board."""
    # 1. Central pawn tension
    white_c4_f4 = (chess.C4, chess.D4, chess.E4, chess.F4)
    black_c5_f5 = (chess.C5, chess.D5, chess.E5, chess.F5)
    for w_sq in white_c4_f4:
        wp = board.piece_at(w_sq)
        if wp is not None and wp.color == chess.WHITE and wp.piece_type == chess.PAWN:
            w_file = chess.square_file(w_sq)
            for b_sq in black_c5_f5:
                bp = board.piece_at(b_sq)
                if bp is not None and bp.color == chess.BLACK and bp.piece_type == chess.PAWN:
                    if abs(w_file - chess.square_file(b_sq)) == 1:
                        return (
                            f"Central pawn tension exists between "
                            f"{chess.square_name(w_sq)} and {chess.square_name(b_sq)}."
                        )

    # 2. Central space advantage
    w_space = sum(
        1
        for sq in board.pieces(chess.PAWN, chess.WHITE)
        if 2 <= chess.square_file(sq) <= 5 and 3 <= chess.square_rank(sq) <= 5
    )
    b_space = sum(
        1
        for sq in board.pieces(chess.PAWN, chess.BLACK)
        if 2 <= chess.square_file(sq) <= 5 and 2 <= chess.square_rank(sq) <= 4
    )
    if abs(w_space - b_space) >= 2:
        leader = "White" if w_space > b_space else "Black"
        return f"{leader} has more central space."

    # 3. Open central file (d-file, then e-file) that belongs to one side
    for file_idx in (3, 4):
        if _count_pawns_on_file(board, file_idx) > 0:
            continue
        owners = {
            piece.color
            for sq, piece in board.piece_map().items()
            if chess.square_file(sq) == file_idx and piece.piece_type in (chess.ROOK, chess.QUEEN)
        }
        if len(owners) == 1:
            owner = "White" if chess.WHITE in owners else "Black"
            return f"{owner} controls the open {FILE_LETTERS[file_idx]}-file."

    # 4. Opening development lead
    if board.fullmove_number <= 12:
        w_dev = sum(
            1
            for sq in board.pieces(chess.KNIGHT, chess.WHITE) | board.pieces(chess.BISHOP, chess.WHITE)
            if sq not in WHITE_START_MINORS
        )
        b_dev = sum(
            1
            for sq in board.pieces(chess.KNIGHT, chess.BLACK) | board.pieces(chess.BISHOP, chess.BLACK)
            if sq not in BLACK_START_MINORS
        )
        if abs(w_dev - b_dev) >= 2:
            leader = "White" if w_dev > b_dev else "Black"
            return f"{leader} leads in piece development."

    return None


MAX_EXCHANGE_REPLIES = 3


def _compute_capture_fact(board_before: chess.Board, move: chess.Move) -> str | None:
    """Name the piece that the played move captures."""
    if not board_before.is_capture(move):
        return None
    square = move.to_square
    piece_type = board_before.piece_type_at(square)
    if piece_type is None:  # En passant
        square = chess.square(chess.square_file(move.to_square), chess.square_rank(move.from_square))
        piece_type = chess.PAWN
    name = PIECE_NAMES[piece_type]
    return f"{board_before.san(move)} captures the {name} on {chess.square_name(square)}."


class _Recapture(NamedTuple):
    """A capture that the engine line takes back: how much it wins at first, and the words for it."""

    gain: int
    """Value of the taken piece minus the value of the piece that takes."""
    text: str
    """Black recaptures with Qxd7"""


def _find_recapture(board_before: chess.Board, capture: chess.Move, answer: chess.Move | None) -> _Recapture | None:
    """Return the recapture when the engine line takes back on the square of a capture."""
    if answer is None or answer.to_square != capture.to_square or not board_before.is_capture(capture):
        return None
    target = board_before.piece_type_at(capture.to_square) or chess.PAWN  # En passant ends on an empty square
    board_after = board_before.copy(stack=False)
    board_after.push(capture)
    if answer not in board_after.legal_moves:
        return None
    mover = board_after.piece_type_at(capture.to_square) or chess.PAWN
    name = "White" if board_after.turn == chess.WHITE else "Black"
    return _Recapture(PIECE_VALUES[target] - PIECE_VALUES[mover], f"{name} recaptures with {board_after.san(answer)}")


def _compute_even_trade_fact(
    board_before: chess.Board, capture: chess.Move, recapture: _Recapture | None
) -> str | None:
    """Name an even trade.

    Both pieces are worth the same, and the whole exchange on that square wins nothing. With two
    rooks against one defender, Rxd8+ wins a rook although Black takes back.
    """
    if recapture is None or recapture.gain != 0 or _exchange_gain(board_before, capture) != 0:
        return None
    return f"{board_before.san(capture)} is an even trade, because {recapture.text}."


def _drop_lost_piece_facts(
    board_before: chess.Board, move: chess.Move, board_after: chess.Board, facts: list[str | None]
) -> list[str | None]:
    """Drop the facts that call the piece lost with which the played move started a trade."""
    opp_name = "White" if board_after.turn == chess.WHITE else "Black"
    mover = board_after.piece_type_at(move.to_square) or chess.PAWN
    lost = f"the {PIECE_NAMES[mover]} on {chess.square_name(move.to_square)}"
    return [
        f
        for f in facts
        if not (
            f
            and lost in f.lower()
            and ("not defended" in f or f" captures {lost}" in f or f"{opp_name} can capture" in f)
        )
        or f.startswith(board_before.san(move))
    ]


def _is_forced_mate(eval_after: dict[str, Any] | None) -> bool:
    """Return true when the engine sees a forced checkmate after the move."""
    pvs = (eval_after or {}).get("pvs") or []
    return bool(pvs) and (pvs[0].get("score") or {}).get("type") == "mate"


def _board_after_exchange(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> chess.Board | None:
    """Return the board where the exchange that a capture starts comes to rest.

    Material counted in the middle of an exchange is misleading. Follow the best line through
    captures and checks to its first quiet move. Return None when the fight goes on for longer
    than MAX_EXCHANGE_REPLIES. When the engine line ends first, settle one recapture.
    """
    pvs = (eval_after or {}).get("pvs") or []
    moves = pvs[0].get("moves") or [] if pvs else []
    if not moves or not board_before.is_capture(move):
        return board_after
    board = board_after.copy(stack=False)
    after_recapture = board_after
    for idx, uci in enumerate(moves):
        try:
            reply = chess.Move.from_uci(uci)
        except ValueError:
            break
        if _is_king_takes_friendly_rook(board, reply) or reply not in board.legal_moves:
            break
        is_capture = board.is_capture(reply)
        if not (is_capture or board.is_check() or board.gives_check(reply)):
            return board
        if idx == MAX_EXCHANGE_REPLIES:
            return None
        board.push(reply)
        if idx == 0 and is_capture and reply.to_square == move.to_square:
            after_recapture = board.copy(stack=False)
    return after_recapture


def _compute_move_service_fact(
    board: chess.Board, move: chess.Move, following: chess.Board, answer: chess.Move | None = None
) -> str | None:
    """Say that a move answers a check, saves an attacked piece, or defends one.

    `answer` is the engine's next move: a piece that it captures was not brought to safety.
    """
    piece = board.piece_at(move.from_square)
    if piece is None:
        return None
    san = board.san(move)
    if board.is_check():
        if board.legal_moves.count() == 1:
            side = "White" if board.turn == chess.WHITE else "Black"
            return f"{san} is the only legal move, because {side} is in check."
        return f"{san} gets out of check."
    to = move.to_square
    if _is_king_takes_friendly_rook(board, move):
        to = following.king(piece.color) or to
    if answer is not None and answer.to_square == to and answer in following.legal_moves:
        return None
    if (
        piece.piece_type not in (chess.PAWN, chess.KING)
        and _is_en_prise(board, move.from_square)
        and not _is_en_prise(following, to)
    ):
        return f"{san} moves the attacked {PIECE_NAMES[piece.piece_type]} to safety."

    saved: tuple[int, int] | None = None
    for sq in following.attacks(to):
        own = following.piece_at(sq)
        if own is None or own.color != piece.color or own.piece_type == chess.KING:
            continue
        if not _is_en_prise(board, sq) or _is_en_prise(following, sq):
            continue
        if saved is None or PIECE_VALUES[own.piece_type] > saved[0]:
            saved = (PIECE_VALUES[own.piece_type], sq)
    if saved is None:
        return None
    role = PIECE_NAMES[following.piece_type_at(saved[1]) or chess.PAWN]
    return f"{san} defends the {role} on {chess.square_name(saved[1])}."


def _compute_standing_fact(
    board_before: chess.Board, move: chess.Move, eval_after: dict[str, Any] | None
) -> str | None:
    """Say in words who stands better after the move.

    The prompt gives the win chances as numbers, but a small model repeats words and overlooks
    numbers: at 4% it still wrote "the position is balanced".
    """
    pvs = (eval_after or {}).get("pvs") or []
    score = pvs[0].get("score") if pvs else None
    if not score or score.get("type") == "mate":
        return None
    leader, word = _describe_standing(score)
    return f"After {board_before.san(move)}, {leader} is {word}."


def _describe_standing(score: dict[str, Any]) -> tuple[str, str]:
    """Say who is better, and by how much: ("Black", "clearly better") or ("the position", "about equal")."""
    white = win_chance_white(score)
    chance = max(white, 100 - white)
    if chance < 54:
        return "the position", "about equal"
    word = "winning" if chance >= 80 else "clearly better" if chance >= 62 else "slightly better"
    return ("White" if white >= 50 else "Black"), word


def _compute_alternative_standing_fact(
    board_before: chess.Board, move: chess.Move, eval_before: dict[str, Any]
) -> str | None:
    """Say who would stand better after the best move.

    When the played move was the only good one, use the second-best move. The model compares the
    two moves, and without this it guesses.
    """
    pvs = eval_before.get("pvs") or []

    def legal_first_move(idx: int) -> chess.Move | None:
        moves = (pvs[idx].get("moves") or []) if idx < len(pvs) else []
        try:
            first = chess.Move.from_uci(_canonical_move_uci(board_before, moves[0])) if moves else None
        except ValueError:
            return None
        return first if first is not None and first in board_before.legal_moves else None

    best = legal_first_move(0)
    if best is None:
        return None
    is_best = best.uci() == _canonical_move_uci(board_before, move.uci())
    score = (pvs[1].get("score") if len(pvs) > 1 else None) if is_best else pvs[0].get("score")
    if not score or score.get("type") == "mate" or not pvs[0].get("score"):
        return None
    leader, word = _describe_standing(score)
    if not is_best:
        return f"After {board_before.san(best)}, {leader} would be {word}."

    second = legal_first_move(1)
    if second is None:
        return None
    is_white = board_before.turn == chess.WHITE
    if win_chance_side(pvs[0]["score"], is_white) - win_chance_side(score, is_white) < 15.0:
        return None
    return f"After the second-best move {board_before.san(second)}, {leader} would be {word}."


def _compute_reply_purpose_fact(
    board_before: chess.Board,
    move: chess.Move,
    board_after: chess.Board,
    eval_after: dict[str, Any] | None,
) -> str | None:
    """Say what the best reply does.

    Without this the model has only the name of the reply, and it makes up a purpose for it.
    """
    pvs = (eval_after or {}).get("pvs") or []
    line = pvs[0].get("moves") or [] if pvs else []
    reply = _parse_line_move(line, 0)
    if reply is None or _is_king_takes_friendly_rook(board_after, reply):
        return None
    if reply not in board_after.legal_moves:
        return None
    piece = board_after.piece_at(reply.from_square)
    if piece is None:
        return None
    following = board_after.copy(stack=False)
    following.push(reply)

    if board_after.is_capture(reply):
        # The trade fact of the played move already covers a recapture
        if board_before.is_capture(move) and reply.to_square == move.to_square:
            return None
        return _compute_capture_fact(board_after, reply)
    if following.is_check():
        return None

    # An attack is a purpose only when the attacked piece is really in danger
    attack = compute_moved_piece_attack_fact(board_after, reply, following)
    if attack is not None:
        target_sq = chess.parse_square(attack.split(" on ", 1)[1][:2])
        if _is_en_prise(following, target_sq):
            return attack

    service = _compute_move_service_fact(board_after, reply, following, _parse_line_move(line, 1))
    if service is not None:
        return service
    return compute_move_positional_fact(board_after, reply, following)


def _append_position_facts(
    board: chess.Board,
    fen: str,
    move_uci: str | None,
    raw_facts: list[str | None],
    engine_eval: dict[str, Any] | None = None,
    settled_board: chess.Board | None = None,
) -> None:
    """Append shared position facts to raw_facts.

    Extract hanging pieces, checks, captures, threats, and king safety.
    Extract position structure, material balance, phase, and opening facts.
    """
    board_before = board_from_fen(fen)

    for f in compute_hanging_facts(board):
        raw_facts.append(f)

    for f in compute_checks_and_captures_facts(board, engine_eval=engine_eval):
        raw_facts.append(f)

    raw_facts.append(compute_threat_fact(board, board_before.turn, engine_eval))

    for f in compute_king_safety_facts(board):
        raw_facts.append(f)

    raw_facts.append(compute_position_structure_fact(board))
    if settled_board is not None:
        raw_facts.append(compute_material_fact(settled_board))
    raw_facts.append(compute_phase_fact(board_before))

    opening = lookup_opening(fen, move_uci)
    if opening:
        raw_facts.append(f"Opening: {opening}.")


def extract_facts(
    task: str,
    fen: str,
    eval_before: dict[str, Any],
    eval_after: dict[str, Any] | None = None,
    move_uci: str | None = None,
) -> list[str]:
    """Extract ordered facts for a position or move task.

    If the task is explain_move, extract move-specific facts.
    If the task is explain_position, extract candidate moves and position facts.
    Remove duplicate facts while preserving order.
    """
    board_before = board_from_fen(fen)
    raw_facts: list[str | None] = []

    if task == "explain_move":
        if not move_uci:
            raise ValueError("move_uci is required for task explain_move")
        move = chess.Move.from_uci(move_uci)
        if is_castling_alias(board_before, move) or move not in board_before.legal_moves:
            raise ValueError(f"Illegal move_uci: {move_uci}")
        board_after = board_before.copy()
        board_after.push(move)

        if board_after.is_stalemate():
            # Nothing else on the board matters: there is no reply, threat or material to play for
            opponent = "White" if board_after.turn == chess.WHITE else "Black"
            stalemate = f"{board_before.san(move)} is stalemate. {opponent} has no legal move and the game is a draw."
            return [f for f in (_compute_capture_fact(board_before, move), stalemate) if f]

        if board_after.is_checkmate():
            opponent = "White" if board_after.turn == chess.WHITE else "Black"
            king = f"The {opponent.lower()} king on {chess.square_name(board_after.king(board_after.turn) or 0)} is in check"
            checkmate = f"{board_before.san(move)} is checkmate. {king} and {opponent} has no legal move."
            return [f for f in (checkmate, _compute_capture_fact(board_before, move)) if f]

        # 0. Who stands better. The model overlooks this lower down, and calls a lost position balanced
        raw_facts.append(_compute_standing_fact(board_before, move, eval_after))
        raw_facts.append(_compute_alternative_standing_fact(board_before, move, eval_before))

        # 1. What the move takes, whether that is a trade, then what the moved piece attacks
        pvs = (eval_after or {}).get("pvs") or []
        line = pvs[0].get("moves") or [] if pvs else []
        recapture = _find_recapture(board_before, move, _parse_line_move(line, 0))
        is_trade = recapture is not None and recapture.gain >= 0
        raw_facts.append(_compute_capture_fact(board_before, move))
        if recapture is not None and is_trade:
            raw_facts.append(_compute_even_trade_fact(board_before, move, recapture) or f"{recapture.text}.")
        raw_facts.append(compute_moved_piece_attack_fact(board_before, move, board_after))

        # 2 & 3. Reply, its purpose, and the material change in the line
        reply = _describe_reply(board_before, move, board_after, eval_after)
        reply_move = _parse_line_move(line, 0)
        if reply is not None and reply_move is not None:
            # A capture that the other side takes back for the same value is a trade, not a won piece
            reply_trade = None
            if recapture is None:
                answer = _find_recapture(board_after, reply_move, _parse_line_move(line, 1))
                reply_trade = _compute_even_trade_fact(board_after, reply_move, answer)
            raw_facts.append(reply.fact)
            if reply.capture:
                raw_facts.append(reply_trade or reply.capture)
            else:
                purpose = reply_trade or _compute_reply_purpose_fact(board_before, move, board_after, eval_after)
                raw_facts.extend([purpose, reply.win])

        # 4. Opponent recapture centralization or activity gain
        raw_facts.append(compute_recapture_activity_fact(board_before, move, board_after, eval_after))

        # 5. Tactical motifs
        if not _is_forced_mate(eval_after):
            raw_facts.append(compute_fork_fact(board_before, move, board_after, eval_after))
            raw_facts.append(compute_pin_fact(board_before, move, board_after, eval_after))
            raw_facts.append(compute_skewer_fact(board_before, move, board_after, eval_after))
        raw_facts.append(compute_discovered_attack_fact(board_before, move, board_after))
        raw_facts.append(compute_mate_threat_fact(board_before, move, board_after, eval_after))

        # 6. Refutation reason and line comparison
        raw_facts.append(compute_refutation_reason_fact(board_before, move, board_after, eval_before, eval_after))
        raw_facts.append(compute_line_comparison_fact(board_before, move, board_after, eval_before, eval_after))

        # 7. What a quiet move is for
        if not board_before.is_capture(move):
            next_move = _parse_line_move(((eval_after or {}).get("pvs") or [{}])[0].get("moves") or [], 0)
            raw_facts.append(_compute_move_service_fact(board_before, move, board_after, next_move))
        raw_facts.append(compute_move_positional_fact(board_before, move, board_after))

        # 8. Shared position facts
        _append_position_facts(
            board_after,
            fen,
            move_uci,
            raw_facts,
            engine_eval=eval_after,
            settled_board=_board_after_exchange(board_before, move, board_after, eval_after),
        )

    elif task == "explain_position":
        # 1. Candidate moves fact
        pvs = eval_before.get("pvs", [])
        if len(pvs) >= 2:
            c_sans: list[str] = []
            for pv in pvs[:3]:
                moves = pv.get("moves", [])
                if moves:
                    try:
                        m = chess.Move.from_uci(moves[0])
                        if m in board_before.legal_moves:
                            san = board_before.san(m)
                            if san not in c_sans:
                                c_sans.append(san)
                    except ValueError:
                        pass
            if len(c_sans) >= 2:
                raw_facts.append(f"Top candidate moves: {', '.join(c_sans)}.")

        # 2-9. Shared position facts
        _append_position_facts(
            board_before, fen, None, raw_facts, engine_eval=eval_before, settled_board=board_before
        )

    else:
        raise ValueError(f"Unknown task: {task}")

    if task == "explain_move":
        if is_trade:
            raw_facts = _drop_lost_piece_facts(board_before, move, board_after, raw_facts)

    unique_facts: list[str] = []
    seen: set[str] = set()
    for fact in raw_facts:
        if fact and fact not in seen:
            seen.add(fact)
            unique_facts.append(fact)

    return unique_facts
