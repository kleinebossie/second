/** Practice of mistakes from earlier games. Each position opens on Lichess's analysis board. */

import { INITIAL_FEN } from 'chessops/fen';
import type { ReviewedMove } from '../core/gameReview.js';
import { dueMistakes, loadMistakes, type SavedMistake } from '../storage/mistakes.js';
import { navigateBoardMove } from './board.js';
import { samePosition } from './helpers.js';
import type { PracticeBoard } from './practice.js';
import { rememberScores } from './reviewSearch.js';
import { panel } from './state.js';

let saved: SavedMistake[] = [];
/** The last position that opened here. The next one can take its place. */
let lastOpened: ReviewedMove | null = null;
let openedTab: { id: number; url: string } | null = null;
const ANALYSIS_URL = 'https://lichess.org/analysis/standard/';

/** The ones to practice now. */
export function takeOldMistakes(limit: number): ReviewedMove[] {
  const taken = dueMistakes(saved).slice(0, limit);
  for (const { move, scores } of taken) if (scores) rememberScores(move, scores);
  return taken.map((m) => m.move);
}

export const countOldMistakes = (): number => dueMistakes(saved).length;

export async function refreshOldMistakes(): Promise<void> {
  saved = await loadMistakes();
}

/** The user keeps a game or a study that is open. An empty analysis board has nothing to lose. */
function canReplacePage(): boolean {
  const page = panel.currentPageState;
  if (page?.pageType !== 'analysis') return false;
  return !page.moves?.length || (lastOpened !== null && isOnPage(lastOpened));
}

/** True when the page is the analysis board of this position, also after a few moves on it. A study can start there too, but it would keep every try. */
export function isOnPage(move: ReviewedMove): boolean {
  const page = panel.currentPageState;
  return page?.isAllowed === true && page.canTryMoves === true && samePosition(page.initialFen ?? INITIAL_FEN, move.fenBefore);
}

/** The board of the previous question, when the user looks at another tab. With another position on it, that tab is the user's own. */
async function findOpenedTab(): Promise<number | null> {
  if (!openedTab || openedTab.id === panel.activeTabId) return null;
  const { id, url } = openedTab;
  const tab = await chrome.tabs.get(id).catch(() => null);
  return tab?.url && decodeURIComponent(tab.url).startsWith(url) ? id : null;
}

async function openPosition(move: ReviewedMove): Promise<void> {
  const { fenBefore, color } = move;
  const position = `${ANALYSIS_URL}${fenBefore.replaceAll(' ', '_')}`;
  const url = `${position}?color=${color}`;
  const isHere = panel.activeTabId !== null && canReplacePage();
  lastOpened = move;
  const known = isHere ? panel.activeTabId : openedTab && (await findOpenedTab());
  if (known !== null) await chrome.tabs.update(known, { url, active: true });
  const id = known ?? (await chrome.tabs.create({ url })).id;
  openedTab = id === undefined ? null : { id, url: position };
}

export const oldMistakesBoard: PracticeBoard = {
  isOld: true,
  showQuestion(move) {
    if (isOnPage(move)) {
      navigateBoardMove('first');
      return true;
    }
    void openPosition(move).catch((err) => console.debug('Could not open the position:', err));
    return false;
  },
  isThere: isOnPage,
  describe(move) {
    const opponent = saved.find((m) => m.move.uci === move.uci && m.move.fenBefore === move.fenBefore)?.opponent;
    return opponent ? ` (vs ${opponent})` : '';
  },
  showGame() {},
};

/** For the mistakes of the game that is under review. The user knows who that was against. */
export const separateBoard: PracticeBoard = { ...oldMistakesBoard, describe: () => '' };
