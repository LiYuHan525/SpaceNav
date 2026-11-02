import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { NavData, WallpaperRef, WallpaperSettings, WallpaperDisplaySettings } from './data';
import { acknowledgeWallpaper, sameWallpaperAsset, updateWallpaper, wallpaperAssetKey, wallpaperDestinationKey, WALLPAPER_DEFAULTS } from './wallpaperModel';
import { getWallpaperBlob, pruneWallpaperCache, putWallpaperBlob } from './wallpaperCache';
import { prepareWallpaper } from './wallpaperImage';
import { syncWallpaperAsset } from './wallpaperSync';
import { loadWebDavConfig, loadSyncStatus, loadNavigation, transactNavigation, saveLastSyncTime, saveSyncStatus, WEBDAV_CONFIG_KEY } from './storage';
import type { WebDavConfig } from './storage';
import { reconcileSyncResult, resolveWebDavUrls, syncWebDav } from './webdav';

export function useWallpaper(data: NavData, setData: Dispatch<SetStateAction<NavData>>, ready: boolean) {
  const latest = useRef(data); latest.current = data;
  const [background, setBackground] = useState<{ url: string; asset: WallpaperRef } | null>(null);
  const active = useRef<typeof background>(null);
  const [status, setStatus] = useState('');
  const [cacheRevision, setCacheRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(true);
  const tasks = useRef(new Map<string, { promise: Promise<void>; forcePublish: boolean }>());
  const selection = useRef(0);
  // Only the three display fields are buffered; image/cache work remains keyed by asset.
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
    void getWallpaperBlob(asset).then(blob => {
      if (cancelled || !blob) return;
      const url = URL.createObjectURL(blob), previous = active.current;
      active.current = { url, asset }; setBackground(active.current);
      if (previous) URL.revokeObjectURL(previous.url);
    }).catch(() => { if (!cancelled) setStatus('缓存读取失败，暂用可用背景；联网后可重试。'); });
    return () => { cancelled = true; };
  }, [ready, assetKey, cacheRevision]);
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
    const storage = (event: StorageEvent) => { if (event.key === WEBDAV_CONFIG_KEY) wake(); };
    const chromeStorage = (changes: Record<string, unknown>, area: string) => { if (area === 'local' && WEBDAV_CONFIG_KEY in changes) wake(); };
    window.addEventListener('online', wake); window.addEventListener('focus', wake); window.addEventListener('spacenav:webdav-config', wake); window.addEventListener('storage', storage);
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) chrome.storage.onChanged.addListener(chromeStorage);
    return () => { window.removeEventListener('online', wake); window.removeEventListener('focus', wake); window.removeEventListener('spacenav:webdav-config', wake); window.removeEventListener('storage', storage); if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) chrome.storage.onChanged.removeListener(chromeStorage); };
  }, []);
  const requestSync = useCallback((config: WebDavConfig, forcePublish = true, snapshot: WallpaperSettings | undefined = latest.current.preferences.wallpaper) => {
    if (!snapshot?.asset) return;
    const destination = wallpaperDestinationKey(resolveWebDavUrls(config).targetDirUrl, config.username);
    const key = `${destination}:${wallpaperAssetKey(snapshot.asset)}`;
    const existing = tasks.current.get(key);
    if (existing) { existing.forcePublish ||= forcePublish; return; }
    const task = { promise: Promise.resolve(), forcePublish };
    const work = (async () => {
      if (mounted.current) setStatus('正在同步壁纸…');
      const result = await syncWallpaperAsset(config, snapshot);
      if (result.error) { if (mounted.current) setStatus(`壁纸待同步：${result.error}`); return; }
      if (!result.uploaded) return;
      const currentConfig = await loadWebDavConfig();
      if (!currentConfig || wallpaperDestinationKey(resolveWebDavUrls(currentConfig).targetDirUrl, currentConfig.username) !== destination) return;
      const saved = await transactNavigation(value => acknowledgeWallpaper(value, result.uploaded!, destination), { skipUnchanged: true });
      if (mounted.current) { setData(value => acknowledgeWallpaper(value, result.uploaded!, destination)); setCacheRevision(v => v + 1); setStatus('壁纸已缓存并同步'); }
      const refs = [saved.preferences.wallpaper?.asset, saved.preferences.wallpaperPublished?.asset, active.current?.asset].filter((v): v is WallpaperRef => !!v);
      await pruneWallpaperCache(refs);
      // Explicit manual sync must also publish after upload when automatic sync is disabled.
      if (task.forcePublish) {
        const current = await loadNavigation(), syncStatus = await loadSyncStatus();
        const publishConfig = await loadWebDavConfig();
        if (!publishConfig || wallpaperDestinationKey(resolveWebDavUrls(publishConfig).targetDirUrl, publishConfig.username) !== destination) return;
        const synced = await syncWebDav(publishConfig, current, { mode: 'auto', lastEtag: syncStatus?.etag });
        await saveLastSyncTime(synced.timestamp); await saveSyncStatus({ lastSyncTime: synced.timestamp, status: 'success', message: synced.message, etag: synced.etag });
        if (synced.mergedData && mounted.current) setData(value => reconcileSyncResult(value, synced.mergedData!));
      }
    })().catch(error => { if (mounted.current) setStatus(`壁纸待同步：${error instanceof Error ? error.message : '请稍后重试'}`); }).finally(() => tasks.current.delete(key));
    task.promise = work; tasks.current.set(key, task);
  }, [setData]);
  useEffect(() => {
    if (!ready || !asset) return;
    let cancelled = false;
    void loadWebDavConfig().then(config => {
      if (cancelled) return;
      if (config?.autoSync && config.serverUrl && config.username) requestSync(config, false);
      else setStatus('图片已保存在本机；配置 WebDAV 后可同步。');
    }).catch(() => setStatus('无法读取同步配置，继续使用本地缓存。'));
    return () => { cancelled = true; };
  }, [ready, assetKey, retry, requestSync]);
  async function upload(file: File) {
    const generation = ++selection.current;
    const { ref, blob } = await prepareWallpaper(file);
    if (generation !== selection.current) return;
    await putWallpaperBlob(ref, blob);
    if (generation !== selection.current) return;
    setData(value => updateWallpaper(value, { asset: ref, enabled: true })); setCacheRevision(v => v + 1); setRetry(v => v + 1); setStatus('图片已缓存到本机');
    await pruneWallpaperCache([ref, latest.current.preferences.wallpaperPublished?.asset, active.current?.asset].filter((v): v is WallpaperRef => !!v));
  }
  return { settings, status, upload, requestSync, change, flushDisplay };
}
