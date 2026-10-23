import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ComponentProps } from 'react';
import { DisplaySettings } from './DisplaySettings';
import { Icon } from './Icon';

export function DisplaySettingsPopover({ anchor, onClose, ...settings }: ComponentProps<typeof DisplaySettings> & {
  anchor: HTMLElement;
  onClose: (restoreFocus?: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  useLayoutEffect(() => {
    function place() {
      if (!ref.current || !anchor.isConnected) { onClose(false); return; }
      const rect = anchor.getBoundingClientRect();
      const panel = ref.current.getBoundingClientRect();
      const below = rect.bottom + 8;
      const top = below + panel.height <= window.innerHeight - 8 ? below : rect.top - panel.height - 8;
      const next = { left: Math.max(8, Math.min(rect.left, window.innerWidth - panel.width - 8)), top: Math.max(8, Math.min(top, window.innerHeight - panel.height - 8)) };
      setPosition(previous => previous.left === next.left && previous.top === next.top ? previous : next);
    }
    place();
    const observer = new ResizeObserver(place);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor, onClose]);
  useLayoutEffect(() => { ref.current?.querySelector('select')?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !ref.current?.contains(event.target) && !anchor.contains(event.target)) onClose(false);
    }
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose(); }
      if (event.key !== 'Tab' || !ref.current) return;
      const controls = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled),select')];
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', key, true); };
  }, [anchor, onClose]);
  return createPortal(<div ref={ref} className="display-popover" role="dialog" aria-label={`${settings.label} 展示设置`} style={position}>
    <div className="display-popover-heading"><strong>展示设置</strong><button type="button" className="icon-button" aria-label="关闭展示设置" onClick={() => onClose()}><Icon name="close" size={16} /></button></div>
    <DisplaySettings {...settings} />
    <p className="display-help">列数是上限，窄窗口会自动减少。列表参数仅在列表模式生效。</p>
  </div>, document.body);
}
