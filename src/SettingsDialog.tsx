import { useEffect, useRef, useState } from 'react';
import type { AppTheme, DisplayPatch, DisplayScope, NavData, SearchEngine, WallpaperSettings } from './data.js';
import { SEARCH_ENGINES, THEMES } from './data.js';
import { folderKey, getDisplayOverrides, resolveDisplay, resolveGlobalDisplay, resolveSpaceDisplay } from './model.js';
import { Icon } from './Icon.js';
import { DisplaySettings } from './DisplaySettings.js';
import { WallpaperControls } from './WallpaperControls.js';
import { PanelOpacityControls } from './PanelOpacityControls.js';
import { GlassBlurControls } from './GlassBlurControls.js';
import {
  loadLastSyncTime,
  loadSyncStatus,
  loadWebDavConfig,
  saveLastSyncTime,
  saveSyncStatus,
  saveWebDavConfig,
} from './storage.js';
import type { SyncStatusRecord, WebDavConfig } from './storage.js';
import {
  hasWebDavPermission,
  requestWebDavPermission,
  resolveWebDavUrls,
  syncWebDav,
  testWebDav,
  extractSyncPayload,
} from './webdav.js';
import {
  listHistorySnapshots,
  fetchHistorySnapshot,
  computeSnapshotDiff,
  executeRestoreSnapshot,
  uploadSnapshotToWebDav,
  type HistoryItemSummary,
  type HistorySnapshotRecord,
  type SnapshotDiffPreview,
} from './historySnapshot.js';
import './SettingsDialog.css';

export type SettingsTab = 'appearance' | 'display' | 'search' | 'sync';

export interface SettingsDialogProps {
  initialTab?: SettingsTab;
  initialDisplayScope?: DisplayScope;
  data: NavData;
  spaceId: string;
  folderId: string | null;
  groupId?: string | null;
  theme: AppTheme;
  wallpaper: {
    settings: WallpaperSettings;
    status: string;
    upload: (file: File) => Promise<void>;
    change: (patch: Partial<Omit<WallpaperSettings, 'updatedAt'>>) => void;
    flushDisplay: () => void;
  };
  panelOpacity?: number;
  panelOpacityRevision?: number;
  glassBlur?: number;
  glassBlurRevision?: number;
  ready: boolean;
  onThemeChange: (theme: AppTheme) => void;
  onCommitPanelOpacity: (value: number | undefined) => void;
  onCommitGlassBlur: (value: number | undefined) => void;
  onSearchEngineChange: (engine: SearchEngine) => void;
  onDisplayChange: (scope: DisplayScope, patch: DisplayPatch) => void;
  onApplyData: (newData: NavData) => void;
  onWallpaperSync?: (config: WebDavConfig, snapshot?: WallpaperSettings, forcePublish?: boolean) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const TABS: { id: SettingsTab; label: string; icon: string; description: string }[] = [
  { id: 'appearance', label: '外观', icon: 'settings', description: '主题、壁纸与面板材质' },
  { id: 'display', label: '书签显示', icon: 'grid', description: '视图模式、列数与密度继承' },
  { id: 'search', label: '搜索', icon: 'search', description: '默认引擎与快捷操作' },
  { id: 'sync', label: '数据与同步', icon: 'cloud', description: 'WebDAV 云端双向备份' },
];

export function SettingsDialog({
  initialTab = 'appearance',
  initialDisplayScope,
  data,
  spaceId,
  folderId,
  groupId,
  theme,
  wallpaper,
  panelOpacity,
  panelOpacityRevision,
  glassBlur,
  glassBlurRevision,
  ready,
  onThemeChange,
  onCommitPanelOpacity,
  onCommitGlassBlur,
  onSearchEngineChange,
  onDisplayChange,
  onApplyData,
  onWallpaperSync,
  onNotify,
  onClose,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  // Display scope tab inside 'display' category
  const [displayScopeKind, setDisplayScopeKind] = useState<'global' | 'space' | 'folder' | 'group'>(() => {
    if (initialDisplayScope) return initialDisplayScope.kind;
    return 'folder';
  });

  // WebDAV state
  const [serverUrl, setServerUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [autoSync, setAutoSync] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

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
    Promise.all([loadWebDavConfig(), loadLastSyncTime(), loadSyncStatus()]).then(([config, syncTime, status]) => {
      if (!mounted) return;
      if (config) {
        setServerUrl(config.serverUrl);
        setUsername(config.username);
        setPassword(config.password);
        setAutoSync(config.autoSync);
      }
      setLastSync(syncTime);
      setSyncStatus(status);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const currentSpace = data.spaces.find(item => item.id === spaceId) ?? data.spaces[0] ?? { id: spaceId, name: '当前 Space' };
  const currentFolder = data.folders.find(item => item.id === folderId);
  const currentFolderName = currentFolder ? currentFolder.name : '未分类';
  const effectiveGroupId = groupId ?? (initialDisplayScope && initialDisplayScope.kind === 'group' ? initialDisplayScope.groupId : undefined);
  const currentGroup = effectiveGroupId ? data.groups.find(item => item.id === effectiveGroupId) : undefined;

  const currentEngine = data.preferences.searchEngine ?? 'google';
  const globalDisplay = resolveGlobalDisplay(data);

  // WebDAV helpers
  function getFormConfig(): WebDavConfig {
    return {
      serverUrl: serverUrl.trim(),
      username: username.trim(),
      password,
      autoSync,
    };
  }

  async function handleSaveConfig() {
    const config = getFormConfig();
    if (!config.serverUrl) {
      await saveWebDavConfig(null);
      setTestResult({ ok: true, message: '已清除 WebDAV 配置。' });
      return;
    }
    try {
      resolveWebDavUrls(config);
      await saveWebDavConfig(config);
      setTestResult({ ok: true, message: 'WebDAV 配置已保存到本机。' });
    } catch (err: unknown) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleTest() {
    setTestResult(null);
    const config = getFormConfig();
    if (!config.serverUrl || !config.username) {
      setTestResult({ ok: false, message: '请填写服务器 URL 和用户名。' });
      return;
    }

    setBusy(true);
    try {
      resolveWebDavUrls(config);
      const hasPerm = await hasWebDavPermission(config.serverUrl);
      if (!hasPerm) {
        const granted = await requestWebDavPermission(config.serverUrl);
        if (!granted) {
          setTestResult({ ok: false, message: '已取消网络访问权限，无法连接到该 WebDAV 服务器。' });
          setBusy(false);
          return;
        }
      }

      const res = await testWebDav(config);
      setTestResult({ ok: res.ok, message: res.message });
      if (res.ok) await saveWebDavConfig(config);
    } catch (err: unknown) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : '连接发生错误' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSync(mode: 'auto' | 'push' | 'pull' = 'auto') {
    setTestResult(null);
    const config = getFormConfig();
    if (!config.serverUrl || !config.username) {
      setTestResult({ ok: false, message: '请先填写服务器 URL、用户名和密码。' });
      return;
    }

    setBusy(true);
    try {
      const hasPerm = await hasWebDavPermission(config.serverUrl);
      if (!hasPerm) {
        const granted = await requestWebDavPermission(config.serverUrl);
        if (!granted) {
          setTestResult({ ok: false, message: '未获取网络访问权限，无法同步。' });
          setBusy(false);
          return;
        }
      }

      await saveWebDavConfig(config);
      if (mode !== 'pull') onWallpaperSync?.(config);
      const result = await syncWebDav(config, data, {
        mode,
        lastSyncTime: lastSync ?? undefined,
        lastEtag: syncStatus?.etag,
      });

      setLastSync(result.timestamp);
      await saveLastSyncTime(result.timestamp);

      const statusRecord: SyncStatusRecord = {
        lastSyncTime: result.timestamp,
        status: 'success',
        message: result.message,
        etag: result.etag,
      };
      setSyncStatus(statusRecord);
      await saveSyncStatus(statusRecord);

      if (result.mergedData) {
        onApplyData(result.mergedData);
        if (result.mergedData.preferences.wallpaper?.asset) {
          onWallpaperSync?.(config, result.mergedData.preferences.wallpaper, false);
        }
      }

      setTestResult({ ok: true, message: result.message });
      onNotify(result.message);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '同步失败，请检查网络或配置。';
      const statusRecord: SyncStatusRecord = {
        lastSyncTime: lastSync ?? Date.now(),
        status: 'error',
        message: msg,
      };
      setSyncStatus(statusRecord);
      await saveSyncStatus(statusRecord);
      setTestResult({ ok: false, message: msg });
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadHistory() {
    setHistoryError(null);
    setRestoreFeedback(null);
    const config = getFormConfig();
    if (!config.serverUrl || !config.username) {
      setHistoryError('请先填写并保存 WebDAV 地址与账号信息。');
      return;
    }

    setLoadingHistory(true);
    try {
      resolveWebDavUrls(config);
      const items = await listHistorySnapshots(config);
      setHistorySnapshots(items);
      if (items.length === 0) {
        setHistoryError('未在 WebDAV 的 history/ 目录下检测到历史快照。');
      }
    } catch (err: unknown) {
      setHistoryError(err instanceof Error ? err.message : '获取历史快照列表失败');
    } finally {
      setLoadingHistory(false);
    }
  }

  async function handleManualCreateSnapshot() {
    setHistoryError(null);
    setRestoreFeedback(null);
    const config = getFormConfig();
    if (!config.serverUrl || !config.username) {
      setHistoryError('请先填写并保存 WebDAV 地址与账号信息。');
      return;
    }

    setBusy(true);
    try {
      const payload = extractSyncPayload(data, Date.now());
      const res = await uploadSnapshotToWebDav(config, payload, 'manual');
      onNotify('已成功创建不可变历史快照备份！');
      setRestoreFeedback({ ok: true, message: `手动快照创建成功：${res.snapshotId}` });
      await handleLoadHistory();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '创建快照失败';
      setHistoryError(msg);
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

    const config = getFormConfig();
    try {
      const record = await fetchHistorySnapshot(config, item.filename);
      const diff = computeSnapshotDiff(data, record.data);
      setPreviewRecord(record);
      setPreviewDiff(diff);
    } catch (err: unknown) {
      setPreviewError(err instanceof Error ? err.message : '下载并校验快照失败');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleConfirmRestore() {
    if (!previewRecord) return;
    const config = getFormConfig();
    setRestoring(true);
    setPreviewError(null);
    try {
      const result = await executeRestoreSnapshot(config, data, previewRecord, async (nextData) => {
        onApplyData(nextData);
      });
      const successMsg = `快照恢复成功！已重新确立本地与云端基线。${result.backupSnapshotId ? ` (原数据已灾备归档为: ${result.backupSnapshotId})` : ''}`;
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

      <div className="settings-dialog-body">
        {/* Left Category Navigation */}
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

        {/* Right Content Area */}
        <div className="settings-content-area" role="tabpanel" aria-label={TABS.find(t => t.id === activeTab)?.label}>
          {/* TAB 1: 外观 */}
          {activeTab === 'appearance' && (
            <div className="settings-tab-panel">
              {/* Group 1: 主题 */}
              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">主题选择</h3>
                  <p className="settings-section-desc">选择全局界面预设色彩搭配与材质基调</p>
                </div>
                <div className="settings-theme-grid" role="radiogroup" aria-label="主题选择">
                  {THEMES.map(t => (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={theme === t.id}
                      className={`theme-option-card ${theme === t.id ? 'active' : ''}`}
                      onClick={() => onThemeChange(t.id)}
                      title={t.name}
                    >
                      <div className="theme-preview-palette" style={{ background: t.previewBg }}>
                        <span className="palette-dot" style={{ background: t.primaryColor }} />
                        <span className="palette-dot" style={{ background: t.accentColor }} />
                      </div>
                      <span className="theme-name">{t.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Group 2: 背景图片 */}
              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">背景图片</h3>
                  <p className="settings-section-desc">上传自定义壁纸，并独立调节背景平移、亮度、壁纸虚化与遮罩</p>
                </div>
                <WallpaperControls
                  settings={wallpaper.settings}
                  status={wallpaper.status}
                  onUpload={wallpaper.upload}
                  onChange={wallpaper.change}
                  onCommit={wallpaper.flushDisplay}
                />
              </div>

              {/* Group 3: 面板材质 */}
              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">面板材质</h3>
                  <p className="settings-section-desc">调节中央工作区透明度与玻璃磨砂，与底层壁纸模糊完全解耦</p>
                </div>
                <div className="settings-material-group">
                  <PanelOpacityControls
                    value={panelOpacity}
                    revision={panelOpacityRevision}
                    theme={theme}
                    hasWallpaper={wallpaper.settings.enabled && !!wallpaper.settings.asset}
                    ready={ready}
                    onCommit={onCommitPanelOpacity}
                  />
                  <GlassBlurControls
                    value={glassBlur}
                    revision={glassBlurRevision}
                    ready={ready}
                    onCommit={onCommitGlassBlur}
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: 书签显示 */}
          {activeTab === 'display' && (
            <div className="settings-tab-panel">
              <div className="settings-section-header">
                <h3 className="settings-section-title">书签展示设置与继承</h3>
                <p className="settings-section-desc">
                  展示配置遵循 <code>全局 → Space → 文件夹 → 分组</code> 逐级继承与覆盖机制
                </p>
              </div>

              {/* Scope Switcher */}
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
                {currentGroup && (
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

              {/* Context Scope Info Banner */}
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

              {/* Scope Display Form */}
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

              {displayScopeKind === 'group' && currentGroup && (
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

          {/* TAB 3: 搜索 */}
          {activeTab === 'search' && (
            <div className="settings-tab-panel">
              <div className="settings-section">
                <div className="settings-section-header">
                  <h3 className="settings-section-title">默认搜索引擎</h3>
                  <p className="settings-section-desc">输入关键字直接回车或按快捷键时使用的默认搜索服务（本机专属设置）</p>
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
                  <h3 className="settings-section-title">快捷操作与能力说明</h3>
                  <p className="settings-section-desc">SpaceNav 提供的内建高效搜索操作体系</p>
                </div>
                <div className="search-info-card">
                  <div className="search-info-item">
                    <span>⚡ <strong>快捷聚焦搜索</strong>：在主页面任何位置按下 <kbd>/</kbd> 键，即可快速聚焦并激活顶部搜索框。</span>
                  </div>
                  <div className="search-info-item">
                    <span>🌐 <strong>网址直达</strong>：直接输入完整网址（如 <code>github.com</code>），按 <kbd>↵ Enter</kbd> 可快速访问。</span>
                  </div>
                  <div className="search-info-item">
                    <span>🔍 <strong>引擎检索</strong>：输入搜索词后按 <kbd>↵ Enter</kbd> 或 <kbd>Alt+↵</kbd>，直接在默认搜索引擎中打开查询。</span>
                  </div>
                  <div className="search-info-item">
                    <span>🔤 <strong>拼音联想</strong>：自动支持中文书签名称的全拼与首字母联想（如 <code>blbl</code> 检索哔哩哔哩），索引持久化缓存于本机，无需任何手动维护。</span>
                  </div>
                  <div className="search-info-item">
                    <span>💻 <strong>多设备隔离</strong>：搜索引擎偏好仅保存在当前设备，不会跟随 WebDAV 覆盖其他设备的浏览习惯。</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: 数据与同步 */}
          {activeTab === 'sync' && (
            <div className="settings-tab-panel">
              <div className="settings-section-header">
                <h3 className="settings-section-title">WebDAV 云端同步配置</h3>
                <p className="settings-section-desc">
                  支持标准 HTTP 及 HTTPS WebDAV 服务器（如坚果云、Nextcloud、群晖、Alist 等）。密码仅保存在本机 Chrome 存储中，不会上传。
                </p>
              </div>

              <div className="webdav-form">
                <label>
                  WebDAV 地址 (支持 http:// 与 https://，可包含目录)
                  <input
                    type="text"
                    value={serverUrl}
                    onChange={e => setServerUrl(e.target.value)}
                    placeholder="如: https://dav.jianguoyun.com/dav/SpaceNav/ 或 http://192.168.1.10:5005/SpaceNav/"
                    disabled={busy}
                  />
                  <span className="field-hint">
                    直接填写 WebDAV 完整目录 URL，数据将保存在该目录下的 <code>spacenav-data.json</code>（若未指定子目录则默认使用 <code>/SpaceNav/</code>）
                  </span>
                </label>

                <div className="url-fields">
                  <label>
                    用户名
                    <input
                      type="text"
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      placeholder="WebDAV 用户名"
                      disabled={busy}
                    />
                  </label>
                  <label>
                    密码 / Token
                    <input
                      type="password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="WebDAV 授权密码"
                      disabled={busy}
                    />
                  </label>
                </div>

                <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', cursor: 'pointer', margin: '14px 0 8px' }}>
                  <input
                    type="checkbox"
                    checked={autoSync}
                    onChange={e => setAutoSync(e.target.checked)}
                    disabled={busy}
                    style={{ width: 'auto' }}
                  />
                  <span>启用自动双向同步（打开新标签页及本地数据修改后自动同步）</span>
                </label>

                <div className="sync-status-panel">
                  <div className="sync-status-header">
                    <span>上次同步时间：{lastSync ? new Date(lastSync).toLocaleString() : '尚未同步'}</span>
                    <span className={`sync-status-indicator status-${syncStatus?.status ?? 'idle'}`}>
                      {syncStatus?.status === 'syncing' ? '同步中…' : syncStatus?.status === 'success' ? '已同步' : syncStatus?.status === 'error' ? '同步失败' : '空闲'}
                    </span>
                  </div>
                  {syncStatus?.status === 'error' && (
                    <div className="sync-status-error">
                      错误详情：{syncStatus.message}
                    </div>
                  )}
                </div>

                {testResult && (
                  <div className={`webdav-status-badge ${testResult.ok ? 'status-ok' : 'status-err'}`}>
                    {testResult.ok ? '✓ ' : '✕ '} {testResult.message}
                  </div>
                )}

                <div className="webdav-actions-bar" style={{ display: 'flex', gap: '10px', marginTop: '18px', flexWrap: 'wrap' }}>
                  <button type="button" className="button" onClick={handleTest} disabled={busy}>
                    {busy ? '请稍候…' : '测试连接'}
                  </button>
                  <button type="button" className="button primary" onClick={() => handleSync('auto')} disabled={busy}>
                    <Icon name="sync" size={16} /> {busy ? '正在同步…' : '立即双向同步'}
                  </button>
                  <button type="button" className="button" onClick={handleSaveConfig} disabled={busy}>
                    保存配置
                  </button>
                  <button
                    type="button"
                    className="button button-text-subtle"
                    onClick={() => setShowAdvanced(!showAdvanced)}
                  >
                    {showAdvanced ? '收起高级选项' : '高级覆盖选项 ▾'}
                  </button>
                </div>

                {showAdvanced && (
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
                          if (window.confirm('确定要将本地数据强制上传并覆盖云端备份吗？云端独立修改将被替换。')) {
                            handleSync('push');
                          }
                        }}
                        disabled={busy}
                      >
                        用本地覆盖云端
                      </button>
                      <button
                        type="button"
                        className="button"
                        style={{ fontSize: '11px' }}
                        onClick={() => {
                          if (window.confirm('确定要用云端备份强制覆盖当前本地数据吗？本地尚未同步的改动将丢失。')) {
                            handleSync('pull');
                          }
                        }}
                        disabled={busy}
                      >
                        从云端下载覆盖本地
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* S19: 历史快照与安全灾备恢复 */}
              <div className="history-snapshot-section">
                <div className="history-section-header">
                  <div>
                    <h4 className="history-title">
                      <Icon name="history" size={16} /> 历史快照与安全恢复 (灾难备份)
                    </h4>
                    <p className="history-subtitle">
                      在可能覆盖远端的同步前，系统会自动创建不可变历史快照。支持在数据丢失时安全完整恢复。
                    </p>
                  </div>
                  <div className="history-header-actions">
                    <button
                      type="button"
                      className="button"
                      onClick={handleLoadHistory}
                      disabled={loadingHistory || busy || restoring}
                      title="从 WebDAV 查询已有快照"
                    >
                      {loadingHistory ? '正在查询…' : '查看历史快照'}
                    </button>
                    <button
                      type="button"
                      className="button"
                      onClick={handleManualCreateSnapshot}
                      disabled={busy || restoring}
                      title="手动为当前书签数据创建备份"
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

                {/* 快照列表 */}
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

                {/* 快照详情与差异预览面板 */}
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

                    {loadingPreview && <div className="preview-loading">正在下载并验证快照完整性 (SHA-256)…</div>}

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
                            ⚠️ <strong>安全提示</strong>：恢复操作将使用该快照完整替换当前书签及同步配置。
                            执行恢复前系统会自动为当前本地数据创建灾备快照。如备份失败，将中止恢复。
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
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
