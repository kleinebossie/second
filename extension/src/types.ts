/**
 * Common Engine, Lichess State, and Messaging Types for Second Extension.
 */

export interface EngineScore {
  type: 'cp' | 'mate';
  value: number;
}

export interface EnginePv {
  moves: string[];
  score: EngineScore;
}

export interface EngineEval {
  fen: string;
  pvs: EnginePv[];
  depth?: number;
  nps?: number;
  source?: 'cloud' | 'local';
}

export type PageType = 'analysis' | 'study' | 'game' | 'puzzle' | 'other';

export interface ExtensionSettings {
  level: 'beginner' | 'club';
  cloudEval: boolean;
  autoExplain: boolean;
  /** E, L and C in the panel. Missing means on. */
  singleKeyShortcuts?: boolean;
  showBoardArrows: boolean;
  completedExplanationsCount?: number;
  reviewPromptDismissed?: boolean;
  /** Explanation counts at which the review prompt was shown (at most two entries). */
  reviewPromptShownAt?: number[];
  shareIncludeAttribution?: boolean;
  /** Optional Windows WebGPU acceleration preference (undefined = auto). */
  webGpuEnabled?: boolean;
  /** Reason recorded when Windows WebGPU automatically fell back to CPU. */
  webGpuAutoDisabledReason?: string;
  /** Adapter description fingerprinted at auto-disable time. */
  webGpuAutoDisabledAdapter?: string;
}

export type BoardArrowColor = 'gold' | 'emerald' | 'coral' | 'slate';

export interface BoardArrow {
  from: string;
  to: string;
  color?: BoardArrowColor;
  opacity?: number;
}

export interface BoardSquareHighlight {
  square: string;
  color?: BoardArrowColor;
}

export interface BoardHighlightPayload {
  arrows?: BoardArrow[];
  squares?: BoardSquareHighlight[];
}

export type NavigateMoveDirection = 'prev' | 'next' | 'first' | 'last' | 'ply';
export type TabBadgeState = 'ready' | 'locked' | 'off';

export interface ApiGameData {
  moves: string[];
  whitePlayer?: string;
  blackPlayer?: string;
  opening?: string;
  initialFen?: string;
  variant?: string;
  /** The side that resigned. */
  resignedBy?: 'white' | 'black';
  /** chess.com's answer as it came in. `readChesscomGame` turns it into the fields above. */
  chesscomGame?: Record<string, any>;
}

export interface BoardPageState {
  url: string;
  pageType: PageType;
  gameId?: string;
  isAllowed: boolean;
  lockReason?: string;
  fen?: string;
  moves?: string[];
  selectedMoveSan?: string;
  selectedMoveUci?: string;
  activePly?: number;
  /**
   * SAN moves of the line currently displayed on the board, from the root
   * position through the selected move. Unlike `moves` (the game's mainline),
   * this can contain moves from a user-explored variation.
   */
  activeLine?: string[];
  /** Lichess tree path of the selected move (e.g. "a1b2"), when available. */
  activePath?: string;
  /** True when the selected move is not part of the game's mainline. */
  activeIsVariation?: boolean;
  /** The side at the bottom of the board. */
  orientation?: 'white' | 'black';
  /** The user can try other moves on this board. */
  canTryMoves?: boolean;
  resignedBy?: 'white' | 'black';
  whitePlayer?: string;
  blackPlayer?: string;
  opening?: string;
  initialFen?: string;
  variant?: string;
  timestamp: number;
}

export type ExtensionMessage =
  | { type: 'GET_PAGE_STATE' }
  | { type: 'PAGE_STATE_UPDATE'; payload: BoardPageState }
  | { type: 'HIGHLIGHT_BOARD'; payload: BoardHighlightPayload }
  | { type: 'CLEAR_BOARD_HIGHLIGHT' }
  | { type: 'NAVIGATE_MOVE'; direction: NavigateMoveDirection; ply?: number }
  | { type: 'UPDATE_TAB_BADGE'; tabId?: number; state: TabBadgeState }
  | { type: 'COMMAND_EXPLAIN_MOVE'; tabId?: number; windowId?: number; commandId?: string; /** E on the page, which the settings can turn off. */ isSingleKey?: boolean };
