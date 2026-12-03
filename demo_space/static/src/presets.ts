/** Pre-computed verified chess positions and real Second-1.1-2B model outputs for <100 ms instant demo. */
export interface InstantPreset {
  id: string;
  title: string;
  modelLabel: string;
  level: "beginner" | "club";
  detail: "short" | "long";
  fenBefore: string;
  fenAfter: string;
  moveUci: string;
  moveSan: string;
  verdict: string;
  bestMoveUci: string;
  evalCpBefore: number;
  evalCpAfter: number;
  promptText: string;
  explanation: string;
}

export const INSTANT_PRESETS: InstantPreset[] = [
  {
    "id": "test_301",
    "title": "Positional Tension Inaccuracy (6... exd4?)",
    "modelLabel": "Second-1.1-2B",
    "level": "club",
    "detail": "short",
    "fenBefore": "rnb1k2r/ppppqppp/5n2/4p3/1bPP4/5NP1/PP1BPPBP/RN1QK2R b KQkq - 1 6",
    "fenAfter": "rnb1k2r/ppppqppp/5n2/8/1bPp4/5NP1/PP1BPPBP/RN1QK2R w KQkq - 0 7",
    "moveUci": "e5d4",
    "moveSan": "exd4",
    "verdict": "Inaccuracy",
    "bestMoveUci": "e5e4",
    "evalCpBefore": -34,
    "evalCpAfter": 69,
    "promptText": "task: explain_move\nlevel: club\ndetail: short\n\nFEN: rnb1k2r/ppppqppp/5n2/4p3/1bPP4/5NP1/PP1BPPBP/RN1QK2R b KQkq - 1 6\nBlack to move, move 6.\nMove played: exd4.\nVerdict: Inaccuracy.\nBlack's winning chances: 53% \u2192 44%.\nBest move: e4.\nBest line: e4 Ng5 h6 Nh3 Bxd2+ Qxd2.\nFacts:\n- After exd4, White's best reply is Nxd4.\n- After exd4, White captures the pawn on d4 with Nxd4.\n- After exd4, White's recapture Nxd4 centralizes the knight.\n- Best move e4 gains space and attacks the knight on f3 instead of trading in the center.\n- Unlike exd4, e4 keeps stronger central pawn control.\n- exd4 releases central tension on d4.\n- White can capture the bishop on b4 with Bxb4.\n- Black is up a pawn.\n- Phase: opening.",
    "explanation": "The move exd4 is an inaccuracy because it releases central tension too early. White responds with Nxd4, centralizing the knight and gaining space. This trade allows White to equalize more easily. The best move is e4. This keeps strong pawn control and attacks the white knight on f3. Playing e4 maintains the advantage and avoids giving White a comfortable setup in the center."
  },
  {
    "id": "test_278",
    "title": "Missed Forcing Check Blunder (Bxg3?)",
    "modelLabel": "Second-1.1-2B",
    "level": "beginner",
    "detail": "short",
    "fenBefore": "rnb2rk1/pp4p1/2pbp2p/8/6n1/1P1P1NP1/PBP1Q3/R3RK2 b - - 3 21",
    "fenAfter": "rnb2rk1/pp4p1/2p1p2p/8/6n1/1P1P1Nb1/PBP1Q3/R3RK2 w - - 0 22",
    "moveUci": "d6g3",
    "moveSan": "Bxg3",
    "verdict": "Blunder",
    "bestMoveUci": "f8f3",
    "evalCpBefore": -477,
    "evalCpAfter": 290,
    "promptText": "task: explain_move\nlevel: beginner\ndetail: short\n\nFEN: rnb2rk1/pp4p1/2pbp2p/8/6n1/1P1P1NP1/PBP1Q3/R3RK2 b - - 3 21\nBlack to move, move 21.\nMove played: Bxg3.\nVerdict: Blunder.\nBlack's winning chances: 85% \u2192 26%.\nBest move: Rxf3+.\nBest line: Rxf3+ Kg1 Rxg3+ Kh1 e5 d4.\nFacts:\n- Bxg3 attacks the rook on e1.\n- After Bxg3, White's best reply is Kg2.\n- Best move Rxf3+ captures the knight on f3.\n- Unlike Bxg3, the best line with Rxf3+ wins material.\n- Black threatens Bxe1.\n- White is up a pawn in material.\n- Phase: middlegame.",
    "explanation": "The move Bxg3 is a blunder because it lets White escape easily. Black should play Rxf3+ instead. This check forces the king to move and wins the knight. After Rxf3+, Black keeps the extra piece and stays winning. Playing Bxg3 only attacks the rook but fails to win material. White can simply reply with Kg2 to stay safe. Always look for checks that win pieces first."
  },
  {
    "id": "test_294",
    "title": "Hanging Rook Mistake (f6?)",
    "modelLabel": "Second-1.1-2B",
    "level": "beginner",
    "detail": "short",
    "fenBefore": "rnbqkbnr/p1pp1pp1/1p2p3/4P2p/3PB3/2P2N2/PP3PPP/RNBQ1RK1 b kq - 1 8",
    "fenAfter": "rnbqkbnr/p1pp2p1/1p2pp2/4P2p/3PB3/2P2N2/PP3PPP/RNBQ1RK1 w kq - 0 9",
    "moveUci": "f7f6",
    "moveSan": "f6",
    "verdict": "Mistake",
    "bestMoveUci": "c7c6",
    "evalCpBefore": 326,
    "evalCpAfter": 878,
    "promptText": "task: explain_move\nlevel: beginner\ndetail: short\n\nFEN: rnbqkbnr/p1pp1pp1/1p2p3/4P2p/3PB3/2P2N2/PP3PPP/RNBQ1RK1 b kq - 1 8\nBlack to move, move 8.\nMove played: f6.\nVerdict: Mistake.\nBlack's winning chances: 23% \u2192 4%.\nBest move: c6.\nBest line: c6 Nbd2 d5 exd6 Nf6 Bc2.\nFacts:\n- After f6, White's best reply is Bxa8.\n- After f6, White captures the rook on a8 with Bxa8.\n- Unlike f6, the best line with c6 avoids losing material.\n- The rook on a8 is not defended.\n- White has a check: Bg6+.\n- White can capture the rook on a8 with Bxa8.\n- White has more central space.\n- Material: equal.\n- Phase: opening.",
    "explanation": "The move f6 is a mistake because it leaves the rook on a8 undefended. White simply plays Bxa8 to capture the piece for free. This loses material and hurts Black's position. The best move is c6. This move keeps the rook safe and avoids losing pieces. Playing c6 helps Black develop without giving White an easy advantage."
  },
  {
    "id": "test_016",
    "title": "Queenside Tempo Mistake (10... Na5?)",
    "modelLabel": "Second-1.1-2B",
    "level": "beginner",
    "detail": "long",
    "fenBefore": "r2q1rk1/ppp1bppp/2n2n2/3P1bB1/8/P1N1PN2/1P3PPP/R2QKB1R b KQ - 0 10",
    "fenAfter": "r2q1rk1/ppp1bppp/5n2/n2P1bB1/8/P1N1PN2/1P3PPP/R2QKB1R w KQ - 1 11",
    "moveUci": "c6a5",
    "moveSan": "Na5",
    "verdict": "Mistake",
    "bestMoveUci": "c6b8",
    "evalCpBefore": 185,
    "evalCpAfter": 323,
    "promptText": "task: explain_move\nlevel: beginner\ndetail: long\n\nFEN: r2q1rk1/ppp1bppp/2n2n2/3P1bB1/8/P1N1PN2/1P3PPP/R2QKB1R b KQ - 0 10\nBlack to move, move 10.\nMove played: Na5.\nVerdict: Mistake.\nBlack's winning chances: 34% \u2192 23%.\nBest move: Nb8.\nBest line: Nb8 Bd3 Bxd3 Qxd3 c6 O-O.\nFacts:\n- After Na5, White's best reply is b4.\n- Best move Nb8 moves the attacked knight to safety.\n- Unlike Na5, Nb8 prevents White from centralizing pieces.\n- White can capture the knight on f6 with Bxf6.\n- White has not castled.\n- White is up a pawn.\n- Phase: middlegame.",
    "explanation": "The move Na5 is a mistake because it puts the knight in danger. White can reply with b4 to attack it further. This weakens Black's position and lowers winning chances. The best move is Nb8. This step moves the knight back to safety immediately. It stops White from placing pieces in the center. White is already up one pawn, so Black must be careful. The knight on f6 is also under pressure. Moving to b8 keeps the game balanced. It avoids giving White an easy advantage. Black should focus on keeping all pieces safe. The position is still in the middle of the game. Proper piece placement is key here. Do not move pieces to the edge of the board."
  },
  {
    "id": "test_164",
    "title": "Active Rook Invasion (Rc7)",
    "modelLabel": "Second-1.1-2B",
    "level": "beginner",
    "detail": "short",
    "fenBefore": "r5k1/1p2q1p1/p3pr1p/1b1pN3/3P4/1P4Q1/P1R2PPP/2R3K1 w - - 3 24",
    "fenAfter": "r5k1/1pR1q1p1/p3pr1p/1b1pN3/3P4/1P4Q1/P4PPP/2R3K1 b - - 4 24",
    "moveUci": "c2c7",
    "moveSan": "Rc7",
    "verdict": "Best",
    "bestMoveUci": "c2c7",
    "evalCpBefore": 696,
    "evalCpAfter": 696,
    "promptText": "task: explain_move\nlevel: beginner\ndetail: short\n\nFEN: r5k1/1p2q1p1/p3pr1p/1b1pN3/3P4/1P4Q1/P1R2PPP/2R3K1 w - - 3 24\nWhite to move, move 24.\nMove played: Rc7.\nVerdict: Best.\nWhite's winning chances: 93% \u2192 93%.\nBest move: Rc7.\nBest line: Rc7 Qf8 Rxb7 Rb8 Rbc7 Rf5.\nFacts:\n- Rc7 attacks the queen on e7.\n- After Rc7, Black's best reply is Qf8.\n- Rc7 skewers the queen on e7 and the pawn on g7.\n- The queen on e7 is not defended.\n- Black can capture the rook on c7 with Qxc7.\n- White threatens Rxe7.\n- Material: equal.\n- Phase: middlegame.",
    "explanation": "The move Rc7 is the best choice here. It attacks the black queen on e7 directly. This move also threatens to win the g7 pawn. Black must move the queen to f8 to stay safe. White keeps a strong attack while keeping equal material. This strong move helps White control the game."
  }
];
