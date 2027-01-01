/**
 * Messages between the content script and the page-world bridges of both sites.
 */

export const LICHESS_EVENT_TYPE = 'SECOND_LICHESS_BRIDGE_EVENT' as const;
export const CHESSCOM_EVENT_TYPE = 'SECOND_CHESSCOM_BRIDGE_EVENT' as const;

/**
 * Both sites use these. Do not rename them: after an update, a page that is still open keeps its
 * old Lichess bridge, and the new content script must be able to talk to it.
 */
export const BRIDGE_NAV_TYPE = 'SECOND_LICHESS_BRIDGE_NAV' as const;
export const BRIDGE_PING_TYPE = 'SECOND_LICHESS_BRIDGE_PING' as const;

/** Asks the chess.com board to draw these arrows and squares itself, instead of the ones from the last request. */
export const BRIDGE_MARK_TYPE = 'SECOND_CHESSCOM_BRIDGE_MARK' as const;

export interface BoardMarks {
  arrows: { from: string; to: string; color: string }[];
  squares: { square: string; color: string; opacity: number }[];
}

export function targetOrigin(win: Window): string {
  const origin = win.location?.origin;
  return origin && origin !== 'null' ? origin : '*';
}

export function isSameOriginMessage(event: MessageEvent, win: Window): boolean {
  if (event.source !== win) return false;
  const winOrigin = win.location?.origin;
  return !winOrigin || winOrigin === 'null' || event.origin === winOrigin;
}
