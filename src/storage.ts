import { createInitialData, migrateData } from './model.js';
import type { NavData, Network, SearchEngine } from './data.js';
import { fetchServerNavigation, isServerMode, pushServerNavigation, setServerMode } from './apiClient.js';

export { isServerMode, setServerMode };

export const STORAGE_KEY = 'spaceNavData';
export const DEVICE_PREFS_KEY = 'spaceNavDevicePrefs';
export const SERVER_CONNECTION_KEY = 'spaceNavServerConnection';
export const SYNC_STATUS_KEY = 'spaceNavSyncStatus';
export const LAST_SYNC_KEY = 'spaceNavLastSyncTime';

const NAVIGATION_LOCK = 'spacenav:navigation-data';
let fallbackQueue = Promise.resolve();

export const isExtension = () => typeof chrome !== 'undefined' && !!chrome.runtime?.id && !!chrome.storage?.local;

interface DeviceLocalPrefs {
  spaceId?: string;
  selectedFolders?: Record<string, string | null>;
  network?: Network;
  searchEngine?: SearchEngine;
}

function readDeviceLocalPrefs(): DeviceLocalPrefs | null {
  if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') return null;
  try {
    const raw = localStorage.getItem(DEVICE_PREFS_KEY);
    return raw ? (JSON.parse(raw) as DeviceLocalPrefs) : null;
  } catch {
    return null;
  }
}

function writeDeviceLocalPrefs(data: NavData): void {
  if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') return;
  try {
    const prefs: DeviceLocalPrefs = {
      spaceId: data.preferences.spaceId,
      selectedFolders: data.preferences.selectedFolders,
      network: data.preferences.network,
      ...(data.preferences.searchEngine ? { searchEngine: data.preferences.searchEngine } : {}),
    };
    localStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore local storage errors in server mode
  }
}

function applyDeviceLocalPrefs(serverData: NavData): NavData {
  const localPrefs = readDeviceLocalPrefs();
  if (!localPrefs) return serverData;

  const validSpaceId =
    localPrefs.spaceId && serverData.spaces.some(s => s.id === localPrefs.spaceId)
      ? localPrefs.spaceId
      : serverData.preferences.spaceId;

  const selectedFolders: Record<string, string | null> = { ...serverData.preferences.selectedFolders };
  if (localPrefs.selectedFolders && typeof localPrefs.selectedFolders === 'object') {
    for (const space of serverData.spaces) {
      const candidate = localPrefs.selectedFolders[space.id];
      if (candidate === null || serverData.folders.some(f => f.id === candidate && f.spaceId === space.id)) {
        selectedFolders[space.id] = candidate;
      }
    }
  }

  const network: Network =
    localPrefs.network === 'external' || localPrefs.network === 'internal'
      ? localPrefs.network
      : serverData.preferences.network;

  const searchEngine: SearchEngine | undefined =
    localPrefs.searchEngine === 'google' || localPrefs.searchEngine === 'bing'
      ? localPrefs.searchEngine
      : serverData.preferences.searchEngine;

  return {
    ...serverData,
    preferences: {
      ...serverData.preferences,
      spaceId: validSpaceId,
      selectedFolders,
      network,
      ...(searchEngine ? { searchEngine } : {}),
    },
  };
}

async function loadUnlocked(): Promise<NavData> {
  if (isExtension()) {
    const stored = await chrome.storage.local.get([STORAGE_KEY, 'spaces', 'folders', 'bookmarks', 'views', 'spaceId', 'selectedFolders', 'network']);
    if (stored[STORAGE_KEY] !== undefined) return migrateData(stored[STORAGE_KEY]);
    if (stored.spaces !== undefined || stored.bookmarks !== undefined) return migrateData(stored);
    return createInitialData();
  }
  if (isServerMode()) {
    const remote = await fetchServerNavigation();
    const migrated = applyDeviceLocalPrefs(migrateData(remote.data));
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      }
    } catch {
      // Ignore cache quota errors when server is authoritative
    }
    return migrated;
  }
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === null ? createInitialData() : migrateData(JSON.parse(raw));
}

async function saveUnlocked(data: NavData): Promise<NavData> {
  if (isExtension()) {
    await chrome.storage.local.set({ [STORAGE_KEY]: data });
    return data;
  }
  if (isServerMode()) {
    writeDeviceLocalPrefs(data);
    const saved = await pushServerNavigation(data);
    const migrated = applyDeviceLocalPrefs(migrateData(saved.data));
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      }
    } catch {
      // Ignore cache quota errors when server is authoritative
    }
    return migrated;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  return data;
}

function withNavigationLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks) return locks.request<Promise<T>>(NAVIGATION_LOCK, { mode: 'exclusive' }, work).then(result => result);

  const result = fallbackQueue.catch(() => undefined).then(work);
  fallbackQueue = result.then(() => undefined, () => undefined);
  return result;
}

/** Short read-only Nav snapshot transaction for local derived-cache commits. */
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
    return await saveUnlocked(next);
  });
}

export function initializeNavigation(): Promise<NavData> {
  return transactNavigation(current => current, { skipUnchanged: isServerMode() });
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
  if (!isServerMode()) {
    return () => window.removeEventListener('storage', listener);
  }

  let lastWakeAt = 0;
  const wakeRefresh = () => {
    const now = Date.now();
    if (now - lastWakeAt < 2500) return;
    lastWakeAt = now;
    onChange(undefined);
  };
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      wakeRefresh();
    }
  };
  window.addEventListener('focus', wakeRefresh);
  window.addEventListener('online', wakeRefresh);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener('focus', wakeRefresh);
    window.removeEventListener('online', wakeRefresh);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  };
}

export interface ServerConnectionConfig {
  serverUrl: string;
  username: string;
  token: string;
  role?: 'admin' | 'user';
  autoSync: boolean;
}

export interface SyncStatusRecord {
  lastSyncTime: number;
  status: 'idle' | 'syncing' | 'success' | 'error';
  message: string;
  etag?: string | null;
}

export async function loadServerConnection(): Promise<ServerConnectionConfig | null> {
  let stored: Record<string, unknown> | null = null;
  if (isExtension()) {
    const result = await chrome.storage.local.get(SERVER_CONNECTION_KEY);
    stored = (result[SERVER_CONNECTION_KEY] as Record<string, unknown>) || null;
  } else if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
    const raw = localStorage.getItem(SERVER_CONNECTION_KEY);
    stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  }
  if (!stored || !stored.serverUrl || !stored.username || !stored.token) return null;

  return {
    serverUrl: String(stored.serverUrl),
    username: String(stored.username),
    token: String(stored.token),
    ...(stored.role === 'admin' || stored.role === 'user' ? { role: stored.role } : {}),
    autoSync: stored.autoSync !== false,
  };
}

export async function saveServerConnection(config: ServerConnectionConfig | null): Promise<void> {
  if (isExtension()) {
    if (config === null) await chrome.storage.local.remove(SERVER_CONNECTION_KEY);
    else await chrome.storage.local.set({ [SERVER_CONNECTION_KEY]: config });
  } else if (typeof localStorage !== 'undefined') {
    if (config === null) localStorage.removeItem(SERVER_CONNECTION_KEY);
    else localStorage.setItem(SERVER_CONNECTION_KEY, JSON.stringify(config));
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('spacenav:server-connection'));
  }
}

export async function loadSyncStatus(): Promise<SyncStatusRecord | null> {
  if (isExtension()) {
    const result = await chrome.storage.local.get(SYNC_STATUS_KEY);
    return (result[SYNC_STATUS_KEY] as SyncStatusRecord) || null;
  }
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(SYNC_STATUS_KEY);
  return raw ? JSON.parse(raw) : null;
}

export async function saveSyncStatus(status: SyncStatusRecord): Promise<void> {
  if (isExtension()) await chrome.storage.local.set({ [SYNC_STATUS_KEY]: status });
  else if (typeof localStorage !== 'undefined') localStorage.setItem(SYNC_STATUS_KEY, JSON.stringify(status));
}

export async function loadLastSyncTime(): Promise<number | null> {
  if (isExtension()) {
    const result = await chrome.storage.local.get(LAST_SYNC_KEY);
    return typeof result[LAST_SYNC_KEY] === 'number' ? result[LAST_SYNC_KEY] : null;
  }
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(LAST_SYNC_KEY);
  return raw ? Number(raw) : null;
}

export async function saveLastSyncTime(timestamp: number): Promise<void> {
  if (isExtension()) await chrome.storage.local.set({ [LAST_SYNC_KEY]: timestamp });
  else if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_SYNC_KEY, String(timestamp));
}
