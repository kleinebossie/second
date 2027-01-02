import { describe, expect, it, vi } from 'vitest';
import { replayGame } from '../src/core/gameReview.js';
import { findThreatReason } from '../src/core/threatReason.js';
import type { EngineEval, EngineScore } from '../src/types.js';

const cp = (value: number): EngineScore => ({ type: 'cp', value });
const scores = (fen: string, line: string, score = cp(0)): EngineEval => ({ fen, source: 'local', pvs: [{ score, moves: line.split(' ') }] });
/** Adds a second choice, `loss` centipawns worse for White than the first. */
const withSecond = (first: EngineEval, move: string, loss: number): EngineEval => ({ ...first, pvs: [...first.pvs, { score: cp(-loss), moves: [move] }] });

/** `answers` are the lines of Stockfish when a side skips its turn, by the first part of the position and the side to move. */
function reasonOf(fen: string | undefined, moves: string, best: string, reply: string, answers: (board: string, turn: string) => [string, EngineScore] | null, second?: [string, number]) {
  const move = replayGame(moves.split(' '), fen)!.at(-1)!;
  const search = vi.fn(async (at: string) => {
    const [board, turn] = at.split(' ');
    const answer = answers(board, turn);
    return answer && scores(at, ...answer);
  });
  const before = scores(move.fenBefore, best);
  return { search, reason: findThreatReason(move, second ? withSecond(before, ...second) : before, scores(move.fenAfter, reply, second ? cp(-200) : cp(0)), search) };
}

describe('findThreatReason', () => {
  // 3... Nf6 4. e5 attacks the knight. After 3... e6 there is no such threat.
  const OPENING = 'e4 c5 Nf3 Nc6 d4 Nf6';
  const QUIET: [string, EngineScore] = ['a2a3 a7a6', cp(0)];

  it('names what the reply threatens', async () => {
    const { reason } = reasonOf(undefined, OPENING, 'c5d4 f3d4 g8f6', 'e4e5 f6e4', (board) => (board.includes('4P3/3P4') || board.includes('P3/3P') ? ['e5f6 e7f6 d4c5 f8c5', cp(300)] : QUIET));
    expect(await reason).toEqual({ kind: 'threat', isMinor: true, text: 'allows an attack on the knight', deed: 'attacks the knight on f6', line: '4. e5, then exf6 exf6 dxc5 Bxc5' });
  });

  it('names no threat that takes too long, but still compares with one', async () => {
    const isMain = (board: string) => board.includes('P3/3P') && !board.includes('2n4p');
    const long = reasonOf(undefined, OPENING, 'c5d4 f3d4 g8f6', 'e4e5 f6e4', (board) => (isMain(board) ? ['h2h3 a7a6 g2g3 b7b6 e5f6 e7f6', cp(300)] : QUIET));
    expect(await long.reason).toBeNull();
    // After 3... h6 4. e5 White wins a knight too, only two moves later
    const both = (other: string) =>
      reasonOf(undefined, OPENING, 'h7h6 e4e5 a7a6', 'e4e5 f6e4', (board) =>
        isMain(board) ? ['e5f6 e7f6 d4c5 f8c5', cp(300)] : board.includes('2n4p') ? [other, cp(300)] : QUIET
      ).reason;
    expect(await both('a2a3 a7a6 d4d5 h6h5 d5c6 b7c6')).toBeNull();
    expect(await both('a2a3 a7a6')).toMatchObject({ kind: 'threat' });
  });

  it('says nothing when the best move allows the same threat, or when Stockfish does not answer', async () => {
    const same = reasonOf(undefined, OPENING, 'g7g6 e4e5 a7a6', 'e4e5 f6e4', (_board, turn) => (turn === 'w' ? ['e5e6 d7e6 f3e5 c6e5', cp(0)] : QUIET));
    expect(await same.reason).toBeNull();
    const silent = reasonOf(undefined, OPENING, 'c5d4 f3d4', 'e4e5 f6e4', () => null);
    expect(await silent.reason).toBeNull();
  });

  it('names a threat that the move misses', async () => {
    // 1. Rd1 attacks the queen, 1. Kf1 does not
    const { reason } = reasonOf('3q2k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', 'Kf1', 'e1e8', 'd8d3 f1g1', (board, turn) =>
      turn === 'w' && board.startsWith('3qR') ? ['e8d8', cp(900)] : ['g2g3 g7g6', cp(0)]
    );
    expect(await reason).toBeNull(); // 1. Re8+ is a check, so Black cannot skip its turn
    const only = (loss: number) =>
      reasonOf('3q2k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', 'Kf1', 'e1d1', 'd8b6 f1g1', (board, turn) => (turn === 'w' && board.endsWith('3R2K1') ? ['d1d8', { type: 'mate', value: 1 }] : ['g2g3 g7g6', cp(0)]), ['g2g3', loss]).reason;
    expect(await only(180)).toEqual({ kind: 'misses', text: 'misses a move that threatens mate', line: '1. Rd1, then Rxd8#' });
    // With another good move, a missed threat is not why this one is bad
    expect(await only(20)).toBeNull();
  });

  it('does not name a capture that is there after the played move too', async () => {
    // The rook on d1 attacks the queen after 1. g3 and after 1. Kf1
    const reason = (rook: string) =>
      reasonOf(`3q2k1/5ppp/8/8/8/8/5PPP/${rook} w - - 0 1`, 'Kf1', rook === '3R2K1' ? 'g2g3' : 'e1d1', 'd8b6 f1g1', (board, turn) => (turn === 'w' && /3R2K1$/.test(board) ? ['d1d8', { type: 'mate', value: 1 }] : ['h2h3 g7g6', cp(0)]), ['h2h4', 180]).reason;
    expect(await reason('4R1K1')).toMatchObject({ text: 'misses a move that threatens mate' });
    expect(await reason('3R2K1')).toBeNull();
  });

  it('does not call a trade a threat', async () => {
    // After 1... Qa4 the queens attack each other. A rook on d1 cannot take back.
    const trade = (white: string) =>
      reasonOf(`q5k1/5ppp/8/8/8/8/${white} w - - 0 1`, 'h3', 'g2g3', 'a8a4 g1h2', (board, turn) => (turn === 'b' && board.includes('q') && board.startsWith('6k1') ? ['a4d1 g1h2', { type: 'cp', value: -900 }] : ['g2g4 g7g6', cp(0)])).reason;
    expect(await trade('5PPP/3Q2K1')).toBeNull();
    expect(await trade('5PPP/3R2K1')).toMatchObject({ text: 'allows an attack on the rook' });
  });

  it('names what falls behind a piece that can leave', async () => {
    // 20. Be3 does not win the rook: it goes to d7, and the pawn on a7 falls
    const from = (reply: string) =>
      reasonOf('3r1k2/pp3pbp/2b1pnp1/7q/2B2B2/P1N4P/1P2QPP1/5RK1 b - - 0 19', 'Rd4', 'h5e2 c4e2 f6d5', reply, (board, turn) => (turn === 'w' && board.includes('2Br4/P1N1B2P') ? ['e3d4 h5e2 c4e2', cp(500)] : ['h2h3 a7a6', cp(0)])).reason;
    expect(await from('f4e3 h5e2 c4e2 d4d7 e3a7 d7d2')).toEqual({
      kind: 'threat',
      isMinor: true,
      text: 'loses a pawn to an attack on the rook',
      deed: 'attacks the rook on d4. When the rook leaves, White wins the pawn on a7 behind it with Bxa7',
      line: '20. Be3 Qxe2 21. Bxe2 Rd7 22. Bxa7',
    });
    expect(await from('f4e3 h5e2 c4e2 a7a6 e3d4')).toMatchObject({ deed: 'attacks the rook on d4' });
  });

  it('does not search in the middle of an exchange', async () => {
    // 1... Rxd1+ is a check, and 1... Nxe4 can be taken back
    const { reason, search } = reasonOf('4k3/8/5n2/8/4P3/3P4/8/4K3 w - - 0 1', 'Kd2', 'e4e5', 'f6e4 d3e4', () => QUIET);
    expect(await reason).toBeNull();
    expect(search.mock.calls.every(([fen]) => !fen.includes('4n3'))).toBe(true);
  });
});
