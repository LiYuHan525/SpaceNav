import type { Bookmark } from './data.js';
import { bookmarkSearchKey, compactPinyinText, hasChinese } from './pinyinIndex.js';
import type { BookmarkPinyinIndex, BookmarkSearchIndex } from './pinyinIndex.js';

let loaded: typeof import('pinyin-pro') | undefined;
let loading: Promise<void> | undefined;

/** Only cache maintenance calls this; a complete index needs no dictionary module. */
export function loadPinyinModule(): Promise<void> {
  if (loaded) return Promise.resolve();
  return loading ??= import('pinyin-pro').then(module => { loaded = module; }).catch(error => {
    loading = undefined; // A later focus/online/navigation change may retry, without polling.
    throw error;
  });
}

/** The caller loads the dictionary once before generating missing Chinese entries. */
export function indexBookmarkName(name: string): BookmarkPinyinIndex {
  if (hasChinese(name) && !loaded) throw new Error('拼音模块尚未加载。');
  const tokens = hasChinese(name)
    ? loaded!.pinyin(name, { type: 'all', toneType: 'none', nonZh: 'consecutive', v: true })
    : [{ origin: name, pinyin: '', isZh: false }];
  let fullPinyin = '', initials = '';
  const syllableOffsets: number[] = [];
  for (const token of tokens) {
    const text = compactPinyinText(token.isZh ? token.pinyin : token.origin);
    if (!text) continue;
    syllableOffsets.push(fullPinyin.length);
    fullPinyin += text;
    initials += token.isZh ? text[0] : text;
  }
  return { sourceName: name, normalizedName: name.toLowerCase(), fullPinyin, initials, syllableOffsets };
}

/** Explicit generation helper, never called by searchBookmarks. */
export function buildBookmarkPinyinIndex(bookmarks: readonly Bookmark[], previous: BookmarkSearchIndex = new Map()): BookmarkSearchIndex {
  const next = new Map<string, BookmarkPinyinIndex>();
  for (const bookmark of bookmarks) {
    const key = bookmarkSearchKey(bookmark), cached = previous.get(key);
    next.set(key, cached?.sourceName === bookmark.name ? cached : indexBookmarkName(bookmark.name));
  }
  return next;
}
