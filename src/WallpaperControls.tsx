import { useId, useState } from 'react';
import type { WallpaperSettings } from './wallpaperModel';
import './WallpaperControls.css';

export function WallpaperControls({ settings, status, onUpload, onChange }: {
  settings: WallpaperSettings; status: string; onUpload: (file: File) => Promise<void>;
  onChange: (patch: Partial<Omit<WallpaperSettings, 'updatedAt'>>) => void;
}) {
  const id = useId(); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  return <fieldset className="wallpaper-controls"><legend>背景图片</legend>
    <label className="wallpaper-enable"><input type="checkbox" aria-label="启用背景图片" disabled={!settings.asset} checked={settings.enabled} onChange={event => onChange({ enabled: event.target.checked })} />启用背景图片</label>
    <label className="wallpaper-file" htmlFor={id}>{busy ? '正在处理图片…' : settings.asset ? '更换图片' : '选择本地图片'}<input id={id} type="file" aria-label="选择壁纸图片" disabled={busy} accept="image/jpeg,image/png,image/webp" onChange={async event => {
      const input = event.currentTarget, file = input.files?.[0]; if (!file) return;
      setBusy(true); setError(''); try { await onUpload(file); } catch (reason) { setError(reason instanceof Error ? reason.message : '图片处理失败'); } finally { setBusy(false); input.value = ''; }
    }} /></label>
    <p className="wallpaper-help">JPEG、PNG、WebP，最大 15 MB；图片缓存在本机，使用 WebDAV 二进制同步。</p>
    <label>背景亮度 <output>{Math.round(settings.brightness * 100)}%</output><input aria-label="背景亮度" type="range" min="30" max="100" step="1" value={Math.round(settings.brightness * 100)} onChange={event => onChange({ brightness: Number(event.target.value) / 100 })} /></label>
    <label>背景模糊 <output>{settings.blur}px</output><input aria-label="背景模糊" type="range" min="0" max="24" step="1" value={settings.blur} onChange={event => onChange({ blur: Number(event.target.value) })} /></label>
    <label>遮罩强度 <output>{Math.round(settings.overlay * 100)}%</output><input aria-label="遮罩强度" type="range" min="0" max="80" step="1" value={Math.round(settings.overlay * 100)} onChange={event => onChange({ overlay: Number(event.target.value) / 100 })} /></label>
    <button type="button" className="display-reset" disabled={!settings.enabled} onClick={() => onChange({ enabled: false })}>恢复主题默认背景</button>
    {status && <p className="wallpaper-help" role="status">{status}</p>}{error && <p className="error" role="alert">{error}</p>}
  </fieldset>;
}
