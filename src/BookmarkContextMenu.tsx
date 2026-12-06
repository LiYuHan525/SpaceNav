import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './BookmarkContextMenu.css';

export type BookmarkAction =
  | 'open'
  | 'open-tab'
  | 'copy-url'
  | 'copy-username'
  | 'copy-password'
  | 'copy-totp'
  | 'add-vault'
  | 'open-vault'
  | 'edit'
  | 'duplicate'
  | 'move'
  | 'delete';

export interface BookmarkVaultMatch {
  id: string;
  title: string;
  username: string;
  hasTotp?: boolean;
}

const baseActions: { action: BookmarkAction; label: string; needsUrl?: boolean }[] = [
  { action: 'open', label: '打开网站', needsUrl: true },
  { action: 'open-tab', label: '在新标签页打开', needsUrl: true },
  { action: 'copy-url', label: '复制当前 URL', needsUrl: true },
  { action: 'edit', label: '编辑书签' },
  { action: 'duplicate', label: '复制书签' },
  { action: 'move', label: '移动到文件夹 / 分组' },
  { action: 'delete', label: '删除书签' },
];

export function BookmarkContextMenu({
  x,
  y,
  name,
  hasUrl,
  vaultMatches = [],
  onAction,
  onClose,
}: {
  x: number;
  y: number;
  name: string;
  hasUrl: boolean;
  vaultMatches?: BookmarkVaultMatch[];
  onAction: (action: BookmarkAction, entryId?: string) => void;
  onClose: (restoreFocus?: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const menu = ref.current!;
    const rect = menu.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [x, y]);

  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); }
      else if (event.key === 'Tab') onClose(true);
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    const scroll = (event: Event) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const resize = () => onClose();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [onClose]);

  const vaultMenuItems: Array<{ key: string; action: BookmarkAction; label: string; entryId?: string }> = [];
  if (vaultMatches.length === 0) {
    vaultMenuItems.push({ key: 'add-vault', action: 'add-vault', label: '记录网站密码…' });
  } else if (vaultMatches.length === 1) {
    vaultMenuItems.push(
      { key: 'copy-u', action: 'copy-username', label: '复制网站账号', entryId: vaultMatches[0].id },
      { key: 'copy-p', action: 'copy-password', label: '复制网站密码', entryId: vaultMatches[0].id },
      ...(vaultMatches[0].hasTotp
        ? [{ key: 'copy-t', action: 'copy-totp' as BookmarkAction, label: '复制 2FA 验证码', entryId: vaultMatches[0].id }]
        : []),
    );
  } else {
    const shown = vaultMatches.slice(0, 4);
    for (const m of shown) {
      const labelName = m.username || m.title;
      const shortName = labelName.length > 18 ? `${labelName.slice(0, 17)}…` : labelName;
      vaultMenuItems.push(
        { key: `u-${m.id}`, action: 'copy-username', label: `复制账号 · ${shortName}`, entryId: m.id },
        { key: `p-${m.id}`, action: 'copy-password', label: `复制密码 · ${shortName}`, entryId: m.id },
        ...(m.hasTotp
          ? [{ key: `t-${m.id}`, action: 'copy-totp' as BookmarkAction, label: `复制 2FA · ${shortName}`, entryId: m.id }]
          : []),
      );
    }
    if (vaultMatches.length > 4) {
      vaultMenuItems.push({ key: 'open-vault', action: 'open-vault', label: `查看全部 ${vaultMatches.length} 个账号…` });
    }
  }

  return createPortal(
    <div
      ref={ref}
      className="bookmark-context-menu"
      role="menu"
      aria-label={`${name} 书签菜单`}
      style={position}
      onContextMenu={event => event.preventDefault()}
    >
      {baseActions.slice(0, 3).map(({ action, label, needsUrl }) => (
        <button key={action} type="button" role="menuitem" disabled={needsUrl && !hasUrl} onClick={() => onAction(action)}>
          {label}
        </button>
      ))}
      <div className="menu-divider" />
      {vaultMenuItems.map(item => (
        <button key={item.key} type="button" role="menuitem" onClick={() => onAction(item.action, item.entryId)}>
          {item.label}
        </button>
      ))}
      <div className="menu-divider" />
      {baseActions.slice(3).map(({ action, label, needsUrl }) => (
        <button
          key={action}
          type="button"
          role="menuitem"
          disabled={needsUrl && !hasUrl}
          className={action === 'delete' ? 'danger-text' : undefined}
          onClick={() => onAction(action)}
        >
          {label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
