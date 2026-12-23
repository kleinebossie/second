import { execFileSync } from 'child_process';
import fs from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isFirefox = process.argv.includes('--target=firefox');
const distDir = resolve(__dirname, isFirefox ? 'dist-firefox' : 'dist');
const releaseDir = resolve(__dirname, 'release');

function packageExtension() {
  // The build also checks that all files are there and that none loads code from a CDN
  console.log('Building extension before packaging...');
  execFileSync(process.execPath, [resolve(__dirname, 'build.js'), ...process.argv.slice(2)], {
    cwd: __dirname,
    stdio: 'inherit',
  });

  const manifest = JSON.parse(
    fs.readFileSync(resolve(distDir, 'manifest.json'), 'utf8')
  );
  const version = String(manifest.version || '1.0.0');
  const zipName = `second-extension-v${version}${isFirefox ? '-firefox' : ''}.zip`;
  const zipPath = resolve(releaseDir, zipName);

  fs.mkdirSync(releaseDir, { recursive: true });
  fs.rmSync(zipPath, { force: true });

  console.log(`Creating store archive ${zipPath}...`);
  if (process.platform === 'win32') {
    // Use .NET ZipFile with explicit POSIX forward-slash entry names for Chrome Web Store compatibility.
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$src = (Resolve-Path -LiteralPath '${distDir.replace(/'/g, "''")}').Path`,
      `$dst = '${zipPath.replace(/'/g, "''")}'`,
      '$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)',
      'try {',
      '  Get-ChildItem -Path $src -Recurse -File | ForEach-Object {',
      '    $rel = $_.FullName.Substring($src.Length).TrimStart("\\", "/").Replace("\\", "/")',
      '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
      '  }',
      '} finally { $zip.Dispose() }',
    ].join('; ');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      cwd: distDir,
      stdio: 'inherit',
    });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, '.'], {
      cwd: distDir,
      stdio: 'inherit',
    });
  }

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
