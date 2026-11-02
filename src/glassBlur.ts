import type { NavData } from './data.js';

export const MIN_GLASS_BLUR = 0;
export const MAX_GLASS_BLUR = 24;
export const DEFAULT_GLASS_BLUR = 8;
export const STEP_GLASS_BLUR = 1;

export function sanitizeGlassBlur(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(MAX_GLASS_BLUR, Math.max(MIN_GLASS_BLUR, value)));
}

export function updateGlassBlur(data: NavData, value?: number): NavData {
  const glassBlur = sanitizeGlassBlur(value);
  if (value !== undefined && glassBlur === undefined) return data;
  if (glassBlur === data.preferences.glassBlur) return data;

  const timestamp = Math.max(
    Date.now(),
    (data.preferences.updatedAt ?? 0) + 1,
    (data.preferences.glassBlurUpdatedAt ?? 0) + 1,
  );
  const preferences = { ...data.preferences, glassBlurUpdatedAt: timestamp, updatedAt: timestamp };
  if (glassBlur === undefined) delete preferences.glassBlur;
  else preferences.glassBlur = glassBlur;
  return { ...data, preferences };
}

export function previewGlassBlur(value: number | undefined): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root) return;
  if (value === undefined) {
    delete root.dataset.panelGlassBlur;
    root.style.removeProperty('--panel-glass-blur');
  } else if (value === 0) {
    root.dataset.panelGlassBlur = '0';
    root.style.setProperty('--panel-glass-blur', '0px');
  } else {
    root.dataset.panelGlassBlur = 'custom';
    root.style.setProperty('--panel-glass-blur', `${value}px`);
  }
}
