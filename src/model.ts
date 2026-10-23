import { initialBookmarks, initialFolders, initialSpaces } from './data.js';
import type { Bookmark, Group, NavData, SearchEngine, Space, Tombstone, View, ViewMode } from './data.js';

export const folderKey = (spaceId: string, folderId: string | null) => `${spaceId}:${folderId ?? 'uncategorized'}`;
const isMode = (value: unknown): value is ViewMode => value === 'grid' || value === 'list' || value === 'inherit';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const number = (value: unknown, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const ordered = <T extends { order?: number }>(items: T[]) => [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
export function validUrl(value: string): boolean {
  try { return !/[\s\u0000-\u001f\u007f]/.test(value) && /^https?:\/\//i.test(value) && ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}

export function createInitialData(): NavData {
  return migrateData({ version: 1, spaces: initialSpaces, folders: initialFolders, bookmarks: initialBookmarks });
}

export function migrateData(input: unknown): NavData {
  const raw = record(input);
  if (typeof raw.version === 'number' && raw.version > 2) throw new Error('数据版本较新，请更新扩展后再打开，现有数据未被覆盖。');
  if (raw.version !== undefined && raw.version !== 1 && raw.version !== 2) throw new Error('数据版本格式无效，现有数据未被覆盖。');
  if (raw.version === 2 && !Array.isArray(raw.groups)) throw new Error('分组数据格式无效，现有数据未被覆盖。');
  if (!Array.isArray(raw.spaces) || !Array.isArray(raw.folders) || !Array.isArray(raw.bookmarks) || !raw.spaces.length) throw new Error('导航数据格式无效，现有数据未被覆盖。');
  const ids = new Set<string>();
  function id(value: unknown): string {
    if (typeof value !== 'string' || !value || ids.has(value)) throw new Error('导航数据 ID 无效或重复，现有数据未被覆盖。');
    ids.add(value); return value;
  }
  const spaces = raw.spaces.map(value => {
    const item = record(value);
    return { id: id(item.id), name: string(item.name, 'Space'), icon: string(item.icon, 'work'), view: isMode(item.view) ? item.view : 'inherit' as const };
  });
  const folders = raw.folders.map(value => {
    const item = record(value);
    const spaceId = string(item.spaceId);
    if (!spaces.some(space => space.id === spaceId)) throw new Error('文件夹引用了不存在的 Space。');
    return { id: id(item.id), spaceId, name: string(item.name, '文件夹') };
  });
  function location(item: Record<string, unknown>) {
    const spaceId = string(item.spaceId);
    if (!spaces.some(space => space.id === spaceId)) throw new Error('导航项引用了不存在的 Space。');
    const folderId = folders.some(folder => folder.id === item.folderId && folder.spaceId === spaceId) ? string(item.folderId) : null;
    return { spaceId, folderId };
  }
  const groups: Group[] = (raw.version === 2 && Array.isArray(raw.groups) ? raw.groups : []).map((value, index) => {
    const item = record(value);
    return { id: id(item.id), ...location(item), name: string(item.name, '分组'), order: number(item.order, index), collapsed: item.collapsed === true, view: isMode(item.view) ? item.view : 'inherit', createdAt: number(item.createdAt), updatedAt: number(item.updatedAt) };
  });
  const bookmarks = raw.bookmarks.map((value, index): Bookmark => {
    const item = record(value);
    const place = location(item);
    const generic = string(item.url);
    const internalUrl = string(item.internalUrl) || generic;
    const externalUrl = string(item.externalUrl) || generic;
    const groupId = raw.version === 2 && groups.some(group => group.id === item.groupId && group.spaceId === place.spaceId && group.folderId === place.folderId) ? string(item.groupId) : null;
    return { id: id(item.id), ...place, name: string(item.name, '书签'), icon: string(item.icon, 'auto'), color: string(item.color, 'blue'), internalUrl: internalUrl || undefined, externalUrl: externalUrl || undefined, groupId, order: number(item.order, index), createdAt: number(item.createdAt), updatedAt: number(item.updatedAt) };
  });
  const prefs = record(raw.preferences);
  const selectedFolders: Record<string, string | null> = {};
  const oldSelected = record(prefs.selectedFolders ?? raw.selectedFolders);
  for (const space of spaces) selectedFolders[space.id] = folders.some(folder => folder.id === oldSelected[space.id] && folder.spaceId === space.id) ? string(oldSelected[space.id]) : null;
  const folderViews: Record<string, ViewMode> = {};
  const ungroupedCollapsed: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(record(prefs.ungroupedCollapsed))) if (typeof value === 'boolean') ungroupedCollapsed[key] = value;
  for (const [key, value] of Object.entries(record(prefs.folderViews ?? raw.views))) if (isMode(value)) folderViews[key] = value;
  const searchEngine = ['baidu', 'google', 'bing', 'github'].includes(string(prefs.searchEngine)) ? (prefs.searchEngine as SearchEngine) : undefined;
  const updatedAt = typeof prefs.updatedAt === 'number' && Number.isFinite(prefs.updatedAt) ? prefs.updatedAt : undefined;
  const tombstones: Tombstone[] = Array.isArray(raw.tombstones)
    ? raw.tombstones
        .filter((t): t is Record<string, unknown> => typeof t === 'object' && t !== null)
        .map(t => ({
          id: string(t.id),
          type: (['space', 'folder', 'group', 'bookmark'].includes(string(t.type)) ? string(t.type) : 'bookmark') as Tombstone['type'],
          deletedAt: number(t.deletedAt, Date.now()),
        }))
        .filter(t => !!t.id && t.deletedAt > Date.now() - 90 * 86400 * 1000)
    : [];
  return { version: 2, spaces, folders, groups, bookmarks, ...(tombstones.length ? { tombstones } : {}), preferences: { globalView: prefs.globalView === 'list' ? 'list' : 'grid', network: (prefs.network ?? raw.network) === 'external' ? 'external' : 'internal', spaceId: spaces.some(space => space.id === (prefs.spaceId ?? raw.spaceId)) ? string(prefs.spaceId ?? raw.spaceId) : spaces[0].id, selectedFolders, folderViews, ungroupedCollapsed, ...(searchEngine ? { searchEngine } : {}), ...(updatedAt !== undefined ? { updatedAt } : {}) } };
}

export function addTombstones(data: NavData, items: { id: string; type: Tombstone['type'] }[]): Tombstone[] {
  const now = Date.now();
  const current = data.tombstones ?? [];
  const map = new Map<string, Tombstone>();
  for (const t of current) map.set(t.id, t);
  for (const item of items) {
    map.set(item.id, { id: item.id, type: item.type, deletedAt: now });
  }
  return Array.from(map.values());
}

export function removeTombstones(data: NavData, ids: string[]): Tombstone[] {
  const removeSet = new Set(ids);
  return (data.tombstones ?? []).filter(t => !removeSet.has(t.id));
}

function assertLocation(data: NavData, spaceId: string, folderId: string | null) {
  if (!data.spaces.some(space => space.id === spaceId) || (folderId !== null && !data.folders.some(folder => folder.id === folderId && folder.spaceId === spaceId))) throw new Error('目标文件夹不存在或不属于当前 Space。');
}
function assertGroup(data: NavData, groupId: string | null | undefined, spaceId: string, folderId: string | null) {
  if (groupId && !data.groups.some(group => group.id === groupId && group.spaceId === spaceId && group.folderId === folderId)) throw new Error('目标分组不存在或不属于当前文件夹。');
}
function assertName(name: string) { if (!name.trim()) throw new Error('名称不能为空。'); }
function assertUniqueId(data: NavData, id: string) {
  if (!id || [...data.spaces, ...data.folders, ...data.groups, ...data.bookmarks].some(item => item.id === id)) throw new Error('ID 已存在。');
}
export function addGroup(data: NavData, item: { id: string; spaceId: string; folderId: string | null; name: string }): NavData {
  assertLocation(data, item.spaceId, item.folderId); assertName(item.name); assertUniqueId(data, item.id);
  const order = Math.max(-1, ...data.groups.filter(group => group.spaceId === item.spaceId && group.folderId === item.folderId).map(group => group.order)) + 1;
  const time = Date.now();
  return { ...data, groups: [...data.groups, { ...item, name: item.name.trim(), order, collapsed: false, view: 'inherit', createdAt: time, updatedAt: time }], tombstones: removeTombstones(data, [item.id]), preferences: { ...data.preferences, updatedAt: time } };
}
export function updateGroup(data: NavData, id: string, patch: { name?: string; collapsed?: boolean; view?: ViewMode }): NavData {
  if (!data.groups.some(group => group.id === id)) throw new Error('分组不存在。');
  if (patch.name !== undefined) assertName(patch.name);
  if (patch.view !== undefined && !isMode(patch.view)) throw new Error('展示模式无效。');
  return { ...data, groups: data.groups.map(group => group.id === id ? { ...group, ...patch, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}), updatedAt: Date.now() } : group) };
}
export function deleteGroup(data: NavData, id: string): NavData {
  if (!data.groups.some(group => group.id === id)) throw new Error('分组不存在。');
  return {
    ...data,
    groups: data.groups.filter(group => group.id !== id),
    bookmarks: data.bookmarks.map(bookmark => bookmark.groupId === id ? { ...bookmark, groupId: null, updatedAt: Date.now() } : bookmark),
    tombstones: addTombstones(data, [{ id, type: 'group' }]),
    preferences: { ...data.preferences, updatedAt: Date.now() },
  };
}
export function reorderGroup(data: NavData, sourceId: string, targetId: string, edge: 'before' | 'after' = 'before'): NavData {
  const source = data.groups.find(group => group.id === sourceId);
  const target = data.groups.find(group => group.id === targetId);
  if (!source || !target || source.spaceId !== target.spaceId || source.folderId !== target.folderId) throw new Error('只能调整同一文件夹内的分组顺序。');
  if (sourceId === targetId) return data;
  const original = ordered(data.groups.filter(group => group.spaceId === source.spaceId && group.folderId === source.folderId));
  const peers = original.filter(group => group.id !== sourceId);
  peers.splice(peers.findIndex(group => group.id === targetId) + (edge === 'after' ? 1 : 0), 0, source);
  if (peers.every((group, index) => group.id === original[index].id)) return data;
  // A fresh timestamp for the entire ordered container prevents an older remote
  // snapshot from restoring part of the previous order, including same-ms edits.
  const time = Math.max(Date.now(), (data.preferences.updatedAt ?? 0) + 1, ...original.map(group => (group.updatedAt ?? 0) + 1));
  return { ...data, preferences: { ...data.preferences, updatedAt: time }, groups: data.groups.map(group => {
    const order = peers.findIndex(peer => peer.id === group.id);
    return order < 0 ? group : { ...group, order, updatedAt: time };
  }) };
}
export function moveBookmark(data: NavData, id: string, spaceId: string, folderId: string | null, groupId: string | null): NavData {
  const bookmark = data.bookmarks.find(item => item.id === id);
  if (!bookmark) throw new Error('书签不存在。');
  assertLocation(data, spaceId, folderId);
  const nextGroup = bookmark.spaceId !== spaceId || bookmark.folderId !== folderId ? null : groupId;
  assertGroup(data, nextGroup, spaceId, folderId);
  const order = Math.max(-1, ...data.bookmarks.filter(item => item.spaceId === spaceId && item.folderId === folderId && (item.groupId ?? null) === nextGroup).map(item => item.order ?? 0)) + 1;
  return { ...data, bookmarks: data.bookmarks.map(item => item.id === id ? { ...item, spaceId, folderId, groupId: nextGroup, order, updatedAt: Date.now() } : item) };
}
export function reorderBookmark(data: NavData, sourceId: string, targetId: string, edge: 'before' | 'after' = 'before'): NavData {
  const source = data.bookmarks.find(item => item.id === sourceId);
  const target = data.bookmarks.find(item => item.id === targetId);
  if (!source || !target || source.spaceId !== target.spaceId || source.folderId !== target.folderId) throw new Error('只能在同一文件夹内拖拽排序。');
  if (sourceId === targetId) return data;
  const original = ordered(data.bookmarks.filter(bookmark => bookmark.spaceId === target.spaceId && bookmark.folderId === target.folderId && (bookmark.groupId ?? null) === (target.groupId ?? null)));
  const peers = original.filter(bookmark => bookmark.id !== sourceId);
  peers.splice(peers.findIndex(bookmark => bookmark.id === targetId) + (edge === 'after' ? 1 : 0), 0, source);
  if (peers.length === original.length && peers.every((bookmark, index) => bookmark.id === original[index].id)) return data;
  const time = Math.max(Date.now(), (data.preferences.updatedAt ?? 0) + 1, (source.updatedAt ?? 0) + 1, ...original.map(bookmark => (bookmark.updatedAt ?? 0) + 1));
  return { ...data, preferences: { ...data.preferences, updatedAt: time }, bookmarks: data.bookmarks.map(bookmark => {
    const order = peers.findIndex(peer => peer.id === bookmark.id);
    return order < 0 ? bookmark : { ...bookmark, ...(bookmark.id === sourceId && (source.groupId ?? null) !== (target.groupId ?? null) ? { groupId: target.groupId ?? null } : {}), order, updatedAt: time };
  }) };
}
export function saveBookmark(data: NavData, bookmark: Bookmark): NavData {
  bookmark = { ...bookmark, internalUrl: bookmark.internalUrl?.trim() || undefined, externalUrl: bookmark.externalUrl?.trim() || undefined };
  assertName(bookmark.name); assertLocation(data, bookmark.spaceId, bookmark.folderId);
  assertGroup(data, bookmark.groupId, bookmark.spaceId, bookmark.folderId);
  const urls = [bookmark.internalUrl, bookmark.externalUrl].filter((value): value is string => !!value);
  if (!urls.length || urls.some(value => !validUrl(value))) throw new Error('请至少填写一个有效的 HTTP(S) URL。');
  const previous = data.bookmarks.find(item => item.id === bookmark.id);
  if (!previous) assertUniqueId(data, bookmark.id);
  const item: Bookmark = { id: bookmark.id, spaceId: bookmark.spaceId, folderId: bookmark.folderId, icon: bookmark.icon, color: bookmark.color, internalUrl: bookmark.internalUrl, externalUrl: bookmark.externalUrl, name: bookmark.name.trim(), groupId: bookmark.groupId ?? null, order: bookmark.order ?? Math.max(-1, ...data.bookmarks.map(value => value.order ?? 0)) + 1, createdAt: previous?.createdAt ?? Date.now(), updatedAt: Date.now() };
  return { ...data, bookmarks: previous ? data.bookmarks.map(value => value.id === item.id ? item : value) : [...data.bookmarks, item], tombstones: removeTombstones(data, [item.id]), preferences: { ...data.preferences, updatedAt: Date.now() } };
}
export function removeBookmark(data: NavData, id: string): NavData {
  return {
    ...data,
    bookmarks: data.bookmarks.filter(item => item.id !== id),
    tombstones: addTombstones(data, [{ id, type: 'bookmark' }]),
    preferences: { ...data.preferences, updatedAt: Date.now() },
  };
}
export function restoreBookmark(data: NavData, bookmark: Bookmark): NavData {
  assertUniqueId(data, bookmark.id);
  const folderId = data.folders.some(item => item.id === bookmark.folderId && item.spaceId === bookmark.spaceId) ? bookmark.folderId : null;
  assertLocation(data, bookmark.spaceId, folderId);
  const groupId = data.groups.some(item => item.id === bookmark.groupId && item.spaceId === bookmark.spaceId && item.folderId === folderId) ? bookmark.groupId : null;
  return {
    ...data,
    bookmarks: [...data.bookmarks, { ...bookmark, folderId, groupId }],
    tombstones: removeTombstones(data, [bookmark.id]),
  };
}

export function updateSpace(data: NavData, id: string, patch: Partial<Pick<Space, 'name' | 'icon' | 'view'>>): NavData {
  if (!data.spaces.some(item => item.id === id)) throw new Error('Space 不存在。');
  if (patch.name !== undefined) assertName(patch.name);
  if (patch.view !== undefined && !isMode(patch.view)) throw new Error('展示模式无效。');
  return { ...data, spaces: data.spaces.map(item => item.id === id ? { ...item, ...patch, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}) } : item) };
}
export function deleteSpace(data: NavData, id: string): NavData {
  if (!data.spaces.some(item => item.id === id)) throw new Error('Space 不存在。');
  if (data.spaces.length === 1) throw new Error('至少保留一个 Space。');
  const spaces = data.spaces.filter(item => item.id !== id);
  const selectedFolders = { ...data.preferences.selectedFolders }; delete selectedFolders[id];
  const keys = new Set([folderKey(id, null), ...data.folders.filter(item => item.spaceId === id).map(item => folderKey(id, item.id))]);
  const clean = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([key]) => !keys.has(key)));
  const tombstonesToAdd: { id: string; type: Tombstone['type'] }[] = [{ id, type: 'space' }];
  for (const f of data.folders.filter(item => item.spaceId === id)) tombstonesToAdd.push({ id: f.id, type: 'folder' });
  for (const g of data.groups.filter(item => item.spaceId === id)) tombstonesToAdd.push({ id: g.id, type: 'group' });
  for (const b of data.bookmarks.filter(item => item.spaceId === id)) tombstonesToAdd.push({ id: b.id, type: 'bookmark' });
  return { ...data, spaces, folders: data.folders.filter(item => item.spaceId !== id), groups: data.groups.filter(item => item.spaceId !== id), bookmarks: data.bookmarks.filter(item => item.spaceId !== id), tombstones: addTombstones(data, tombstonesToAdd), preferences: { ...data.preferences, spaceId: data.preferences.spaceId === id ? spaces[0].id : data.preferences.spaceId, selectedFolders, folderViews: clean(data.preferences.folderViews), ungroupedCollapsed: clean(data.preferences.ungroupedCollapsed ?? {}), updatedAt: Date.now() } };
}
function reorder<T extends { id: string }>(items: T[], sourceId: string, targetId: string): T[] {
  const source = items.find(item => item.id === sourceId);
  if (!source || !items.some(item => item.id === targetId)) throw new Error('排序项目不存在。');
  if (sourceId === targetId) return items;
  const next = items.filter(item => item.id !== sourceId);
  next.splice(next.findIndex(item => item.id === targetId), 0, source); return next;
}
export function reorderSpace(data: NavData, sourceId: string, targetId: string): NavData { return { ...data, spaces: reorder(data.spaces, sourceId, targetId) }; }
export function updateFolder(data: NavData, id: string | null, patch: { name: string }): NavData {
  if (!data.folders.some(item => item.id === id)) throw new Error('系统未分类目录不可修改，或文件夹不存在。');
  assertName(patch.name);
  return { ...data, folders: data.folders.map(item => item.id === id ? { ...item, name: patch.name.trim() } : item) };
}
export function deleteFolder(data: NavData, id: string | null, deleteBookmarks = false): NavData {
  const folder = data.folders.find(item => item.id === id);
  if (!folder) throw new Error('系统未分类目录不可删除，或文件夹不存在。');
  const key = folderKey(folder.spaceId, folder.id);
  const folderViews = { ...data.preferences.folderViews }; delete folderViews[key];
  const ungroupedCollapsed = { ...data.preferences.ungroupedCollapsed }; delete ungroupedCollapsed[key];
  const selectedFolders = { ...data.preferences.selectedFolders };
  if (selectedFolders[folder.spaceId] === id) selectedFolders[folder.spaceId] = null;
  const rootOrder = Math.max(-1, ...data.bookmarks.filter(item => item.spaceId === folder.spaceId && item.folderId === null && !item.groupId).map(item => item.order ?? 0)) + 1;
  const moving = ordered(data.bookmarks.filter(item => item.folderId === id));
  const tombstonesToAdd: { id: string; type: Tombstone['type'] }[] = [{ id: folder.id, type: 'folder' }];
  for (const g of data.groups.filter(item => item.folderId === id)) tombstonesToAdd.push({ id: g.id, type: 'group' });
  if (deleteBookmarks) {
    for (const b of data.bookmarks.filter(item => item.folderId === id)) tombstonesToAdd.push({ id: b.id, type: 'bookmark' });
  }
  return { ...data, folders: data.folders.filter(item => item.id !== id), groups: data.groups.filter(item => item.folderId !== id), bookmarks: deleteBookmarks ? data.bookmarks.filter(item => item.folderId !== id) : data.bookmarks.map(item => item.folderId === id ? { ...item, folderId: null, groupId: null, order: rootOrder + moving.findIndex(peer => peer.id === item.id), updatedAt: Date.now() } : item), tombstones: addTombstones(data, tombstonesToAdd), preferences: { ...data.preferences, selectedFolders, folderViews, ungroupedCollapsed, updatedAt: Date.now() } };
}
export function reorderFolder(data: NavData, sourceId: string, targetId: string): NavData {
  const source = data.folders.find(item => item.id === sourceId);
  const target = data.folders.find(item => item.id === targetId);
  if (!source || !target || source.spaceId !== target.spaceId) throw new Error('只能调整同一 Space 的文件夹顺序。');
  return { ...data, folders: reorder(data.folders, sourceId, targetId) };
}
export function duplicateBookmark(data: NavData, id: string, newId: string): NavData {
  assertUniqueId(data, newId);
  const item = data.bookmarks.find(bookmark => bookmark.id === id);
  if (!item) throw new Error('书签不存在。');
  return saveBookmark(data, { ...item, id: newId, name: `${item.name} 副本`, order: undefined, createdAt: undefined });
}
export function resolveView(data: NavData, spaceId: string, folderId: string | null, groupId?: string | null): View {
  const spaceView = data.spaces.find(space => space.id === spaceId)?.view;
  const folderView = data.preferences.folderViews[folderKey(spaceId, folderId)];
  const groupView = data.groups.find(group => group.id === groupId && group.spaceId === spaceId && group.folderId === folderId)?.view;
  for (const mode of [groupView, folderView, spaceView, data.preferences.globalView]) if (mode && mode !== 'inherit') return mode;
  return 'grid';
}
