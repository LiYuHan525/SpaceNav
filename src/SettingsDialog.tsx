import { useEffect, useRef, useState } from 'react';
import type { AppTheme, DisplayPatch, DisplayScope, NavData, SearchEngine, WallpaperSettings } from './data.js';
import { SEARCH_ENGINES } from './data.js';
import { FEATURES } from './features.js';
import { folderKey, getDisplayOverrides, migrateData, resolveDisplay, resolveGlobalDisplay, resolveSpaceDisplay } from './model.js';
import { Icon } from './Icon.js';
import { DisplaySettings } from './DisplaySettings.js';
import { WallpaperControls } from './WallpaperControls.js';
import {
  DEFAULT_SERVER_URL,
  changeServerPassword,
  createServerHistorySnapshot,
  createServerUser,
  deleteServerUserAccount,
  downloadExtensionPackage,
  downloadServerBackupArchive,
  fetchServerHistorySnapshots,
  fetchServerSession,
  fetchServerSnapshotRecord,
  fetchServerUsers,
  hasServerPermission,
  isServerMode,
  loginServer,
  logoutServer,
  normalizeServerUrl,
  pushServerNavigation,
  requestServerPermission,
  restoreServerSnapshotRecord,
  setActiveRemoteConnection,
  syncWithRemoteServer,
  updateServerAuthSettings,
  type PublicUser,
} from './apiClient.js';
import {
  loadLastSyncTime,
  loadServerConnection,
  loadSyncStatus,
  saveLastSyncTime,
  saveServerConnection,
  saveSyncStatus,
  type ServerConnectionConfig,
  type SyncStatusRecord,
} from './storage.js';
import {
  checkForExtensionUpdate,
  getInstalledExtensionVersion,
  type ExtensionUpdateState,
} from './extensionUpdate.js';
import {
  computeSnapshotDiff,
  type HistoryItemSummary,
  type HistorySnapshotRecord,
  type SnapshotDiffPreview,
} from './historySnapshot.js';
import './SettingsDialog.css';

export type SettingsTab = 'general' | 'display' | 'sync';

export interface SettingsDialogProps {
  initialTab?: SettingsTab;
  initialDisplayScope?: DisplayScope;
  data: NavData;
  spaceId: string;
  folderId: string | null;
  groupId?: string | null;
  theme: AppTheme;
  wallpaper?: {
    settings: WallpaperSettings;
    status: string;
    upload: (file: File) => Promise<void>;
    change: (patch: Partial<Omit<WallpaperSettings, 'updatedAt'>>) => void;
    flushDisplay: () => void;
  };
  onThemeChange: (theme: AppTheme) => void;
  onSearchEngineChange: (engine: SearchEngine) => void;
  openInNewTab?: boolean;
  onOpenInNewTabChange?: (next: boolean) => void;
  onDisplayChange: (scope: DisplayScope, patch: DisplayPatch) => void;
  onApplyData: (newData: NavData) => void;
  onWallpaperSync?: () => void;
  currentUser?: PublicUser | null;
  extensionUpdate?: ExtensionUpdateState | null;
  onExtensionUpdateChecked?: (state: ExtensionUpdateState) => void;
  onLockSession?: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const TABS: { id: SettingsTab; label: string; icon: string }[] = [
  { id: 'general', label: '通用', icon: 'settings' },
  { id: 'display', label: '显示', icon: 'grid' },
  { id: 'sync', label: '同步与账号', icon: 'cloud' },
];

export function SettingsDialog({
  initialTab = 'general',
  initialDisplayScope,
  data,
  spaceId,
  folderId,
  groupId,
  theme,
  wallpaper,
  onThemeChange,
  onSearchEngineChange,
  openInNewTab = false,
  onOpenInNewTabChange,
  onDisplayChange,
  onApplyData,
  onWallpaperSync,
  currentUser,
  extensionUpdate,
  onExtensionUpdateChecked,
  onLockSession,
  onNotify,
  onClose,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const serverMode = typeof isServerMode === 'function' ? isServerMode() : false;

  // Password change state (for current authenticated user in server mode)
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  // Admin user management state
  const [adminUsers, setAdminUsers] = useState<PublicUser[] | null>(null);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [newUserName, setNewUserName] = useState('');
  const [newUserPwd, setNewUserPwd] = useState('');
  const [newUserRole, setNewUserRole] = useState<'user' | 'admin'>('user');
  const [userMgmtBusy, setUserMgmtBusy] = useState(false);
  const [userMgmtFeedback, setUserMgmtFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [serverBackupBusy, setServerBackupBusy] = useState(false);
  const [serverBackupFeedback, setServerBackupFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [extDownloadBusy, setExtDownloadBusy] = useState(false);
  const [extDownloadFeedback, setExtDownloadFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [extCheckBusy, setExtCheckBusy] = useState(false);
  const [extUpdateState, setExtUpdateState] = useState<ExtensionUpdateState | null>(extensionUpdate ?? null);
  const [extCheckFeedback, setExtCheckFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [remoteVerifiedRole, setRemoteVerifiedRole] = useState<'admin' | 'user' | null>(null);

  // Extension remote server connection state
  const [savedConn, setSavedConn] = useState<ServerConnectionConfig | null>(null);
  const [connUrl, setConnUrl] = useState(() => {
    const fallback = DEFAULT_SERVER_URL ?? 'https://yuhub.323789.xyz:10443/nav';
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem('spacenav_last_server_url') || fallback : fallback;
    } catch {
      return fallback;
    }
  });
  const [connUsername, setConnUsername] = useState('');
  const [connPassword, setConnPassword] = useState('');
  const [connAutoSync, setConnAutoSync] = useState(true);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [connFeedback, setConnFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Display scope tab inside 'display' category
  const [displayScopeKind, setDisplayScopeKind] = useState<'global' | 'space' | 'folder' | 'group'>(() => {
    if (initialDisplayScope) return initialDisplayScope.kind;
    return 'folder';
  });

  // History Snapshot State
  const [historySnapshots, setHistorySnapshots] = useState<HistoryItemSummary[] | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [selectedSnapshot, setSelectedSnapshot] = useState<HistoryItemSummary | null>(null);
  const [previewRecord, setPreviewRecord] = useState<HistorySnapshotRecord | null>(null);
  const [previewDiff, setPreviewDiff] = useState<SnapshotDiffPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreFeedback, setRestoreFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    dialogRef.current?.showModal();
    let mounted = true;
    if (serverMode) {
      if (currentUser?.role === 'admin' && typeof fetchServerUsers === 'function') {
        fetchServerUsers()
          .then(res => {
            if (!mounted) return;
            setAdminUsers(res.users);
            setAllowRegistration(res.allowRegistration);
          })
          .catch(() => undefined);
      }
    } else if (typeof loadServerConnection === 'function') {
      Promise.all([loadServerConnection(), loadLastSyncTime(), loadSyncStatus()])
        .then(([conn, syncTime, status]) => {
          if (!mounted) return;
          setSavedConn(conn);
          if (conn) {
            setConnUrl(conn.serverUrl);
            setConnUsername(conn.username);
            setConnAutoSync(conn.autoSync);
            setActiveRemoteConnection?.({ serverUrl: conn.serverUrl, token: conn.token, username: conn.username });
            if (conn.token && typeof fetchServerSession === 'function') {
              void fetchServerSession(normalizeServerUrl(conn.serverUrl), conn.token)
                .then(info => {
                  if (!mounted) return;
                  if (info.ok && info.serverMode && info.authenticated && info.user) {
                    setRemoteVerifiedRole(info.user.role);
                    if (conn.role !== info.user.role) {
                      const refreshed = { ...conn, role: info.user.role };
                      setSavedConn(refreshed);
                      void saveServerConnection?.(refreshed);
                    }
                  } else if (info.ok && info.serverMode) {
                    setRemoteVerifiedRole(null);
                  }
                })
                .catch(() => undefined);
            }
          } else {
            setRemoteVerifiedRole(null);
          }
          setLastSync(syncTime);
          setSyncStatus(status);
        })
        .catch(() => undefined);
    }
    return () => {
      mounted = false;
    };
  }, [serverMode, currentUser?.role]);

  const currentSpace = data.spaces.find(item => item.id === spaceId) ?? data.spaces[0] ?? { id: spaceId, name: '当前 Space' };
  const currentFolder = data.folders.find(item => item.id === folderId);
  const currentFolderName = currentFolder ? currentFolder.name : '未分类';
  const effectiveGroupId = groupId ?? (initialDisplayScope && initialDisplayScope.kind === 'group' ? initialDisplayScope.groupId : undefined);
  const currentGroup = effectiveGroupId ? data.groups.find(item => item.id === effectiveGroupId) : undefined;

  const currentEngine = data.preferences.searchEngine ?? 'google';
  const globalDisplay = resolveGlobalDisplay(data);
  const canUseServerHistory = serverMode || Boolean(savedConn);

  const installedVersion =
    (typeof getInstalledExtensionVersion === 'function' ? getInstalledExtensionVersion() : null)
    || (typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : null);
  const buildDate = typeof __BUILD_DATE__ === 'string' && __BUILD_DATE__ ? __BUILD_DATE__ : null;
  const buildMetaText = buildDate
    ? (installedVersion ? `v${installedVersion} · 版本日期: ${buildDate}` : `版本日期: ${buildDate}`)
    : (installedVersion ? `v${installedVersion}` : null);

  async function ensurePermissionForUrl(rawUrl: string): Promise<string> {
    const normalized = normalizeServerUrl(rawUrl);
    const hasPerm = await hasServerPermission(normalized);
    if (!hasPerm) {
      const granted = await requestServerPermission(normalized);
      if (!granted) {
        throw new Error('未授予访问该服务端地址的网络权限。');
      }
    }
    return normalized;
  }

  async function handleTestServerConnection() {
    setConnFeedback(null);
    if (!connUrl.trim()) {
      setConnFeedback({ ok: false, message: '请先填写服务端地址，例如 https://nav.example.com 或 http://192.168.1.10:3002' });
      return;
    }
    setBusy(true);
    try {
      const baseUrl = await ensurePermissionForUrl(connUrl);
      const info = await fetchServerSession(baseUrl, savedConn?.token);
      if (!info.serverMode) {
        setConnFeedback({ ok: false, message: '目标地址不是有效的 SpaceNav 服务端，请检查端口与路径。' });
      } else if (!info.initialized) {
        setConnFeedback({ ok: true, message: '连接成功！服务端尚未初始化管理员账号，请先在网页端访问该地址创建管理员。' });
      } else if (info.authenticated && info.user) {
        setConnFeedback({ ok: true, message: `连接成功！当前凭证有效（用户：${info.user.username}）。` });
      } else {
        setConnFeedback({ ok: true, message: '服务端在线可达！输入用户名与密码后点击「登录并连接」。' });
      }
    } catch (err: unknown) {
      setConnFeedback({ ok: false, message: err instanceof Error ? err.message : '连接服务端失败' });
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectServer() {
    setConnFeedback(null);
    if (!connUrl.trim() || !connUsername.trim() || !connPassword) {
      setConnFeedback({ ok: false, message: '请填写服务端地址、用户名和密码。' });
      return;
    }
    setBusy(true);
    try {
      const baseUrl = await ensurePermissionForUrl(connUrl);
      const loginRes = await loginServer(connUsername.trim(), connPassword, baseUrl);
      if (!loginRes.ok || !loginRes.token || !loginRes.user) {
        setConnFeedback({ ok: false, message: loginRes.error || '登录验证失败，请检查用户名和密码。' });
        return;
      }

      const nextConn: ServerConnectionConfig = {
        serverUrl: baseUrl,
        username: loginRes.user.username,
        token: loginRes.token,
        role: loginRes.user.role,
        autoSync: connAutoSync,
      };
      await saveServerConnection(nextConn);
      setActiveRemoteConnection({ serverUrl: nextConn.serverUrl, token: nextConn.token, username: nextConn.username });
      setSavedConn(nextConn);
      setRemoteVerifiedRole(loginRes.user.role);
      setConnPassword('');

      // Perform immediate initial sync
      const syncResult = await syncWithRemoteServer(nextConn, data, { mode: 'auto', lastEtag: syncStatus?.etag });
      setLastSync(syncResult.timestamp);
      await saveLastSyncTime(syncResult.timestamp);
      const nextStatus: SyncStatusRecord = {
        lastSyncTime: syncResult.timestamp,
        status: 'success',
        message: syncResult.message,
        etag: syncResult.etag,
      };
      setSyncStatus(nextStatus);
      await saveSyncStatus(nextStatus);
      if (syncResult.mergedData) {
        onApplyData(syncResult.mergedData);
      }
      onWallpaperSync?.();
      setConnFeedback({ ok: true, message: `已连接账号「${nextConn.username}」，${syncResult.message}` });
      onNotify(`已连接服务端账号 ${nextConn.username}`);
    } catch (err: unknown) {
      setConnFeedback({ ok: false, message: err instanceof Error ? err.message : '连接或同步失败' });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleAutoSync(nextAutoSync: boolean) {
    setConnAutoSync(nextAutoSync);
    if (!savedConn) return;
    const updated: ServerConnectionConfig = { ...savedConn, autoSync: nextAutoSync };
    await saveServerConnection(updated);
    setSavedConn(updated);
    onNotify(nextAutoSync ? '已开启自动双向同步' : '已关闭自动同步');
  }

  async function handleSyncNow(mode: 'auto' | 'push' | 'pull' = 'auto') {
    if (!savedConn) return;
    setConnFeedback(null);
    setBusy(true);
    try {
      await ensurePermissionForUrl(savedConn.serverUrl);
      const syncResult = await syncWithRemoteServer(savedConn, data, { mode, lastEtag: syncStatus?.etag });
      setLastSync(syncResult.timestamp);
      await saveLastSyncTime(syncResult.timestamp);
      const nextStatus: SyncStatusRecord = {
        lastSyncTime: syncResult.timestamp,
        status: 'success',
        message: syncResult.message,
        etag: syncResult.etag,
      };
      setSyncStatus(nextStatus);
      await saveSyncStatus(nextStatus);
      if (syncResult.mergedData) {
        onApplyData(syncResult.mergedData);
      }
      if (mode !== 'pull') onWallpaperSync?.();
      setConnFeedback({ ok: true, message: syncResult.message });
      onNotify(syncResult.message);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '同步失败';
      const errStatus: SyncStatusRecord = {
        lastSyncTime: lastSync ?? Date.now(),
        status: 'error',
        message: msg,
      };
      setSyncStatus(errStatus);
      await saveSyncStatus(errStatus);
      setConnFeedback({ ok: false, message: msg });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnectServer() {
    await saveServerConnection(null);
    setActiveRemoteConnection(null);
    setSavedConn(null);
    setRemoteVerifiedRole(null);
    setServerBackupFeedback(null);
    setHistorySnapshots(null);
    setSelectedSnapshot(null);
    setPreviewRecord(null);
    setPreviewDiff(null);
    onNotify('已退出当前服务端账号');
    onClose();
    onLockSession?.();
  }

  async function handleLoadHistory() {
    if (!canUseServerHistory) {
      setHistoryError('请先登录或连接 SpaceNav 服务端。');
      return;
    }
    setHistoryError(null);
    setRestoreFeedback(null);
    setLoadingHistory(true);
    try {
      const items = await fetchServerHistorySnapshots();
      setHistorySnapshots(items);
      if (items.length === 0) {
        setHistoryError('当前用户空间暂无历史快照。');
      }
    } catch (err: unknown) {
      setHistoryError(err instanceof Error ? err.message : '获取历史快照列表失败');
    } finally {
      setLoadingHistory(false);
    }
  }

  async function handleManualCreateSnapshot() {
    if (!canUseServerHistory) {
      setHistoryError('请先登录或连接 SpaceNav 服务端。');
      return;
    }
    setHistoryError(null);
    setRestoreFeedback(null);
    setBusy(true);
    try {
      const res = await createServerHistorySnapshot();
      onNotify('已在服务器端创建不可变历史快照备份！');
      setRestoreFeedback({ ok: true, message: `服务端快照创建成功：${res.snapshotId}` });
      await handleLoadHistory();
    } catch (err: unknown) {
      setHistoryError(err instanceof Error ? err.message : '创建服务端快照失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectSnapshot(item: HistoryItemSummary) {
    setSelectedSnapshot(item);
    setLoadingPreview(true);
    setPreviewError(null);
    setPreviewRecord(null);
    setPreviewDiff(null);
    setRestoreFeedback(null);

    try {
      const record = await fetchServerSnapshotRecord(item.filename);
      const diff = computeSnapshotDiff(data, record.data);
      setPreviewRecord(record);
      setPreviewDiff(diff);
    } catch (err: unknown) {
      setPreviewError(err instanceof Error ? err.message : '读取并校验快照失败');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleConfirmRestore() {
    if (!previewRecord || !selectedSnapshot) return;
    setRestoring(true);
    setPreviewError(null);
    try {
      const result = await restoreServerSnapshotRecord(selectedSnapshot.filename);
      onApplyData(migrateData(result.restoredData));
      const successMsg = `快照恢复成功！${result.backupSnapshotId ? ` (恢复前数据已自动归档为: ${result.backupSnapshotId})` : ''}`;
      setRestoreFeedback({ ok: true, message: successMsg });
      onNotify('历史快照恢复成功！');
      setSelectedSnapshot(null);
      setPreviewRecord(null);
      setPreviewDiff(null);
      await handleLoadHistory();
    } catch (err: unknown) {
      setPreviewError(err instanceof Error ? err.message : '恢复快照失败');
    } finally {
      setRestoring(false);
    }
  }

  async function handleSaveServerPassword() {
    setPwdFeedback(null);
    setPwdBusy(true);
    try {
      const res = await changeServerPassword(currentPwd, newPwd);
      if (!res.ok) {
        setPwdFeedback({ ok: false, message: res.error || '密码更新失败。' });
      } else {
        setCurrentPwd('');
        setNewPwd('');
        setPwdFeedback({ ok: true, message: res.message || '密码已更新。' });
        onNotify(res.message || '密码已更新');
      }
    } catch (err: unknown) {
      setPwdFeedback({ ok: false, message: err instanceof Error ? err.message : '操作失败' });
    } finally {
      setPwdBusy(false);
    }
  }

  async function handleCreateUser() {
    if (!newUserName.trim() || !newUserPwd.trim()) return;
    setUserMgmtFeedback(null);
    setUserMgmtBusy(true);
    try {
      const res = await createServerUser(newUserName.trim(), newUserPwd, newUserRole);
      setAdminUsers(res.users);
      setNewUserName('');
      setNewUserPwd('');
      setUserMgmtFeedback({ ok: true, message: `已新增用户「${res.user.username}」` });
      onNotify(`已新增用户 ${res.user.username}`);
    } catch (err: unknown) {
      setUserMgmtFeedback({ ok: false, message: err instanceof Error ? err.message : '新增用户失败' });
    } finally {
      setUserMgmtBusy(false);
    }
  }

  async function handleToggleRegistration(next: boolean) {
    setUserMgmtFeedback(null);
    setUserMgmtBusy(true);
    try {
      const res = await updateServerAuthSettings({ allowRegistration: next });
      setAllowRegistration(res.allowRegistration);
      onNotify(res.allowRegistration ? '已允许登录页自助注册' : '已关闭自助注册，仅管理员可创建账号');
    } catch (err: unknown) {
      setUserMgmtFeedback({ ok: false, message: err instanceof Error ? err.message : '更新设置失败' });
    } finally {
      setUserMgmtBusy(false);
    }
  }

  async function handleDeleteUser(user: PublicUser) {
    if (!window.confirm(`确定要删除用户「${user.username}」及其全部书签与壁纸数据吗？此操作不可恢复。`)) return;
    setUserMgmtFeedback(null);
    setUserMgmtBusy(true);
    try {
      const users = await deleteServerUserAccount(user.id);
      setAdminUsers(users);
      setUserMgmtFeedback({ ok: true, message: `已删除用户「${user.username}」` });
      onNotify(`已删除用户 ${user.username}`);
    } catch (err: unknown) {
      setUserMgmtFeedback({ ok: false, message: err instanceof Error ? err.message : '删除用户失败' });
    } finally {
      setUserMgmtBusy(false);
    }
  }

  async function handleLogoutAccount() {
    await logoutServer();
    onClose();
    onLockSession?.();
  }

  const canExportServerBackup = (serverMode && currentUser?.role === 'admin')
    || (!serverMode && Boolean(savedConn?.token) && remoteVerifiedRole === 'admin');

  function triggerBlobDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadServerBackup() {
    setServerBackupFeedback(null);
    setServerBackupBusy(true);
    try {
      const overrideConn = !serverMode && savedConn
        ? { serverUrl: normalizeServerUrl(savedConn.serverUrl), token: savedConn.token }
        : undefined;
      const { filename, blob } = await downloadServerBackupArchive(overrideConn);
      triggerBlobDownload(blob, filename);
      setServerBackupFeedback({ ok: true, message: `已下载服务端完整备份：${filename}` });
      onNotify(`已导出服务端完整备份：${filename}`);
    } catch (err: unknown) {
      setServerBackupFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '导出服务端备份失败',
      });
    } finally {
      setServerBackupBusy(false);
    }
  }

  async function handleCheckExtensionUpdate() {
    if (!savedConn) return;
    setExtCheckFeedback(null);
    setExtCheckBusy(true);
    try {
      await ensurePermissionForUrl(savedConn.serverUrl);
      const state = await checkForExtensionUpdate({
        serverUrl: savedConn.serverUrl,
        token: savedConn.token,
        force: true,
      });
      setExtUpdateState(state);
      onExtensionUpdateChecked?.(state);
      if (!state.available || !state.latestVersion) {
        setExtCheckFeedback({ ok: false, message: '服务端尚未提供扩展安装包，请确认服务端已构建 dist/。' });
      } else if (state.hasUpdate) {
        setExtCheckFeedback({
          ok: true,
          message: `发现新版本 v${state.latestVersion}（当前 v${state.currentVersion ?? '未知'}），可点击下方按钮直接下载。`,
        });
      } else {
        setExtCheckFeedback({
          ok: true,
          message: `当前已是最新版本（v${state.currentVersion ?? state.latestVersion}）。`,
        });
      }
    } catch (err: unknown) {
      setExtCheckFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '检查插件更新失败',
      });
    } finally {
      setExtCheckBusy(false);
    }
  }

  async function handleDownloadExtensionZip() {
    setExtDownloadFeedback(null);
    setExtDownloadBusy(true);
    try {
      let overrideConn: { serverUrl: string; token: string } | undefined;
      if (!serverMode && savedConn) {
        await ensurePermissionForUrl(savedConn.serverUrl);
        overrideConn = { serverUrl: normalizeServerUrl(savedConn.serverUrl), token: savedConn.token };
      }
      const { filename, blob } = await downloadExtensionPackage(overrideConn);
      triggerBlobDownload(blob, filename);
      setExtDownloadFeedback({
        ok: true,
        message: serverMode
          ? `已下载扩展安装包：${filename}`
          : `已下载 ${filename}，解压原位覆盖旧目录后在 chrome://extensions 点击「重新加载」即可升级。`,
      });
      onNotify(`已下载浏览器扩展压缩包：${filename}`);
    } catch (err: unknown) {
      setExtDownloadFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '下载扩展压缩包失败',
      });
    } finally {
      setExtDownloadBusy(false);
    }
  }

  function handleExportJson() {
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json; charset=utf-8' });
    const dateStr = new Date().toISOString().slice(0, 10);
    triggerBlobDownload(blob, `spacenav-backup-${dateStr}.json`);
    onNotify('已导出全量 JSON 备份文件');
  }

  async function handleImportJsonFile(file: File) {
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      const payload = raw && typeof raw === 'object' && raw.data && raw.metadata ? raw.data : raw;
      const imported = migrateData(payload);
      if (serverMode && typeof pushServerNavigation === 'function') {
        const saved = await pushServerNavigation(imported, { mode: 'replace' });
        onApplyData(migrateData(saved.data));
      } else {
        onApplyData(imported);
      }
      onNotify(`成功导入 ${imported.bookmarks.length} 个书签与 ${imported.spaces.length} 个空间！`);
    } catch (err: unknown) {
      setConnFeedback({
        ok: false,
        message: `导入 JSON 失败：${err instanceof Error ? err.message : '文件格式无效'}`,
      });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      onCancel={onClose}
      onKeyDown={e => {
        if (e.key === 'Escape') onClose();
      }}
      aria-labelledby="settings-dialog-title"
    >
      <div className="settings-dialog-header">
        <h2 id="settings-dialog-title" className="settings-dialog-title">
          <Icon name="settings" size={20} />
          <span>设置</span>
          <span className="settings-title-badge">{TABS.find(t => t.id === activeTab)?.label}</span>
        </h2>
        <div className="settings-dialog-header-right">
          {buildMetaText && (
            <span className="settings-build-meta" title={buildMetaText}>
              {buildMetaText}
            </span>
          )}
          <button
            type="button"
            className="settings-dialog-close"
            aria-label="关闭设置"
            title="关闭设置 (Esc)"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>

      <div className="settings-dialog-body">
        <nav className="settings-sidebar-nav" aria-label="设置分类">
          {TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`settings-nav-tab ${activeTab === tab.id ? 'active' : ''}`}
              aria-selected={activeTab === tab.id}
              role="tab"
              onClick={() => setActiveTab(tab.id)}
            >
              <span className="settings-nav-icon">
                <Icon name={tab.icon} size={16} />
              </span>
              <span>{tab.label}</span>
            </button>
          ))}
        </nav>

        <div className="settings-content-area" role="tabpanel" aria-label={TABS.find(t => t.id === activeTab)?.label}>
          {/* TAB 1: 通用 */}
          {activeTab === 'general' && (
            <div className="settings-tab-panel">
              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">外观配色</h3>
                  <p className="settings-section-desc">选择界面配色方案</p>
                </div>
                <div className="settings-mode-grid" role="radiogroup" aria-label="外观配色">
                  {([
                    { id: 'ocean-glass', label: '炭黑森林', swatch: 'forest' },
                    { id: 'graphite-glass', label: '暖炭琥珀', swatch: 'amber' },
                    { id: 'deep-indigo', label: '深海石板', swatch: 'slate' },
                    { id: 'warm-gray', label: '宣纸暖白', swatch: 'light' },
                  ] as const).map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={theme === opt.id}
                      className={`mode-option-card ${theme === opt.id ? 'active' : ''}`}
                      onClick={() => onThemeChange(opt.id)}
                    >
                      <span className={`mode-swatch mode-swatch-${opt.swatch}`} aria-hidden="true" />
                      <span className="mode-option-name">{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {wallpaper && (
                <div className="settings-section">
                  <div className="settings-section-header">
                    <h3 className="settings-section-title">背景图片</h3>
                    <p className="settings-section-desc">上传自定义壁纸，调节位置、亮度、虚化与遮罩</p>
                  </div>
                  <WallpaperControls
                    settings={wallpaper.settings}
                    status={wallpaper.status}
                    onUpload={wallpaper.upload}
                    onChange={wallpaper.change}
                    onCommit={wallpaper.flushDisplay}
                  />
                </div>
              )}

              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">默认搜索引擎</h3>
                  <p className="settings-section-desc">输入关键字直接回车或按 Alt+Enter 时使用（仅保存在本机）</p>
                </div>
                <div className="search-engine-grid" role="radiogroup" aria-label="默认搜索引擎">
                  {(['google', 'bing'] as const).map(engId => (
                    <button
                      key={engId}
                      type="button"
                      role="radio"
                      aria-checked={currentEngine === engId}
                      className={`search-engine-card ${currentEngine === engId ? 'active' : ''}`}
                      onClick={() => onSearchEngineChange(engId)}
                      title={`设为默认搜索引擎：${SEARCH_ENGINES[engId].name}`}
                    >
                      <span className="search-engine-badge" data-engine={engId}>
                        {engId === 'google' ? 'G' : 'b'}
                      </span>
                      <span className="search-engine-name">{SEARCH_ENGINES[engId].name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">书签打开方式</h3>
                  <p className="settings-section-desc">设置点击书签卡片或搜索结果时的默认打开方式（仅保存在本机）</p>
                </div>
                <div className="search-engine-grid" role="radiogroup" aria-label="书签打开方式">
                  {[
                    { value: false, label: '当前标签页', badge: '本页' },
                    { value: true, label: '新标签页', badge: '新页' },
                  ].map(option => (
                    <button
                      key={String(option.value)}
                      type="button"
                      role="radio"
                      aria-checked={openInNewTab === option.value}
                      className={`search-engine-card ${openInNewTab === option.value ? 'active' : ''}`}
                      onClick={() => onOpenInNewTabChange?.(option.value)}
                    >
                      <span className="search-engine-badge">{option.badge}</span>
                      <span className="search-engine-name">{option.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">快捷键与搜索</h3>
                </div>
                <div className="search-info-card">
                  <div className="search-info-item"><span><kbd>/</kbd> 或 <kbd>Ctrl+K</kbd> 聚焦搜索框，<kbd>Esc</kbd> 清空或关闭</span></div>
                  <div className="search-info-item"><span>支持中文拼音及首字母搜索（如 <code>blbl</code> 匹配哔哩哔哩）</span></div>
                  <div className="search-info-item"><span>输入域名或 URL 直接按 <kbd>↵</kbd> 访问，<kbd>Alt+↵</kbd> 直接联网搜索</span></div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: 书签显示 */}
          {activeTab === 'display' && (
            <div className="settings-tab-panel">
              <div className="settings-section-header">
                <h3 className="settings-section-title">书签展示设置</h3>
                <p className="settings-section-desc">
                  遵循 <code>全局 → Space → 文件夹{FEATURES.groups ? ' → 分组' : ''}</code> 逐级继承与覆盖
                </p>
              </div>

              <div className="display-scope-nav" role="tablist" aria-label="设置作用范围">
                <button
                  type="button"
                  className={`display-scope-btn ${displayScopeKind === 'global' ? 'active' : ''}`}
                  role="tab"
                  aria-selected={displayScopeKind === 'global'}
                  onClick={() => setDisplayScopeKind('global')}
                >
                  <Icon name="work" size={13} /> 全局默认
                </button>
                <button
                  type="button"
                  className={`display-scope-btn ${displayScopeKind === 'space' ? 'active' : ''}`}
                  role="tab"
                  aria-selected={displayScopeKind === 'space'}
                  onClick={() => setDisplayScopeKind('space')}
                >
                  Space · {currentSpace.name}
                </button>
                <button
                  type="button"
                  className={`display-scope-btn ${displayScopeKind === 'folder' ? 'active' : ''}`}
                  role="tab"
                  aria-selected={displayScopeKind === 'folder'}
                  onClick={() => setDisplayScopeKind('folder')}
                >
                  <Icon name="folder" size={13} /> 文件夹 · {currentFolderName}
                </button>
                {FEATURES.groups && currentGroup && (
                  <button
                    type="button"
                    className={`display-scope-btn ${displayScopeKind === 'group' ? 'active' : ''}`}
                    role="tab"
                    aria-selected={displayScopeKind === 'group'}
                    onClick={() => setDisplayScopeKind('group')}
                  >
                    分组 · {currentGroup.name}
                  </button>
                )}
              </div>

              <div className="display-scope-info-banner">
                <span className="display-scope-info-text">
                  当前设置范围：
                  <strong>
                    {displayScopeKind === 'global'
                      ? '全局默认'
                      : displayScopeKind === 'space'
                      ? `Space · ${currentSpace.name}`
                      : displayScopeKind === 'folder'
                      ? `文件夹 · ${currentFolderName}`
                      : `分组 · ${currentGroup?.name}`}
                  </strong>
                </span>
                <span className="display-scope-inherit-hint">
                  {displayScopeKind === 'global'
                    ? '所有视图的基础默认值'
                    : displayScopeKind === 'space'
                    ? '未覆盖项继承自「全局默认」'
                    : displayScopeKind === 'folder'
                    ? `未覆盖项继承自「Space · ${currentSpace.name}」`
                    : `未覆盖项继承自「文件夹 · ${currentFolderName}」`}
                </span>
              </div>

              {displayScopeKind === 'global' && (
                <DisplaySettings
                  label="全局默认"
                  overrides={globalDisplay}
                  effective={globalDisplay}
                  onChange={patch => onDisplayChange({ kind: 'global' }, patch)}
                />
              )}

              {displayScopeKind === 'space' && (
                <DisplaySettings
                  label={`Space · ${currentSpace.name}`}
                  overrides={getDisplayOverrides(currentSpace)}
                  effective={resolveSpaceDisplay(data, spaceId)}
                  inherited={globalDisplay}
                  inheritLabel="全局"
                  onChange={patch => onDisplayChange({ kind: 'space', spaceId }, patch)}
                />
              )}

              {displayScopeKind === 'folder' && (
                <DisplaySettings
                  label={`文件夹 · ${currentFolderName}`}
                  overrides={getDisplayOverrides(data.preferences.folderViews[folderKey(spaceId, folderId)])}
                  effective={resolveDisplay(data, spaceId, folderId)}
                  inherited={resolveSpaceDisplay(data, spaceId)}
                  inheritLabel="Space"
                  onChange={patch => onDisplayChange({ kind: 'folder', spaceId, folderId }, patch)}
                />
              )}

              {FEATURES.groups && displayScopeKind === 'group' && currentGroup && (
                <DisplaySettings
                  label={`分组 · ${currentGroup.name}`}
                  overrides={getDisplayOverrides(currentGroup)}
                  effective={resolveDisplay(data, spaceId, folderId, currentGroup.id)}
                  inherited={resolveDisplay(data, spaceId, folderId)}
                  inheritLabel="文件夹"
                  onChange={patch => onDisplayChange({ kind: 'group', spaceId, folderId, groupId: currentGroup.id }, patch)}
                />
              )}
            </div>
          )}

          {/* TAB 3: 同步与账号 */}
          {activeTab === 'sync' && (
            <div className="settings-tab-panel">
              {serverMode ? (
                <>
                  <div className="settings-section" style={{ marginBottom: '20px' }}>
                    <div className="settings-section-header">
                      <h3 className="settings-section-title">
                        <Icon name="lock" size={16} /> 当前账号与直连服务端
                      </h3>
                      <p className="settings-section-desc">
                        当前登录用户：<strong>{currentUser?.username ?? '未知用户'}</strong>
                        （{currentUser?.role === 'admin' ? '管理员' : '普通用户'}）— 所有书签、分类、主题与壁纸均实时直存在服务器专属空间目录，手机/桌面登录同账号即可实时同步。
                      </p>
                    </div>

                    <div className="webdav-form" style={{ marginBottom: '12px' }}>
                      <div className="url-fields">
                        <label>
                          当前密码
                          <input
                            type="password"
                            value={currentPwd}
                            onChange={e => setCurrentPwd(e.target.value)}
                            placeholder="输入当前登录密码"
                            disabled={pwdBusy}
                          />
                        </label>
                        <label>
                          新密码 (至少 4 位)
                          <input
                            type="password"
                            value={newPwd}
                            onChange={e => setNewPwd(e.target.value)}
                            placeholder="输入新的登录密码"
                            disabled={pwdBusy}
                          />
                        </label>
                      </div>

                      {pwdFeedback && (
                        <div className={`webdav-status-badge ${pwdFeedback.ok ? 'status-ok' : 'status-err'}`} style={{ marginTop: '10px' }}>
                          {pwdFeedback.ok ? '✓ ' : '✕ '} {pwdFeedback.message}
                        </div>
                      )}

                      <div className="webdav-actions-bar" style={{ display: 'flex', gap: '10px', marginTop: '14px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="button primary"
                          onClick={handleSaveServerPassword}
                          disabled={pwdBusy || !currentPwd.trim() || newPwd.trim().length < 4}
                        >
                          {pwdBusy ? '正在保存…' : '修改当前密码'}
                        </button>
                        <button
                          type="button"
                          className="button"
                          onClick={handleLogoutAccount}
                          disabled={pwdBusy}
                        >
                          <Icon name="lock" size={15} /> 退出登录 / 切换账号
                        </button>
                      </div>
                    </div>
                  </div>

                  {currentUser && (
                    <div className="settings-section" style={{ marginBottom: '20px' }}>
                      <div className="settings-section-header">
                        <h3 className="settings-section-title">浏览器扩展安装包</h3>
                        <p className="settings-section-desc">
                          下载 Chrome / Edge 扩展压缩包，解压后在浏览器扩展管理页开启「开发者模式」并加载已解压目录，即可在新标签页连接本服务端同步使用。
                        </p>
                      </div>
                      <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="button button-primary"
                          onClick={() => void handleDownloadExtensionZip()}
                          disabled={extDownloadBusy}
                        >
                          {extDownloadBusy ? '正在打包下载…' : '下载插件安装包 (.zip)'}
                        </button>
                      </div>
                      {extDownloadFeedback && (
                        <div
                          className={`webdav-status-badge ${extDownloadFeedback.ok ? 'status-ok' : 'status-err'}`}
                          style={{ marginTop: '10px' }}
                        >
                          {extDownloadFeedback.ok ? '✓ ' : '✕ '} {extDownloadFeedback.message}
                        </div>
                      )}
                    </div>
                  )}

                  {currentUser?.role === 'admin' && (
                    <div className="settings-section" style={{ marginBottom: '20px' }}>
                      <div className="settings-section-header">
                        <h3 className="settings-section-title">多用户空间管理</h3>
                        <p className="settings-section-desc">
                          每个用户拥有完全隔离的书签、壁纸与历史快照空间。
                        </p>
                      </div>

                      <div className="webdav-form">
                        <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', cursor: 'pointer', margin: '0 0 12px' }}>
                          <input
                            type="checkbox"
                            checked={allowRegistration}
                            onChange={e => void handleToggleRegistration(e.target.checked)}
                            disabled={userMgmtBusy}
                            style={{ width: 'auto' }}
                          />
                          <span>允许在登录页自助注册新账号</span>
                        </label>

                        <div className="url-fields">
                          <label>
                            新用户名
                            <input
                              type="text"
                              value={newUserName}
                              onChange={e => setNewUserName(e.target.value)}
                              placeholder="2-32 个字符"
                              disabled={userMgmtBusy}
                            />
                          </label>
                          <label>
                            初始密码
                            <input
                              type="password"
                              value={newUserPwd}
                              onChange={e => setNewUserPwd(e.target.value)}
                              placeholder="至少 4 位"
                              disabled={userMgmtBusy}
                            />
                          </label>
                        </div>

                        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginTop: '12px', flexWrap: 'wrap' }}>
                          <select
                            value={newUserRole}
                            onChange={e => setNewUserRole(e.target.value === 'admin' ? 'admin' : 'user')}
                            disabled={userMgmtBusy}
                            style={{ padding: '7px 10px', borderRadius: '6px' }}
                          >
                            <option value="user">普通用户</option>
                            <option value="admin">管理员</option>
                          </select>
                          <button
                            type="button"
                            className="button"
                            onClick={() => void handleCreateUser()}
                            disabled={userMgmtBusy || newUserName.trim().length < 2 || newUserPwd.trim().length < 4}
                          >
                            新增用户
                          </button>
                        </div>

                        {userMgmtFeedback && (
                          <div className={`webdav-status-badge ${userMgmtFeedback.ok ? 'status-ok' : 'status-err'}`} style={{ marginTop: '10px' }}>
                            {userMgmtFeedback.ok ? '✓ ' : '✕ '} {userMgmtFeedback.message}
                          </div>
                        )}

                        {adminUsers && adminUsers.length > 0 && (
                          <div className="history-table-container" style={{ marginTop: '12px' }}>
                            <table className="history-table">
                              <thead>
                                <tr>
                                  <th>用户名</th>
                                  <th>角色</th>
                                  <th>操作</th>
                                </tr>
                              </thead>
                              <tbody>
                                {adminUsers.map(u => (
                                  <tr key={u.id}>
                                    <td>{u.username}{u.id === currentUser.id ? ' (当前)' : ''}</td>
                                    <td>{u.role === 'admin' ? '管理员' : '普通用户'}</td>
                                    <td>
                                      <button
                                        type="button"
                                        className="button button-small"
                                        disabled={u.id === currentUser.id || userMgmtBusy}
                                        onClick={() => void handleDeleteUser(u)}
                                      >
                                        删除
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="settings-section" style={{ marginBottom: '20px' }}>
                  <div className="settings-section-header">
                    <h3 className="settings-section-title">
                      <Icon name="cloud" size={16} /> 连接 SpaceNav 服务端
                    </h3>
                    <p className="settings-section-desc">
                      直连你部署的 SpaceNav 服务端，不再依赖第三方 WebDAV。插件本地依然完整缓存书签与壁纸，断网可正常离线使用，联网后自动双向合并同步。
                    </p>
                  </div>

                  <div className="webdav-form">
                    {savedConn ? (
                      <div className="display-scope-info-banner" style={{ marginBottom: '12px' }}>
                        <span className="display-scope-info-text">
                          已绑定账号：<strong>{savedConn.username}</strong> @ <code>{savedConn.serverUrl}</code>
                        </span>
                        <button
                          type="button"
                          className="button button-small"
                          onClick={() => void handleDisconnectServer()}
                          disabled={busy}
                        >
                          退出连接
                        </button>
                      </div>
                    ) : (
                      <>
                        <label>
                          服务端地址 (支持 http:// 与 https://)
                          <input
                            type="text"
                            value={connUrl}
                            onChange={e => setConnUrl(e.target.value)}
                            placeholder={`如: ${DEFAULT_SERVER_URL ?? 'https://yuhub.323789.xyz:10443/nav'}`}
                            disabled={busy}
                          />
                        </label>

                        <div className="url-fields">
                          <label>
                            用户名
                            <input
                              type="text"
                              value={connUsername}
                              onChange={e => setConnUsername(e.target.value)}
                              placeholder="服务端账号用户名"
                              disabled={busy}
                            />
                          </label>
                          <label>
                            密码
                            <input
                              type="password"
                              value={connPassword}
                              onChange={e => setConnPassword(e.target.value)}
                              placeholder="登录密码"
                              disabled={busy}
                            />
                          </label>
                        </div>
                      </>
                    )}

                    <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', cursor: 'pointer', margin: '14px 0 8px' }}>
                      <input
                        type="checkbox"
                        checked={connAutoSync}
                        onChange={e => void handleToggleAutoSync(e.target.checked)}
                        disabled={busy}
                        style={{ width: 'auto' }}
                      />
                      <span>启用自动双向同步（打开新标签页、恢复联网及修改后自动同步）</span>
                    </label>

                    <div className="sync-status-panel">
                      <div className="sync-status-header">
                        <span>上次同步时间：{lastSync ? new Date(lastSync).toLocaleString() : '尚未同步'}</span>
                        <span className={`sync-status-indicator status-${syncStatus?.status ?? 'idle'}`}>
                          {syncStatus?.status === 'syncing' ? '同步中…' : syncStatus?.status === 'success' ? '已同步' : syncStatus?.status === 'error' ? '同步失败' : '未连接'}
                        </span>
                      </div>
                      {syncStatus?.status === 'error' && (
                        <div className="sync-status-error">
                          错误详情：{syncStatus.message}
                        </div>
                      )}
                    </div>

                    {connFeedback && (
                      <div className={`webdav-status-badge ${connFeedback.ok ? 'status-ok' : 'status-err'}`}>
                        {connFeedback.ok ? '✓ ' : '✕ '} {connFeedback.message}
                      </div>
                    )}

                    <div className="webdav-actions-bar" style={{ display: 'flex', gap: '10px', marginTop: '18px', flexWrap: 'wrap' }}>
                      <button type="button" className="button" onClick={() => void handleTestServerConnection()} disabled={busy}>
                        {busy ? '请稍候…' : '测试连接'}
                      </button>
                      {!savedConn ? (
                        <button type="button" className="button primary" onClick={() => void handleConnectServer()} disabled={busy}>
                          <Icon name="sync" size={16} /> {busy ? '正在连接…' : '登录并连接服务端'}
                        </button>
                      ) : (
                        <>
                          <button type="button" className="button primary" onClick={() => void handleSyncNow('auto')} disabled={busy}>
                            <Icon name="sync" size={16} /> {busy ? '正在同步…' : '立即双向同步'}
                          </button>
                          <button
                            type="button"
                            className="button button-text-subtle"
                            onClick={() => setShowAdvanced(!showAdvanced)}
                          >
                            {showAdvanced ? '收起高级选项' : '高级覆盖选项 ▾'}
                          </button>
                        </>
                      )}
                    </div>

                    {savedConn && showAdvanced && (
                      <div className="webdav-advanced">
                        <p className="field-hint" style={{ marginBottom: '10px' }}>
                          单向强制覆盖（日常使用推荐「立即双向同步」自动合并）：
                        </p>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="button"
                            style={{ fontSize: '11px' }}
                            onClick={() => {
                              if (window.confirm('确定要将本机数据强制推送并覆盖服务端数据吗？服务端独立修改将被替换。')) {
                                void handleSyncNow('push');
                              }
                            }}
                            disabled={busy}
                          >
                            用本地覆盖服务端
                          </button>
                          <button
                            type="button"
                            className="button"
                            style={{ fontSize: '11px' }}
                            onClick={() => {
                              if (window.confirm('确定要用服务端数据强制覆盖当前本地缓存吗？本地未同步改动将丢失。')) {
                                void handleSyncNow('pull');
                              }
                            }}
                            disabled={busy}
                          >
                            从服务端拉取覆盖本地
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {!serverMode && savedConn && (
                <div className="settings-section" style={{ marginBottom: '20px' }}>
                  <div className="settings-section-header">
                    <h3 className="settings-section-title">插件版本与更新</h3>
                    <p className="settings-section-desc">
                      当前已安装：<code>v{extUpdateState?.currentVersion ?? (typeof getInstalledExtensionVersion === 'function' ? getInstalledExtensionVersion() : null) ?? '未知'}</code>
                      {extUpdateState?.latestVersion && (
                        <>
                          {' · '}服务端最新：<code>v{extUpdateState.latestVersion}</code>
                          {extUpdateState.hasUpdate ? '（有可用更新）' : '（已是最新）'}
                        </>
                      )}
                      。下载新版压缩包后原位覆盖解压目录，再在 <code>chrome://extensions</code> 点击「重新加载」即可平滑升级（切勿移除扩展）。
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="button"
                      onClick={() => void handleCheckExtensionUpdate()}
                      disabled={extCheckBusy || extDownloadBusy}
                    >
                      {extCheckBusy ? '正在检查…' : '检查更新'}
                    </button>
                    <button
                      type="button"
                      className={extUpdateState?.hasUpdate ? 'button primary' : 'button'}
                      onClick={() => void handleDownloadExtensionZip()}
                      disabled={extDownloadBusy || extCheckBusy}
                    >
                      {extDownloadBusy
                        ? '正在打包下载…'
                        : extUpdateState?.hasUpdate && extUpdateState.latestVersion
                          ? `下载新版 v${extUpdateState.latestVersion} (.zip)`
                          : '下载最新插件包 (.zip)'}
                    </button>
                  </div>
                  {extCheckFeedback && (
                    <div
                      className={`webdav-status-badge ${extCheckFeedback.ok ? 'status-ok' : 'status-err'}`}
                      style={{ marginTop: '10px' }}
                    >
                      {extCheckFeedback.ok ? '✓ ' : '✕ '} {extCheckFeedback.message}
                    </div>
                  )}
                  {extDownloadFeedback && (
                    <div
                      className={`webdav-status-badge ${extDownloadFeedback.ok ? 'status-ok' : 'status-err'}`}
                      style={{ marginTop: '10px' }}
                    >
                      {extDownloadFeedback.ok ? '✓ ' : '✕ '} {extDownloadFeedback.message}
                    </div>
                  )}
                </div>
              )}

              <div className="settings-section" style={{ marginBottom: '20px' }}>
                <div className="settings-section-header">
                  <h3 className="settings-section-title">本地 JSON 数据备份与迁移</h3>
                  <p className="settings-section-desc">
                    一键导出当前空间的全部书签与分类为 JSON 文件，或从导出的 JSON 备份恢复数据。
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  <button type="button" className="button" onClick={handleExportJson}>
                    导出 JSON 备份
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => importInputRef.current?.click()}
                  >
                    导入 JSON 备份
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept="application/json,.json"
                    style={{ display: 'none' }}
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void handleImportJsonFile(file);
                    }}
                  />
                </div>
              </div>

              {canExportServerBackup && (
                <div className="settings-section" style={{ marginBottom: '20px' }}>
                  <div className="settings-section-header">
                    <h3 className="settings-section-title">服务端完整备份（管理员）</h3>
                    <p className="settings-section-desc">
                      一键将服务端全部用户账号、书签、壁纸原图与历史快照打包为 ZIP 压缩包下载，迁移服务器时可直接解压覆盖新服务端的 data 目录。
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={() => void handleDownloadServerBackup()}
                      disabled={serverBackupBusy}
                    >
                      {serverBackupBusy ? '正在打包备份…' : '导出服务端完整备份 (.zip)'}
                    </button>
                  </div>
                  {serverBackupFeedback && (
                    <div
                      className={`webdav-status-badge ${serverBackupFeedback.ok ? 'status-ok' : 'status-err'}`}
                      style={{ marginTop: '10px' }}
                    >
                      {serverBackupFeedback.ok ? '✓ ' : '✕ '} {serverBackupFeedback.message}
                    </div>
                  )}
                </div>
              )}

              {canUseServerHistory && (
                <div className="history-snapshot-section">
                  <div className="history-section-header">
                    <div>
                      <h4 className="history-title">
                        <Icon name="history" size={16} /> 服务端历史快照与安全恢复
                      </h4>
                      <p className="history-subtitle">
                        服务器会在你的专属空间自动或按需保存不可变历史快照，支持差异对比与一键回滚。
                      </p>
                    </div>
                    <div className="history-header-actions">
                      <button
                        type="button"
                        className="button"
                        onClick={handleLoadHistory}
                        disabled={loadingHistory || busy || restoring}
                      >
                        {loadingHistory ? '正在查询…' : '查看历史快照'}
                      </button>
                      <button
                        type="button"
                        className="button"
                        onClick={handleManualCreateSnapshot}
                        disabled={busy || restoring}
                      >
                        立即创建快照
                      </button>
                    </div>
                  </div>

                  {restoreFeedback && (
                    <div className={`webdav-status-badge ${restoreFeedback.ok ? 'status-ok' : 'status-err'}`}>
                      {restoreFeedback.ok ? '✓ ' : '✕ '} {restoreFeedback.message}
                    </div>
                  )}

                  {historyError && (
                    <div className="history-error-hint">
                      {historyError}
                    </div>
                  )}

                  {historySnapshots && historySnapshots.length > 0 && (
                    <div className="history-table-container">
                      <table className="history-table">
                        <thead>
                          <tr>
                            <th>快照时间</th>
                            <th>标识符</th>
                            <th>文件大小</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {historySnapshots.map(item => (
                            <tr key={item.filename} className={selectedSnapshot?.filename === item.filename ? 'selected-row' : ''}>
                              <td className="history-cell-time">{item.createdAt || item.snapshotId}</td>
                              <td className="history-cell-id" title={item.filename}>{item.snapshotId}</td>
                              <td className="history-cell-size">{(item.byteSize / 1024).toFixed(1)} KB</td>
                              <td>
                                <button
                                  type="button"
                                  className="button button-small"
                                  onClick={() => handleSelectSnapshot(item)}
                                  disabled={loadingPreview || restoring}
                                >
                                  {selectedSnapshot?.filename === item.filename && loadingPreview ? '加载中…' : '查看差异与恢复'}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {selectedSnapshot && (
                    <div className="history-preview-panel">
                      <div className="preview-header">
                        <h5>快照差异与安全恢复预览</h5>
                        <button
                          type="button"
                          className="button-link-subtle"
                          onClick={() => {
                            setSelectedSnapshot(null);
                            setPreviewRecord(null);
                            setPreviewDiff(null);
                          }}
                        >
                          ✕ 关闭预览
                        </button>
                      </div>

                      {loadingPreview && <div className="preview-loading">正在读取并验证快照完整性 (SHA-256)…</div>}

                      {previewError && <div className="sync-status-error">{previewError}</div>}

                      {previewRecord && previewDiff && (
                        <div className="preview-content">
                          <div className="preview-meta-row">
                            <span className="badge badge-success">✓ SHA-256 完整性校验通过</span>
                            <span className="preview-meta-item">快照 ID: <code>{previewRecord.metadata.snapshotId}</code></span>
                            <span className="preview-meta-item">生成时间: {previewRecord.metadata.createdAt}</span>
                            {previewRecord.metadata.reason && (
                              <span className="badge badge-info">{previewRecord.metadata.reason}</span>
                            )}
                          </div>

                          <div className="diff-stats-grid">
                            <div className="diff-stat-card">
                              <div className="diff-stat-val">{previewDiff.snapshotStats.bookmarks}</div>
                              <div className="diff-stat-label">快照书签总数 (当前: {previewDiff.currentStats.bookmarks})</div>
                            </div>
                            <div className="diff-stat-card">
                              <div className="diff-stat-val text-green">+{previewDiff.diff.addedBookmarks}</div>
                              <div className="diff-stat-label">恢复后新增书签</div>
                            </div>
                            <div className="diff-stat-card">
                              <div className="diff-stat-val text-red">-{previewDiff.diff.removedBookmarks}</div>
                              <div className="diff-stat-label">将被覆盖的书签</div>
                            </div>
                            <div className="diff-stat-card">
                              <div className="diff-stat-val text-blue">{previewDiff.diff.modifiedBookmarks}</div>
                              <div className="diff-stat-label">内容变更书签</div>
                            </div>
                            <div className="diff-stat-card">
                              <div className="diff-stat-val">{previewDiff.diff.unchangedBookmarks}</div>
                              <div className="diff-stat-label">完全一致书签</div>
                            </div>
                          </div>

                          <div className="preview-entity-stats">
                            <span>Spaces: {previewDiff.snapshotStats.spaces}</span>
                            <span>Folders: {previewDiff.snapshotStats.folders}</span>
                            <span>Groups: {previewDiff.snapshotStats.groups}</span>
                            <span>Tags: {previewDiff.snapshotStats.tags}</span>
                            <span>壁纸状态: {previewDiff.wallpaper.hasAsset ? '含自定义壁纸引用' : '无自定义壁纸'}</span>
                          </div>

                          <div className="restore-confirm-box">
                            <p className="restore-warning-text">
                              ⚠️ <strong>安全提示</strong>：恢复操作将使用该快照完整替换当前用户空间的书签数据。
                              执行恢复前系统会自动为当前数据创建灾备快照。
                            </p>
                            <div className="restore-actions">
                              <button
                                type="button"
                                className="button danger-button"
                                onClick={handleConfirmRestore}
                                disabled={restoring}
                              >
                                {restoring ? '正在执行安全恢复…' : '确认完整恢复此快照'}
                              </button>
                              <button
                                type="button"
                                className="button"
                                onClick={() => {
                                  setSelectedSnapshot(null);
                                  setPreviewRecord(null);
                                  setPreviewDiff(null);
                                }}
                                disabled={restoring}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
