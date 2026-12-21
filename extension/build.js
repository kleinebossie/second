import { build } from 'vite';
import { execFileSync } from 'child_process';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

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
  console.log('Building sidepanel and background service worker...');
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
      outDir: resolve(__dirname, 'dist'),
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

  // 2. Build Content Script & MAIN-world Lichess API bridge (IIFEs)
  console.log('Building content script (IIFE)...');
  await build({
    configFile: false,
    publicDir: false,
    esbuild: {
      legalComments: 'none',
      drop: ['debugger'],
    },
    build: {
      outDir: resolve(__dirname, 'dist'),
      emptyOutDir: false,
      target: 'esnext',
      minify: 'esbuild',
      rollupOptions: {
        input: {
          content: resolve(__dirname, 'src/content.ts'),
        },
        output: {
          entryFileNames: 'content.js',
          format: 'iife',
          name: 'SecondContentScript',
        },
      },
    },
  });

  console.log('Building MAIN-world Lichess API bridge (IIFE)...');
  await build({
    configFile: false,
    publicDir: false,
    esbuild: {
      legalComments: 'none',
      drop: ['debugger'],
    },
    build: {
      outDir: resolve(__dirname, 'dist'),
      emptyOutDir: false,
      target: 'esnext',
      minify: 'esbuild',
      rollupOptions: {
        input: {
          lichessBridge: resolve(__dirname, 'src/lichessBridge.ts'),
        },
        output: {
          entryFileNames: 'lichessBridge.js',
          format: 'iife',
          name: 'SecondLichessBridge',
        },
      },
    },
  });

  // 3. Copy manifest.json into dist
  console.log('Copying manifest.json to dist...');
  fs.copyFileSync(
    resolve(__dirname, 'manifest.json'),
    resolve(__dirname, 'dist/manifest.json')
  );

  // 4. Remove placeholder .gitkeep copied from public/
  fs.rmSync(resolve(__dirname, 'dist/.gitkeep'), { force: true });

  // 5. Post-build CSP & artifact integrity verification
  verifyBuiltDist();

  console.log('Second extension build completed successfully!');
}

const REQUIRED_BUILD_ASSETS = [
  'manifest.json',
  'sidepanel.html',
  'sidepanel.js',
  'background.js',
  'content.js',
  'lichessBridge.js',
  'opfs-header-patch-worker.js',
  'wasm/wllama.wasm',
  'engine/stockfish.wasm.js',
  'engine/stockfish.wasm',
  'engine/mt/worker-entry.js',
  'engine/mt/stockfish.js',
  'engine/mt/stockfish.wasm',
  'engine/mt/stockfish.worker.js',
];

function verifyBuiltDist() {
  const distDir = resolve(__dirname, 'dist');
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
    'content.js',
    'lichessBridge.js',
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
