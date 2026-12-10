import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearGameStatusCache,
  detectPageType,
  evaluatePageAccess,
  FINISHED_GAME_STATUSES,
} from '../src/lock.js';

const ALPHA_NUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const gameIdArb = fc
  .array(fc.constantFrom(...ALPHA_NUM.split('')), { minLength: 8, maxLength: 8 })
  .map((chars) => chars.join(''))
  .filter((id) => !['analysis', 'training', 'bookmark', 'calendar', 'download', 'features', 'feedback', 'insights', 'marathon', 'messages', 'openings', 'password', 'patterns', 'playoffs', 'practice', 'rankings', 'register', 'security', 'settings', 'sponsors', 'streamer', 'timeline', 'trophies', 'variants', 'accounts', 'activity'].includes(id.toLowerCase()));

describe('Fair-Play Lock property-based security invariants', () => {
  beforeEach(() => {
    clearGameStatusCache();
  });

  it('NEVER allows non-Lichess/non-localhost URLs', async () => {
    const nonLichessHost = fc
      .domain()
      .filter((host) => {
        const lower = host.toLowerCase();
        return (
          lower !== 'lichess.org' &&
          !lower.endsWith('.lichess.org') &&
          lower !== 'localhost' &&
          lower !== '127.0.0.1'
        );
      });

    await fc.assert(
      fc.asyncProperty(
        nonLichessHost,
        fc.constantFrom('/analysis', '/study/AbCd1234', '/AbCd1234', '/training', '/'),
        async (host, path) => {
          const mockFetch = vi.fn();
          const res = await evaluatePageAccess(`https://${host}${path}`, mockFetch as any);
          expect(res.allowed).toBe(false);
          expect(mockFetch).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 100 }
    );
  });

  it('NEVER allows puzzle, training, storm, streak, or racer URLs', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('/training', '/puzzle', '/storm', '/streak', '/racer'),
        fc.constantFrom('', '/daily', '/12345', '/mix', '/healthy'),
        async (prefix, suffix) => {
          const mockFetch = vi.fn();
          const res = await evaluatePageAccess(`https://lichess.org${prefix}${suffix}`, mockFetch as any);
          expect(res.allowed).toBe(false);
          expect(res.pageType).toBe('puzzle');
          expect(mockFetch).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });

  it('ALWAYS fails closed on any non-finished game status', async () => {
    const nonFinishedStatus = fc
      .string({ minLength: 0, maxLength: 24 })
      .filter((s) => !FINISHED_GAME_STATUSES.has(s.toLowerCase().trim()));

    await fc.assert(
      fc.asyncProperty(gameIdArb, nonFinishedStatus, async (gameId, status) => {
        clearGameStatusCache();
        const mockFetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({ status }),
        });
        const res = await evaluatePageAccess(`https://lichess.org/${gameId}`, mockFetch as any);
        expect(res.allowed).toBe(false);
        expect(res.pageType).toBe('game');
      }),
      { numRuns: 80 }
    );
  });

  it('ALWAYS fails closed on any HTTP error status or network exception', async () => {
    await fc.assert(
      fc.asyncProperty(
        gameIdArb,
        fc.oneof(fc.integer({ min: 400, max: 599 }), fc.constant(-1)),
        async (gameId, httpStatus) => {
          clearGameStatusCache();
          const mockFetch =
            httpStatus === -1
              ? vi.fn().mockRejectedValue(new Error('network down'))
              : vi.fn().mockResolvedValue({
                  ok: false,
                  status: httpStatus,
                  headers: { get: () => null },
                });
          const res = await evaluatePageAccess(`https://lichess.org/${gameId}`, mockFetch as any);
          expect(res.allowed).toBe(false);
          expect(res.pageType).toBe('game');
        }
      ),
      { numRuns: 80 }
    );
  });

  it('detectPageType never crashes on arbitrary strings and maintains discriminated invariants', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 120 }), (raw) => {
        const det = detectPageType(raw);
        if (det.pageType === 'game') {
          expect(det.isAllowedType).toBe(true);
          expect(det.gameId).toMatch(/^[a-zA-Z0-9]{8}$/);
        } else if (det.pageType === 'analysis' || det.pageType === 'study') {
          expect(det.isAllowedType).toBe(true);
        } else {
          expect(det.isAllowedType).toBe(false);
        }
      }),
      { numRuns: 200 }
    );
  });
});
