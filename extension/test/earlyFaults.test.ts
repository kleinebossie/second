import { describe, expect, it } from 'vitest';
import type { Chess } from 'chessops/chess';
import { findFaults, type Look, takesWing } from '../src/core/earlyFaults.js';
import { readFen } from '../src/core/moveReason.js';
import { readMove } from '../src/core/purposeReason.js';

const always = async (): Promise<boolean> => true;
const lookWith = (isGood: (pos: Chess) => Promise<boolean>, answers: string): Look => async (pos) => ({ moves: answers ? answers.split(' ') : [], isGood: await isGood(pos) });

async function faultsOf(fen: string, played: string, bestLine: string, replyLine: string, isGood: (pos: Chess) => Promise<boolean> = always, answers = ''): Promise<string[]> {
  const start = readFen(fen)!;
  const next = start.clone();
  next.play(readMove(start, played)!);
  const lines = { start, played: readMove(start, played)!, best: readMove(start, bestLine.split(' ')[0])!, bestLine: bestLine.split(' '), next, replyLine: replyLine.split(' ') };
  return (await findFaults(lines, lookWith(isGood, answers))).map(({ text }) => text);
}

describe('a piece in front of its own pawn', () => {
  const fen = 'r1bqk2r/ppp2ppp/1bn2n2/3p4/1P1P1B2/P1N1P3/5PPP/R2QKBNR w KQkq - 1 9';
  const best = 'f4g5 c6e7 f1d3 d8d6';

  it('tells which pawn cannot move on when it is attacked', async () => {
    expect(await faultsOf(fen, 'c3b5', best, 'a7a5 f1d3 a5b4 g1f3')).toEqual(['blocks the pawn on b4, so White cannot answer a5 with b5']);
  });

  it('looks one move further when the first attack is not the reason', async () => {
    const isNoQueen = async (pos: Chess): Promise<boolean> => pos.board.getRole(52) !== 'queen';
    expect(await faultsOf(fen, 'c3b5', best, 'd8e7 g1e2 a7a5 e2c3 a5b4 a3b4', isNoQueen)).toEqual(['blocks the pawn on b4, so White cannot answer a5 with b5']);
  });

  it('says nothing when the push is no good, when the pawn stays, or when it can take the piece', async () => {
    expect(await faultsOf(fen, 'c3b5', best, 'a7a5 f1d3 a5b4 g1f3', async () => false)).toEqual([]);
    expect(await faultsOf(fen, 'c3b5', best, 'a7a5 f1d3 e8g8 g1f3')).toEqual([]);
    expect(await faultsOf('r1k1r3/2p2p2/p7/1qBRPb2/5P1p/1P2Q1pP/P5P1/3R2K1 b - - 0 29', 'b5c6', 'f5e6 d5d6', 'c5d6 a8b8 d6c7')).toEqual([]);
  });
});

describe('a piece in front of the queen', () => {
  const fen = 'rnbqkbnr/ppp3pp/3p4/4p3/4Pp2/2NP3N/PPP2PPP/R1BQKB1R w KQkq - 0 5';
  const reply = 'c8h3 g2h3 b8c6 c3d5';

  it('tells which answer the better move keeps', async () => {
    expect(await faultsOf(fen, 'f1e2', 'd3d4 g8f6', reply, always, 'd1h5 g7g6 h5h3')).toEqual(['blocks the queen on d1, so White cannot answer Bxh3 with Qh5+, which would win the bishop back']);
  });

  it('says nothing when the answer wins nothing back, or when it still works', async () => {
    expect(await faultsOf(fen, 'f1e2', 'd3d4 g8f6', reply, always, 'd1h5 g7g6 h5e2')).toEqual([]);
    expect(await faultsOf(fen, 'f1e2', 'd3d4 g8f6', reply, async () => false, 'd1h5 g7g6 h5h3')).toEqual([]);
    expect(await faultsOf(fen, 'a2a3', 'd3d4 g8f6', reply, always, 'd1h5 g7g6 h5h3')).toEqual([]);
  });
});

describe('pawns in the centre', () => {
  const pirc = 'rnbqk2r/ppp1ppbp/3p1np1/8/3PP3/2N2P2/PPP3PP/R1BQKBNR w KQkq - 2 5';
  const benoni = 'r1bq1rk1/pp1nppbp/3p1np1/2p5/3P4/2P2NP1/PP2PPBP/RNBQR1K1 w - - 0 8';

  it('a pawn that goes too early can be attacked', async () => {
    const line = 'e8g8 c1e3 c7c6 d1d2 b7b5 a2a3 c6d5 e4d5 a7a6';
    expect(await faultsOf(pirc, 'd4d5', 'c1e3 c7c6 a2a4', line)).toEqual(['moves the centre pawn too early, and Black can attack it with c6']);
    // Nothing attacks it here
    expect(await faultsOf(pirc, 'd4d5', 'c1e3 c7c6 a2a4', 'e8g8 c1e3 b8d7 d1d2')).toEqual([]);
  });

  it('a trade can help the knight that takes back', async () => {
    expect(await faultsOf(benoni, 'd4c5', 'e2e4 e7e5', 'd7c5 c1e3 d8c7')).toEqual(['trades the centre pawn on d4 and helps the black knight to a good square with Nxc5']);
    expect(await faultsOf(benoni, 'd4c5', 'e2e4 e7e5', 'd6c5 c1e3 d8c7')).toEqual([]);
  });
});

describe('the king first', () => {
  const fen = 'rnbqk2r/ppp1ppbp/3p1np1/8/3PP3/2N2N2/PPP2PPP/R1BQKB1R w KQkq - 2 5';

  it('an open centre helps the side that can castle first', async () => {
    expect(await faultsOf(fen, 'e4e5', 'c1e3 e8g8 d1d2', 'd6e5 f3e5 e8g8 f1e2 c7c5')).toEqual(['opens the centre before White has castled']);
    expect(await faultsOf(fen.replace('rnbqk2r', 'rnbq1rk1').replace('KQkq', 'KQ'), 'e4e5', 'c1e3 b8c6 d1d2', 'd6e5 f3e5 c7c5 f1e2')).toEqual(['opens the centre before White has castled']);
  });

  it('but not when nothing is traded, when queens leave the board, or when both can castle', async () => {
    expect(await faultsOf(fen, 'e4e5', 'c1e3 e8g8 d1d2', 'f6d7 f1c4 e8g8')).toEqual([]);
    expect(await faultsOf(fen, 'e4e5', 'c1e3 e8g8 d1d2', 'd6e5 d4e5 d8d1 e1d1 f6g4')).toEqual([]);
    expect(await faultsOf('rnbqk2r/ppp1ppbp/3p1np1/8/3PP3/2N2N2/PPP1BPPP/R1BQK2R w KQkq - 2 5', 'e4e5', 'c1e3 e8g8 d1d2', 'd6e5 f3e5 e8g8 a2a3')).toEqual([]);
  });

  it('castles before it pushes the pawns at the other king', async () => {
    const storm = 'r1bq1rk1/1p3ppp/p3pn2/2npN3/5P2/P1NB4/1PP2PPP/R2QK2R w KQ - 0 11';
    expect(await faultsOf(storm, 'g2g4', 'e1g1 d8c7 f1e1', 'd5d4 c3e2 f6d7')).toEqual(['pushes a pawn towards the black king before its own king has castled']);
    expect(await faultsOf(storm, 'g2g4', 'c3e2 f6d7 e5f3', 'd5d4 c3e2 f6d7')).toEqual([]);
    expect(await faultsOf(storm, 'b2b4', 'e1g1 d8c7 f1e1', 'c5d3 d1d3 d8c7')).toEqual([]);
  });
});

describe('takesWing', () => {
  const fen = 'r3k2r/ppp1q1p1/2nppn1p/2b1p3/4P2B/2NP1N2/PPPQ1PPP/R4RK1 b kq - 3 10';

  it('adds the space on the wing where the own king does not go', () => {
    const start = readFen(fen)!;
    const say = (line: string): string => takesWing(start, readMove(start, 'g7g5')!, line.split(' '), 31);
    expect(say('g7g5 h4g3 a7a6 c3d1 e8c8')).toBe(' and takes space on the kingside');
    expect(say('g7g5 h4g3 e8g8 c3d1')).toBe('');
    expect(say('g7g5 f3g5 h6g5 h4g5')).toBe('');
  });
});
