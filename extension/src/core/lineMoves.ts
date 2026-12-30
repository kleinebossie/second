/** Finds the moves in a line such as "21. Bxd8 Rxd8" or "6. e5, then exf6", with the position after each of them. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { isNormal } from 'chessops/types';
import { makeSquare, opposite } from 'chessops/util';
import { readFen } from './moveReason.js';

export interface LinePart {
  text: string;
  /** Only for a move. Castling has the squares of the king and the rook. */
  move?: { fen: string; from: string; to: string };
}

const TOKEN = /(\d+\.(?:\.\.)?|[^\s,:]+)/;
const LABEL = /^(\d+)\.(\.\.)?$/;
const SAN = /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;

/** The line can start before or after the played move. Its first number tells which of the positions that is. */
function findStart(fens: string[], text: string): Chess | null {
  const [, number, dots] = text.split(TOKEN).map((token) => LABEL.exec(token)).find(Boolean) ?? [];
  const isStart = (fen: string) => fen.split(' ')[5] === number && fen.split(' ')[1] === (dots ? 'b' : 'w');
  const fen = fens.find(isStart);
  return fen ? readFen(fen) : null;
}

export function readLineMoves(fens: string[], text: string): LinePart[] {
  const pos = findStart(fens, text);
  let isLost = !pos;
  return text
    .split(TOKEN)
    .filter(Boolean)
    .map((token): LinePart => {
      if (!pos || isLost) return { text: token };
      if (token === 'then') {
        // A threat: the other side skips its turn
        pos.turn = opposite(pos.turn);
        pos.epSquare = undefined;
      }
      if (!SAN.test(token)) return { text: token };
      const move = parseSan(pos, token);
      if (!move || !isNormal(move)) {
        isLost = true;
        return { text: token };
      }
      pos.play(move);
      return { text: token, move: { fen: makeFen(pos.toSetup()), from: makeSquare(move.from), to: makeSquare(move.to) } };
    });
}
