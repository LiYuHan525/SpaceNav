import { useEffect, useRef, useState } from 'react';
import type { NavData, WallpaperSettings } from './data.js';
import { Icon } from './Icon.js';
import {
  loadLastSyncTime,
  loadSyncStatus,
  loadWebDavConfig,
  saveLastSyncTime,
  saveSyncStatus,
  saveWebDavConfig,
} from './storage.js';
import type { WebDavConfig, SyncStatusRecord } from './storage.js';
import {
  hasWebDavPermission,
  requestWebDavPermission,
  resolveWebDavUrls,
  syncWebDav,
  testWebDav,
} from './webdav.js';

export function WebDavDialog({
  data,
  onClose,
  onApplyData,
  onWallpaperSync,
  onNotify,
}: {
  data: NavData;
  onClose: () => void;
  onApplyData: (newData: NavData) => void;
  onWallpaperSync?: (config: WebDavConfig, snapshot?: WallpaperSettings, forcePublish?: boolean) => void;
  onNotify: (msg: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [serverUrl, setServerUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [autoSync, setAutoSync] = useState(false);

  const [lastSync, setLastSync] = useState<number | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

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
    return () => { mounted = false; };
  }, []);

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

  async function handleSync(mode: 'auto' | 'push' | 'pull' | 'smart' = 'auto') {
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
        // Use the pulled snapshot: React has not rendered the new data yet.
        // A pull downloads the asset without initiating another JSON publication.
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

  return (
    <dialog ref={dialogRef} onCancel={onClose} aria-labelledby="webdav-dialog-title" className="webdav-dialog">
      <div className="dialog-heading">
        <h2 id="webdav-dialog-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Icon name="cloud" size={22} /> WebDAV 云同步配置
        </h2>
        <button type="button" className="icon-button" aria-label="关闭弹窗" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      <p className="muted" style={{ margin: '8px 0 16px' }}>
        支持标准 HTTP 及 HTTPS WebDAV 服务器（如坚果云、Nextcloud、群晖、Alist 等）。密码仅保存在本机 Chrome 存储中，不会上传。
      </p>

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
            <p className="field-hint" style={{ marginBottom: '10px' }}>单向强制覆盖（日常使用推荐「立即双向同步」自动合并）：</p>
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

      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>
          完成
        </button>
      </div>
    </dialog>
  );
}
