/**
 * Reads the game data from chess.com's own game endpoint (`/callback/{live|daily}/game/{id}`).
 * Whether the game has ended is not decided here, but in `lock.ts`.
 */

import { Chess } from 'chessops';
import { parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import type { NormalMove, Role } from 'chessops/types';
import type { ApiGameData } from '../types.js';

/** The side that resigned, from Chess.com's answer about a game. */
function chesscomResignation(game: Record<string, any>): ApiGameData['resignedBy'] {
  if (game.gameEndReason !== 'resigned') return undefined;
  const result = game.pgnHeaders?.Result;
  return result === '1-0' ? 'black' : result === '0-1' ? 'white' : undefined;
}

/** Squares a1 to h8, then promotions: piece and direction packed into one character. */
const TCN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=';
const TCN_PROMOTIONS: Role[] = ['queen', 'knight', 'rook', 'bishop'];

const VARIANT_KEYS: Record<string, string> = {
  chess: 'standard',
  chess960: 'chess960',
  kingofthehill: 'kingOfTheHill',
  threecheck: 'threeCheck',
};

/** Maps a chess.com game type to the variant keys that Lichess uses. */
export function chesscomVariantKey(type: unknown): string | undefined {
  if (typeof type !== 'string' || !type) return undefined;
  return VARIANT_KEYS[type.toLowerCase()] ?? type;
}

/** Other variants have moves that standard rules cannot replay. */
export function canReplayVariant(variant: string | undefined): boolean {
  return variant === 'standard' || variant === 'chess960';
}

function decodeTcnMove(from: number, to: number): NormalMove {
  if (to < 64) return { from, to };
  const direction = ((to - 64) % 3) - 1;
  return {
    from,
    to: from + (from < 16 ? -8 : 8) + direction,
    promotion: TCN_PROMOTIONS[Math.floor((to - 64) / 3)],
  };
}

/** Turns chess.com's two-characters-per-move encoding into SAN, or null when a move does not fit. */
export function tcnToSan(tcn: string, initialFen?: string): string[] | null {
  let pos = Chess.default();
  if (initialFen) {
    const start = parseFen(initialFen).chain((setup) => Chess.fromSetup(setup));
    if (start.isErr) return null;
    pos = start.value;
  }
  if (tcn.length % 2 !== 0) return null;
  const moves: string[] = [];
  for (let i = 0; i < tcn.length; i += 2) {
    const from = TCN.indexOf(tcn[i]);
    const to = TCN.indexOf(tcn[i + 1]);
    if (from < 0 || from > 63 || to < 0) return null;
    const move = decodeTcnMove(from, to);
    if (!pos.isLegal(move)) return null;
    moves.push(makeSanAndPlay(pos, move));
  }
  return moves;
}

const readGames = new WeakMap<object, ApiGameData>();

/** Reads the moves and names of a game that `lock.ts` has already confirmed as finished. */
export function readChesscomGame(game: Record<string, any>): ApiGameData {
  const known = readGames.get(game);
  if (known) return known;

  const headers = game.pgnHeaders ?? {};
  const variant = chesscomVariantKey(game.type);
  const fen = [headers.FEN, game.initialSetup].find((f) => typeof f === 'string' && f.trim())?.trim();
  const standardStart = !fen || fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq');
  const initialFen = standardStart ? undefined : fen;
  const data: ApiGameData = {
    moves:
      canReplayVariant(variant) && typeof game.moveList === 'string' ? (tcnToSan(game.moveList, initialFen) ?? []) : [],
    whitePlayer: typeof headers.White === 'string' ? headers.White : undefined,
    blackPlayer: typeof headers.Black === 'string' ? headers.Black : undefined,
    initialFen,
    variant,
    resignedBy: chesscomResignation(game),
  };
  readGames.set(game, data);
  return data;
}
