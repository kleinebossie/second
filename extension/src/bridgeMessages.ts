/**
 * Messages between the content script and the page-world bridges of both sites.
 *
 * The content script must take its constants from here. The bridge files start themselves, so
 * importing a value from one would run a second bridge that cannot see the page's objects.
 */

export const LICHESS_EVENT_TYPE = 'SECOND_LICHESS_BRIDGE_EVENT' as const;
export const CHESSCOM_EVENT_TYPE = 'SECOND_CHESSCOM_BRIDGE_EVENT' as const;

/**
 * Both sites use these. Do not rename them: after an update, a page that is still open keeps its
 * old Lichess bridge, and the new content script must be able to talk to it.
 */
export const BRIDGE_NAV_TYPE = 'SECOND_LICHESS_BRIDGE_NAV' as const;
export const BRIDGE_PING_TYPE = 'SECOND_LICHESS_BRIDGE_PING' as const;

export function targetOrigin(win: Window): string {
  const origin = win.location?.origin;
  return origin && origin !== 'null' ? origin : '*';
}

export function isSameOriginMessage(event: MessageEvent, win: Window): boolean {
  if (event.source !== win) return false;
  const winOrigin = win.location?.origin;
  return !winOrigin || winOrigin === 'null' || event.origin === winOrigin;
}
