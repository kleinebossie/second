import { isNormal, type NormalMove } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { describe, expect, it } from 'vitest';
import { damageOf, purposesOf } from '../src/core/movePurpose.js';
import { readFen } from '../src/core/moveReason.js';
import { writeCodeText } from '../src/core/openingSentence.js';
import { buildPromptForInference } from '../src/core/promptBuilder.js';
import type { EngineEval, EngineScore } from '../src/types.js';
import positions from './helpers/codeTexts.json';

type Pvs = { score: EngineScore; moves: string[] }[];
const scores = (fen: string, pvs: unknown): EngineEval => ({ fen, source: 'local', pvs: pvs as Pvs });

/** Positions from real games, with the lines and the searches of Stockfish 19. */
describe('the text from code', () => {
  it.each(positions.map((position) => [position.san, position] as const))('is right for %s', async (san, position) => {
    const { fenBefore, fenAfter, uci, verdict } = position;
    const before = scores(fenBefore, position.before);
    const after = scores(fenAfter, position.after);
    const searches = position.searches as unknown as Record<string, Pvs>;
    const search = async (fen: string) => (searches[fen] ? scores(fen, searches[fen]) : null);
    const prompt = buildPromptForInference({ task: 'explain_move', fen: fenBefore, moveUci: uci, evalBefore: before, evalAfter: after, level: 'club', detail: 'short' });
    const facts = prompt.userMessage.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
    const code = await writeCodeText({ san, verdict, move: { fenBefore, fenAfter, uci }, before, after, facts }, search);
    expect(code ? `${code.opening} ${code.closing}`.trim() : null).toBe(position.text);
  });

  it('says nothing without engine lines', async () => {
    const [{ fenBefore, fenAfter, uci }] = positions;
    const nothing = scores(fenBefore, []);
    for (const verdict of ['Blunder', 'Good']) {
      expect(await writeCodeText({ san: 'Rc5', verdict, move: { fenBefore, fenAfter, uci }, before: nothing, after: nothing, facts: [] }, async () => null)).toBeNull();
    }
  });
});

function read(fen: string, uci: string): [NonNullable<ReturnType<typeof readFen>>, NormalMove] {
  const pos = readFen(fen)!;
  const move = parseUci(uci)!;
  if (!isNormal(move) || !pos.isLegal(move)) throw new Error(`${uci} is not legal`);
  return [pos, move];
}
const purposes = (fen: string, uci: string): string[] => purposesOf(...read(fen, uci)).map(({ text }) => text);
const damage = (fen: string, uci: string): string[] => damageOf(...read(fen, uci)).map(({ text }) => text);

describe('what a move does', () => {
  it.each([
    ['castling', 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4', 'e1g1', 'brings the king to safety'],
    ['a knight in the centre', '6k1/3r3r/8/8/8/8/3N4/4K3 w - - 0 30', 'd2e4', 'brings the knight to the centre'],
    ['a trade of queens', '3qk3/8/8/8/8/8/8/3QK3 w - - 0 30', 'd1d8', 'trades queens'],
    ['an open file', '4k3/pp3ppp/8/8/8/8/PP3PPP/R3K3 w - - 0 25', 'a1d1', 'takes the open d-file'],
    ['a passed pawn', '4k3/8/8/3P4/8/8/8/4K3 w - - 0 40', 'd5d6', 'pushes the passed pawn'],
    ['a blocked passed pawn', '4k3/8/8/3p4/8/2B5/8/4K3 w - - 0 40', 'c3d4', 'blocks the passed pawn on d5'],
    ['a king in the endgame', '4k3/8/8/8/8/8/P7/4K3 w - - 0 40', 'e1d2', 'brings the king towards the centre'],
    ['a pin', '4k3/8/8/4n3/8/8/7R/3K4 w - - 0 30', 'h2e2', 'pins the knight on e5 to the king'],
    ['a stopped capture', '4k3/8/8/3r4/8/3N4/8/3K4 w - - 0 30', 'd1c2', 'protects the knight on d3'],
  ])('finds %s', (_, fen, uci, text) => {
    expect(purposes(fen, uci)).toContain(text);
  });

  it('finds what a move spoils', () => {
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    expect(damage(start, 'g1h3')).toContain('puts the knight on the edge of the board');
    expect(damage('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'e1e2')).toContain('gives up the right to castle');
    expect(damage('r1bq1rk1/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 w - - 0 6', 'g2g4')).toContain('weakens the pawns in front of its own king');
  });
});

describe('purposes that looked true but were not', () => {
  it('tells an attack by the moved piece from an attack that it uncovers', () => {
    expect(purposes('1k1r2nr/p1pnqp2/1p2p2p/2P3p1/8/1P2PQP1/Pb1N1PNP/1R3RK1 b - - 1 16', 'd7e5')).toContain('attacks the queen on f3 and uncovers an attack on the knight on d2');
  });

  it('gives a rook no credit for an open file when it already had one', () => {
    expect(purposes('8/8/7k/5p1p/5NpP/6P1/1r6/5K2 b - - 13 66', 'b2d2').join()).not.toContain('file');
  });

  it('calls no pawn a passed pawn when it falls at once', () => {
    expect(purposes('r2qk2r/1p6/p2p2p1/2p1pP2/2P4P/2NP1Q2/PP5R/2K5 b kq - 0 21', 'g6f5').join()).not.toContain('passed pawn');
  });
});
