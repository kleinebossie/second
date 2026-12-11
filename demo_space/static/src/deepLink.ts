/**
 * Client-side hash deep-link parser and builder for the Second Static Demo Space.
 *
 * Supported formats:
 * - #preset=test_301
 * - #fen=<FEN>&move=<UCI-or-SAN>&level=club&detail=short
 */

export type DemoLevel = 'beginner' | 'club';
export type DemoDetail = 'short' | 'long';

export interface DeepLinkState {
  preset?: string;
  fen?: string;
  move?: string;
  level?: DemoLevel;
  detail?: DemoDetail;
}

export function parseDeepLinkHash(rawHash: string): DeepLinkState | null {
  const cleaned = rawHash.trim().replace(/^[#?]+/, '');
  if (!cleaned) return null;

  const params = new URLSearchParams(cleaned);
  const preset = params.get('preset')?.trim() || undefined;
  const fen = params.get('fen')?.trim() || undefined;
  const move = params.get('move')?.trim() || undefined;
  const rawLevel = params.get('level')?.trim().toLowerCase();
  const rawDetail = params.get('detail')?.trim().toLowerCase();

  const level: DemoLevel | undefined =
    rawLevel === 'beginner' || rawLevel === 'club' ? rawLevel : undefined;
  const detail: DemoDetail | undefined =
    rawDetail === 'short' || rawDetail === 'long' ? rawDetail : undefined;

  if (!preset && !fen) return null;

  return {
    ...(preset ? { preset } : {}),
    ...(fen ? { fen } : {}),
    ...(move ? { move } : {}),
    ...(level ? { level } : {}),
    ...(detail ? { detail } : {}),
  };
}

export function buildDeepLinkHash(state: DeepLinkState): string {
  const parts: string[] = [];

  if (state.preset) {
    parts.push(`preset=${encodeURIComponent(state.preset)}`);
  } else if (state.fen) {
    parts.push(`fen=${encodeURIComponent(state.fen)}`);
    if (state.move) {
      parts.push(`move=${encodeURIComponent(state.move)}`);
    }
  } else {
    return '';
  }

  if (state.level) {
    parts.push(`level=${encodeURIComponent(state.level)}`);
  }
  if (state.detail) {
    parts.push(`detail=${encodeURIComponent(state.detail)}`);
  }

  return `#${parts.join('&')}`;
}
