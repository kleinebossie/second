import { createRequire } from 'module';
import fs from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const extNodeModules = resolve(repoRoot, 'extension/node_modules');
const requireFromExt = createRequire(resolve(extNodeModules, 'package.json'));
const { build } = requireFromExt('vite');

const outDir = resolve(repoRoot, 'demo_space/dist_static');
const chessopsDistDir = fs.existsSync(resolve(extNodeModules, 'chessops/dist/esm/index.js'))
  ? resolve(extNodeModules, 'chessops/dist/esm')
  : resolve(extNodeModules, 'chessops/dist');

async function buildStaticSpace() {
  await build({
    root: __dirname,
    base: './',
    publicDir: resolve(repoRoot, 'extension/public'),
    resolve: {
      dedupe: ['chessops'],
      alias: [
        {
          find: /^chessops$/,
          replacement: resolve(chessopsDistDir, 'index.js'),
        },
        {
          find: /^chessops\/(.+)$/,
          replacement: resolve(chessopsDistDir, '$1.js'),
        },
      ],
    },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'esnext',
      minify: 'esbuild',
    },
  });

  fs.copyFileSync(resolve(__dirname, 'README.md'), resolve(outDir, 'README.md'));
  fs.rmSync(resolve(outDir, '.gitkeep'), { force: true });
  console.log(`Built Static Space in ${outDir}`);
}

buildStaticSpace().catch((err) => {
  console.error('Static Space build failed:', err);
  process.exit(1);
});
