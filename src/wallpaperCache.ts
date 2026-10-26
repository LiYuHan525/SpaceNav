import { wallpaperAssetKey, wallpaperFile } from './wallpaperModel.js';
import type { WallpaperRef } from './wallpaperModel.js';
import { validateWallpaperBlob } from './wallpaperImage.js';

const DATABASE_NAME = 'spacenav-wallpapers';
const STORE_NAME = 'assets';

interface WallpaperEntry {
  key: string;
  blob: Blob;
  uploadedTo: string[];
  lastUsed: number;
}

function cacheKey(ref: WallpaperRef): string {
  wallpaperFile(ref);
  return wallpaperAssetKey(ref);
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前环境无法使用背景图片缓存。')); return; }
    const request = indexedDB.open(DATABASE_NAME, 1);
    let failed = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
    };
    request.onsuccess = () => {
      if (failed) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => { failed = true; reject(request.error ?? new Error('无法打开背景图片缓存。')); };
    request.onblocked = () => { failed = true; reject(new Error('背景图片缓存正被其他页面占用。')); };
  });
}

async function withStore<T>(mode: IDBTransactionMode, initial: T, work: (store: IDBObjectStore, setResult: (value: T) => void) => void): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      let result = initial;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error ?? new Error('背景图片缓存操作已中止。'));
      transaction.onerror = () => reject(transaction.error ?? new Error('背景图片缓存操作失败。'));
      try { work(transaction.objectStore(STORE_NAME), value => { result = value; }); }
      catch (error) { transaction.abort(); reject(error); }
    });
  } finally { database.close(); }
}

function validEntry(value: unknown, key: string): value is WallpaperEntry {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<WallpaperEntry>;
  return item.key === key && item.blob instanceof Blob && typeof item.lastUsed === 'number' && Number.isFinite(item.lastUsed);
}

function uploadedDestinations(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const uploadedTo = (value as Partial<WallpaperEntry>).uploadedTo;
  return Array.isArray(uploadedTo) ? [...new Set(uploadedTo.filter((item): item is string => typeof item === 'string' && !!item))] : [];
}

function readEntry(key: string): Promise<unknown> {
  return withStore<unknown>('readonly', undefined, (store, setResult) => {
    const request = store.get(key);
    request.onsuccess = () => setResult(request.result);
  });
}

function deleteEntry(key: string): Promise<void> {
  return withStore<void>('readwrite', undefined, store => { store.delete(key); });
}

export async function getWallpaperBlob(ref: WallpaperRef): Promise<Blob | null> {
  const key = cacheKey(ref);
  const entry = await readEntry(key);
  if (entry === undefined) return null;
  if (!validEntry(entry, key)) { await deleteEntry(key); return null; }
  try { await validateWallpaperBlob(ref, entry.blob); }
  catch { await deleteEntry(key); return null; }
  await withStore<void>('readwrite', undefined, store => {
    const request = store.get(key);
    request.onsuccess = () => {
      if (validEntry(request.result, key)) store.put({ ...request.result, lastUsed: Date.now() });
    };
  });
  return entry.blob.type === ref.mime ? entry.blob : new Blob([entry.blob], { type: ref.mime });
}

export async function putWallpaperBlob(ref: WallpaperRef, blob: Blob): Promise<void> {
  await validateWallpaperBlob(ref, blob);
  const key = cacheKey(ref);
  const normalizedBlob = blob.type === ref.mime ? blob : new Blob([blob], { type: ref.mime });
  await withStore<void>('readwrite', undefined, store => {
    const request = store.get(key);
    request.onsuccess = () => store.put({ key, blob: normalizedBlob, uploadedTo: uploadedDestinations(request.result), lastUsed: Date.now() } satisfies WallpaperEntry);
  });
}

export async function isWallpaperUploaded(ref: WallpaperRef, destination: string): Promise<boolean> {
  const key = cacheKey(ref);
  const entry = await readEntry(key);
  return validEntry(entry, key) && uploadedDestinations(entry).includes(destination);
}

export async function markWallpaperUploaded(ref: WallpaperRef, destination: string): Promise<void> {
  if (!destination.trim()) throw new Error('背景图片上传目标无效。');
  const key = cacheKey(ref);
  await withStore<void>('readwrite', undefined, store => {
    const request = store.get(key);
    request.onsuccess = () => {
      const entry: unknown = request.result;
      if (!validEntry(entry, key)) return;
      store.put({ ...entry, uploadedTo: [...new Set([...uploadedDestinations(entry), destination])], lastUsed: Date.now() });
    };
  });
}

export async function pruneWallpaperCache(keep: WallpaperRef[]): Promise<void> {
  const preserved = new Set([...new Set(keep.map(cacheKey))].slice(0, 3));
  await withStore<void>('readwrite', undefined, store => {
    const entries: { key: IDBValidKey; value: unknown }[] = [];
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) { entries.push({ key: cursor.primaryKey, value: cursor.value }); cursor.continue(); return; }
      const recent = entries
        .filter((entry): entry is { key: string; value: WallpaperEntry } => typeof entry.key === 'string' && validEntry(entry.value, entry.key) && !preserved.has(entry.key))
        .sort((left, right) => right.value.lastUsed - left.value.lastUsed)[0];
      if (preserved.size < 3 && recent) preserved.add(recent.key);
      for (const entry of entries) {
        if (typeof entry.key !== 'string' || !preserved.has(entry.key)) store.delete(entry.key);
      }
    };
  });
}