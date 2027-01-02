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

/** "Bb5 to pin that knight" needs a knight that the reader can find: its square has to be in the text already. */
function findLostTargets(text: string, notes: string, shown: string): string[] {
  const problems: string[] = [];
  const told = new RegExp(`(?:attacks|pins|blocks|protects|challenges|hits)(?: the| that| the pinned)* (queen|rook|bishop|knight|pawn) on ([a-h][1-8])[^.,]*? with (${SAN})`, 'g');
  for (const [, role, square, san] of notes.matchAll(told)) {
    const at = text.indexOf(bare(san));
    if (at < 0) continue;
    const near = new RegExp(`^\\S* (?:to|which|and|can|so it) (?:\\w+ )?(?:attacks?|pins?|blocks?|protects?|challenges?|hits?|targets?|defends?|drives?) that ${role}\\b(?! on [a-h][1-8])`).test(text.slice(at));
    if (near && !`${shown} ${text.slice(0, at)}`.includes(square)) problems.push(`which ${role}`);
    // "Black blocks it with c3"
    if (role === 'pawn' && new RegExp(`\\b(?:blocks?|blocking) (?:it|that) with ${escapeRe(bare(san))}|${escapeRe(bare(san))} to block it\\b`).test(text) && !/\bpawn\b[^.]*$/.test(text.slice(0, at)) && !text.slice(0, at).includes(square)) problems.push('blocks what');
  }
  return problems;
}

/** "It" can be one of the last things that the text named. */
const NEAR = 3;
const ROLE = 'queen|rook|bishop|knight|pawn';

/** "White plays Qb3 to save the queen, but Black just takes it with Nxh6": then "it" is the queen, and not the bishop on h6. */
function findWrongIt(text: string, notes: string): string[] {
  const problems: string[] = [];
  for (const found of text.matchAll(new RegExp(`\\b(?:tak(?:es?|ing)|grab(?:s|bing)?|hit(?:s|ting)?|attack(?:s|ing)?|pin(?:s|ning)?|challeng(?:es?|ing)|block(?:s|ing)?) it(?: back)? with (${SAN})`, 'g'))) {
    const step = new RegExp(`the (${ROLE}) on ([a-h][1-8])(?: and [^.,]*?)?(?: to the \\w+)?(?: at once)? with ${escapeRe(bare(found[1]))}(?!\\w)`).exec(notes);
    const last = [...text.slice(0, found.index).matchAll(new RegExp(`\\b(?:${ROLE}|king)\\b|${SAN}|\\b[a-h][1-8]\\b`, 'g'))].slice(-NEAR).map(([name]) => bare(name).replace(/=.$/, ''));
    if (!step || last.length === 0) continue;
    const [, role, square] = step;
    if (!last.some((name) => name === role || name.slice(-2) === square)) problems.push(`it is not the ${role}`);
  }
  return problems;
}

const MODAL_RE = /\b(?:can|could|would|should|will|must|might)(?:n't| not)?(?: just| simply| then| also| still)? (?:uncover|play|take|attack|move|trade|block|protect|defend|threaten|win|bring|get|step|develop|pin|stop|challenge|hit|save|lose|make|put|give|keep|leave|offer)s\b/;

/** Slips that can be in every kind of text. */
function findCommonSlips(text: string, notes: string, shown = ''): string[] {
  const problems: string[] = [];
  if (/<\/?\w|<\|/.test(text)) problems.push('has a tag');
  if (has(text, '\\b(?:White|Black)\'ll\\b', '\\bplays something else\\b', `\\beven if ${SAN}\\S* follows\\b`, `\\bOtherwise, ${SAN}\\S* leaves\\b`, `\\bchased by ${SAN}`, `\\bif it (?:were|was) ${SAN}`, '\\bout of the danger\\b', '\\blose it\\. ', '\\b(?:is|are) immediate\\b', '\\bqueen grab\\b', '\\bstop the exchange\\b', '\\bblocks it all\\b', `\\bresponds ${SAN}`)) problems.push('odd words');
  if (/out of danger/.test(notes) && /\b(?:puts?|putting|leaves?|leaving|is) [^.,]{0,25}\b(?:in|into) danger\b/.test(text)) problems.push('in danger');
  // "the c4 and f4 bishops are targeting each other", when one side attacks both
  if (/\beach other\b/.test(text) && !/\beach other\b/.test(`${notes} ${shown}`)) problems.push('each other');
  // "if Black leaves it there, White wins a7", when the pawn only falls after the rook went away
  if (/\bWhen the \w+ leaves,/.test(notes) && /\bleav(?:es?|ing) (?:it|the \w+|that \w+) (?:there|on|hanging)\b/.test(text)) problems.push('leaves it there');
  // "Bxh2+ to open up the king by taking that bishop"
  for (const [, role] of notes.matchAll(/gives up (?:the|a) (queen|rook|bishop|knight)/g)) if (new RegExp(`\\b(?:takes?|taking|grabs?|grabbing) (?:the|that|a) ${role}\\b`).test(text) && !new RegExp(`takes the (?:unprotected )?${role}`).test(notes)) problems.push('takes its own');
  // "stop the mate with Qc8+", when the notes have Qc8#
  for (const [, san] of text.matchAll(new RegExp(`\\b(?:mate|checkmate) with (${SAN}\\+)`, 'g'))) if (notes.includes(`${bare(san)}#`)) problems.push('mate as check');
  // "Bxf7+ is mate", when it only starts the mate: a move that mates has a #
  if (new RegExp(`${SAN}\\+ (?:is|leads to immediate) (?:check)?mate\\b(?! in\\b)`).test(text)) problems.push('check is no mate');
  // "Black can uncovers an attack"
  if (MODAL_RE.test(text) || /\bthreaten(?:s|ing)? (?:win|take|trap|play|grab)\b/.test(text)) problems.push('grammar');
  // "Kh1 to tuck it away" after a sentence about the knight
  for (const sentence of sentencesOf(text)) if (/\btuck(?:s|ing)? (?:it|them|that) away\b/.test(sentence) && !/\bking\b[^.]*\btuck/.test(sentence)) problems.push('tucks what');
  // "threatening Qc8# check", "White takes Nxb5 with Nxb5", "g3 and room for Bg2"
  if (has(text, '\\bhits with\\b', '\\bcatches it with\\b', '\\bGetting the king to safety is (?:the|a)\\b', "\\bthat's the main idea\\b", '\\bwins? them for\\b', '\\bplays it otherwise\\b', '\\ba pair of bishops\\b', '\\broom for \\S+ exists\\b', '\\bfor a moment\\b', '\\bking is gone\\b')) problems.push('odd words');
  // "White takes dxe6", "Black takes Rd8"
  if (new RegExp(`\\btak(?:es?|ing) (?:back )?(?=\\S*[KQRBNOx])${SAN}`).test(text)) problems.push('takes a move');
  problems.push(...findWrongIt(text, notes), ...findTurnedFacts(text, notes));
  // "White offers a queen trade with Qg3+", when Qg3 is no check
  for (const [named] of text.matchAll(new RegExp(`${SAN}[+#]`, 'g'))) if (!`${shown} ${notes}`.includes(named) && new RegExp(`(?<!\\w)${escapeRe(bare(named))}(?![\\w+#-])`).test(notes)) problems.push('no check');
  // "Qg4 to grab a pawn before Qxh5 comes in", when Qxh5 is what takes the pawn
  for (const [, san] of notes.matchAll(/ because (\S+) comes next/g)) if (new RegExp(`\\bbefore ${escapeRe(bare(san))}`).test(text)) problems.push('before its own move');
  // "d4 keeps White clearly better and loses the exchange after Ree2"
  if (/\b(?:better|winning|equal) and loses\b/.test(text)) problems.push('who loses');
  if (/# check\b|#mate\b/.test(text)) problems.push('mate as check');
  // "White's best response is Nxd5, but it's not the strongest"
  if (/\bbest (?:reply|response|answer|move|option) is \S+, but (?:it's|it is|that's) not the (?:strongest|best)\b/.test(text)) problems.push('best is not best');
  // "After Bd5, the queen is attacked and will be lost", when a rook falls
  for (const [, role] of text.matchAll(/\b(queen|rook|bishop|knight)\b[^.,;]*?\b(?:is|will be|gets|would be) lost\b/g)) if (!new RegExp(`\\b(?:loses?|wins?|win|costs|takes?|traps|gives up) [^.]*?\\b${role}\\b`).test(notes)) problems.push('lost what');
  // "which leaves Black with doubled pawns that can't castle later", "which is pinned cannot take it"
  if (/\b(?:pawns?|queen|rook|bishop|knight) that (?:can't|cannot|can no longer) castle\b|\bis pinned (?:can't|cannot)\b/.test(text)) problems.push('grammar');
  if (new RegExp(`\\b(?:takes?|taking|hits?|wins?|grabs?) (?=\\S*[KQRBNOx])${SAN}[+#]? with\\b`).test(text)) problems.push('takes a move');
  if (new RegExp(`${SAN}[+#]? and room\\b`).test(text) || /\band then prepares\b/.test(text)) problems.push('grammar');
  // "takes the knight that attacks the rook" is not "to attack the rook"
  for (const [, role] of notes.matchAll(/takes the \w+ on [a-h][1-8] that attacks the (\w+)/g)) if (new RegExp(`\\bto (?:harass|attack|hit|target|pressure|threaten) the ${role}\\b`).test(text) && !new RegExp(`(?<!that )attacks the ${role}`).test(notes)) problems.push('attack turned around');
  if (/\bblunder that keeps\b|\bmistake that keeps\b/.test(text)) problems.push('mistake that helps');
  problems.push(...findLostTargets(text, notes, shown));
  if (/\bcastles (?:with )?O-O/.test(text)) problems.push('castles twice');
  if (/\b(?:grab|take|win|pick up)s? both\b/.test(text) && !/ both\b/.test(notes)) problems.push('takes both');
  if (/\btak(?:es?|ing) (?:the|that) [a-h][1-8] square\b(?! away)/.test(text)) problems.push('takes a square');
  // "Black takes with Rd8" about a move that takes the open file
  if (/\b(?:takes?|taking|took|grabs?)(?: back)?(?: on [a-h][1-8]| it)? with (?:[KQRBN][a-h]?[1-8]?)?[a-h][1-8](?!\w)/.test(text)) problems.push('takes nothing');
  if (/towards the (?:white|black) king/.test(notes) && !/attacks the king/.test(notes) && /\battack(?:s|ing)? the (?:white |black )?king\b/.test(text)) problems.push('attacks the king');
  for (const [, san] of text.matchAll(new RegExp(`\\boffer(?:s|ing)? (?:a|the) (?:\\w+ )?trade with (${SAN})`, 'g'))) if (/ trade with /.test(notes) && !new RegExp(` trade with ${escapeRe(bare(san))}(?!\\w)`).test(notes)) problems.push('wrong offer');
  if (/offers a queen trade/.test(notes)) for (const [, san] of text.matchAll(new RegExp(`\\btrad(?:e|es|ing) queens with (${SAN})`, 'g'))) if (new RegExp(`offers a queen trade with ${escapeRe(san)}`).test(notes)) problems.push('trade is only offered');
  // "threatens Rd5 to win a pawn", when Rd5 wins a rook for a pawn
  const price = /\bwins? (?:a|an|the) (?:queen|rook|bishop|knight|exchange)(?: and [^.,]*?)? for (a|two|three) (pawns?|bishop|knight|rook)\b/.exec(notes);
  const isPriceWon = (from: string): boolean => new RegExp(`\\b(?:win(?:s|ning)?|grab(?:s|bing)?|pick(?:s|ing)? up) ${price![1]} ${price![2]}\\b(?! (?:and|or)\\b)`).test(from);
  if (price && isPriceWon(text) && !isPriceWon(notes) && !new RegExp(`takes (?:the|an?)(?: unprotected)? ${price[2]}\\b`).test(`${shown} ${notes}`)) problems.push('wins the price');
  if (has(text, '\\b(?:get away the|for clear advantage|bes?t they can (?:answer|do) with|to only be|only good option to take|main issue|keep fighting|lets in a (?:check)?mate)\\b', '\\bthe away\\b', '\\ba (?:active|open|extra|attack|even|equal|advantage|exchange|empty|outpost|attacked|immediate|undefended|unprotected|easy|early)\\b(?! (?:file|diagonal|line|trade|position|pawn|rook|bishop|queen|king|game|move))', '\\b(?:hits|attacks) them\\b', '\\bgame over\\b')) problems.push('odd words');
  // "Bxd5. black takes", "Black plays Nxe5 and Black takes"
  if (/[.!?] (?![a-h]x)[a-z]{3,}/.test(text) || new RegExp(`\\b(White|Black) (?:plays|takes with) ${SAN}[+#]? and \\1 (?:takes|plays)\\b`).test(text)) problems.push('grammar');
  // "White plays Rd8# is the end of it", "White follows up with Rd8# is the end"
  if (new RegExp(`\\b(?<!if |once |when |after |what )(?:White|Black) (?:plays|(?:takes|follows(?: up)?) with) ${SAN}[+#]? is\\b`, 'i').test(text)) problems.push('grammar');
  // "kept White only clearly better", and "Developing those two minor pieces while playing b5 is a mistake"
  if (/\bonly (?:clearly|much) better\b/.test(text)) problems.push('odd words');
  if (/help development/.test(notes) && /\bDeveloping [^.]*\bis an? (?:\w+ )?(?:mistake|inaccuracy|blunder)\b/.test(text)) problems.push('blames the development');
  // "White takes with Qxg6+ using Qf7"
  if (new RegExp(`${SAN}[+#]? using ${SAN}`).test(text)) problems.push('two moves');
  // An attack does not "allow" the queen to leave
  if (/\b(?:which allows|allowing) (?:White|Black) to play\b/.test(text) && !/\b(?:allows|lets|room for)\b/.test(notes)) problems.push('allows nothing');
  const victim = /The (\w+) on [a-h][1-8] was already under attack/.exec(notes)?.[1];
  if (victim && new RegExp(`\\b${victim}(?: on [a-h][1-8])? was already (?:targeting|attacking|hitting)\\b`).test(text)) problems.push('attack turned around');
  for (const [, square] of notes.matchAll(/ back to ([a-h][1-8])/g)) if (text.includes(`from ${square}`)) problems.push('from where');
  // "with Qd5 starting Ka4": only the move after "starting with" starts it
  const starts = new RegExp(`starting with (${SAN})`).exec(notes)?.[1];
  if (starts && (/\bstarting from\b/.test(text) || new RegExp(`\\bstarting (?!with\\b|${escapeRe(bare(starts))})${SAN}`).test(text))) problems.push('starts with another');
  // "the c5 pawn, which Black takes with Qxg5"
  for (const [, square, san] of text.matchAll(new RegExp(`\\b([a-h][1-8]) (?:${ROLE}), which [^.,]*?\\btakes with (\\S*x[a-h][1-8])`, 'g'))) if (!san.endsWith(square)) problems.push('takes another');
  // "Black takes with Nxe5, Black plays Nxe5"
  if (new RegExp(`\\b(White|Black) (?:takes|plays)(?: back)? (?:with )?${SAN}[+#]?, \\1 (?:takes|plays)\\b`).test(text)) problems.push('same side twice');
  if (has(text, "\\bthey's\\b", '\\bdrives? out with\\b', '\\btakes? on the (?:queen|rook|bishop|knight|pawn)\\b', '\\bleaves (?:White|Black) to\\b', '[+#] check\\b', '\\beyeing the opportunity\\b', '\\bbetter, but \\S+ is the best reply\\b', '\\b(?:lets|allows) (?:White|Black)(?: to)? stay better\\b')) problems.push('odd words');
  // "room for the Kf2", "harder for g5"
  if (new RegExp(`\\bfor the [KQRBN][a-h1-8x]*[a-h][1-8]|\\bharder for ${SAN}`).test(text)) problems.push('odd words');
  if (/\b(?:is|makes?\b[^.,]*) difficult\b|\bhinder/.test(text) && !/difficult|hinder|harder/.test(notes)) problems.push('not in the notes');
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

/** Slips about who takes what, who attacks what, and who was already better. */
function findTurnedFacts(text: string, notes: string): string[] {
  const problems: string[] = [];
  // "Rxf2 to take the queen with Kxf2", when Kxf2 takes the rook
  for (const [, role, back] of notes.matchAll(new RegExp(`takes the (?:unprotected )?(${ROLE}) on [a-h][1-8](?: with ${SAN})?, and (?:White|Black) takes back with (${SAN})`, 'g'))) {
    // Both sides can take with a move of the same name
    if (movesOf(notes).filter((san) => san === bare(back)).length > 1) continue;
    if (new RegExp(`\\b(?:takes?|taking|grabs?|wins?) (?:the|that|a) ${role}(?: on [a-h][1-8])? with ${escapeRe(bare(back))}(?!\\w)`).test(text)) problems.push(`${bare(back)} takes another piece`);
  }
  // "Nxd4 to harass that c2 pawn", when Nxd4 takes the knight that attacks it
  for (const [, square] of notes.matchAll(/takes the \w+ on [a-h][1-8] that attacks the \w+ on ([a-h][1-8])/g)) if (new RegExp(`\\bto (?:harass|attack|hit|target|pressure|threaten|eye) [^.,]{0,14}\\b${square}\\b`).test(text)) problems.push(`attacks its own ${square}`);
  // "Bh6 to drive the bishop away", when that is the bishop that moves
  for (const [, role] of notes.matchAll(new RegExp(`moves the (${ROLE}) out of danger`, 'g'))) if (!new RegExp(`(?:attacks|chases away|drives away|challenges) the ${role}`).test(notes) && new RegExp(`\\b(?:drive|chase|kick|push)s? (?:the|that) ${role} away\\b`).test(text)) problems.push(`drives away its own ${role}`);
  // "kept White better instead of losing", "allowing White to stay clearly better" from an equal position
  if (/\bbetter,? (?:instead of|rather than|and not) losing\b/.test(text)) problems.push('better or losing');
  if (/keeps the position about equal/.test(notes) && /\b(?:allow|let)(?:s|ing|ting)? (?:White|Black) (?:to )?(?:stay|remain|keep)\b/.test(text)) problems.push('stays what it was not');
  for (const [, side] of text.matchAll(/\b(White|Black) (?:to )?takes? the lead\b/g)) if (new RegExp(`${side} would (?:still )?be (?:clearly |slightly )?(?:better|winning)|keeps ${side} `).test(notes)) problems.push(`${side} had the lead`);
  return problems;
}

const LATER_RE = /\b(?:later|eventually|soon|will|would|leads?|leading|then|allow(?:s|ing)?|lets?|letting|gets?|leav(?:es|ing)|ends? up|once|after)\b/i;
/** What only happens a few moves later, in the notes and in the text. */
const LATER_FACTS: [RegExp, RegExp][] = [
  [/ controls the centre with/, /\bcontrol\w*\b[^.]*\bcent(?:er|re)\b|\bcent(?:er|re)\b[^.]*\bcontrol/],
  [/ isolated pawn/, /\bisolated\b/],
  [/ passed pawn/, /\bpassed pawn\b/],
  [/ are pushed back/, /\bpushed back\b/],
];

/** Things that are true a few moves later, or for the other side, told as if they are true now. */
function findWrongMoment(text: string, { san, source }: Pick<CoachInput, 'san' | 'source'>): string[] {
  const problems: string[] = [];
  const later = [...source.matchAll(/(?:and later|Later,) [^.]*/g)].map(([part]) => part).join(' ');
  for (const [fact, said] of LATER_FACTS) {
    if (!fact.test(later) || fact.test(source.replace(later, ''))) continue;
    // "After a6, White controls the center": the played move is not what it takes
    for (const sentence of sentencesOf(text)) if (said.test(sentence) && (!LATER_RE.test(sentence.replace(new RegExp(`\\bafter ${escapeRe(bare(san))}\\S*`, 'i'), '')) || /\b(?:is|are) [^.]*\bnow\b/.test(sentence))) problems.push('later as now');
  }
  // "After Qxe6, if White plays Qd3, Be2 forks": Be2 needs Qd3 first
  const [, best, first, answer] = new RegExp(`After (\\S+), if (?:White|Black) (?:plays|takes [^.]*? with) (\\S+?), (${SAN})`).exec(source) ?? [];
  const sentence = answer ? sentencesOf(text).find((part) => movesOf(part).includes(bare(answer))) : undefined;
  if (sentence) {
    const isTold = bare(first) !== bare(best) && movesOf(sentence).includes(bare(first));
    if (!isTold && !/\b(?:if|when|once) (?:White|Black|they|it|that)\b|\bsince\b|\bbecause\b|\bthen\b|\(|\btakes? back\b|\brecapture/.test(sentence)) problems.push(`no condition for ${bare(answer)}`);
  }
  // "Black's best response is Nxf2 to fork their own rooks"
  if (/\b(?:fork|skewer|attack|hit|target|pin|trap)\w* (?:both )?(?:their|its|his|her) own\b/.test(text)) problems.push('own pieces');
  const [, side, reply] = new RegExp(`(White|Black)'s best reply is (${SAN})`).exec(source) ?? [];
  for (const [, other, move] of text.matchAll(new RegExp(`(White|Black)'s best (?:reply|response|answer|move|option|try|bet|attempt) (?:is|was) (${SAN})`, 'g'))) if (reply && bare(move) === bare(reply) && other !== side) problems.push('reply of the wrong side');
  if (/\bbetter than before\b/.test(text)) problems.push('better than before');
  // "Bb4+ lets White stay winning", when Black was winning
  if (/ is now (?:winning|clearly better|slightly better)/.test(source) && /\b(?:lets?|letting|allow(?:s|ing)?) (?:White|Black) (?:to )?(?:stay|remain|keep) (?:winning|better|clearly|slightly)/.test(text)) problems.push('stays what it was not');
  // "e5 would allow d4 only after e4", "the rook and pawn on a8", "Qxd8+ after the rook is gone"
  if (new RegExp(`\\ballow(?:s|ed|ing)? ${SAN} only after\\b`).test(text)) problems.push('order turned around');
  if (/\band (?:the |a )?pawn on [a-h][18]\b/.test(text)) problems.push('pawn on the last row');
  if (/\bafter the (?:queen|rook|bishop|knight|pawn) is gone\b|\bmaterial piece\b|\bthe eyes?\b|\b(?:gets?|wins?|takes?|picks? up) [^.,]* for them\b/.test(text)) problems.push('odd words');
  // "hits the pawn on d5 with a pawn break" does not break down that pawn
  if (/ pawn break\b/.test(source) && /\bbreak(?:s|ing)? (?:down|off|apart|away|up)\b/.test(text)) problems.push('wrong break');
  if (/ together with the /.test(source) && /\bboth the \w+ and the pawn\b/.test(text)) problems.push('wrong partner');
  // O-O is the short one
  if (san.startsWith('O-O') && (san.startsWith('O-O-O') ? /\bshort castl|\bkingside castl|\bcastl\w* (?:short|kingside)/i : /\blong castl|\bqueenside castl|\bcastl\w* (?:long|queenside)/i).test(text)) problems.push('wrong castling');
  // The better move leaves the other side clearly better, which is less than winning
  const [, ahead] = /although (White|Black) is still (?:clearly|slightly) better/.exec(source) ?? [];
  if (ahead && new RegExp(`\\bbetter\\b[^.]*, (?:but|though|although|even if) ${ahead} is still (?:clearly )?winning\\b`).test(text)) problems.push('standing of best');
  return problems;
}

/** Reasons that need two steps are easy to turn around: "since the pawn can't take back, the rook will fall". */
function findTurnedReasons(text: string, { bestSan, source }: Pick<CoachInput, 'bestSan' | 'source'>): string[] {
  const problems: string[] = [];
  const best = bare(bestSan ?? '');
  const guard = /cannot take back, because the (\w+) on \w\d would fall/.exec(source);
  if (guard) {
    const back = /\b(?:tak(?:e|ing) (?:it )?back|recaptur\w+)\b/.exec(text);
    const isTold = back !== null && new RegExp(`\\b(?:because|since|or|without|as)\\b[^.]*\\b${guard[1]}\\b`).test(text.slice(back.index).split('.')[0]);
    if (back ? !isTold : new RegExp(`\\b${guard[1]}\\b[^.]*\\b(?:falls?|falling|drops?|hangs?|lost)\\b`).test(text)) problems.push('take back turned around');
    // The pawn cannot take back after the better move, and not after the reply
    const isBetter = new RegExp(`(?:best move is|better move) ${escapeRe(best)}`).test(source.slice(0, guard.index).split(/(?<=\.) /).at(-2) ?? '');
    if (back && isBetter && !text.slice(0, back.index).includes(best)) problems.push('take back in the wrong line');
  }
  if (/After \S+, \S+ loses /.test(source) && /\b(?:That|This) (?:(?:would(?:'ve| have)?|could(?:'ve| have)?|just) )?(?:lost|loses?)\b/.test(text)) problems.push('that loses');
  if (/cannot take [^.]*, because \S+ wins/.test(source) && /\b(?:because|since|as) (?:it|that|this) (?:just |simply )?(?:wins|would win)\b/.test(text)) problems.push('who wins');
  // The rook that stayed on f1 protects the queen, and not the better move Rae1
  const protector = /can take the \w+, because the \w+ on (\w\d) protects/.exec(source)?.[1];
  if (protector && !best.includes(protector) && /\b(?:by|while|and) (?:protecting|defending|guarding)\b|\b(?:because|since|as) it (?:protects|defends|guards)\b|\bto (?:protect|defend|guard)\b/.test(text)) problems.push('who protects');
  const reply = bare(/best reply is (\S+?)[,.](?= |$)/.exec(source)?.[1] ?? '');
  if (reply && new RegExp(`${escapeRe(reply)}(?!\\w)[^.]*\\bbut (?:it|that)(?:'s| is) not (?:the|a) `).test(text)) problems.push('best reply doubted');
  if (/without enough protection/.test(source) && /\b(?:un(?:protected|defended|guarded)|hanging|no protection|not protected)\b/.test(text)) problems.push('protected once');
  const unanswered = /cannot answer (\S+) with (\S+?)[,.](?= |$)/.exec(source);
  if (unanswered && text.includes(` ${unanswered[2]}`) && !/\b(?:can't|cannot|can no longer|couldn't|could not|no longer|unable|stops?|prevents?|without)\b/.test(text)) problems.push('answer turned around');
  if (/pushes the pawns towards the/.test(source) && !/\bpush/.test(text)) problems.push('lost the pawns');
  if (/\bking for the pawns\b|\bneeds to be used\b|\beven then\b/.test(text)) problems.push('odd words');
  return problems;
}

/** Slips in the short text about a move or a position. */
export function findShortSlips(text: string, { side, san, bestSan, source, isPosition }: CoachInput): string[] {
  const problems = [...findCommonSlips(text, source), ...findWrongMoment(text, { san, source }), ...findTurnedReasons(text, { bestSan, source })];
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
  // "White takes back with Bxd6 and follows up with Qxd6+", which is Black's move
  const next = new RegExp(`\\b${side === 'White' ? 'Black' : 'White'}\\b[^.]*${SAN}[^.]*\\band (?:then )?(?:follows? up|continues?|goes on)\\b[^.]*?(${SAN})`).exec(text)?.[1];
  if (next && !new RegExp(`(?:follow with|because) ${escapeRe(bare(next))}`).test(source)) problems.push('two moves');
  // "Bb4 is a blunder, whereas Black would be better with that move"
  const unclear = /\bwould\b[^.]* with (?:that|this) move\b/.exec(text);
  if (unclear && movesOf(text.slice(0, unclear.index)).at(-1) === bare(san)) problems.push('which move');
  // "Take the knight to stay in the game", when that wins
  if (new RegExp(`${side} is (?:\\w+ )?winning|keeps ${side} (?:clearly better|winning)`).test(source) && /\bstay(?:s|ing)? in the game\b/.test(text)) problems.push('only survives');
  // "d4, which would lose the exchange", when the reply loses it
  if (bestSan && new RegExp(`After ${escapeRe(bare(bestSan))}[+#]?, \\S+ loses`).test(source) && new RegExp(`${escapeRe(bare(bestSan))}[^.]*\\b(?:which|that) (?:would lose|loses)\\b`).test(text)) problems.push('who loses');
  // "White can just take on b2 with Rxb2", when Black does that
  for (const [, owner, san] of source.matchAll(/lets (White|Black) play [^.]*? and then takes [^.]*? with (\S+?)[ .,]/g)) if (new RegExp(`\\b${owner === 'White' ? 'Black' : 'White'}(?: \\w+){0,3} takes?\\b[^.,]*with ${escapeRe(bare(san))}`).test(text)) problems.push(`side of ${bare(san)}`);
  if (/because it loses/.test(source) && !/miss/.test(source) && /\bmiss(?:es|ed)? (?:a|the) (?:\w+ )?(?:chance|opportunity)\b/.test(text)) problems.push('loss as chance');
  if (/\bmiss/.test(source) && /That's why (?:White|Black) is (?:still )?winning/.test(text)) problems.push('wrong cause');
  for (const [, worse] of text.matchAll(/\b(White|Black)\b[^.,]* worse\b/g)) if (new RegExp(`\\b${worse} (?:is|would be|was)(?: now| still| only)*(?: slightly| clearly)? (?:better|winning)|keeps? ${worse}|${worse} is (?:still|now|only)`).test(source) && !new RegExp(`${worse === 'White' ? 'Black' : 'White'} (?:is|would be|still)[^.,]* (?:better|winning)`).test(source)) problems.push(`${worse} is not worse`);
  // "Ne2, forbidding Qxa6 from taking the queen", when Qxa6 answers the reply
  for (const [, reply, taker] of source.matchAll(new RegExp(`After (${SAN})[+#]?, (?:White|Black) loses [^.]*? to (${SAN})`, 'g'))) {
    const at = text.indexOf(bare(taker));
    if (at >= 0 && !text.includes(bare(reply))) problems.push(`lost ${bare(reply)}`);
    if (new RegExp(`\\b(?:forbid|prevent|stopp?)(?:s|ding|ing)? ${escapeRe(bare(taker))}`).test(text)) problems.push('allows, not stops');
  }
  if (isPosition) return problems;
  if (new RegExp(`\\b${side} wants to [^.,]{0,25}${own}(?!\\w)`).test(text)) problems.push('played as a wish');
  if (bestSan && bare(bestSan) !== bare(san) && new RegExp(`\\bif (?:they|White|Black)(?: had|'d) (?:just |only )?played ${own}(?!\\w)`, 'i').test(text)) problems.push('played as better');
  return problems;
}

/** Slips in the longer text, which tells a line of moves. */
export function findNextSlips(text: string, source: string, walks: Walk[]): string[] {
  const notes = walks.map((walk) => walk.text).join(' ');
  const problems = findCommonSlips(text, notes, source);
  if (has(text, ...EMPTY_AIMS) && !(/pressure/.test(notes) && /pressure on/.test(text))) problems.push('empty aim');
  // "Black steps out with Kf8", of what?
  for (const { index } of text.matchAll(/\bsteps? out with K/g)) if (!/\bcheck/.test(text.slice(0, index))) problems.push('steps out of what');
  if (/(?<!\bof (?:the |that |a )?)\bcheck(?:s|ing)?(?: again| back)? with K[a-h1-8x]/.test(text)) problems.push('king gives check');
  // "Black plays f5", when the move is fxe5
  for (const [, square] of text.matchAll(/\b(?:plays|pushes|with) ([a-h][1-8])\b(?![-'’]| pawn)/g)) if (!walks.some(({ moves }) => moves.some(({ san }) => bare(san) === square)) && !new RegExp(`(?:plays?|with|prepares|for|playing) ${square}(?!\\w)`).test(`${source} ${notes}`)) problems.push(`no move ${square}`);
  // "leading to Bh4" is no reason
  if (new RegExp(`\\bleading to (?:${SAN}|(?:White|Black) (?:playing|taking))`).test(text)) problems.push('leading to a move');
  for (const [, san] of text.matchAll(new RegExp(`\\btr(?:y|ies|ied) to (?:push|play) (${SAN})`, 'g'))) if (!walks.some(({ moves }) => moves.some((move) => bare(move.san) === bare(san)))) problems.push('invented try');
  if (/\bcan later\b/.test(text)) problems.push('invented time');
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
  if ([...new Set(told)].some((san) => countIn(told, san) === 1 && (text.match(new RegExp(`\\b(?:plays?|with) ${escapeRe(san)}(?![\\w-])`, 'g')) ?? []).length >= 2)) problems.push('told twice');
  // "allows Black to move the king", when White's own f3 makes that room
  for (const [, side] of notes.matchAll(/(White|Black) plays \S+, which makes room for K/g)) if (new RegExp(`\\b(?:giv(?:es|ing)|allow(?:s|ing)|lett?(?:s|ing)) ${side === 'White' ? 'Black' : 'White'}\\b[^.,]*\\bking\\b`).test(text)) problems.push('room for the other');
  // The moves of a line keep their order
  const all = walks.flatMap(({ moves }) => moves.map(({ san }) => bare(san)));
  for (const { moves } of walks) {
    const names = moves.map(({ san }) => bare(san));
    const order = [...text.matchAll(new RegExp(`\\b(?:plays?|responds with|back with) (${SAN})`, 'g'))].map(([, san]) => bare(san)).filter((san) => names.includes(san) && countIn(all, san) === 1 && countIn(said, san) === 1);
    // "Black trades with Qxg3+ after Kxg3"
    for (const [, late, early] of text.matchAll(new RegExp(`\\bwith (${SAN})[+#]? after (${SAN})`, 'g'))) {
      const [a, b] = [names.indexOf(bare(late)), names.indexOf(bare(early))];
      if (a >= 0 && b > a && countIn(all, bare(late)) === 1 && countIn(all, bare(early)) === 1) problems.push('wrong order');
    }
    if (order.some((san, i) => i > 0 && names.indexOf(san) < names.indexOf(order[i - 1]))) problems.push('wrong order');
  }
  // A move that is left out between two others makes the next one impossible to follow
  for (const { moves } of walks) {
    const said = moves.map(({ san }) => new RegExp(`(?<!\\w)${escapeRe(bare(san))}(?!\\w)`).test(text) || text.includes(`to ${bare(san).slice(-2)}`));
    const [from, to] = [said.indexOf(true), said.lastIndexOf(true)];
    const gap = said.findIndex((isSaid, i) => !isSaid && i > from && i < to);
    if (gap > 0) problems.push(`left out ${bare(moves[gap].san)}`);
  }
  return problems;
}
