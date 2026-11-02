import { createInitialData, migrateData } from './model.js';
import type { NavData } from './data.js';

export const STORAGE_KEY = 'spaceNavData';
const NAVIGATION_LOCK = 'spacenav:navigation-data';
let fallbackQueue = Promise.resolve();

export const isExtension = () => typeof chrome !== 'undefined' && !!chrome.runtime?.id && !!chrome.storage?.local;

async function loadUnlocked(): Promise<NavData> {
  if (isExtension()) {
    const stored = await chrome.storage.local.get([STORAGE_KEY, 'spaces', 'folders', 'bookmarks', 'views', 'spaceId', 'selectedFolders', 'network']);
    if (stored[STORAGE_KEY] !== undefined) return migrateData(stored[STORAGE_KEY]);
    if (stored.spaces !== undefined || stored.bookmarks !== undefined) return migrateData(stored);
    return createInitialData();
  }
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === null ? createInitialData() : migrateData(JSON.parse(raw));
}

async function saveUnlocked(data: NavData): Promise<void> {
  if (isExtension()) await chrome.storage.local.set({ [STORAGE_KEY]: data });
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function withNavigationLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // lib.dom types the lock callback synchronously, though browsers await its promise.
  if (locks) return locks.request<Promise<T>>(NAVIGATION_LOCK, { mode: 'exclusive' }, work).then(result => result);

  const result = fallbackQueue.catch(() => undefined).then(work);
  fallbackQueue = result.then(() => undefined, () => undefined);
  return result;
}

/** Short read-only Nav snapshot transaction for local derived-cache commits.
 * Do not call loadNavigation/transactNavigation inside the callback (same lock).
 */
export function withNavigationSnapshot<T>(read: (current: NavData) => Promise<T>): Promise<T> {
  return withNavigationLock(async () => read(await loadUnlocked()));
}

export function loadNavigation(): Promise<NavData> {
  return withNavigationLock(loadUnlocked);
}

export async function saveNavigation(data: NavData): Promise<void> {
  await saveUnlocked(data);
}

export function transactNavigation(update: (current: NavData) => NavData, options: { skipUnchanged?: boolean } = {}): Promise<NavData> {
  return withNavigationLock(async () => {
    const current = await loadUnlocked();
    const next = update(current);
    if (options.skipUnchanged && next === current) return current;
    await saveUnlocked(next);
    return next;
  });
}

export function initializeNavigation(): Promise<NavData> {
  return transactNavigation(current => current);
}

export function subscribeNavigation(onChange: (data: unknown) => void): () => void {
  if (isExtension()) {
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'local' && changes[STORAGE_KEY]) onChange(changes[STORAGE_KEY].newValue);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }
  const listener = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    if (event.newValue === null) { onChange(undefined); return; }
    try { onChange(JSON.parse(event.newValue)); } catch { /* Keep valid local state. */ }
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

export interface WebDavConfig {
  serverUrl: string;
  remoteDir?: string;
  username: string;
  password: string;
  autoSync: boolean;
  historyEnabled?: boolean;
}

export interface SyncStatusRecord {
  lastSyncTime: number;
  status: 'idle' | 'syncing' | 'success' | 'error';
  message: string;
  etag?: string | null;
}

export const WEBDAV_CONFIG_KEY = 'spaceNavWebDavConfig';
export const SYNC_STATUS_KEY = 'spaceNavSyncStatus';
export const LAST_SYNC_KEY = 'spaceNavLastSyncTime';

export async function loadWebDavConfig(): Promise<WebDavConfig | null> {
  let stored: Record<string, unknown> | null = null;
  if (isExtension()) {
    const result = await chrome.storage.local.get(WEBDAV_CONFIG_KEY);
    stored = (result[WEBDAV_CONFIG_KEY] as Record<string, unknown>) || null;
  } else {
    const raw = localStorage.getItem(WEBDAV_CONFIG_KEY);
    stored = raw ? JSON.parse(raw) : null;
  }
  if (!stored) return null;

  let serverUrl = String(stored.serverUrl || stored.url || '');
  const rawRemoteDir = typeof stored.remoteDir === 'string' ? stored.remoteDir.trim() : '';

  // If old config stored serverUrl and remoteDir separately, merge them into unified serverUrl
  if (serverUrl && rawRemoteDir && rawRemoteDir !== '/' && rawRemoteDir !== './') {
    try {
      const parsed = new URL(/^https?:\/\//i.test(serverUrl) ? serverUrl : 'https://' + serverUrl);
      const cleanRemote = rawRemoteDir.startsWith('/') ? rawRemoteDir : '/' + rawRemoteDir;
      const normalizedRemote = cleanRemote.endsWith('/') ? cleanRemote : cleanRemote + '/';
      const base = parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
      if (!base.endsWith(normalizedRemote.slice(0, -1))) {
        parsed.pathname = (base + normalizedRemote).replace(/\/+/g, '/');
        serverUrl = parsed.toString();
      }
    } catch {
      // Keep serverUrl as-is
    }
  }

  return {
    serverUrl,
    ...(rawRemoteDir ? { remoteDir: rawRemoteDir } : {}),
    username: String(stored.username || ''),
    password: String(stored.password || ''),
    autoSync: stored.autoSync === true,
  };
}

export async function saveWebDavConfig(config: WebDavConfig | null): Promise<void> {
  if (isExtension()) {
    if (config === null) await chrome.storage.local.remove(WEBDAV_CONFIG_KEY);
    else await chrome.storage.local.set({ [WEBDAV_CONFIG_KEY]: config });
  } else {
    if (config === null) localStorage.removeItem(WEBDAV_CONFIG_KEY);
    else localStorage.setItem(WEBDAV_CONFIG_KEY, JSON.stringify(config));
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('spacenav:webdav-config'));
}

export async function loadSyncStatus(): Promise<SyncStatusRecord | null> {
  if (isExtension()) {
    const result = await chrome.storage.local.get(SYNC_STATUS_KEY);
    return (result[SYNC_STATUS_KEY] as SyncStatusRecord) || null;
  }
  const raw = localStorage.getItem(SYNC_STATUS_KEY);
  return raw ? JSON.parse(raw) : null;
}

export async function saveSyncStatus(status: SyncStatusRecord): Promise<void> {
  if (isExtension()) await chrome.storage.local.set({ [SYNC_STATUS_KEY]: status });
  else localStorage.setItem(SYNC_STATUS_KEY, JSON.stringify(status));
}

export async function loadLastSyncTime(): Promise<number | null> {
  if (isExtension()) {
    const result = await chrome.storage.local.get(LAST_SYNC_KEY);
    return typeof result[LAST_SYNC_KEY] === 'number' ? result[LAST_SYNC_KEY] : null;
  }
  const raw = localStorage.getItem(LAST_SYNC_KEY);
  return raw ? Number(raw) : null;
}

export async function saveLastSyncTime(timestamp: number): Promise<void> {
  if (isExtension()) await chrome.storage.local.set({ [LAST_SYNC_KEY]: timestamp });
  else localStorage.setItem(LAST_SYNC_KEY, String(timestamp));
}
