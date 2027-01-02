/** Checks that the text of the language model says the same as the notes. One problem is enough to show the text from code instead. */

import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { bare, escapeRe, findFalseLink, findFiller, findLostThread, findMixedSides, findNoSide, NOT_A_SQUARE, type Owners, SAN, type Side } from './coachFlow.js';
import { findUnknownWords } from './coachWords.js';
import { type CoachInput, formatNotes, notesOf, sentencesOf } from './coachNotes.js';
import { findNextSlips, findShortSlips } from './coachSlips.js';
import { withTurn } from './movePurpose.js';
import type { Walk } from './walkthrough.js';
import { readFen } from './moveReason.js';

const STANDING = '(?:about equal|winning|clearly better|slightly better|better)';
const MAX_WORDS = 60;
/** For the longer text, which can tell two lines. */
const MAX_NEXT_WORDS = 80;
const MIN_WORDS = 5;

/** Words that say the same thing about chess. A text may only use a theme that is in the notes. */
const THEMES: Record<string, RegExp> = {
  pin: /\bpin(s|ned|ning)?\b/i,
  fork: /\bfork|at once|at the same time|\bboth\b|double attack/i,
  skewer: /\bskewer/i,
  threat: /\bthreat|\bwants? to\b|\bis (about|ready) to\b|was going to|\bwant(s|ed)\b|\bprevent|\bstops?\b|\baims? to\b|\bdefend\w* against\b/i,
  attack: /\battack|\bhit(s|ting)?\b|\bchas|\bharass|\bpressur|\btarget|\bgo(es|ing)? after|\bkick|under fire|\bdriv(e|es|ing)\b|\bnibbl|\beyeing|\baims? at|\bchalleng|\bstorm|\btempo (?:on|by|with)\b|\bgain\w* (?:a )?(?:tempo|time)\b/i,
  defend: /\bdefen[ds](?!\w* against)|\bprotect|\bguard|\bcover|\bsupport/i,
  check: /\bcheck(s|ed|ing)?\b/i,
  mate: /\b(check)?mat(e|es|ed|ing)\b|#/i,
  trap: /\btrap/i,
  sacrifice: /\bsacrific/i,
  passed: /\bpassed/i,
  outpost: /\boutpost|no pawn can/i,
  develop: /\bdevelop|\bfianchett/i,
  centre: /\bcent(er|re|ral)|\bin the middle/i,
  open: /\bopen(s|ing|ed)?\b(?! up a| (?:up )?(?:a |the )?discovered)|half-open|\b[a-h]-file\b|into the game/i,
  space: /\bspace/i,
  active: /\bactiv|\bmobil/i,
  kingSafety: /king.{0,12}(safe|exposed|shelter)|\bcastl|O-O/i,
  control: /\bcontrol|\bdominat/i,
  initiative: /\binitiative|\btempo|\bmomentum/i,
  weak: /\bweak|\bisolated|\bbackward|\bdoubled|\bhole/i,
  escape: /\bescap|\bflee|out of danger|\bsafety\b|\bsecures? the king|\bis safe\b|\bsafer?\b|\baway\b|\bsav(e|es|ing)\b/i,
  trade: /\btrad|\bexchang|\bswap/i,
  free: /\bfree\b|\bhang(s|ing)?\b|\bhung\b|\bundefended|not defended|unprotected/i,
  winning: /\bwinning\b(?! (the|a|an|two|that|it)\b)|\bwins? on the spot|\bthe win\b|\bcompletely lost/i,
  lost: /\blos(t|es|ing|e)\b/i,
  gain: /\b(win(s|ning)?|won) (a|an|the|that|two|it)\b(?! (game|draw))/i,
  equal: /\bequal|\beven\b(?= (again|position|material))|\blevel\b|\bbalanced?\b/i,
  clear: /\bclearly|\bmuch better|\bfar better/i,
  slight: /\bslight|\ba little better|\ba bit better|\btiny|\bsmall edge/i,
  evenPosition: /(stay|keep|keeps|remain|stays|things?|game|position)\b(?:(?!material).){0,24}\b(equal|balanced?|even(?! if)|level)\b(?! again)|\bequality\b(?! in)/i,
  material: /\bmaterial/i,
  plan: /\bplan\b|\bprepar|\bsets? up|to follow with|with the idea|followed by|\baims? for/i,
  draw: /\bdraw(s|n)?\b|\bstalemate|\bhalf a point/i,
  gaveUp: /\b(gave|gives|giving|give) up\b|\bthr(ew|ows?) away|\bblew\b/i,
  block: /\bblock/i,
  must: /\bmust\b|\bha(s|ve|d) to\b|\bforc(e|es|ed|ing)\b|\bonly (move|good|way|reply|legal|real)|no choice/i,
  asGood: /(just as|equally|as) good|\bworks? (too|as well)|also fine/i,
  little: /(little|bit|touch|slightly) (stronger|sharper)/i,
  queenside: /\bqueenside/i,
  kingside: /\bkingside/i,
  phase: /\bendgame|\bmiddlegame|\bopening\b(?! the)/i,
  uncover: /\buncover|\bdiscover/i,
  trick: /\btrick|\bcombination|\bbrilliant|\bbeautiful|\bdanger(ous)?\b/i,
};
/** Themes that another theme in the notes also covers: a piece that hangs is under attack. */
const COVERED_BY: Record<string, string[]> = {
  control: ['open', 'space', 'centre'],
  lost: ['winning', 'free', 'gain'],
  gain: ['lost', 'free', 'winning'],
  winning: ['lost'],
  free: ['lost', 'defend'],
  attack: ['threat', 'fork', 'free'],
  threat: ['attack'],
  escape: ['attack'],
  trick: ['escape'],
  gaveUp: ['sacrifice'],
  sacrifice: ['gaveUp'],
  defend: ['free'],
  clear: ['winning'],
};
/** A theme of the main point that has to come back in the text. */
const LASTING = ['mate', 'fork', 'pin', 'threat', 'trap', 'lost', 'check', 'trade', 'weak', 'passed', 'open', 'defend', 'develop', 'centre', 'space', 'block', 'escape', 'uncover', 'attack'];
const PIECES: Record<string, string> = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', O: 'king' };

const themesOf = (text: string): Set<string> => new Set(Object.keys(THEMES).filter((theme) => THEMES[theme].test(text)));
const covers = (themes: Set<string>, theme: string): boolean => themes.has(theme) || (COVERED_BY[theme] ?? []).some((other) => themes.has(other));
const movesIn = (text: string): Set<string> => new Set((text.match(new RegExp(SAN, 'g')) ?? []).map(bare));
const squaresIn = (text: string): Set<string> => new Set(text.match(/[a-h][1-8]/g));
const piecesIn = (text: string): string[] => [...text.matchAll(/\b(king|queen|rook|bishop|knight|pawn)s?\b/gi)].map(([, piece]) => piece.toLowerCase());
const otherSide = (side: Side): Side => (side === 'White' ? 'Black' : 'White');

/** Every legal move of the side to move, by name. */
function legalNames(pos: Chess): string[] {
  const names: string[] = [];
  for (const [from, squares] of pos.allDests()) {
    for (const to of squares) {
      const isPromotion = pos.board.pawn.has(from) && (to < 8 || to >= 56);
      const promotions = isPromotion ? (['queen', 'rook', 'bishop', 'knight'] as const) : [undefined];
      for (const promotion of promotions) names.push(bare(makeSan(pos, { from, to, promotion })));
    }
  }
  return names;
}


/** Which side plays each move in the notes. First what the notes say, then who can play it on the board. */
function findOwners(input: CoachInput, wanted: Set<string>): Owners {
  const owners: Owners = new Map();
  const put = (san: string, side: Side) => {
    const name = bare(san);
    if (!owners.has(name)) owners.set(name, new Set());
    owners.get(name)!.add(side);
  };
  put(input.san, input.side);
  if (input.bestSan) put(input.bestSan, input.side);
  const told = /(White|Black)(?:'s best reply is|'s threat of| (?:takes|wins) the \w+ on \S+(?: behind it)? with| plays| takes back with| play| can take the \w+ on \S+ with) (\S+?)[,.]?(?= |$)/g;
  for (const [, side, san] of input.source.matchAll(told)) put(san, side as Side);
  for (const [, san] of input.source.matchAll(/only good move: after (\S+?),/g)) put(san, input.side);
  // "White cannot take the knight on e4 with fxe4, because Qxf4 wins the queen."
  for (const [, side, take, punish] of input.source.matchAll(/(White|Black) cannot take the \w+ on \S+ with (\S+?), because (\S+) wins/g)) {
    put(take, side as Side);
    put(punish, otherSide(side as Side));
  }
  // "so White cannot answer a5 with b5"
  for (const [, side, hit, push] of input.source.matchAll(/(White|Black) cannot answer (\S+) with (\S+?)[,.](?= |$)/g)) {
    put(hit, otherSide(side as Side));
    put(push, side as Side);
  }
  for (const [, san, king] of input.source.matchAll(/ater,? (\S+) keeps the (white|black) king from castling/g)) put(san, king === 'white' ? 'Black' : 'White');
  // "After Bf5, Ba3 loses a bishop to Bxa3." "After Qd7, exf5 allows Qxf7#." "After h3, if Black plays Bd4, hxg4 wins a bishop."
  const against = /After \S+, (?:if (?:White|Black) plays |the \w+ can answer )?(\S+?),? (?:loses .* to|allows(?: checkmate, starting with)?|with|(?=\S+ wins)) ?(\S+?)[,.]?(?= |$)/;
  if (input.bestSan !== input.san) {
    for (const sentence of sentencesOf(input.source).filter((text) => text.startsWith(`After ${input.bestSan}, `) && !text.includes(' takes '))) {
      const found = against.exec(sentence);
      if (!found) continue;
      put(found[1], otherSide(input.side));
      put(found[2], input.side);
    }
  }
  for (const sentence of sentencesOf(input.source)) {
    const side = /best reply is|lets (White|Black)/.test(sentence) ? otherSide(input.side) : input.side;
    for (const [, san] of sentence.matchAll(/ (?:threatens(?: to win [^,.]*? with)?|to follow with) (?!to )(\S+?)[,.]?(?= |$)/g)) put(san, side);
  }

  const start = readFen(input.fenBefore);
  const move = parseUci(input.uci) as NormalMove | undefined;
  if (!start || !move) return owners;
  const next = start.clone();
  next.play(move);
  const positions = [start, next];
  const addLegal = (open: Set<string>, all: Chess[]) => {
    for (const pos of all) for (const name of legalNames(pos)) if (open.has(name)) put(name, pos.turn === 'white' ? 'White' : 'Black');
  };
  addLegal(new Set([...wanted].filter((san) => !owners.has(san))), positions);
  const left = new Set([...wanted].filter((san) => !owners.has(san)));
  if (left.size > 0) addLegal(left, positions.filter((pos) => !pos.isCheck()).map((pos) => withTurn(pos, pos.turn === 'white' ? 'black' : 'white')));
  return owners;
}

function findNewClaims(text: string, allowed: string): string[] {
  const problems: string[] = [];
  const [squares, moves] = [squaresIn(allowed), movesIn(allowed)];
  // "frees the bishop from the pin" does not say that the bishop is there to take
  const isRelease = /\bfrees the\b/.test(allowed);
  if ([...squaresIn(text)].some((square) => !squares.has(square))) problems.push('square');
  if ([...movesIn(text)].some((san) => !moves.has(san) && !squares.has(san))) problems.push('move');
  const pieces = new Set([...piecesIn(allowed), ...[...moves].map((san) => PIECES[san[0]] ?? 'pawn')]);
  if (/\bcheck\b/.test(allowed)) pieces.add('king');
  if (piecesIn(text).some((piece) => !pieces.has(piece))) problems.push('piece');
  const themes = themesOf(allowed);
  for (const theme of themesOf(isRelease ? text.replace(/\bfree (?:up )?(?=(?:the|that|its) )/g, 'release ') : text)) if (!covers(themes, theme) && !(theme === 'fork' && allowed.includes(' together with the '))) problems.push(`claim ${theme}`);
  return problems;
}

function findLosses(text: string, input: CoachInput, source: string): string[] {
  const notes = notesOf(input);
  const textOf = (label: string): string => notes.filter((note) => note.label === label).map((note) => note.text).join(' ');
  const [main, better] = [textOf('MAIN POINT'), textOf('BETTER MOVE')];
  const [moves, themes] = [movesIn(text), themesOf(text)];
  const problems: string[] = [];
  for (const san of movesIn(main)) if (san !== bare(input.san) && san.length > 2 && !moves.has(san)) problems.push(`lost ${san}`);
  // A pawn move looks like a square, so the loop above skips it. As the only reason, it has to stay
  const reply = /best reply is ([a-h][1-8]),/.exec(main)?.[1];
  if (reply && !moves.has(reply)) problems.push(`lost ${reply}`);
  // "joins the knight on b5 in the attack on the king": without the king, this says nothing
  if (/ in the attack on the king/.test(main) && !/\bking\b/.test(text)) problems.push('lost the king');
  // The point of a check that wins nothing is the move after it
  const plan = input.bestSan?.endsWith('+') ? new RegExp(`^The best move is \\S+, to follow with (${SAN})`).exec(better)?.[1] : null;
  if (plan && !moves.has(bare(plan))) problems.push(`lost ${bare(plan)}`);
  // "After Bd3, if Black plays f6, Qc2 attacks the pawn on h7": without Qc2, nobody knows why Bd3 is better
  const answer = new RegExp(`After \\S+, if (?:White|Black) plays \\S+, (${SAN}) (?!forks)`).exec(better)?.[1];
  if (answer && !moves.has(bare(answer))) problems.push(`lost ${bare(answer)}`);
  const best = bare(input.bestSan ?? '');
  if (better || (best !== bare(input.san) && movesIn(source).has(best))) {
    if (!moves.has(best)) problems.push('lost best move');
    const reasons = [...themesOf(better)].filter((theme) => LASTING.includes(theme));
    if (reasons.length > 0 && !reasons.some((theme) => covers(themes, theme))) problems.push('lost reason of best move');
  }
  for (const theme of themesOf(main)) if (LASTING.includes(theme) && !covers(themes, theme)) problems.push(`lost ${theme}`);
  return problems;
}

/** Who stands better has to match the notes. */
function findWrongStandings(text: string, source: string): string[] {
  const told = new Set<string>();
  const forms = [`(White|Black)(?: is| would be| would still be| would only be| has)?(?: now| still| only| then)*(?: be)? (${STANDING})`, `keeps (White|Black) (${STANDING})`];
  for (const form of forms) for (const [, side, word] of source.matchAll(new RegExp(form, 'g'))) told.add(`${side} ${word}`);
  const isAhead = (side: string): boolean => [...told].some((entry) => entry.startsWith(side));
  const problems: string[] = [];
  const said = new RegExp(`(White|Black)(?:'s| is| stays| remains| was| would(?: \\w+)? be| would've(?: \\w+)? been| keeps)(?: (?!slightly|clearly|about)\\w+){0,2} (${STANDING})\\b`, 'g');
  for (const [, side, word] of text.matchAll(said)) {
    if (word !== 'about equal' && !told.has(`${side} ${word}`) && !(word === 'better' && isAhead(side))) problems.push(`side ${side} ${word}`);
  }
  for (const [, side] of text.matchAll(/(White|Black)(?:'s| is| stays| remains)(?: \w+){0,3} worse\b/g)) if (!isAhead(otherSide(side as Side))) problems.push(`side ${side} worse`);
  const edge = /\b(White|Black)(?:'s)? (?:maintains|has|holds|keeps|enjoys|retains|gets|with) (?:\w+ )?(clear|slight|small|winning|big|decisive)(?: \w+)? (?:advantage|edge)/g;
  for (const [, side, size] of text.matchAll(edge)) {
    const word = size === 'clear' ? 'clearly better' : size === 'slight' || size === 'small' ? 'slightly better' : 'winning';
    if (!told.has(`${side} ${word}`)) problems.push(`side ${side} ${word}`);
  }
  // "Black keeps a reasonable edge", when White is better
  for (const [, side] of text.matchAll(/\b(White|Black) (?:maintains|has|holds|keeps|enjoys|retains|gets) (?:an?|the|some|\w+'s) (?:\w+ )?(?:advantage|edge|lead)\b/g)) if (told.size > 0 && !isAhead(side)) problems.push(`side ${side} ahead`);
  if (/\b(?:clearly|slightly) better,? and (?:is |now |still )*winning/.test(text)) problems.push('two standings');
  if (/(White|Black)'s position is[^.]* for (?!\1)(White|Black)/.test(text)) problems.push('muddled');
  return problems;
}

/** "c6 would have kept Black clearly better", while the notes say that Black would be winning. Each move has its own standing. */
function findSwappedStanding(text: string, { bestSan, isPosition, san, source }: CoachInput): string[] {
  if (isPosition || !bestSan || bestSan === san) return [];
  const isBetter = (sentence: string): boolean => /^(?:The best move|With |A little stronger|Stronger|Just as good)|would/.test(sentence);
  const read = (sentences: string[]): Set<string> => new Set(sentences.flatMap((sentence) => [...sentence.matchAll(new RegExp(`(White|Black|position)\\b(?:(?!White|Black|position)[^,.])*? (${STANDING}|equal)\\b`, 'g'))].map(([, side, word]) => (word.endsWith('equal') ? 'equal' : `${side} ${word}`))));
  const sentences = sentencesOf(source);
  const better = read(sentences.filter(isBetter));
  // Without a word about it, both moves have the same standing
  if (better.size === 0) return [];
  // "White can play g4, which would leave White clearly better" is about the move that was played
  const reply = /best reply is (\S+?)[+#]?,/.exec(source)?.[1];
  const now = [...read(sentences.filter((sentence) => !isBetter(sentence)))].find((entry) => entry !== 'equal');
  const isPlayedLine = (sentence: string): boolean => reply !== undefined && sentence.includes(reply) && !sentence.includes(bare(bestSan));
  const other = sentencesOf(text).map((sentence) => (now && isPlayedLine(sentence) ? sentence.replace(new RegExp(`would leave (${now.split(' ')[0]}) (?:only |still )?${now.slice(6)}`), '') : sentence)).join(' ');
  const said = [
    ...other.matchAll(new RegExp(`would(?:'ve| have)?(?: \\w+)? (?:keep|kept|leave|left) (White|Black|it|things|the game|the position)(?: still| only| just)? (${STANDING}|equal|even|balanced)\\b(?: for (White|Black))?`, 'g')),
    ...text.matchAll(new RegExp(`(White|Black|position|it) would(?:'ve| have)?(?: \\w+)? (?:be|been|stay|stayed)(?: still| only| just)? (${STANDING}|equal|even|balanced)\\b`, 'g')),
  ];
  return said.flatMap(([, subject, word, owner]) => {
    const side = owner ?? subject;
    const name = /equal|even|balanced/.test(word) ? 'equal' : `${side} ${word}`;
    return better.has(name) || (word === 'better' && [...better].some((entry) => entry.startsWith(side))) ? [] : [`standing of the other move ${name}`];
  });
}

const ACTS =
  "(?:'s| plays| played| takes| can play| could play| should've played| should play| gets| to play| goes| had| missed| misses| has| got| goes for| tries| could've played| would play| (?:can|could|would|should)(?: just| simply| then| still| also) play| can take \\w+(?: \\w+)? with| responds with| replies with| captures with| follows up with)";
const DANGER = '(?:\\bavoid(?:ing)?|\\blos(?:e|es|ing)(?: \\w+){0,2} to|\\bthreat of|\\ballows?|\\blets)';
const LET_PLAY = '\\b(White|Black)(?: to)?(?: just| then| simply)? (?:play|take with|recapture with|respond with|reply with|answer with)';
const IF_RE = /\b(?:[Ii]f|[Hh]ad|when|once|unless)\b[^.]*$/;
const CLAUSE_RE = /(?<=[.!?;])\s+|, (?:but|though|although|so|while|because|which|since|and Black|and White)\b|, (?=if\b)/;
const SUBJECT_RE = /\b(White|Black)(?:'ll| will| can| could| should| should've| plays| has to| wanted to| was looking to| wants| wants to| gets to| needs to)\b/;
const NOT_SUBJECT_RE = /\b(after|against|to stop|stops?|prevents?|facing|threat|because|into|for|from|by)\b/;
/** "White can't play b5 in answer to a5" */
const ANSWERED_RE = /\b(?:(?:answer|respond|response|reply) to|answer|meet) $/;

const PIECE = '(?:queen|rook|bishop|knight|pawn)';
const HANGS = "(?: (?!and|or|with|after)[\\w']+){0,3} (?:hanging|hangs|hung|undefended|unprotected|for free)\\b";

/** A piece only hangs where the notes show a capture. */
function findWrongHanging(text: string, source: string): string[] {
  const forms = [`\\b${PIECE} on ([a-h][1-8])${HANGS}`, `\\b([a-h][1-8]) ${PIECE}${HANGS}`];
  const squares = forms.flatMap((form) => [...text.matchAll(new RegExp(form, 'g'))].map(([, square]) => square));
  const isLoose = (square: string): boolean =>
    source.includes(`x${square}`) || new RegExp(`on ${square}\\b[^.]*(?:unprotected|not defended|undefended)|(?:unprotected|undefended) \\w+ on ${square}`).test(source);
  return squares.filter((square) => !isLoose(square)).map((square) => `hanging ${square}`);
}

/** The sides that win material in the notes. */
function findWinners({ bestSan, san, source, side }: CoachInput): Set<Side> {
  const winners = new Set<Side>();
  for (const sentence of sentencesOf(source)) {
    if (!/\b(?:wins?|loses?) (?:a|an|the|two|it)\b/.test(sentence)) continue;
    const taker = /\bIf (White|Black) takes/.exec(sentence)?.[1];
    const named = /\blets (White|Black)|\b(White|Black)'s (?:threat of|best reply is)/.exec(sentence);
    if (bestSan !== san && sentence.startsWith(`After ${bestSan}, `) && / loses /.test(sentence)) winners.add(side);
    else if (taker) winners.add(otherSide(taker as Side));
    else if (named) winners.add((named[1] ?? named[2]) as Side);
    else winners.add(/\bloses\b|only good move: after/.test(sentence) ? otherSide(side) : side);
  }
  return winners;
}

const WINS_RE =
  /\b(White|Black) (?:(?:can|could|will|would|would've|would have|should have|should've|just|now|also|simply|then) )*(wins?|won|loses?|lost) (?:a|an|the|that|two|back)\b(?! (?:game|draw|chance|win|advantage|lead|initiative|edge|way))/g;

function findWrongWinners(text: string, input: CoachInput): string[] {
  const winners = findWinners(input);
  if (winners.size === 0) return [];
  return [...text.matchAll(WINS_RE)].flatMap(([, side, verb]) => (winners.has(verb.startsWith('w') ? (side as Side) : otherSide(side as Side)) ? [] : [`side ${side} ${verb}`]));
}

/** Every move has to belong to the side that can play it. */
function findWrongOwners(text: string, input: CoachInput, owners: Owners): string[] {
  const problems: string[] = [];
  const isWrong = (side: string, san: string): boolean => {
    const own = owners.get(bare(san));
    return own !== undefined && !own.has(side as Side);
  };
  for (const [, side, san] of text.matchAll(new RegExp(`(White|Black)${ACTS}(?: \\w+){0,2}? (${SAN})`, 'g'))) if (isWrong(side, san)) problems.push(`side ${side} ${san}`);
  const withMove = new RegExp(`\\b(White|Black) (?!king|queen|rook|bishop|knight|pawn)(?:(?!White|Black|after|because|by|when|if)[\\w']+ ){0,5}?with (${SAN})`, 'g');
  for (const [, side, san] of text.matchAll(withMove)) if (isWrong(side, san)) problems.push(`side ${side} with ${san}`);
  // The subject of a clause also owns the moves after "or" and "and then"
  for (const clause of text.split(CLAUSE_RE)) {
    // "White plays Kg3 and Rh5, then Black blocks with Kf6": each side up to the name of the other one
    const parts = clause.split(/(?=\b(?:White|Black)\b)/);
    const isIf = /\b[Ii]f\b/.test(parts[0]);
    for (const [i, part] of parts.entries()) {
      const subject = SUBJECT_RE.exec(part);
      if (!subject || subject.index > 0 || (parts.length > 2 && !subject[0].endsWith(' plays'))) continue;
      const full = part.slice(subject[0].length);
      // "If Black plays Nc6, hxg4 wins a bishop": what comes after the comma is the answer
      const rest = (isIf && i > 0 ? full.split(', ')[0] : full).split(/\b(?:they|both)\b/)[0];
      for (const { 0: san, index } of rest.matchAll(new RegExp(`(?<! on )(?:${SAN})${NOT_A_SQUARE}`, 'g'))) {
        if (isWrong(subject[1], san) && !NOT_SUBJECT_RE.test(rest.slice(0, index)) && !ANSWERED_RE.test(rest.slice(0, index))) problems.push(`subject ${subject[1]} ${san}`);
      }
    }
  }
  for (const found of text.matchAll(new RegExp(`${DANGER} (${SAN})`, 'g'))) {
    const san = found[1];
    const own = owners.get(bare(san));
    // "After Bxe7, Qc5+ loses the queen to Bxc5": here the opponent loses it
    const last = sentencesOf(text.slice(0, found.index)).at(-1)?.match(new RegExp(SAN, 'g'))?.at(-1);
    const isTheirs = last !== undefined && owners.get(bare(last))?.has(otherSide(input.side)) === true;
    if (own?.size === 1 && own.has(input.side) && !isTheirs) problems.push(`own move as a danger ${san}`);
  }
  for (const [, side, san] of text.matchAll(new RegExp(`${LET_PLAY} (${SAN})`, 'g'))) if (isWrong(side, san)) problems.push(`side ${side} play ${san}`);
  const best = bare(input.bestSan ?? '');
  if (!best || best === bare(input.san)) return problems;
  for (const found of text.matchAll(new RegExp(`\\b(?:White|Black) (?:just |simply |then )?(?:plays|played) (${SAN})`, 'g'))) {
    if (bare(found[1]) === best && !IF_RE.test(text.slice(0, found.index))) problems.push('better move as played');
  }
  // "White's best is d4, though Kf8 is stronger": whose Kf8?
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const found = new RegExp(`(?<!\\w)${escapeRe(best)}(?!\\w)`).exec(sentence);
    if (!found) continue;
    const before = sentence.slice(0, found.index);
    const reply = [...before.matchAll(new RegExp(SAN, 'g'))].filter(({ 0: san }) => {
      const own = owners.get(bare(san));
      return own?.size === 1 && own.has(otherSide(input.side));
    }).at(-1);
    if (reply && !before.slice(reply.index + reply[0].length).includes(input.side)) problems.push('whose better move');
  }
  return problems;
}

/** A move that walks into checkmate is not fine, even when nothing better was left. */
function findWrongPraise(text: string, source: string): string[] {
  const isFine = /(?:\b(?:is|was|looks|works)|'s) (?:a )?(?:fine|good|reasonable|okay|ok)\b(?! (?:way|too))/.test(text);
  return isFine && /checkmate follows/.test(source) ? ['fine before mate'] : [];
}

/** "Just as good" is not better. */
function findWrongRank(text: string, { bestSan, isPosition, source }: CoachInput): string[] {
  if (!bestSan || isPosition || !/just as good/i.test(source)) return [];
  const best = escapeRe(bare(bestSan));
  return new RegExp(`${best}[+#]?(?: (?!as |just )[\\w']+){0,4} (?:better|stronger|superior|best)\\b(?! than nothing)`).test(text) || new RegExp(`\\b(?:better|stronger|best) (?:\\w+ ){0,3}${best}`).test(text) ? ['only as good'] : [];
}

const DUTY = "(?:miss(?:es|ed|ing)?|should(?:'ve)?|needs?|needed|has to|had to|must|wants?|wanted|could(?:'ve| have)|tried|tries|chose)";

/** What a side missed, had to do or wanted: that is the player, unless the sentence names a move of the other side. */
function findWrongDuty(text: string, input: CoachInput, owners: Owners): string[] {
  const other = otherSide(input.side);
  return sentencesOf(text).flatMap((sentence) => {
    const found = new RegExp(`\\b${other} (?:just |also |really |now |then |still |simply )?(${DUTY})\\b`).exec(sentence);
    if (!found) return [];
    const rest = sentence.slice(found.index);
    const isTheirs = (rest.match(new RegExp(SAN, 'g')) ?? []).some((san) => owners.get(bare(san))?.has(other));
    return isTheirs && !/^miss|^chose/.test(found[1]) ? [] : [`side ${other} ${found[1]}`];
  });
}

/** Smaller things that a text may not turn around: what was only better, what is already played, what was only a check. */
function findTwists(text: string, input: CoachInput, notes: string): string[] {
  const { side, isPosition, source } = input;
  const other = otherSide(side);
  const problems: string[] = [];
  const has = (form: string): boolean => new RegExp(form).test(text);
  const matesIn = (words: string): string[] => words.match(new RegExp(`${SAN.slice(0, -5)}#`, 'g')) ?? [];
  if (matesIn(text).some((san) => !notes.includes(san))) problems.push('check as mate');
  if (/\bwins? (?:it|them|that) back\b/.test(text) && !/back|again/.test(notes)) problems.push('wins back');
  if (/better, but not winning/.test(source) && has(`\\b(?:is|'s|are) (?:still |now |clearly )*winning\\b`) && !/ (?:is|are) (?:now |still )*winning/.test(source)) problems.push('too strong');
  if (has(`\\bcan only play ${SAN}`) && !/only (?:legal|good) move/.test(notes)) problems.push('only move');
  if (/\bup (?:a|two|three) pawn/.test(notes) && has(`\\bhas (?:a|two|three) pawns?\\b`)) problems.push('pawns left');
  if (has(`which is why (?:White|Black) miss|(?:better|winning|equal)(?: here| now)?, so ${SAN} is (?:needed|forced)`)) problems.push('false link');
  if (isPosition) return problems;
  if (/\bmisses\b/.test(source) && has(`\\b(?:lets|allows|letting|allowing) ${other} (?:to )?(?:grab|win|pick up)`)) problems.push(`side ${other} wins`);
  // "Qe6 was the right way to stay slightly better" is about the player
  const best = /to stay (?:only )?(?:slightly |clearly )?(?:better|winning)/.exec(text);
  const holds = new RegExp(`(?:although|though|but) ${other} is still|keeps ${other}|${other} (?:would (?:still )?be|is) only`).test(source);
  if (best && holds && !new RegExp(`${other}[^.]*$`).test(text.slice(0, best.index).split(/[.!?] /).at(-1)!)) problems.push('whose standing');
  return problems;
}

function findBadStyle(text: string, max = MAX_WORDS): string[] {
  const count = text.split(/\s+/).filter(Boolean).length;
  const problems: string[] = [];
  if (count > max || count < MIN_WORDS) problems.push('length');
  if (/\byou/i.test(text)) problems.push('says you');
  if (/\b(?:he|she|his|her|him)\b/i.test(text)) problems.push('he or she');
  if (/[—–"*]| - /.test(text)) problems.push('mark');
  if (/\b(solid|great|powerful|excellent|amazing|fantastic|nice|perfect)\b/i.test(text)) problems.push('praise');
  if (/(^|[.!?] )[A-H][1-8]\b/.test(text) && !/(^|[.!?] )[a-h]\d? /.test(text)) problems.push('capital square');
  return problems;
}

/** Nothing is played yet, so the text may not tell it as done. */
function findWrongTime(text: string, input: CoachInput): string[] {
  const problems: string[] = [];
  if (!movesIn(text).has(bare(input.san)) && movesIn(input.source).has(bare(input.san))) problems.push('lost best move');
  if (new RegExp(`\\b(?:played|took|chose|went|just(?! as)|missed|misses|mistake|blunder)\\b|should(?:'ve| have)|\\bThis move\\b|\\bThat move\\b`).test(text)) problems.push('told as played');
  return problems;
}

const FIRST_RE = /\b(?:after|once|when|if|following|against|answers?|to|meets?|instead of)\s+(?:\w+(?:'s)?\s+)?$/i;

/** The moves of a line come in the order in which they are played, except in "White takes with Bxd5 after Rf8". */
const countOf = (text: string, san: string): number => text.split(new RegExp(`(?<!\\w)${escapeRe(san)}(?!\\w)`)).length - 1;

function findWrongOrder(text: string, walks: Walk[]): string[] {
  const problems: string[] = [];
  const names = walks.map(({ moves }) => moves.map(({ san }) => bare(san)));
  for (const [i, line] of names.entries()) {
    if (!text.includes(line.at(-1)!)) problems.push(`lost ${line.at(-1)}`);
    const others = new Set(names.flatMap((other, j) => (i === j ? [] : other)));
    const spots = line.filter((san) => !others.has(san) && line.indexOf(san) === line.lastIndexOf(san)).map((san) => ({ san, at: [...text.matchAll(new RegExp(`(?<!\\w|\\bon )${escapeRe(san)}(?!\\w)${NOT_A_SQUARE}`, 'g'))].map(({ index }) => index) }));
    const said = spots.filter(({ at }) => at.length > 0).map(({ san, at }) => ({ san, at: at[0], last: at.at(-1)! }));
    for (let k = 1; k < said.length; k++) {
      // "Black plays Qd8, which prepares f5" names a move before its turn
      if (said[k].last < said[k - 1].at && !FIRST_RE.test(text.slice(0, said[k - 1].at))) problems.push(`order ${said[k - 1].san} ${said[k].san}`);
      // "White blocks with Qd2 and offers a trade with Qxc3", when Qxc3 comes two moves later and is told there too
      else if (said[k].at < said[k - 1].at && countOf(text, said[k].san) > Math.max(1, countOf(walks[i].text, said[k].san))) problems.push(`early ${said[k].san}`);
    }
  }
  return problems;
}

/** What is wrong with the sentences that go on after the short text. */
export function checkNextText(input: CoachInput, walks: Walk[], text: string): string[] {
  const notes = walks.map((walk) => walk.text).join(' ');
  const allowed = `${notes} ${input.source} ${input.san} ${walks.flatMap(({ moves }) => moves.map(({ san }) => san)).join(' ')}`;
  const owners = findOwners(input, movesIn(input.source));
  const played = walks.flatMap(({ moves }) => moves);
  if (walks.length === 1) for (const { san } of played) owners.delete(bare(san));
  const put = (san: string, side: Side) => owners.set(bare(san), new Set([...(owners.get(bare(san)) ?? []), side]));
  for (const { san, side } of played) put(san, side);
  // The move of a threat is not played, but it has a side too
  for (const [, side, san] of notes.matchAll(/(White|Black)(?: plays \S+ and threatens |'s threat to )[^.,]*? with (\S+?)[,.]?(?= |$)/g)) put(san, side as Side);
  // Whoever is under attack has to do something about it
  const isAnswer = /\bstops (?:that|the threat)|\banswers that|out of danger|out of the check/.test(notes);
  return [
    ...findNewClaims(text, allowed).filter((problem) => !(isAnswer && problem === 'claim must')),
    ...findWrongOrder(text, walks),
    ...findWrongStandings(text, input.source),
    // Further on in a line, every move can be bad news for the other side
    ...findWrongOwners(text, { ...input, bestSan: null }, owners).filter((problem) => !problem.startsWith('own move')),
    ...findWrongHanging(text, allowed),
    ...findMixedSides(text, owners),
    ...findLostThread(text, `${input.source} ${input.san}`, walks),
    ...findNextSlips(text, input.source, walks),
    ...findFiller(text, allowed),
    ...findNoSide(text),
    ...findBadStyle(text, MAX_NEXT_WORDS),
    ...findUnknownWords(text, allowed),
  ];
}

/** What is wrong with the text. An empty list means that it can be shown. */
export function checkCoachText(input: CoachInput, text: string): string[] {
  const notes = formatNotes(input);
  if (!notes) return ['no notes'];
  const standing = input.isPosition ? '' : (notesOf(input).at(-1)?.text ?? '');
  const source = input.source.includes(standing) ? input.source : `${input.source} ${standing}`;
  const owners = findOwners(input, movesIn(`${source} ${input.san}`));
  return [
    ...findNewClaims(text, `${notes} ${input.san}`),
    ...(input.isPosition ? findWrongTime(text, input) : findLosses(text, input, source)),
    ...findWrongStandings(text, source),
    ...findSwappedStanding(text, { ...input, source }),
    ...findWrongOwners(text, input, owners),
    ...findWrongDuty(text, input, owners),
    ...findTwists(text, input, `${notes} ${source}`),
    ...findWrongWinners(text, input),
    ...findWrongHanging(text, source),
    ...findWrongPraise(text, source),
    ...findWrongRank(text, input),
    ...findMixedSides(text, owners),
    ...findFalseLink(text, source),
    ...findShortSlips(text, { ...input, source }),
    ...findFiller(text, source),
    ...findNoSide(text),
    ...findBadStyle(text),
    ...findUnknownWords(text, input.source),
  ];
}
