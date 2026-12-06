import type {
  AppTheme,
  Bookmark,
  BookmarkTag,
  Folder,
  FolderView,
  Group,
  ListColumns,
  ListDensity,
  NavData,
  Network,
  Space,
  Tombstone,
  View,
  WallpaperSettings,
} from './data.js';
import { folderKey, getDisplayOverrides, migrateData } from './model.js';
import { retainNewerSorts } from './dragSort.js';
import { mergeWallpaperPreferences, retainWallpaper, safePublishedWallpaper } from './wallpaperModel.js';
import { sanitizePanelOpacity } from './panelOpacity.js';
import { sanitizeGlassBlur } from './glassBlur.js';

export interface SyncedNavData {
  version: 2;
  updatedAt: number;
  spaces: Space[];
  folders: Folder[];
  groups: Group[];
  bookmarks: Bookmark[];
  tags?: BookmarkTag[];
  tombstones?: Tombstone[];
  preferences: {
    globalView: View;
    globalListColumns?: ListColumns;
    globalListDensity?: ListDensity;
    globalShowUrl?: boolean;
    displayUpdatedAt?: number;
    network: Network;
    theme?: AppTheme;
    themeUpdatedAt?: number;
    panelOpacity?: number;
    panelOpacityUpdatedAt?: number;
    glassBlur?: number;
    glassBlurUpdatedAt?: number;
    wallpaper?: WallpaperSettings;
    folderViews: Record<string, FolderView>;
    ungroupedCollapsed?: Record<string, boolean>;
  };
}

type GlobalDisplayPreferences = Pick<
  NavData['preferences'],
  'globalView' | 'globalListColumns' | 'globalListDensity' | 'globalShowUrl' | 'displayUpdatedAt'
>;

function globalDisplayPreferences(preferences: GlobalDisplayPreferences): GlobalDisplayPreferences {
  return {
    globalView: preferences.globalView,
    ...(preferences.globalListColumns !== undefined ? { globalListColumns: preferences.globalListColumns } : {}),
    ...(preferences.globalListDensity !== undefined ? { globalListDensity: preferences.globalListDensity } : {}),
    ...(preferences.globalShowUrl !== undefined ? { globalShowUrl: preferences.globalShowUrl } : {}),
    ...(preferences.displayUpdatedAt !== undefined ? { displayUpdatedAt: preferences.displayUpdatedAt } : {}),
  };
}

function mergeGlobalDisplay(
  local: NavData['preferences'],
  remote?: SyncedNavData['preferences'],
): GlobalDisplayPreferences {
  const winner = (local.displayUpdatedAt ?? 0) > (remote?.displayUpdatedAt ?? 0) ? local : remote ?? local;
  return globalDisplayPreferences(winner);
}

function mergeTheme(
  local: NavData['preferences'],
  remote?: SyncedNavData['preferences'],
): Pick<NavData['preferences'], 'theme' | 'themeUpdatedAt'> {
  const winner = (local.themeUpdatedAt ?? 0) > (remote?.themeUpdatedAt ?? 0) ? local : remote ?? local;
  return {
    theme: winner.theme ?? local.theme ?? 'ocean-glass',
    ...(winner.themeUpdatedAt !== undefined ? { themeUpdatedAt: winner.themeUpdatedAt } : {}),
  };
}

type PanelOpacitySyncPreferences = Pick<NavData['preferences'], 'panelOpacity' | 'panelOpacityUpdatedAt'>;

function finiteOpacityRevision(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function panelOpacityPreferences(preferences?: Partial<PanelOpacitySyncPreferences>): PanelOpacitySyncPreferences {
  const panelOpacity = sanitizePanelOpacity(preferences?.panelOpacity);
  const panelOpacityUpdatedAt = finiteOpacityRevision(preferences?.panelOpacityUpdatedAt);
  return {
    ...(panelOpacity !== undefined ? { panelOpacity } : {}),
    ...(panelOpacityUpdatedAt !== undefined ? { panelOpacityUpdatedAt } : {}),
  };
}

function remoteOmitsPanelOpacity(remote?: Partial<PanelOpacitySyncPreferences>): boolean {
  return sanitizePanelOpacity(remote?.panelOpacity) === undefined
    && finiteOpacityRevision(remote?.panelOpacityUpdatedAt) === undefined;
}

function shouldRetainLocalPanelOpacity(
  local: Partial<PanelOpacitySyncPreferences>,
  remote?: Partial<PanelOpacitySyncPreferences>,
): boolean {
  const localRevision = finiteOpacityRevision(local.panelOpacityUpdatedAt) ?? 0;
  const remoteRevision = finiteOpacityRevision(remote?.panelOpacityUpdatedAt) ?? 0;
  const localHasValueOrReset = local.panelOpacity !== undefined || local.panelOpacityUpdatedAt !== undefined;
  return (remoteOmitsPanelOpacity(remote) && localHasValueOrReset) || localRevision > remoteRevision;
}

function mergePanelOpacity(
  local: NavData['preferences'],
  remote?: SyncedNavData['preferences'],
): PanelOpacitySyncPreferences {
  if (remoteOmitsPanelOpacity(remote)) return panelOpacityPreferences(local);
  const winner = (finiteOpacityRevision(local.panelOpacityUpdatedAt) ?? 0)
    > (finiteOpacityRevision(remote?.panelOpacityUpdatedAt) ?? 0)
    ? local
    : remote ?? local;
  return panelOpacityPreferences(winner);
}

type GlassBlurSyncPreferences = Pick<NavData['preferences'], 'glassBlur' | 'glassBlurUpdatedAt'>;

function finiteBlurRevision(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function glassBlurPreferences(preferences?: Partial<GlassBlurSyncPreferences>): GlassBlurSyncPreferences {
  const glassBlur = sanitizeGlassBlur(preferences?.glassBlur);
  const glassBlurUpdatedAt = finiteBlurRevision(preferences?.glassBlurUpdatedAt);
  return {
    ...(glassBlur !== undefined ? { glassBlur } : {}),
    ...(glassBlurUpdatedAt !== undefined ? { glassBlurUpdatedAt } : {}),
  };
}

function remoteOmitsGlassBlur(remote?: Partial<GlassBlurSyncPreferences>): boolean {
  return sanitizeGlassBlur(remote?.glassBlur) === undefined
    && finiteBlurRevision(remote?.glassBlurUpdatedAt) === undefined;
}

function shouldRetainLocalGlassBlur(
  local: Partial<GlassBlurSyncPreferences>,
  remote?: Partial<GlassBlurSyncPreferences>,
): boolean {
  const localRevision = finiteBlurRevision(local.glassBlurUpdatedAt) ?? 0;
  const remoteRevision = finiteBlurRevision(remote?.glassBlurUpdatedAt) ?? 0;
  const localHasValueOrReset = local.glassBlur !== undefined || local.glassBlurUpdatedAt !== undefined;
  return (remoteOmitsGlassBlur(remote) && localHasValueOrReset) || localRevision > remoteRevision;
}

function mergeGlassBlur(
  local: NavData['preferences'],
  remote?: SyncedNavData['preferences'],
): GlassBlurSyncPreferences {
  if (remoteOmitsGlassBlur(remote)) return glassBlurPreferences(local);
  const winner = (finiteBlurRevision(local.glassBlurUpdatedAt) ?? 0)
    > (finiteBlurRevision(remote?.glassBlurUpdatedAt) ?? 0)
    ? local
    : remote ?? local;
  return glassBlurPreferences(winner);
}

function folderDisplayTimestamp(value?: FolderView): number {
  return typeof value === 'object' ? value.updatedAt ?? 0 : 0;
}

function mergeFolderViews(
  local: Record<string, FolderView>,
  remote?: Record<string, FolderView>,
  replace = false,
): Record<string, FolderView> {
  const merged = replace && remote ? { ...remote } : { ...local, ...remote };
  for (const [key, value] of Object.entries(local)) {
    if (folderDisplayTimestamp(value) > folderDisplayTimestamp(remote?.[key])) merged[key] = value;
  }
  return merged;
}

function mergeSpaceDisplay(local: Space | undefined, remote: Space): Space {
  if (!local || (local.displayUpdatedAt ?? 0) <= (remote.displayUpdatedAt ?? 0)) return remote;
  const merged = { ...remote };
  for (const key of ['view', 'listColumns', 'listDensity', 'showUrl', 'displayUpdatedAt'] as const) delete merged[key];
  return {
    ...merged,
    ...getDisplayOverrides(local),
    ...(local.displayUpdatedAt !== undefined ? { displayUpdatedAt: local.displayUpdatedAt } : {}),
  };
}

/**
 * Retain newer local display/theme revisions when merging an incoming sync result,
 * without resurrecting items removed by the incoming state.
 */
export function retainNewerDisplay(current: NavData, incoming: NavData): NavData {
  incoming = retainWallpaper(current, incoming);
  let retained = false;
  let preferences = incoming.preferences;
  if ((current.preferences.themeUpdatedAt ?? 0) > (incoming.preferences.themeUpdatedAt ?? 0)) {
    preferences = { ...preferences, ...mergeTheme(current.preferences, incoming.preferences) };
    retained = true;
  }
  if (shouldRetainLocalPanelOpacity(current.preferences, incoming.preferences)) {
    preferences = { ...preferences };
    delete preferences.panelOpacity;
    delete preferences.panelOpacityUpdatedAt;
    Object.assign(preferences, mergePanelOpacity(current.preferences, incoming.preferences));
    retained = true;
  }
  if (shouldRetainLocalGlassBlur(current.preferences, incoming.preferences)) {
    preferences = { ...preferences };
    delete preferences.glassBlur;
    delete preferences.glassBlurUpdatedAt;
    Object.assign(preferences, mergeGlassBlur(current.preferences, incoming.preferences));
    retained = true;
  }
  if ((current.preferences.displayUpdatedAt ?? 0) > (incoming.preferences.displayUpdatedAt ?? 0)) {
    preferences = { ...preferences };
    for (const key of ['globalListColumns', 'globalListDensity', 'globalShowUrl', 'displayUpdatedAt'] as const) delete preferences[key];
    Object.assign(preferences, mergeGlobalDisplay(current.preferences, incoming.preferences));
    retained = true;
  }

  const folderKeys = new Set([
    ...incoming.spaces.map(space => folderKey(space.id, null)),
    ...incoming.folders.map(folder => folderKey(folder.spaceId, folder.id)),
  ]);
  const localFolderViews = Object.fromEntries(Object.entries(current.preferences.folderViews).filter(([key]) => folderKeys.has(key)));
  if (Object.entries(localFolderViews).some(([key, value]) => folderDisplayTimestamp(value) > folderDisplayTimestamp(incoming.preferences.folderViews[key]))) {
    preferences = { ...preferences, folderViews: mergeFolderViews(localFolderViews, incoming.preferences.folderViews, true) };
    retained = true;
  }

  const spaces = incoming.spaces.map(space => {
    const merged = mergeSpaceDisplay(current.spaces.find(item => item.id === space.id), space);
    if (merged !== space) retained = true;
    return merged;
  });
  const groups = incoming.groups.map(group => {
    const latest = current.groups.find(item => item.id === group.id);
    if (latest && latest.spaceId === group.spaceId && latest.folderId === group.folderId && latest.updatedAt > group.updatedAt) {
      const latestDisplay = getDisplayOverrides(latest);
      const incomingDisplay = getDisplayOverrides(group);
      if ((['view', 'listColumns', 'listDensity', 'showUrl'] as const).some(key => latestDisplay[key] !== incomingDisplay[key])) {
        retained = true;
        return latest;
      }
    }
    return group;
  });
  return retained ? {
    ...incoming,
    spaces,
    groups,
    preferences: { ...preferences, updatedAt: Math.max(current.preferences.updatedAt ?? 0, incoming.preferences.updatedAt ?? 0) },
  } : incoming;
}

export function extractSyncPayload(data: NavData, timestamp = Date.now()): SyncedNavData {
  const wallpaper = safePublishedWallpaper(data.preferences);
  return {
    version: 2,
    updatedAt: timestamp,
    spaces: data.spaces,
    folders: data.folders,
    groups: data.groups,
    bookmarks: data.bookmarks,
    tags: data.tags,
    tombstones: data.tombstones,
    preferences: {
      ...globalDisplayPreferences(data.preferences),
      network: data.preferences.network,
      theme: data.preferences.theme ?? 'ocean-glass',
      ...(data.preferences.themeUpdatedAt !== undefined ? { themeUpdatedAt: data.preferences.themeUpdatedAt } : {}),
      ...panelOpacityPreferences(data.preferences),
      ...glassBlurPreferences(data.preferences),
      ...(wallpaper ? { wallpaper } : {}),
      folderViews: { ...data.preferences.folderViews },
      ungroupedCollapsed: { ...(data.preferences.ungroupedCollapsed ?? {}) },
    },
  };
}

export function mergeTombstones(local?: Tombstone[], remote?: Tombstone[]): Tombstone[] {
  const map = new Map<string, Tombstone>();
  for (const t of local ?? []) map.set(t.id, t);
  for (const t of remote ?? []) {
    const existing = map.get(t.id);
    if (!existing || t.deletedAt > existing.deletedAt) map.set(t.id, t);
  }
  const cutoff = Date.now() - 90 * 86400 * 1000;
  return Array.from(map.values()).filter(t => t.deletedAt > cutoff);
}

export function smartMerge(local: NavData, remote: SyncedNavData): NavData {
  const tombstones = mergeTombstones(local.tombstones, remote.tombstones);
  const tombstoneMap = new Map<string, number>();
  for (const t of tombstones) tombstoneMap.set(t.id, t.deletedAt);

  function isDeleted(id: string, updatedAt?: number): boolean {
    const deletedAt = tombstoneMap.get(id);
    return deletedAt !== undefined && deletedAt >= (updatedAt ?? 0);
  }

  // 1. Spaces
  const spaceMap = new Map<string, Space>();
  for (const s of local.spaces) if (!isDeleted(s.id)) spaceMap.set(s.id, s);
  for (const s of remote.spaces) {
    if (isDeleted(s.id)) continue;
    spaceMap.set(s.id, mergeSpaceDisplay(spaceMap.get(s.id), s));
  }
  const spaces = Array.from(spaceMap.values());
  if (!spaces.length && local.spaces.length) spaces.push(local.spaces[0]);
  if (!spaces.length) spaces.push({ id: 'work', name: '工作空间', icon: 'briefcase' });

  // 2. Folders
  const folderMap = new Map<string, Folder>();
  for (const f of local.folders) {
    if (!isDeleted(f.id) && spaceMap.has(f.spaceId)) folderMap.set(f.id, f);
  }
  for (const f of remote.folders) {
    if (!isDeleted(f.id) && spaceMap.has(f.spaceId)) folderMap.set(f.id, f);
  }
  const folders = Array.from(folderMap.values());

  // 3. Groups
  const groupMap = new Map<string, Group>();
  for (const g of local.groups) {
    if (!isDeleted(g.id, g.updatedAt) && spaceMap.has(g.spaceId)) groupMap.set(g.id, g);
  }
  for (const g of remote.groups) {
    if (isDeleted(g.id, g.updatedAt) || !spaceMap.has(g.spaceId)) continue;
    const existing = groupMap.get(g.id);
    if (!existing || (g.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
      groupMap.set(g.id, g);
    }
  }
  const groups = Array.from(groupMap.values());

  // 4. Bookmarks
  const bookmarkMap = new Map<string, Bookmark>();
  function rescueBookmark(b: Bookmark): Bookmark {
    if (spaceMap.has(b.spaceId)) return b;
    const fallbackSpaceId = spaces[0]?.id ?? 'work';
    return { ...b, spaceId: fallbackSpaceId, folderId: null, groupId: null };
  }

  for (const b of local.bookmarks) {
    if (!isDeleted(b.id, b.updatedAt)) bookmarkMap.set(b.id, rescueBookmark(b));
  }
  for (const b of remote.bookmarks) {
    if (isDeleted(b.id, b.updatedAt)) continue;
    const rescued = rescueBookmark(b);
    const existing = bookmarkMap.get(b.id);
    if (!existing || (b.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
      bookmarkMap.set(b.id, rescued);
    }
  }
  const bookmarks = Array.from(bookmarkMap.values());

  // 5. Tags
  const tagMap = new Map<string, BookmarkTag>();
  for (const t of local.tags ?? []) {
    if (!isDeleted(t.id, t.updatedAt) && spaceMap.has(t.spaceId)) tagMap.set(t.id, t);
  }
  for (const t of remote.tags ?? []) {
    if (isDeleted(t.id, t.updatedAt) || !spaceMap.has(t.spaceId)) continue;
    const existing = tagMap.get(t.id);
    if (!existing || (t.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
      tagMap.set(t.id, t);
    }
  }
  const tags = Array.from(tagMap.values());

  const targetSpaceId = spaces.some(space => space.id === local.preferences.spaceId)
    ? local.preferences.spaceId
    : spaces[0]?.id ?? 'work';

  return migrateData({
    version: 2,
    spaces,
    folders,
    groups,
    bookmarks,
    tags,
    ...(tombstones.length ? { tombstones } : {}),
    preferences: {
      ...mergeGlobalDisplay(local.preferences, remote.preferences),
      network: remote.preferences?.network ?? local.preferences.network,
      ...mergeTheme(local.preferences, remote.preferences),
      ...mergePanelOpacity(local.preferences, remote.preferences),
      ...mergeGlassBlur(local.preferences, remote.preferences),
      ...mergeWallpaperPreferences(local.preferences, remote.preferences),
      spaceId: targetSpaceId,
      ...(local.preferences.searchEngine ? { searchEngine: local.preferences.searchEngine } : {}),
      selectedFolders: local.preferences.selectedFolders,
      folderViews: mergeFolderViews(local.preferences.folderViews, remote.preferences?.folderViews),
      ungroupedCollapsed: { ...(local.preferences.ungroupedCollapsed ?? {}), ...(remote.preferences?.ungroupedCollapsed ?? {}) },
      updatedAt: Math.max(local.preferences.updatedAt ?? 0, remote.updatedAt ?? 0, Date.now()),
    },
  });
}

export function mergeRemoteIntoLocal(local: NavData, remote: SyncedNavData): NavData {
  const targetSpaceId = remote.spaces.some(space => space.id === local.preferences.spaceId)
    ? local.preferences.spaceId
    : remote.spaces[0]?.id ?? 'work';

  return migrateData({
    version: 2,
    spaces: remote.spaces.map(space => mergeSpaceDisplay(local.spaces.find(item => item.id === space.id), space)),
    folders: remote.folders,
    groups: remote.groups,
    bookmarks: remote.bookmarks,
    tags: remote.tags,
    ...(remote.tombstones ? { tombstones: remote.tombstones } : {}),
    preferences: {
      ...mergeGlobalDisplay(local.preferences, remote.preferences),
      network: remote.preferences?.network ?? local.preferences.network,
      ...mergeTheme(local.preferences, remote.preferences),
      ...mergePanelOpacity(local.preferences, remote.preferences),
      ...mergeGlassBlur(local.preferences, remote.preferences),
      ...mergeWallpaperPreferences(local.preferences, remote.preferences),
      spaceId: targetSpaceId,
      ...(local.preferences.searchEngine ? { searchEngine: local.preferences.searchEngine } : {}),
      selectedFolders: local.preferences.selectedFolders,
      folderViews: mergeFolderViews(local.preferences.folderViews, remote.preferences?.folderViews, true),
      ungroupedCollapsed: remote.preferences?.ungroupedCollapsed ?? local.preferences.ungroupedCollapsed,
      updatedAt: remote.updatedAt,
    },
  });
}

/**
 * Reconcile an incoming sync result with current local state,
 * strictly protecting concurrent local additions, edits, deletions (tombstones), and sorts.
 */
export function reconcileSyncResult(current: NavData, incoming: NavData): NavData {
  if (current === incoming) return current;
  if (
    !current.preferences.updatedAt
    && !current.tombstones?.length
    && current.preferences.panelOpacity === undefined
    && current.preferences.panelOpacityUpdatedAt === undefined
    && current.preferences.glassBlur === undefined
    && current.preferences.glassBlurUpdatedAt === undefined
  ) {
    return incoming;
  }
  const incomingPayload = extractSyncPayload(
    incoming,
    typeof (incoming as { updatedAt?: number }).updatedAt === 'number'
      ? (incoming as { updatedAt?: number }).updatedAt!
      : (incoming.preferences.updatedAt ?? 0),
  );
  const merged = smartMerge(current, incomingPayload);
  return retainNewerSorts(current, retainNewerDisplay(current, merged));
}
