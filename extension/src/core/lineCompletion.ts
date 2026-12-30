/** Stockfish often stops a line where it knows the rest already. A shorter one can end before the piece falls. */

import { makeFen } from 'chessops/fen';
import type { EngineEval } from '../types.js';
import { followLine } from './claimBoard.js';
import { readFen } from './moveReason.js';

const MIN_LINE_PLIES = 5;

/** Adds the moves of a short search at the end of a short line. The scores stay as they are. */
export async function completeLine(fen: string, scores: EngineEval, search: (fen: string) => Promise<EngineEval | null>): Promise<EngineEval> {
  const [best, ...others] = scores.pvs;
  const start = readFen(fen);
  if (!start || !best?.moves.length || best.score.type === 'mate' || best.moves.length >= MIN_LINE_PLIES) return scores;
  const { all, moves } = followLine(start, best.moves);
  const end = all[all.length - 1];
  if (moves.length < best.moves.length || end.isEnd()) return scores;
  const rest = await search(makeFen(end.toSetup()));
  return { ...scores, pvs: [{ ...best, moves: [...best.moves, ...(rest?.pvs[0]?.moves ?? [])] }, ...others] };
}
