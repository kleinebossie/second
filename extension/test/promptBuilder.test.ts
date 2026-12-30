import { describe, it, expect } from 'vitest';
import { classifyMoveVerdict } from '../src/core/analysisInsights.js';
import { buildPromptForInference, classifyVerdict } from '../src/core/promptBuilder.js';
import type { EngineEval, EngineScore } from '../src/types.js';

describe('Extension Prompt Builder & Inference Integration', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const evalBefore: EngineEval = {
    fen,
    pvs: [
      {
        moves: ['c7c5', 'g1f3'],
        score: { type: 'cp', value: 20 },
      },
    ],
  };

  it('formats prompt with pre-closed reasoning tags for direct answer streaming', () => {
    const res = buildPromptForInference({
      fen,
      moveUci: 'c7c5',
      evalBefore,
      level: 'club',
      detail: 'short',
    });

    expect(res.prompt).toContain('<|im_start|>system');
    expect(res.prompt).toContain('You are Second, a chess assistant.');
    expect(res.prompt).toContain('task: explain_move');
    expect(res.prompt).toContain('level: club');
    expect(res.prompt).toContain('detail: short');
    expect(res.prompt).toContain('Move played: c5.');
    expect(res.prompt).toContain('<|im_start|>assistant\n<think>\n\n</think>\n\n');
    expect(res.prompt.endsWith('<|im_start|>assistant\n<think>\n\n</think>\n\n')).toBe(true);
  });

  it('formats explain_position when no move is supplied', () => {
    const res = buildPromptForInference({
      fen,
      evalBefore,
      level: 'club',
      detail: 'short',
    });

    expect(res.prompt).toContain('task: explain_position');
    expect(res.prompt).not.toContain('Move played:');
    expect(res.prompt).toContain("Black's winning chances:");
  });

  it('normalizes checkmate mate-0 scores so checkmate never becomes Blunder or 100% -> 50% in prompts', () => {
    // 1. Two mates-in-1 available (Qa8# and Rb8#) — playing Qa8# with Stockfish mate 0 in evalAfter
    const twoMatesBefore = '6k1/5ppp/8/8/8/8/Q7/1R4K1 w - - 0 1';
    const twoMatesAfter = 'Q5k1/5ppp/8/8/8/8/8/1R4K1 b - - 1 1';
    const resTwoMates = buildPromptForInference({
      fen: twoMatesBefore,
      moveUci: 'a2a8',
      evalBefore: {
        fen: twoMatesBefore,
        pvs: [
          { moves: ['a2a8'], score: { type: 'mate', value: 1 } },
          { moves: ['b1b8'], score: { type: 'mate', value: 1 } },
        ],
      },
      evalAfter: {
        fen: twoMatesAfter,
        pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
      },
      level: 'club',
      detail: 'short',
    });
    expect(resTwoMates.userMessage).toContain('Verdict: Best.');
    expect(resTwoMates.userMessage).not.toContain('Verdict: Blunder.');
    expect(resTwoMates.userMessage).toContain("White's winning chances: 100% → 100%.");

    // 2. Fool's Mate (Black delivers Qh4#) with Stockfish mate 0 in evalAfter
    const foolsBefore = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';
    const foolsAfter = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    const resFools = buildPromptForInference({
      fen: foolsBefore,
      moveUci: 'd8h4',
      evalBefore: {
        fen: foolsBefore,
        pvs: [{ moves: ['d8h4'], score: { type: 'mate', value: -1 } }],
      },
      evalAfter: {
        fen: foolsAfter,
        pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
      },
      level: 'club',
      detail: 'short',
    });
    expect(resFools.userMessage).not.toContain('Verdict: Blunder.');
    expect(resFools.userMessage).toContain("Black's winning chances: 100% → 100%.");

    // 3. explain_position on a checkmated FEN (White is checkmated -> 0% winning chances, not 50%)
    const resCheckmatedPos = buildPromptForInference({
      task: 'explain_position',
      fen: foolsAfter,
      evalBefore: {
        fen: foolsAfter,
        pvs: [{ moves: [], score: { type: 'mate', value: 0 } }],
      },
      level: 'club',
      detail: 'short',
    });
    expect(resCheckmatedPos.userMessage).toContain("White's winning chances: 0%.");
  });

  const FOOLS = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';

  it('names the verdict of the panel for a missed mate that still wins', () => {
    const evalBefore: EngineEval = { fen: FOOLS, pvs: [{ score: { type: 'mate', value: -1 }, moves: ['d8h4'] }] };
    const evalAfter: EngineEval = { fen: '', pvs: [{ score: { type: 'cp', value: -900 }, moves: ['e2e4'] }] };
    const { verdict } = classifyMoveVerdict(evalBefore, evalAfter, 'black', 'b8c6');
    expect(verdict).toBe('Inaccuracy');
    const { userMessage } = buildPromptForInference({ fen: FOOLS, moveUci: 'b8c6', evalBefore, evalAfter, verdict: 'Inaccuracy' });
    expect(userMessage.match(/^Verdict: .*$/gm)).toEqual(['Verdict: Inaccuracy.']);
  });

  it('gives the same verdict as the shared core in every other case', () => {
    const scores: EngineScore[] = [
      ...[-1200, -800, -300, -120, -40, 0, 15, 60, 130, 400, 750, 1100].map((value) => ({ type: 'cp' as const, value })),
      ...[-9, -2, 5, 12].map((value) => ({ type: 'mate' as const, value })),
    ];
    for (const best of scores)
      for (const second of [null, ...scores])
        for (const after of scores)
          for (const played of ['d8h4', 'b8c6']) {
            const evalBefore: EngineEval = {
              fen: FOOLS,
              pvs: [{ score: best, moves: ['d8h4'] }, ...(second ? [{ score: second, moves: ['b8c6'] }] : [])],
            };
            const evalAfter: EngineEval = { fen: '', pvs: [{ score: after, moves: ['e2e4'] }] };
            const inPanel = classifyMoveVerdict(evalBefore, evalAfter, 'black', played).verdict;
            const isMissedMate = played !== 'd8h4' && best.type === 'mate' && best.value < 0 && best.value >= -3 && after.type === 'cp';
            if (!isMissedMate) expect(inPanel, JSON.stringify([best, second, after, played])).toBe(classifyVerdict(evalBefore, evalAfter, played));
          }
  });
});
