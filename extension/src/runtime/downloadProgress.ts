/** Turns the byte counts of wllama into a percentage, a speed and a time that is left. */

import type { ModelConfig } from './modelMetadata.js';
import type { PartialDownloadInfo } from './platform.js';

export interface ModelDownloadProgress {
  phase: 'idle' | 'downloading' | 'loading' | 'ready' | 'error';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  message: string;
  bytesPerSec?: number;
  etaSeconds?: number;
}

/** Bytes that an earlier, unfinished download left on the disk. */
export type SavedDownload = Pick<PartialDownloadInfo, 'completeBytes' | 'resumableBytes'>;

export type ProgressCallback = (progress: ModelDownloadProgress) => void;

export function createDownloadProgress(
  config: ModelConfig,
  saved: SavedDownload | undefined,
  emit: ProgressCallback
): (bytes: { loaded: number; total: number }) => void {
  const downloadStartMs = Date.now();
  let lastSampleTimeMs = downloadStartMs;
  let lastSampleBytes = 0;
  let emaBytesPerSec = 0;

  // wllama leaves out finished shards, and counts the saved start of an unfinished shard at once.
  // Add the first to the progress, and keep the second out of the speed.
  const savedShardBytes = saved?.completeBytes ?? 0;
  const savedPartBytes = saved ? saved.resumableBytes - saved.completeBytes : 0;

  return ({ loaded: reported, total }: { loaded: number; total: number }) => {
    const loaded = total > 0 ? Math.min(total, reported + savedShardBytes) : reported;
    const received = Math.max(0, reported - savedPartBytes);
    const rawPct = total > 0 ? Math.round((loaded / total) * 95) : 0;
    const pct = Math.min(95, Math.max(0, rawPct));
    const loadedMB = (loaded / (1024 * 1024)).toFixed(1);
    const totalMB = total > 0 ? (total / (1024 * 1024)).toFixed(1) : `${config.approxSizeMB}`;
    const effectiveTotal = total || config.approxSizeMB * 1024 * 1024;

    const nowMs = Date.now();
    const dtSec = (nowMs - lastSampleTimeMs) / 1000;
    const deltaBytes = received - lastSampleBytes;
    if (deltaBytes > 0 && dtSec >= 0.1) {
      const instantBps = deltaBytes / dtSec;
      emaBytesPerSec =
        emaBytesPerSec > 0 ? emaBytesPerSec * 0.65 + instantBps * 0.35 : instantBps;
      lastSampleTimeMs = nowMs;
      lastSampleBytes = received;
    } else if (received > 0 && emaBytesPerSec === 0) {
      const totalElapsedSec = (nowMs - downloadStartMs) / 1000;
      if (totalElapsedSec >= 0.05) {
        emaBytesPerSec = received / totalElapsedSec;
      }
    }

    const bytesPerSec =
      emaBytesPerSec > 0 && Number.isFinite(emaBytesPerSec)
        ? Math.round(emaBytesPerSec)
        : undefined;
    const etaSeconds =
      bytesPerSec && bytesPerSec > 0 && effectiveTotal > loaded
        ? Math.max(0, Math.round((effectiveTotal - loaded) / bytesPerSec))
        : undefined;

    emit({
      phase: 'downloading',
      percent: pct,
      loadedBytes: loaded,
      totalBytes: effectiveTotal,
      message: `Downloading model weights: ${pct}% (${loadedMB} / ${totalMB} MB)`,
      ...(bytesPerSec !== undefined ? { bytesPerSec } : {}),
      ...(etaSeconds !== undefined ? { etaSeconds } : {}),
    });
  };
}
