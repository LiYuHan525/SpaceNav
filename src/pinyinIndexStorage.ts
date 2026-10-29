import type { Bookmark } from './data.js';
import { bookmarkSearchKey, compactPinyinText, hasChinese } from './pinyinIndex.js';
import type { BookmarkPinyinIndex, BookmarkSearchIndex } from './pinyinIndex.js';
import { indexBookmarkName, loadPinyinModule } from './pinyinGenerator.js';
import { isExtension, withNavigationSnapshot } from './storage.js';

export const PINYIN_INDEX_KEY = 'spacenav:pinyin-index';
// Bump when normalization, syllable boundaries or the pinned pronunciation algorithm changes.
export const PINYIN_INDEX_VERSION = 1;
type StoredEntry = BookmarkPinyinIndex & { integrity: string };
export interface PersistedPinyinIndex { version: number; entries: Record<string, StoredEntry> }
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

// Lightweight corruption check, not a security signature. Includes identity and algorithm version.
function integrity(key: string, entry: BookmarkPinyinIndex): string {
  const text = JSON.stringify([PINYIN_INDEX_VERSION, key, entry.sourceName, entry.normalizedName, entry.fullPinyin, entry.initials, entry.syllableOffsets]);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

export function validPinyinEntry(key: string, value: unknown, bookmark: Bookmark): value is StoredEntry {
  const entry = record(value);
  if (key !== bookmarkSearchKey(bookmark) || entry.sourceName !== bookmark.name || entry.normalizedName !== bookmark.name.toLowerCase()) return false;
  if (typeof entry.fullPinyin !== 'string' || typeof entry.initials !== 'string' || !Array.isArray(entry.syllableOffsets)) return false;
  if (entry.fullPinyin.length > Math.max(64, bookmark.name.length * 16) || entry.initials.length > entry.fullPinyin.length) return false;
  if (compactPinyinText(entry.fullPinyin) !== entry.fullPinyin || compactPinyinText(entry.initials) !== entry.initials) return false;
  const offsets = entry.syllableOffsets;
  if (offsets.length > bookmark.name.length || (entry.fullPinyin.length > 0 ? offsets[0] !== 0 || !entry.initials.length : offsets.length !== 0 || entry.initials.length !== 0)) return false;
  if (!offsets.every((offset, i) => Number.isInteger(offset) && offset >= 0 && offset < (entry.fullPinyin as string).length && (i === 0 || offset > offsets[i - 1]))) return false;
  return typeof entry.integrity === 'string' && entry.integrity === integrity(key, entry as unknown as BookmarkPinyinIndex);
}

export function decodePinyinIndex(value: unknown, bookmarks: readonly Bookmark[]): BookmarkSearchIndex {
  const raw = record(value), entries = record(raw.entries), index = new Map<string, BookmarkPinyinIndex>();
  if (raw.version !== PINYIN_INDEX_VERSION) return index;
  for (const bookmark of bookmarks) {
    const key = bookmarkSearchKey(bookmark), entry = entries[key];
    if (validPinyinEntry(key, entry, bookmark)) {
      index.set(key, { sourceName: entry.sourceName, normalizedName: entry.normalizedName, fullPinyin: entry.fullPinyin, initials: entry.initials, syllableOffsets: [...entry.syllableOffsets] });
    }
  }
  return index;
}

export function serializePinyinIndex(index: BookmarkSearchIndex): PersistedPinyinIndex {
  const entries: Record<string, StoredEntry> = Object.create(null);
  for (const key of [...index.keys()].sort()) {
    const entry = index.get(key)!;
    entries[key] = { ...entry, integrity: integrity(key, entry) };
  }
  return { version: PINYIN_INDEX_VERSION, entries };
}

// Chrome may return stored object fields in a different order than the writer.
function samePersistedIndex(value: unknown, next: PersistedPinyinIndex): boolean {
  const raw = record(value), entries = record(raw.entries);
  if (raw.entries !== entries || raw.version !== next.version || Object.keys(entries).length !== Object.keys(next.entries).length) return false;
  return Object.entries(next.entries).every(([key, entry]) => {
    const old = record(entries[key]);
    return old.sourceName === entry.sourceName && old.normalizedName === entry.normalizedName
      && old.fullPinyin === entry.fullPinyin && old.initials === entry.initials && old.integrity === entry.integrity
      && Array.isArray(old.syllableOffsets) && old.syllableOffsets.length === entry.syllableOffsets.length
      && old.syllableOffsets.every((offset, i) => offset === entry.syllableOffsets[i]);
  });
}

async function readIndex(): Promise<unknown> {
  if (isExtension()) return (await chrome.storage.local.get(PINYIN_INDEX_KEY))[PINYIN_INDEX_KEY];
  const raw = localStorage.getItem(PINYIN_INDEX_KEY);
  try { return raw === null ? undefined : JSON.parse(raw); } catch { return undefined; }
}
async function writeIndex(value: PersistedPinyinIndex): Promise<void> {
  if (isExtension()) await chrome.storage.local.set({ [PINYIN_INDEX_KEY]: value });
  else localStorage.setItem(PINYIN_INDEX_KEY, JSON.stringify(value));
}

/** Load immediately; generate outside locks; merge only still-current names under the Nav lock. */
export async function refreshPinyinIndex(bookmarks: readonly Bookmark[], onAvailable?: (index: BookmarkSearchIndex) => void): Promise<BookmarkSearchIndex> {
  const raw = await readIndex(); // Failure must not be mistaken for an empty cache and overwritten.
  const restored = decodePinyinIndex(raw, bookmarks);
  onAvailable?.(restored);
  const missing = bookmarks.filter(bookmark => !restored.has(bookmarkSearchKey(bookmark)));
  const rawRecord = record(raw);
  if (!missing.length && rawRecord.version === PINYIN_INDEX_VERSION && rawRecord.entries === record(rawRecord.entries) && Object.keys(record(rawRecord.entries)).length === restored.size) return restored;

  const generated = new Map<string, BookmarkPinyinIndex>();
  let generationError: unknown;
  let chineseReady = true;
  if (missing.some(bookmark => hasChinese(bookmark.name))) {
    try { await loadPinyinModule(); } catch (error) { chineseReady = false; generationError = error; }
  }
  for (const bookmark of missing) {
    if (!chineseReady && hasChinese(bookmark.name)) continue;
    try { generated.set(bookmarkSearchKey(bookmark), indexBookmarkName(bookmark.name)); }
    catch (error) { generationError ??= error; }
  }
  if (generated.size) onAvailable?.(new Map([...restored, ...generated]));

  const committed = await withNavigationSnapshot(async current => {
    // Another tab may have published new entries during dictionary loading/generation.
    const latestRaw = await readIndex();
    const next = new Map(decodePinyinIndex(latestRaw, current.bookmarks));
    for (const bookmark of current.bookmarks) {
      const key = bookmarkSearchKey(bookmark), entry = generated.get(key);
      if (!next.has(key) && entry?.sourceName === bookmark.name) next.set(key, entry);
    }
    const packed = serializePinyinIndex(next);
    if (!samePersistedIndex(latestRaw, packed)) await writeIndex(packed);
    return next;
  });
  onAvailable?.(committed);
  // Partial success remains persisted; retry on a later focus/online/bookmark change.
  if (generationError) throw generationError;
  return committed;
}

export function subscribePinyinIndex(onChange: () => void): () => void {
  if (isExtension()) {
    const listener = (changes: Record<string, unknown>, area: string) => { if (area === 'local' && PINYIN_INDEX_KEY in changes) onChange(); };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }
  const listener = (event: StorageEvent) => { if (event.key === PINYIN_INDEX_KEY) onChange(); };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}
