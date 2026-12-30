/** Checks of plain statements about the board: where a piece stands, castling, pawns and the phase. */

import type { Chess } from 'chessops/chess';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Role, Square } from 'chessops/types';
import { opposite, parseSquare } from 'chessops/util';
import { capturedRole, reaching } from './claimBoard.js';
import {
  BOTH_PIECES_RE,
  CASTLES_RE,
  FILE_IS_RE,
  HYPOTHETICAL_RE,
  IS_PHASE_RE,
  NOT_CASTLED_RE,
  OPPOSITE_BISHOPS_RE,
  OWNS_PAWNS_RE,
  PAWN_IS_RE,
  PIECES_ON_RE,
  PLAN_RE,
  REACHED_BY_RE,
  RETAKES_WITH_RE,
  STANDS_ON_RE,
} from './claimPatterns.js';
import type { Claim, ClaimPosition, Reason } from './claimPosition.js';
import { isNegated, isPlanned } from './claimWords.js';

const colorOf = (word: string | undefined) => word?.toLowerCase() as Color | undefined;
const roleOf = (word: string) => word.toLowerCase().replace(/s$/, '') as Role;
const squareOf = (word: string | undefined) => (word ? parseSquare(word.toLowerCase()) : undefined);

/** Every position that a sentence can describe: both engine lines, and the moves that it names itself. */
const positionsFor = (k: ClaimPosition, claim: Claim): Chess[] => [...k.positions, ...claim.named.map((m) => m.to)];

/** Return true when the king stands where castling puts it, with no rook left in the corner beside it. */
function looksCastled(p: Chess, side: Color, wing?: string): boolean {
  if (p.castles.castlingRights.intersect(p.board[side]).nonEmpty()) return false;
  const king = p.board.kingOf(side)!;
  const file = king & 7;
  if (king >> 3 !== (side === 'white' ? 0 : 7) || (file > 2 && file < 6)) return false;
  if (wing && (wing === 'kingside') !== file > 4) return false;
  const corner = SquareSet.fromFile(file > 4 ? 7 : 0).intersect(SquareSet.fromRank(king >> 3));
  return p.board.pieces(side, 'rook').intersect(corner).isEmpty();
}

/** "The white king is on e1", "The rook on f1 is attacked by the queen". */
export function checkPlaces(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  if (isOpen(sentence)) return null;
  const positions = positionsFor(k, claim);
  for (const m of sentence.matchAll(STANDS_ON_RE)) {
    if (isPlanned(sentence, m.index) || isNegated(sentence, m.index)) continue;
    const square = squareOf(m[3])!;
    const stands = positions.some((p) => {
      const piece = p.board.get(square);
      return piece?.role === roleOf(m[2]) && (!m[1] || piece.color === colorOf(m[1]));
    });
    if (!stands) return 'piece';
  }
  const pair = PIECES_ON_RE.exec(sentence);
  if (pair && !isPlanned(sentence, pair.index) && !isNegated(sentence, pair.index)) {
    const squares = [squareOf(pair[3])!, squareOf(pair[4])!];
    const color = colorOf(pair[1]);
    const stand = (p: Chess) => squares.every((sq) => p.board.getRole(sq) === roleOf(pair[2]) && (!color || p.board[color].has(sq)));
    if (!positions.some(stand)) return 'piece';
  }
  const reached = REACHED_BY_RE.exec(sentence);
  if (!reached || isPlanned(sentence, reached.index)) return null;
  const [, role, on, verb, byColor, byRole, byOn] = reached;
  const target = squareOf(on);
  const real = positions.some((p) =>
    [...p.board[roleOf(role)]].some((sq) => {
      if (target !== undefined && sq !== target) return false;
      const owner = p.board.get(sq)!.color;
      const side = verb.toLowerCase() === 'attacked' ? opposite(owner) : owner;
      if (byColor && colorOf(byColor) !== side) return false;
      const from = reaching(p, side, sq).intersect(p.board[roleOf(byRole)]);
      return byOn ? from.has(squareOf(byOn)!) : from.nonEmpty();
    })
  );
  return real ? null : (verb.toLowerCase().replace(/ed$/, 's') as Reason);
}

/** "Black has not castled yet", "White castles kingside". */
export function checkCastled(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  if (isOpen(sentence)) return null;
  const not = NOT_CASTLED_RE.exec(sentence);
  if (not && [k.before, k.after].every((p) => looksCastled(p, colorOf(not[1])!))) return 'castling side';
  const castles = CASTLES_RE.exec(sentence);
  if (castles && !isNegated(sentence, castles.index)) {
    const side = colorOf(castles[1])!;
    const wing = castles[2].toLowerCase();
    // The line can castle on the other side, or that side has castled there already
    const other = wing === 'kingside' ? 'queenside' : 'kingside';
    if (positionsFor(k, claim).some((p) => looksCastled(p, side, other)) && !k.positions.some((p) => looksCastled(p, side, wing))) {
      return 'castling side';
    }
  }
  return null;
}

/** "Black recaptures with the queen": after some capture on the lines, that piece can take back. */
export function checkRetakes(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence, named } = claim;
  const retakes = RETAKES_WITH_RE.exec(sentence);
  if (!retakes || isOpen(sentence) || isNegated(sentence, retakes.index)) return null;
  const side = colorOf(retakes[1])!;
  const role = roleOf(retakes[2]);
  const square = squareOf(retakes[3]);
  const captures = [...k.lineMoves.values(), ...k.namesakes.values(), ...named].filter(
    (m) => m.from.turn !== side && capturedRole(m.from, m.move) !== undefined
  );
  if (captures.length === 0) return null;
  const canRetake = captures.some(({ move, to }) =>
    [...to.allDests()].some(
      ([from, dests]) =>
        dests.has(move.to) &&
        to.board.getRole(from) === role &&
        (square === undefined || square === from || square === move.to)
    )
  );
  return canRetake ? null : 'captured piece';
}

const PAWN_FORMS: Record<string, (p: Chess, sq: Square, color: Color) => boolean> = {
  doubled: (p, sq, color) => p.board.pieces(color, 'pawn').intersect(SquareSet.fromFile(sq & 7)).size() > 1,
  isolated: (p, sq, color) => p.board.pieces(color, 'pawn').intersect(besideFile(sq & 7)).isEmpty(),
  passed: (p, sq, color) => {
    const files = besideFile(sq & 7).union(SquareSet.fromFile(sq & 7));
    const rivals = p.board.pieces(opposite(color), 'pawn').intersect(files);
    return [...rivals].every((r) => (color === 'white' ? r >> 3 <= sq >> 3 : r >> 3 >= sq >> 3));
  },
};

function besideFile(file: number): SquareSet {
  const left = file > 0 ? SquareSet.fromFile(file - 1) : SquareSet.empty();
  return file < 7 ? left.union(SquareSet.fromFile(file + 1)) : left;
}

/** "Black has doubled pawns", "The pawn on c3 is isolated". */
export function checkPawns(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  if (isOpen(sentence) || PLAN_RE.test(sentence)) return null;
  const holds = (form: string, color: Color | undefined, matches: (sq: Square) => boolean): boolean =>
    positionsFor(k, claim).some((p) =>
      [...p.board.pawn].some((sq) => {
        const own = p.board.get(sq)!.color;
        return matches(sq) && (!color || own === color) && PAWN_FORMS[form](p, sq, own);
      })
    );
  const owned = OWNS_PAWNS_RE.exec(sentence);
  if (owned && !isNegated(sentence, owned.index)) {
    const file = owned[3] ? owned[3].toLowerCase().charCodeAt(0) - 97 : undefined;
    const onFile = (sq: Square) => file === undefined || (sq & 7) === file;
    if (!holds(owned[2].toLowerCase(), colorOf(owned[1]), onFile)) return 'pawns';
  }
  const placed = PAWN_IS_RE.exec(sentence);
  if (placed) {
    const square = squareOf(placed[1] ?? placed[2])!;
    if (!holds(placed[3].toLowerCase(), undefined, (sq) => sq === square)) return 'pawns';
  }
  const file = FILE_IS_RE.exec(sentence);
  if (file) {
    const pawns = SquareSet.fromFile(file[1].toLowerCase().charCodeAt(0) - 97);
    const isClear = (p: Chess) => p.board.pawn.intersect(pawns).isEmpty();
    const real = positionsFor(k, claim).some((p) => (file[2].toLowerCase() === 'open' ? isClear(p) : !isClear(p)));
    if (!real) return 'file';
  }
  return null;
}

/** An endgame with both queens and this many other pieces is none. */
const ENDGAME_MAX_PIECES = 8;
/** A middlegame without queens and with at most this many other pieces is none. */
const MIDDLEGAME_MIN_PIECES = 2;

/** "Black still has both knights", "White has the bishop pair", "This is an endgame", "This is a middlegame". */
export function checkArmies(k: ClaimPosition, claim: Claim): Reason | null {
  const { sentence } = claim;
  if (isOpen(sentence)) return null;
  const positions = positionsFor(k, claim);
  const pair = BOTH_PIECES_RE.exec(sentence);
  if (pair && !isNegated(sentence, pair.index)) {
    const role = pair[2] ? roleOf(pair[2]) : 'bishop';
    if (!positions.some((p) => p.board.pieces(colorOf(pair[1])!, role).size() > 1)) return 'piece';
  }
  if (OPPOSITE_BISHOPS_RE.test(sentence) && !isNegated(sentence, sentence.search(OPPOSITE_BISHOPS_RE))) {
    const isLight = (sq: Square) => ((sq >> 3) + (sq & 7)) % 2 === 1;
    const isOpposite = (p: Chess) => {
      const [white, black] = (['white', 'black'] as const).map((c) => [...p.board.pieces(c, 'bishop')].map(isLight));
      return white.some((w) => black.includes(!w));
    };
    if (!positions.some(isOpposite)) return 'piece';
  }
  const phase = IS_PHASE_RE.exec(sentence)?.[1].toLowerCase();
  if (phase) {
    const countPieces = (p: Chess) => p.board.occupied.diff(p.board.pawn).diff(p.board.king).diff(p.board.queen).size();
    const isOther = (p: Chess) =>
      phase === 'endgame'
        ? p.board.queen.size() > 1 && countPieces(p) >= ENDGAME_MAX_PIECES
        : p.board.queen.isEmpty() && countPieces(p) <= MIDDLEGAME_MIN_PIECES;
    if (positions.every(isOther)) return 'phase';
  }
  return null;
}

/** "If Black takes back ..." and "White could castle" describe what the lines do not have to show. */
function isOpen(sentence: string): boolean {
  return HYPOTHETICAL_RE.test(sentence);
}
