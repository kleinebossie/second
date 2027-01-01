/** Checks on how a text of the coach model tells its notes: remarks that say nothing, moves on the wrong side and reasons that got lost. */

import type { Walk } from './walkthrough.js';

export type Side = 'White' | 'Black';
export type Owners = Map<string, Set<Side>>;
export const SAN = '(?<![A-Za-z0-9])(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#]?';
export const bare = (san: string): string => san.replace(/[+#]+$/, '');
export const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\=#-]/g, '\\$&');
const splitSentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/);
/** "that d5 pawn": the name of a square, not a move. */
export const NOT_A_SQUARE = '(?! (?:pawn|square|knight|bishop|rook|queen)\\b)';
/** The moves of a text. A square such as "the pawn on e5" is no move. */
const findMoves = (text: string) => [...text.matchAll(new RegExp(`(?<!\\b(?:on|pawn|square|away|hits?|hitting|attack|attacks|attacking|challenges?|challenging|targets?|targeting|defends?|defending|protects?|protecting|controls?) )(?:${SAN})${NOT_A_SQUARE}`, 'g'))].map(({ 0: san, index }) => ({ san: bare(san), at: index }));

/** Remarks without chess in them. */
const FILLER_RE = new RegExp(
  [
    '\\b(?:this|the) (?:line|sequence)\\b',
    '\\bwhat comes next\\b',
    '\\btension\\b',
    '\\bmessy\\b',
    '\\bsimplif',
    '\\bsettle[sd]?\\b',
    '\\bstruggle',
    '\\bmakes? things (?!equal|even|worse|better)',
    '\\bjust over\\b',
    '\\b(?:good way to|way to finish)',
    '\\b(?:finish|turns?) the game\\b',
    "\\bwon't help\\b",
    '\\bcomfortable',
    '\\bespecially (?:if|since|because)\\b',
    '\\bcareful\\b',
    '\\bthe goal is\\b',
    '\\bhold (?:things|it) together\\b',
    '\\beventually\\b',
    '\\bripe for\\b',
    '\\bfinish(?:es)? with\\b',
    '\\bbetter(?: here)?, so expect\\b',
    `\\bleav(?:e|es|ing) (?:the position|White|Black) (?:with|open for|to) ${SAN}`,
    `\\boffers? ${SAN}`,
  ].join('|'),
  'i'
);

export function findFiller(text: string, notes: string): string[] {
  const found = FILLER_RE.exec(text)?.[0];
  return found && !notes.toLowerCase().includes(found.toLowerCase()) ? ['filler'] : [];
}

/** "White follows with h4 and Kg8": the second move is not White's. */
export function findMixedSides(text: string, owners: Owners): string[] {
  const pair = new RegExp(`\\b(White|Black)\\b(?!'s)((?:(?!\\b(?:White|Black|after|against|stop|because|when|if|threat\\w*)\\b)[^.;,])*?)(${SAN})((?:,? and(?: then)?|,? then| before(?: playing)?) (${SAN}))+`, 'gi');
  return [...text.matchAll(pair)].flatMap(([all, side]) =>
    findMoves(all).filter(({ san }) => owners.has(san) && !owners.get(san)!.has(side as Side)).map(({ san }) => `side ${side} and ${san}`)
  );
}

/** "It's winning." For whom? */
export const findNoSide = (text: string): string[] => (/(?:^|[.!?] )(?:It's|It is|That's|This is) (?:\w+ )?(?:winning|better)[.,]|\bthings (?:only |clearly |slightly |much )*better\b(?! for)/.test(text) ? ['whose standing'] : []);

/** Words that tell what a move does. "White plays Nf3 and Black responds with e5" has none of them. */
const REASON_RE = /\b(?:to (?!play|respond|reply|follow|then|go|move)\w+(?! [KQRBN]?[a-h][1-8])|(?!play|respond|reply|follow|leav|mov|go|continu)\w+ing\b|threat\w*|attacks?|hits?|traps?|trades?|defends?|protects?|saves?|pins?|forks?|kicks?|targets?|stops?|wins?|grabs?|picks? up|chases?|because|check(?:mate)?|castles?|develops?|prepares?|challenges?|blocks?|opens?|loses?|room|mate|takes?|uncovers?|gains?|pushes|supports?|connects?|doubles?|allows?|lets?)\b/g;
/** A longer text needs a reason for at least one in so many moves. */
const MOVES_PER_REASON = 3;

/** What has gone wrong in the longer text, next to the lines that it tells. */
export function findLostThread(text: string, source: string, walks: Walk[]): string[] {
  const problems: string[] = [];
  const said = findMoves(text);
  const names = new Set(said.map(({ san }) => san));
  if (names.size >= 4 && (text.match(REASON_RE)?.length ?? 0) * MOVES_PER_REASON < said.length - 1) problems.push('bare list');
  const notes = walks.map((walk) => walk.text).join(' ');
  const played = new Set(walks.flatMap(({ moves }) => moves.map(({ san }) => bare(san))));

  for (const { kind, moves } of walks) {
    if (kind !== 'instead') continue;
    const better = bare(moves[0].san);
    const isTold = splitSentences(text).some((sentence) => /\binstead\b|\bhad\b|\bwould\b|\bcould have\b|\bbetter\b/i.test(sentence) && findMoves(sentence).some(({ san }) => san === better));
    if (!isTold) problems.push('lost instead');
  }

  // A capture on a square needs the move that brought the other piece there
  for (const { moves } of walks) {
    for (const [i, { san }] of moves.entries()) {
      const last = moves[i - 1] && bare(moves[i - 1].san);
      const square = /x([a-h][1-8])/.exec(san)?.[1];
      if (square && last && i > 1 && last.endsWith(square) && names.has(bare(san)) && !names.has(last) && !source.includes(last)) problems.push(`lost step ${last}`);
    }
  }

  // Moves that are only a plan or a threat
  for (const { san, at } of said) {
    if (played.has(san) || !new RegExp(`(?<!\\w)${escapeRe(san)}(?!\\w)`).test(notes)) continue;
    const before = text.slice(0, at).split(/[.!?] /).at(-1)!;
    if (!/threat|prepar|\bset|room|allow|stop|\bfor\b|\baim|idea|\bplan|want|follow|prevent|\bto\b|looking|eye|ready|if\b|via|avoid|against|defen|meet|mate|\bafter $/i.test(before) || /\b(?:plays|responds with|then|follows (?:up )?with) (?:\S+ and )?$/.test(before)) problems.push(`plan as played ${san}`);
  }

  for (const [, san] of notes.matchAll(/(?:uncovers an|discovered) attack on [^.]*? with (\S+?)[.,]?(?= |$)/g)) {
    const sentence = splitSentences(text).find((part) => part.includes(bare(san)));
    if (sentence && /attack|\bhits?\b|target/.test(sentence) && !/uncover|discover|open|reveal|unleash/.test(sentence)) problems.push('lost discovery');
  }
  if (/\bremov/.test(text) && !/removes the defender| takes the (?:queen|rook|bishop|knight|pawn)/.test(notes)) problems.push('removes');
  const taken = /\b(?:pick(?:s|ing)? up|grab(?:s|bing)?|win(?:s|ning)?|tak(?:es?|ing)) (?:the|that|a) (?:[a-h][1-8] )?(queen|rook|bishop|knight|pawn)\b/g;
  for (const [, role] of text.matchAll(taken)) if (!new RegExp(`\\b(?:takes|wins?|trades|takes back)\\b[^.]*\\b${role}`).test(`${notes} ${source}`)) problems.push(`takes the ${role}`);
  return problems;
}

/** Causes and standings that the short text turned around. */
export function findFalseLink(text: string, source: string): string[] {
  const problems: string[] = [];
  // The best reply is a reason too
  const isReply = /(White|Black)'s best reply is/.exec(source)?.[1];
  if (/\b(?:mistake|blunder|inaccuracy) because\b/.test(text) && !(isReply && new RegExp(`because (?:it (?:lets|allows) )?${isReply}\\b`).test(text)) && !/because|It (?:lets|does not)|which lets/.test(source)) problems.push('false cause');
  // "After Ne2, Qa6 loses the queen to Qxa6": the better move does not stop Qxa6
  for (const [, san] of source.matchAll(/After \S+, \S+ loses [^.]*? to (\S+?)\./g)) if (new RegExp(`(?:prevent|stop|avoid)\\w* ${escapeRe(bare(san))}`).test(text)) problems.push('false stop');
  const worse = /other moves are worse: after (\S+?),|only good move: after (\S+?),/.exec(source);
  const name = worse?.[1] ?? worse?.[2];
  if (name && new RegExp(`${escapeRe(bare(name))}\\S* (?:would|could) (?:have been|be) (?:winning|better)\\b(?! for (?:White|Black))`).test(text)) problems.push('worse move as a chance');
  return problems;
}
