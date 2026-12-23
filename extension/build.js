import { build } from 'vite';
import { execFileSync } from 'child_process';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { toFirefoxManifest, useStaticWllamaWorkers, wllamaWorkerFiles } from './firefox.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isFirefox = process.argv.includes('--target=firefox');
const distDir = resolve(__dirname, isFirefox ? 'dist-firefox' : 'dist');

/** Scripts that run in web pages, by source file in src/, with their global name. */
const IIFE_SCRIPTS = {
  content: 'SecondContentScript',
  lichessBridge: 'SecondLichessBridge',
  chesscomBridge: 'SecondChesscomBridge',
};

function syncFileIfChanged(srcPath, dstPath, transform) {
  if (!fs.existsSync(srcPath)) return;
  fs.mkdirSync(dirname(dstPath), { recursive: true });
  if (transform) {
    const nextContent = transform(fs.readFileSync(srcPath, 'utf8'));
    if (!fs.existsSync(dstPath) || fs.readFileSync(dstPath, 'utf8') !== nextContent) {
      fs.writeFileSync(dstPath, nextContent, 'utf8');
    }
    return;
  }
  const srcStat = fs.statSync(srcPath);
  let needsCopy = !fs.existsSync(dstPath);
  if (!needsCopy) {
    const dstStat = fs.statSync(dstPath);
    if (dstStat.size !== srcStat.size) {
      if (process.platform === 'win32' && /\.(?:js|json|html|css|txt|md)$/i.test(dstPath)) {
        const srcNorm = fs.readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n');
        const dstNorm = fs.readFileSync(dstPath, 'utf8').replace(/\r\n/g, '\n');
        needsCopy = srcNorm !== dstNorm;
      } else {
        needsCopy = true;
      }
    } else if (srcStat.mtimeMs > dstStat.mtimeMs) {
      needsCopy = !fs.readFileSync(srcPath).equals(fs.readFileSync(dstPath));
    }
  }
  if (needsCopy) {
    fs.copyFileSync(srcPath, dstPath);
  }
}

function syncRuntimeAssets() {
  syncFileIfChanged(
    resolve(__dirname, 'node_modules/@wllama/wllama/esm/wasm/wllama.wasm'),
    resolve(__dirname, 'public/wasm/wllama.wasm')
  );

  // Sync multi-threaded Stockfish 11 WASM assets (340 KB WASM) and strip dead Node.js eval branch for MV3 CSP
  const sfMtSrc = resolve(__dirname, 'node_modules/stockfish.wasm');
  const sfMtDst = resolve(__dirname, 'public/engine/mt');
  syncFileIfChanged(resolve(sfMtSrc, 'stockfish.js'), resolve(sfMtDst, 'stockfish.js'));
  syncFileIfChanged(resolve(sfMtSrc, 'stockfish.wasm'), resolve(sfMtDst, 'stockfish.wasm'));
  syncFileIfChanged(
    resolve(sfMtSrc, 'stockfish.worker.js'),
    resolve(sfMtDst, 'stockfish.worker.js'),
    (src) => {
      const cleaned = src.replace(/;if\(typeof process==="object"[\s\S]*$/, ';');
      if (/\beval\s*\(/.test(cleaned) || /\beval\.call\b/.test(cleaned)) {
        throw new Error('Failed to strip Node.js eval branch from stockfish.worker.js');
      }
      return cleaned;
    }
  );
}

async function runBuild() {
  syncRuntimeAssets();

  console.log('Running TypeScript check...');
  if (process.platform === 'win32') {
    execFileSync(
      process.execPath,
      [resolve(__dirname, 'node_modules/typescript/bin/tsc'), '--noEmit'],
      { cwd: __dirname, stdio: 'inherit' }
    );
  } else {
    execFileSync('npx', ['tsc', '--noEmit'], { cwd: __dirname, stdio: 'inherit' });
  }

  console.log('Starting Second extension build...');

  // 1. Build Sidepanel and Background Worker (ES modules)
  console.log('Building sidepanel and background script...');
  await build({
    configFile: false,
    publicDir: resolve(__dirname, 'public'),
    plugins: [
      {
        name: 'strip-unused-wllama-cdn-url',
        transform(code, id) {
          // ModelRunner calls setCompat(null) because MV3 CSP forbids external CDN WASM;
          // strip the unreachable jsdelivr URL literal so Chrome Web Store static review is clean.
          if (id.includes('@wllama/wllama') && code.includes('cdn.jsdelivr.net')) {
            return {
              code: code.replace(/https:\/\/cdn\.jsdelivr\.net\/[^"'`\s]+/g, ''),
              map: null,
            };
          }
          return null;
        },
      },
      ...(isFirefox
        ? [
            {
              name: 'static-wllama-workers',
              transform: (code, id) =>
                id.includes('@wllama/wllama/esm/index.js')
                  ? { code: useStaticWllamaWorkers(code), map: null }
                  : null,
            },
          ]
        : []),
    ],
    resolve: {
      dedupe: ['chessops'],
      alias: (() => {
        const chessopsDistDir = fs.existsSync(resolve(__dirname, 'node_modules/chessops/dist/esm/index.js'))
          ? resolve(__dirname, 'node_modules/chessops/dist/esm')
          : resolve(__dirname, 'node_modules/chessops/dist');
        return [
          {
            find: /^chessops$/,
            replacement: resolve(chessopsDistDir, 'index.js'),
          },
          {
            find: /^chessops\/(.+)$/,
            replacement: resolve(chessopsDistDir, '$1.js'),
          },
        ];
      })(),
    },
    esbuild: {
      legalComments: 'none',
      drop: ['debugger'],
    },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      target: 'esnext',
      minify: 'esbuild',
      cssMinify: 'esbuild',
      rollupOptions: {
        input: {
          sidepanel: resolve(__dirname, 'sidepanel.html'),
          background: resolve(__dirname, 'src/background.ts'),
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
          format: 'es',
        },
      },
    },
  });

  // 2. Build the scripts that run in web pages (IIFEs)
  for (const [script, name] of Object.entries(IIFE_SCRIPTS)) {
    console.log(`Building ${script} (IIFE)...`);
    await build({
      configFile: false,
      publicDir: false,
      esbuild: {
        legalComments: 'none',
        drop: ['debugger'],
      },
      build: {
        outDir: distDir,
        emptyOutDir: false,
        target: 'esnext',
        minify: 'esbuild',
        rollupOptions: {
          input: { [script]: resolve(__dirname, `src/${script}.ts`) },
          output: { entryFileNames: `${script}.js`, format: 'iife', name },
        },
      },
    });
  }

  // 3. Write the manifest, and for Firefox the wllama workers
  const manifestPath = resolve(__dirname, 'manifest.json');
  if (isFirefox) {
    const manifest = toFirefoxManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    fs.writeFileSync(resolve(distDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const workers = await wllamaWorkerFiles(resolve(__dirname, 'node_modules/@wllama/wllama'));
    for (const [file, code] of Object.entries(workers)) {
      fs.writeFileSync(resolve(distDir, file), code);
    }
  } else {
    fs.copyFileSync(manifestPath, resolve(distDir, 'manifest.json'));
  }

  // 4. Remove placeholder .gitkeep copied from public/
  fs.rmSync(resolve(distDir, '.gitkeep'), { force: true });

  // 5. Post-build CSP & artifact integrity verification
  verifyBuiltDist();

  console.log('Second extension build completed successfully!');
}

const REQUIRED_BUILD_ASSETS = [
  'manifest.json',
  '_locales/en/messages.json',
  'sidepanel.html',
  'sidepanel.js',
  'background.js',
  ...Object.keys(IIFE_SCRIPTS).map((script) => `${script}.js`),
  'opfs-header-patch-worker.js',
  'wasm/wllama.wasm',
  'engine/stockfish.wasm.js',
  'engine/stockfish.wasm',
  'engine/mt/worker-entry.js',
  'engine/mt/stockfish.js',
  'engine/mt/stockfish.wasm',
  'engine/mt/stockfish.worker.js',
  ...[16, 32, 48, 128].map((size) => `icons/icon${size}.png`),
];

function verifyBuiltDist() {
  for (const relPath of REQUIRED_BUILD_ASSETS) {
    const fullPath = resolve(distDir, relPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Build verification failed: missing required dist asset '${relPath}'`);
    }
  }

  // Scan bundled JS files for external CDN URLs or banned dynamic eval in our code / worker shim
  const jsFilesToScan = [
    'sidepanel.js',
    'background.js',
    ...Object.keys(IIFE_SCRIPTS).map((script) => `${script}.js`),
    'opfs-header-patch-worker.js',
    'engine/mt/stockfish.worker.js',
  ]
    .map((rel) => resolve(distDir, rel))
    .filter((p) => fs.existsSync(p));

  const assetsDir = resolve(distDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const file of fs.readdirSync(assetsDir)) {
      if (file.endsWith('.js')) {
        jsFilesToScan.push(resolve(assetsDir, file));
      }
    }
  }

  // A page bridge starts itself, so content.js must not contain one (see src/bridgeMessages.ts)
  if (/__second\w+BridgeCleanup/.test(fs.readFileSync(resolve(distDir, 'content.js'), 'utf8'))) {
    throw new Error('Build verification failed: content.js contains a page bridge');
  }

  for (const filePath of jsFilesToScan) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (content.includes('cdn.jsdelivr.net')) {
      throw new Error(`CSP verification failed: found 'cdn.jsdelivr.net' in ${filePath}`);
    }
    if (
      (filePath.endsWith('stockfish.worker.js') ||
        filePath.endsWith('opfs-header-patch-worker.js')) &&
      (/\beval\s*\(/.test(content) || /\beval\.call\b/.test(content))
    ) {
      throw new Error(`CSP verification failed: found eval() in ${filePath}`);
    }
  }
}

runBuild().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
