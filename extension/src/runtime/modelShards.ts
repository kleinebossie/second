/**
 * Canonical shard URLs for Second local models, at a fixed version tag.
 * Kept in a zero-dependency module so both `modelMetadata.ts` and `platform.ts`
 * share a single source of truth without circular imports.
 */
export const MODEL_VERSION = '1.2';

export const MODEL_SHARDS = {
  '2B': [
    'https://huggingface.co/joebos/Second-1.2-2B-GGUF/resolve/v1.2.0/Second-1.2-2B-Q4_K_M-00001-of-00003.gguf',
    'https://huggingface.co/joebos/Second-1.2-2B-GGUF/resolve/v1.2.0/Second-1.2-2B-Q4_K_M-00002-of-00003.gguf',
    'https://huggingface.co/joebos/Second-1.2-2B-GGUF/resolve/v1.2.0/Second-1.2-2B-Q4_K_M-00003-of-00003.gguf',
  ],
  '0.8B': [
    'https://huggingface.co/joebos/Second-1.2-0.8B-GGUF/resolve/v1.2.0/Second-1.2-0.8B-Q4_K_M.gguf',
  ],
} as const;

export type CanonicalModelKey = keyof typeof MODEL_SHARDS;

/** Download size in MiB, rounded. */
export const MODEL_SIZE_MB: Record<CanonicalModelKey, number> = { '2B': 1226, '0.8B': 510 };

/** The size as the user reads it: "~510 MB" or "~1.2 GB". */
export const modelSizeText = (key: CanonicalModelKey): string =>
  MODEL_SIZE_MB[key] < 1000 ? `~${MODEL_SIZE_MB[key]} MB` : `~${(MODEL_SIZE_MB[key] / 1000).toFixed(1)} GB`;

/** The model for weaker devices, with its size. */
export const SMALL_MODEL_TEXT = `0.8B (${modelSizeText('0.8B')})`;
