/**
 * Canonical shard URLs for Second local models.
 * Kept in a zero-dependency module so both `modelMetadata.ts` and `platform.ts`
 * share a single source of truth without circular imports.
 */
export const MODEL_SHARDS = {
  '2B': [
    'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00001-of-00003.gguf',
    'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00002-of-00003.gguf',
    'https://huggingface.co/joebos/Second-1.1-2B-GGUF/resolve/main/Second-1.1-2B-Q4_K_M-00003-of-00003.gguf',
  ],
  '0.8B': [
    'https://huggingface.co/joebos/Second-1.1-0.8B-GGUF/resolve/main/Second-1.1-0.8B-Q4_K_M.gguf',
  ],
} as const;

export type CanonicalModelKey = keyof typeof MODEL_SHARDS;
