/** Small changes to true sentences whose wording says too much. Each one takes words away or makes them weaker. */

import type { Chess } from 'chessops/chess';
import { makeSan, parseSan } from 'chessops/san';
import type { Color, Role, Square } from 'chessops/types';
import { balance, capturedRole, isEnPrise, plain } from './claimBoard.js';
import { isRetaken } from './claimMoves.js';
import {
  A_PAWN_RE,
  EMPTY_PRAISE_RE,
  PRAISE_FOR_RE,
  STILL_GOOD_RE,
  AFTER_EXCHANGE_RE,
  BECAUSE_NOTHING_RE,
  BECAUSE_REPLY_RE,
  BECAUSE_TRADE_RE,
  CALLED_BAD_RE,
  CAPTURE_SAN_RE,
  FORCES_TO_RE,
  KEEPS_LEAD_RE,
  KEEPS_UP_RE,
  MUST_PLAY_RE,
  MUST_TAKE_RE,
  NAMED_MOVE_RE,
  SPELLED_CHECK_RE,
  STAYS_UP_RE,
  THIS_EXCHANGE_RE,
} from './claimPatterns.js';
import type { ClaimPosition } from './claimPosition.js';
import { namesMove } from './claimWords.js';

const countMoves = (p: Chess): number => [...p.allDests().values()].reduce((total, dests) => total + dests.size(), 0);

/** The side to move can take on `square`. */
const canTake = (p: Chess, square: Square): boolean => [...p.allDests().values()].some((dests) => dests.has(square));

/** The number of squares where a `role` of the side to move is safe. */
function countSafeSquares(p: Chess, role: Role): number {
  const starts = [...p.board.pieces(p.turn, role)];
  if (starts.length !== 1) return 0;
  return [...p.dests(starts[0])].filter((to) => {
    const next = p.clone();
    next.play({ from: starts[0], to });
    return !isEnPrise(next, to);
  }).length;
}

/** Return the function that rewrites a sentence. `topic` is the engine move that the sentence goes on about. */
export function createRewriter(k: ClaimPosition): (sentence: string, previous: string, topic: string | null) => string {
  const { after, before, best, lineMoves, moveSan, namesakes, played, positions, replyFact, replySan, verdict } = k;

  const givesCheck = (san: string): boolean =>
    positions.some((p) => {
      const m = parseSan(p, san);
      if (!m) return false;
      const next = p.clone();
      next.play(m);
      return next.isCheck();
    });
  /** "Nc6 plus" becomes "Nc6+". */
  const fixCheckSigns = (sentence: string): string =>
    sentence.replace(SPELLED_CHECK_RE, (all, san: string) => (givesCheck(san) ? `${san}+` : all));

  /** "White must play Nf3" becomes "White should play Nf3" when there are other legal moves. */
  const softenMust = (sentence: string): string =>
    sentence.replace(MUST_PLAY_RE, (all, who: string, words: string) => {
      const san = /king/i.test(who) ? words.replace(/^(?=[a-h][1-8]$)/, 'K') : words;
      const side = /white|black/i.exec(who)?.[0].toLowerCase() as Color | undefined;
      const known = [lineMoves, namesakes].map((moves) => moves.get(plain(san))?.from).find((p) => p && (!side || p.turn === side));
      const start = known ?? (side === before.turn ? before : after);
      return (!side || start.turn === side) && countMoves(start) > 1 ? `${who} should` : all;
    });

  /** "Ke7 is a solid choice in this endgame", when every move loses. */
  const softenPraise = (sentence: string, previous: string, topic: string | null): string => {
    if (!k.isLostAnyway || !moveSan) return sentence;
    const isThisMove = /^this /i.test(sentence) && (topic ? topic === plain(moveSan) : !previous);
    const isCastling = moveSan.startsWith('O-O') && /\bcastling\b/i.test(sentence);
    if (!isThisMove && !isCastling && !namesMove(sentence, moveSan)) return sentence;
    if (namesMove(sentence, k.bestSan)) return sentence.replace(STILL_GOOD_RE, 'is not much worse');
    return sentence.replace(PRAISE_FOR_RE, '').replace(EMPTY_PRAISE_RE, 'changes little in a lost position').replace(STILL_GOOD_RE, 'changes little');
  };

  /** "Black must take it with the king" becomes "should take" when Black has other moves. */
  const softenMustTake = (sentence: string): string =>
    sentence.replace(MUST_TAKE_RE, (all, side: string) => {
      const start = [after, before].find((p) => p.turn === side.toLowerCase());
      return start && countMoves(start) > 1 ? `${side} should` : all;
    });

  /** "forces the king to move to c8" becomes "forces the king to move" when it has another square. */
  const softenForce = (sentence: string, topic: string | null): string =>
    sentence.replace(FORCES_TO_RE, (all, lead: string, words: string) => {
      const role = words.toLowerCase() as Role;
      const p = (topic && lineMoves.get(topic)?.to) || after;
      return countSafeSquares(p, role) > 1 ? `${lead}move` : all;
    });

  const isExchange = (topic: string | null): boolean => {
    const topicMove = topic ? lineMoves.get(topic) : undefined;
    if (topic && topicMove && capturedRole(topicMove.from, topicMove.move)) return isRetaken(k, topic, null);
    return [played, best].some(({ all, moves }) =>
      moves.some((move, i) => capturedRole(all[i], move) && isRetaken(k, plain(makeSan(all[i], move)), null))
    );
  };
  /** "This exchange leaves White better" becomes "This leaves White better" after a plain capture. */
  const softenExchange = (sentence: string, topic: string | null): string =>
    THIS_EXCHANGE_RE.test(sentence) && !isExchange(topic) ? sentence.replace(THIS_EXCHANGE_RE, 'This') : sentence;

  /** "b4 is a mistake" becomes "b4 is an inaccuracy" when that is what the panel calls it. */
  const softenVerdict = (sentence: string, topic: string | null): string =>
    sentence.replace(CALLED_BAD_RE, (all, lead: string, san: string | undefined, word: string) => {
      const isPlayed = moveSan !== null && (san ? plain(san) : (topic ?? plain(moveSan))) === plain(moveSan);
      if (!isPlayed) return all;
      if (verdict === 'Inaccuracy') return `${lead}an inaccuracy`;
      return verdict === 'Mistake' && /blunder/i.test(word) ? `${lead}a mistake` : all;
    });

  /**
   * "a5 is an inaccuracy because it lets White play Nf3" says nothing when Nf3 also answers the best move. The
   * reply itself is still worth telling.
   */
  const dropEmptyReason = (sentence: string): string => {
    const nothing = BECAUSE_NOTHING_RE.exec(sentence);
    if (nothing) return `${nothing[1]}.`;
    // "Because it allows White to trade queens", while the harm is the rook that falls after the trade
    const trade = BECAUSE_TRADE_RE.exec(sentence);
    const end = played.quiet.at(-1);
    if (trade && moveSan && end && balance(end, before.turn) < balance(before, before.turn)) return `${trade[1]}.`;
    const [, lead, san, reply, tail] = BECAUSE_REPLY_RE.exec(sentence) ?? [];
    if (!lead || !moveSan || !best.moves[1] || plain(moveSan) === plain(k.bestSan ?? '') || san !== plain(moveSan)) return sentence;
    if (reply !== replySan || plain(makeSan(best.all[1], best.moves[1])) !== reply) return sentence;
    // "Because it allows f5" is a fair reason when f5 hits the piece that just moved
    const [{ to: landed }, answer] = played.moves;
    const next = played.all[2];
    const hitsMoved = answer.to === landed || next.kingAttackers(landed, next.turn === 'white' ? 'black' : 'white', next.board.occupied).has(answer.to);
    if (next.isCheck() || hitsMoved) return sentence;
    // "..., which attacks the bishop" still holds for the reply
    return /^, /.test(tail) ? `${lead}. ${replyFact.replace(/\.$/, '')}${tail}.` : `${lead}. ${replyFact}`;
  };

  /** The played move is a capture that is taken back, or the engine's reply starts a trade. */
  const isTradeAbout = (sentence: string, previous: string, topic: string | null): boolean => {
    const named = [...`${previous} ${sentence}`.matchAll(NAMED_MOVE_RE)].map((m) => m[0]);
    const sans = topic ? [topic, ...named] : named;
    // Without a move in sight nobody knows which exchange it means
    if (sans.length === 0) return true;
    // "Bxc6 is good, but Re1 is better. ... after the exchange": it can still mean the trade that was played
    if (moveSan && capturedRole(before, played.moves[0]) && canTake(after, played.moves[0].to)) return true;
    return sans.some((san) => {
      const known = [lineMoves.get(san), namesakes.get(san)].filter((m) => m !== undefined);
      if (known.length === 0) return true;
      return known.some(({ from, to, move }) => {
        if (capturedRole(from, move)) return canTake(to, move.to);
        // "Qb3 offers a trade": the next move of the line takes
        return [played, best].some(({ all, moves }) => moves.some((m, i) => all[i] === to && capturedRole(to, m) !== undefined));
      });
    });
  };
  /** "equal after this exchange" becomes "equal after this" when nothing was exchanged. */
  const softenAfterExchange = (sentence: string, previous: string, topic: string | null): string =>
    AFTER_EXCHANGE_RE.test(sentence) && !isTradeAbout(sentence, previous, topic) ? sentence.replace(AFTER_EXCHANGE_RE, '$1this') : sentence;

  /** "keeps White ahead in material" becomes "puts White ahead in material" when White was not ahead before. */
  const fixKeeps = (sentence: string): string => {
    const lead = KEEPS_LEAD_RE.exec(sentence);
    const side = (/\b(white|black)\b/i.exec(lead?.[0] ?? '') ?? /\b(white|black)\b/i.exec(sentence))?.[1].toLowerCase() as Color | undefined;
    if (!lead || side !== before.turn || !moveSan || balance(before, side) > 0 || balance(after, side) <= 0) return sentence;
    return sentence
      .replace(KEEPS_UP_RE, (verb: string) => (/ing$/i.test(verb) ? 'putting' : 'puts'))
      .replace(STAYS_UP_RE, 'is now');
  };

  /** "wins a pawn" becomes "wins material" when it wins a piece, or a rook for a knight and a pawn. */
  const fixPawnWins = (sentence: string, topic: string | null): string => {
    const claim = A_PAWN_RE.exec(sentence);
    if (!claim || !moveSan || k.hasMate) return sentence;
    const named = [...new Set([...sentence.slice(0, claim.index).matchAll(NAMED_MOVE_RE)].map((m) => m[0]))];
    const san = named.length === 1 ? named[0] : named.length === 0 ? topic : null;
    const about = san ? lineMoves.get(san) : undefined;
    if (!about || (san && namesakes.has(san))) return sentence;
    const isLoss = /^losing/i.test(claim[1]);
    // "Nf6 avoids losing a pawn": what the played move loses
    if (isLoss && (!/\bavoid\w* $/i.test(sentence.slice(0, claim.index)) || about.from !== before || san === plain(moveSan))) return sentence;
    const line = isLoss ? played : [played, best].find(({ all }) => all.includes(about.to));
    const end = line?.quiet[line.quiet.length - 1];
    if (!line || !end || line.all.indexOf(end) <= line.all.indexOf(isLoss ? before : about.from)) return sentence;
    const side = about.from.turn;
    const start = isLoss ? before : about.from;
    const sign = isLoss ? -1 : 1;
    const pawns = (p: Chess) => p.board.pieces(side, 'pawn').size() - p.board.pawn.diff(p.board[side]).size();
    const won = sign * (balance(end, side) - balance(start, side));
    const isPawn = sign * (pawns(end) - pawns(start)) >= 1 && won <= 2;
    return won >= 1 && !isPawn ? sentence.replace(A_PAWN_RE, '$1 material') : sentence;
  };

  return (sentence, previous, topic) => {
    // "The move d5 allows Bxd5. This exchange ...": the last capture before it
    const capture = [...previous.matchAll(CAPTURE_SAN_RE)].pop()?.[0];
    const exact = fixPawnWins(fixKeeps(softenAfterExchange(dropEmptyReason(sentence), previous, topic)), topic);
    const checked = softenForce(softenMust(softenMustTake(fixCheckSigns(softenVerdict(softenPraise(exact, previous, topic), topic)))), topic);
    if (!capture && THIS_EXCHANGE_RE.test(checked) && !isTradeAbout(checked, previous, topic)) return checked.replace(THIS_EXCHANGE_RE, 'This');
    return softenExchange(checked, topic ?? (capture ? plain(capture) : null));
  };
}
