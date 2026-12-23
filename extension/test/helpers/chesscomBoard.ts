import { Chess } from 'chessops';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { vi } from 'vitest';

/** Copies the parts of chess.com's `<wc-chess-board>.game` object that the bridge uses. */
export function fakeChesscomGame(moves: string[], opts: { ply: number; mode?: string; over?: boolean }) {
  const pos = Chess.default();
  const nodes = moves.map((san, move) => {
    const beforeFen = makeFen(pos.toSetup());
    pos.play(parseSan(pos, san)!);
    return { san, beforeFen, fen: makeFen(pos.toSetup()), ids: { line: 0, move } };
  });
  const start = nodes[0]?.beforeFen ?? makeFen(pos.toSetup());
  const listeners = new Set<() => void>();
  let ply = opts.ply;
  const game = {
    getMode: () => ({ name: opts.mode ?? 'analysis' }),
    getVariant: () => 'chess',
    getFEN: () => nodes[ply - 1]?.fen ?? start,
    getHeaders: () => ({ White: '?', Black: '?' }),
    getRawLines: () => [nodes],
    getCurrentFullLine: () => nodes.slice(0, ply),
    getSelectedNode: () => nodes[ply - 1] ?? null,
    isGameOver: () => opts.over ?? false,
    moveBackward: () => { ply = Math.max(0, ply - 1); game.emit(); },
    moveForward: () => { ply = Math.min(nodes.length, ply + 1); game.emit(); },
    selectNode: (_line: number, move: number) => { ply = move + 1; game.emit(); },
    selectLineStart: () => { ply = 0; game.emit(); },
    move: vi.fn(),
    on: (_event: string, cb: () => void) => listeners.add(cb),
    off: (_event: string, cb: () => void) => listeners.delete(cb),
    emit: () => {
      for (const cb of listeners) cb();
    },
  };
  return game;
}
