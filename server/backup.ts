import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

export interface ZipEntryInput {
  name: string;
  data: Buffer;
  mtime?: Date;
  compress?: boolean;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/** Build a standard ZIP buffer using DEFLATE for text/JSON and STORE for pre-compressed binaries. */
export function buildZipArchive(entries: ZipEntryInput[]): Buffer {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const uncompressed = entry.data;
    const checksum = crc32(uncompressed);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());

    let method = 0;
    let payload: Uint8Array = uncompressed;
    if (entry.compress !== false && uncompressed.length > 64) {
      const deflated = zlib.deflateRawSync(uncompressed, { level: 6 });
      if (deflated.length < uncompressed.length) {
        method = 8;
        payload = deflated;
      }
    }

    const localBytes = new Uint8Array(30);
    const lv = new DataView(localBytes.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true);         // Version needed (2.0)
    lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
    lv.setUint16(8, method, true);     // Compression method
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, uncompressed.length, true);
    lv.setUint16(26, nameBuf.length, true);
    lv.setUint16(28, 0, true);         // Extra field length

    localParts.push(localBytes, nameBuf, payload);

    const centralBytes = new Uint8Array(46);
    const cv = new DataView(centralBytes.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true);         // Version made by
    cv.setUint16(6, 20, true);         // Version needed
    cv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, uncompressed.length, true);
    cv.setUint16(28, nameBuf.length, true);
    cv.setUint16(30, 0, true);         // Extra field length
    cv.setUint16(32, 0, true);         // Comment length
    cv.setUint16(34, 0, true);         // Disk number
    cv.setUint16(36, 0, true);         // Internal attrs
    cv.setUint32(38, 0, true);         // External attrs
    cv.setUint32(42, offset, true);    // Local header offset

    centralParts.push(centralBytes, nameBuf);
    offset += localBytes.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocdBytes = new Uint8Array(22);
  const ev = new DataView(eocdBytes.buffer);
  ev.setUint32(0, 0x06054b50, true);               // End of central directory signature
  ev.setUint16(4, 0, true);                        // Disk number
  ev.setUint16(6, 0, true);                        // Start disk
  ev.setUint16(8, entries.length, true);           // Entries on disk
  ev.setUint16(10, entries.length, true);          // Total entries
  ev.setUint32(12, centralDir.length, true);       // Central dir size
  ev.setUint32(16, offset, true);                  // Central dir offset
  ev.setUint16(20, 0, true);                       // Comment length

  return Buffer.concat([...localParts, centralDir, eocdBytes]);
}

function isCompressibleFilename(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.json' || ext === '.txt' || ext === '.md' || ext === '.csv'
    || ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css' || ext === '.svg';
}

async function collectFilesRecursively(dir: string, relPrefix: string, out: ZipEntryInput[]): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw err;
  }

  names.sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    if (name.endsWith('.tmp')) continue;
    const fullPath = path.join(dir, name);
    const archivePath = relPrefix ? `${relPrefix}/${name}` : name;
    const stat = await fs.stat(fullPath);
    if (stat.isDirectory()) {
      await collectFilesRecursively(fullPath, archivePath, out);
    } else if (stat.isFile()) {
      const data = await fs.readFile(fullPath);
      out.push({
        name: archivePath,
        data,
        mtime: new Date(stat.mtimeMs),
        compress: isCompressibleFilename(name),
      });
    }
  }
}

export async function createServerBackupArchive(
  dataDir: string,
  exportedBy: string,
): Promise<{ filename: string; buffer: Buffer; fileCount: number }> {
  const entries: ZipEntryInput[] = [];

  for (const rootFile of ['users.json', 'config.json', '.vault-master.key']) {
    const fullPath = path.join(dataDir, rootFile);
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isFile()) {
        const data = await fs.readFile(fullPath);
        entries.push({
          name: rootFile,
          data,
          mtime: new Date(stat.mtimeMs),
          compress: true,
        });
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
  }

  await collectFilesRecursively(path.join(dataDir, 'users'), 'users', entries);

  const now = new Date();
  const manifest = {
    app: 'SpaceNav',
    formatVersion: 1,
    exportedAt: now.toISOString(),
    exportedBy,
    note: '将压缩包直接解压覆盖新服务器的 data/ 目录，即可完整恢复所有账号、书签、壁纸与历史快照。',
    files: entries.map(item => ({ path: item.name, bytes: item.data.length })),
  };
  entries.push({
    name: 'backup-manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
    mtime: now,
    compress: true,
  });

  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const filename = `spacenav-server-backup-${stamp}.zip`;

  return {
    filename,
    buffer: buildZipArchive(entries),
    fileCount: entries.length,
  };
}

const extensionArchiveCache = new Map<string, { signature: string; filename: string; buffer: Buffer }>();

function parseManifestVersion(manifestText: string): string {
  try {
    const parsed = JSON.parse(manifestText) as { version?: unknown };
    if (typeof parsed.version === 'string' && /^[a-zA-Z0-9._-]+$/.test(parsed.version)) {
      return parsed.version;
    }
  } catch {
    // Keep fallback version
  }
  return '1.0.0';
}

/** Read the built extension manifest version without zipping the dist directory. */
export async function getExtensionVersionInfo(
  distDir: string,
): Promise<{ available: boolean; version: string | null; filename: string | null }> {
  const manifestPath = path.join(distDir, 'manifest.json');
  try {
    const manifestText = await fs.readFile(manifestPath, 'utf8');
    const version = parseManifestVersion(manifestText);
    return {
      available: true,
      version,
      filename: `spacenav-extension-v${version}.zip`,
    };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { available: false, version: null, filename: null };
    }
    throw err;
  }
}

/** Package the built dist/ browser extension files into a ready-to-load ZIP archive. */
export async function createExtensionZipArchive(
  distDir: string,
): Promise<{ filename: string; buffer: Buffer } | null> {
  const manifestPath = path.join(distDir, 'manifest.json');
  let manifestText: string;
  let manifestStat: import('node:fs/promises').Stats;
  try {
    [manifestText, manifestStat] = await Promise.all([
      fs.readFile(manifestPath, 'utf8'),
      fs.stat(manifestPath),
    ]);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }

  const entries: ZipEntryInput[] = [];
  await collectFilesRecursively(distDir, '', entries);
  if (entries.length === 0) return null;

  const version = parseManifestVersion(manifestText);

  const cacheKey = path.resolve(distDir);
  const signature = `${manifestStat.mtimeMs}:${entries.map(e => `${e.name}:${e.mtime?.getTime() ?? 0}:${e.data.length}`).join('|')}`;
  const cached = extensionArchiveCache.get(cacheKey);
  if (cached && cached.signature === signature) {
    return { filename: cached.filename, buffer: cached.buffer };
  }

  const filename = `spacenav-extension-v${version}.zip`;
  const buffer = buildZipArchive(entries);
  extensionArchiveCache.set(cacheKey, { signature, filename, buffer });
  return { filename, buffer };
}
