import type { NavData, WallpaperRef } from './data.js';
import type { HistoryItemSummary, HistorySnapshotRecord } from './historySnapshot.js';
import { migrateData } from './model.js';
import type { ServerConnectionConfig } from './storage.js';
import { extractSyncPayload, mergeRemoteIntoLocal, reconcileSyncResult, smartMerge } from './syncMerge.js';
import { MAX_WALLPAPER_BYTES, validateWallpaperBlob } from './wallpaperImage.js';
import { getWallpaperBlob, isWallpaperUploaded, markWallpaperUploaded } from './wallpaperCache.js';
import { acknowledgeWallpaper, sameWallpaperAsset, wallpaperDestinationKey, wallpaperFile } from './wallpaperModel.js';

export interface PublicUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
  createdAt: number;
}

export interface ServerSessionInfo {
  ok: boolean;
  serverMode: boolean;
  initialized: boolean;
  allowRegistration: boolean;
  authenticated: boolean;
  user: PublicUser | null;
}

export interface RemoteSyncResult {
  status: 'success';
  action: 'pushed' | 'pulled' | 'merged' | 'identical';
  message: string;
  mergedData?: NavData;
  timestamp: number;
  etag?: string | null;
}

export const DEFAULT_SERVER_URL = 'https://yuhub.323789.xyz:10443/nav';

let serverModeEnabled = false;
let lastKnownEtag: string | null = null;
let activeRemoteConnection: { serverUrl: string; token: string; username?: string } | null = null;

export function isServerMode(): boolean {
  return serverModeEnabled;
}

export function setServerMode(enabled: boolean): void {
  serverModeEnabled = enabled;
  if (!enabled) {
    lastKnownEtag = null;
  }
}

export function setActiveRemoteConnection(
  conn: { serverUrl: string; token: string; username?: string } | null,
): void {
  activeRemoteConnection = conn
    ? {
        serverUrl: normalizeServerUrl(conn.serverUrl),
        token: conn.token,
        ...(conn.username ? { username: conn.username } : {}),
      }
    : null;
}

export function getActiveRemoteConnection(): { serverUrl: string; token: string; username?: string } | null {
  return activeRemoteConnection;
}

export function getLastServerEtag(): string | null {
  return lastKnownEtag;
}

export function setLastServerEtag(etag: string | null): void {
  lastKnownEtag = etag;
}

export function normalizeServerUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim();
  if (!trimmed) throw new Error('服务端地址不能为空。');
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  const parsed = new URL(trimmed);
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname === '/' ? '' : pathname}`;
}

export async function requestServerPermission(serverUrl: string): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) return true;
  try {
    const normalized = normalizeServerUrl(serverUrl);
    const parsed = new URL(normalized);
    return await chrome.permissions.request({ origins: [`${parsed.protocol}//${parsed.host}/*`] });
  } catch {
    return false;
  }
}

export async function hasServerPermission(serverUrl: string): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return true;
  try {
    const normalized = normalizeServerUrl(serverUrl);
    const parsed = new URL(normalized);
    return await chrome.permissions.contains({ origins: [`${parsed.protocol}//${parsed.host}/*`] });
  } catch {
    return true;
  }
}

function buildUrl(route: string, overrideBaseUrl?: string): string {
  const base = overrideBaseUrl ? normalizeServerUrl(overrideBaseUrl) : activeRemoteConnection?.serverUrl ?? '';
  const cleanRoute = route.startsWith('/') ? route : `/${route}`;
  return base ? `${base}${cleanRoute}` : cleanRoute;
}

function buildFetchOptions(
  method: string,
  options?: {
    headers?: Record<string, string>;
    body?: BodyInit;
    overrideToken?: string;
    overrideBaseUrl?: string;
    cache?: RequestCache;
  },
): RequestInit {
  const headers: Record<string, string> = { ...(options?.headers ?? {}) };
  const token = options?.overrideToken ?? activeRemoteConnection?.token;
  const isRemote = Boolean(options?.overrideBaseUrl || activeRemoteConnection);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return {
    method,
    credentials: isRemote ? 'omit' : 'same-origin',
    headers,
    ...(options?.body !== undefined ? { body: options.body } : {}),
    ...(options?.cache ? { cache: options.cache } : {}),
  };
}

function notifyAuthRequired(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('spacenav:auth-required'));
  }
}

export async function fetchServerSession(
  overrideBaseUrl?: string,
  overrideToken?: string,
): Promise<ServerSessionInfo> {
  try {
    const res = await fetch(
      buildUrl('/api/auth/session', overrideBaseUrl),
      buildFetchOptions('GET', { overrideBaseUrl, overrideToken, cache: 'no-store' }),
    );
    if (!res.ok) {
      return { ok: false, serverMode: false, initialized: false, allowRegistration: false, authenticated: false, user: null };
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, serverMode: false, initialized: false, allowRegistration: false, authenticated: false, user: null };
    }
    const json = (await res.json()) as Partial<ServerSessionInfo>;
    if (json && json.serverMode === true) {
      return {
        ok: true,
        serverMode: true,
        initialized: json.initialized !== false,
        allowRegistration: Boolean(json.allowRegistration),
        authenticated: Boolean(json.authenticated),
        user: json.user ?? null,
      };
    }
    return { ok: false, serverMode: false, initialized: false, allowRegistration: false, authenticated: false, user: null };
  } catch {
    return { ok: false, serverMode: false, initialized: false, allowRegistration: false, authenticated: false, user: null };
  }
}

export async function loginServer(
  username: string,
  password: string,
  overrideBaseUrl?: string,
): Promise<{ ok: boolean; user?: PublicUser; token?: string; error?: string }> {
  const res = await fetch(
    buildUrl('/api/auth/login', overrideBaseUrl),
    buildFetchOptions('POST', {
      overrideBaseUrl,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ username, password }),
    }),
  );
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    user?: PublicUser;
    token?: string;
    error?: string;
  };
  if (!res.ok || !json.ok) {
    return { ok: false, error: json.error || '用户名或密码不正确。' };
  }
  return { ok: true, user: json.user, token: json.token };
}

export async function registerServer(
  username: string,
  password: string,
  overrideBaseUrl?: string,
): Promise<{ ok: boolean; user?: PublicUser; token?: string; error?: string }> {
  const res = await fetch(
    buildUrl('/api/auth/register', overrideBaseUrl),
    buildFetchOptions('POST', {
      overrideBaseUrl,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ username, password }),
    }),
  );
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    user?: PublicUser;
    token?: string;
    error?: string;
  };
  if (!res.ok || !json.ok) {
    return { ok: false, error: json.error || '创建账号失败。' };
  }
  return { ok: true, user: json.user, token: json.token };
}

export async function logoutServer(): Promise<void> {
  await fetch(
    buildUrl('/api/auth/logout'),
    buildFetchOptions('POST'),
  ).catch(() => undefined);
}

export async function changeServerPassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: boolean; token?: string; message?: string; error?: string }> {
  const res = await fetch(
    buildUrl('/api/auth/password'),
    buildFetchOptions('POST', {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  );
  if (res.status === 401) {
    notifyAuthRequired();
  }
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    message?: string;
    error?: string;
  };
  if (!res.ok || !json.ok) {
    return { ok: false, error: json.error || '修改密码失败。' };
  }
  return {
    ok: true,
    token: json.token,
    message: json.message || '密码已更新。',
  };
}

export async function fetchServerUsers(): Promise<{ allowRegistration: boolean; users: PublicUser[] }> {
  const res = await fetch(
    buildUrl('/api/auth/users'),
    buildFetchOptions('GET', { cache: 'no-store' }),
  );
  if (res.status === 401) notifyAuthRequired();
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    allowRegistration?: boolean;
    users?: PublicUser[];
    error?: string;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error || '读取用户列表失败。');
  }
  return {
    allowRegistration: Boolean(json.allowRegistration),
    users: json.users ?? [],
  };
}

export async function createServerUser(
  username: string,
  password: string,
  role: 'admin' | 'user' = 'user',
): Promise<{ user: PublicUser; users: PublicUser[] }> {
  const res = await fetch(
    buildUrl('/api/auth/users'),
    buildFetchOptions('POST', {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ username, password, role }),
    }),
  );
  if (res.status === 401) notifyAuthRequired();
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    user?: PublicUser;
    users?: PublicUser[];
    error?: string;
  };
  if (!res.ok || !json.ok || !json.user) {
    throw new Error(json.error || '创建用户失败。');
  }
  return { user: json.user, users: json.users ?? [] };
}

export async function updateServerAuthSettings(patch: {
  allowRegistration?: boolean;
}): Promise<{ allowRegistration: boolean }> {
  const res = await fetch(
    buildUrl('/api/auth/settings'),
    buildFetchOptions('PATCH', {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(patch),
    }),
  );
  if (res.status === 401) notifyAuthRequired();
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    allowRegistration?: boolean;
    error?: string;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error || '更新注册设置失败。');
  }
  return { allowRegistration: Boolean(json.allowRegistration) };
}

export async function deleteServerUserAccount(userId: string): Promise<PublicUser[]> {
  const res = await fetch(
    buildUrl(`/api/auth/users/${encodeURIComponent(userId)}`),
    buildFetchOptions('DELETE'),
  );
  if (res.status === 401) notifyAuthRequired();
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    users?: PublicUser[];
    error?: string;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error || '删除用户失败。');
  }
  return json.users ?? [];
}

async function downloadZipEndpoint(
  route: string,
  fallbackFilename: string,
  defaultErrorMsg: string,
  overrideConn?: { serverUrl: string; token: string },
): Promise<{ filename: string; blob: Blob }> {
  const res = await fetch(
    buildUrl(route, overrideConn?.serverUrl),
    buildFetchOptions('GET', {
      overrideBaseUrl: overrideConn?.serverUrl,
      overrideToken: overrideConn?.token,
      cache: 'no-store',
    }),
  );
  if (res.status === 401) {
    if (!overrideConn) notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `${defaultErrorMsg} (HTTP ${res.status})`);
  }
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^";\r\n]+)"?/i);
  const filename = match?.[1] || fallbackFilename;
  const blob = await res.blob();
  return { filename, blob };
}

export async function downloadServerBackupArchive(
  overrideConn?: { serverUrl: string; token: string },
): Promise<{ filename: string; blob: Blob }> {
  return downloadZipEndpoint(
    '/api/admin/backup',
    `spacenav-server-backup-${new Date().toISOString().slice(0, 10)}.zip`,
    '导出服务端备份失败',
    overrideConn,
  );
}

export interface ExtensionVersionInfo {
  ok: boolean;
  available: boolean;
  version: string | null;
  filename: string | null;
}

export async function fetchExtensionVersion(
  overrideConn?: { serverUrl: string; token: string },
): Promise<ExtensionVersionInfo> {
  const res = await fetch(
    buildUrl('/api/extension/version', overrideConn?.serverUrl),
    buildFetchOptions('GET', {
      overrideBaseUrl: overrideConn?.serverUrl,
      overrideToken: overrideConn?.token,
      cache: 'no-store',
    }),
  );
  if (res.status === 401) {
    if (!overrideConn) notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `检查扩展版本失败 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Partial<ExtensionVersionInfo>;
  return {
    ok: data.ok !== false,
    available: Boolean(data.available && data.version),
    version: typeof data.version === 'string' ? data.version : null,
    filename: typeof data.filename === 'string' ? data.filename : null,
  };
}

export async function downloadExtensionPackage(
  overrideConn?: { serverUrl: string; token: string },
): Promise<{ filename: string; blob: Blob }> {
  return downloadZipEndpoint(
    '/api/extension/download',
    'spacenav-extension.zip',
    '下载浏览器扩展包失败',
    overrideConn,
  );
}

export async function fetchServerNavigation(
  overrideConn?: { serverUrl: string; token: string },
): Promise<{ data: unknown; etag: string | null }> {
  const res = await fetch(
    buildUrl('/api/nav', overrideConn?.serverUrl),
    buildFetchOptions('GET', {
      overrideBaseUrl: overrideConn?.serverUrl,
      overrideToken: overrideConn?.token,
      cache: 'no-store',
    }),
  );
  if (res.status === 401) {
    if (!overrideConn) notifyAuthRequired();
    throw new Error('登录状态已过期，请使用用户名和密码重新验证。');
  }
  if (!res.ok) {
    throw new Error(`从服务器读取导航数据失败 (HTTP ${res.status})`);
  }
  const etag = res.headers.get('ETag');
  if (!overrideConn && etag) lastKnownEtag = etag;
  const data = await res.json();
  return { data, etag };
}

export async function pushServerNavigation(
  data: NavData,
  options?: {
    mode?: 'merge' | 'replace';
    ifMatch?: string | null;
    overrideConn?: { serverUrl: string; token: string };
  },
): Promise<{ data: unknown; etag: string | null; merged: boolean }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
  };
  const ifMatch = options?.ifMatch !== undefined ? options.ifMatch : lastKnownEtag;
  if (ifMatch && options?.mode !== 'replace') {
    headers['If-Match'] = ifMatch;
  }

  const res = await fetch(
    buildUrl('/api/nav', options?.overrideConn?.serverUrl),
    buildFetchOptions('PUT', {
      overrideBaseUrl: options?.overrideConn?.serverUrl,
      overrideToken: options?.overrideConn?.token,
      headers,
      body: JSON.stringify({ data, mode: options?.mode ?? 'merge' }),
    }),
  );
  if (res.status === 401) {
    if (!options?.overrideConn) notifyAuthRequired();
    throw new Error('登录状态已过期，请使用用户名和密码重新验证。');
  }
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    data?: unknown;
    etag?: string;
    merged?: boolean;
    error?: string;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `保存到服务器失败 (HTTP ${res.status})`);
  }
  const etag = res.headers.get('ETag') || json.etag || null;
  if (!options?.overrideConn && etag) lastKnownEtag = etag;
  return {
    data: json.data ?? data,
    etag,
    merged: Boolean(json.merged),
  };
}

export async function uploadWallpaperToServer(
  ref: WallpaperRef,
  blob: Blob,
  overrideConn?: { serverUrl: string; token: string },
): Promise<void> {
  const file = wallpaperFile(ref);
  await validateWallpaperBlob(ref, blob);
  const res = await fetch(
    buildUrl(`/${file}`, overrideConn?.serverUrl),
    buildFetchOptions('PUT', {
      overrideBaseUrl: overrideConn?.serverUrl,
      overrideToken: overrideConn?.token,
      headers: { 'Content-Type': ref.mime },
      body: blob,
    }),
  );
  if (res.status === 401) {
    if (!overrideConn) notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `壁纸上传服务器失败 (HTTP ${res.status})`);
  }
}

export async function downloadWallpaperFromServer(
  ref: WallpaperRef,
  overrideConn?: { serverUrl: string; token: string },
): Promise<Blob> {
  const file = wallpaperFile(ref);
  const res = await fetch(
    buildUrl(`/${file}`, overrideConn?.serverUrl),
    buildFetchOptions('GET', {
      overrideBaseUrl: overrideConn?.serverUrl,
      overrideToken: overrideConn?.token,
    }),
  );
  if (res.status === 401) {
    if (!overrideConn) notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  if (!res.ok) {
    throw new Error(`从服务器下载壁纸失败 (HTTP ${res.status})`);
  }
  if (Number(res.headers.get('Content-Length')) > MAX_WALLPAPER_BYTES) {
    throw new Error('背景图片超过 15 MB 限制。');
  }
  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_WALLPAPER_BYTES) {
    throw new Error('背景图片超过 15 MB 限制。');
  }
  const blob = new Blob([arrayBuffer], { type: ref.mime });
  await validateWallpaperBlob(ref, blob);
  return blob;
}

export async function fetchServerHistorySnapshots(): Promise<HistoryItemSummary[]> {
  const res = await fetch(
    buildUrl('/api/history'),
    buildFetchOptions('GET', { cache: 'no-store' }),
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; items?: HistoryItemSummary[]; error?: string };
  if (!res.ok || !json.ok) {
    throw new Error(json.error || '获取服务端历史快照列表失败。');
  }
  return json.items ?? [];
}

export async function createServerHistorySnapshot(): Promise<{ filename: string; snapshotId: string; hash: string }> {
  const res = await fetch(buildUrl('/api/history'), buildFetchOptions('POST'));
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    filename?: string;
    snapshotId?: string;
    hash?: string;
    error?: string;
  };
  if (!res.ok || !json.ok || !json.filename || !json.snapshotId) {
    throw new Error(json.error || '创建服务端历史快照失败。');
  }
  return { filename: json.filename, snapshotId: json.snapshotId, hash: json.hash || '' };
}

export async function fetchServerSnapshotRecord(filename: string): Promise<HistorySnapshotRecord> {
  const res = await fetch(
    buildUrl(`/api/history/${encodeURIComponent(filename)}`),
    buildFetchOptions('GET', { cache: 'no-store' }),
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; record?: HistorySnapshotRecord; error?: string };
  if (!res.ok || !json.ok || !json.record) {
    throw new Error(json.error || '读取服务端快照详情失败。');
  }
  return json.record;
}

export async function restoreServerSnapshotRecord(
  filename: string,
): Promise<{ restoredData: NavData; backupSnapshotId?: string; etag?: string }> {
  const res = await fetch(
    buildUrl(`/api/history/${encodeURIComponent(filename)}/restore`),
    buildFetchOptions('POST'),
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error('登录状态已过期，请重新验证。');
  }
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    restoredData?: NavData;
    backupSnapshotId?: string;
    etag?: string;
    error?: string;
  };
  if (!res.ok || !json.ok || !json.restoredData) {
    throw new Error(json.error || '恢复服务端历史快照失败。');
  }
  if (json.etag) lastKnownEtag = json.etag;
  return {
    restoredData: json.restoredData,
    backupSnapshotId: json.backupSnapshotId,
    etag: json.etag,
  };
}

/**
 * Bidirectional sync between Chrome extension local cache and SpaceNav Server.
 * Preserves offline edits (additions, updates, tombstones, sorts) and merges concurrent updates via ETag.
 */
export async function syncWithRemoteServer(
  conn: ServerConnectionConfig,
  localData: NavData,
  options?: { mode?: 'auto' | 'push' | 'pull'; lastEtag?: string | null },
): Promise<RemoteSyncResult> {
  const mode = options?.mode ?? 'auto';
  const now = Date.now();
  const baseUrl = normalizeServerUrl(conn.serverUrl);
  const overrideConn = { serverUrl: baseUrl, token: conn.token };
  const destination = wallpaperDestinationKey(baseUrl, conn.username);

  const hasLocalWallpaper = Boolean(localData.preferences.wallpaper || localData.preferences.wallpaperPublished);
  if (hasLocalWallpaper && localData.preferences.wallpaperDestination !== destination) {
    const preferences = { ...localData.preferences, wallpaperDestination: destination };
    delete preferences.wallpaperPublished;
    localData = { ...localData, preferences };
  }

  if (mode !== 'pull' && localData.preferences.wallpaper?.asset && typeof indexedDB !== 'undefined') {
    const wp = localData.preferences.wallpaper;
    const ref = wp.asset!;
    const needsAck =
      localData.preferences.wallpaperDestination !== destination
      || !sameWallpaperAsset(ref, localData.preferences.wallpaperPublished?.asset);
    if (needsAck) {
      const cached = await getWallpaperBlob(ref).catch(() => null);
      if (cached) {
        if (!(await isWallpaperUploaded(ref, destination).catch(() => false))) {
          await uploadWallpaperToServer(ref, cached, overrideConn);
          await markWallpaperUploaded(ref, destination).catch(() => undefined);
        }
        localData = acknowledgeWallpaper(localData, wp, destination);
      }
    }
  }

  if (mode === 'push') {
    const pushed = await pushServerNavigation(localData, { mode: 'replace', overrideConn });
    return {
      status: 'success',
      action: 'pushed',
      message: '已将本地数据覆盖推送到服务端',
      mergedData: migrateData(pushed.data),
      timestamp: now,
      etag: pushed.etag,
    };
  }

  const remote = await fetchServerNavigation(overrideConn);
  const remoteData = migrateData(remote.data);
  const remotePayload = extractSyncPayload(remoteData, remoteData.preferences.updatedAt ?? now);

  if (remotePayload.preferences.wallpaper && !hasLocalWallpaper) {
    localData = { ...localData, preferences: { ...localData.preferences, wallpaperDestination: destination } };
  }

  if (mode === 'pull') {
    const pulled = mergeRemoteIntoLocal(localData, remotePayload);
    return {
      status: 'success',
      action: 'pulled',
      message: '已从服务端拉取最新数据覆盖本机缓存',
      mergedData: pulled,
      timestamp: now,
      etag: remote.etag,
    };
  }

  // First-time pull if local extension has never been modified
  const localNeverModified = !localData.preferences.updatedAt && !localData.tombstones?.length;
  if (localNeverModified && (remoteData.bookmarks.length > 0 || (remoteData.preferences.updatedAt ?? 0) > 0)) {
    const pulled = mergeRemoteIntoLocal(localData, remotePayload);
    return {
      status: 'success',
      action: 'pulled',
      message: '已自动同步服务端现有书签数据',
      mergedData: pulled,
      timestamp: now,
      etag: remote.etag,
    };
  }

  // Compare canonical payloads
  const localCanonical = extractSyncPayload(localData, 0);
  const remoteCanonical = extractSyncPayload(remoteData, 0);
  if (JSON.stringify(localCanonical) === JSON.stringify(remoteCanonical)) {
    return {
      status: 'success',
      action: 'identical',
      message: '本地缓存与服务端数据一致，无需同步',
      timestamp: now,
      etag: remote.etag,
    };
  }

  // Bidirectional smart merge
  const merged = reconcileSyncResult(localData, migrateData(smartMerge(localData, remotePayload)));
  const mergedCanonical = extractSyncPayload(merged, 0);
  let finalData = merged;
  let finalEtag = remote.etag;

  if (JSON.stringify(mergedCanonical) !== JSON.stringify(remoteCanonical)) {
    const pushed = await pushServerNavigation(merged, {
      mode: 'merge',
      ifMatch: remote.etag,
      overrideConn,
    });
    finalData = migrateData(pushed.data);
    finalEtag = pushed.etag;
  }

  return {
    status: 'success',
    action: 'merged',
    message: '已与服务端完成双向智能同步',
    mergedData: finalData,
    timestamp: now,
    etag: finalEtag,
  };
}
