import type { NavData } from './data.js';

export const MIN_PANEL_OPACITY = 0.2;
export const MAX_PANEL_OPACITY = 1;
export const DEFAULT_PANEL_OPACITY = 0.75;

export function sanitizePanelOpacity(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(MAX_PANEL_OPACITY, Math.max(MIN_PANEL_OPACITY, value));
}

export function updatePanelOpacity(data: NavData, value?: number): NavData {
  const panelOpacity = sanitizePanelOpacity(value);
  if (value !== undefined && panelOpacity === undefined) return data;
  if (panelOpacity === data.preferences.panelOpacity) return data;

  const timestamp = Math.max(
    Date.now(),
    (data.preferences.updatedAt ?? 0) + 1,
    (data.preferences.panelOpacityUpdatedAt ?? 0) + 1,
  );
  const preferences = { ...data.preferences, panelOpacityUpdatedAt: timestamp, updatedAt: timestamp };
  if (panelOpacity === undefined) delete preferences.panelOpacity;
  else preferences.panelOpacity = panelOpacity;
  return { ...data, preferences };
}
