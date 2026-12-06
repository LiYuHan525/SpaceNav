import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Bookmark, BookmarkTag, Folder, Group, NavData, Space, Tombstone } from '../src/data.js';
import { createInitialData, migrateData } from '../src/model.js';
import { extractSyncPayload, reconcileSyncResult } from '../src/syncMerge.js';
import {
  serializeSnapshot,
  validateSnapshotRecord,
  type HistoryItemSummary,
  type HistorySnapshotRecord,
} from '../src/historySnapshot.js';
import { MAX_WALLPAPER_BYTES, wallpaperMimeFromBytes } from '../src/wallpaperImage.js';

const NAV_FILENAME = 'spacenav-data.json';
const AUTO_SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_AUTO_SNAPSHOTS = 30;

const storeQueues = new Map<string, Promise<void>>();
const snapshotMeta = new Map<string, { time: number; hash: string }>();

function withStoreLock<T>(dataDir: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(dataDir);
  const prev = storeQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(work);
  storeQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function computeEtag(jsonText: string): string {
  const hash = crypto.createHash('sha256').update(jsonText).digest('hex').slice(0, 32);
  return `"${hash}"`;
}

async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  await fs.writeFile(tempPath, content);
  await fs.rename(tempPath, filePath);
}

function navFilePath(dataDir: string): string {
  return path.join(dataDir, NAV_FILENAME);
}

function historyDirPath(dataDir: string): string {
  return path.join(dataDir, 'history');
}

function wallpapersDirPath(dataDir: string): string {
  return path.join(dataDir, 'wallpapers');
}

async function readUnlocked(dataDir: string): Promise<{ data: NavData; etag: string; rawText: string }> {
  const filePath = navFilePath(dataDir);
  try {
    const rawText = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(rawText);
    const data = migrateData(parsed);
    const canonical = JSON.stringify(data, null, 2);
    return { data, etag: computeEtag(canonical), rawText: canonical };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      const initial = createInitialData();
      const canonical = JSON.stringify(initial, null, 2);
      await atomicWriteFile(filePath, canonical);
      return { data: initial, etag: computeEtag(canonical), rawText: canonical };
    }
    throw err;
  }
}

async function pruneAutoSnapshots(dataDir: string): Promise<void> {
  const histDir = historyDirPath(dataDir);
  try {
    const files = await fs.readdir(histDir);
    const jsonFiles = files.filter(f => f.endsWith('.json')).sort((a, b) => b.localeCompare(a));
    if (jsonFiles.length <= MAX_AUTO_SNAPSHOTS) return;

    const autoFiles: string[] = [];
    for (const file of jsonFiles) {
      try {
        const text = await fs.readFile(path.join(histDir, file), 'utf8');
        const parsed = JSON.parse(text);
        if (parsed?.metadata?.reason === 'pre-sync') {
          autoFiles.push(file);
        }
      } catch {
        // Ignore unreadable files
      }
    }
    for (const file of autoFiles.slice(MAX_AUTO_SNAPSHOTS)) {
      await fs.unlink(path.join(histDir, file)).catch(() => undefined);
    }
  } catch {
    // Ignore directory read errors
  }
}

async function createSnapshotUnlocked(
  dataDir: string,
  data: NavData,
  reason: 'pre-sync' | 'manual' | 'pre-restore',
): Promise<{ filename: string; snapshotId: string; hash: string }> {
  const payload = extractSyncPayload(data, data.preferences.updatedAt ?? Date.now());
  const { filename, record, json, hash } = await serializeSnapshot(payload, reason);
  const filePath = path.join(historyDirPath(dataDir), filename);
  await atomicWriteFile(filePath, json);
  if (reason === 'pre-sync') {
    snapshotMeta.set(path.resolve(dataDir), { time: Date.now(), hash });
    await pruneAutoSnapshots(dataDir);
  }
  return { filename, snapshotId: record.metadata.snapshotId, hash };
}

export function readServerNavigation(dataDir: string): Promise<{ data: NavData; etag: string }> {
  return withStoreLock(dataDir, async () => {
    const { data, etag } = await readUnlocked(dataDir);
    return { data, etag };
  });
}

export function saveServerNavigation(
  dataDir: string,
  incomingRaw: unknown,
  options?: { ifMatch?: string | null; mode?: 'merge' | 'replace' },
): Promise<{ data: NavData; etag: string; merged: boolean }> {
  return withStoreLock(dataDir, async () => {
    const incoming = migrateData(incomingRaw);
    const { data: current, etag: currentEtag } = await readUnlocked(dataDir);

    const isConcurrentMismatch = Boolean(
      options?.ifMatch
      && options.ifMatch !== currentEtag
      && options?.mode !== 'replace',
    );

    const nextBase = isConcurrentMismatch ? reconcileSyncResult(current, incoming) : incoming;
    let nextData = nextBase;

    // Auto-acknowledge wallpaperPublished if asset file already exists in this user's storage
    if (nextData.preferences.wallpaper?.asset) {
      const asset = nextData.preferences.wallpaper.asset;
      const wpFilename = path.basename(asset.file);
      try {
        await fs.access(path.join(wallpapersDirPath(dataDir), wpFilename));
        nextData = {
          ...nextData,
          preferences: {
            ...nextData.preferences,
            wallpaperPublished: nextData.preferences.wallpaper,
          },
        };
      } catch {
        // Wallpaper binary not uploaded yet
      }
    }

    const now = Date.now();
    nextData = {
      ...nextData,
      preferences: {
        ...nextData.preferences,
        updatedAt: Math.max(now, nextData.preferences.updatedAt ?? 0, current.preferences.updatedAt ?? 0),
      },
    };

    const nextCanonical = JSON.stringify(nextData, null, 2);
    const nextEtag = computeEtag(nextCanonical);

    if (nextEtag !== currentEtag && current.bookmarks.length > 0) {
      const currentPayloadHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(extractSyncPayload(current, 0)))
        .digest('hex');
      const lastMeta = snapshotMeta.get(path.resolve(dataDir)) ?? { time: 0, hash: '' };
      const shouldSnapshot =
        options?.mode === 'replace'
        || isConcurrentMismatch
        || (now - lastMeta.time >= AUTO_SNAPSHOT_INTERVAL_MS && currentPayloadHash !== lastMeta.hash);

      if (shouldSnapshot) {
        await createSnapshotUnlocked(dataDir, current, 'pre-sync').catch(() => undefined);
      }
    }

    await atomicWriteFile(navFilePath(dataDir), nextCanonical);
    return { data: nextData, etag: nextEtag, merged: isConcurrentMismatch };
  });
}

export function listServerHistorySnapshots(dataDir: string): Promise<HistoryItemSummary[]> {
  return withStoreLock(dataDir, async () => {
    const histDir = historyDirPath(dataDir);
    let files: string[] = [];
    try {
      files = await fs.readdir(histDir);
    } catch {
      return [];
    }

    const summaries: HistoryItemSummary[] = [];
    for (const filename of files) {
      if (!filename.endsWith('.json') || filename === NAV_FILENAME) continue;
      const filePath = path.join(histDir, filename);
      try {
        const stat = await fs.stat(filePath);
        const snapshotId = filename.replace(/\.json$/i, '');
        let createdAt = '';
        let reason: string | undefined;
        let spaceCount: number | undefined;
        let folderCount: number | undefined;
        let bookmarkCount: number | undefined;

        try {
          const text = await fs.readFile(filePath, 'utf8');
          const parsed = JSON.parse(text);
          if (parsed?.metadata) {
            createdAt = parsed.metadata.createdAt || '';
            reason = parsed.metadata.reason;
            spaceCount = parsed.metadata.spaceCount;
            folderCount = parsed.metadata.folderCount;
            bookmarkCount = parsed.metadata.bookmarkCount;
          }
        } catch {
          const dateMatch = snapshotId.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/);
          if (dateMatch) {
            const [_, y, m, d, hh, mm, ss] = dateMatch;
            createdAt = `${y}-${m}-${d}T${hh}:${mm}:${ss}Z`;
          }
        }

        summaries.push({
          filename,
          url: `/api/history/${encodeURIComponent(filename)}`,
          snapshotId,
          createdAt,
          byteSize: stat.size,
          ...(reason ? { reason } : {}),
          ...(spaceCount !== undefined ? { spaceCount } : {}),
          ...(folderCount !== undefined ? { folderCount } : {}),
          ...(bookmarkCount !== undefined ? { bookmarkCount } : {}),
        });
      } catch {
        // Ignore broken file
      }
    }

    summaries.sort((a, b) => b.snapshotId.localeCompare(a.snapshotId));
    return summaries;
  });
}

export function createManualServerSnapshot(
  dataDir: string,
): Promise<{ filename: string; snapshotId: string; hash: string }> {
  return withStoreLock(dataDir, async () => {
    const { data } = await readUnlocked(dataDir);
    return createSnapshotUnlocked(dataDir, data, 'manual');
  });
}

function assertValidSnapshotFilename(filename: string): string {
  const base = path.basename(filename);
  if (base !== filename || !/^[0-9A-Za-z_-]+\.json$/.test(base)) {
    throw new Error('快照文件名无效。');
  }
  return base;
}

export function getServerHistorySnapshot(dataDir: string, filename: string): Promise<HistorySnapshotRecord> {
  return withStoreLock(dataDir, async () => {
    const safeName = assertValidSnapshotFilename(filename);
    const filePath = path.join(historyDirPath(dataDir), safeName);
    const rawText = await fs.readFile(filePath, 'utf8');
    const validation = await validateSnapshotRecord(rawText);
    if (!validation.valid || !validation.record) {
      throw new Error(validation.error || '快照文件校验失败。');
    }
    return validation.record;
  });
}

export function restoreServerHistorySnapshot(
  dataDir: string,
  filename: string,
): Promise<{ restoredData: NavData; backupSnapshotId: string; etag: string }> {
  return withStoreLock(dataDir, async () => {
    const safeName = assertValidSnapshotFilename(filename);
    const filePath = path.join(historyDirPath(dataDir), safeName);
    const rawText = await fs.readFile(filePath, 'utf8');
    const validation = await validateSnapshotRecord(rawText);
    if (!validation.valid || !validation.record) {
      throw new Error(validation.error || '快照文件校验失败。');
    }
    const snapshotRecord = validation.record;
    const { data: currentData } = await readUnlocked(dataDir);

    const backup = await createSnapshotUnlocked(dataDir, currentData, 'pre-restore');
    const now = Date.now();

    const restoredItemIds = new Set<string>([
      ...snapshotRecord.data.spaces.map((s: Space) => s.id),
      ...snapshotRecord.data.folders.map((f: Folder) => f.id),
      ...snapshotRecord.data.groups.map((g: Group) => g.id),
      ...snapshotRecord.data.bookmarks.map((b: Bookmark) => b.id),
      ...(snapshotRecord.data.tags ?? []).map((t: BookmarkTag) => t.id),
    ]);

    const cleanedTombstones = (snapshotRecord.data.tombstones ?? []).filter(
      (t: Tombstone) => !restoredItemIds.has(t.id),
    );

    const updatedBookmarks = snapshotRecord.data.bookmarks.map((b: Bookmark) => ({
      ...b,
      updatedAt: now,
    }));
    const updatedGroups = snapshotRecord.data.groups.map((g: Group) => ({
      ...g,
      updatedAt: now,
    }));

    const targetSpaceId = snapshotRecord.data.spaces.some(
      (s: Space) => s.id === currentData.preferences.spaceId,
    )
      ? currentData.preferences.spaceId
      : snapshotRecord.data.spaces[0]?.id ?? 'work';

    const restoredNavData: NavData = migrateData({
      version: 2,
      spaces: snapshotRecord.data.spaces,
      folders: snapshotRecord.data.folders,
      groups: updatedGroups,
      bookmarks: updatedBookmarks,
      tags: snapshotRecord.data.tags ?? [],
      ...(cleanedTombstones.length ? { tombstones: cleanedTombstones } : {}),
      preferences: {
        ...snapshotRecord.data.preferences,
        ...(snapshotRecord.data.preferences.wallpaper
          ? { wallpaperPublished: snapshotRecord.data.preferences.wallpaper }
          : {}),
        spaceId: targetSpaceId,
        ...(currentData.preferences.searchEngine ? { searchEngine: currentData.preferences.searchEngine } : {}),
        selectedFolders: currentData.preferences.selectedFolders,
        updatedAt: now,
      },
    });

    const canonical = JSON.stringify(restoredNavData, null, 2);
    const etag = computeEtag(canonical);
    await atomicWriteFile(navFilePath(dataDir), canonical);

    return {
      restoredData: restoredNavData,
      backupSnapshotId: backup.snapshotId,
      etag,
    };
  });
}

const WALLPAPER_FILENAME_RE = /^wallpaper-([a-f0-9]{64})\.(webp|png|jpg)$/;

export async function saveServerWallpaper(
  dataDir: string,
  filename: string,
  buffer: Buffer,
): Promise<{ filename: string; mime: string; sha256: string }> {
  const match = filename.match(WALLPAPER_FILENAME_RE);
  if (!match) {
    throw new Error('壁纸文件名格式无效。');
  }
  const expectedSha256 = match[1];
  const ext = match[2];

  if (buffer.byteLength === 0 || buffer.byteLength > MAX_WALLPAPER_BYTES) {
    throw new Error('壁纸大小超出 15 MB 限制。');
  }

  const detectedMime = wallpaperMimeFromBytes(new Uint8Array(buffer.subarray(0, 12)));
  const expectedMime = ext === 'webp' ? 'image/webp' : ext === 'png' ? 'image/png' : 'image/jpeg';
  if (!detectedMime || detectedMime !== expectedMime) {
    throw new Error('壁纸文件内容与扩展名不匹配。');
  }

  const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualSha256 !== expectedSha256) {
    throw new Error('壁纸 SHA-256 校验和不匹配。');
  }

  const targetPath = path.join(wallpapersDirPath(dataDir), filename);
  await atomicWriteFile(targetPath, buffer);

  return { filename, mime: detectedMime, sha256: actualSha256 };
}

export async function readServerWallpaper(
  dataDir: string,
  filename: string,
): Promise<{ buffer: Buffer; mime: string } | null> {
  const match = filename.match(WALLPAPER_FILENAME_RE);
  if (!match) return null;
  const ext = match[2];
  const mime = ext === 'webp' ? 'image/webp' : ext === 'png' ? 'image/png' : 'image/jpeg';
  const targetPath = path.join(wallpapersDirPath(dataDir), filename);
  try {
    const buffer = await fs.readFile(targetPath);
    return { buffer, mime };
  } catch {
    return null;
  }
}
