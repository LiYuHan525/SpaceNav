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

export const hasChinese = (name: string) => /\p{Script=Han}/u.test(name);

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
