/** What the harder chess terms mean. The panel shows it when the reader points at the term. */

interface Term {
  /** How the term looks in a text, as the source of a regular expression. */
  pattern: string;
  meaning: string;
}

/** Longer terms come first: "outside passed pawn" before "passed pawn". Forks, pins and trades explain themselves. */
const TERMS: Term[] = [
  { pattern: "isolated queen's pawn", meaning: 'A d-pawn with no neighbouring pawns, giving active pieces now but a target later.' },
  { pattern: 'outside passed pawns?', meaning: 'A distant passed pawn near the edge that drags the enemy king away.' },
  { pattern: 'opposite-coloured bishops', meaning: 'Bishops on different square colours that cannot trade off, often making endgames drawish.' },
  { pattern: 'isolated pawns?', meaning: 'A pawn with no friendly pawns on neighbouring files, so pieces have to defend it.' },
  { pattern: 'backward pawns?', meaning: 'A pawn left behind its neighbours that cannot safely push and turns into a target.' },
  { pattern: 'doubled pawns', meaning: 'Two friendly pawns stacked on the same file, often harder to defend and move.' },
  { pattern: 'passed pawns?', meaning: 'A pawn with no enemy pawns ahead on its file or beside it, threatening promotion.' },
  { pattern: 'pawn storms?', meaning: 'Pushing several pawns forward on one wing to rip open lines at the enemy king.' },
  { pattern: 'pawn breaks?', meaning: 'Pushing a pawn to challenge enemy pawns and open files or diagonals for pieces.' },
  { pattern: 'pawn chains?', meaning: 'A diagonal line of pawns defending each other, with its base as the main target.' },
  { pattern: 'bishop pair', meaning: 'Holding both bishops to cover both colours, an edge that grows as the board opens.' },
  { pattern: 'discovered attack', meaning: 'Moving one piece aside to uncover an attack from a piece hiding behind it.' },
  { pattern: 'discovered check', meaning: 'Moving a piece aside to uncover check from behind, letting the moving piece strike freely.' },
  { pattern: 'back-rank mate', meaning: 'Checkmate on the first or eighth rank when a king is trapped behind its pawns.' },
  { pattern: 'perpetual check', meaning: 'An endless string of checks the king cannot escape, forcing a draw.' },
  { pattern: 'half-open (?:[a-h]-)?file', meaning: "A file with only the opponent's pawns on it, giving rooks a target to pressure." },
  { pattern: 'seventh rank', meaning: "The opponent's second rank, where an invading rook hunts pawns and traps the king." },
  { pattern: '(?<=\\b(?:up|wins?|winning|loses?|losing|down) )the exchange', meaning: 'Trading a rook for a knight or bishop; winning it means getting the rook.' },
  { pattern: 'outposts?', meaning: 'A square no enemy pawn can kick a piece from, often held by a knight.' },
  { pattern: 'tempo', meaning: 'A single move of time; gaining one means forcing the opponent to waste a turn.' },
  { pattern: 'luft', meaning: 'An escape square for a castled king, made by a pawn move, against back-rank mate.' },
  { pattern: 'fianchetto(?:es|ed|ing)?', meaning: 'Developing a bishop to b2, g2, b7 or g7, so it controls the long diagonal.' },
  { pattern: 'battery', meaning: 'Rooks, bishops or a queen stacked on the same line to double the attack.' },
  { pattern: 'blockad(?:es?|ed|ing)', meaning: 'Parking a piece directly in front of an enemy pawn so it cannot push forward.' },
  { pattern: 'skewer(?:s|ed|ing)?', meaning: 'Attacking a valuable piece that must move, leaving a piece behind it to be taken.' },
  { pattern: 'opposition', meaning: 'Kings facing off one square apart, where the side to move must give ground.' },
  { pattern: 'zugzwang', meaning: 'A position where every legal move makes things worse, yet passing is not allowed.' },
  { pattern: 'hole', meaning: 'A square no friendly pawn can ever guard, inviting enemy pieces to settle in.' },
];

/** One expression for all terms, to search a text. */
export const TERM_PATTERN = TERMS.map(({ pattern }) => pattern).join('|');

const MATCHERS = TERMS.map(({ pattern, meaning }) => ({ isTerm: new RegExp(`^(?:${pattern.replace(/^\(\?<=.*?\) \)/, '')})$`), meaning }));

/** The meaning of a term as it stands in the text. */
export const meaningOf = (term: string): string | null => MATCHERS.find(({ isTerm }) => isTerm.test(term))?.meaning ?? null;
