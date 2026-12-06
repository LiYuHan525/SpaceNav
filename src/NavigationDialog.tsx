import { useEffect, useRef, useState } from 'react';
import type { NavData, TagColor } from './data';
import { TAG_COLORS } from './data';
import { folderKey } from './model';
import { FEATURES } from './features';
import { Icon } from './Icon';
import { generateUuid } from './id';

export type Editor =
  | { kind: 'space'; spaceId?: string }
  | { kind: 'folder'; folderId?: string }
  | { kind: 'group'; groupId?: string }
  | { kind: 'bookmark'; bookmarkId?: string; folderId?: string | null; groupId: string | null; initialName?: string; initialUrl?: string }
  | { kind: 'move'; bookmarkId: string }
  | { kind: 'deleteGroup'; groupId: string }
  | { kind: 'deleteSpace'; spaceId: string }
  | { kind: 'deleteFolder'; folderId: string };

const spaceIconOptions = [
  { value: 'work', label: '工作' },
  { value: 'home', label: '生活' },
  { value: 'book', label: '学习' },
] as const;

export function NavigationDialog({ editor, data, spaceId, folderId, onClose, onSave, onSaveTag, onDeleteTag }: {
  editor: Editor; data: NavData; spaceId: string; folderId: string | null;
  onClose: () => void;
  onSave: (form: FormData, destination?: { spaceId: string; folderId: string | null }) => void;
  onSaveTag?: (tag: { id: string; spaceId: string; name: string; color: string }) => void;
  onDeleteTag?: (tagId: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const bookmark = 'bookmarkId' in editor ? data.bookmarks.find(item => item.id === editor.bookmarkId) : undefined;
  const group = 'groupId' in editor ? data.groups.find(item => item.id === editor.groupId) : undefined;
  const space = editor.kind === 'space' && editor.spaceId ? data.spaces.find(item => item.id === editor.spaceId) : undefined;
  const folder = editor.kind === 'folder' && editor.folderId ? data.folders.find(item => item.id === editor.folderId) : undefined;
  const itemSpace = bookmark?.spaceId ?? spaceId;
  const itemFolder = bookmark ? bookmark.folderId : (editor.kind === 'bookmark' && editor.folderId !== undefined ? editor.folderId : folderId);

  const currentSpaceTags = (data.tags ?? []).filter(item => item.spaceId === itemSpace);
  const [selectedTagId, setSelectedTagId] = useState<string>(() => bookmark?.tagId ?? '');
  const [isCreatingTag, setIsCreatingTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState<TagColor>('blue');
  const [isManagingTags, setIsManagingTags] = useState(false);
  const [tagActionError, setTagActionError] = useState('');

  const destinations = data.spaces.flatMap(spaceItem => [
    { key: folderKey(spaceItem.id, null), spaceId: spaceItem.id, folderId: null as string | null, label: `${spaceItem.name} / 未分类` },
    ...data.folders.filter(item => item.spaceId === spaceItem.id).map(item => ({ key: folderKey(spaceItem.id, item.id), spaceId: spaceItem.id, folderId: item.id, label: `${spaceItem.name} / ${item.name}` })),
  ]);
  const [destinationKey, setDestinationKey] = useState(() => destinations.find(item => item.spaceId === itemSpace && item.folderId === itemFolder)?.key ?? destinations[0]?.key ?? '');
  const destination = destinations.find(item => item.key === destinationKey)
    ?? destinations.find(item => item.spaceId === itemSpace && item.folderId === itemFolder)
    ?? destinations[0];
  const movedFolder = !destination || destination.spaceId !== itemSpace || destination.folderId !== itemFolder;
  const availableGroups = data.groups.filter(item => item.spaceId === itemSpace && item.folderId === itemFolder).sort((a, b) => a.order - b.order);
  const spaceToDelete = editor.kind === 'deleteSpace' ? data.spaces.find(item => item.id === editor.spaceId) : undefined;
  const folderToDelete = editor.kind === 'deleteFolder' ? data.folders.find(item => item.id === editor.folderId) : undefined;
  const folderBookCount = editor.kind === 'deleteFolder' ? data.bookmarks.filter(item => item.folderId === editor.folderId).length : 0;
  const folderGroupCount = editor.kind === 'deleteFolder' ? data.groups.filter(item => item.folderId === editor.folderId).length : 0;
  const titles: Record<Editor['kind'], string> = {
    space: space ? '编辑 Space' : '新建 Space',
    folder: folder ? '重命名文件夹' : '新建文件夹',
    group: group ? '重命名分组' : '新建分组',
    bookmark: bookmark ? '编辑书签' : '添加书签',
    move: '移动书签',
    deleteGroup: '删除分组',
    deleteSpace: '删除 Space',
    deleteFolder: '删除文件夹',
  };
  const destructive = editor.kind === 'deleteGroup' || editor.kind === 'deleteSpace' || editor.kind === 'deleteFolder';
  useEffect(() => { ref.current?.showModal(); }, []);

  function handleCreateTag() {
    const trimmed = newTagName.trim().slice(0, 12);
    if (!trimmed) {
      setTagActionError('请输入标签名称');
      return;
    }
    const duplicate = currentSpaceTags.some(t => t.name.trim().toLowerCase() === trimmed.toLowerCase());
    if (duplicate) {
      setTagActionError('当前 Space 中已存在同名标签');
      return;
    }
    const newId = generateUuid();
    onSaveTag?.({ id: newId, spaceId: itemSpace, name: trimmed, color: newTagColor });
    setSelectedTagId(newId);
    setNewTagName('');
    setIsCreatingTag(false);
    setTagActionError('');
  }

  return <dialog ref={ref} onCancel={onClose} aria-labelledby="dialog-title"><form onSubmit={event => {
    event.preventDefault();
    try {
      if (editor.kind === 'move' && !destination) throw new Error('没有可用的目标文件夹。');
      let finalTagId = selectedTagId;
      if (editor.kind === 'bookmark' && isCreatingTag && newTagName.trim()) {
        const trimmed = newTagName.trim().slice(0, 12);
        const existing = currentSpaceTags.find(t => t.name.trim().toLowerCase() === trimmed.toLowerCase());
        if (existing) {
          finalTagId = existing.id;
        } else {
          const newId = generateUuid();
          onSaveTag?.({ id: newId, spaceId: itemSpace, name: trimmed, color: newTagColor });
          finalTagId = newId;
        }
      }
      const form = new FormData(event.currentTarget);
      if (editor.kind === 'bookmark') {
        form.set('tagId', finalTagId);
      }
      onSave(form, destination);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }}>
    <div className="dialog-heading"><h2 id="dialog-title">{titles[editor.kind]}</h2><button type="button" className="icon-button" aria-label="关闭弹窗" onClick={onClose}><Icon name="close" /></button></div>
    {editor.kind === 'deleteGroup' ? <p className="muted">删除「{group?.name ?? '分组'}」分组？其中的 <strong>{data.bookmarks.filter(item => item.groupId === group?.id).length}</strong> 个书签将全部移入当前文件夹的「未分组」，不会删除任何书签。</p>
      : editor.kind === 'deleteSpace' ? <p className="muted">删除「{spaceToDelete?.name ?? 'Space'}」？其中的 <strong>{data.folders.filter(item => item.spaceId === editor.spaceId).length}</strong> 个文件夹{FEATURES.groups ? <>、<strong>{data.groups.filter(item => item.spaceId === editor.spaceId).length}</strong> 个分组</> : null}和 <strong>{data.bookmarks.filter(item => item.spaceId === editor.spaceId).length}</strong> 个书签都会被删除。此操作无法撤销；至少需要保留一个 Space。</p>
        : editor.kind === 'deleteFolder' ? <>
          <p className="muted">删除「{folderToDelete?.name ?? '文件夹'}」文件夹？{FEATURES.groups && folderGroupCount > 0 ? <>其中的 <strong>{folderGroupCount}</strong> 个分组也会被删除。</> : null}</p>
          <label>处理此文件夹中的 {folderBookCount} 个书签<select name="deleteBookmarks" defaultValue="move"><option value="move">移至「未分类」</option><option value="delete">删除这些书签</option></select></label>
        </>
          : editor.kind === 'move' ? <>
            <p className="muted">移动「{bookmark?.name ?? '书签'}」</p>
            <label>目标文件夹<select aria-label="目标文件夹" value={destination?.key ?? ''} onChange={event => setDestinationKey(event.target.value)}>{destinations.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
            {FEATURES.groups ? (!movedFolder ? <label>目标分组<select name="groupId" defaultValue={bookmark?.groupId ?? ''}><option value="">未分组</option>{availableGroups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> : <p className="field-hint">跨文件夹移动后自动进入「未分组」，清除原分组归属。</p>) : <input type="hidden" name="groupId" value={!movedFolder ? (bookmark?.groupId ?? '') : ''} />}
          </> : <>
            <label>名称<input name="name" autoFocus required maxLength={60} defaultValue={space?.name ?? folder?.name ?? bookmark?.name ?? group?.name ?? (editor.kind === 'bookmark' ? editor.initialName : undefined) ?? ''} placeholder="输入名称" /></label>
            {editor.kind === 'space' && <label>图标<select name="icon" defaultValue={space?.icon ?? 'work'}>{spaceIconOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>}
            {editor.kind === 'bookmark' && <>
              <p className="field-hint">位置：{data.spaces.find(item => item.id === itemSpace)?.name} / {data.folders.find(item => item.id === itemFolder && item.spaceId === itemSpace)?.name ?? '未分类'}</p>
              <div className="url-fields"><label>内网 URL<input name="internalUrl" type="url" defaultValue={bookmark?.internalUrl ?? ''} placeholder="http://nas.local" /></label><label>外网 URL<input name="externalUrl" type="url" defaultValue={bookmark?.externalUrl ?? editor.initialUrl ?? ''} placeholder="https://example.com" /></label></div>
              <p className="field-hint">至少填写一个地址；仅有一个地址时，内外网模式均使用该地址。</p>
              {FEATURES.groups ? (
                <label>所属分组<select name="groupId" defaultValue={bookmark?.groupId ?? editor.groupId ?? ''}><option value="">未分组</option>{availableGroups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              ) : (
                <input type="hidden" name="groupId" value={bookmark?.groupId ?? editor.groupId ?? ''} />
              )}
              
              <div className="tag-field-section">
                <div className="tag-field-header">
                  <span className="tag-field-title">书签标签</span>
                  <div className="tag-field-actions">
                    {currentSpaceTags.length > 0 && (
                      <button
                        type="button"
                        className="tag-text-button"
                        onClick={() => { setIsManagingTags(prev => !prev); setIsCreatingTag(false); }}
                      >
                        {isManagingTags ? '收起管理' : '维护标签'}
                      </button>
                    )}
                    {!isCreatingTag && (
                      <button
                        type="button"
                        className="tag-text-button"
                        onClick={() => { setIsCreatingTag(true); setIsManagingTags(false); }}
                      >
                        + 新建标签
                      </button>
                    )}
                  </div>
                </div>

                <select
                  aria-label="书签标签"
                  value={selectedTagId}
                  onChange={event => {
                    if (event.target.value === '__new__') {
                      setIsCreatingTag(true);
                      setIsManagingTags(false);
                    } else {
                      setSelectedTagId(event.target.value);
                    }
                  }}
                >
                  <option value="">无标签</option>
                  {currentSpaceTags.map(tag => (
                    <option key={tag.id} value={tag.id}>
                      {tag.name} ({TAG_COLORS.find(c => c.id === tag.color)?.name ?? tag.color})
                    </option>
                  ))}
                  <option value="__new__">+ 新建标签…</option>
                </select>

                {isCreatingTag && (
                  <div className="tag-create-panel">
                    <div className="tag-create-row">
                      <input
                        type="text"
                        maxLength={12}
                        value={newTagName}
                        onChange={e => { setNewTagName(e.target.value); setTagActionError(''); }}
                        placeholder="标签名称 (2-12字符)"
                        className="tag-create-input"
                        autoFocus
                      />
                      <button
                        type="button"
                        className="button primary tag-confirm-btn"
                        onClick={handleCreateTag}
                      >
                        确定创建
                      </button>
                      <button
                        type="button"
                        className="button tag-cancel-btn"
                        onClick={() => { setIsCreatingTag(false); setTagActionError(''); }}
                      >
                        取消
                      </button>
                    </div>
                    <div className="tag-color-palette" role="radiogroup" aria-label="选择标签颜色">
                      {TAG_COLORS.map(c => (
                        <button
                          key={c.id}
                          type="button"
                          className={`tag-color-dot ${newTagColor === c.id ? 'active' : ''} tag-color-${c.id}`}
                          title={c.name}
                          aria-label={c.name}
                          onClick={() => setNewTagColor(c.id)}
                        >
                          {newTagColor === c.id ? '✓' : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {isManagingTags && currentSpaceTags.length > 0 && (
                  <div className="tag-manage-panel">
                    <div className="tag-manage-list">
                      {currentSpaceTags.map(tag => (
                        <div key={tag.id} className="tag-manage-item">
                          <span className={`bookmark-tag tag-color-${tag.color}`}>{tag.name}</span>
                          <input
                            type="text"
                            maxLength={12}
                            defaultValue={tag.name}
                            className="tag-manage-name-input"
                            title="修改名称（失焦保存）"
                            onBlur={e => {
                              const nextName = e.target.value.trim().slice(0, 12);
                              if (nextName && nextName !== tag.name) {
                                if (currentSpaceTags.some(item => item.id !== tag.id && item.name.trim().toLowerCase() === nextName.toLowerCase())) {
                                  setTagActionError('当前 Space 中已存在同名标签');
                                  e.target.value = tag.name;
                                  return;
                                }
                                try {
                                  onSaveTag?.({ ...tag, name: nextName });
                                  setTagActionError('');
                                } catch (reason) {
                                  setTagActionError(reason instanceof Error ? reason.message : String(reason));
                                  e.target.value = tag.name;
                                }
                              } else {
                                e.target.value = tag.name;
                              }
                            }}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                          <select
                            value={tag.color}
                            className="tag-manage-color-select"
                            title="修改颜色"
                            onChange={e => onSaveTag?.({ ...tag, color: e.target.value })}
                          >
                            {TAG_COLORS.map(c => (
                              <option key={c.id} value={c.id}>{c.name}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="tag-manage-del-btn danger-text"
                            title="删除标签（仅解除关联，不删除书签）"
                            onClick={() => {
                              if (selectedTagId === tag.id) setSelectedTagId('');
                              onDeleteTag?.(tag.id);
                            }}
                          >
                            删除
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {tagActionError && <p className="tag-action-error" role="alert">{tagActionError}</p>}
              </div>

              <label>图标文字<input name="icon" maxLength={4} defaultValue={bookmark?.icon === 'auto' ? '' : bookmark?.icon ?? ''} placeholder="留空自动获取网站图标" /></label>
              <p className="field-hint">手动填写后保留自定义图标；自动图标不可用时显示名称缩写。</p>
            </>}
          </>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button" onClick={onClose}>取消</button><button className={`button ${destructive ? 'danger' : 'primary'}`} type="submit">{editor.kind === 'deleteGroup' ? '删除分组并保留书签' : editor.kind === 'deleteSpace' ? '删除 Space' : editor.kind === 'deleteFolder' ? '确认删除' : editor.kind === 'move' ? '移动' : space || folder || group || bookmark ? '保存' : '创建'}</button></div>
  </form></dialog>;
}
