import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { hashSpacePassword, verifySpacePassword } from './spaceLock';

export type SpaceLockAction = {
  mode: 'set' | 'change' | 'remove';
  spaceId: string;
  spaceName: string;
};

export function SpaceLockDialog({
  action,
  currentHash,
  onClose,
  onApply,
}: {
  action: SpaceLockAction;
  currentHash?: string;
  onClose: () => void;
  onApply: (nextHash: string | null) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [oldPassword, setOldPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const title =
    action.mode === 'set'
      ? `为「${action.spaceName}」设置密码锁`
      : action.mode === 'change'
        ? `修改「${action.spaceName}」密码`
        : `移除「${action.spaceName}」密码锁`;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      if (action.mode !== 'set' && currentHash) {
        const ok = await verifySpacePassword(action.spaceId, oldPassword, currentHash);
        if (!ok) {
          setError('原密码不正确');
          setSubmitting(false);
          return;
        }
      }
      if (action.mode === 'remove') {
        onApply(null);
        return;
      }
      if (!password) {
        setError('请输入密码');
        setSubmitting(false);
        return;
      }
      if (password !== confirm) {
        setError('两次输入的密码不一致');
        setSubmitting(false);
        return;
      }
      const nextHash = await hashSpacePassword(action.spaceId, password);
      onApply(nextHash);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="dialog-panel"
      aria-labelledby="space-lock-dialog-title"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="space-lock-dialog-title" className="dialog-title">
          <Icon name="lock" size={16} /> {title}
        </h2>
        <button type="button" className="icon-pill-btn" aria-label="关闭" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <form className="dialog-form" onSubmit={handleSubmit}>
        <p className="dialog-desc">
          密码仅保存在本机浏览器，每次切换或新开标签页进入该 Space 时都需要输入密码解锁，且其书签不会出现在全局搜索中。
        </p>

        {action.mode !== 'set' && (
          <label className="field-label">
            <span>当前密码</span>
            <input
              type="password"
              value={oldPassword}
              onChange={e => setOldPassword(e.target.value)}
              placeholder="输入当前密码"
              autoFocus
            />
          </label>
        )}

        {action.mode !== 'remove' && (
          <>
            <label className="field-label">
              <span>{action.mode === 'change' ? '新密码' : '密码'}</span>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="输入密码"
                autoFocus={action.mode === 'set'}
              />
            </label>
            <label className="field-label">
              <span>确认密码</span>
              <input
                type="password"
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                placeholder="再次输入密码"
              />
            </label>
          </>
        )}

        {error && <p className="form-error" role="alert">{error}</p>}

        <div className="dialog-actions">
          <button type="button" className="ghost-btn" onClick={onClose}>取消</button>
          <button type="submit" className={action.mode === 'remove' ? 'danger-btn' : 'primary-btn'} disabled={submitting}>
            {action.mode === 'remove' ? '确认移除' : '保存'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
