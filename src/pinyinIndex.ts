import { pinyin } from 'pinyin-pro';
import type { Bookmark } from './data.js';

export interface BookmarkPinyinIndex {
  sourceName: string;
  normalizedName: string;
  fullPinyin: string;
  initials: string;
  syllableOffsets: number[];
}

export type BookmarkSearchIndex = ReadonlyMap<string, BookmarkPinyinIndex>;
export const bookmarkSearchKey = (bookmark: Pick<Bookmark, 'id' | 'spaceId'>) => JSON.stringify([bookmark.spaceId, bookmark.id]);
// Join word separators consistently; Latin letters/digits remain whole in initials.
export const compactPinyinText = (text: string) => text.toLowerCase().replace(/[\s_\-‐‑‒–—'’]+/gu, '');

export function indexBookmarkName(name: string): BookmarkPinyinIndex {
  const normalizedName = name.toLowerCase();
  // Convert the complete phrase once, so pronunciation and initials cannot diverge.
  const tokens = /\p{Script=Han}/u.test(name)
    ? pinyin(name, { type: 'all', toneType: 'none', nonZh: 'consecutive', v: true })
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
  return { sourceName: name, normalizedName, fullPinyin, initials, syllableOffsets };
}

/** Reuse unchanged names, prune deleted entries; never retain bookmark objects or scope. */
export function buildBookmarkPinyinIndex(bookmarks: readonly Bookmark[], previous: BookmarkSearchIndex = new Map()): BookmarkSearchIndex {
  const next = new Map<string, BookmarkPinyinIndex>();
  for (const bookmark of bookmarks) {
    const key = bookmarkSearchKey(bookmark), cached = previous.get(key);
    next.set(key, cached?.sourceName === bookmark.name ? cached : indexBookmarkName(bookmark.name));
  }
  return next;
}

/** Original-name ranks 1–3 precede these; URL/Tag retain their relative order after 9. */
export function getPinyinMatchPriority(index: BookmarkPinyinIndex, query: string): number | undefined {
  const q = compactPinyinText(query);
  if (!q || !/^[a-z0-9]+$/.test(q)) return undefined;
  if (index.fullPinyin === q) return 4;
  if (index.fullPinyin.startsWith(q)) return 5;
  if (index.syllableOffsets.some(offset => index.fullPinyin.startsWith(q, offset))) return 6;
  if (index.initials === q) return 7;
  if (index.initials.startsWith(q)) return 8;
  if (index.initials.includes(q)) return 9;
  return undefined;
}
