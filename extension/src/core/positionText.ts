/** An explanation of a position without a language model: who stands better, the best move, what it does and the best reply. */

import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { describeStanding } from '../../../core/ts/src/facts.js';
import type { EngineEval, EngineScore } from '../types.js';
import { nameIdeas } from './chessTerms.js';
import { describeReply } from './closingSentence.js';
import { AS_GOOD, chanceOf, mateFor, readFen } from './moveReason.js';
import { nameWin, openGoodMove, proveReply, type Search } from './openingSentence.js';
import { readMove } from './purposeReason.js';

/** Win chance that the second move has to be behind before the first one is "the only good move". */
const MIN_ONLY_MOVE_GAP = 15;
/** Hundredths of a pawn. */
const GOOD_SCORE = 150;

/** "Black is up two pawns and clearly better." */
function describeBalance(score: EngineScore, facts: string[]): string {
  const [leader, word] = describeStanding(score);
  const material = facts.map((fact) => /^((White|Black) is (?:up|ahead|far ahead) .*?)(?: in material)?\.$/.exec(fact)).find(Boolean);
  if (!material) return `${leader === 'the position' ? 'The position' : leader} is ${word}.`;
  const [, said, side] = material;
  const lead = said.endsWith('ahead') ? `${said} in material` : said;
  return side === leader ? `${lead} and ${word}.` : `${lead}, but ${leader} is ${word}.`;
}

/** What is left of a score one move later. */
const afterOneMove = (score: EngineScore, isMating: boolean): EngineScore => (score.type === 'mate' && isMating ? { type: 'mate', value: score.value - Math.sign(score.value) } : score);

/** Null when there is no engine line. */
export async function writePositionText({ fen, scores, facts }: { fen: string; scores: EngineEval; facts: string[] }, search: Search): Promise<string | null> {
  const start = readFen(fen);
  const [first, second] = scores.pvs;
  const best = start && readMove(start, first?.moves[0]);
  if (!start || !best || !first.score) return null;
  const mover = start.turn;
  const name = mover === 'white' ? 'White' : 'Black';
  const san = makeSan(start, best);
  const mate = mateFor(scores, mover);
  if (mate > 0) return mate === 1 ? `${name} can give checkmate with ${san}.` : `${name} can force checkmate in ${mate} moves, starting with ${san}.`;

  const next = start.clone();
  next.play(best);
  const move = { fenBefore: fen, fenAfter: makeFen(next.toSetup()), uci: first.moves[0] };
  const after: EngineEval = { ...scores, fen: move.fenAfter, pvs: [{ ...first, moves: first.moves.slice(1), score: afterOneMove(first.score, false) }] };
  const deed = await openGoodMove(san, move, after, search);
  const other = second && readMove(start, second.moves[0]);
  const lead = other ? chanceOf(first.score, mover) - chanceOf(second.score, mover) : 0;
  // Without a reason, it helps to know that the choice is not that important
  const opening = !deed
    ? `The best move is ${san}${other && mate === 0 && lead < AS_GOOD ? `, but ${makeSan(start, other)} is just as good` : ''}.`
    : deed.includes('only legal move')
      ? deed
      : nameWin(deed.replace(`${san} `, `The best move is ${san}, which `));
  const replied = describeReply(start, next, { after, move, opening }, false);
  const reply = replied && (await proveReply(replied, opening, move, after, search));
  if (mate < 0) return `${name} cannot stop checkmate in ${-mate} ${mate === -1 ? 'move' : 'moves'}. ${opening}`;

  // The second move is good too when it leaves the player clearly better
  const isOtherGood = second?.score.type === 'cp' && (mover === 'white' ? second.score.value : -second.score.value) >= GOOD_SCORE;
  const isOnly = lead >= MIN_ONLY_MOVE_GAP && !isOtherGood;
  const only = isOnly && !deed?.includes('only legal move') ? 'It is the only good move.' : null;
  return [describeBalance(first.score, facts), nameIdeas([opening, only, reply].filter(Boolean).join(' '), { move, before: scores, after })].join(' ');
}
