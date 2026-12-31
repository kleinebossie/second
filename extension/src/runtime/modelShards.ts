/**
 * The one local model of Second, at a fixed version tag.
 * Kept in a zero-dependency module so both `modelMetadata.ts` and `platform.ts`
 * share a single source of truth without circular imports.
 */
export const MODEL_VERSION = '1.3';
export const MODEL_NAME = 'Second-1.3-0.8B';
export const MODEL_URL =
  'https://huggingface.co/joebos/Second-1.3-0.8B-GGUF/resolve/v1.3.0/Second-1.3-0.8B-Q4_K_M.gguf';

/** Download size in MiB, rounded. */
export const MODEL_SIZE_MB = 510;
