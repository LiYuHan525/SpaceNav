import type { NavData } from './data.js';
import { reorderBookmark, reorderGroup } from './model.js';

export type SortDrag = { type: 'bookmark' | 'group'; id: string };
export type SortTarget = { id: string; edge: 'before' | 'after' };

export function canSortDrop(data: NavData, drag: SortDrag, targetId: string): boolean {
  const items = drag.type === 'bookmark' ? data.bookmarks : data.groups;
  const source = items.find(item => item.id === drag.id);
  const target = items.find(item => item.id === targetId);
  if (!source || !target || source.spaceId !== target.spaceId || source.folderId !== target.folderId) return false;
  return drag.type === 'group' || (('groupId' in source ? source.groupId : null) ?? null) === (('groupId' in target ? target.groupId : null) ?? null);
}

export function applySortDrop(data: NavData, drag: SortDrag, target: SortTarget): NavData {
  if (!canSortDrop(data, drag, target.id)) return data;
  return drag.type === 'bookmark'
    ? reorderBookmark(data, drag.id, target.id, target.edge)
    : reorderGroup(data, drag.id, target.id, target.edge);
}

// An automatic sync may finish after the user has sorted locally. Apply the
// existing per-record timestamp rule to those newer same-container orders.
export function retainNewerSorts(current: NavData, incoming: NavData): NavData {
  let retained = false;
  function retain<T extends { id: string; spaceId: string; folderId: string | null; groupId?: string | null; order?: number; updatedAt?: number }>(local: T[], remote: T[]) {
    return remote.map(item => {
      const latest = local.find(candidate => candidate.id === item.id);
      if (latest && latest.spaceId === item.spaceId && latest.folderId === item.folderId && (latest.groupId ?? null) === (item.groupId ?? null)
        && (latest.order ?? 0) !== (item.order ?? 0) && (latest.updatedAt ?? 0) > (item.updatedAt ?? 0)) {
        retained = true;
        return latest;
      }
      return item;
    });
  }
  const groups = retain(current.groups, incoming.groups);
  const bookmarks = retain(current.bookmarks, incoming.bookmarks);
  return retained ? { ...incoming, groups, bookmarks, preferences: { ...incoming.preferences, updatedAt: Math.max(current.preferences.updatedAt ?? 0, incoming.preferences.updatedAt ?? 0) } } : incoming;
}
