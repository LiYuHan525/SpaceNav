import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bookmark } from './data';
import { Icon } from './Icon';
import { generateTotpCode, normalizeTotpStorageValue } from './totp';
import {
  collectLinkedBookmarkInfo,
  exportVaultToChromeCsv,
  exportVaultToJson,
  generateStrongPassword,
  normalizeUriRules,
  parseChromePasswordsCsv,
  type VaultEntry,
  type VaultMatchMode,
  type VaultUriRule,
} from './vault';
import {
  batchImportVaultEntries,
  clearIgnoredVaultHosts,
  deleteVaultEntry,
  loadIgnoredVaultHosts,
  loadVaultAutoFillEnabled,
  removeIgnoredVaultHost,
  saveVaultAutoFillEnabled,
  syncVaultWithServer,
  upsertVaultEntry,
  type VaultSyncMeta,
} from './vaultClient';

const MATCH_MODE_LABELS: Record<VaultMatchMode, string> = {
  host: '严格子域名 + 端口（默认）',
  default: '严格子域名 + 端口',
  domain: '同主域通用（跨子域）',
  startsWith: '路径前缀',
  exact: '精确 URL',
};

interface DraftForm {
  id?: string;
  title: string;
  username: string;
  password: string;
  totpSecret: string;
  notes: string;
  bookmarkId?: string;
  urls: VaultUriRule[];
}

function entryToDraft(entry?: VaultEntry, initialBookmark?: Bookmark): DraftForm {
  if (entry) {
    return {
      id: entry.id,
      title: entry.title,
      username: entry.username,
      password: entry.password,
      totpSecret: entry.totpSecret ?? '',
      notes: entry.notes ?? '',
      bookmarkId: entry.bookmarkId,
      urls: entry.urls.length > 0 ? entry.urls : [{ uri: '', match: 'host' }],
    };
  }
  if (initialBookmark) {
    const rawUrls = [initialBookmark.internalUrl, initialBookmark.externalUrl].filter((u): u is string => Boolean(u && u.trim()));
    const rules = normalizeUriRules(rawUrls);
    return {
      title: initialBookmark.name,
      username: '',
      password: '',
      totpSecret: '',
      notes: '',
      bookmarkId: initialBookmark.id,
      urls: rules.length > 0 ? rules : [{ uri: '', match: 'host' }],
    };
  }
  return {
    title: '',
    username: '',
    password: '',
    totpSecret: '',
    notes: '',
    urls: [{ uri: '', match: 'host' }],
  };
}

export function VaultDialog({
  entries,
  syncMeta,
  syncMode,
  serverUsername,
  bookmarks,
  initialBookmark,
  onStateChange,
  onNotify,
  onClose,
}: {
  entries: VaultEntry[];
  syncMeta: VaultSyncMeta;
  syncMode: 'server-web' | 'server-remote' | 'local';
  serverUsername?: string;
  bookmarks: Bookmark[];
  initialBookmark?: Bookmark;
  onStateChange: (nextEntries: VaultEntry[], nextMeta: VaultSyncMeta) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() => (initialBookmark ? null : entries[0]?.id ?? null));
  const [editing, setEditing] = useState<DraftForm | null>(() => (initialBookmark ? entryToDraft(undefined, initialBookmark) : null));
  const [showPassword, setShowPassword] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [autoFillEnabled, setAutoFillEnabled] = useState(true);
  const [showToolsPanel, setShowToolsPanel] = useState(false);
  const [ignoredHosts, setIgnoredHosts] = useState<string[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    void loadVaultAutoFillEnabled().then(setAutoFillEnabled);
    void loadIgnoredVaultHosts().then(setIgnoredHosts);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(e =>
      e.title.toLowerCase().includes(q)
      || e.username.toLowerCase().includes(q)
      || e.urls.some(u => u.uri.toLowerCase().includes(q))
      || (e.notes ?? '').toLowerCase().includes(q),
    );
  }, [entries, search]);

  const selectedEntry = useMemo(
    () => entries.find(e => e.id === selectedId) ?? filtered[0] ?? null,
    [entries, filtered, selectedId],
  );

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`已复制${label}`);
    } catch {
      onNotify(`复制${label}失败，请手动复制`);
    }
  }

  async function handleSyncNow() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await syncVaultWithServer();
      onStateChange(res.state.entries, res.meta);
      if (res.meta.lastError) {
        onNotify(`同步失败：${res.meta.lastError}`);
      } else if (res.conflicts.length > 0) {
        onNotify(`同步完成，${res.conflicts.length} 条冲突密码已保留到历史记录`);
      } else {
        onNotify(res.mode === 'local' ? '当前为本地离线模式' : '密码库已与服务端同步');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraft(event: React.FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const cleanedUrls = normalizeUriRules(editing.urls.filter(u => u.uri.trim()));
    if (!editing.title.trim() && cleanedUrls.length === 0) {
      setFormError('请至少填写站点名称或网址。');
      return;
    }
    if (!editing.username.trim() && !editing.password && !editing.totpSecret.trim()) {
      setFormError('请填写账号、密码或 2FA 密钥。');
      return;
    }

    const rawTotp = editing.totpSecret.trim();
    const normalizedTotp = rawTotp ? normalizeTotpStorageValue(rawTotp) : undefined;
    if (rawTotp && !normalizedTotp) {
      setFormError('2FA / TOTP 密钥格式无效，请粘贴 Base32 密钥或 otpauth://totp/... 链接。');
      return;
    }

    setBusy(true);
    setFormError('');
    try {
      // Auto-link internal/external URLs if matching an existing SpaceNav bookmark
      let finalUrls = cleanedUrls;
      let bookmarkId = editing.bookmarkId;
      if (cleanedUrls[0]?.uri) {
        const linked = collectLinkedBookmarkInfo(cleanedUrls[0].uri, bookmarks);
        if (linked.extraRules.length > 0) {
          finalUrls = normalizeUriRules([...cleanedUrls, ...linked.extraRules]);
          bookmarkId = bookmarkId ?? linked.bookmarkId;
        }
      }

      const res = await upsertVaultEntry({
        id: editing.id,
        title: editing.title.trim() || cleanedUrls[0]?.uri || editing.username.trim(),
        urls: finalUrls,
        username: editing.username.trim(),
        password: editing.password,
        totpSecret: normalizedTotp,
        notes: editing.notes.trim() || undefined,
        bookmarkId,
      });
      onStateChange(res.state.entries, res.meta);
      setSelectedId(res.entry.id);
      setEditing(null);
      setShowPassword(false);
      onNotify(res.conflictArchived ? '已保存（检测到并发冲突，另一端密码已归档至历史记录）' : '凭证已保存');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(entry: VaultEntry) {
    if (busy) return;
    if (!window.confirm(`确认删除「${entry.title}」（${entry.username || '无账号'}）的密码记录吗？`)) return;
    setBusy(true);
    try {
      const res = await deleteVaultEntry(entry.id);
      onStateChange(res.state.entries, res.meta);
      setSelectedId(res.state.entries[0]?.id ?? null);
      setEditing(null);
      onNotify('凭证已删除');
    } finally {
      setBusy(false);
    }
  }

  function downloadTextFile(filename: string, content: string, mimeType: string) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function formatBackupStamp(): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  }

  function handleExportBackup(format: 'csv' | 'json') {
    if (entries.length === 0) {
      onNotify('当前密码库为空，暂无可导出的凭证');
      return;
    }
    const label = format === 'csv' ? 'Chrome CSV' : 'JSON 备份';
    if (!window.confirm(`导出的 ${label} 文件包含明文网站密码，请妥善保管并避免上传至公开位置。确认导出 ${entries.length} 条凭证吗？`)) {
      return;
    }
    const stamp = formatBackupStamp();
    if (format === 'csv') {
      downloadTextFile(`spacenav-vault-${stamp}.csv`, `\uFEFF${exportVaultToChromeCsv(entries)}`, 'text/csv;charset=utf-8');
    } else {
      downloadTextFile(`spacenav-vault-${stamp}.json`, exportVaultToJson(entries), 'application/json;charset=utf-8');
    }
    onNotify(`已导出 ${entries.length} 条凭证（${label}）`);
  }

  async function handleRestoreIgnoredHost(host: string) {
    const next = await removeIgnoredVaultHost(host);
    setIgnoredHosts(next);
    onNotify(`已恢复「${host}」的保存密码提示`);
  }

  async function handleClearAllIgnoredHosts() {
    const next = await clearIgnoredVaultHosts();
    setIgnoredHosts(next);
    onNotify('已恢复全部站点的保存密码提示');
  }

  async function handleCsvImport(file: File) {
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = parseChromePasswordsCsv(text);
      if (parsed.length === 0) {
        onNotify('未在 CSV 中解析到有效的密码记录');
        return;
      }
      const res = await batchImportVaultEntries(parsed);
      onStateChange(res.state.entries, res.meta);
      setSelectedId(res.state.entries[0]?.id ?? null);
      onNotify(`已导入并去重合并（解析 ${parsed.length} 条）`);
    } catch (err) {
      onNotify(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const syncLabel =
    syncMode === 'local'
      ? '本地存储（连接服务端账号后自动同步）'
      : syncMeta.lastError
        ? `同步异常：${syncMeta.lastError}`
        : syncMeta.dirty
          ? '有待同步变更'
          : `服务端加密同步${serverUsername ? ` · ${serverUsername}` : ''}`;

  return (
    <dialog
      ref={dialogRef}
      className="dialog-panel vault-dialog"
      aria-labelledby="vault-dialog-title"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className="vault-header">
        <div className="vault-header-left">
          <h2 id="vault-dialog-title" className="vault-title">
            <Icon name="key" size={18} />
            <span>密码库</span>
            <span className="vault-count-pill">{entries.length}</span>
          </h2>
          <span className={`vault-sync-pill ${syncMeta.lastError ? 'error' : ''}`}>{syncLabel}</span>
        </div>
        <div className="vault-header-actions">
          <button
            type="button"
            className={`ghost-btn vault-sm-btn ${autoFillEnabled ? 'vault-autofill-on' : ''}`}
            title="单账号登录页打开即自动填充，多账号点击输入框弹出列表"
            onClick={() => {
              const next = !autoFillEnabled;
              setAutoFillEnabled(next);
              void saveVaultAutoFillEnabled(next);
              onNotify(next ? '已开启网页自动填充' : '已关闭网页自动填充');
            }}
          >
            自动填充：{autoFillEnabled ? '开' : '关'}
          </button>
          <button
            type="button"
            className={`ghost-btn vault-sm-btn ${showToolsPanel ? 'vault-autofill-on' : ''}`}
            onClick={() => {
              setEditing(null);
              setShowToolsPanel(v => !v);
              void loadIgnoredVaultHosts().then(setIgnoredHosts);
            }}
          >
            备份与管理{ignoredHosts.length > 0 ? ` (${ignoredHosts.length})` : ''}
          </button>
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleCsvImport(file);
            }}
          />
          {syncMode !== 'local' && (
            <button type="button" className="ghost-btn vault-sm-btn" onClick={handleSyncNow} disabled={busy}>
              <Icon name="sync" size={14} /> 同步
            </button>
          )}
          <button
            type="button"
            className="primary-btn vault-sm-btn"
            onClick={() => {
              setShowToolsPanel(false);
              setEditing(entryToDraft());
              setShowPassword(true);
              setFormError('');
            }}
          >
            <Icon name="plus" size={14} /> 新建
          </button>
          <button type="button" className="icon-pill-btn" aria-label="关闭密码库" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>

      <div className="vault-body">
        <div className="vault-sidebar">
          <div className="vault-search-wrap">
            <Icon name="search" size={14} />
            <input
              type="search"
              className="vault-search-input"
              placeholder="搜索站点、网址或账号…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <div className="vault-list" role="listbox" aria-label="凭证列表">
            {filtered.length === 0 ? (
              <div className="vault-empty-list">
                {entries.length === 0 ? '暂无保存的网站密码' : '无匹配凭证'}
              </div>
            ) : (
              filtered.map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={!editing && !showToolsPanel && selectedEntry?.id === item.id}
                  className={`vault-list-item ${!editing && !showToolsPanel && selectedEntry?.id === item.id ? 'active' : ''}`}
                  onClick={() => {
                    setEditing(null);
                    setShowToolsPanel(false);
                    setSelectedId(item.id);
                    setShowPassword(false);
                    setShowHistory(false);
                  }}
                >
                  <span className="vault-item-title">{item.title}</span>
                  <span className="vault-item-sub">{item.username || item.urls[0]?.uri || '未填写账号'}</span>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="vault-detail">
          {showToolsPanel ? (
            <div className="vault-tools-panel">
              <div className="vault-view-head">
                <div>
                  <h3 className="vault-detail-heading">备份导出与已忽略站点</h3>
                  <span className="vault-updated-at">导入 / 导出密码库备份，或管理网页自动保存提示的黑名单</span>
                </div>
                <button type="button" className="ghost-btn vault-sm-btn" onClick={() => setShowToolsPanel(false)}>
                  返回凭证
                </button>
              </div>

              <div className="vault-field-card">
                <span className="vault-field-label">导入与导出备份</span>
                <p className="vault-notes-text">
                  支持导入 Chrome / Edge 导出的标准 CSV，也支持将当前 {entries.length} 条凭证导出为明文 CSV 或 JSON 备份文件。
                </p>
                <div className="vault-tools-btn-row">
                  <button type="button" className="ghost-btn vault-sm-btn" onClick={() => csvInputRef.current?.click()} disabled={busy}>
                    导入 Chrome CSV
                  </button>
                  <button type="button" className="primary-btn vault-sm-btn" onClick={() => handleExportBackup('csv')} disabled={busy}>
                    导出 CSV（Chrome 兼容）
                  </button>
                  <button type="button" className="ghost-btn vault-sm-btn" onClick={() => handleExportBackup('json')} disabled={busy}>
                    导出 JSON 备份
                  </button>
                </div>
              </div>

              <div className="vault-field-card">
                <div className="vault-urls-header">
                  <span className="vault-field-label">已忽略「保存密码提示」的站点（{ignoredHosts.length}）</span>
                  {ignoredHosts.length > 0 && (
                    <button type="button" className="ghost-btn vault-sm-btn" onClick={handleClearAllIgnoredHosts}>
                      全部恢复
                    </button>
                  )}
                </div>
                {ignoredHosts.length === 0 ? (
                  <p className="vault-empty-hint">暂无已忽略的站点。当你在网页保存提示条点击「本站不再提示」后，站点会出现在这里。</p>
                ) : (
                  <div className="vault-ignored-list">
                    {ignoredHosts.map(host => (
                      <div key={host} className="vault-ignored-row">
                        <code className="vault-code">{host}</code>
                        <button
                          type="button"
                          className="ghost-btn vault-sm-btn"
                          onClick={() => void handleRestoreIgnoredHost(host)}
                        >
                          恢复提示
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : editing ? (
            <form className="vault-form" onSubmit={handleSaveDraft}>
              <h3 className="vault-detail-heading">{editing.id ? '编辑凭证' : '新建网站凭证'}</h3>
              <label className="field-label">
                <span>站点名称</span>
                <input
                  type="text"
                  value={editing.title}
                  onChange={e => setEditing({ ...editing, title: e.target.value })}
                  placeholder="如：群晖 NAS / GitHub"
                  autoFocus
                />
              </label>
              <label className="field-label">
                <span>账号 / 邮箱</span>
                <input
                  type="text"
                  value={editing.username}
                  onChange={e => setEditing({ ...editing, username: e.target.value })}
                  placeholder="admin / user@example.com"
                />
              </label>
              <label className="field-label">
                <span>密码</span>
                <div className="vault-password-row">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={editing.password}
                    onChange={e => setEditing({ ...editing, password: e.target.value })}
                    placeholder="输入或生成强密码"
                  />
                  <button
                    type="button"
                    className="ghost-btn vault-sm-btn"
                    onClick={() => setShowPassword(v => !v)}
                  >
                    {showPassword ? '隐藏' : '显示'}
                  </button>
                  <button
                    type="button"
                    className="ghost-btn vault-sm-btn"
                    onClick={() => {
                      setEditing({ ...editing, password: generateStrongPassword({ length: 16 }) });
                      setShowPassword(true);
                    }}
                  >
                    随机生成
                  </button>
                </div>
              </label>

              <label className="field-label">
                <span>2FA / TOTP 密钥（可选，支持 Base32 或 otpauth:// 链接）</span>
                <input
                  type="text"
                  value={editing.totpSecret}
                  onChange={e => setEditing({ ...editing, totpSecret: e.target.value })}
                  placeholder="如：JBSWY3DPEHPK3PXP 或 otpauth://totp/..."
                />
                {editing.totpSecret.trim() && (() => {
                  const preview = generateTotpCode(editing.totpSecret, nowMs);
                  return preview ? (
                    <span className="vault-totp-preview">
                      实时验证码：<strong>{preview.formatted}</strong>（{preview.remainingSeconds}s 后刷新）
                    </span>
                  ) : (
                    <span className="vault-totp-preview error">密钥格式无效，请检查 Base32 字符或 otpauth:// 链接</span>
                  );
                })()}
              </label>

              <div className="vault-urls-section">
                <div className="vault-urls-header">
                  <span>关联网址（支持同服务绑定内网 IP + 外网域名）</span>
                  <button
                    type="button"
                    className="ghost-btn vault-sm-btn"
                    onClick={() => setEditing({ ...editing, urls: [...editing.urls, { uri: '', match: 'default' }] })}
                  >
                    + 添加网址
                  </button>
                </div>
                {editing.urls.map((rule, idx) => (
                  <div key={idx} className="vault-url-row">
                    <input
                      type="text"
                      value={rule.uri}
                      onChange={e => {
                        const next = editing.urls.map((item, i) => (i === idx ? { ...item, uri: e.target.value } : item));
                        setEditing({ ...editing, urls: next });
                      }}
                      placeholder="https://example.com 或 http://192.168.1.10:5000"
                    />
                    <select
                      aria-label="匹配模式"
                      value={rule.match ?? 'default'}
                      onChange={e => {
                        const mode = e.target.value as VaultMatchMode;
                        const next = editing.urls.map((item, i) => (i === idx ? { ...item, match: mode } : item));
                        setEditing({ ...editing, urls: next });
                      }}
                    >
                      {(Object.keys(MATCH_MODE_LABELS) as VaultMatchMode[]).map(mode => (
                        <option key={mode} value={mode}>{MATCH_MODE_LABELS[mode]}</option>
                      ))}
                    </select>
                    {editing.urls.length > 1 && (
                      <button
                        type="button"
                        className="icon-pill-btn"
                        aria-label="移除该网址"
                        onClick={() => setEditing({ ...editing, urls: editing.urls.filter((_, i) => i !== idx) })}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <label className="field-label">
                <span>备注（可选）</span>
                <textarea
                  rows={2}
                  value={editing.notes}
                  onChange={e => setEditing({ ...editing, notes: e.target.value })}
                  placeholder="可记录安全问题、端口或双因素提示"
                />
              </label>

              {formError && <p className="form-error" role="alert">{formError}</p>}

              <div className="dialog-actions">
                <button type="button" className="ghost-btn" onClick={() => setEditing(null)}>取消</button>
                <button type="submit" className="primary-btn" disabled={busy}>保存凭证</button>
              </div>
            </form>
          ) : selectedEntry ? (
            <div className="vault-view">
              <div className="vault-view-head">
                <div>
                  <h3 className="vault-detail-heading">{selectedEntry.title}</h3>
                  <span className="vault-updated-at">
                    更新于 {new Date(selectedEntry.updatedAt).toLocaleString()}
                  </span>
                </div>
                <div className="vault-view-actions">
                  <button
                    type="button"
                    className="ghost-btn vault-sm-btn"
                    onClick={() => {
                      setEditing(entryToDraft(selectedEntry));
                      setShowPassword(false);
                      setFormError('');
                    }}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="ghost-btn vault-sm-btn danger-text"
                    onClick={() => handleDelete(selectedEntry)}
                  >
                    删除
                  </button>
                </div>
              </div>

              <div className="vault-field-card">
                <span className="vault-field-label">账号</span>
                <div className="vault-field-value-row">
                  <code className="vault-code">{selectedEntry.username || '（未填写）'}</code>
                  {selectedEntry.username && (
                    <button
                      type="button"
                      className="ghost-btn vault-sm-btn"
                      onClick={() => copyText(selectedEntry.username, '账号')}
                    >
                      复制
                    </button>
                  )}
                </div>
              </div>

              <div className="vault-field-card">
                <span className="vault-field-label">密码</span>
                <div className="vault-field-value-row">
                  <code className="vault-code">
                    {showPassword ? selectedEntry.password : '•'.repeat(Math.min(18, Math.max(8, selectedEntry.password.length)))}
                  </code>
                  <div className="vault-inline-btns">
                    <button type="button" className="ghost-btn vault-sm-btn" onClick={() => setShowPassword(v => !v)}>
                      {showPassword ? '隐藏' : '查看'}
                    </button>
                    {selectedEntry.password && (
                      <button
                        type="button"
                        className="primary-btn vault-sm-btn"
                        onClick={() => copyText(selectedEntry.password, '密码')}
                      >
                        复制密码
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {selectedEntry.totpSecret && (() => {
                const totp = generateTotpCode(selectedEntry.totpSecret, nowMs);
                if (!totp) return null;
                const pct = Math.max(0, Math.min(100, (totp.remainingSeconds / totp.period) * 100));
                const urgent = totp.remainingSeconds <= 5;
                return (
                  <div className="vault-field-card vault-totp-card">
                    <div className="vault-totp-top">
                      <span className="vault-field-label">2FA 动态验证码</span>
                      <span className={`vault-totp-timer ${urgent ? 'urgent' : ''}`}>
                        {totp.remainingSeconds}s 后刷新
                      </span>
                    </div>
                    <div className="vault-field-value-row">
                      <code className={`vault-totp-code ${urgent ? 'urgent' : ''}`}>{totp.formatted}</code>
                      <button
                        type="button"
                        className="primary-btn vault-sm-btn"
                        onClick={() => copyText(totp.code, '2FA 验证码')}
                      >
                        复制验证码
                      </button>
                    </div>
                    <div className="vault-totp-bar">
                      <div className={`vault-totp-bar-fill ${urgent ? 'urgent' : ''}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })()}

              {selectedEntry.urls.length > 0 && (
                <div className="vault-field-card">
                  <span className="vault-field-label">关联网址</span>
                  <div className="vault-uri-list">
                    {selectedEntry.urls.map((u, idx) => (
                      <div key={idx} className="vault-uri-item">
                        <a href={u.uri} target="_blank" rel="noopener noreferrer" className="vault-uri-link">
                          {u.uri}
                        </a>
                        <span className="vault-match-badge">{MATCH_MODE_LABELS[u.match ?? 'default']}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedEntry.notes && (
                <div className="vault-field-card">
                  <span className="vault-field-label">备注</span>
                  <p className="vault-notes-text">{selectedEntry.notes}</p>
                </div>
              )}

              {selectedEntry.passwordHistory && selectedEntry.passwordHistory.length > 0 && (
                <div className="vault-field-card">
                  <button
                    type="button"
                    className="vault-history-toggle"
                    onClick={() => setShowHistory(v => !v)}
                  >
                    <span>历史密码 / 冲突归档（{selectedEntry.passwordHistory.length}）</span>
                    <span>{showHistory ? '收起' : '展开'}</span>
                  </button>
                  {showHistory && (
                    <div className="vault-history-list">
                      {selectedEntry.passwordHistory.map((h, i) => (
                        <div key={i} className="vault-history-row">
                          <div>
                            <div className="vault-history-meta">
                              <span className={`vault-reason-badge ${h.reason}`}>
                                {h.reason === 'conflict' ? '冲突保留' : '历史修改'}
                              </span>
                              <span>{new Date(h.archivedAt).toLocaleString()}</span>
                            </div>
                            <code className="vault-code">{h.username ? `${h.username} · ` : ''}{h.password}</code>
                          </div>
                          <button
                            type="button"
                            className="ghost-btn vault-sm-btn"
                            onClick={() => copyText(h.password, '历史密码')}
                          >
                            复制
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="vault-empty-detail">
              <Icon name="key" size={30} />
              <p>选择左侧凭证查看详情，或点击右上角「新建」记录网站账号密码。</p>
              <p className="vault-empty-hint">
                在任意网页登录时，SpaceNav 插件也会自动提示保存并在下次一键填充。
              </p>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
