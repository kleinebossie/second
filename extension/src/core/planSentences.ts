/** What both sides play for in a position. `{Side}` has the plan or the weakness that the sentence starts with. */
export const PLAN_SENTENCES = {
  oppositeCastling: [
    'With kings on opposite sides and queens still on, it is a straight race: both sides push pawns at the other king.',
    'Opposite-side castling with queens on the board makes this a race, and both sides want to start a pawn storm.',
    'The kings are castled on opposite wings, so the plan for each side is a pawn storm against the enemy king.',
  ],
  kingInCenter: [
    "{Side}'s king is stuck in the centre and can no longer castle. {Other} wants to open files and diagonals towards it.",
    "With queens still on, the {side} king is stranded in the centre. {Other}'s main goal is to crack open lines.",
    '{Side} can no longer castle, and the king is still in the centre. {Other} looks to open lines against it.',
  ],
  isolatedQueenPawn: [
    "{Side}'s isolated queen's pawn on {square} gives active pieces now, but turns weak later. {Other} welcomes trades to reach an endgame.",
    "The isolated queen's pawn on {square} gives {Side} active pieces now. It becomes a weakness in the endgame, so {Other} wants trades.",
    "{Side} has an isolated queen's pawn on {square}: active pieces now, a weakness in the endgame. {Other} likes to trade pieces.",
  ],
  lockedCenter: [
    'With the centre locked, the action shifts to the wings. Both sides look for pawn breaks to open the position.',
    'The centre pawns are stuck, so the fight moves to the sides of the board. Pawn breaks are how lines open.',
    'The centre is locked, so the play is on the wings. A pawn break is the main way to open the board.',
  ],
  chain: [
    "The centre is locked, and {Side}'s pawn chain points towards the {wing}. That is the side where {Side} should attack.",
    "With a locked centre, {Side}'s pawn chain aims at the {wing}. {Side}'s attack belongs on that side.",
    "In this locked centre, {Side}'s pawn chain points to the {wing}, so that is the natural side for {Side} to attack.",
  ],
  oppositeBishopsEnd: [
    'Only kings, pawns and opposite-coloured bishops are left. Endgames like this often end in a draw, even a pawn up.',
    'With just opposite-coloured bishops and pawns left, winning is hard. Even an extra pawn is often not enough.',
    'This is an endgame with opposite-coloured bishops, and those are drawish. Even a pawn up, it is often a draw.',
  ],
  aheadTrade: [
    'With more material, {Side} wants to trade pieces and keep the pawns on. That makes the win much easier.',
    'The simple plan for {Side} is to trade down: swapping pieces, not pawns, makes the finish much easier.',
    '{Side} has enough extra material to win, so the clean path is trading down into an endgame.',
  ],
  bishopPair: [
    '{Side} has the bishop pair. Opening the board will make those two bishops stronger.',
    'Only {Side} still has the bishop pair. The more open the position gets, the better those bishops become.',
    '{Side} has the only bishop pair on the board. Both bishops gain strength when the position opens up.',
  ],
  rookEndgame: [
    'This is a rook endgame, so activity rules. An active rook is often worth more than an extra pawn.',
    'Only rooks and pawns are left. In rook endgames, an active rook often matters more than a pawn.',
    'In a rook endgame like this, getting the rook active often matters more than saving a single pawn.',
  ],
  openFile: [
    'The {file}-file is the only open file, and no rook stands there yet. Both sides would like to claim it.',
    'Neither side has put a rook on the {file}-file yet, the only open file. That is where the rooks belong.',
    "No rook has claimed the {file}-file yet, the board's only open file. Rooks belong there.",
  ],
  development: [
    '{Side} is ahead in development. The plan is to open up the position before {Other} can catch up.',
    'With more pieces out, {Side} wants an open game now. Waiting only lets {Other} finish developing.',
    '{Side} has a lead in development, so opening lines makes sense before {Other} catches up.',
  ],
  outsidePasser: [
    "{Side}'s outside passed pawn on {square} is a decoy. It can pull the {other} king away from the other pawns.",
    '{Side} has an outside passed pawn on {square}. It threatens to drag the {other} king away from the other pawns.',
    'The outside passed pawn on {square} is a trump for {Side}: it can lure the {other} king away from the other pawns.',
  ],
  backwardPawn: [
    "{Other}'s backward pawn on {square} stands on a half-open file. That makes it a long-term target for {Side}'s pieces.",
    "On the half-open file, {Other}'s backward pawn on {square} gives {Side}'s pieces a lasting target.",
    '{Other} has a backward pawn on {square} on a half-open file. {Side} can keep aiming pieces at it.',
  ],
  outpost: [
    "The {square} square is a hole that no {other} pawn can ever cover. {Side}'s knight would love that outpost.",
    "No {other} pawn can ever guard {square}. That makes it an outpost for {Side}'s knight.",
    "{Other} has a hole on {square} that no pawn can ever cover. It is a dream outpost for {Side}'s knight.",
  ],
  pawnEndgame: [
    'Only kings and pawns are left. Every tempo counts here, and the kings battle for the opposition.',
    'In a pawn endgame there is no time to waste a tempo. Both kings fight for the opposition.',
    'This is a pawn endgame, where every single tempo matters. The kings fight for the opposition.',
  ],
} satisfies Record<string, string[]>;

export type PlanId = keyof typeof PLAN_SENTENCES;
