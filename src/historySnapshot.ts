import type { Bookmark, BookmarkTag, Folder, Group, NavData, Space, Tombstone } from './data.js';
import { extractSyncPayload, encodeBasicAuth, ensureWebDavDir, resolveWebDavUrls, pushWebDav, type SyncedNavData } from './webdav.js';
import { migrateData } from './model.js';
import type { WebDavConfig } from './storage.js';

export const SNAPSHOT_FORMAT_VERSION = 1;
export const LAST_PROTECTED_HASH_KEY = 'spacenav:last-protected-snapshot-hash';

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
    addedBookmarks: number;    // Bookmarks present in snapshot but not in current
    removedBookmarks: number;  // Bookmarks present in current but not in snapshot
    modifiedBookmarks: number; // Bookmarks with same ID but different name/url
    unchangedBookmarks: number;
  };
  wallpaper: {
    enabled: boolean;
    hasAsset: boolean;
    assetId?: string;
  };
}

/** Compute SHA-256 hex digest using Web Crypto API */
export async function computeSha256(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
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
  
  // 12-char cryptographically safe random hex
  const randBytes = new Uint8Array(6);
  crypto.getRandomValues(randBytes);
  const randHex = Array.from(randBytes).map(b => b.toString(16).padStart(2, '0')).join('');

  const snapshotId = `${y}${m}${d}T${hh}${mm}${ss}Z-${randHex}`;
  const createdAt = date.toISOString();
  const filename = `${snapshotId}.json`;
  return { filename, snapshotId, createdAt };
}

export function getHistoryDirUrl(targetDirUrl: string): string {
  const base = targetDirUrl.endsWith('/') ? targetDirUrl : targetDirUrl + '/';
  return `${base}history/`;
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

/** Parse and validate downloaded snapshot JSON */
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
    return { valid: false, error: `快照版本较新 (v${meta.formatVersion})，当前扩展仅支持 v${SNAPSHOT_FORMAT_VERSION}，已中止解析。` };
  }

  if (!obj.data || typeof obj.data !== 'object') {
    return { valid: false, error: '快照缺少核心数据负载（data）。' };
  }

  // Verify SHA-256 contentHash if provided
  if (meta.contentHash) {
    const canonicalDataJson = JSON.stringify(obj.data);
    const computedHash = await computeSha256(canonicalDataJson);
    if (computedHash !== meta.contentHash) {
      return { valid: false, error: '快照数据 SHA-256 校验和不匹配，数据可能已遭篡改或下载损坏。' };
    }
  }

  // Validate data model compliance using migrateData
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

let inMemoryLastProtectedHash: string | null = null;

/** Read last protected hash from storage */
export async function getLastProtectedHash(): Promise<string | null> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const res = await chrome.storage.local.get(LAST_PROTECTED_HASH_KEY);
    return typeof res[LAST_PROTECTED_HASH_KEY] === 'string' ? res[LAST_PROTECTED_HASH_KEY] : null;
  }
  if (typeof localStorage !== 'undefined') {
    return localStorage.getItem(LAST_PROTECTED_HASH_KEY);
  }
  return inMemoryLastProtectedHash;
}

/** Save last protected hash to storage */
export async function setLastProtectedHash(hash: string): Promise<void> {
  inMemoryLastProtectedHash = hash;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [LAST_PROTECTED_HASH_KEY]: hash });
  } else if (typeof localStorage !== 'undefined') {
    localStorage.setItem(LAST_PROTECTED_HASH_KEY, hash);
  }
}

/** Reset in-memory test cache (useful for isolated tests) */
export function resetLastProtectedHashCache(): void {
  inMemoryLastProtectedHash = null;
}

/** Upload a historical snapshot to WebDAV */
export async function uploadSnapshotToWebDav(
  config: WebDavConfig,
  data: SyncedNavData,
  reason: 'pre-sync' | 'manual' | 'pre-restore' = 'manual',
): Promise<{ success: boolean; filename: string; snapshotId: string; hash: string }> {
  const urls = resolveWebDavUrls(config);
  const historyDirUrl = getHistoryDirUrl(urls.targetDirUrl);
  const auth = encodeBasicAuth(config.username, config.password);

  const { filename, record, json, hash } = await serializeSnapshot(data, reason);
  const snapshotId = record.metadata.snapshotId;
  const targetFileUrl = `${historyDirUrl}${filename}`;

  let res = await fetch(targetFileUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: json,
  });

  // If directory doesn't exist, create it via MKCOL and retry once
  if (res.status === 404 || res.status === 409) {
    await ensureWebDavDir(historyDirUrl, auth);
    res = await fetch(targetFileUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: json,
    });
  }

  if (!res.ok) {
    throw new Error(`创建历史快照失败: HTTP ${res.status} ${res.statusText}`);
  }

  await setLastProtectedHash(hash);
  return { success: true, filename, snapshotId, hash };
}

/**
 * Pre-sync protection:
 * Checks if current remote data has been backed up. If not, writes immutable snapshot to history/
 */
export async function protectRemoteSnapshotBeforeSync(
  config: WebDavConfig,
  remoteData: SyncedNavData,
): Promise<{ protected: boolean; snapshotFilename?: string; hash: string }> {
  const canonicalDataJson = JSON.stringify(remoteData);
  const hash = await computeSha256(canonicalDataJson);

  const lastHash = await getLastProtectedHash();
  if (lastHash === hash) {
    // Already backed up, skip duplicate upload
    return { protected: false, hash };
  }

  const result = await uploadSnapshotToWebDav(config, remoteData, 'pre-sync');
  return { protected: true, snapshotFilename: result.filename, hash };
}

/** Parse WebDAV PROPFIND response to find list of snapshots */
export function parsePropfindXml(xmlText: string, historyBaseUrl: string): HistoryItemSummary[] {
  const items: HistoryItemSummary[] = [];

  // Match each <response> block
  const responseRegex = /<(?:\w+:)?response[\s>][\s\S]*?<\/(?:\w+:)?response>/gi;
  const hrefRegex = /<(?:\w+:)?href>([^<]+)<\/(?:\w+:)?href>/i;
  const lengthRegex = /<(?:\w+:)?getcontentlength>(\d+)<\/(?:\w+:)?getcontentlength>/i;

  const matches = xmlText.match(responseRegex) ?? [];

  for (const block of matches) {
    const hrefMatch = block.match(hrefRegex);
    if (!hrefMatch) continue;
    let href = hrefMatch[1].trim();

    // Decode URL
    try { href = decodeURIComponent(href); } catch {}

    const filename = href.split('/').filter(Boolean).pop();
    if (!filename || !filename.endsWith('.json') || filename === 'spacenav-data.json') continue;

    const lenMatch = block.match(lengthRegex);
    const byteSize = lenMatch ? parseInt(lenMatch[1], 10) : 0;

    // Snapshot ID from filename: "20261102T074000Z-8f3a9e2d1c4b.json" -> "20261102T074000Z-8f3a9e2d1c4b"
    const snapshotId = filename.replace(/\.json$/i, '');
    
    // Parse approximate creation date from filename if possible
    let createdAt = '';
    const dateMatch = snapshotId.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/);
    if (dateMatch) {
      const [_, y, m, d, hh, mm, ss] = dateMatch;
      createdAt = `${y}-${m}-${d}T${hh}:${mm}:${ss}Z`;
    }

    const fullUrl = new URL(filename, historyBaseUrl).toString();

    items.push({
      filename,
      url: fullUrl,
      snapshotId,
      createdAt,
      byteSize,
    });
  }

  // Sort descending by snapshotId (chronological descending)
  items.sort((a, b) => b.snapshotId.localeCompare(a.snapshotId));
  return items;
}

/** List all available historical snapshots from WebDAV */
export async function listHistorySnapshots(config: WebDavConfig): Promise<HistoryItemSummary[]> {
  const urls = resolveWebDavUrls(config);
  const historyDirUrl = getHistoryDirUrl(urls.targetDirUrl);
  const auth = encodeBasicAuth(config.username, config.password);

  const res = await fetch(historyDirUrl, {
    method: 'PROPFIND',
    headers: {
      Authorization: `Basic ${auth}`,
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });

  if (res.status === 404) {
    return [];
  }

  if (!res.ok) {
    throw new Error(`获取历史快照列表失败: HTTP ${res.status} ${res.statusText}`);
  }

  const xmlText = await res.text();
  return parsePropfindXml(xmlText, historyDirUrl);
}

/** Download and verify a specific snapshot file */
export async function fetchHistorySnapshot(config: WebDavConfig, filename: string): Promise<HistorySnapshotRecord> {
  const urls = resolveWebDavUrls(config);
  const historyDirUrl = getHistoryDirUrl(urls.targetDirUrl);
  const auth = encodeBasicAuth(config.username, config.password);
  const fileUrl = `${historyDirUrl}${filename}`;

  const res = await fetch(fileUrl, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${auth}`,
    },
    cache: 'no-cache',
  });

  if (!res.ok) {
    throw new Error(`下载快照文件失败: HTTP ${res.status}`);
  }

  const text = await res.text();
  const validation = await validateSnapshotRecord(text);
  if (!validation.valid || !validation.record) {
    throw new Error(validation.error || '快照校验失败');
  }

  return validation.record;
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

/**
 * Execute safe full restoration:
 * 1. Pre-restore backup of current local data to WebDAV (if reachable).
 * 2. Reconcile Tombstones: remove tombstones for items that are revived by the snapshot.
 * 3. Update timestamps to now so the restored items will not be overwritten by past tombstones.
 * 4. Write locally via `onSaveLocal`.
 * 5. Push restored state to WebDAV as the new authoritative spacenav-data.json.
 */
export async function executeRestoreSnapshot(
  config: WebDavConfig | null,
  currentData: NavData,
  snapshotRecord: HistorySnapshotRecord,
  onSaveLocal: (next: NavData) => Promise<void>,
): Promise<{ success: boolean; restoredData: NavData; backupSnapshotId?: string }> {
  const now = Date.now();
  let backupSnapshotId: string | undefined;

  // 1. Pre-restore self-protection: backup current state
  if (config && config.serverUrl && config.username) {
    try {
      const currentPayload = extractSyncPayload(currentData, now);
      const backupResult = await uploadSnapshotToWebDav(config, currentPayload, 'pre-restore');
      backupSnapshotId = backupResult.snapshotId;
    } catch {
      // If pre-restore backup fails, do not proceed with destructive overwrite
      throw new Error('恢复前自动备份当前数据失败，为确保数据安全，已中止恢复流程。请检查 WebDAV 连接后重试。');
    }
  }

  // 2. Reconcile active items and clear conflicting tombstones
  const restoredItemIds = new Set<string>([
    ...snapshotRecord.data.spaces.map((s: Space) => s.id),
    ...snapshotRecord.data.folders.map((f: Folder) => f.id),
    ...snapshotRecord.data.groups.map((g: Group) => g.id),
    ...snapshotRecord.data.bookmarks.map((b: Bookmark) => b.id),
    ...(snapshotRecord.data.tags ?? []).map((t: BookmarkTag) => t.id),
  ]);

  // Retain only tombstones that are genuinely deleted in the snapshot,
  // completely eliminating tombstones for items that are being restored!
  const cleanedTombstones = (snapshotRecord.data.tombstones ?? []).filter((t: Tombstone) => !restoredItemIds.has(t.id));

  // Stamp bookmarks and groups with current timestamp so other clients won't re-delete them
  const updatedBookmarks = snapshotRecord.data.bookmarks.map((b: Bookmark) => ({
    ...b,
    updatedAt: now,
  }));
  const updatedGroups = snapshotRecord.data.groups.map((g: Group) => ({
    ...g,
    updatedAt: now,
  }));

  const targetSpaceId = snapshotRecord.data.spaces.some((s: Space) => s.id === currentData.preferences.spaceId)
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
      spaceId: targetSpaceId,
      // Retain machine-local settings
      ...(currentData.preferences.searchEngine ? { searchEngine: currentData.preferences.searchEngine } : {}),
      selectedFolders: currentData.preferences.selectedFolders,
      updatedAt: now,
    },
  });

  // 3. Write locally via lock
  await onSaveLocal(restoredNavData);

  // 4. Push to WebDAV if connected, establishing new authoritative baseline
  if (config && config.serverUrl && config.username) {
    const payload = extractSyncPayload(restoredNavData, now);
    await pushWebDav(config, payload);
  }

  return {
    success: true,
    restoredData: restoredNavData,
    backupSnapshotId,
  };
}
