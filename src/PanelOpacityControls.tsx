import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppTheme } from './data';
import { MIN_PANEL_OPACITY } from './panelOpacity';
import { createPanelOpacityDraft } from './panelOpacityDraft';
import './WallpaperControls.css';

function previewPanel(value: number | undefined) {
  const root = document.documentElement;
  if (value === undefined) { delete root.dataset.panelOpacityLow; delete root.dataset.panelOpacity; root.style.removeProperty('--panel-opacity'); }
  else { if (value < .6) root.dataset.panelOpacityLow = 'true'; else delete root.dataset.panelOpacityLow; root.dataset.panelOpacity = 'custom'; root.style.setProperty('--panel-opacity', String(value)); }
}

export function PanelOpacityControls({ value, revision, theme, hasWallpaper, ready, onCommit }: {
  value?: number; revision?: number; theme: AppTheme; hasWallpaper: boolean; ready: boolean;
  onCommit: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(value);
  const field = useRef<HTMLFieldSetElement>(null);
  const commit = useRef(onCommit); commit.current = onCommit;
  const buffer = useRef<ReturnType<typeof createPanelOpacityDraft> | null>(null);
  if (!buffer.current) buffer.current = createPanelOpacityDraft(value, {
    preview: next => { previewPanel(next); setDraft(next); },
    commit: next => commit.current(next),
  });
  useLayoutEffect(() => { if (ready) buffer.current!.receive(value); }, [value, revision, ready]);
  useEffect(() => {
    const flush = () => buffer.current!.flush();
    const details = field.current?.closest('details');
    const close = () => { if (!details?.open) flush(); };
    const hide = () => { if (document.visibilityState === 'hidden') flush(); };
    details?.addEventListener('toggle', close);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush, true);
    document.addEventListener('visibilitychange', hide);
    return () => {
      details?.removeEventListener('toggle', close);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush, true);
      document.removeEventListener('visibilitychange', hide);
      flush();
    };
  }, []);
  // Missing values retain the existing theme/material alpha, including wallpaper variants.
  const legacy = theme === 'warm-gray' ? 1 : theme === 'deep-indigo' ? .82 : hasWallpaper ? .72 : .62;
  const percent = Math.round((draft ?? legacy) * 100);
  return <fieldset ref={field} className="wallpaper-controls panel-opacity-controls" onBlur={() => buffer.current!.flush()} onPointerUp={() => buffer.current!.flush()} onKeyUp={() => buffer.current!.flush()}>
    <legend>主面板不透明度</legend>
    <label>背景不透明度 <output htmlFor="panel-opacity">{percent}%</output>
      <input id="panel-opacity" aria-label="主面板不透明度" type="range" min={MIN_PANEL_OPACITY * 100} max="100" step="5" value={percent} onChange={event => buffer.current!.change(Number(event.target.value) / 100)} />
    </label>
    {draft === undefined && <p className="wallpaper-help">沿用主题默认材质 · 推荐 75%</p>}
    <button type="button" className="display-reset" disabled={draft === undefined} onClick={() => { buffer.current!.change(undefined); buffer.current!.flush(); }}>恢复默认</button>
  </fieldset>;
}
