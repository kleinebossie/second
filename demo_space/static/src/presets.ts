/** Pre-computed verified chess positions and real Second-1.2-2B model outputs for <100 ms instant demo. */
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
    "title": "6... exd4? (central tension)",
    "modelLabel": "Second-1.2-2B",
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
    "promptText": "task: explain_move\nlevel: club\ndetail: short\n\nFEN: rnb1k2r/ppppqppp/5n2/4p3/1bPP4/5NP1/PP1BPPBP/RN1QK2R b KQkq - 1 6\nBlack to move, move 6.\nMove played: exd4.\nVerdict: Inaccuracy.\nBlack's winning chances: 53% \u2192 44%.\nBest move: e4.\nBest line: e4 Ng5 h6 Nh3 Bxd2+ Qxd2.\nFacts:\n- After exd4, White is slightly better.\n- After e4, the position would be about equal.\n- exd4 captures the pawn on d4.\n- exd4 is an even trade, because White recaptures with Nxd4.\n- After exd4, White's best reply is Nxd4.\n- After exd4, White's recapture Nxd4 centralizes the knight.\n- Best move e4 gains space and attacks the knight on f3 instead of trading in the center.\n- Unlike exd4, e4 keeps stronger central pawn control.\n- exd4 releases central tension on d4.\n- Material: equal.\n- Phase: opening.",
    "explanation": "Capturing the pawn with exd4 is an inaccuracy because it releases central tension too early. White replies with Nxd4 to centralize the knight and gain a slight advantage. The best move is e4, which keeps strong pawn control and avoids immediate trade."
  },
  {
    "id": "test_297",
    "title": "45... Bc6? (fork allowed)",
    "modelLabel": "Second-1.2-2B",
    "level": "club",
    "detail": "short",
    "fenBefore": "8/3b1p1k/3q2r1/2p1Rp1p/P2p2rP/1P1B2P1/2P1QP1K/4R3 b - - 4 45",
    "fenAfter": "8/5p1k/2bq2r1/2p1Rp1p/P2p2rP/1P1B2P1/2P1QP1K/4R3 w - - 5 46",
    "moveUci": "d7c6",
    "moveSan": "Bc6",
    "verdict": "Blunder",
    "bestMoveUci": "d6f6",
    "evalCpBefore": 9,
    "evalCpAfter": 482,
    "promptText": "task: explain_move\nlevel: club\ndetail: short\n\nFEN: 8/3b1p1k/3q2r1/2p1Rp1p/P2p2rP/1P1B2P1/2P1QP1K/4R3 b - - 4 45\nBlack to move, move 45.\nMove played: Bc6.\nVerdict: Blunder.\nBlack's winning chances: 49% \u2192 14%.\nBest move: Qf6.\nBest line: Qf6 Rd5 Bc6 Qe5 Bxd5 Qxd5.\nFacts:\n- After Bc6, White is winning.\n- After Qf6, the position would be about equal.\n- After Bc6, White's best reply is Bxf5.\n- After Bc6, White captures the pawn on f5 with Bxf5.\n- Bxf5 forks the rook on g4 and the rook on g6.\n- Bxf5 pins the rook on g6 to the king on h7.\n- Unlike Bc6, the best line with Qf6 avoids losing material.\n- Black has more central space.\n- White is up a pawn.\n- Phase: middlegame.",
    "explanation": "The move Bc6 is a blunder that lets White win. White replies with Bxf5, capturing a pawn and forking the rooks. This pin traps the black rook against the king. The best move is Qf6, which keeps the position equal."
  },
  {
    "id": "test_275",
    "title": "5... Bb7? (hanging queen)",
    "modelLabel": "Second-1.2-2B",
    "level": "club",
    "detail": "short",
    "fenBefore": "rnbqkbnr/p1p2ppp/1p2p3/6B1/2pP4/2N2N2/PP2PPPP/R2QKB1R b KQkq - 1 5",
    "fenAfter": "rn1qkbnr/pbp2ppp/1p2p3/6B1/2pP4/2N2N2/PP2PPPP/R2QKB1R w KQkq - 2 6",
    "moveUci": "c8b7",
    "moveSan": "Bb7",
    "verdict": "Blunder",
    "bestMoveUci": "f8e7",
    "evalCpBefore": 22,
    "evalCpAfter": 815,
    "promptText": "task: explain_move\nlevel: club\ndetail: short\n\nFEN: rnbqkbnr/p1p2ppp/1p2p3/6B1/2pP4/2N2N2/PP2PPPP/R2QKB1R b KQkq - 1 5\nBlack to move, move 5.\nMove played: Bb7.\nVerdict: Blunder.\nBlack's winning chances: 48% \u2192 5%.\nBest move: Be7.\nBest line: Be7 Bxe7 Nxe7 e3 Ba6 Ne5.\nFacts:\n- After Bb7, White is winning.\n- After Be7, the position would be about equal.\n- Bb7 attacks the knight on f3.\n- After Bb7, White's best reply is Bxd8.\n- After Bb7, White captures the queen on d8 with Bxd8.\n- Best move Be7 develops the bishop and prepares castling.\n- Unlike Bb7, the best line with Be7 avoids losing material.\n- White can capture the queen on d8 with Bxd8.\n- White leads in piece development.\n- Black is up a pawn.\n- Phase: opening.",
    "explanation": "The move Bb7 is a blunder because it allows White to capture the queen with Bxd8. This leaves Black in a losing position. The best move is Be7, which develops the bishop safely and keeps the game equal."
  },
  {
    "id": "test_290",
    "title": "28... Kh7? (free queen missed)",
    "modelLabel": "Second-1.2-2B",
    "level": "beginner",
    "detail": "short",
    "fenBefore": "5rk1/6p1/pq2Q2p/1p1pP3/b1nP1rPN/2P5/5B1P/R1R3K1 b - - 0 28",
    "fenAfter": "5r2/6pk/pq2Q2p/1p1pP3/b1nP1rPN/2P5/5B1P/R1R3K1 w - - 1 29",
    "moveUci": "g8h7",
    "moveSan": "Kh7",
    "verdict": "Blunder",
    "bestMoveUci": "b6e6",
    "evalCpBefore": -880,
    "evalCpAfter": -103,
    "promptText": "task: explain_move\nlevel: beginner\ndetail: short\n\nFEN: 5rk1/6p1/pq2Q2p/1p1pP3/b1nP1rPN/2P5/5B1P/R1R3K1 b - - 0 28\nBlack to move, move 28.\nMove played: Kh7.\nVerdict: Blunder.\nBlack's winning chances: 96% \u2192 59%.\nBest move: Qxe6.\nBest line: Qxe6 Ra2 Qxg4+ Bg3 Rf1+ Rxf1.\nFacts:\n- After Kh7, Black is slightly better.\n- After Qxe6, Black would be winning.\n- After Kh7, White's best reply is Qxb6.\n- Qxb6 is an even trade, because Black recaptures with Nxb6.\n- Best move Qxe6 captures the queen on e6.\n- Unlike Kh7, the best line with Qxe6 wins material.\n- Kh7 gets out of check.\n- The queen on e6 is not defended.\n- Black threatens Qxe6.\n- Material: equal.\n- Phase: middlegame.",
    "explanation": "Kh7 is a blunder because it misses a winning chance. The best move is Qxe6 to capture the undefended queen. This leads to winning material and a clear advantage. After Kh7, White plays Qxb6 to trade queens. Black stays slightly better but loses the winning edge."
  },
  {
    "id": "test_164",
    "title": "24. Rc7! (seventh rank)",
    "modelLabel": "Second-1.2-2B",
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
    "promptText": "task: explain_move\nlevel: beginner\ndetail: short\n\nFEN: r5k1/1p2q1p1/p3pr1p/1b1pN3/3P4/1P4Q1/P1R2PPP/2R3K1 w - - 3 24\nWhite to move, move 24.\nMove played: Rc7.\nVerdict: Best.\nWhite's winning chances: 93% \u2192 93%.\nBest move: Rc7.\nBest line: Rc7 Qf8 Rxb7 Rb8 Rbc7 Rf5.\nFacts:\n- After Rc7, White is winning.\n- Rc7 attacks the queen on e7.\n- After Rc7, Black's best reply is Qf8.\n- Qf8 moves the attacked queen to safety.\n- The queen on e7 is not defended.\n- White threatens Rxe7.\n- Material: equal.\n- Phase: middlegame.",
    "explanation": "White plays Rc7 to attack the black queen. The queen has no defenders, so it must move away. Black replies by moving the queen to f8 for safety. This move keeps White in a winning position. The attack forces Black to react carefully. White maintains control with this strong choice."
  }
];
