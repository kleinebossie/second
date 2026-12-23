import { describe, expect, it } from 'vitest';
import { chesscomVariantKey, readChesscomGame, tcnToSan } from '../src/api/chesscomApi.js';

/** A real finished game as the endpoint returned it, with the player names removed. */
const FINISHED_GAME = {
  id: 190092509566,
  initialSetup: '',
  isFinished: true,
  moveList:
    'mCYIbs5Qgv2UlBIBvB92cu!TBQXQCKT!nD!VuI8!en98sC7YpF2KDKYKdBVEneKDfmZJCnDBIBEnBn0Kac6L',
  gameEndReason: 'abandoned',
  type: 'chess',
  pgnHeaders: {
    White: 'WhitePlayer',
    Black: 'BlackPlayer',
    Result: '0-1',
    SetUp: '1',
    FEN: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  },
};

const SAN =
  'e4 c5 Nc3 Nc6 Nf3 g6 d4 cxd4 Nxd4 Bg7 Be3 Nf6 Nxc6 bxc6 e5 Ng8 f4 Nh6 Bc5 O-O Kf2 Re8 Ne4 Qc7 h4 Bxe5 fxe5 Qxe5 Qd4 Ng4+ Ke1 Qf4 Be2 d5 Nf2 Qxd4 Bxd4 Nxf2 Bxf2 e5 Rc1 Bf5';

describe('chess.com game endpoint', () => {
  it('reads a real finished game into the same moves that the page shows', () => {
    expect(readChesscomGame(FINISHED_GAME)).toEqual({
      moves: SAN.split(' '),
      whitePlayer: 'WhitePlayer',
      blackPlayer: 'BlackPlayer',
      initialFen: undefined,
      variant: 'standard',
    });
  });

  it('decodes castling for both sides and every promotion direction', () => {
    // chess.com writes castling both ways: to the king's target square, or onto its own rook
    const castle = '4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1';
    for (const tcn of ['eg', 'eh']) expect(tcnToSan(tcn, castle)).toEqual(['O-O']);
    for (const tcn of ['ec', 'ea']) expect(tcnToSan(tcn, castle)).toEqual(['O-O-O']);
    const white = '1n1n4/2P5/8/8/8/8/8/K6k w - - 0 1';
    expect(tcnToSan('Y{', white)).toEqual(['cxb8=Q']);
    expect(tcnToSan('Y~', white)).toEqual(['c8=Q']);
    expect(tcnToSan('Y}', white)).toEqual(['cxd8=Q']);
    expect(tcnToSan('Y^', white)).toEqual(['c8=N']);
    expect(tcnToSan('k#', 'k6K/8/8/8/8/8/2p5/8 b - - 0 1')).toEqual(['c1=B']);
  });

  it('decodes Chess960 castling, where the king can stand next to its rook', () => {
    const start = '4k3/8/8/8/8/8/8/R4KR1 w GA - 0 1';
    expect(tcnToSan('fg', start)).toEqual(['O-O']);
    expect(tcnToSan('fa', start)).toEqual(['O-O-O']);
    const game = { type: 'chess960', moveList: 'fg', pgnHeaders: { FEN: start } };
    expect(readChesscomGame(game)).toMatchObject({ variant: 'chess960', initialFen: start, moves: ['O-O'] });
  });

  it('gives no moves instead of wrong moves when the list does not fit the position', () => {
    expect(tcnToSan('mCm')).toBeNull();
    expect(tcnToSan('mCmC')).toBeNull();
    expect(tcnToSan('mC', 'not a fen')).toBeNull();
    expect(readChesscomGame({ ...FINISHED_GAME, moveList: 'zzzz' }).moves).toEqual([]);
  });

  it('keeps a custom start position and maps variant names', () => {
    const fen = '4k3/8/8/8/8/8/4P3/4K2R w K - 0 1';
    const custom = { ...FINISHED_GAME, moveList: '', pgnHeaders: { Result: '1-0', FEN: fen } };
    expect(readChesscomGame(custom).initialFen).toBe(fen);
    expect(chesscomVariantKey('kingofthehill')).toBe('kingOfTheHill');
    expect(chesscomVariantKey('bughouse')).toBe('bughouse');
    expect(chesscomVariantKey(undefined)).toBeUndefined();
  });
});
