/** Finds which piece a move in a text is about. The text only gives "Nxd5", and often both sides can play that. */

import { makeFen } from 'chessops/fen';
import { opposite, parseUci } from 'chessops/util';
import { makeSan } from 'chessops/san';
import { resolveSanToSquares } from './analysisInsights.js';
import { readFen } from './moveReason.js';

export interface TextMoment {
  fenBefore: string;
  fenAfter?: string;
  moveUci?: string;
  /** What Stockfish would play before the move, best line first, and after it. */
  linesBefore: string[][];
  linesAfter: string[][];
}

export interface TextMove {
  from: string;
  to: string;
  /** The position after the move, when it only comes later in a line. An arrow on the board would then start at the wrong piece. */
  fen?: string;
}

const AFTER_REPLIES = 3;
const bare = (san: string) => san.replace(/[+#]$/, '');

/** The position in which the side that just moved may move again, so that its threats can be read. */
function passTurn(fen: string): string | null {
  const pos = readFen(fen);
  if (!pos || pos.isCheck()) return null;
  pos.turn = opposite(pos.turn);
  pos.epSquare = undefined;
  return makeFen(pos.toSetup());
}

/** True when the words just before the move say that this side plays it: "Black will meet that with Nxd5". */
function saysSide(lead: string, side: 'White' | 'Black'): boolean {
  const words = lead.trim().split(/\s+/).slice(-8);
  const at = words.findLastIndex((word) => /^(?:White|Black)\b/.test(word));
  return at >= 0 && words[at].startsWith(side) && !words.slice(at).some((word) => /^(?:after|because|since|allows|lets|stops?|threat\w*)$/i.test(word));
}

/** A place where the move can be played, and how recently the text named a move on the way there. */
interface Candidate {
  move: TextMove;
  isInLine: boolean;
  namedAt: number;
}

/** Looks for the move in the lines, and for one that is possible or threatened in their first positions. */
function findInLines(start: string, lines: string[][], san: string, words: string[], played?: string): Candidate[] {
  const found: Candidate[] = [];
  for (const line of lines) {
    const pos = readFen(start);
    if (!pos) break;
    let namedAt = played ? words.lastIndexOf(played) : -1;
    for (const [i, uci] of line.entries()) {
      const move = parseUci(uci);
      if (!move || !pos.isLegal(move)) break;
      const lineSan = bare(makeSan(pos, move));
      const own = lineSan === bare(san) ? resolveSanToSquares(makeFen(pos.toSetup()), san) : null;
      pos.play(move);
      const fen = makeFen(pos.toSetup());
      if (own) found.push({ move: { from: own.from, to: own.to, fen }, isInLine: true, namedAt });
      namedAt = Math.max(namedAt, words.lastIndexOf(lineSan));
      if (i >= AFTER_REPLIES) continue;
      const passed = passTurn(fen);
      const other = resolveSanToSquares(fen, san) ?? (passed && resolveSanToSquares(passed, san));
      if (other) found.push({ move: { from: other.from, to: other.to, fen: other.fenAfter }, isInLine: false, namedAt });
    }
  }
  return found;
}

/** `lead` is the text before the move. Null when no piece can make this move. */
export function findMoveInText({ fenBefore, fenAfter, moveUci, linesBefore, linesAfter }: TextMoment, san: string, lead = '', isReply = false): TextMove | null {
  const own = resolveSanToSquares(fenBefore, san);
  const reply = fenAfter ? resolveSanToSquares(fenAfter, san) : null;
  if (own && reply) {
    const sentence = lead.split(/[.!?]\s/).pop()!;
    const [mover, other] = fenBefore.split(' ')[1] === 'w' ? (['White', 'Black'] as const) : (['Black', 'White'] as const);
    // A text names the played move and the better ones, and otherwise what the other side can do
    const isExact = (move: { san: string }) => bare(move.san) === bare(san);
    const isNamed = [moveUci, ...linesBefore.map((line) => line[0])].includes(own.uci);
    const isOther = isExact(own) !== isExact(reply) ? isExact(reply) : isReply || (isNamed ? saysSide(sentence, other) : !saysSide(sentence, mover));
    const { from, to } = isOther ? reply : own;
    return { from, to };
  }
  const now = own ?? reply;
  if (now) return { from: now.from, to: now.to };
  // The piece that just moved stands on the board, so an arrow can show what it threatens
  const passed = fenAfter && passTurn(fenAfter);
  const threat = passed ? resolveSanToSquares(passed, san) : null;
  if (threat) return { from: threat.from, to: threat.to };
  // "Nc6+ and then Nxd8" is about the line with Nc6+, and not about another line in which a knight takes on d8
  const words = lead.split(/[\s,.;:!?()+#]+/);
  const pos = readFen(fenBefore);
  const move = moveUci ? parseUci(moveUci) : undefined;
  const played = pos && move ? bare(makeSan(pos, move)) : undefined;
  const options = [...findInLines(fenBefore, linesBefore, san, words), ...(fenAfter ? findInLines(fenAfter, linesAfter, san, words, played) : [])];
  options.sort((a, b) => b.namedAt - a.namedAt || Number(b.isInLine) - Number(a.isInLine));
  return options[0]?.move ?? null;
}
