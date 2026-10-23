import type { Bookmark } from './data.js';

export type SearchScope = 'space' | 'folder';

export interface SearchOptions {
  query: string;
  scope: SearchScope;
  spaceId: string;
  folderId: string | null;
}

/**
 * 匹配优先级排序：
 * 1. 名称完全匹配
 * 2. 名称前缀匹配
 * 3. 名称包含匹配
 * 4. URL 匹配（internalUrl 或 externalUrl 包含）
 * 5. 不匹配
 */
export function getBookmarkMatchPriority(b: Bookmark, q: string): number {
  if (!q) return 5;
  const nameLower = b.name.toLowerCase();
  if (nameLower === q) return 1;
  if (nameLower.startsWith(q)) return 2;
  if (nameLower.includes(q)) return 3;
  const iUrl = b.internalUrl?.toLowerCase() ?? '';
  const eUrl = b.externalUrl?.toLowerCase() ?? '';
  if (iUrl.includes(q) || eUrl.includes(q)) return 4;
  return 5;
}

/**
 * 搜索指定范围内的书签并按匹配程度稳定排序
 */
export function searchBookmarks(bookmarks: Bookmark[], options: SearchOptions): Bookmark[] {
  const q = options.query.trim().toLowerCase();
  if (!q) return [];

  // 1. 范围筛选（当前 Space 或当前文件夹，包含未分组与所有 Group）
  const inScope = bookmarks.filter(b => {
    if (b.spaceId !== options.spaceId) return false;
    if (options.scope === 'folder' && b.folderId !== options.folderId) return false;
    return true;
  });

  // 2. 匹配与稳定排序（相同优先级保持原有书签顺序）
  const withPriority = inScope
    .map((b, index) => ({ b, index, priority: getBookmarkMatchPriority(b, q) }))
    .filter(item => item.priority <= 4);

  withPriority.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.index - b.index;
  });

  return withPriority.map(item => item.b);
}
