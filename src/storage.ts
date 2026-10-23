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

export function loadNavigation(): Promise<NavData> {
  return withNavigationLock(loadUnlocked);
}

export async function saveNavigation(data: NavData): Promise<void> {
  await saveUnlocked(data);
}

export function transactNavigation(update: (current: NavData) => NavData): Promise<NavData> {
  return withNavigationLock(async () => {
    const current = await loadUnlocked();
    const next = update(current);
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
