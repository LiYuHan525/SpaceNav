import type { Bookmark } from './data.js';
import { getActiveRemoteConnection, normalizeServerUrl } from './apiClient.js';
import { sha256HexSync } from './sha256.js';
import { isExtension, loadServerConnection } from './storage.js';

const UPLOADED_FAVICONS_KEY = 'spaceNavUploadedFavicons';
const SYNCED_FAVICONS_CACHE_KEY = 'spaceNavSyncedFavicons';
const SENTINEL_URL = 'https://spacenav-nonexistent-favicon-sentinel.invalid/';
const MAX_LOCAL_SYNCED_ICONS = 250;
const MAX_UPLOAD_BYTES = 256 * 1024;

interface UploadedFaviconMeta {
  hash: string;
  uploadedAt: number;
}

interface SyncedFaviconCacheEntry {
  dataUrl: string;
  updatedAt: number;
}

const memoryResolved = new Map<string, string | null>();
const inFlightResolve = new Map<string, Promise<string | null>>();
let sentinelHashPromise: Promise<string | null> | null = null;
let uploadedMetaCache: Record<string, UploadedFaviconMeta> | null = null;
let syncedIconCache: Record<string, SyncedFaviconCacheEntry> | null = null;

function originOf(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function readLocalRecord<T>(key: string): Promise<Record<string, T>> {
  if (!isExtension()) return {};
  try {
    const res = await chrome.storage.local.get(key);
    const val = res[key];
    return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, T>) : {};
  } catch {
    return {};
  }
}

async function writeLocalRecord(key: string, record: unknown): Promise<void> {
  if (!isExtension()) return;
  try {
    await chrome.storage.local.set({ [key]: record });
  } catch {}
}

async function getUploadedMeta(): Promise<Record<string, UploadedFaviconMeta>> {
  if (!uploadedMetaCache) {
    uploadedMetaCache = await readLocalRecord<UploadedFaviconMeta>(UPLOADED_FAVICONS_KEY);
  }
  return uploadedMetaCache;
}

async function getSyncedCache(): Promise<Record<string, SyncedFaviconCacheEntry>> {
  if (!syncedIconCache) {
    syncedIconCache = await readLocalRecord<SyncedFaviconCacheEntry>(SYNCED_FAVICONS_CACHE_KEY);
  }
  return syncedIconCache;
}

async function saveSyncedIconLocal(origin: string, dataUrl: string): Promise<void> {
  const cache = await getSyncedCache();
  cache[origin] = { dataUrl, updatedAt: Date.now() };
  const keys = Object.keys(cache);
  if (keys.length > MAX_LOCAL_SYNCED_ICONS) {
    keys
      .sort((a, b) => (cache[a]?.updatedAt ?? 0) - (cache[b]?.updatedAt ?? 0))
      .slice(0, keys.length - MAX_LOCAL_SYNCED_ICONS)
      .forEach(k => { delete cache[k]; });
  }
  await writeLocalRecord(SYNCED_FAVICONS_CACHE_KEY, cache);
}

async function resolveRemoteServer(): Promise<{ serverUrl: string; token: string } | null> {
  const active = getActiveRemoteConnection();
  if (active?.serverUrl && active?.token) {
    return { serverUrl: normalizeServerUrl(active.serverUrl), token: active.token };
  }
  const stored = await loadServerConnection().catch(() => null);
  if (stored?.serverUrl && stored?.token) {
    try {
      return { serverUrl: normalizeServerUrl(stored.serverUrl), token: stored.token };
    } catch {
      return null;
    }
  }
  return null;
}

function extensionFaviconUrl(pageUrl: string): string {
  const favicon = new URL(chrome.runtime.getURL('/_favicon/'));
  favicon.searchParams.set('pageUrl', pageUrl);
  favicon.searchParams.set('size', '64');
  return favicon.href;
}

async function fetchLocalFaviconBytes(pageUrl: string): Promise<{ bytes: Uint8Array; mime: string; hash: string } | null> {
  try {
    const res = await fetch(extensionFaviconUrl(pageUrl));
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return null;
    const bytes = new Uint8Array(buf);
    const mime = (res.headers.get('content-type') || 'image/png').split(';')[0].trim() || 'image/png';
    return { bytes, mime, hash: sha256HexSync(bytes) };
  } catch {
    return null;
  }
}

/**
 * Compute Chromium's default empty-globe placeholder SHA-256 once per session using a guaranteed
 * non-existent sentinel URL, so we never confuse real monochrome icons (like GitHub) with the globe.
 */
async function getDefaultGlobeHash(): Promise<string | null> {
  if (!sentinelHashPromise) {
    sentinelHashPromise = fetchLocalFaviconBytes(SENTINEL_URL).then(res => res?.hash ?? null);
  }
  return sentinelHashPromise;
}

async function uploadIconToServer(
  origin: string,
  pageUrl: string,
  bytes: Uint8Array,
  mime: string,
  hash: string,
): Promise<void> {
  if (bytes.length > MAX_UPLOAD_BYTES) return;
  const conn = await resolveRemoteServer();
  if (!conn) return;

  const uploaded = await getUploadedMeta();
  const destKey = `${conn.serverUrl}|${origin}`;
  if (uploaded[destKey]?.hash === hash) return;

  try {
    const res = await fetch(`${conn.serverUrl}/api/favicon`, {
      method: 'POST',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${conn.token}`,
      },
      body: JSON.stringify({
        url: pageUrl,
        mime,
        dataBase64: bytesToBase64(bytes),
      }),
    });
    if (res.ok) {
      uploaded[destKey] = { hash, uploadedAt: Date.now() };
      await writeLocalRecord(UPLOADED_FAVICONS_KEY, uploaded);
    }
  } catch {
    // Non-fatal: will retry on a future load
  }
}

async function downloadIconFromServer(origin: string, pageUrl: string): Promise<string | null> {
  const conn = await resolveRemoteServer();
  if (!conn) return null;

  try {
    const res = await fetch(
      `${conn.serverUrl}/api/favicon?url=${encodeURIComponent(pageUrl)}`,
      {
        method: 'GET',
        credentials: 'omit',
        headers: { Authorization: `Bearer ${conn.token}` },
      },
    );
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_UPLOAD_BYTES) return null;
    const bytes = new Uint8Array(buf);
    const mime = (res.headers.get('content-type') || 'image/png').split(';')[0].trim() || 'image/png';
    const dataUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
    await saveSyncedIconLocal(origin, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

/**
 * Resolve a bookmark's favicon in Extension mode with bidirectional server sync:
 * 1. If Chrome's local `/_favicon/` has a real icon (not the default globe), use it and
 *    silently upload it to the connected SpaceNav server so Web UI & other devices receive it.
 * 2. If Chrome's local cache only has the default globe (e.g. fresh device / synced bookmark),
 *    fall back to our locally cached synced icon or download it from the connected server.
 * 3. If neither has an icon, return null so SiteIcon renders the clean colored letter badge.
 */
export async function resolveExtensionFavicon(pageUrl: string): Promise<string | null> {
  if (!isExtension()) return null;
  const origin = originOf(pageUrl);
  if (!origin) return null;

  if (memoryResolved.has(origin)) {
    return memoryResolved.get(origin) ?? null;
  }

  const existingFlight = inFlightResolve.get(origin);
  if (existingFlight) return existingFlight;

  const work = (async (): Promise<string | null> => {
    const [localIcon, globeHash] = await Promise.all([
      fetchLocalFaviconBytes(pageUrl),
      getDefaultGlobeHash(),
    ]);

    const hasRealLocalIcon = Boolean(localIcon && (!globeHash || localIcon.hash !== globeHash));
    if (hasRealLocalIcon && localIcon) {
      const localUrl = extensionFaviconUrl(pageUrl);
      memoryResolved.set(origin, localUrl);
      // Fire-and-forget upload to server cache
      void uploadIconToServer(origin, pageUrl, localIcon.bytes, localIcon.mime, localIcon.hash);
      return localUrl;
    }

    // Local browser doesn't have a real favicon yet -> check synced local cache first
    const syncedCache = await getSyncedCache();
    if (syncedCache[origin]?.dataUrl) {
      memoryResolved.set(origin, syncedCache[origin].dataUrl);
      return syncedCache[origin].dataUrl;
    }

    // Pull synced icon from connected SpaceNav server
    const remoteDataUrl = await downloadIconFromServer(origin, pageUrl);
    memoryResolved.set(origin, remoteDataUrl);
    return remoteDataUrl;
  })().finally(() => {
    inFlightResolve.delete(origin);
  });

  inFlightResolve.set(origin, work);
  return work;
}

/**
 * Background batch sync: inspect all bookmarks across all Spaces/folders and upload any
 * real local favicons the browser already has so Web UI & other devices stay up-to-date.
 */
export async function syncAllBookmarkFavicons(bookmarks: Bookmark[]): Promise<void> {
  if (!isExtension() || bookmarks.length === 0) return;
  const conn = await resolveRemoteServer();
  if (!conn) return;

  const seenOrigins = new Set<string>();
  const urlsToSync: Array<{ origin: string; url: string }> = [];
  for (const bm of bookmarks) {
    for (const raw of [bm.internalUrl, bm.externalUrl]) {
      if (!raw) continue;
      const origin = originOf(raw);
      if (origin && !seenOrigins.has(origin)) {
        seenOrigins.add(origin);
        urlsToSync.push({ origin, url: raw });
      }
    }
  }

  const globeHash = await getDefaultGlobeHash();
  for (const item of urlsToSync) {
    const localIcon = await fetchLocalFaviconBytes(item.url);
    if (localIcon && (!globeHash || localIcon.hash !== globeHash)) {
      await uploadIconToServer(item.origin, item.url, localIcon.bytes, localIcon.mime, localIcon.hash);
    }
  }
}
