/** Pre-computed verified chess positions and real Second-1.3-0.8B model outputs for <100 ms instant demo. */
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
    "modelLabel": "Second-1.3-0.8B",
    "level": "club",
    "detail": "short",
    "fenBefore": "rnb1k2r/ppppqppp/5n2/4p3/1bPP4/5NP1/PP1BPPBP/RN1QK2R b KQkq - 1 6",
    "fenAfter": "rnb1k2r/ppppqppp/5n2/8/1bPp4/5NP1/PP1BPPBP/RN1QK2R w KQkq - 0 7",
    "moveUci": "e5d4",
    "moveSan": "exd4",
    "verdict": "Inaccuracy",
    "bestMoveUci": "b4d2",
    "evalCpBefore": -11,
    "evalCpAfter": 85,
    "promptText": "task: say_it\nBlack played exd4, an inaccuracy.\nMAIN POINT: The move exd4 is an inaccuracy. It lets White play Nxd4, which takes the pawn on d4.\nBETTER MOVE: The best move is Bxd2+, which keeps the position about equal.\nEVALUATION: White is now slightly better.",
    "explanation": "White can just take that pawn with Nxd4 after exd4, which makes White slightly better. Bxd2+ was the better way to keep it equal."
  },
  {
    "id": "test_297",
    "title": "45... Bc6? (fork allowed)",
    "modelLabel": "Second-1.3-0.8B",
    "level": "club",
    "detail": "short",
    "fenBefore": "8/3b1p1k/3q2r1/2p1Rp1p/P2p2rP/1P1B2P1/2P1QP1K/4R3 b - - 4 45",
    "fenAfter": "8/5p1k/2bq2r1/2p1Rp1p/P2p2rP/1P1B2P1/2P1QP1K/4R3 w - - 5 46",
    "moveUci": "d7c6",
    "moveSan": "Bc6",
    "verdict": "Blunder",
    "bestMoveUci": "d6f6",
    "evalCpBefore": -148,
    "evalCpAfter": 660,
    "promptText": "task: say_it\nBlack played Bc6, a blunder.\nMAIN POINT: The move Bc6 is a blunder because it loses the exchange and a pawn. Bxf5 attacks the rook on g4 and the rook on g6 at once.\nBETTER MOVE: The best move is Qf6, which protects the pawn on f5 and keeps Black clearly better.\nEVALUATION: White is now winning.",
    "explanation": "Bc6 is a blunder because it loses an exchange and a pawn. Bxf5 attacks both rooks at once, which lets White win an exchange and a pawn. Qf6 was the better move to protect f5 and keep Black clearly better."
  },
  {
    "id": "test_275",
    "title": "5... Bb7? (hanging queen)",
    "modelLabel": "Second-1.3-0.8B",
    "level": "club",
    "detail": "short",
    "fenBefore": "rnbqkbnr/p1p2ppp/1p2p3/6B1/2pP4/2N2N2/PP2PPPP/R2QKB1R b KQkq - 1 5",
    "fenAfter": "rn1qkbnr/pbp2ppp/1p2p3/6B1/2pP4/2N2N2/PP2PPPP/R2QKB1R w KQkq - 2 6",
    "moveUci": "c8b7",
    "moveSan": "Bb7",
    "verdict": "Blunder",
    "bestMoveUci": "f8e7",
    "evalCpBefore": 13,
    "evalCpAfter": 911,
    "promptText": "task: say_it\nBlack played Bb7, a blunder.\nMAIN POINT: The move Bb7 is a blunder because it loses the queen for a bishop. The queen on d8 was already under attack, and White takes it with Bxd8.\nBETTER MOVE: The best move is Be7, which offers a bishop trade, stops the threat of Bxd8 and keeps the position about equal.\nEVALUATION: White is now winning.",
    "explanation": "That Bb7 move just hangs the queen for a bishop after White plays Bxd8. The queen on d8 was already targeted, so White is winning. Be7 was better to offer a trade, stop that threat, and keep it equal."
  },
  {
    "id": "test_290",
    "title": "28... Kh7? (free queen missed)",
    "modelLabel": "Second-1.3-0.8B",
    "level": "beginner",
    "detail": "short",
    "fenBefore": "5rk1/6p1/pq2Q2p/1p1pP3/b1nP1rPN/2P5/5B1P/R1R3K1 b - - 0 28",
    "fenAfter": "5r2/6pk/pq2Q2p/1p1pP3/b1nP1rPN/2P5/5B1P/R1R3K1 w - - 1 29",
    "moveUci": "g8h7",
    "moveSan": "Kh7",
    "verdict": "Blunder",
    "bestMoveUci": "b6e6",
    "evalCpBefore": -944,
    "evalCpAfter": -124,
    "promptText": "task: say_it\nBlack played Kh7, a blunder.\nMAIN POINT: The move Kh7 is a blunder because it misses a chance to win the queen with Qxe6.\nREPLY (optional): White's best reply is Qxb6, which trades queens.\nEVALUATION: Black is now only slightly better. With Qxe6, Black would still be winning.",
    "explanation": "Black missed a huge opportunity with Qxe6 to win the queen. Instead, Kh7 is a blunder that leaves Black only slightly better, whereas Qxe6 would have kept Black winning. White's best response is Qxb6 to trade queens."
  },
  {
    "id": "test_164",
    "title": "24. Rc7! (seventh rank)",
    "modelLabel": "Second-1.3-0.8B",
    "level": "beginner",
    "detail": "short",
    "fenBefore": "r5k1/1p2q1p1/p3pr1p/1b1pN3/3P4/1P4Q1/P1R2PPP/2R3K1 w - - 3 24",
    "fenAfter": "r5k1/1pR1q1p1/p3pr1p/1b1pN3/3P4/1P4Q1/P4PPP/2R3K1 b - - 4 24",
    "moveUci": "c2c7",
    "moveSan": "Rc7",
    "verdict": "Best",
    "bestMoveUci": "c2c7",
    "evalCpBefore": 696,
    "evalCpAfter": 685,
    "promptText": "task: say_it\nWhite played Rc7, the best move.\nMAIN POINT: Rc7 threatens Rxe7, which would win the queen.\nREPLY (optional): Black's best reply is Qf8, which moves the queen out of danger.\nEVALUATION: It is the best move and keeps White winning.",
    "explanation": "Rc7 threatens Rxe7 to grab the queen. Black's best response is Qf8 to save it, but White remains winning."
  }
];
