import type { Bookmark, NavData } from './data.js';
import { extractSyncPayload, type SyncedNavData } from './syncMerge.js';
import { migrateData } from './model.js';

export const SNAPSHOT_FORMAT_VERSION = 1;

export interface HistorySnapshotMetadata {
  formatVersion: number;
  snapshotId: string;
  createdAt: string; // ISO 8601 UTC string
  contentHash: string; // SHA-256 hex string of payload JSON
  spaceCount: number;
  folderCount: number;
  groupCount: number;
  bookmarkCount: number;
  tagCount: number;
  byteSize: number;
  reason?: 'pre-sync' | 'manual' | 'pre-restore';
}

export interface HistorySnapshotRecord {
  metadata: HistorySnapshotMetadata;
  data: SyncedNavData;
}

export interface HistoryItemSummary {
  filename: string;
  url: string;
  snapshotId: string;
  createdAt: string;
  byteSize: number;
  reason?: string;
  spaceCount?: number;
  folderCount?: number;
  bookmarkCount?: number;
}

export interface SnapshotDiffPreview {
  snapshotId: string;
  createdAt: string;
  isValid: boolean;
  error?: string;
  snapshotStats: {
    spaces: number;
    folders: number;
    groups: number;
    bookmarks: number;
    tags: number;
  };
  currentStats: {
    spaces: number;
    folders: number;
    groups: number;
    bookmarks: number;
    tags: number;
  };
  diff: {
    addedBookmarks: number;
    removedBookmarks: number;
    modifiedBookmarks: number;
    unchangedBookmarks: number;
  };
  wallpaper: {
    enabled: boolean;
    hasAsset: boolean;
    assetId?: string;
  };
}

import { sha256Hex } from './sha256.js';

/** Compute SHA-256 hex digest using Web Crypto API or pure-JS fallback */
export async function computeSha256(text: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(text));
}

/** Generate unique, high-entropy snapshot filename */
export function generateSnapshotFilename(date: Date = new Date()): { filename: string; snapshotId: string; createdAt: string } {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mm = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());

  const randBytes = new Uint8Array(6);
  crypto.getRandomValues(randBytes);
  const randHex = Array.from(randBytes).map(b => b.toString(16).padStart(2, '0')).join('');

  const snapshotId = `${y}${m}${d}T${hh}${mm}${ss}Z-${randHex}`;
  const createdAt = date.toISOString();
  const filename = `${snapshotId}.json`;
  return { filename, snapshotId, createdAt };
}

/** Serialize snapshot record with full integrity metadata */
export async function serializeSnapshot(
  data: SyncedNavData,
  reason: 'pre-sync' | 'manual' | 'pre-restore' = 'manual',
  date: Date = new Date(),
): Promise<{ record: HistorySnapshotRecord; filename: string; json: string; hash: string }> {
  const canonicalDataJson = JSON.stringify(data);
  const contentHash = await computeSha256(canonicalDataJson);
  const { filename, snapshotId, createdAt } = generateSnapshotFilename(date);

  const metadata: HistorySnapshotMetadata = {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    snapshotId,
    createdAt,
    contentHash,
    spaceCount: data.spaces.length,
    folderCount: data.folders.length,
    groupCount: data.groups.length,
    bookmarkCount: data.bookmarks.length,
    tagCount: data.tags?.length ?? 0,
    byteSize: new TextEncoder().encode(canonicalDataJson).length,
    reason,
  };

  const record: HistorySnapshotRecord = { metadata, data };
  const json = JSON.stringify(record, null, 2);
  return { record, filename, json, hash: contentHash };
}

/** Parse and validate snapshot JSON */
export async function validateSnapshotRecord(rawText: string): Promise<{ valid: boolean; record?: HistorySnapshotRecord; error?: string }> {
  if (!rawText.trim()) return { valid: false, error: '快照文件内容为空。' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { valid: false, error: '快照文件格式损坏，无法解析为 JSON。' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: '快照文件根结构无效。' };
  }

  const obj = parsed as Record<string, unknown>;
  const meta = obj.metadata as Partial<HistorySnapshotMetadata> | undefined;
  if (!meta || typeof meta !== 'object') {
    return { valid: false, error: '快照缺少必要的元数据（metadata）。' };
  }

  if (meta.formatVersion && meta.formatVersion > SNAPSHOT_FORMAT_VERSION) {
    return { valid: false, error: `快照版本较新 (v${meta.formatVersion})，当前版本仅支持 v${SNAPSHOT_FORMAT_VERSION}，已中止解析。` };
  }

  if (!obj.data || typeof obj.data !== 'object') {
    return { valid: false, error: '快照缺少核心数据负载（data）。' };
  }

  if (meta.contentHash) {
    const canonicalDataJson = JSON.stringify(obj.data);
    const computedHash = await computeSha256(canonicalDataJson);
    if (computedHash !== meta.contentHash) {
      return { valid: false, error: '快照数据 SHA-256 校验和不匹配，数据可能已遭篡改或下载损坏。' };
    }
  }

  try {
    const validatedData = migrateData(obj.data);
    const syncedData: SyncedNavData = extractSyncPayload(
      validatedData,
      typeof (obj.data as { updatedAt?: number }).updatedAt === 'number'
        ? (obj.data as { updatedAt?: number }).updatedAt!
        : Date.now(),
    );

    return {
      valid: true,
      record: {
        metadata: {
          formatVersion: meta.formatVersion ?? SNAPSHOT_FORMAT_VERSION,
          snapshotId: String(meta.snapshotId || 'unknown'),
          createdAt: String(meta.createdAt || new Date().toISOString()),
          contentHash: String(meta.contentHash || ''),
          spaceCount: syncedData.spaces.length,
          folderCount: syncedData.folders.length,
          groupCount: syncedData.groups.length,
          bookmarkCount: syncedData.bookmarks.length,
          tagCount: syncedData.tags?.length ?? 0,
          byteSize: meta.byteSize ?? rawText.length,
          reason: meta.reason,
        },
        data: syncedData,
      },
    };
  } catch (err) {
    return { valid: false, error: `快照内部数据结构校验失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Compute diff between current local data and snapshot data for preview */
export function computeSnapshotDiff(current: NavData, snapshot: SyncedNavData): SnapshotDiffPreview {
  const currentBookmarkMap = new Map<string, Bookmark>(current.bookmarks.map((b: Bookmark) => [b.id, b]));
  const snapshotBookmarkMap = new Map<string, Bookmark>(snapshot.bookmarks.map((b: Bookmark) => [b.id, b]));

  let added = 0;
  let removed = 0;
  let modified = 0;
  let unchanged = 0;

  for (const [id, sBm] of snapshotBookmarkMap) {
    const cur = currentBookmarkMap.get(id);
    if (!cur) {
      added++;
    } else if (
      cur.name !== sBm.name
      || cur.internalUrl !== sBm.internalUrl
      || cur.externalUrl !== sBm.externalUrl
      || cur.spaceId !== sBm.spaceId
      || cur.folderId !== sBm.folderId
      || cur.groupId !== sBm.groupId
    ) {
      modified++;
    } else {
      unchanged++;
    }
  }

  for (const [id] of currentBookmarkMap) {
    if (!snapshotBookmarkMap.has(id)) {
      removed++;
    }
  }

  return {
    snapshotId: snapshot.updatedAt ? new Date(snapshot.updatedAt).toISOString() : '历史快照',
    createdAt: new Date(snapshot.updatedAt || Date.now()).toISOString(),
    isValid: true,
    snapshotStats: {
      spaces: snapshot.spaces.length,
      folders: snapshot.folders.length,
      groups: snapshot.groups.length,
      bookmarks: snapshot.bookmarks.length,
      tags: snapshot.tags?.length ?? 0,
    },
    currentStats: {
      spaces: current.spaces.length,
      folders: current.folders.length,
      groups: current.groups.length,
      bookmarks: current.bookmarks.length,
      tags: current.tags?.length ?? 0,
    },
    diff: {
      addedBookmarks: added,
      removedBookmarks: removed,
      modifiedBookmarks: modified,
      unchangedBookmarks: unchanged,
    },
    wallpaper: {
      enabled: !!snapshot.preferences.wallpaper?.enabled,
      hasAsset: !!snapshot.preferences.wallpaper?.asset,
      assetId: snapshot.preferences.wallpaper?.asset?.id,
    },
  };
}
