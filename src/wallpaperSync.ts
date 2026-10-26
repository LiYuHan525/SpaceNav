import type { WallpaperRef, WallpaperSettings } from './data.js';
import type { WebDavConfig } from './storage.js';
import { getWallpaperBlob, isWallpaperUploaded, markWallpaperUploaded, putWallpaperBlob } from './wallpaperCache.js';
import { MAX_WALLPAPER_BYTES, validateWallpaperBlob } from './wallpaperImage.js';
import { sanitizeWallpaper, wallpaperAssetKey, wallpaperDestinationKey, wallpaperFile } from './wallpaperModel.js';
import { encodeBasicAuth, resolveWebDavUrls } from './webdav.js';

const TRANSFER_TIMEOUT_MS = 20_000;
const fallbackLocks = new Map<string, Promise<unknown>>();

async function withTransferTimeout<T>(transfer: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TRANSFER_TIMEOUT_MS);
  try {
    const result = await transfer(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('壁纸同步超时，请稍后重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function assertTransferResponse(response: Response, action: '上传' | '下载'): void {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) throw new Error('WebDAV 认证失败，请检查账号密码。');
  throw new Error(`壁纸${action}失败: HTTP ${response.status}`);
}

export async function uploadWallpaper(config: WebDavConfig, ref: WallpaperRef, blob: Blob): Promise<void> {
  const file = wallpaperFile(ref);
  const urls = resolveWebDavUrls(config);
  const target = new URL(file, urls.targetDirUrl).toString();
  const auth = encodeBasicAuth(config.username, config.password);
  await validateWallpaperBlob(ref, blob);

  await withTransferTimeout(async signal => {
    const headers = { Authorization: `Basic ${auth}`, 'Content-Type': ref.mime };
    const put = () => fetch(target, { method: 'PUT', headers, body: blob, signal });
    let response = await put();
    if (response.status === 404 || response.status === 409) {
      for (const directory of [urls.targetDirUrl, new URL('assets/', urls.targetDirUrl).toString(), new URL('assets/wallpapers/', urls.targetDirUrl).toString()]) {
        const created = await fetch(directory, { method: 'MKCOL', headers: { Authorization: `Basic ${auth}` }, signal });
        if (created.status === 401 || created.status === 403) assertTransferResponse(created, '上传');
      }
      response = await put();
    }
    assertTransferResponse(response, '上传');
  });
}

async function readWallpaperResponse(response: Response): Promise<Blob> {
  if (Number(response.headers.get('Content-Length')) > MAX_WALLPAPER_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('背景图片超过 15 MB 限制。');
  }
  const chunks: BlobPart[] = [];
  const reader = response.body?.getReader();
  let size = 0;
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_WALLPAPER_BYTES) {
          void reader.cancel().catch(() => undefined);
          throw new Error('背景图片超过 15 MB 限制。');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  return new Blob(chunks, { type: response.headers.get('Content-Type') ?? '' });
}

export async function downloadWallpaper(config: WebDavConfig, ref: WallpaperRef): Promise<Blob> {
  const file = wallpaperFile(ref);
  const urls = resolveWebDavUrls(config);
  const target = new URL(file, urls.targetDirUrl).toString();
  const auth = encodeBasicAuth(config.username, config.password);
  return withTransferTimeout(async signal => {
    const response = await fetch(target, {
      method: 'GET',
      headers: { Authorization: `Basic ${auth}` },
      cache: 'no-cache',
      signal,
    });
    assertTransferResponse(response, '下载');
    const blob = await readWallpaperResponse(response);
    await validateWallpaperBlob(ref, blob);
    return blob.type === ref.mime ? blob : new Blob([blob], { type: ref.mime });
  });
}

export interface WallpaperSyncDependencies {
  getWallpaperBlob: typeof getWallpaperBlob;
  putWallpaperBlob: typeof putWallpaperBlob;
  isWallpaperUploaded: typeof isWallpaperUploaded;
  markWallpaperUploaded: typeof markWallpaperUploaded;
  uploadWallpaper: typeof uploadWallpaper;
  downloadWallpaper: typeof downloadWallpaper;
}

async function withWallpaperLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks) return locks.request<Promise<T>>(key, { mode: 'exclusive' }, work).then(result => result);

  const pending = (fallbackLocks.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  fallbackLocks.set(key, pending);
  try {
    return await pending;
  } finally {
    if (fallbackLocks.get(key) === pending) fallbackLocks.delete(key);
  }
}

// The returned snapshot is acknowledged by the caller after checking current state.
// Binary transfer never writes navigation metadata or waits for JSON sync.
export async function syncWallpaperAsset(
  config: WebDavConfig,
  settings: WallpaperSettings,
  dependencies: Partial<WallpaperSyncDependencies> = {},
): Promise<{ uploaded?: WallpaperSettings; error?: string }> {
  try {
    const snapshot = sanitizeWallpaper(settings);
    if (!snapshot?.asset) return {};
    const ref = snapshot.asset;
    const destination = wallpaperDestinationKey(resolveWebDavUrls(config).targetDirUrl, config.username);
    const deps = { getWallpaperBlob, putWallpaperBlob, isWallpaperUploaded, markWallpaperUploaded, uploadWallpaper, downloadWallpaper, ...dependencies };
    const key = `spacenav:wallpaper:${destination}:${wallpaperAssetKey(ref)}`;

    return await withWallpaperLock(key, async () => {
      const cached = await deps.getWallpaperBlob(ref);
      if (cached) {
        // Recheck after acquiring the lock: another tab may have finished the PUT.
        if (!await deps.isWallpaperUploaded(ref, destination)) {
          await deps.uploadWallpaper(config, ref, cached);
          await deps.markWallpaperUploaded(ref, destination);
        }
      } else {
        const downloaded = await deps.downloadWallpaper(config, ref);
        await deps.putWallpaperBlob(ref, downloaded);
        await deps.markWallpaperUploaded(ref, destination);
      }
      return { uploaded: snapshot };
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : '壁纸同步失败，请稍后重试。' };
  }
}