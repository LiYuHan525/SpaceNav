import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Icon } from './Icon';
import {
  DEFAULT_SERVER_URL,
  fetchServerNavigation,
  loginServer,
  normalizeServerUrl,
  registerServer,
  requestServerPermission,
  setActiveRemoteConnection,
  type PublicUser,
} from './apiClient';
import { migrateData } from './model';
import { saveLastSyncTime, saveNavigation, saveServerConnection, saveSyncStatus } from './storage';
import { syncVaultWithServer } from './vaultClient';

const LAST_SERVER_URL_KEY = 'spacenav_last_server_url';

export interface LockScreenProps {
  initialized: boolean;
  allowRegistration: boolean;
  extensionMode?: boolean;
  onUnlocked: (user: PublicUser | null) => void;
}

export function LockScreen({ initialized, allowRegistration, extensionMode = false, onUnlocked }: LockScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>(() => (!extensionMode && !initialized ? 'register' : 'login'));
  const [serverUrl, setServerUrl] = useState(() => {
    if (!extensionMode) return '';
    try {
      return localStorage.getItem(LAST_SERVER_URL_KEY) || DEFAULT_SERVER_URL;
    } catch {
      return DEFAULT_SERVER_URL;
    }
  });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const serverUrlRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!extensionMode) {
      setMode(initialized ? 'login' : 'register');
    }
  }, [initialized, extensionMode]);

  useEffect(() => {
    if (extensionMode && !serverUrl.trim()) {
      serverUrlRef.current?.focus({ preventScroll: true });
    } else {
      usernameRef.current?.focus({ preventScroll: true });
    }
  }, [mode, extensionMode]);

  const isFirstSetup = !extensionMode && !initialized;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (!trimmedUser || !password.trim() || busy) return;

    if (extensionMode && !serverUrl.trim()) {
      setError('请先填写 SpaceNav 服务端地址（如 https://nav.example.com 或 http://192.168.1.10:3002）。');
      return;
    }

    if (mode === 'register') {
      if (trimmedUser.length < 2) {
        setError('用户名至少需要 2 个字符。');
        return;
      }
      if (password.trim().length < 4) {
        setError('密码长度至少为 4 位。');
        return;
      }
      if (password !== confirmPassword) {
        setError('两次输入的密码不一致。');
        return;
      }
    }

    setBusy(true);
    setError('');
    try {
      if (extensionMode) {
        let normalizedUrl: string;
        try {
          normalizedUrl = normalizeServerUrl(serverUrl);
        } catch (err) {
          setError(err instanceof Error ? err.message : '服务端地址格式不正确。');
          return;
        }

        const granted = await requestServerPermission(normalizedUrl);
        if (!granted) {
          setError('需要授予浏览器访问该服务端地址的权限后才能登录。');
          return;
        }

        const res =
          mode === 'register'
            ? await registerServer(trimmedUser, password, normalizedUrl)
            : await loginServer(trimmedUser, password, normalizedUrl);

        if (!res.ok || !res.token || !res.user) {
          setError(res.error || (mode === 'register' ? '注册失败，请检查服务端是否允许注册。' : '用户名或密码不正确，请重试。'));
          return;
        }

        try {
          localStorage.setItem(LAST_SERVER_URL_KEY, normalizedUrl);
        } catch {}

        const conn = {
          serverUrl: normalizedUrl,
          username: res.user.username,
          token: res.token,
          role: res.user.role,
          autoSync: true,
        };
        setActiveRemoteConnection({ serverUrl: normalizedUrl, token: res.token, username: res.user.username });
        await saveServerConnection(conn);

        // Pull user's real cloud bookmarks directly (no default demo bookmarks mixed in)
        try {
          const remote = await fetchServerNavigation({ serverUrl: normalizedUrl, token: res.token });
          const cleanNav = migrateData(remote.data);
          await saveNavigation(cleanNav);
          const now = Date.now();
          await saveLastSyncTime(now);
          await saveSyncStatus({
            lastSyncTime: now,
            status: 'success',
            message: '已登录并同步云端导航数据',
            etag: remote.etag,
          });
        } catch {
          // WorkspaceApp will retry sync on mount if initial fetch hiccups
        }

        void syncVaultWithServer().catch(() => undefined);

        setPassword('');
        setConfirmPassword('');
        onUnlocked(res.user);
        return;
      }

      const res =
        mode === 'register'
          ? await registerServer(trimmedUser, password)
          : await loginServer(trimmedUser, password);
      if (res.ok) {
        setPassword('');
        setConfirmPassword('');
        onUnlocked(res.user ?? null);
      } else {
        setError(res.error || (mode === 'register' ? '注册失败，请重试。' : '用户名或密码不正确，请重试。'));
      }
    } catch {
      setError('连接服务器失败，请检查服务端地址、网络或服务状态。');
    } finally {
      setBusy(false);
    }
  }

  const inputStyle = {
    width: '100%',
    padding: '10px 14px',
    borderRadius: '10px',
    border: '1px solid var(--border, rgba(255, 255, 255, 0.14))',
    background: 'rgba(0, 0, 0, 0.2)',
    color: 'var(--text, #E4ECEA)',
    fontSize: '14px',
    outline: 'none',
    boxSizing: 'border-box' as const,
  };

  const labelStyle = {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '6px',
    fontSize: '13px',
    color: 'var(--muted, #95A7A4)',
  };

  return (
    <div
      className="spacenav-lock-screen"
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
    >
      <form
        onSubmit={handleSubmit}
        style={{
          width: '100%',
          maxWidth: '410px',
          padding: '28px 24px',
          borderRadius: '20px',
          background: 'var(--panel, rgba(24, 34, 38, 0.82))',
          border: '1px solid var(--border, rgba(255, 255, 255, 0.12))',
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.32)',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              background: 'rgba(120, 184, 173, 0.16)',
              color: 'var(--accent, #78B8AD)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="lock" size={22} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 600, color: 'var(--text, #E4ECEA)' }}>
              {extensionMode
                ? mode === 'register'
                  ? '注册并连接 SpaceNav 服务端'
                  : '欢迎使用 SpaceNav'
                : isFirstSetup
                  ? '初始化 SpaceNav 管理员'
                  : mode === 'register'
                    ? '注册 SpaceNav 账号'
                    : 'SpaceNav 登录'}
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: 'var(--muted, #95A7A4)' }}>
              {extensionMode
                ? '请先登录你的 SpaceNav 服务端账号，同步专属书签、图标与加密密码库'
                : isFirstSetup
                  ? '创建首个管理员账号后即可开始使用（若存在历史数据将自动继承）'
                  : mode === 'register'
                    ? '每个用户拥有独立书签、分组与壁纸空间'
                    : '输入用户名与密码进入你的专属导航空间'}
            </p>
          </div>
        </div>

        {extensionMode && (
          <label style={labelStyle}>
            <span>服务端地址</span>
            <input
              ref={serverUrlRef}
              type="text"
              value={serverUrl}
              onChange={e => setServerUrl(e.target.value)}
              placeholder={`例如：${DEFAULT_SERVER_URL}`}
              autoComplete="url"
              disabled={busy}
              style={inputStyle}
            />
          </label>
        )}

        <label style={labelStyle}>
          <span>用户名</span>
          <input
            ref={usernameRef}
            type="text"
            value={username}
            onChange={e => setUsername(e.target.value)}
            placeholder="例如：admin"
            autoComplete="username"
            disabled={busy}
            style={inputStyle}
          />
        </label>

        <label style={labelStyle}>
          <span>密码</span>
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            placeholder={mode === 'register' ? '至少 4 位密码…' : '请输入密码…'}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            disabled={busy}
            style={inputStyle}
          />
        </label>

        {mode === 'register' && (
          <label style={labelStyle}>
            <span>确认密码</span>
            <input
              type="password"
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              placeholder="再次输入密码…"
              autoComplete="new-password"
              disabled={busy}
              style={inputStyle}
            />
          </label>
        )}

        {error && (
          <div
            role="alert"
            style={{
              fontSize: '12.5px',
              padding: '8px 12px',
              borderRadius: '8px',
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              color: '#fca5a5',
            }}
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          className="button primary"
          disabled={
            busy
            || (extensionMode && !serverUrl.trim())
            || !username.trim()
            || !password.trim()
            || (mode === 'register' && !confirmPassword.trim())
          }
          style={{
            width: '100%',
            padding: '11px 16px',
            borderRadius: '10px',
            fontWeight: 600,
            justifyContent: 'center',
          }}
        >
          {busy
            ? '正在连接登录…'
            : extensionMode
              ? mode === 'register'
                ? '连接并注册登录'
                : '连接并登录'
              : isFirstSetup
                ? '创建管理员并进入'
                : mode === 'register'
                  ? '注册并登录'
                  : '登录进入'}
        </button>

        {(extensionMode || (initialized && allowRegistration)) && (
          <div style={{ display: 'flex', justifyContent: 'center', fontSize: '12.5px', color: 'var(--muted, #95A7A4)' }}>
            {mode === 'login' ? (
              <button
                type="button"
                className="button-link-subtle"
                onClick={() => { setError(''); setMode('register'); }}
                style={{ background: 'none', border: 0, color: 'var(--accent, #78B8AD)', cursor: 'pointer', padding: '2px 4px' }}
              >
                没有账号？注册新用户空间
              </button>
            ) : (
              <button
                type="button"
                className="button-link-subtle"
                onClick={() => { setError(''); setMode('login'); }}
                style={{ background: 'none', border: 0, color: 'var(--accent, #78B8AD)', cursor: 'pointer', padding: '2px 4px' }}
              >
                已有账号？返回登录
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
