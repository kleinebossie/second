/** Errors of the model runtime, and small helpers to wait and to give up. */

/** Waits between two tries to open a model file that another window or a virus scanner holds. */
export const DEFAULT_WIN_OPFS_RETRY_DELAYS_MS = [150, 300, 600, 1200];

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A promise that rejects `delayMs` after `signal` aborts. Call `dispose` once the race is over. */
export function rejectAfterAbort(
  signal: AbortSignal,
  delayMs = 0
): { promise: Promise<never>; dispose: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort = () => {};
  const promise = new Promise<never>((_resolve, reject) => {
    const fail = () => reject(new Error('Model loading aborted'));
    onAbort = () => {
      if (delayMs > 0) timer = setTimeout(fail, delayMs);
      else fail();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  void promise.catch(() => {});
  return {
    promise,
    dispose: () => {
      if (timer !== null) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    },
  };
}

export function isWindowsOpfsLockError(err: unknown): boolean {
  const name = (err as any)?.name || '';
  const message = String((err as any)?.message || err || '');
  return (
    name === 'NoModificationAllowedError' ||
    name === 'InvalidStateError' ||
    /NoModificationAllowedError|InvalidStateError|locked|being used by another process/i.test(message)
  );
}

export function isGpuFailureError(err: unknown): boolean {
  const name = (err as any)?.name || '';
  const message = String((err as any)?.message || err || '');
  return (
    name === 'RuntimeError' ||
    name === 'WllamaRuntimeError' ||
    /WebGPU|D3D12|DXGI|device lost|GPUOutOfMemory|TDR|\(ABORT\)|RuntimeError|timed out/i.test(
      message
    )
  );
}

/** A failed download or a full disk says nothing about the GPU. */
export function isDownloadOrStorageError(err: unknown): boolean {
  const name = String((err as any)?.name || '');
  return (
    name === 'QuotaExceededError' ||
    name === 'NoModificationAllowedError' ||
    name === 'DownloadHttpError' ||
    /Failed to fetch|HTTP \d+|NetworkError|QuotaExceededError|NoModificationAllowedError|Incomplete download|storage is full|Cannot write past|ERR_[A-Z_]+/i.test(
      String((err as any)?.message || '')
    )
  );
}

/** After one of these the WebAssembly runtime cannot be used again. */
export function isWasmCrash(err: any): boolean {
  return (
    err instanceof RangeError ||
    ['RangeError', 'RuntimeError', 'WllamaRuntimeError'].includes(err?.name) ||
    /1163217991|\(ABORT\)|RuntimeError/.test(String(err?.message ?? ''))
  );
}
