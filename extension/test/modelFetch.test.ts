// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardModelDownload } from '../src/runtime/modelFetch.js';
import { MODEL_URL } from '../src/runtime/modelShards.js';
import { isDownloadOrStorageError } from '../src/runtime/runtimeErrors.js';

const original = globalThis.fetch;
const bytes = (...n: number[]) => new Uint8Array(n);

describe('model download', () => {
  let server: ReturnType<typeof vi.fn>;
  let send: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    cancelled.mockClear();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = controller;
      },
      cancel: cancelled,
    });
    server = vi.fn(async () => new Response(body, { status: 206, headers: { etag: '"x"' } }));
    globalThis.fetch = server as any;
    guardModelDownload();
    guardModelDownload();
  });
  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = original;
  });

  it('passes the answer on as it is', async () => {
    const response = await fetch(MODEL_URL, { headers: { Range: 'bytes=0-' } });
    expect([response.status, response.headers.get('etag')]).toEqual([206, '"x"']);
    send.enqueue(bytes(1, 2));
    send.enqueue(bytes(3));
    send.close();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes(1, 2, 3));
    expect(server).toHaveBeenCalledTimes(1);
  });

  it('fails when the connection goes silent, so that the download goes on with a new one', async () => {
    const reader = (await fetch(MODEL_URL)).body!.getReader();
    send.enqueue(bytes(1));
    await reader.read();
    // A slow disk reads late. That is not silence.
    await vi.advanceTimersByTimeAsync(60_000);
    const next = reader.read().catch((err) => err);
    await vi.advanceTimersByTimeAsync(29_000);
    send.enqueue(bytes(2));
    expect((await next).value).toEqual(bytes(2));

    const silent = reader.read().catch((err) => err);
    await vi.advanceTimersByTimeAsync(31_000);
    const err = await silent;
    expect(err).toBeInstanceOf(Error);
    expect(isDownloadOrStorageError(err)).toBe(true);
    expect(cancelled).toHaveBeenCalled();
  });

  it('fails when the server never answers, and stops with the signal of the download', async () => {
    let signal: AbortSignal | undefined;
    server.mockImplementation((_url: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
    });
    const silent = fetch(MODEL_URL).catch((err) => err);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(String(await silent)).toContain('Failed to fetch');
    expect(signal!.aborted).toBe(true);

    const stop = new AbortController();
    const stopped = fetch(MODEL_URL, { signal: stop.signal }).catch((err) => err);
    stop.abort();
    expect((await stopped).name).toBe('AbortError');
  });

  it('waits for the internet, and stops when the user cancels meanwhile', async () => {
    const isOnline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const answer = server.getMockImplementation()!;
    const offline = async () => {
      throw new TypeError('Failed to fetch');
    };
    server.mockImplementation(offline);
    let isDone = false;
    const waiting = fetch(MODEL_URL).finally(() => (isDone = true));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(isDone).toBe(false);
    expect(server).toHaveBeenCalledTimes(1);
    isOnline.mockReturnValue(true);
    server.mockImplementation(answer);
    window.dispatchEvent(new Event('online'));
    expect((await waiting).status).toBe(206);

    isOnline.mockReturnValue(false);
    server.mockImplementation(offline);
    const stop = new AbortController();
    const stopped = fetch(MODEL_URL, { signal: stop.signal }).catch((err) => err);
    await vi.advanceTimersByTimeAsync(10);
    stop.abort();
    expect((await stopped).name).toBe('AbortError');

    // A server that refuses is another problem
    isOnline.mockReturnValue(true);
    await expect(fetch(MODEL_URL)).rejects.toThrow('Failed to fetch');
    isOnline.mockRestore();
  });
});
