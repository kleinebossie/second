import { describe, expect, it } from 'vitest';
import { followUp, nextCheck } from '../src/core/followUp.js';
import { readFen } from '../src/core/moveReason.js';

/** Positions from real games, with the line of Stockfish 19 from there. */
describe('what a move prepares', () => {
  it.each([
    ['the room for the rook', 'r1b3k1/6b1/2pq1rp1/p2p1pN1/1p1P1P2/2P4Q/PP2NPP1/R4K1R w - - 0 22', 'h3h7 g8f8 h1h3', 'prepares Rh3'],
    ['a check after the king has left', '8/7p/3r4/p6p/1pkp3P/6P1/P1BR2K1/8 w - - 8 48', 'c2b3 c4c5 d2c2', 'prepares Rc2+'],
    ['a move that comes a little later', 'r1b3k1/6b1/2pq1rp1/p2p1pN1/1p1P1P2/2P4Q/PP2NPP1/R4K1R w - - 0 22', 'h3h7 g8f8 a1e1 c8a6 h1h3', 'prepares Rh3'],
    ['the only square for the king', 'r1b3k1/6b1/2pq1rp1/p2p1pN1/1p1P1P2/2P4Q/PP2NPP1/R4K1R w - - 0 22', 'h3h7 g8f8 g5f3', 'forces the king to f8'],
    ['nothing when the king only steps aside', '8/8/4kp1p/1pB5/1Pn2PPP/5K2/8/8 w - - 1 48', 'f4f5 e6d5 g4g5', null],
    ['nothing without a next move', '6k1/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1a2', null],
  ])('names %s', (_, fen, line, text) => {
    expect(followUp(readFen(fen)!, line.split(' '))).toBe(text);
  });

  it('sees the pawn that the king has to leave', () => {
    expect(followUp(readFen('8/8/3p4/4k3/8/8/3R4/R5K1 w - - 0 1')!, ['a1e1', 'e5f4', 'd2d6'])).toBe('drives the king away from the pawn on d6');
  });

  it('names the check that comes next, but not when the piece falls there', () => {
    const fen = '6k1/3n1p1p/4p3/8/3B4/2PbKP2/2r3PP/2R5 w - - 0 29';
    expect(nextCheck(readFen(fen)!, ['c1a1', 'd3b5', 'a1a8'])).toBe(' and prepares Ra8+');
    expect(nextCheck(readFen('1r4k1/3n1p1p/4p3/8/3B4/2PbKP2/2r3PP/2R5 w - - 0 29')!, ['c1a1', 'd3b5', 'a1a8'])).toBe('');
  });
});
