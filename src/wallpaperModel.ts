import type { NavData } from './data.js';

export interface WallpaperRef { id: string; version: string; file: string; mime: 'image/webp' | 'image/png' | 'image/jpeg' }
export type WallpaperFit = 'cover' | 'contain';
export interface WallpaperDisplaySettings { fit: WallpaperFit; positionX: number; positionY: number }
export interface WallpaperSettings extends WallpaperDisplaySettings { enabled: boolean; asset?: WallpaperRef; brightness: number; blur: number; overlay: number; updatedAt: number }
export const WALLPAPER_DEFAULTS: WallpaperSettings = { enabled: false, fit: 'cover', positionX: 50, positionY: 50, brightness: .75, blur: 6, overlay: .3, updatedAt: 0 };
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const number = (v: unknown, fallback: number, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
export function wallpaperFile(ref: WallpaperRef): string {
  const ext = ref.mime === 'image/webp' ? 'webp' : ref.mime === 'image/png' ? 'png' : ref.mime === 'image/jpeg' ? 'jpg' : undefined;
  if (!ext || !/^[a-f0-9]{64}$/.test(ref.id) || ref.version !== ref.id) throw new Error('壁纸资源标识无效。');
  const file = `assets/wallpapers/wallpaper-${ref.id}.${ext}`;
  if (ref.file !== file) throw new Error('壁纸路径必须位于固定壁纸目录。');
  return file;
}
export const wallpaperAssetKey = (ref: WallpaperRef) => `${ref.id}:${ref.version}`;
// Local-only destination identity: account switches must not reuse upload acknowledgements.
export const wallpaperDestinationKey = (root: string, username: string) => `${root}|${encodeURIComponent(username)}`;
export const sameWallpaperAsset = (a?: WallpaperRef, b?: WallpaperRef) => !a && !b || !!a && !!b && a.id === b.id && a.version === b.version && a.file === b.file && a.mime === b.mime;
export function sanitizeWallpaper(value: unknown): WallpaperSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = object(value); let asset: WallpaperRef | undefined;
  if (raw.asset) {
    const v = object(raw.asset);
    const candidate = { id: v.id, version: v.version, file: v.file, mime: v.mime } as WallpaperRef;
    try { wallpaperFile(candidate); asset = candidate; } catch { /* Invalid remote paths never reach fetch. */ }
  }
  return { enabled: raw.enabled === true && !!asset, ...(asset ? { asset } : {}), fit: raw.fit === 'contain' ? 'contain' : 'cover', positionX: number(raw.positionX, 50, 0, 100), positionY: number(raw.positionY, 50, 0, 100), brightness: number(raw.brightness, .75, .3, 1), blur: number(raw.blur, 6, 0, 24), overlay: number(raw.overlay, .3, 0, .8), updatedAt: number(raw.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER) };
}
type Prefs = NavData['preferences'];
type WallpaperPrefs = Pick<Prefs, 'wallpaper' | 'wallpaperPublished' | 'wallpaperDestination'>;
export function safePublishedWallpaper(prefs: Prefs): WallpaperSettings | undefined {
  const current = sanitizeWallpaper(prefs.wallpaper), published = sanitizeWallpaper(prefs.wallpaperPublished);
  if (!current) return published;
  if (!current.asset || sameWallpaperAsset(current.asset, published?.asset)) return current;
  // Disabling is safe immediately, even while a replacement image is pending.
  if (!current.enabled) return { ...current, ...(published?.asset ? { asset: published.asset } : { asset: undefined }) };
  return published;
}
function pending(prefs: Prefs) { return !!prefs.wallpaper?.asset && !sameWallpaperAsset(prefs.wallpaper.asset, prefs.wallpaperPublished?.asset); }
export function mergeWallpaperPreferences(local: Prefs, remote?: { wallpaper?: WallpaperSettings }): WallpaperPrefs {
  const own = sanitizeWallpaper(local.wallpaper), incoming = sanitizeWallpaper(remote?.wallpaper), published = sanitizeWallpaper(local.wallpaperPublished);
  const wallpaper = !incoming || own && (own.updatedAt > incoming.updatedAt || own.updatedAt === incoming.updatedAt && pending(local)) ? own : incoming;
  const safe = !incoming || published && published.updatedAt > incoming.updatedAt ? published : incoming;
  return { ...(wallpaper ? { wallpaper } : {}), ...(safe ? { wallpaperPublished: safe } : {}), ...(local.wallpaperDestination ? { wallpaperDestination: local.wallpaperDestination } : {}) };
}
export function retainWallpaper(current: NavData, incoming: NavData): NavData {
  const own = current.preferences.wallpaper, next = incoming.preferences.wallpaper;
  const safe = current.preferences.wallpaperDestination === incoming.preferences.wallpaperDestination ? current.preferences.wallpaperPublished : undefined;
  const published = incoming.preferences.wallpaperPublished;
  const keepCurrent = !!own && (!next || own.updatedAt > next.updatedAt || own.updatedAt === next.updatedAt && pending(current.preferences));
  // An old JSON response may arrive after the image PUT was acknowledged.
  const keepPublished = !!safe && (!published || safe.updatedAt > published.updatedAt);
  if (!keepCurrent && !keepPublished) return incoming;
  return { ...incoming, preferences: { ...incoming.preferences, ...(keepCurrent ? { wallpaper: own } : {}), ...(keepPublished ? { wallpaperPublished: safe } : {}), updatedAt: Math.max(current.preferences.updatedAt ?? 0, incoming.preferences.updatedAt ?? 0) } };
}
export function updateWallpaper(data: NavData, patch: Partial<Omit<WallpaperSettings, 'updatedAt'>>): NavData {
  const before = sanitizeWallpaper(data.preferences.wallpaper) ?? WALLPAPER_DEFAULTS;
  const next = sanitizeWallpaper({ ...before, ...patch })!;
  if (JSON.stringify(next) === JSON.stringify(before)) return data;
  next.updatedAt = Math.max(Date.now(), (data.preferences.updatedAt ?? 0) + 1, before.updatedAt + 1);
  const published = sameWallpaperAsset(next.asset, data.preferences.wallpaperPublished?.asset) ? next : data.preferences.wallpaperPublished;
  return { ...data, preferences: { ...data.preferences, wallpaper: next, ...(published ? { wallpaperPublished: published } : {}), updatedAt: next.updatedAt } };
}
export function acknowledgeWallpaper(data: NavData, snapshot: WallpaperSettings, destination: string): NavData {
  const current = data.preferences.wallpaper;
  const uploaded = current && sameWallpaperAsset(current.asset, snapshot.asset) ? current : snapshot;
  const old = data.preferences.wallpaperDestination === destination ? data.preferences.wallpaperPublished : undefined;
  const wallpaperPublished = old && old.updatedAt > uploaded.updatedAt ? old : uploaded;
  if (data.preferences.wallpaperDestination === destination && JSON.stringify(old) === JSON.stringify(wallpaperPublished)) return data;
  return { ...data, preferences: { ...data.preferences, wallpaperPublished, wallpaperDestination: destination } };
}
