/** The words that the coach model may use. A small model sometimes writes "roon" or "keepSaving", and then it has to try again. */

/** Every English word in the texts of the teacher, the good texts of the model and the notes. */
const WORDS = new Set(
  [
    "a abandoned about accept acceptable accepts accurate achieve achieved achieves act action active actively actually add adding address addressing adds",
    "advance advances advancing advantage after again against aggressive ahead aim aimed aiming aims air all allow allowed allowing allows almost alone",
    "along already also alternative alternatively although ambitious an anchor and annoying another answer answering answers any anymore anything anyway",
    "apart applies approach appropriate are aren't around as aside asking assist at attack attacked attacking attacks attempt attempts attract available",
    "avoid avoided avoids away awkward back backward bad balance balanced battle be because become becomes been before behind being belongs best bet better",
    "big bishop bishop's bishops bit black black'll black's block blockage blocked blocking blocks blow blowout blunder blundered blunders board both",
    "breathe breathing bring bringing brings brought but by call can can't cannot capture captured captures capturing case castle castled castles castling",
    "catch catches caught cause causing center central centralize centralized centralizes centralizing centre certain challenge challenged challenges",
    "challenging chance chances chancing change changed changes chase chased chases check checked checking checkmate checkmates checks choice choosing",
    "claim claimed claiming claims cleans clear clearer clearly clears clinical close closer collapses collapsing come comes coming competitive completely",
    "conclusion connect connected connecting connects consequence consequences consolidate constant contest continue continues contribute control",
    "controlling controls costs could could've couldn't count counter counterattack counterplay counters cover covered covers cramped create created",
    "creates creating crucial crumble crumbles crumbling crushed crushing currently damage danger dangerous day dead deal dealing dealt death decent",
    "decided decisive defend defended defending defends defense deficit definitely definitive delay delays deliver delivered delivering delivers deny",
    "desperate despite deter devastating develop developed developing development develops diagonal diagonals did didn't difficult difficulty direct",
    "directly disappears disaster do does doesn't doing don't done double doubled doubles doubling down draw drawing drawn draws drive driven",
    "drives driving due durable each early easier easily easy edge effective effectively efficient effort eight either eliminate else empty end ending",
    "endless ends enough ensure ensures enter entering entirely equal equality equalize equalizing error escape escapes especially essential essentially",
    "evade evaluation even eventually ever everything everything's exactly exchange exchanges exist exists expand expect expected exploit exploits exposed",
    "extra eye eyeing eyes faces facing failed fails fair fall falling falls far faster fastest fatal favor favorable favors feeling fetch few fewer field",
    "fight fighting fights file files final finalize finally find finds fine finish finishing fire firmly first fit fits five fix fixes flaw flee fly",
    "focused focuses follow followed following follows for force forced forceful forces forcing forever fork forking forks forward fought found four free",
    "frees from front full further gain gained gaining gains game gave get gets getting gift give given gives giving go goal goes going gone good got",
    "gotten grab grabbed grabbing grabs greedy grip ground grows guaranteed had half halt hammer hand handed handing handle handles hands hang hanging",
    "hangs happen happened happening happens harass hard harder harm's has hasn't have haven't having he's head heading held help helped helping helps here",
    "here's hide himself hinder hit hits hitting hold holds holes home hop hope hopeless hoping however huge hung hunt idea ideal if ignore ignores",
    "ignoring imbalance immediate immediately important impossible imprecise improve in inaccuracy inaccurate incorrectly increase inescapable inevitable",
    "instant instantly instead intended intending intense interesting into invade invited invites is isn't isolate isolated issue it it'd it's its itself",
    "job join jump jumping jumps just keep keeping keeps kept kick kicked kicking kicks kill killer king king's kingside knight knights lady lagging land",
    "landing lands larger lasted lasting lasts late later launch lead leading leads least leave leaves leaving led left legal less let let's lethal lets",
    "letting level life like likely limit line link little locked long longer look looking looks looming loose lose loses losing loss lost lot made main",
    "maintain maintained maintaining maintains make makes making manageable maneuver marches massive mate material material's mates mating matter maximize",
    "mean meaning means meet meets met mettle middle might minor misplaced miss missed misses missing mistake monster more most move moved moves moving",
    "much must nasty natural near necessarily necessary needed needs nets neutralized new next nine no not nothing now nowhere obvious occupies occupy",
    "occupying occurred of off offer offered offering offers okay on once one ones only onto open opened opening opens opponent opportunities opportunity",
    "opposition option optional options or order other otherwise out outpost outright over overlooks own pair passed path pathway pawn pawn's pawns",
    "perfectly permanent perpetual pick picked picking picks piece pieces pin pinned pinning pins place placed places placing plan planning plant plants",
    "play played player playing plays point position possible potential potentially precise prefer preparation prepare prepared prepares preparing press",
    "pressing pressure pressured pressures pressuring prevent preventing prevents priority probably problem problems proceed progress promote promotes",
    "promoting promotion protect protected protecting protection protects provide provides punishment purpose push pushed pushes pushing put puts putting",
    "queen queen's queens queenside question quick quickly quite rank ranks rather reach reaches reaction ready real really reason reasonable recapture",
    "recaptures recapturing receive reduce reduced regain regaining regains regardless reinforce relatively release relief remain remained remaining",
    "remains removal remove removed removes removing repeatedly replies reply replying required requires resilient resistance respond responded responding",
    "responds response rest restless restore restores restoring restrict result resulted retake retreat retreating retreats retrieve return returns rid",
    "right rim risky role rook rooks room roughly row ruin ruins run runs sacrifice sacrifices safe safely safer safety said same save saves saving scare",
    "scoop score seal second secure secured securely secures seem seize sense sensible sequence serious serves set sets setting seven seventh sharp shield",
    "shifts shot should should've shouldn't shuts side sidestep sidesteps significantly similar simple simply simultaneously since single sits sitting",
    "situation six skewer skewers slight slightly slip slow small smaller snatch snatched sneak so soft solidify solve solves some something soon sorted",
    "space spot square squares stabilize stabilizes stable stalemate stall stand staring start starting starts stay stayed staying stays steady step",
    "stepped stepping steps still stop stopped stopping stops strength strike strikes strong stronger strongest stronghold structure struggling stuck",
    "subsequent such suddenly sufficient superior support supported supporting supports sure survive swapped tactic take taken takes taking target targeted",
    "targeting targets terrifying testing than that that's the their them themselves then there there's they they'd they'll they're they've thing things",
    "third this those though threat threaten threatened threatening threatens threats three threw through throwing throws thrust tight tighten tighter time",
    "tiny to together too took total tough toward towards trade traded trades trading trap trapped trapping traps tried tries trigger trouble try trying",
    "tuck tucked tucking tucks turn turning turns two unchallenged uncomfortable uncover uncovered uncovering uncovers undefended under underpromotion",
    "unless unlike unprotected unstoppable unstopped until unwanted up upcoming use used useful uses using valid value vanishes very via viable victory",
    "vital vulnerable wait waiting walk walked walking wandering want wanted wants was wasn't waste wasting watch way we we're weak weakened weakens weaker",
    "weakness wedge well went were weren't what what's when where whereas which while white white'll white's who whole why wide will win winner winning",
    "wins with without won won't work worked working works worrying worse worth would would've wouldn't wrong yet you're zugzwang",
    "unavoidable discovered defender defenders forked skewered skewering prevented started farther future ignored indeed itself maintained never plenty reduced release time",
    "causes choose detaches discovers dual failing joins meeting shelter significant slide slides steal stealing steals strengthen strengthens thwart thwarts times triggers trigger watching",
    "activate activated activates activating battery blockade blockaded blockades blockading build building builds fianchetto fianchettoed fianchettoes fianchettoing luft storm tempo",
  ].flatMap((line) => line.split(' '))
);

const SAN_RE = /(?<![A-Za-z])(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?(?![A-Za-z0-9])/g;
const wordsOf = (text: string): string[] => text.replace(/[\u2018\u2019]/g, "'").replace(SAN_RE, ' ').match(/[\p{L}\d]+(?:'\p{L}+)?/gu) ?? [];

/** Words that are no words, also when a letter of a move or a square is lost in them. */
export function findUnknownWords(text: string, notes: string): string[] {
  const known = new Set(wordsOf(notes).map((word) => word.toLowerCase()));
  const isKnown = (word: string): boolean => /^\d+$/.test(word) || /^[a-h]$/.test(word) || word === 'I' || known.has(word.toLowerCase()) || (WORDS.has(word.toLowerCase()) && !/[a-z][A-Z]/.test(word));
  return [...new Set([...wordsOf(text).filter((word) => !isKnown(word)).map((word) => `word ${word}`), ...(/[^\x20-\x7e\u2018\u2019\u201c\u201d]/.test(text) ? ['strange sign'] : []), ...(/\b(?:on|to|at) [1-8]\b/.test(text) ? ['no square'] : [])])];
}
