import { describe, expect, it } from 'vitest';
import { purposesOf } from '../src/core/movePurpose.js';
import { readFen } from '../src/core/moveReason.js';
import { readMove } from '../src/core/purposeReason.js';

const purposeOf = (fen: string, uci: string): string | undefined => {
  const pos = readFen(fen)!;
  return purposesOf(pos, readMove(pos, uci)!)[0]?.text;
};

describe('a threat of checkmate', () => {
  it('comes before every other purpose', () => {
    expect(purposeOf('6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1', 'd1d7') ?? '').not.toContain('checkmate');
    expect(purposeOf('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3', 'd1h5')).toBe('threatens checkmate with Qxf7#');
  });

  it('is no news when the mate was there before', () => {
    expect(purposeOf('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 2 3', 'b1c3')).not.toContain('checkmate');
  });
});
