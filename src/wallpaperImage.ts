import { wallpaperFile } from './wallpaperModel.js';
import type { WallpaperRef } from './wallpaperModel.js';

type WallpaperMime = WallpaperRef['mime'];
export const MAX_WALLPAPER_BYTES = 15 * 1024 * 1024;
const MAX_WIDTH = 2560;
const MAX_HEIGHT = 1440;
const supportedMimes: WallpaperMime[] = ['image/jpeg', 'image/png', 'image/webp'];
const extensions: Record<WallpaperMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export function wallpaperMimeFromBytes(bytes: Uint8Array): WallpaperMime | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return 'image/webp';
  return null;
}

export function wallpaperDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error('背景图片尺寸无效。');
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function assertSize(blob: Blob): void {
  if (!(blob instanceof Blob) || blob.size === 0 || blob.size > MAX_WALLPAPER_BYTES) throw new Error('请选择不超过 15 MB 的图片。');
}

async function assertSignature(blob: Blob, mime: WallpaperMime): Promise<void> {
  assertSize(blob);
  const actualMime = wallpaperMimeFromBytes(new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  if (actualMime !== mime) throw new Error('背景图片内容与文件类型不符。');
}

async function sha256(blob: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境无法校验背景图片。');
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function decodeImage(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const image = new Image();
  const url = URL.createObjectURL(blob);
  const close = () => { image.onload = null; image.onerror = null; image.src = ''; URL.revokeObjectURL(url); };
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('无法读取背景图片，请选择有效的 JPEG、PNG 或 WebP 图片。'));
      image.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close };
  } catch (error) {
    close();
    throw error;
  }
}

function canvasBlob(canvas: HTMLCanvasElement, mime: WallpaperMime, quality?: number): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    try { canvas.toBlob(resolve, mime, quality); } catch (error) { reject(error); }
  });
}

export async function prepareWallpaper(file: File | Blob): Promise<{ ref: WallpaperRef; blob: Blob }> {
  assertSize(file);
  if (!supportedMimes.includes(file.type as WallpaperMime)) throw new Error('背景图片仅支持 JPEG、PNG 和 WebP。');
  await assertSignature(file, file.type as WallpaperMime);
  const decoded = await decodeImage(file);
  let canvas: HTMLCanvasElement | undefined;
  try {
    const dimensions = wallpaperDimensions(decoded.width, decoded.height);
    canvas = document.createElement('canvas');
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前环境无法处理背景图片。');
    context.drawImage(decoded.source, 0, 0, dimensions.width, dimensions.height);
    let blob = await canvasBlob(canvas, 'image/webp', 0.86).catch(() => null);
    if (!blob || !['image/webp', 'image/png'].includes(blob.type)) blob = await canvasBlob(canvas, 'image/png');
    if (!blob || !['image/webp', 'image/png'].includes(blob.type)) throw new Error('背景图片转换失败。');
    const mime = blob.type as WallpaperMime;
    await assertSignature(blob, mime);
    const id = await sha256(blob);
    const ref: WallpaperRef = { id, version: id, mime, file: `assets/wallpapers/wallpaper-${id}.${extensions[mime]}` };
    wallpaperFile(ref);
    return { ref, blob };
  } finally {
    decoded.close();
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}

export async function validateWallpaperBlob(ref: WallpaperRef, blob: Blob): Promise<void> {
  wallpaperFile(ref);
  if (blob.type && blob.type !== 'application/octet-stream' && blob.type !== ref.mime) throw new Error('背景图片 MIME 类型不匹配。');
  await assertSignature(blob, ref.mime);
  if (await sha256(blob) !== ref.id || ref.version !== ref.id) throw new Error('背景图片校验失败。');
  const decoded = await decodeImage(blob.type === ref.mime ? blob : new Blob([blob], { type: ref.mime }));
  try { wallpaperDimensions(decoded.width, decoded.height); } finally { decoded.close(); }
}