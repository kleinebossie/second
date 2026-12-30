import { makeFen } from 'chessops/fen';
import type { NormalMove } from 'chessops/types';
import { parseSquare, parseUci } from 'chessops/util';
import { describe, expect, it } from 'vitest';
import { readFen } from '../src/core/moveReason.js';
import { writePositionText } from '../src/core/positionText.js';
import { departed, doubleAttack, isTrapped, pinnedGuard, wasHanging } from '../src/core/tactics.js';
import { writePositionWalkthrough, writeWalkthrough } from '../src/core/walkthrough.js';

const move = (uci: string) => parseUci(uci) as NormalMove;
const at = (name: string) => parseSquare(name)!;
const after = (fen: string, uci: string) => {
  const pos = readFen(fen)!;
  pos.play(move(uci));
  return pos;
};

describe('tactics on the board', () => {
  it('names a double attack only when the piece that falls is one of the targets', () => {
    const start = readFen('5bnr/4kppp/2q1p3/p2p4/3P1Q2/4P3/1P3PbP/R1B1K2R w KQ - 0 19')!;
    expect(doubleAttack(start, move('f4g5'), at('g2'))).toBe('attacks the king and the bishop on g2 at once');
    expect(doubleAttack(start, move('f4g5'), at('c6'))).toBeNull();
    // A queen that is taken at once attacks nothing
    expect(doubleAttack(start, move('f4f7'), at('g8'))).toBeNull();
  });

  it('calls a piece trapped only when every square loses it', () => {
    const attacked = after('8/1pp3k1/pn2p1p1/3pP1Pp/3P1r1N/1PPK4/P5R1/8 b - - 1 33', 'b6d7');
    expect(isTrapped(attacked, at('h4'))).toBe(true);
    expect(isTrapped(after('6k1/8/8/8/5r1N/3K4/8/8 b - - 0 1', 'g8h8'), at('h4'))).toBe(false);
  });

  it('says that a guard has left only when that makes the reply possible', () => {
    const start = readFen('r2q1rk1/ppp1b1pp/2n5/4pp2/3pP1b1/1P1P1N2/PBPN1PB1/R3QRK1 b - - 1 13')!;
    expect(departed(start, move('e7g5'), move('b2a3'), at('f8'))).toBe('now that the bishop has left e7');
    expect(departed(start, move('a7a6'), move('b2a3'), at('f8'))).toBeNull();
  });

  it('knows that a piece was already under attack', () => {
    const start = readFen('r7/3k2p1/pnp1pbN1/1p1pR1pr/3P4/P1N3PP/BPP5/2K4R w - - 3 26')!;
    expect(wasHanging(start, move('g6f4'), move('f6e5'))).toBe(true);
    expect(wasHanging(start, move('e5e2'), move('f6e5'))).toBe(false);
  });

  it('explains why a pinned piece cannot take back', () => {
    const next = after('r1b2rk1/ppp2ppp/3p4/2b1n1q1/2P5/1PN1P2P/P3BPP1/R1BQ1RK1 b - - 0 11', 'c8h3');
    expect(pinnedGuard(next, at('h3'))).toBe('The pawn on g2 is pinned and cannot take back.');
    expect(pinnedGuard(after('r1b3k1/ppp2ppp/3p4/2b1n3/2P5/1PN1P2P/P3BPP1/R1BQ1RK1 b - - 0 11', 'c8h3'), at('h3'))).toBeNull();
  });
});

describe('longer texts', () => {
  const line = (moves: string, value = 30) => ({ fen: '', depth: 18, source: 'local' as const, pvs: [{ moves: moves.split(' '), score: { type: 'cp' as const, value } }] });

  it('walks through the line up to the last move that matters, and then through the better one', () => {
    const fen = 'r2qkbnr/pp4pp/2n1p1b1/5p2/3PP3/2N2N2/PP3PPP/R1BQKB1R w KQkq - 0 8';
    const start = readFen(fen)!;
    start.play(move('d4d5'));
    const text = writeWalkthrough({
      move: { fenBefore: fen, fenAfter: makeFen(start.toSetup()), uci: 'd4d5' },
      verdict: 'Inaccuracy',
      before: line('f3g5 d8d4 d1b3 d4b4 b3e6', 507),
      after: line('f5e4 d5c6 d8d1 e1d1 e4f3', 351),
      shown: "Black's best reply is fxe4, which attacks the knight on f3.",
    });
    expect(text).toBe(
      'After fxe4, White takes the knight on c6 with dxc6, and Black trades queens with Qxd1+. White takes back with Kxd1, and Black takes the knight on f3 with exf3. ' +
        'With Ng5 instead, Black takes the pawn on d4 with Qxd4, and White attacks the pawn on b7 with Qb3. Black pins the knight on c3 to the king with Qb4.'
    );
  });

  it('is empty when the next moves have no point', () => {
    expect(writePositionWalkthrough('8/8/4k3/8/8/4K3/8/8 w - - 0 1', line('e3e4 e6d6 e4d4', 0), '')).toBe('');
  });
});

describe('a position without a language model', () => {
  const noSearch = async () => null;
  const scores = (moves: string, score: { type: 'cp' | 'mate'; value: number }) => ({ fen: '', depth: 18, source: 'local' as const, pvs: [{ moves: moves.split(' '), score }] });

  it('tells who stands better, the best move and the reply', async () => {
    const fen = 'r3kb1r/ppp1pppp/2n5/3q4/3P4/5Q1P/PPP2PP1/R1B1KB1R b KQkq - 0 8';
    const text = await writePositionText({ fen, scores: scores('d5f3 g2f3 c6d4', { type: 'cp', value: -170 }), facts: ['Black is up a knight.'] }, noSearch);
    expect(text).toMatch(/^Black is up a knight and clearly better\. The best move is Qxf3, which /);
  });

  it('counts the moves until checkmate', async () => {
    const fen = '6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1';
    expect(await writePositionText({ fen, scores: scores('e1e8', { type: 'mate', value: 1 }), facts: [] }, noSearch)).toBe('White can give checkmate with Re8#.');
  });

  it('has no text without an engine line', async () => {
    expect(await writePositionText({ fen: '8/8/4k3/8/8/4K3/8/8 w - - 0 1', scores: { fen: '', depth: 1, source: 'local', pvs: [] }, facts: [] }, noSearch)).toBeNull();
  });
});
