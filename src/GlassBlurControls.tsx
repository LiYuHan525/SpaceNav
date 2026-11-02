import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DEFAULT_GLASS_BLUR, MAX_GLASS_BLUR, MIN_GLASS_BLUR, STEP_GLASS_BLUR, previewGlassBlur } from './glassBlur';
import { createGlassBlurDraft } from './glassBlurDraft';
import './WallpaperControls.css';

export { previewGlassBlur };

export function GlassBlurControls({ value, revision, ready, onCommit }: {
  value?: number;
  revision?: number;
  ready: boolean;
  onCommit: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(value);
  const field = useRef<HTMLFieldSetElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const buffer = useRef<ReturnType<typeof createGlassBlurDraft> | null>(null);
  if (!buffer.current) {
    buffer.current = createGlassBlurDraft(value, {
      preview: next => {
        previewGlassBlur(next);
        setDraft(next);
      },
      commit: next => commit.current(next),
    });
  }

  useLayoutEffect(() => {
    if (ready) buffer.current!.receive(value);
  }, [value, revision, ready]);

  useEffect(() => {
    const flush = () => buffer.current!.flush();
    const details = field.current?.closest('details');
    const close = () => {
      if (!details?.open) flush();
    };
    const hide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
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

  const blur = draft ?? DEFAULT_GLASS_BLUR;
  return (
    <fieldset
      ref={field}
      className="wallpaper-controls glass-blur-controls"
      onBlur={() => buffer.current!.flush()}
      onPointerUp={() => buffer.current!.flush()}
      onKeyUp={() => buffer.current!.flush()}
    >
      <legend>玻璃模糊</legend>
      <label>
        玻璃模糊 <output htmlFor="glass-blur">{blur}px</output>
        <input
          id="glass-blur"
          aria-label="玻璃模糊"
          type="range"
          min={MIN_GLASS_BLUR}
          max={MAX_GLASS_BLUR}
          step={STEP_GLASS_BLUR}
          value={blur}
          onChange={event => buffer.current!.change(Number(event.target.value))}
        />
      </label>
      {draft === undefined && <p className="wallpaper-help">沿用默认材质 · 推荐 8px</p>}
      <button
        type="button"
        className="display-reset"
        disabled={draft === undefined}
        onClick={() => {
          buffer.current!.change(undefined);
          buffer.current!.flush();
        }}
      >
        恢复默认
      </button>
    </fieldset>
  );
}
