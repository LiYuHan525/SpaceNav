import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { generateUuid } from '../id';
import { generateTotpCode, normalizeTotpStorageValue } from '../totp';
import { saveBookmark } from '../model';
import { syncWithRemoteServer } from '../apiClient';
import {
  loadNavigation,
  loadServerConnection,
  saveLastSyncTime,
  saveSyncStatus,
  transactNavigation,
} from '../storage';
import type { Bookmark, NavData } from '../data';
import {
  collectLinkedBookmarkInfo,
  generateStrongPassword,
  isLocalOrIpHostname,
  matchVaultEntriesForUrl,
  normalizeCapturedUrl,
  normalizeUriRules,
  parseSafeUrl,
  type VaultEntry,
  type VaultMatchMode,
} from '../vault';
import {
  deleteVaultEntry,
  loadLocalVaultCache,
  loadVaultAutoFillEnabled,
  markVaultEntryUsed,
  saveVaultAutoFillEnabled,
  syncVaultWithServer,
  upsertVaultEntry,
  type VaultSyncMeta,
} from '../vaultClient';

type PopupTab = 'vault' | 'bookmark';

const BOOKMARK_COLORS: Array<Bookmark['color']> = ['blue', 'cyan', 'green', 'purple', 'orange', 'amber', 'red', 'ink'];

function pickBookmarkColor(seed: string): Bookmark['color'] {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return BOOKMARK_COLORS[hash % BOOKMARK_COLORS.length];
}

function normalizeComparableUrl(raw?: string): string {
  const parsed = raw ? parseSafeUrl(raw) : null;
  if (!parsed) return '';
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '').toLowerCase();
}

export function PopupApp() {
  const [activeTab, setActiveTab] = useState<PopupTab>('vault');
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [tabInfo, setTabInfo] = useState<{ id?: number; url: string; title: string }>({ url: '', title: '' });
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [syncMeta, setSyncMeta] = useState<VaultSyncMeta>({ etag: null, dirty: false, lastSyncedAt: null });
  const [syncMode, setSyncMode] = useState<'server-web' | 'server-remote' | 'local'>('local');
  const [serverUser, setServerUser] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoFillEnabled, setAutoFillEnabled] = useState(true);

  // Vault quick-add / edit state
  const [adding, setAdding] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftMatchMode, setDraftMatchMode] = useState<VaultMatchMode>('host');
  const [draftUser, setDraftUser] = useState('');
  const [draftPass, setDraftPass] = useState('');
  const [draftTotp, setDraftTotp] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [showDraftPass, setShowDraftPass] = useState(false);
  const [generatedPass, setGeneratedPass] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Bookmark collector state
  const [navData, setNavData] = useState<NavData | null>(null);
  const [bmName, setBmName] = useState('');
  const [bmSpaceId, setBmSpaceId] = useState('');
  const [bmFolderId, setBmFolderId] = useState<string>('');
  const [bmInternalUrl, setBmInternalUrl] = useState('');
  const [bmExternalUrl, setBmExternalUrl] = useState('');
  const [bmSaved, setBmSaved] = useState(false);

  useEffect(() => {
    let active = true;
    const init = async () => {
      const conn = await loadServerConnection().catch(() => null);
      if (!conn || !conn.serverUrl || !conn.token) {
        if (active) {
          setAuthenticated(false);
          setAuthChecked(true);
        }
        return;
      }
      if (active) {
        setAuthenticated(true);
        setAuthChecked(true);
      }

      let currentUrl = '';
      let currentTitle = '';
      try {
        const tabs = await chrome.tabs?.query({ active: true, currentWindow: true });
        const current = tabs?.[0];
        if (active && current) {
          currentUrl = current.url ?? '';
          currentTitle = current.title ?? '';
          setTabInfo({
            id: current.id,
            url: currentUrl,
            title: currentTitle,
          });
        }
      } catch {}

      const [cached, afEnabled, loadedNav] = await Promise.all([
        loadLocalVaultCache(),
        loadVaultAutoFillEnabled(),
        loadNavigation().catch(() => null),
      ]);

      if (active) {
        setEntries(cached.state.entries);
        setSyncMeta(cached.meta);
        setAutoFillEnabled(afEnabled);
        if (loadedNav) {
          setNavData(loadedNav);
          const defaultSpace = loadedNav.preferences.spaceId || loadedNav.spaces[0]?.id || '';
          setBmSpaceId(defaultSpace);
          const selectedFolder = loadedNav.preferences.selectedFolders?.[defaultSpace] ?? '';
          setBmFolderId(selectedFolder || '');
        }
        const parsed = parseSafeUrl(currentUrl);
        setBmName(currentTitle || parsed?.hostname || '');
        if (parsed) {
          if (isLocalOrIpHostname(parsed.hostname)) {
            setBmInternalUrl(currentUrl);
            setBmExternalUrl('');
          } else {
            setBmExternalUrl(currentUrl);
            setBmInternalUrl('');
          }
        }
      }

      const synced = await syncVaultWithServer();
      if (active) {
        setEntries(synced.state.entries);
        setSyncMeta(synced.meta);
        setSyncMode(synced.mode);
        setServerUser(synced.username);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(''), 2600);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const currentMatches = useMemo(
    () => (tabInfo.url ? matchVaultEntriesForUrl(entries, tabInfo.url) : []),
    [entries, tabInfo.url],
  );

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return entries.filter(e =>
      e.title.toLowerCase().includes(q)
      || e.username.toLowerCase().includes(q)
      || e.urls.some(u => u.uri.toLowerCase().includes(q)),
    );
  }, [entries, search]);

  const currentHost = useMemo(() => parseSafeUrl(tabInfo.url)?.host ?? '', [tabInfo.url]);

  const foldersForSpace = useMemo(
    () => (navData ? navData.folders.filter(f => f.spaceId === bmSpaceId) : []),
    [navData, bmSpaceId],
  );

  const existingBookmarkMatch = useMemo(() => {
    if (!navData || !tabInfo.url) return null;
    const target = normalizeComparableUrl(tabInfo.url);
    if (!target) return null;
    const hit = navData.bookmarks.find(
      b => normalizeComparableUrl(b.internalUrl) === target || normalizeComparableUrl(b.externalUrl) === target,
    );
    if (!hit) return null;
    const spaceName = navData.spaces.find(s => s.id === hit.spaceId)?.name ?? hit.spaceId;
    const folderName = hit.folderId ? (navData.folders.find(f => f.id === hit.folderId)?.name ?? '未分类') : '未分类';
    return { bookmark: hit, location: `${spaceName} / ${folderName}` };
  }, [navData, tabInfo.url]);

  async function handleFill(entry: VaultEntry) {
    if (!tabInfo.id) {
      setNotice('当前标签页不支持自动填充');
      return;
    }
    const totp = entry.totpSecret ? generateTotpCode(entry.totpSecret) : null;
    try {
      const res = (await chrome.tabs?.sendMessage(tabInfo.id, {
        type: 'VAULT_FILL_CREDENTIALS',
        username: entry.username,
        password: entry.password,
        ...(totp ? { totpCode: totp.code } : {}),
      })) as { ok?: boolean } | undefined;
      if (res?.ok) {
        await markVaultEntryUsed(entry.id);
        if (totp) {
          try {
            await navigator.clipboard.writeText(totp.code);
            setNotice(`已填充「${entry.title}」，2FA 验证码 ${totp.formatted} 已复制`);
          } catch {
            setNotice(`已填充「${entry.title}」`);
          }
        } else {
          setNotice(`已填充「${entry.title}」`);
        }
        window.setTimeout(() => window.close(), 550);
      } else {
        setNotice('未在当前页面检测到可填充的登录输入框');
      }
    } catch {
      setNotice('请刷新当前网页后重试填充，或点击复制按钮');
    }
  }

  async function handleCopy(text: string, label: string, entryId?: string) {
    try {
      await navigator.clipboard.writeText(text);
      if (entryId) await markVaultEntryUsed(entryId);
      setNotice(`已复制${label}`);
    } catch {
      setNotice(`复制${label}失败`);
    }
  }

  function openAddForm() {
    const normalized = normalizeCapturedUrl(tabInfo.url);
    setEditingEntryId(null);
    setConfirmDelete(false);
    setDraftTitle(tabInfo.title || currentHost || '');
    setDraftUrl(normalized?.uri || '');
    setDraftMatchMode('host');
    setDraftUser('');
    setDraftPass('');
    setDraftTotp('');
    setDraftNotes('');
    setShowDraftPass(true);
    setAdding(true);
  }

  function openEditForm(entry: VaultEntry) {
    setEditingEntryId(entry.id);
    setConfirmDelete(false);
    setDraftTitle(entry.title);
    setDraftUrl(entry.urls[0]?.uri ?? '');
    setDraftMatchMode(entry.urls[0]?.match === 'default' ? 'host' : (entry.urls[0]?.match ?? 'host'));
    setDraftUser(entry.username);
    setDraftPass(entry.password);
    setDraftTotp(entry.totpSecret ?? '');
    setDraftNotes(entry.notes ?? '');
    setShowDraftPass(false);
    setAdding(true);
  }

  async function handleDeleteEditing() {
    if (!editingEntryId || busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      const res = await deleteVaultEntry(editingEntryId);
      setEntries(res.state.entries);
      setSyncMeta(res.meta);
      setEditingEntryId(null);
      setConfirmDelete(false);
      setAdding(false);
      setNotice('凭证已删除');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNew(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!draftTitle.trim() && !draftUrl.trim()) {
      setNotice('请填写站点名称或网址');
      return;
    }
    const rawTotp = draftTotp.trim();
    const normalizedTotp = rawTotp ? normalizeTotpStorageValue(rawTotp) : undefined;
    if (rawTotp && !normalizedTotp) {
      setNotice('2FA 密钥格式无效，请检查 Base32 或 otpauth://');
      return;
    }
    setBusy(true);
    try {
      const existing = editingEntryId ? entries.find(e => e.id === editingEntryId) : undefined;
      const bookmarks: Bookmark[] = navData?.bookmarks ?? [];
      const cleanedDraftUrl = draftUrl.trim();
      const rule = cleanedDraftUrl ? { uri: cleanedDraftUrl, match: draftMatchMode } : null;
      const linked = cleanedDraftUrl ? collectLinkedBookmarkInfo(cleanedDraftUrl, bookmarks) : { extraRules: [] };
      const extraExistingUrls = existing ? existing.urls.slice(1) : [];
      const urls = normalizeUriRules([...(rule ? [rule] : []), ...extraExistingUrls, ...linked.extraRules]);

      const saved = await upsertVaultEntry({
        ...(existing ? { id: existing.id } : {}),
        title: draftTitle.trim() || parseSafeUrl(draftUrl)?.hostname || '未命名凭证',
        urls,
        username: draftUser.trim(),
        password: draftPass,
        totpSecret: normalizedTotp,
        notes: draftNotes.trim() || undefined,
        bookmarkId: existing?.bookmarkId ?? linked.bookmarkId,
        lastUsedAt: Date.now(),
      });
      setEntries(saved.state.entries);
      setSyncMeta(saved.meta);
      setEditingEntryId(null);
      setConfirmDelete(false);
      setAdding(false);
      setNotice(
        saved.meta.dirty
          ? (existing ? '修改已本地保存（联网后自动同步）' : '已本地保存（联网后自动同步）')
          : (existing ? '修改已保存并同步到服务端' : '已保存并同步到服务端'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCollectBookmark(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !navData) return;
    const cleanName = bmName.trim();
    const cleanInternal = bmInternalUrl.trim() || undefined;
    const cleanExternal = bmExternalUrl.trim() || undefined;
    if (!cleanName) {
      setNotice('请填写书签名称');
      return;
    }
    if (!cleanInternal && !cleanExternal) {
      setNotice('请至少填写一个有效网址');
      return;
    }
    const targetSpaceId = bmSpaceId || navData.spaces[0]?.id;
    if (!targetSpaceId) {
      setNotice('未找到目标 Space');
      return;
    }

    setBusy(true);
    try {
      const targetFolderId = bmFolderId || null;
      const newBookmark: Bookmark = {
        id: generateUuid(),
        spaceId: targetSpaceId,
        folderId: targetFolderId,
        groupId: null,
        name: cleanName.slice(0, 60),
        icon: 'auto',
        color: pickBookmarkColor(cleanName + (cleanExternal ?? cleanInternal ?? '')),
        ...(cleanInternal ? { internalUrl: cleanInternal } : {}),
        ...(cleanExternal ? { externalUrl: cleanExternal } : {}),
        updatedAt: Date.now(),
      };

      const nextNav = await transactNavigation(current => saveBookmark(current, newBookmark));
      setNavData(nextNav);
      setBmSaved(true);

      // Sync to remote SpaceNav server if connected
      const conn = await loadServerConnection();
      if (conn && conn.serverUrl && conn.token) {
        try {
          const syncRes = await syncWithRemoteServer(conn, nextNav, { mode: 'auto' });
          await saveLastSyncTime(syncRes.timestamp);
          await saveSyncStatus({
            lastSyncTime: syncRes.timestamp,
            status: 'success',
            message: syncRes.message,
            etag: syncRes.etag,
          });
          setNotice('已收藏到 SpaceNav 并同步到服务端');
        } catch {
          setNotice('已收藏到本地（服务端稍后自动同步）');
        }
      } else {
        setNotice('已收藏到 SpaceNav');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '收藏失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleManualSync() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await syncVaultWithServer();
      setEntries(res.state.entries);
      setSyncMeta(res.meta);
      setSyncMode(res.mode);
      setServerUser(res.username);
      if (res.meta.lastError) setNotice(`同步失败：${res.meta.lastError}`);
      else setNotice(res.mode === 'local' ? '尚未连接服务端账号（当前本地存储）' : '已同步最新密码库');
    } finally {
      setBusy(false);
    }
  }

  function openLoginOnboarding() {
    const url = chrome.runtime.getURL('index.html');
    void chrome.tabs?.create({ url });
    window.close();
  }

  function openFullVault() {
    const url = chrome.runtime.getURL('index.html#vault');
    void chrome.tabs?.create({ url });
    window.close();
  }

  if (!authChecked) {
    return <div className="popup-shell" />;
  }

  if (!authenticated) {
    return (
      <div className="popup-shell popup-auth-gate">
        <div className="popup-auth-icon">
          <Icon name="lock" size={24} />
        </div>
        <h2 className="popup-auth-title">请先登录 SpaceNav</h2>
        <p className="popup-auth-desc">
          连接并登录你的 SpaceNav 服务端账号后，即可同步书签、加密密码库、2FA 动态验证码与自动填充。
        </p>
        <button type="button" className="popup-btn primary popup-auth-btn" onClick={openLoginOnboarding}>
          前往登录引导页
        </button>
      </div>
    );
  }

  const canFillCurrentTab = Boolean(tabInfo.id && currentHost);
  const displayList = search.trim()
    ? searchResults
    : currentMatches.map(m => m.entry);

  return (
    <div className="popup-shell">
      <header className="popup-header">
        <div className="popup-brand">
          <Icon name="key" size={16} />
          <span>SpaceNav</span>
        </div>
        <div className="popup-tabs" role="tablist" aria-label="功能切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'vault'}
            className={`popup-tab-btn ${activeTab === 'vault' ? 'active' : ''}`}
            onClick={() => setActiveTab('vault')}
          >
            密码库{currentMatches.length > 0 ? ` (${currentMatches.length})` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bookmark'}
            className={`popup-tab-btn ${activeTab === 'bookmark' ? 'active' : ''}`}
            onClick={() => {
              setAdding(false);
              setBmSaved(false);
              setActiveTab('bookmark');
            }}
          >
            收藏书签{existingBookmarkMatch ? ' ✓' : ''}
          </button>
        </div>
        <div className="popup-head-actions">
          <button type="button" className="popup-icon-btn" title="同步" onClick={handleManualSync} disabled={busy}>
            <Icon name="sync" size={14} />
          </button>
          <button type="button" className="popup-icon-btn" title="打开完整密码库" onClick={openFullVault}>
            <Icon name="settings" size={14} />
          </button>
        </div>
      </header>

      <div className="popup-status-bar">
        <span className="popup-host" title={tabInfo.url}>
          {currentHost ? `当前站点：${currentHost}` : '非网页标签页'}
        </span>
        <div className="popup-status-pills">
          <button
            type="button"
            className={`popup-autofill-pill ${autoFillEnabled ? 'on' : 'off'}`}
            title="开启后：单账号登录页自动填充，多账号聚焦弹出选择框"
            onClick={() => {
              const next = !autoFillEnabled;
              setAutoFillEnabled(next);
              void saveVaultAutoFillEnabled(next);
              setNotice(next ? '已开启网页自动填充' : '已关闭网页自动填充');
            }}
          >
            自动填充：{autoFillEnabled ? '开' : '关'}
          </button>
          <span className={`popup-sync-dot ${syncMode === 'local' ? 'local' : syncMeta.lastError ? 'err' : 'ok'}`}>
            {syncMode === 'local' ? '本地' : serverUser ? serverUser : '已同步'}
          </span>
        </div>
      </div>

      {activeTab === 'bookmark' ? (
        <form className="popup-form popup-bookmark-form" onSubmit={handleCollectBookmark}>
          {existingBookmarkMatch && (
            <div className="popup-info-banner">
              该网址已收藏在「{existingBookmarkMatch.location}」
            </div>
          )}
          <label>
            <span>书签名称</span>
            <input
              value={bmName}
              onChange={e => setBmName(e.target.value)}
              placeholder="输入网站名称"
              maxLength={60}
              autoFocus
            />
          </label>
          <div className="popup-select-grid">
            <label>
              <span>所属 Space</span>
              <select
                value={bmSpaceId}
                onChange={e => {
                  const nextSpace = e.target.value;
                  setBmSpaceId(nextSpace);
                  const nextFolders = navData?.folders.filter(f => f.spaceId === nextSpace) ?? [];
                  const remembered = navData?.preferences.selectedFolders?.[nextSpace] ?? '';
                  setBmFolderId(nextFolders.some(f => f.id === remembered) ? remembered : '');
                }}
              >
                {(navData?.spaces ?? []).map(space => (
                  <option key={space.id} value={space.id}>{space.name}</option>
                ))}
              </select>
            </label>
            <label>
              <span>所属文件夹</span>
              <select value={bmFolderId} onChange={e => setBmFolderId(e.target.value)}>
                <option value="">未分类</option>
                {foldersForSpace.map(folder => (
                  <option key={folder.id} value={folder.id}>{folder.name}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            <span>外网 URL</span>
            <input
              type="url"
              value={bmExternalUrl}
              onChange={e => setBmExternalUrl(e.target.value)}
              placeholder="https://example.com"
            />
          </label>
          <label>
            <span>内网 URL（可选）</span>
            <input
              type="url"
              value={bmInternalUrl}
              onChange={e => setBmInternalUrl(e.target.value)}
              placeholder="http://192.168.1.10:5000"
            />
          </label>
          <div className="popup-form-actions">
            <button type="button" className="popup-btn" onClick={() => setActiveTab('vault')}>返回</button>
            <button type="submit" className="popup-btn primary" disabled={busy || !navData}>
              {bmSaved ? '再次收藏' : '一键收藏'}
            </button>
          </div>
        </form>
      ) : adding ? (
        <form className="popup-form" onSubmit={handleSaveNew}>
          <div className="popup-form-title">{editingEntryId ? '编辑网站凭证' : '记录新凭证'}</div>
          <label>
            <span>站点名称</span>
            <input value={draftTitle} onChange={e => setDraftTitle(e.target.value)} placeholder="如：群晖 NAS" autoFocus />
          </label>
          <label>
            <span>网址</span>
            <input value={draftUrl} onChange={e => setDraftUrl(e.target.value)} placeholder="https://example.com" />
          </label>
          <label>
            <span>匹配规则</span>
            <select value={draftMatchMode} onChange={e => setDraftMatchMode(e.target.value as VaultMatchMode)}>
              <option value="host">严格子域名 + 端口（默认）</option>
              <option value="domain">同主域通用（跨子域）</option>
              <option value="startsWith">路径前缀</option>
              <option value="exact">精确 URL</option>
            </select>
          </label>
          <label>
            <span>账号</span>
            <input value={draftUser} onChange={e => setDraftUser(e.target.value)} placeholder="用户名 / 邮箱" />
          </label>
          <label>
            <span>密码</span>
            <div className="popup-pass-row">
              <input
                type={showDraftPass ? 'text' : 'password'}
                value={draftPass}
                onChange={e => setDraftPass(e.target.value)}
                placeholder="输入密码"
              />
              <button
                type="button"
                className="popup-chip-btn"
                onClick={() => setShowDraftPass(v => !v)}
              >
                {showDraftPass ? '隐藏' : '显示'}
              </button>
              <button
                type="button"
                className="popup-chip-btn"
                onClick={() => {
                  setDraftPass(generateStrongPassword({ length: 16 }));
                  setShowDraftPass(true);
                }}
              >
                生成
              </button>
            </div>
          </label>
          <label>
            <span>2FA / TOTP 密钥（可选）</span>
            <input
              value={draftTotp}
              onChange={e => setDraftTotp(e.target.value)}
              placeholder="Base32 密钥或 otpauth://totp/..."
            />
          </label>
          <label>
            <span>备注（可选）</span>
            <input
              value={draftNotes}
              onChange={e => setDraftNotes(e.target.value)}
              placeholder="可选备注信息"
            />
          </label>
          <div className="popup-form-actions">
            {editingEntryId && (
              <button
                type="button"
                className="popup-btn danger"
                style={{ marginRight: 'auto' }}
                disabled={busy}
                onClick={() => void handleDeleteEditing()}
              >
                {confirmDelete ? '确认删除？' : '删除'}
              </button>
            )}
            <button
              type="button"
              className="popup-btn"
              onClick={() => {
                setAdding(false);
                setEditingEntryId(null);
                setConfirmDelete(false);
              }}
            >
              取消
            </button>
            <button type="submit" className="popup-btn primary" disabled={busy}>
              {editingEntryId ? '保存修改' : '保存'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="popup-search-row">
            <div className="popup-search-box">
              <Icon name="search" size={13} />
              <input
                type="search"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={`搜索全部 ${entries.length} 条凭证…`}
              />
            </div>
            <button type="button" className="popup-btn primary" onClick={openAddForm}>
              + 记录
            </button>
          </div>

          <div className="popup-list">
            {displayList.length === 0 ? (
              <div className="popup-empty">
                {search.trim()
                  ? '没有找到匹配的凭证'
                  : currentHost
                    ? `「${currentHost}」暂无已保存账号`
                    : '暂无匹配凭证，可在上方搜索全部密码'}
              </div>
            ) : (
              displayList.map(entry => {
                const totp = entry.totpSecret ? generateTotpCode(entry.totpSecret, nowMs) : null;
                return (
                <div key={entry.id} className="popup-entry-card">
                  <div className="popup-entry-info">
                    <div className="popup-entry-title">{entry.title}</div>
                    <div className="popup-entry-user">{entry.username || '（仅密码）'}</div>
                    {totp && (
                      <button
                        type="button"
                        className={`popup-totp-chip ${totp.remainingSeconds <= 5 ? 'urgent' : ''}`}
                        title="点击复制 2FA 动态验证码"
                        onClick={() => handleCopy(totp.code, `2FA 验证码 ${totp.formatted}`, entry.id)}
                      >
                        <span className="popup-totp-code">{totp.formatted}</span>
                        <span className="popup-totp-sec">{totp.remainingSeconds}s</span>
                      </button>
                    )}
                  </div>
                  <div className="popup-entry-actions">
                    {canFillCurrentTab && (entry.username || entry.password || entry.totpSecret) && (
                      <button
                        type="button"
                        className="popup-btn primary sm"
                        title="填充到当前网页"
                        onClick={() => handleFill(entry)}
                      >
                        填充
                      </button>
                    )}
                    {entry.username && (
                      <button type="button" className="popup-btn sm" onClick={() => handleCopy(entry.username, '账号', entry.id)}>
                        账号
                      </button>
                    )}
                    {entry.password && (
                      <button type="button" className="popup-btn sm" onClick={() => handleCopy(entry.password, '密码', entry.id)}>
                        密码
                      </button>
                    )}
                    <button type="button" className="popup-btn sm" onClick={() => openEditForm(entry)}>
                      编辑
                    </button>
                  </div>
                </div>
                );
              })
            )}
          </div>

          <footer className="popup-footer">
            <div className="popup-gen-row">
              <button
                type="button"
                className="popup-chip-btn"
                onClick={() => {
                  const pw = generateStrongPassword({ length: 16 });
                  setGeneratedPass(pw);
                  void handleCopy(pw, '随机强密码');
                }}
              >
                生成强密码并复制
              </button>
              {generatedPass && <code className="popup-gen-code">{generatedPass}</code>}
            </div>
            <button type="button" className="popup-link-btn" onClick={openFullVault}>
              管理全部 →
            </button>
          </footer>
        </>
      )}

      {notice && <div className="popup-toast">{notice}</div>}
    </div>
  );
}
