import { execFileSync } from 'child_process';
import fs from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, 'dist');
const releaseDir = resolve(__dirname, 'release');

const REQUIRED_DIST_FILES = [
  'manifest.json',
  'sidepanel.html',
  'sidepanel.js',
  'background.js',
  'content.js',
  'wasm/wllama.wasm',
  'engine/stockfish.wasm.js',
  'engine/stockfish.wasm',
  'engine/mt/worker-entry.js',
  'engine/mt/stockfish.js',
  'engine/mt/stockfish.wasm',
  'engine/mt/stockfish.worker.js',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

function packageExtension() {
  console.log('Building extension before packaging...');
  execFileSync(process.execPath, [resolve(__dirname, 'build.js')], {
    cwd: __dirname,
    stdio: 'inherit',
  });

  for (const relPath of REQUIRED_DIST_FILES) {
    const fullPath = resolve(distDir, relPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing required extension build file: ${relPath}`);
    }
  }

  // Verify no external CDN URLs slipped into built JS assets before zipping
  const assetsDir = resolve(distDir, 'assets');
  const jsFiles = ['sidepanel.js', 'background.js', 'content.js']
    .map((f) => resolve(distDir, f))
    .concat(
      fs.existsSync(assetsDir)
        ? fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js')).map((f) => resolve(assetsDir, f))
        : []
    );
  for (const jsFile of jsFiles) {
    const src = fs.readFileSync(jsFile, 'utf8');
    if (src.includes('cdn.jsdelivr.net')) {
      throw new Error(`Packaging blocked: found 'cdn.jsdelivr.net' in ${jsFile}`);
    }
  }

  const manifest = JSON.parse(
    fs.readFileSync(resolve(distDir, 'manifest.json'), 'utf8')
  );
  const version = String(manifest.version || '1.0.0');
  const zipName = `second-extension-v${version}.zip`;
  const zipPath = resolve(releaseDir, zipName);

  fs.mkdirSync(releaseDir, { recursive: true });
  fs.rmSync(zipPath, { force: true });

  console.log(`Creating store archive ${zipPath}...`);
  execFileSync('zip', ['-r', '-q', zipPath, '.'], {
    cwd: distDir,
    stdio: 'inherit',
  });

  const stats = fs.statSync(zipPath);
  const mb = (stats.size / (1024 * 1024)).toFixed(2);
  console.log(`Packaged ${zipName} (${mb} MiB) in extension/release/.`);
}

try {
  packageExtension();
} catch (err) {
  console.error('Packaging failed:', err);
  process.exit(1);
}
