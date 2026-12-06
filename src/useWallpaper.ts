import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { NavData, WallpaperRef, WallpaperSettings, WallpaperDisplaySettings } from './data';
import {
  acknowledgeWallpaper,
  sameWallpaperAsset,
  updateWallpaper,
  wallpaperAssetKey,
  wallpaperDestinationKey,
  WALLPAPER_DEFAULTS,
} from './wallpaperModel';
import {
  getWallpaperBlob,
  isWallpaperUploaded,
  markWallpaperUploaded,
  pruneWallpaperCache,
  putWallpaperBlob,
} from './wallpaperCache';
import { prepareWallpaper } from './wallpaperImage';
import {
  downloadWallpaperFromServer,
  isServerMode,
  normalizeServerUrl,
  uploadWallpaperToServer,
} from './apiClient';
import {
  loadServerConnection,
  SERVER_CONNECTION_KEY,
  transactNavigation,
} from './storage';

export function useWallpaper(data: NavData, setData: Dispatch<SetStateAction<NavData>>, ready: boolean) {
  const latest = useRef(data); latest.current = data;
  const [background, setBackground] = useState<{ url: string; asset: WallpaperRef } | null>(null);
  const active = useRef<typeof background>(null);
  const [status, setStatus] = useState('');
  const [cacheRevision, setCacheRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(true);
  const tasks = useRef(new Map<string, Promise<void>>());
  const selection = useRef(0);

  const pendingDisplay = useRef<Partial<WallpaperDisplaySettings>>({});
  const displayTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushDisplay = useCallback(() => {
    clearTimeout(displayTimer.current);
    const patch = pendingDisplay.current;
    pendingDisplay.current = {};
    if (Object.keys(patch).length) setData(value => updateWallpaper(value, patch));
  }, [setData]);

  const change = useCallback((patch: Parameters<typeof updateWallpaper>[1]) => {
    if ('fit' in patch || 'positionX' in patch || 'positionY' in patch) {
      pendingDisplay.current = { ...pendingDisplay.current, ...patch };
      const root = document.documentElement;
      if (patch.fit !== undefined) { root.dataset.wallpaperFit = patch.fit; root.style.setProperty('--wallpaper-fit', patch.fit); }
      if (patch.positionX !== undefined) root.style.setProperty('--wallpaper-position-x', `${patch.positionX}%`);
      if (patch.positionY !== undefined) root.style.setProperty('--wallpaper-position-y', `${patch.positionY}%`);
      clearTimeout(displayTimer.current);
      displayTimer.current = setTimeout(flushDisplay, 200);
    } else setData(value => updateWallpaper(value, patch));
  }, [setData, flushDisplay]);

  useEffect(() => {
    window.addEventListener('pagehide', flushDisplay);
    return () => {
      window.removeEventListener('pagehide', flushDisplay);
      clearTimeout(displayTimer.current);
      const patch = pendingDisplay.current;
      if (Object.keys(patch).length) setData(value => updateWallpaper(value, patch));
    };
  }, [flushDisplay, setData]);

  const settings = { ...WALLPAPER_DEFAULTS, ...data.preferences.wallpaper, ...pendingDisplay.current };
  const asset = settings.asset;
  const assetKey = asset ? wallpaperAssetKey(asset) : '';

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (active.current) URL.revokeObjectURL(active.current.url); active.current = null; };
  }, []);

  useEffect(() => {
    if (!ready || !asset || sameWallpaperAsset(active.current?.asset, asset)) return;
    let cancelled = false;
    void (async () => {
      let blob = await getWallpaperBlob(asset).catch(() => null);
      if (!blob) {
        if (isServerMode()) {
          blob = await downloadWallpaperFromServer(asset);
          await putWallpaperBlob(asset, blob).catch(() => undefined);
        } else {
          const conn = await loadServerConnection().catch(() => null);
          if (conn) {
            const baseUrl = normalizeServerUrl(conn.serverUrl);
            blob = await downloadWallpaperFromServer(asset, { serverUrl: baseUrl, token: conn.token });
            await putWallpaperBlob(asset, blob).catch(() => undefined);
            await markWallpaperUploaded(asset, wallpaperDestinationKey(baseUrl, conn.username)).catch(() => undefined);
          }
        }
      }
      if (cancelled || !blob) return;
      const url = URL.createObjectURL(blob), previous = active.current;
      active.current = { url, asset }; setBackground(active.current);
      if (previous) URL.revokeObjectURL(previous.url);
    })().catch(() => { if (!cancelled) setStatus('缓存读取失败，暂用可用背景；联网后可重试。'); });
    return () => { cancelled = true; };
  }, [ready, assetKey, cacheRevision, retry]);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.enabled && background) {
      root.dataset.wallpaperFit = settings.fit;
      root.dataset.wallpaper = 'true';
      root.style.setProperty('--wallpaper-image', `url("${background.url}")`);
      root.style.setProperty('--wallpaper-brightness', String(settings.brightness));
      root.style.setProperty('--app-bg-blur', `${settings.blur}px`);
      root.style.setProperty('--wallpaper-overlay', String(settings.overlay));
      root.style.setProperty('--wallpaper-fit', settings.fit);
      root.style.setProperty('--wallpaper-position-x', `${settings.positionX}%`);
      root.style.setProperty('--wallpaper-position-y', `${settings.positionY}%`);
    } else {
      root.dataset.wallpaper = 'false';
      delete root.dataset.wallpaperFit;
      for (const key of ['--wallpaper-image', '--wallpaper-brightness', '--app-bg-blur', '--wallpaper-overlay', '--wallpaper-fit', '--wallpaper-position-x', '--wallpaper-position-y']) {
        root.style.removeProperty(key);
      }
    }
  }, [background, settings.enabled, settings.brightness, settings.blur, settings.overlay, settings.fit, settings.positionX, settings.positionY]);

  useEffect(() => {
    return () => {
      const root = document.documentElement;
      delete root.dataset.wallpaper;
      delete root.dataset.wallpaperFit;
      for (const key of ['--wallpaper-image', '--wallpaper-brightness', '--app-bg-blur', '--wallpaper-overlay', '--wallpaper-fit', '--wallpaper-position-x', '--wallpaper-position-y']) {
        root.style.removeProperty(key);
      }
    };
  }, []);

  useEffect(() => {
    const wake = () => setRetry(v => v + 1);
    const storage = (event: StorageEvent) => { if (event.key === SERVER_CONNECTION_KEY) wake(); };
    const chromeStorage = (changes: Record<string, unknown>, area: string) => { if (area === 'local' && SERVER_CONNECTION_KEY in changes) wake(); };
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('spacenav:server-connection', wake);
    window.addEventListener('storage', storage);
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) chrome.storage.onChanged.addListener(chromeStorage);
    return () => {
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('spacenav:server-connection', wake);
      window.removeEventListener('storage', storage);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) chrome.storage.onChanged.removeListener(chromeStorage);
    };
  }, []);

  const syncWithServer = useCallback((snapshot: WallpaperSettings | undefined = latest.current.preferences.wallpaper) => {
    if (!snapshot?.asset || isServerMode()) return;
    const ref = snapshot.asset;
    const taskKey = wallpaperAssetKey(ref);
    if (tasks.current.has(taskKey)) return;

    const work = (async () => {
      const conn = await loadServerConnection();
      if (!conn) {
        if (mounted.current) setStatus('图片已保存在本机；连接服务端后可多端同步。');
        return;
      }
      const baseUrl = normalizeServerUrl(conn.serverUrl);
      const destination = wallpaperDestinationKey(baseUrl, conn.username);
      const overrideConn = { serverUrl: baseUrl, token: conn.token };

      if (mounted.current) setStatus('正在同步壁纸至服务端…');
      const cached = await getWallpaperBlob(ref);
      if (cached) {
        if (!await isWallpaperUploaded(ref, destination)) {
          await uploadWallpaperToServer(ref, cached, overrideConn);
          await markWallpaperUploaded(ref, destination);
        }
      } else {
        const downloaded = await downloadWallpaperFromServer(ref, overrideConn);
        await putWallpaperBlob(ref, downloaded);
        await markWallpaperUploaded(ref, destination);
      }

      await transactNavigation(value => acknowledgeWallpaper(value, snapshot, destination), { skipUnchanged: true });
      if (mounted.current) {
        setData(value => acknowledgeWallpaper(value, snapshot, destination));
        setCacheRevision(v => v + 1);
        setStatus('壁纸已缓存在本机并与服务端同步');
      }
      const refs = [latest.current.preferences.wallpaper?.asset, latest.current.preferences.wallpaperPublished?.asset, active.current?.asset]
        .filter((v): v is WallpaperRef => !!v);
      await pruneWallpaperCache(refs);
    })()
      .catch(error => {
        if (mounted.current) setStatus(`壁纸待同步：${error instanceof Error ? error.message : '请稍后重试'}`);
      })
      .finally(() => tasks.current.delete(taskKey));

    tasks.current.set(taskKey, work);
  }, [setData]);

  useEffect(() => {
    if (!ready || !asset) return;
    if (isServerMode()) {
      setStatus('壁纸已保存到服务器');
      return;
    }
    syncWithServer(settings);
  }, [ready, assetKey, retry, syncWithServer]);

  async function upload(file: File) {
    const generation = ++selection.current;
    const { ref, blob } = await prepareWallpaper(file);
    if (generation !== selection.current) return;
    await putWallpaperBlob(ref, blob).catch(() => undefined);
    if (generation !== selection.current) return;

    if (isServerMode()) {
      setStatus('正在上传壁纸至服务器…');
      await uploadWallpaperToServer(ref, blob);
      if (generation !== selection.current) return;
    } else {
      const conn = await loadServerConnection().catch(() => null);
      if (conn) {
        try {
          setStatus('正在上传壁纸至服务器…');
          const baseUrl = normalizeServerUrl(conn.serverUrl);
          await uploadWallpaperToServer(ref, blob, { serverUrl: baseUrl, token: conn.token });
          await markWallpaperUploaded(ref, wallpaperDestinationKey(baseUrl, conn.username));
        } catch {
          // Keep offline cache; will retry on reconnect
        }
      }
    }

    setData(value => updateWallpaper(value, { asset: ref, enabled: true }));
    setCacheRevision(v => v + 1);
    setRetry(v => v + 1);
    setStatus(isServerMode() ? '壁纸已保存到服务器' : '壁纸已缓存在本机');
    await pruneWallpaperCache(
      [ref, latest.current.preferences.wallpaperPublished?.asset, active.current?.asset].filter((v): v is WallpaperRef => !!v),
    ).catch(() => undefined);
  }

  return { settings, status, upload, syncWithServer, change, flushDisplay };
}
