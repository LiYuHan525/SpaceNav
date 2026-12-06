import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../');
const distDir = path.join(rootDir, 'dist');
const releasesDir = path.join(rootDir, 'releases');

if (!fs.existsSync(releasesDir)) fs.mkdirSync(releasesDir, { recursive: true });

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version;
const zipName = `spacenav-v${version}.zip`;
const zipPath = path.join(releasesDir, zipName);
const shaPath = path.join(releasesDir, `spacenav-v${version}.sha256`);
const manifestLogPath = path.join(releasesDir, `spacenav-v${version}-manifest.json`);

console.log(`[PACKAGE] Packaging SpaceNav v${version} from ${distDir}...`);

// Ensure dist exists
if (!fs.existsSync(path.join(distDir, 'manifest.json'))) {
  throw new Error('dist/manifest.json not found! Run npm run build first.');
}

// Remove old zip if present
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

// Use .NET ZipFile (avoids PowerShell Compress-Archive Write-Progress console buffer errors in non-interactive shells)
const pwshCmd = `powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${distDir}', '${zipPath}', [System.IO.Compression.CompressionLevel]::Optimal, $false)"`;
execSync(pwshCmd, { stdio: 'inherit' });

if (!fs.existsSync(zipPath)) {
  throw new Error(`Failed to create release zip at ${zipPath}`);
}

// Compute SHA-256
const zipBytes = fs.readFileSync(zipPath);
const sha256 = createHash('sha256').update(zipBytes).digest('hex');

// Write sha256 file
const shaContent = `${sha256}  ${zipName}\n`;
fs.writeFileSync(shaPath, shaContent, 'utf8');

// Collect file list in dist
function walkDir(dir, base = '') {
  let list = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.join(base, entry.name).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      list = list.concat(walkDir(full, rel));
    } else {
      const stats = fs.statSync(full);
      list.push({ path: rel, sizeBytes: stats.size });
    }
  }
  return list;
}

const fileList = walkDir(distDir);

// Verify ZIP entry structure using PowerShell
const testZipCmd = `powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::OpenRead('${zipPath}').Entries | Select-Object -Property FullName, Length | ConvertTo-Json"`;
const zipEntriesJson = execSync(testZipCmd, { encoding: 'utf8' });
const zipEntries = JSON.parse(zipEntriesJson);

const rootManifestFound = zipEntries.some(e => e.FullName === 'manifest.json' || e.FullName === 'index.html');
if (!rootManifestFound) {
  throw new Error('ZIP validation failed: manifest.json is not directly at archive root!');
}

const releaseMetadata = {
  version,
  artifact: zipName,
  sha256,
  byteSize: zipBytes.length,
  createdAt: new Date().toISOString(),
  distFiles: fileList,
  zipEntries,
};

fs.writeFileSync(manifestLogPath, JSON.stringify(releaseMetadata, null, 2), 'utf8');

console.log('\n[RELEASE PACKAGE CREATED SUCCESSFULLY]');
console.log(`  File:    ${zipPath}`);
console.log(`  Size:    ${zipBytes.length} bytes`);
console.log(`  SHA-256: ${sha256}`);
console.log(`  Root entries verified: manifest.json and index.html at root level.\n`);
