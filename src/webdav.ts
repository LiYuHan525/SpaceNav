import type { AppTheme, Bookmark, BookmarkTag, Folder, Group, NavData, Space, Tombstone, View, FolderView, ListColumns, ListDensity, Network, WallpaperSettings } from './data.js';
import { folderKey, getDisplayOverrides, migrateData } from './model.js';
import { retainNewerSorts } from './dragSort.js';
import type { WebDavConfig } from './storage.js';
import { mergeWallpaperPreferences, retainWallpaper, safePublishedWallpaper, wallpaperDestinationKey } from './wallpaperModel.js';
import { sanitizePanelOpacity } from './panelOpacity.js';
import { sanitizeGlassBlur } from './glassBlur.js';
import { protectRemoteSnapshotBeforeSync } from './historySnapshot.js';

export class WebDavPreconditionError extends Error {
  constructor(message = '远程文件已被其他设备修改，需要重新读取合并。') {
    super(message);
    this.name = 'WebDavPreconditionError';
  }
}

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

export interface SyncResult {
  status: 'success' | 'conflict' | 'error';
  action?: 'pushed' | 'pulled' | 'merged' | 'identical';
  message: string;
  mergedData?: NavData;
  remoteData?: SyncedNavData;
  timestamp: number;
  etag?: string | null;
}

export function resolveWebDavUrls(config: WebDavConfig): {
  targetFileUrl: string;
  targetDirUrl: string;
  originPattern: string;
} {
  let server = config.serverUrl.trim();
  if (!server) throw new Error('WebDAV 服务器 URL 不能为空。');
  if (!/^https?:\/\//i.test(server)) server = 'https://' + server;

  const parsed = new URL(server);
  const originPattern = `${parsed.protocol}//${parsed.host}/*`;

  let pathname = parsed.pathname;

  // Direct .json file URL support
  if (pathname.endsWith('.json')) {
    const lastSlash = pathname.lastIndexOf('/');
    const dirPath = lastSlash >= 0 ? pathname.slice(0, lastSlash + 1) : '/';
    return {
      targetFileUrl: new URL(pathname, parsed.origin).toString(),
      targetDirUrl: new URL(dirPath, parsed.origin).toString(),
      originPattern,
    };
  }

  // Support legacy separate remoteDir if supplied
  const rawDir = (config.remoteDir ?? '').trim();
  if (rawDir && rawDir !== '/' && rawDir !== './') {
    let cleanDir = rawDir;
    if (!cleanDir.startsWith('/')) cleanDir = '/' + cleanDir;
    if (!cleanDir.endsWith('/')) cleanDir = cleanDir + '/';

    const basePath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const cleanDirNoSlash = cleanDir.replace(/^\/|\/$/g, '');
    if (!basePath.endsWith(cleanDirNoSlash)) {
      pathname = (basePath + cleanDir).replace(/\/+/g, '/');
    }
  }

  if (pathname === '' || pathname === '/') {
    pathname = '/SpaceNav/';
  } else if (!pathname.endsWith('/')) {
    pathname += '/';
  }

  const dirUrl = new URL(pathname, parsed.origin).toString();
  const fileUrl = new URL(pathname + 'spacenav-data.json', parsed.origin).toString();

  return {
    targetFileUrl: fileUrl,
    targetDirUrl: dirUrl,
    originPattern,
  };
}

export async function requestWebDavPermission(serverUrl: string): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) return true;
  try {
    let url = serverUrl.trim();
    if (!url) return true;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    const parsed = new URL(url);
    const originPattern = `${parsed.protocol}//${parsed.host}/*`;
    return await chrome.permissions.request({ origins: [originPattern] });
  } catch {
    return false;
  }
}

export async function hasWebDavPermission(serverUrl: string): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return true;
  try {
    let url = serverUrl.trim();
    if (!url) return true;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    const parsed = new URL(url);
    const originPattern = `${parsed.protocol}//${parsed.host}/*`;
    return await chrome.permissions.contains({ origins: [originPattern] });
  } catch {
    return true;
  }
}

export function encodeBasicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export async function ensureWebDavDir(dirUrl: string, auth: string): Promise<void> {
  try {
    await fetch(dirUrl, {
      method: 'MKCOL',
      headers: { Authorization: `Basic ${auth}` },
    });
  } catch {
    // Ignore error if directory already exists or server doesn't require explicit MKCOL
  }
}

type GlobalDisplayPreferences = Pick<NavData['preferences'], 'globalView' | 'globalListColumns' | 'globalListDensity' | 'globalShowUrl' | 'displayUpdatedAt'>;

function globalDisplayPreferences(preferences: GlobalDisplayPreferences): GlobalDisplayPreferences {
  return {
    globalView: preferences.globalView,
    ...(preferences.globalListColumns !== undefined ? { globalListColumns: preferences.globalListColumns } : {}),
    ...(preferences.globalListDensity !== undefined ? { globalListDensity: preferences.globalListDensity } : {}),
    ...(preferences.globalShowUrl !== undefined ? { globalShowUrl: preferences.globalShowUrl } : {}),
    ...(preferences.displayUpdatedAt !== undefined ? { displayUpdatedAt: preferences.displayUpdatedAt } : {}),
  };
}

function mergeGlobalDisplay(local: NavData['preferences'], remote?: SyncedNavData['preferences']): GlobalDisplayPreferences {
  const winner = (local.displayUpdatedAt ?? 0) > (remote?.displayUpdatedAt ?? 0) ? local : remote ?? local;
  return globalDisplayPreferences(winner);
}

function mergeTheme(local: NavData['preferences'], remote?: SyncedNavData['preferences']): Pick<NavData['preferences'], 'theme' | 'themeUpdatedAt'> {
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

// Automatic sync results may arrive after a local display or theme edit. Retain newer
// setting revisions without bringing back resources removed by that result.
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
  // Prune tombstones older than 90 days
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

// Reconcile an incoming WebDAV sync result with current local state.
// Merges local modifications made while network requests were in flight with incoming data,
// strictly protecting local additions, edits, deletions (tombstones), and sorts from being overwritten.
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

export async function testWebDav(config: WebDavConfig): Promise<{ ok: boolean; status: number; message: string }> {
  try {
    const urls = resolveWebDavUrls(config);
    const hasPerm = await hasWebDavPermission(urls.targetFileUrl);
    if (!hasPerm) {
      const granted = await requestWebDavPermission(urls.targetFileUrl);
      if (!granted) return { ok: false, status: 0, message: '用户未授予访问该 WebDAV 服务器的权限。' };
    }

    const auth = encodeBasicAuth(config.username, config.password);
    const response = await fetch(urls.targetFileUrl, {
      method: 'GET',
      headers: { Authorization: `Basic ${auth}` },
    });

    if (response.status === 200) return { ok: true, status: 200, message: '连接成功，远端已有同步备份文件。' };
    if (response.status === 404) return { ok: true, status: 404, message: '连接成功，目标文件尚不存在，首次同步将自动创建。' };
    if (response.status === 401 || response.status === 403) return { ok: false, status: response.status, message: 'WebDAV 认证失败，请检查用户名或密码。' };
    return { ok: false, status: response.status, message: `连接异常: HTTP ${response.status} ${response.statusText}` };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message : '网络连接失败，请检查服务器地址是否可达。' };
  }
}

export async function pullWebDav(config: WebDavConfig): Promise<{ data: SyncedNavData; etag: string | null } | null> {
  const urls = resolveWebDavUrls(config);
  const auth = encodeBasicAuth(config.username, config.password);
  const response = await fetch(urls.targetFileUrl, {
    method: 'GET',
    headers: { Authorization: `Basic ${auth}` },
    cache: 'no-cache',
  });

  if (response.status === 404) return null;
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('WebDAV 认证失败，请检查账号密码。');
    throw new Error(`从 WebDAV 下载数据失败: HTTP ${response.status}`);
  }

  let raw: unknown;
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (!text.trim()) {
      throw new Error('WebDAV 远程数据文件内容为空，为防止数据被覆盖，已中止同步。');
    }
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error('WebDAV 远程数据文件已损坏（无法解析为有效 JSON），已保留本地数据。');
    }
  } else {
    raw = await response.json();
  }
  const rawObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof rawObj.version === 'number' && rawObj.version > 2) {
    throw new Error('远程数据版本较新，请升级扩展后再同步，现有本地数据已受保护。');
  }

  const migrated = migrateData(raw);
  return {
    data: {
      version: 2,
      updatedAt: typeof rawObj.updatedAt === 'number' ? rawObj.updatedAt : 0,
      spaces: migrated.spaces,
      folders: migrated.folders,
      groups: migrated.groups,
      bookmarks: migrated.bookmarks,
      tags: migrated.tags,
      tombstones: migrated.tombstones,
      preferences: {
        ...globalDisplayPreferences(migrated.preferences),
        network: migrated.preferences.network,
        theme: migrated.preferences.theme,
        ...(migrated.preferences.themeUpdatedAt !== undefined ? { themeUpdatedAt: migrated.preferences.themeUpdatedAt } : {}),
        ...panelOpacityPreferences(migrated.preferences),
        ...glassBlurPreferences(migrated.preferences),
        ...(migrated.preferences.wallpaper ? { wallpaper: migrated.preferences.wallpaper } : {}),
        folderViews: migrated.preferences.folderViews,
        ungroupedCollapsed: migrated.preferences.ungroupedCollapsed,
      },
    },
    etag: response.headers.get('ETag'),
  };
}

export async function pushWebDav(
  config: WebDavConfig,
  payload: SyncedNavData,
  ifMatchEtag?: string | null,
): Promise<string | null> {
  const urls = resolveWebDavUrls(config);
  const auth = encodeBasicAuth(config.username, config.password);

  const headers: Record<string, string> = {
    Authorization: `Basic ${auth}`,
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (ifMatchEtag) headers['If-Match'] = ifMatchEtag;

  let response = await fetch(urls.targetFileUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify(payload, null, 2),
  });

  // If directory doesn't exist, create it via MKCOL and retry once
  if (response.status === 404 || response.status === 409) {
    await ensureWebDavDir(urls.targetDirUrl, auth);
    response = await fetch(urls.targetFileUrl, {
      method: 'PUT',
      headers,
      body: JSON.stringify(payload, null, 2),
    });
  }

  if (response.status === 412) {
    throw new WebDavPreconditionError();
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('WebDAV 认证失败，请检查账号密码。');
    throw new Error(`上传到 WebDAV 失败: HTTP ${response.status} ${response.statusText}`);
  }

  return response.headers.get('ETag');
}

export async function syncWebDav(
  config: WebDavConfig,
  localData: NavData,
  options?: {
    mode?: 'auto' | 'push' | 'pull' | 'smart';
    lastSyncTime?: number;
    lastEtag?: string | null;
    protectSnapshot?: boolean;
  },
): Promise<SyncResult> {
  const mode = options?.mode ?? 'auto';
  const now = Date.now();
  const destination = wallpaperDestinationKey(resolveWebDavUrls(config).targetDirUrl, config.username);
  const hasLocalWallpaper = !!(localData.preferences.wallpaper || localData.preferences.wallpaperPublished);
  const wallpaperDestinationChanged = hasLocalWallpaper && localData.preferences.wallpaperDestination !== destination;
  if (wallpaperDestinationChanged) {
    const preferences = { ...localData.preferences, wallpaperDestination: destination };
    delete preferences.wallpaperPublished;
    localData = { ...localData, preferences };
  }
  const normalizedLocal = wallpaperDestinationChanged ? { mergedData: localData } : {};

  if (mode === 'push') {
    const payload = extractSyncPayload(localData, now);
    const newEtag = await pushWebDav(config, payload);
    return { status: 'success', action: 'pushed', message: '已成功将本地数据覆盖上传至 WebDAV', ...normalizedLocal, timestamp: now, etag: newEtag };
  }

  const remote = await pullWebDav(config);
  if (remote?.data.preferences.wallpaper && !hasLocalWallpaper) {
    localData = { ...localData, preferences: { ...localData.preferences, wallpaperDestination: destination } };
  }

  if (mode === 'pull') {
    if (!remote) throw new Error('远端 WebDAV 服务器上尚无备份文件。');
    const merged = mergeRemoteIntoLocal(localData, remote.data);
    return { status: 'success', action: 'pulled', message: '已成功从 WebDAV 下载并覆盖本地数据', mergedData: merged, timestamp: now, etag: remote.etag };
  }

  // 1. Initial push if remote doesn't exist yet
  if (!remote) {
    const payload = extractSyncPayload(localData, now);
    const newEtag = await pushWebDav(config, payload);
    return { status: 'success', action: 'pushed', message: '远端尚无数据，已初始化上传本地数据至 WebDAV', ...normalizedLocal, timestamp: now, etag: newEtag };
  }

  // 2. Initial pull if local has never been modified and remote has data
  const localNeverModified = !localData.preferences.updatedAt && !localData.tombstones?.length;
  if (localNeverModified && (remote.data.bookmarks.length > 0 || remote.data.updatedAt > 0)) {
    const merged = mergeRemoteIntoLocal(localData, remote.data);
    return { status: 'success', action: 'pulled', message: '检测到远程设备已有数据，已自动同步到本地', mergedData: merged, timestamp: now, etag: remote.etag };
  }

  // 3. Check if identical
  const localPayload = extractSyncPayload(localData, 0);
  const remotePayload = { ...remote.data, updatedAt: 0 };
  if (JSON.stringify(localPayload) === JSON.stringify(remotePayload)) {
    return { status: 'success', action: 'identical', message: '本地数据与云端完全一致，无需同步', ...normalizedLocal, timestamp: now, etag: remote.etag };
  }

  // 4. Smart Bidirectional Merge with Concurrency Precondition Retry
  let attempts = 0;
  let currentRemote = remote;
  let mergedResult: NavData | undefined;
  let finalEtag: string | null = null;

  while (attempts < 2) {
    attempts++;
    if (currentRemote.data.preferences.wallpaper && !hasLocalWallpaper && localData.preferences.wallpaperDestination !== destination) {
      localData = { ...localData, preferences: { ...localData.preferences, wallpaperDestination: destination } };
    }
    mergedResult = smartMerge(localData, currentRemote.data);
    const payload = extractSyncPayload(mergedResult, now);

    // S19: Pre-sync protection - ensure current remote state is protected before overwriting
    const shouldProtect = options?.protectSnapshot ?? config.historyEnabled ?? (typeof chrome !== 'undefined' && !!chrome?.storage?.local);
    if (shouldProtect) {
      try {
        await protectRemoteSnapshotBeforeSync(config, currentRemote.data);
      } catch (err) {
        throw new Error(`同步前保护远程历史快照失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    try {
      finalEtag = await pushWebDav(config, payload, currentRemote.etag);
      break;
    } catch (err) {
      if (err instanceof WebDavPreconditionError && attempts < 2) {
        // Concurrent write detected on WebDAV, re-pull and merge again
        const fresh = await pullWebDav(config);
        if (fresh) {
          currentRemote = fresh;
          continue;
        }
      }
      throw err;
    }
  }

  return {
    status: 'success',
    action: 'merged',
    message: '已完成双向智能同步',
    mergedData: mergedResult,
    remoteData: currentRemote.data,
    timestamp: now,
    etag: finalEtag,
  };
}
