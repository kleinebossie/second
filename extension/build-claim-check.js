// Builds the claim check as one Node file for the training code (see rewards/claim_check.py).
import { build } from 'vite';

await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: 'src/cli/claimCheck.ts',
    outDir: '../data/processed/claim_check',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: { output: { entryFileNames: 'claim_check.mjs' } },
  },
});
