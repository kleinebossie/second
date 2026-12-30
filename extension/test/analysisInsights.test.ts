import { describe, it, expect } from 'vitest';
import {
  evalToWhiteWinChance,
  formatEngineScore,
  classifyMoveVerdict,
  formatMultiPvLines,
  formatShortLine,
  resolveSanToSquares,
  deriveEvalAfterSafe,
  extractQuickTags,
} from '../src/core/analysisInsights.js';
import type { EngineEval } from '../src/types.js';

describe('analysisInsights — fast chess intelligence helper', () => {
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  // Fool's mate: Black just delivered 2...Qh4# (White to move, White is checkmated)
  const FOOLS_MATE_BEFORE = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';
  const FOOLS_MATE_AFTER = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  // White has two mates-in-1: Qg7# and Qe8# (classic checkmate-as-blunder edge case!)
  const TWO_MATES_BEFORE = '6k1/5ppp/8/8/8/8/4Q3/6K1 w - - 0 1';
  const TWO_MATES_AFTER = '4Q1k1/5ppp/8/8/8/8/8/6K1 b - - 1 1';

  it('computes White win chances accurately including checkmate (score mate 0) and stalemate', () => {
    expect(evalToWhiteWinChance({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: 0 } }] })).toBeCloseTo(50, 1);
    expect(evalToWhiteWinChance({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: 200 } }] })).toBeGreaterThan(65);
    expect(evalToWhiteWinChance({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'mate', value: 3 } }] })).toBe(100);
    expect(evalToWhiteWinChance({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'mate', value: -2 } }] })).toBe(0);

    // White is checkmated -> White win chance MUST be 0 (not 50!)
    expect(
      evalToWhiteWinChance(
        { fen: FOOLS_MATE_AFTER, pvs: [{ moves: [], score: { type: 'mate', value: 0 } }] },
        FOOLS_MATE_AFTER
      )
    ).toBe(0);

    // Black is checkmated -> White win chance MUST be 100 (not 50!)
    expect(
      evalToWhiteWinChance(
        { fen: TWO_MATES_AFTER, pvs: [{ moves: [], score: { type: 'mate', value: 0 } }] },
        TWO_MATES_AFTER
      )
    ).toBe(100);

    // Stalemate -> 50%
    const stalemateFen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
    expect(evalToWhiteWinChance({ fen: stalemateFen, pvs: [] }, stalemateFen)).toBe(50);
  });

  it('formats engine scores cleanly (+1.4, -0.8, +M3, -M2, #, 0.0)', () => {
    expect(formatEngineScore({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: 142 } }] })).toBe('+1.4');
    expect(formatEngineScore({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: -84 } }] })).toBe('-0.8');
    expect(formatEngineScore({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'cp', value: 3 } }] })).toBe('0.0');
    expect(formatEngineScore({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'mate', value: 3 } }] })).toBe('+M3');
    expect(formatEngineScore({ fen: START_FEN, pvs: [{ moves: ['e2e4'], score: { type: 'mate', value: -2 } }] })).toBe('-M2');
    expect(formatEngineScore({ fen: TWO_MATES_AFTER, pvs: [{ moves: [], score: { type: 'mate', value: 0 } }] }, TWO_MATES_AFTER)).toBe('#');
  });

  it('never classifies delivering checkmate as a Blunder even with multiple mates-in-1 and Stockfish mate 0', () => {
    const evalBefore: EngineEval = {
      fen: TWO_MATES_BEFORE,
      pvs: [
        { moves: ['e2e8'], score: { type: 'mate', value: 1 } },
        { moves: ['e2e7'], score: { type: 'cp', value: 500 } },
      ],
    };
    const evalAfter: EngineEval = {
      fen: TWO_MATES_AFTER,
      pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
    };

    const res = classifyMoveVerdict(evalBefore, evalAfter, 'white', 'e2e8', TWO_MATES_AFTER);
    expect(res.verdict).toBe('Checkmate');
    expect(res.tone).toBe('best');
    expect(res.winChanceAfter).toBe(100);
    expect(res.cpLossEstimate).toBe(0);
    expect(res.scoreAfterText).toBe('#');

    // Black delivering Fool's Mate
    const blackMate = classifyMoveVerdict(
      { fen: FOOLS_MATE_BEFORE, pvs: [{ moves: ['d8h4'], score: { type: 'mate', value: -1 } }] },
      { fen: FOOLS_MATE_AFTER, pvs: [{ moves: [], score: { type: 'mate', value: 0 } }] },
      'black',
      'd8h4',
      FOOLS_MATE_AFTER
    );
    expect(blackMate.verdict).toBe('Checkmate');
    expect(blackMate.tone).toBe('best');
    expect(blackMate.winChanceAfter).toBe(100);
  });

  it('classifies Only move, Best, Good, Inaccuracy, Mistake, and Blunder accurately', () => {
    const baseBefore: EngineEval = {
      fen: START_FEN,
      pvs: [
        { moves: ['e2e4', 'e7e5'], score: { type: 'cp', value: 40 } },
        { moves: ['d2d4', 'd7d5'], score: { type: 'cp', value: 30 } },
      ],
    };

    expect(
      classifyMoveVerdict(
        baseBefore,
        { fen: START_FEN, pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: 40 } }] },
        'white',
        'e2e4'
      )
    ).toMatchObject({ verdict: 'Best', tone: 'best' });

    expect(
      classifyMoveVerdict(
        baseBefore,
        { fen: START_FEN, pvs: [{ moves: ['d7d5'], score: { type: 'cp', value: 25 } }] },
        'white',
        'd2d4'
      )
    ).toMatchObject({ verdict: 'Good', tone: 'good' });

    expect(
      classifyMoveVerdict(
        baseBefore,
        { fen: START_FEN, pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: -40 } }] },
        'white',
        'a2a3'
      )
    ).toMatchObject({ verdict: 'Inaccuracy', tone: 'inaccuracy' });

    expect(
      classifyMoveVerdict(
        baseBefore,
        { fen: START_FEN, pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: -110 } }] },
        'white',
        'f2f3'
      )
    ).toMatchObject({ verdict: 'Mistake', tone: 'mistake' });

    expect(
      classifyMoveVerdict(
        baseBefore,
        { fen: START_FEN, pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: -350 } }] },
        'white',
        'g2g4'
      )
    ).toMatchObject({ verdict: 'Blunder', tone: 'blunder' });

    // Only move (PV2 drops > 15% win chance)
    const onlyMoveBefore: EngineEval = {
      fen: START_FEN,
      pvs: [
        { moves: ['e2e4'], score: { type: 'cp', value: 200 } },
        { moves: ['d2d4'], score: { type: 'cp', value: -150 } },
      ],
    };
    expect(
      classifyMoveVerdict(
        onlyMoveBefore,
        { fen: START_FEN, pvs: [{ moves: ['e7e5'], score: { type: 'cp', value: 200 } }] },
        'white',
        'e2e4'
      )
    ).toMatchObject({ verdict: 'Only move', tone: 'best' });
  });

  it('converts Multi-PV UCI lines into SAN, from/to squares, and step-by-step FENs including castling', () => {
    const castleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const evalObj: EngineEval = {
      fen: castleFen,
      pvs: [
        { moves: ['e1h1', 'd7d6', 'c2c3'], score: { type: 'cp', value: 35 } },
        { moves: ['c2c3', 'e8g8'], score: { type: 'cp', value: 22 } },
      ],
    };

    const lines = formatMultiPvLines(castleFen, evalObj, 4);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      rank: 1,
      firstSan: 'O-O',
      firstUci: 'e1g1',
      from: 'e1',
      to: 'g1',
      scoreText: '+0.3',
      pvSans: ['O-O', 'd6', 'c3'],
    });
    expect(lines[0].pvSteps).toHaveLength(3);
    expect(lines[0].pvSteps[0].fenAfter).toContain('RNBQ1RK1');
    expect(lines[1].firstSan).toBe('c3');
    expect(lines[1].pvSteps[1]).toMatchObject({ san: 'O-O', from: 'e8', to: 'g8' });
  });

  it('keeps Chess960 castling apart from the king move to the same square', () => {
    const fen = 'r4k1r/ppp2ppp/8/8/8/8/PPP2PPP/5K1R w Hh - 0 1';
    const evalObj: EngineEval = { fen, pvs: [{ moves: ['f1h1', 'a8d8'], score: { type: 'cp', value: 20 } }] };
    expect(formatMultiPvLines(fen, evalObj, 1)[0]).toMatchObject({ firstSan: 'O-O', firstUci: 'f1h1', from: 'f1', to: 'g1' });
  });

  it('reads a FEN that names the castling rook by its file', () => {
    const fen = 'r3k2r/pppp1ppp/8/8/8/8/PPPP1PPP/R3K2R w HAha - 0 1';
    const evalObj: EngineEval = {
      fen,
      pvs: [{ moves: ['e1h1', 'e8g8'], score: { type: 'cp', value: 20 } }, { moves: ['a2a3'], score: { type: 'cp', value: 0 } }],
    };
    expect(classifyMoveVerdict(evalObj, evalObj, 'white', 'e1g1').verdict).toBe('Best');
  });

  it('resolves SAN moves (including castling, captures, promotions, NAGs) to exact board squares', () => {
    const nf3 = resolveSanToSquares(START_FEN, 'Nf3!');
    expect(nf3).toMatchObject({ from: 'g1', to: 'f3', uci: 'g1f3', san: 'Nf3' });
    expect(nf3?.fenAfter).toContain('5N2');

    const castleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    expect(resolveSanToSquares(castleFen, '0-0')).toMatchObject({
      from: 'e1',
      to: 'g1',
      uci: 'e1g1',
      san: 'O-O',
    });

    const promoFen = '6k1/4P3/8/8/8/8/8/6K1 w - - 0 1';
    expect(resolveSanToSquares(promoFen, 'e8=Q+')).toMatchObject({
      from: 'e7',
      to: 'e8',
      uci: 'e7e8q',
      san: 'e8=Q+',
    });

    expect(resolveSanToSquares(START_FEN, 'Qh5')).toBeNull();
  });

  it('deriveEvalAfterSafe decrements forced mate counts, handles checkmate immediately, and preserves source/depth', () => {
    // Mate-in-1 -> mate 0 with empty moves
    const derivedMate1 = deriveEvalAfterSafe(
      TWO_MATES_BEFORE,
      'e2e8',
      {
        fen: TWO_MATES_BEFORE,
        depth: 22,
        source: 'local',
        pvs: [{ moves: ['e2e8'], score: { type: 'mate', value: 1 } }],
      },
      TWO_MATES_AFTER
    );
    expect(derivedMate1).toEqual({
      fen: TWO_MATES_AFTER,
      depth: 22,
      source: 'local',
      pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
    });

    // Mate-in-2 -> mate-in-1
    const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const derivedMate2 = deriveEvalAfterSafe(
      START_FEN,
      'e2e4',
      {
        fen: START_FEN,
        depth: 30,
        source: 'cloud',
        pvs: [{ moves: ['e2e4', 'e7e5', 'd1h5', 'b8c6'], score: { type: 'mate', value: 2 } }],
      },
      afterE4
    );
    expect(derivedMate2).toEqual({
      fen: afterE4,
      depth: 29,
      source: 'cloud',
      pvs: [{ moves: ['e7e5', 'd1h5', 'b8c6'], score: { type: 'mate', value: 1 } }],
    });
  });

  it('extracts instant quick tags (Checkmate, Check, Capture, Castle, Promotion, Opening)', () => {
    expect(extractQuickTags(FOOLS_MATE_BEFORE, FOOLS_MATE_AFTER, 'Qh4#')).toContain('Checkmate');

    const sicilianAfter = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    expect(extractQuickTags(afterE4, sicilianAfter, 'c5')).toContain('Sicilian Defense');

    const promoBefore = '5r2/4P1k1/8/8/8/8/8/6K1 w - - 0 1';
    const promoAfter = '5Q2/6k1/8/8/8/8/8/6K1 b - - 0 1';
    const promoTags = extractQuickTags(promoBefore, promoAfter, 'exf8=Q+');
    expect(promoTags).toEqual(expect.arrayContaining(['Check', 'Promotion', 'Capture']));

    const castleBefore = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const castleAfter = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 4';
    expect(extractQuickTags(castleBefore, castleAfter, 'O-O')).toContain('Castle');
  });

  it('grades moves that allow a forced mate by the score before the move', () => {
    for (const [fen, best, played, sign] of [
      ["4k3/8/8/8/8/8/8/R3K2R w - - 0 1", "e1e2", "e1d1", 1],
      ["r3k2r/8/8/8/8/8/8/4K3 b - - 0 1", "e8e7", "e8d8", -1],
    ] as const) {
      const after: EngineEval = { fen, pvs: [{ score: { type: "mate", value: -2 * sign }, moves: [] }] };
      for (const [ownCp, expected] of [[-300, "Blunder"], [-914, "Mistake"], [-1400, "Inaccuracy"]] as const) {
        const before: EngineEval = { fen, pvs: [{ score: { type: "cp", value: ownCp * sign }, moves: [best] }] };
        expect(classifyMoveVerdict(before, after, sign === 1 ? 'white' : 'black', played).verdict).toBe(expected);
      }
      const already: EngineEval = { fen, pvs: [{ score: { type: "mate", value: -4 * sign }, moves: [best] }] };
      expect(classifyMoveVerdict(already, after, sign === 1 ? 'white' : 'black', played).verdict).toBe("Good");
    }
  });
});

describe('formatShortLine', () => {
  it('does not stop in the middle of a trade', () => {
    // 16... Qxd2+ 17. Rxd2 Nxd5 18. exd5: without the last move White seems to lose a knight
    const fen = 'r1r3kb/pp1bpp1p/3p1npB/q2Nn3/4P1P1/1B3P2/PPPQ4/2KR3R b - - 4 16';
    const line = (moves: string) => formatShortLine(fen, { fen, pvs: [{ score: { type: 'cp', value: 0 }, moves: moves.split(' ') }] }, 3)?.pvSans.length;
    expect(line('a5d2 d1d2 f6d5 e4d5 b7b5')).toBe(4);
    expect(line('a5d2 d1d2 b7b5 a2a3 a7a5')).toBe(3);
    expect(formatShortLine(fen, null, 3)).toBeUndefined();
  });
});
