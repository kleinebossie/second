/** Slips of the coach model that reviewers found: invented aims, captures that take nothing, and moves with the wrong job. */

import { bare, escapeRe, SAN } from './coachFlow.js';
import { type CoachInput, sentencesOf } from './coachNotes.js';
import type { Walk } from './walkthrough.js';

const movesOf = (text: string): string[] => (text.match(new RegExp(SAN, 'g')) ?? []).map(bare);
const has = (text: string, ...forms: string[]): boolean => forms.some((form) => new RegExp(form, 'i').test(text));

/** Aims that the longer text makes up when it forgets the real one. */
const EMPTY_AIMS = [
  '\\b(?:keep|maintain|hold)(?:s|ing)? (?:on to |up )?(?:the |their |an? )?(?:\\w+ )?(?:advantage|pressure|initiative|edge|things)\\b',
  '\\bleav(?:es|ing) (?:the position|White|Black|things) (?:to|in|slightly|clearly|better|up)\\b',
  '\\bstrong position\\b',
  '\\btough spot\\b',
  "\\bcan(?:'t|not) do much\\b",
  '\\bwould(?: have|\'ve) given\\b',
  '\\bway to go\\b',
  '\\bThis prepares \\S+, so\\b',
];

/** Slips that can be in every kind of text. */
function findCommonSlips(text: string, notes: string): string[] {
  const problems: string[] = [];
  if (/<\/?\w|<\|/.test(text)) problems.push('has a tag');
  if (has(text, '\\b(?:White|Black)\'ll\\b', '\\bplays something else\\b', `\\beven if ${SAN}\\S* follows\\b`, `\\bOtherwise, ${SAN}\\S* leaves\\b`, `\\bchased by ${SAN}`)) problems.push('odd words');
  if (/\bcastles (?:with )?O-O/.test(text)) problems.push('castles twice');
  if (/\b(?:grab|take|win|pick up)s? both\b/.test(text) && !/ both\b/.test(notes)) problems.push('takes both');
  if (/\btak(?:es?|ing) (?:the|that) [a-h][1-8] square\b(?! away)/.test(text)) problems.push('takes a square');
  // "Black takes with Rd8" about a move that takes the open file
  if (/\b(?:takes?|taking|took|grabs?)(?: back)?(?: on [a-h][1-8]| it)? with (?:[KQRBN][a-h]?[1-8]?)?[a-h][1-8](?!\w)/.test(text)) problems.push('takes nothing');
  if (/towards the (?:white|black) king/.test(notes) && !/attacks the king/.test(notes) && /\battack(?:s|ing)? the (?:white |black )?king\b/.test(text)) problems.push('attacks the king');
  if (/offers a queen trade/.test(notes)) for (const [, san] of text.matchAll(new RegExp(`\\btrad(?:e|es|ing) queens with (${SAN})`, 'g'))) if (new RegExp(`offers a queen trade with ${escapeRe(san)}`).test(notes)) problems.push('trade is only offered');
  // "Qc8+ wins a knight and stops the mate", when another move stopped it
  const stoppers = new Set(sentencesOf(notes).flatMap((sentence) => sentence.split(/, and (?=White|Black)/)).filter((part) => /\bstops?\b/.test(part)).flatMap((part) => movesOf(part.replace(/\bthreat\b.*$/, ''))));
  if (stoppers.size > 0) {
    for (const part of sentencesOf(text).flatMap((sentence) => sentence.split(/,? (?:and|but|then|while)(?: then)? (?=White|Black)/))) {
      const moves = movesOf(part);
      if (/\bstop(?:s|ping)?\b/.test(part) && moves.length > 0 && !moves.some((san) => stoppers.has(san))) problems.push('wrong stop');
    }
  }
  return problems;
}

/** Slips in the short text about a move or a position. */
export function findShortSlips(text: string, { side, san, bestSan, source, isPosition }: CoachInput): string[] {
  const problems = findCommonSlips(text, source);
  const own = escapeRe(bare(san));
  const isKing = san.startsWith('K') || san.startsWith('O');
  if (!isKing && /\bstep(?:s|ping)? out of (?:the )?check\b/.test(text)) problems.push('blocks the check');
  // "Qb5 to target the queen and the bishop", when Nd5 does that a move later
  for (const [, first, later] of source.matchAll(/(\S+), to follow with (\S+?), which (?:attacks|gives check and attacks)/g)) {
    if (!movesOf(text).includes(bare(later)) && new RegExp(`${escapeRe(bare(first))}\\S* (?:to|which|and|can) (?:target|attack|hit|fork|double)`).test(text)) problems.push(`lost ${bare(later)}`);
  }
  // "win a bishop with Rxc7", when Rxc7 only threatens Bg7+
  const threat = / threatens (\S+), which would win/.exec(source)?.[1];
  if (threat && bare(threat) !== bare(san) && new RegExp(`\\bwin(?:s|ning)? (?:an?|the|two) [^.,]{0,30}with ${own}`).test(text)) problems.push('threat as gain');
  if (isPosition) return problems;
  if (new RegExp(`\\b${side} wants to [^.,]{0,25}${own}(?!\\w)`).test(text)) problems.push('played as a wish');
  if (bestSan && bare(bestSan) !== bare(san) && new RegExp(`\\bif (?:they|White|Black)(?: had|'d) (?:just |only )?played ${own}(?!\\w)`, 'i').test(text)) problems.push('played as better');
  return problems;
}

/** Slips in the longer text, which tells a line of moves. */
export function findNextSlips(text: string, source: string, walks: Walk[]): string[] {
  const notes = walks.map((walk) => walk.text).join(' ');
  const problems = findCommonSlips(text, notes);
  if (has(text, ...EMPTY_AIMS) && !(/pressure/.test(notes) && /pressure on/.test(text))) problems.push('empty aim');
  // "moves the queen to Qf3"
  if (/\b(?:moves?|retreats?|brings?|goes|steps?|drops?|puts?|slides?|jumps?|back)(?: (?:the|that|its) \w+| it)?(?: back| away)? to [KQRBN][a-h]?[a-h][1-8]/.test(text)) problems.push('to a move');
  if (new RegExp(`\\bhad (?:just )?played ${SAN}\\S*(?: instead)?, (?:White|Black) (?:plays|takes|moves|responds|attacks|blocks|goes|gets|pushes|develops|castles)\\b`).test(text)) problems.push('mixed tenses');
  if (!/steps out of/.test(notes) && /\bstep(?:s|ping)? out of (?:the )?check\b/.test(text)) problems.push('blocks the check');
  for (const [, san] of text.matchAll(new RegExp(`\\b(?:takes?|taking) back with (${SAN})`, 'g'))) {
    const name = bare(san);
    const isBack = walks.some(({ moves }) => moves.some((move, i) => bare(move.san) === name && (i > 0 ? moves[i - 1].san : source).includes(`x${name.slice(-2)}`)));
    if (!isBack && !new RegExp(`back with ${escapeRe(name)}(?!\\w)`).test(`${notes} ${source}`)) problems.push('takes back nothing');
  }
  // The model starts over: "If it were f5 instead, White would play Bc2. With f5 instead, White plays Bc2"
  const [said, told] = [movesOf(text), movesOf(notes)];
  const countIn = (moves: string[], san: string): number => moves.filter((other) => other === san).length;
  if ([...new Set(said)].filter((san) => countIn(said, san) > Math.max(1, countIn(told, san))).length >= 2) problems.push('told twice');
  // A move that is left out between two others makes the next one impossible to follow
  for (const { moves } of walks) {
    const said = moves.map(({ san }) => new RegExp(`(?<!\\w)${escapeRe(bare(san))}(?!\\w)`).test(text) || text.includes(`to ${bare(san).slice(-2)}`));
    const [from, to] = [said.indexOf(true), said.lastIndexOf(true)];
    const gap = said.findIndex((isSaid, i) => !isSaid && i > from && i < to);
    if (gap > 0) problems.push(`left out ${bare(moves[gap].san)}`);
  }
  return problems;
}
