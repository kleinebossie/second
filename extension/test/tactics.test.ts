import { makeFen } from 'chessops/fen';
import type { NormalMove } from 'chessops/types';
import { parseSquare, parseUci } from 'chessops/util';
import { describe, expect, it } from 'vitest';
import { readFen } from '../src/core/moveReason.js';
import { writePositionText } from '../src/core/positionText.js';
import { findRefutedCapture } from '../src/core/refutedCapture.js';
import { smallPurpose } from '../src/core/smallPurpose.js';
import { departed, doubleAttack, isTrapped, pinnedGuard, wasHanging } from '../src/core/tactics.js';
import { joinWalks, provePosition, walkMove, walkPosition } from '../src/core/walkthrough.js';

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

  it('follows the rook that castling puts on an empty square', () => {
    const start = readFen('rnb4r/ppp1kBpp/2q5/4P3/8/2N2N2/PPP1Q1PP/R3K2n w Q - 1 13')!;
    expect(() => doubleAttack(start, move('e1c1'), at('h1'))).not.toThrow();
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
    const text = joinWalks(walkMove({
      move: { fenBefore: fen, fenAfter: makeFen(start.toSetup()), uci: 'd4d5' },
      verdict: 'Inaccuracy',
      before: line('f3g5 d8d4 d1b3 d4b4 b3e6', 507),
      after: line('f5e4 d5c6 d8d1 e1d1 e4f3', 351),
      shown: "Black's best reply is fxe4, which attacks the knight on f3.",
    }));
    expect(text).toBe(
      'After fxe4, White takes the knight on c6 with dxc6, and Black trades queens with Qxd1+. White takes back with Kxd1, and Black takes the knight on f3 with exf3. ' +
        'With Ng5 instead, Black takes the pawn on d4 with Qxd4, and White attacks the pawn on b7 with Qb3. Black pins the knight on c3 to the king with Qb4, and White takes the pawn on e6 with Qxe6+.'
    );
  });

  it('leaves out what comes next when the better move is played there a little later', () => {
    const fen = 'rnbqkr2/ppppbp1Q/8/8/4n3/8/PPPP1PPP/RNB1KBNR b KQq - 0 6';
    const start = readFen(fen)!;
    start.play(move('d7d6'));
    const text = joinWalks(walkMove({
      move: { fenBefore: fen, fenAfter: makeFen(start.toSetup()), uci: 'd7d6' },
      verdict: 'Mistake',
      before: line('d7d5 d2d3 e4f6 h7h6', 60),
      after: line('h7e4 d6d5 e4f3', 600),
      shown: 'White takes the knight on e4 with Qxe4.',
    }));
    expect(text).toMatch(/^With d5 instead, White attacks the knight on e4 with d3/);
  });

  it('uses short searches to tell what a quiet move is for', async () => {
    const fen = 'r1b1k1nr/5ppp/pq2p3/3pP3/Pb1p2Q1/1P1P4/1BPN1PPP/R3K2R b KQkq - 5 13';
    const scores = line('g8e7 g4g7 h8g8 g7h7 b6c7 e1c1', -300);
    const shown = "White's best reply is Qxg7, which attacks the rook on h8.";
    expect(joinWalks(walkPosition(fen, scores, shown))).toBe('After Qxg7, Black moves the rook out of danger and attacks the queen on g7 with Rg8, and White takes the pawn on h7 with Qxh7.');
    // White to move again takes the rook
    const search = async (from: string) => (from.startsWith('r1b1k2r/4npQp') && from.includes(' w ') ? { ...line('g7h8 e8d7 h8f6', 600), fen: from } : null);
    expect(joinWalks(await provePosition(fen, scores, shown, search))).toMatch(/^After Qxg7, Black moves the rook out of danger and attacks the queen on g7 with Rg8, and White takes the pawn on h7 with Qxh7\./);
  });

  it('is empty when the next moves have no point', () => {
    expect(joinWalks(walkPosition('8/8/4k3/8/8/4K3/8/8 w - - 0 1', line('e3e4 e6d6 e4d4', 0), ''))).toBe('');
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

  it('tells what a trade was for', async () => {
    const first = 'r2q1rk1/4n1pp/1n2pp2/3pP3/pP1P2P1/N1PQ1N1P/5P2/R4RK1 w - - 0 21';
    expect(await writePositionText({ fen: first, scores: scores('e5f6 f8f6 f3e5 e7g6', { type: 'cp', value: 20 }), facts: [] }, noSearch)).toContain('Black takes back with Rxf6. Then Ne5 puts the knight on an outpost where no pawn can chase it');
    const second = 'r2q1rk1/pp1bbppp/2nppn2/8/1P1NP3/2PBB3/P4PPP/RN1Q1RK1 w - - 1 10';
    expect(await writePositionText({ fen: second, scores: scores('d4c6 b7c6 b1d2 d8c7', { type: 'cp', value: 20 }), facts: [] }, noSearch)).toContain('takes the knight on c6 that attacks the pawn on b4, and Black takes back with bxc6.');
  });

  it('says that another move is just as good when the best move has no clear point', async () => {
    const fen = 'r2qr1k1/p1p2ppp/2pb4/3npb2/8/2PP1N2/PPQN1PPP/R1B1R1K1 b - - 2 11';
    const { pvs: [best], ...rest } = scores('f5g4 h2h3 g4h5', { type: 'cp', value: -91 });
    const text = await writePositionText({ fen, scores: { ...rest, pvs: [best, { moves: ['h7h6', 'd2e4'], score: { type: 'cp', value: -88 } }] }, facts: [] }, noSearch);
    expect(text).toContain('The best move is Bg4, but h6 is just as good.');
  });

  it('names the pawn move that a developing move prepares', async () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 3';
    expect(await writePositionText({ fen, scores: scores('g1e2 g8f6 d2d4 e5d4', { type: 'cp', value: 10 }), facts: [] }, noSearch)).toContain('Nge2, which develops the knight and prepares d4.');
  });

  it('tells how a quiet move wins something', async () => {
    const trap = 'rn3rk1/pppq1ppp/8/2bpp3/4n1bQ/3B3N/PPPP1PPP/RNB1K2R b KQ - 1 10';
    expect(await writePositionText({ fen: trap, scores: scores('c5e7 h4e7 d7e7 d3e4 d5e4', { type: 'cp', value: -889 }), facts: [] }, noSearch)).toContain('The best move is Be7, which traps the queen on h4 and wins it for a knight.');
    const later = '3rr1k1/1p2qpbp/2p5/1pn5/5B2/2P1PN2/PP2RPPP/R1Q3K1 b - - 0 17';
    expect(await writePositionText({ fen: later, scores: scores('c5d3 c1c2 d3f4 e2d2 d8d2 c2d2 f4e6 a2a3', { type: 'cp', value: -449 }), facts: [] }, noSearch)).toContain('The best move is Nd3, which hits the queen on c1 with tempo.');
    const check = '8/pR2R2p/6pk/8/3P4/2PK4/1P6/5q2 w - - 8 50';
    expect(await writePositionText({ fen: check, scores: scores('d3c2 a7a5 e7h7 h6g5 c2b3 f1d1', { type: 'cp', value: 449 }), facts: [] }, noSearch)).toContain('and wins a pawn, because Rxh7+ comes next.');
  });

  it('counts the moves until checkmate', async () => {
    const fen = '6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1';
    expect(await writePositionText({ fen, scores: scores('e1e8', { type: 'mate', value: 1 }), facts: [] }, noSearch)).toBe('White can give checkmate with Re8#.');
  });

  it('has no text without an engine line', async () => {
    expect(await writePositionText({ fen: '8/8/4k3/8/8/4K3/8/8 w - - 0 1', scores: { fen: '', depth: 1, source: 'local', pvs: [] }, facts: [] }, noSearch)).toBeNull();
  });
});

describe('small purposes', () => {
  const doing = (fen: string, uci: string) => smallPurpose(readFen(fen)!, move(uci));

  it('says what a quiet move is for', () => {
    expect(doing('8/8/4k3/8/3PK3/8/8/8 b - - 0 1', 'e6d6')).toBeNull();
    expect(doing('8/8/3k4/8/3P4/4K3/8/8 w - - 0 1', 'e3e4')).toBeNull();
    expect(doing('8/3k4/8/8/3PK3/8/8/8 w - - 0 1', 'e4d5')).toContain('takes the opposition');
    expect(doing('r2q1rk1/ppp2ppp/8/8/8/8/PPPQ1PPP/R4R1K w - - 0 1', 'a2a4')).toBe('gains space on the queenside');
    expect(doing('rn1qkbnr/ppp1pppp/8/3p4/3P2b1/8/PPP1PPPP/RNBQKBNR w KQkq - 0 1', 'a2a3')).toBeNull();
    expect(doing('rnbqkbnr/ppp2ppp/8/3pp3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', 'h2h3')).toBe('takes the square g4 away from the bishop on c8');
  });

  it('says nothing about a piece that can be taken', () => {
    expect(doing('4k3/8/8/3p4/8/8/6B1/4K3 w - - 0 1', 'g2e4')).toBeNull();
  });
});

describe('the natural capture that fails', () => {
  const score = (value: number, moves = '') => ({ fen: '', depth: 12, source: 'local' as const, pvs: [{ moves: moves.split(' ').filter(Boolean), score: { type: 'cp' as const, value } }] });
  // Taking on e5 loses the queen: the knight on f6 no longer blocks the bishop
  const pinned = readFen('rnbqk2r/ppp2ppp/4pn2/6B1/2BPP3/2P5/P4PPP/R2QK1NR b KQkq - 0 7')!;

  it('names the capture and what it loses', async () => {
    const search = async () => score(700, 'g5d8 e8d8 d1h5');
    expect(await findRefutedCapture(pinned, score(80, 'h7h6'), search)).toMatch(/^If Black takes the pawn on e4 with Nxe4, Bxd8 wins the queen/);
  });

  it('keeps silent when the capture is fine, or is the best move', async () => {
    expect(await findRefutedCapture(pinned, score(80, 'h7h6'), async () => score(90, 'g5d8 e8d8'))).toBeNull();
    expect(await findRefutedCapture(pinned, score(80, 'f6e4'), async () => score(700, 'g5d8 e8d8'))).toBeNull();
  });
});
