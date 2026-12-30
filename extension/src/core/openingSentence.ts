/** The first sentence of an explanation. Code writes it from a checked reason, and the language model only continues it. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Color, Square } from 'chessops/types';
import { makeSquare, opposite } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { capturedRole, readSan } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { withTurn } from './movePurpose.js';
import { chanceOf, mateFor, type MoveReason, readFen } from './moveReason.js';
import { ideaOf, namedGain, readMove } from './purposeReason.js';

type Search = (fen: string) => Promise<EngineEval | null>;

const nameOf = (side: Color): string => (side === 'white' ? 'White' : 'Black');
/** "12. Bxe7 Qxe7 13. Rd1" becomes ["Bxe7", "Qxe7", "Rd1"]. */
const movesIn = (line: string): string[] => line.replace(/\d+\.(?:\.\.)?\s*/g, '').split(/,? (?:then )?/).filter(Boolean);

interface Capture {
  index: number;
  san: string;
  /** "the rook on e1" */
  target: string;
  /** The piece only gets to that square later in the line, so a reader does not see it there. */
  isLater: boolean;
}

/** The captures of one side in a line. Taking back on the same square only counts when there is nothing else. */
function capturesOf(start: Chess, sans: string[], side: Color, takenOn?: Square): Capture[] {
  const pos = start.clone();
  const captures: (Capture & { isBack: boolean })[] = [];
  let last = takenOn;
  for (const [index, san] of sans.entries()) {
    const move = readSan(pos, san);
    if (!move) break;
    const role = capturedRole(pos, move);
    if (pos.turn === side && role) captures.push({ index, san, target: `the ${role} on ${makeSquare(move.to)}`, isLater: start.board.getRole(move.to) !== role, isBack: last === move.to });
    last = role ? move.to : undefined;
    pos.play(move);
  }
  const fresh = captures.filter((capture) => !capture.isBack);
  return fresh.length > 0 ? fresh : captures;
}

/** The capture that takes the piece in "loses a rook". For "two pawns", the last one. */
function mainCapture(captures: Capture[], text: string): Capture | undefined {
  const lost = text.replace(/ for .*/, '');
  const role = lost.includes('exchange') ? 'rook' : /queen|rook|bishop|knight|pawn/.exec(lost)?.[0];
  const named = /\b(?:two|three|four)\b/.test(lost) ? undefined : captures.find(({ target }) => target.startsWith(`the ${role} `));
  return named ?? captures.at(-1);
}

/** "loses a rook. After Nc7+, White can take the rook on a8 with Nxa8" */
function describeLoss(next: Chess, sans: string[], text: string, takenOn?: Square): string {
  const winner = next.turn;
  const promotion = sans.findIndex((san, i) => i % 2 === 0 && san.includes('='));
  if (text.includes('promote') && promotion >= 0) {
    return `${text}. ${promotion > 0 ? `After ${sans[0]}, ` : ''}${nameOf(winner)} gets a new queen with ${sans[promotion]}`;
  }
  const captures = capturesOf(next, sans, winner, takenOn);
  const main = mainCapture(captures, text);
  if (!main) return `${text} after ${sans[0]}`;
  if (main.isLater) return `${text}. After ${sans[0]}, ${nameOf(winner)} wins ${main.target.split(' on ')[0]} with ${main.san}`;
  if (main.index === 0) return `${text}. ${nameOf(winner)} takes ${main.target} with ${main.san}`;
  if (captures[0].index === 0) return `${text}. ${nameOf(winner)} plays ${sans[0]} first and then takes ${main.target} with ${main.san}`;
  return `${text}. After ${sans[0]}, ${nameOf(winner)} can take ${main.target} with ${main.san}`;
}

function describeMissedWin(start: Chess, sans: string[], text: string): string {
  const main = mainCapture(capturesOf(start, sans, start.turn), text);
  if (!main || main.index === 0) return `${text} with ${sans[0]}`;
  const role = main.target.split(' ')[1];
  return `${text} with ${sans[0]}, followed by ${main.san}${text.includes(role) ? '' : `, which takes ${main.target}`}`;
}

/** The reason as a part of a sentence that starts with the move, without a period at the end. */
export function describeReason(reason: MoveReason, move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>): string | null {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const played = start && readMove(start, move.uci);
  if (!start || !next || !played) return null;
  const { kind, text } = reason;
  const sans = movesIn(reason.line);
  if (['lets', 'spoils', 'better', 'ignores'].includes(kind)) return text;
  if (kind === 'loses') return describeLoss(next, sans, text, capturedRole(start, played) ? played.to : undefined);
  if (kind === 'allows mate' || kind === 'misses mate') return `${text}, starting with ${sans[0]}`;
  const goal = (name: string): string => (name === 'mate' ? `checkmate with ${sans.at(-1)}` : name === 'to promote' ? 'to promote a pawn' : `${name} with ${sans[1]}`);
  if (kind === 'threat') return `lets ${nameOf(next.turn)} play ${sans[0]}, which threatens ${goal(/threat (to .*)$/.exec(text)?.[1] ?? 'mate')}`;
  if (kind === 'draw') return sans[0] ? `${text} with ${sans[0]}` : text;
  const threat = /^misses a move that threatens (.*)$/.exec(text);
  if (threat) return `misses ${sans[0]}, which threatens ${goal(threat[1])}`;
  return text.includes('chance to win') || text.includes('promotion') ? describeMissedWin(start, sans, text) : `${text} with ${sans[0]}`;
}

/** "The move Rd2 is a blunder because it loses a rook." */
export function openMistake(san: string, verdict: string, reason: MoveReason, move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>): string | null {
  const said = describeReason(reason, move);
  if (!said) return null;
  const name = verdict.toLowerCase();
  const start = `The move ${san} is ${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
  if (!reason.isMinor) return `${start} because it ${said}.`;
  const better = /^misses (\S+), (?:which|with the idea of) (.*)$/.exec(said);
  if (!better) return `${start}. It ${said}.`;
  return `${start}. The better move ${better[1]} ${said.includes(', with the idea of ') ? 'prepares ' : ''}${better[2]}.`;
}

/** Win chance that a stopped or a new threat has to be worth. */
const MIN_CHANCE = 12;
const MAX_MATE = 3;

/** What a good move wins, stops, threatens or does, as a full sentence. Null when it only makes a normal move. */
export async function openGoodMove(san: string, move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, after: EngineEval, search: Search): Promise<string | null> {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const [pv] = after.pvs;
  if (!start || !next || !pv || next.isEnd() || mateFor(after, start.turn) !== 0) return null;
  const mover = start.turn;
  const opponent = opposite(mover);
  const chance = chanceOf(pv.score, mover);
  const line = [move.uci, ...pv.moves];
  const played = readMove(start, move.uci);
  const searchFrom = async (pos: Chess): Promise<EngineEval | null> => (pos.isCheck() || pos.isEnd() ? null : search(makeFen(pos.toSetup())));

  const gain = namedGain(start, line);
  // A piece that takes back wins nothing
  const isTakingBack = start.halfmoves === 0 && played !== null && capturedRole(start, played) !== undefined;
  if (gain) return isTakingBack ? null : gain === 'a new queen' ? null : `${san} wins ${gain}.`;

  const withoutMove = withTurn(start, opponent);
  const threat = start.isCheck() ? null : await searchFrom(withoutMove);
  const [threatPv] = threat?.pvs ?? [];
  const threatMove = threatPv && readMove(withoutMove, threatPv.moves[0]);
  if (threat && threatMove && threatPv.moves[0] !== pv.moves[0] && chance - chanceOf(threatPv.score, mover) >= MIN_CHANCE) {
    const name = makeSan(withoutMove, threatMove);
    const mate = mateFor(threat, opponent);
    if (mate > 0 && mate <= MAX_MATE) return `${san} stops the threat of checkmate with ${name}.`;
    const loss = namedGain(withoutMove, threatPv.moves);
    if (loss) return `${san} stops ${nameOf(opponent)}'s threat of ${name}, which would win ${loss}.`;
  }

  const again = withTurn(next, mover);
  // A piece that is taken right away threatens nothing
  const isTaken = pv.moves[0]?.slice(2, 4) === move.uci.slice(2, 4);
  const plan = next.isCheck() || isTaken ? null : await searchFrom(again);
  const [planPv] = plan?.pvs ?? [];
  const planMove = planPv && readMove(again, planPv.moves[0]);
  if (plan && planMove) {
    const name = makeSan(again, planMove);
    const mate = mateFor(plan, mover);
    if (mate > 0 && mate <= MAX_MATE) return `${san} threatens checkmate, starting with ${name}.`;
    const win = namedGain(again, planPv.moves);
    if (win && chanceOf(planPv.score, mover) - chance >= MIN_CHANCE) return `${san} threatens ${name}, which would win ${win}.`;
  }
  const idea = ideaOf(start, line, ({ kind }) => ['wins', 'air', 'develops', 'castles', 'plan'].includes(kind));
  return idea && idea.kind !== 'plan' && idea.weight >= 1.9 ? `${san} ${idea.text}.` : null;
}
