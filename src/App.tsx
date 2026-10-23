import { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkContextMenu } from './BookmarkContextMenu';
import type { BookmarkAction } from './BookmarkContextMenu';
import type { DragEvent } from 'react';
import type { Bookmark, Group, NavData, ViewMode } from './data';
import { resolveUrl } from './data';
import { addGroup, deleteGroup, deleteSpace, deleteFolder, duplicateBookmark, folderKey, moveBookmark, removeBookmark, reorderBookmark, reorderGroup, reorderSpace, reorderFolder, restoreBookmark, resolveView, saveBookmark, updateGroup, updateSpace, updateFolder, validUrl } from './model';
import { Icon } from './Icon';
import { NavigationDialog } from './NavigationDialog';
import type { Editor } from './NavigationDialog';
import { isExtension } from './storage';
import { useNavigation } from './useNavigation';

const DRAG_TYPE = 'application/x-spacenav';
type DragItem = { type: 'group' | 'bookmark' | 'space' | 'folder'; id: string };
function readDrag(event: DragEvent): DragItem | null {
  try {
    const item = JSON.parse(event.dataTransfer.getData(DRAG_TYPE));
    return ['group', 'bookmark', 'space', 'folder'].includes(item.type) && typeof item.id === 'string' ? item : null;
  } catch { return null; }
}
function dragOver(event: DragEvent) {
  if (event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }
}
function startDrag(event: DragEvent, item: DragItem) {
  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
  event.dataTransfer.effectAllowed = 'move';
}
const sortOrder = <T extends { order?: number }>(items: T[]) => [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

function SiteIcon({ bookmark, url }: { bookmark: Bookmark; url?: string }) {
  const [failed, setFailed] = useState(false);
  let source: string | undefined;
  if (bookmark.icon === 'auto' && url && isExtension()) {
    const favicon = new URL(chrome.runtime.getURL('/_favicon/'));
    favicon.searchParams.set('pageUrl', url); favicon.searchParams.set('size', '32'); source = favicon.href;
  }
  useEffect(() => { setFailed(false); }, [source]);
  return <span className={`site-icon ${bookmark.color}`} aria-hidden="true">{source && !failed ? <img src={source} alt="" onError={() => setFailed(true)} /> : bookmark.icon === 'auto' ? bookmark.name.slice(0, 2).toUpperCase() : bookmark.icon}</span>;
}

export default function App() {
  const { data, setData, ready, error: storageError, retry, discardPending } = useNavigation();
  const { spaces, folders, groups, bookmarks, preferences } = data;
  const { spaceId, network, selectedFolders } = preferences;
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('space');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState('');
  const [undo, setUndo] = useState<Bookmark | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (undo) undoButton.current?.focus({ preventScroll: true }); }, [undo]);
  const [bookmarkMenu, setBookmarkMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const bookmarkTrigger = useRef<HTMLElement | null>(null);
  const closeBookmarkMenu = useCallback((restoreFocus = false) => {
    setBookmarkMenu(null);
    if (restoreFocus) bookmarkTrigger.current?.focus({ preventScroll: true });
  }, []);
  const [manage, setManage] = useState<{ kind: 'space' | 'folder'; id: string; x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [draggingBookmark, setDraggingBookmark] = useState(false);
  const ungroupedCollapsed = preferences.ungroupedCollapsed ?? {};
  const searchRef = useRef<HTMLInputElement>(null);
  const activeSpaceRef = useRef<HTMLButtonElement>(null);
  const folderId = selectedFolders[spaceId] ?? null;
  const space = spaces.find(item => item.id === spaceId) ?? spaces[0];
  const currentFolders = folders.filter(item => item.spaceId === spaceId);
  const folderName = currentFolders.find(item => item.id === folderId)?.name ?? '未分类';
  const key = folderKey(spaceId, folderId);
  const view = resolveView(data, spaceId, folderId);
  const searching = query.trim().length > 0;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const spaceBookmarks = bookmarks.filter(item => item.spaceId === spaceId);
  const visible = sortOrder(spaceBookmarks.filter(item => {
    if ((!searching || scope === 'folder') && item.folderId !== folderId) return false;
    return !searching || [item.name, item.internalUrl, item.externalUrl].some(value => value?.toLocaleLowerCase().includes(normalizedQuery));
  }));
  const currentGroups = sortOrder(groups.filter(item => item.spaceId === spaceId && item.folderId === folderId));
  const ungrouped = visible.filter(item => !item.groupId);
  const menuBookmark = bookmarks.find(item => item.id === bookmarkMenu?.id);
  const menuUrl = menuBookmark ? resolveUrl(menuBookmark, network) : undefined;
  useEffect(() => { closeBookmarkMenu(); }, [spaceId, folderId, query, editor, closeBookmarkMenu]);
  useEffect(() => { if (bookmarkMenu && !menuBookmark) closeBookmarkMenu(); }, [bookmarkMenu, menuBookmark, closeBookmarkMenu]);
  useEffect(() => { activeSpaceRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [spaceId, ready]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target;
      const editing = target instanceof HTMLElement && (target.matches('input,textarea,select') || target.isContentEditable);
      if (event.key === '/' && !editing && !editor && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); searchRef.current?.focus(); }
      if (event.key === 'Escape' && !editor) { setQuery(''); if (target === searchRef.current) searchRef.current?.blur(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor]);
  useEffect(() => {
    if (!notice) { setUndo(null); return; }
    const timer = window.setTimeout(() => { setNotice(''); setUndo(null); }, 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function change(update: (value: NavData) => NavData) {
    try { setData(update); return true; }
    catch (reason) { setNotice(reason instanceof Error ? reason.message : String(reason)); return false; }
  }
  function setPreference(patch: Partial<NavData['preferences']>) { setData(previous => ({ ...previous, preferences: { ...previous.preferences, ...patch } })); }
  function changeSpace(id: string) { setPreference({ spaceId: id }); setQuery(''); setNotice(''); }
  function selectFolder(id: string | null) { change(value => ({ ...value, preferences: { ...value.preferences, selectedFolders: { ...value.preferences.selectedFolders, [spaceId]: id } } })); }
  function setFolderView(mode: ViewMode) { change(value => ({ ...value, preferences: { ...value.preferences, folderViews: { ...value.preferences.folderViews, [key]: mode } } })); }
  function openManage(event: React.MouseEvent | React.KeyboardEvent, kind: 'space' | 'folder', id: string) {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setManage({ kind, id, x: Math.min(rect.left, window.innerWidth - 190), y: Math.min(rect.bottom, window.innerHeight - 230) });
  }
  function closeMenu(event: React.MouseEvent) { event.currentTarget.closest('details')?.removeAttribute('open'); }
  function closeOnEscape(event: React.KeyboardEvent) { if (event.key === 'Escape') event.currentTarget.closest('details')?.removeAttribute('open'); }

  function saveDialog(form: FormData, destination?: { spaceId: string; folderId: string | null }) {
    if (!editor) return;
    const name = String(form.get('name') ?? '').trim();
    const id = crypto.randomUUID();
    setData(data => {
    let next = data;
    if (editor.kind === 'space') {
      if (!name) throw new Error('请输入名称。');
      next = editor.spaceId ? updateSpace(data, editor.spaceId, { name, icon: String(form.get('icon') ?? 'work') }) : { ...data, spaces: [...data.spaces, { id, name, icon: String(form.get('icon') ?? 'work') }], preferences: { ...data.preferences, spaceId: id } };
    } else if (editor.kind === 'folder') {
      if (!name) throw new Error('请输入名称。');
      if (!data.spaces.some(item => item.id === spaceId)) throw new Error('Space 已不存在。');
      next = editor.folderId ? updateFolder(data, editor.folderId, { name }) : { ...data, folders: [...data.folders, { id, spaceId, name }], preferences: { ...data.preferences, selectedFolders: { ...data.preferences.selectedFolders, [spaceId]: id } } };
    } else if (editor.kind === 'deleteSpace') {
      next = deleteSpace(data, editor.spaceId);
    } else if (editor.kind === 'deleteFolder') {
      next = deleteFolder(data, editor.folderId, form.get('deleteBookmarks') === 'delete');
    } else if (editor.kind === 'group') {
      next = editor.groupId ? updateGroup(data, editor.groupId, { name }) : addGroup(data, { id, spaceId, folderId, name });
    } else if (editor.kind === 'deleteGroup') {
      next = deleteGroup(data, editor.groupId);
    } else if (editor.kind === 'move') {
      if (!destination) throw new Error('请选择目标文件夹。');
      next = moveBookmark(data, editor.bookmarkId, destination.spaceId, destination.folderId, String(form.get('groupId') ?? '') || null);
    } else if (editor.kind === 'bookmark') {
      const previous = data.bookmarks.find(item => item.id === editor.bookmarkId);
      if (editor.bookmarkId && !previous) throw new Error('书签已不存在。');
      next = saveBookmark(data, {
        ...previous, id: previous?.id ?? id, spaceId: previous?.spaceId ?? spaceId, folderId: previous ? previous.folderId : folderId,
        name, groupId: String(form.get('groupId') ?? '') || null,
        internalUrl: String(form.get('internalUrl') ?? '').trim() || undefined,
        externalUrl: String(form.get('externalUrl') ?? '').trim() || undefined,
        icon: String(form.get('icon') ?? '').trim() || 'auto', color: previous?.color ?? 'blue',
      });
    }
    return next;
    }); setEditor(null); setQuery('');
    setNotice(editor.kind === 'deleteGroup' ? '分组已删除，所有书签已保留并移入未分组。' : '已保存');
  }

  function onSectionDrop(event: DragEvent, groupId: string | null) {
    const dragged = readDrag(event);
    if (!dragged) return;
    event.preventDefault(); event.stopPropagation(); setDropTarget(null);
    setDraggingBookmark(false);
    if (dragged.type === 'group' && groupId) change(value => reorderGroup(value, dragged.id, groupId));
    if (dragged.type === 'bookmark') change(value => moveBookmark(value, dragged.id, spaceId, folderId, groupId));
  }
  function moveGroupBy(group: Group, direction: -1 | 1) {
    const index = currentGroups.findIndex(item => item.id === group.id);
    const neighbor = currentGroups[index + direction];
    if (!neighbor) return;
    change(value => direction === -1 ? reorderGroup(value, group.id, neighbor.id) : reorderGroup(value, neighbor.id, group.id));
  }
  function openBookmarkMenu(event: React.MouseEvent | React.KeyboardEvent, id: string) {
    event.preventDefault(); event.stopPropagation();
    const card = event.currentTarget as HTMLElement;
    bookmarkTrigger.current = card.querySelector<HTMLElement>('.bookmark-card');
    card.querySelector('details')?.removeAttribute('open');
    const rect = card.getBoundingClientRect();
    const pointer = 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0);
    setBookmarkMenu({ id, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom });
  }
  async function bookmarkAction(action: BookmarkAction, id: string) {
    closeBookmarkMenu(true);
    const bookmark = bookmarks.find(item => item.id === id);
    if (!bookmark) { setNotice('书签已不存在。'); return; }
    if (action === 'edit') setEditor({ kind: 'bookmark', bookmarkId: id, groupId: bookmark.groupId ?? null });
    else if (action === 'move') setEditor({ kind: 'move', bookmarkId: id });
    else if (action === 'duplicate') {
      const newId = crypto.randomUUID();
      if (change(value => duplicateBookmark(value, id, newId))) setNotice('已复制书签');
    } else if (action === 'delete') {
      if (change(value => removeBookmark(value, id))) { setUndo(bookmark); setNotice(`已删除「${bookmark.name}」`); }
    } else {
      const url = resolveUrl(bookmark, network);
      if (!url || !validUrl(url)) { setNotice('请先配置有效的网站地址。'); return; }
      if (action === 'open') window.location.assign(url);
      else if (action === 'open-tab') window.open(url, '_blank', 'noopener,noreferrer');
      else {
        try { await navigator.clipboard.writeText(url); setNotice('已复制当前 URL'); }
        catch { setNotice('复制 URL 失败，请检查浏览器剪贴板权限后重试。'); }
      }
    }
  }
  function bookmarkCard(bookmark: Bookmark, mode = view) {
    const selectedUrl = resolveUrl(bookmark, network);
    const url = selectedUrl && validUrl(selectedUrl) ? selectedUrl : undefined;
    const location = folders.find(item => item.id === bookmark.folderId)?.name ?? '未分类';
    const groupName = groups.find(item => item.id === bookmark.groupId)?.name ?? '未分组';
    const details = <><SiteIcon bookmark={bookmark} url={url} /><span className="bookmark-text"><span className="bookmark-name">{bookmark.name}</span><span className={`bookmark-url ${url ? '' : 'unavailable-text'}`}>{url || '请编辑有效地址'}</span>{searching && <span className="folder-badge">{location} / {groupName}</span>}</span>{mode === 'list' && <span className="open-indicator" aria-hidden="true">↗</span>}</>;
    return <div key={bookmark.id} className="bookmark-item" data-bookmark-id={bookmark.id} draggable={!searching}
      onContextMenu={event => openBookmarkMenu(event, bookmark.id)}
      onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openBookmarkMenu(event, bookmark.id); }}
      onDragStart={event => {
        if ((event.target as HTMLElement).closest('details,button,input,select')) { event.preventDefault(); return; }
        startDrag(event, { type: 'bookmark', id: bookmark.id });
        setDraggingBookmark(true);
      }}
      onDragEnd={() => { setDropTarget(null); setDraggingBookmark(false); }} onDragOver={dragOver} onDrop={event => {
        const dragged = readDrag(event);
        if (dragged?.type !== 'bookmark') return;
        event.preventDefault(); event.stopPropagation(); setDropTarget(null); setDraggingBookmark(false);
        change(value => reorderBookmark(value, dragged.id, bookmark.id));
      }}>
      {url ? <a className="bookmark-card" href={url} title={`${bookmark.name}\n${url}`}>{details}</a> : <button className="bookmark-card unavailable" onClick={() => setEditor({ kind: 'bookmark', bookmarkId: bookmark.id, groupId: bookmark.groupId ?? null })}>{details}</button>}
      <details className="bookmark-menu" onKeyDown={closeOnEscape}><summary title={`管理 ${bookmark.name}`} aria-label={`管理 ${bookmark.name}`}>⋯</summary><div className="action-menu">
        <button onClick={event => { closeMenu(event); void bookmarkAction('edit', bookmark.id); }}>编辑</button>
        <button onClick={event => { closeMenu(event); void bookmarkAction('duplicate', bookmark.id); }}>复制</button>
        <button onClick={event => { closeMenu(event); void bookmarkAction('move', bookmark.id); }}>移动到…</button>
        <button className="danger-text" onClick={event => { closeMenu(event); void bookmarkAction('delete', bookmark.id); }}>删除</button>
      </div></details>
    </div>;
  }
  function groupSection(group: Group | null) {
    const id = group?.id ?? 'ungrouped';
    const items = group ? visible.filter(item => item.groupId === group.id) : ungrouped;
    const collapsed = group?.collapsed ?? ungroupedCollapsed[key] ?? false;
    const mode = resolveView(data, spaceId, folderId, group?.id);
    return <section key={id} className={`bookmark-group ${dropTarget === id ? 'drop-active' : ''}`} data-group-id={id}
      onDragOver={event => { dragOver(event); if (event.dataTransfer.types.includes(DRAG_TYPE)) setDropTarget(id); }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null); }}
      onDrop={event => onSectionDrop(event, group?.id ?? null)}>
      <div className="group-heading">
        <button className="group-toggle" aria-expanded={!collapsed} aria-label={`${collapsed ? '展开' : '折叠'} ${group?.name ?? '未分组'}`} onClick={() => group ? change(value => updateGroup(value, group.id, { collapsed: !value.groups.find(item => item.id === group.id)?.collapsed })) : change(value => ({ ...value, preferences: { ...value.preferences, ungroupedCollapsed: { ...value.preferences.ungroupedCollapsed, [key]: !value.preferences.ungroupedCollapsed?.[key] } } }))}>
          <span className={`group-chevron ${collapsed ? 'collapsed' : ''}`} aria-hidden="true">▾</span><span className="group-name">{group?.name ?? '未分组'}</span><span className="group-count">{items.length}</span>
        </button>
        <div className="group-actions">{group && <button className="group-drag" draggable title="拖动分组排序" aria-label={`拖动分组 ${group.name}`} onDragStart={event => { event.stopPropagation(); startDrag(event, { type: 'group', id: group.id }); }} onDragEnd={() => setDropTarget(null)}>⠿</button>}<button className="icon-button" aria-label={`在 ${group?.name ?? '未分组'} 添加书签`} title="添加书签" onClick={() => setEditor({ kind: 'bookmark', groupId: group?.id ?? null })}><Icon name="plus" size={16} /></button>
          {group && <details onKeyDown={closeOnEscape}><summary className="group-menu-trigger" title="分组操作" aria-label={`${group.name} 分组操作`}>⋯</summary><div className="action-menu group-action-menu">
            <label>展示模式<select aria-label={`${group.name} 展示模式`} value={group.view} onChange={event => { const view = event.target.value as ViewMode; change(value => updateGroup(value, group.id, { view })); }}><option value="inherit">继承文件夹</option><option value="grid">图标网格</option><option value="list">单列列表</option></select></label>
            <button onClick={event => { closeMenu(event); setEditor({ kind: 'group', groupId: group.id }); }}>重命名</button>
            <button disabled={currentGroups[0]?.id === group.id} onClick={event => { closeMenu(event); moveGroupBy(group, -1); }}>上移</button>
            <button disabled={currentGroups[currentGroups.length - 1]?.id === group.id} onClick={event => { closeMenu(event); moveGroupBy(group, 1); }}>下移</button>
            <button className="danger-text" onClick={event => { closeMenu(event); setEditor({ kind: 'deleteGroup', groupId: group.id }); }}>删除分组</button>
          </div></details>}
        </div>
      </div>
      {!collapsed && (items.length ? <div className={`bookmarks ${mode}`} aria-label={`${group?.name ?? '未分组'} 的书签`}>{items.map(item => bookmarkCard(item, mode))}</div> : <div className="group-empty">暂无书签 <button onClick={() => setEditor({ kind: 'bookmark', groupId: group?.id ?? null })}>添加书签</button></div>)}
    </section>;
  }

  if (!ready) return <div className="load-state" role="status">{storageError ? <><p>{storageError}</p><button className="button" onClick={retry}>重试读取</button></> : '正在读取本地导航…'}</div>;
  return <div className="app-shell">
    <header className="top-area"><div className="top-row">
      <div className="space-strip"><nav aria-label="Space 工作空间" className="spaces">{spaces.map(item => <button key={item.id} ref={item.id === spaceId ? activeSpaceRef : undefined} className={`space-pill ${item.id === spaceId ? 'active' : ''}`} aria-label={item.name} aria-description="右键或 Shift+F10 管理 Space，拖动排序" draggable onDragStart={event => startDrag(event, { type: 'space', id: item.id })} onDragOver={dragOver} onDrop={event => { const dragged = readDrag(event); if (dragged?.type === 'space') { event.preventDefault(); change(value => reorderSpace(value, dragged.id, item.id)); } }} onContextMenu={event => openManage(event, 'space', item.id)} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openManage(event, 'space', item.id); }} aria-pressed={item.id === spaceId} onClick={() => changeSpace(item.id)} title={item.name}><Icon name={item.icon} size={18} />{item.id === spaceId && <span>{item.name}</span>}</button>)}</nav><button className="add-space" aria-label="新建 Space" onClick={() => setEditor({ kind: 'space' })}><Icon name="plus" /></button></div>
      <div className="search-row"><Icon name="search" /><input ref={searchRef} aria-label="搜索固定网站" placeholder={`搜索「${space.name}」的网站`} value={query} onChange={event => setQuery(event.target.value)} />{query && <button className="clear-search" aria-label="清空搜索" onClick={() => { setQuery(''); searchRef.current?.focus(); }}><Icon name="close" size={16} /></button>}<select aria-label="搜索范围" value={scope} onChange={event => setScope(event.target.value)}><option value="space">当前 Space</option><option value="folder">仅当前文件夹</option></select><kbd>/</kbd></div>
      <div className="top-tools"><div className="network-control" role="group" aria-label="网络模式"><button aria-label="内网" title="内网" aria-pressed={network === 'internal'} onClick={() => setPreference({ network: 'internal' })}>内</button><button aria-label="外网" title="外网" aria-pressed={network === 'external'} onClick={() => setPreference({ network: 'external' })}>外</button></div><details className="settings-info" onKeyDown={closeOnEscape}><summary aria-label="设置" title="设置"><Icon name="settings" /></summary><div className="settings-panel"><strong>展示设置</strong><label>全局默认<select aria-label="全局默认视图" value={preferences.globalView} onChange={event => setPreference({ globalView: event.target.value as 'grid' | 'list' })}><option value="grid">图标网格</option><option value="list">单列列表</option></select></label><label>当前 Space<select aria-label="Space 展示模式" value={space.view ?? 'inherit'} onChange={event => { const view = event.target.value as ViewMode; change(value => updateSpace(value, spaceId, { view })); }}><option value="inherit">继承全局</option><option value="grid">图标网格</option><option value="list">单列列表</option></select></label><label>当前文件夹<select aria-label="文件夹展示模式" value={preferences.folderViews[key] ?? 'inherit'} onChange={event => setFolderView(event.target.value as ViewMode)}><option value="inherit">继承 Space</option><option value="grid">图标网格</option><option value="list">单列列表</option></select></label></div></details></div>
    </div></header>
    {storageError && <div className="storage-error" role="alert">{storageError}<button onClick={retry}>重试保存</button><button onClick={() => { if (window.confirm('放弃本页所有尚未保存的修改并重新读取本地数据？已保存的数据不会删除。')) { discardPending(); setUndo(null); setNotice(''); setEditor(null); } }}>放弃未保存更改</button></div>}
    <main className="workspace">
      <aside className="sidebar" aria-label="当前 Space 的目录"><div className="sidebar-caption">目录 <span>{currentFolders.length + 1}</span></div><nav aria-label="文件夹" className="folder-list">{[{ id: null, name: '未分类' }, ...currentFolders].map(folder => <button key={folder.id ?? 'uncategorized'} className={`folder-item ${folderId === folder.id ? 'active' : ''}`} aria-current={folderId === folder.id ? 'page' : undefined} title={folder.id ? folder.name + ' · 右键管理，拖动排序' : '未分类（Space 根目录）'} draggable={folder.id !== null} onDragStart={event => { if (folder.id) startDrag(event, { type: 'folder', id: folder.id }); }} onContextMenu={event => { if (folder.id) openManage(event, 'folder', folder.id); }} onKeyDown={event => { if (folder.id && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) openManage(event, 'folder', folder.id); }} onClick={() => selectFolder(folder.id)} onDragOver={dragOver} onDrop={event => {
        const dragged = readDrag(event); if (dragged?.type === 'folder' && folder.id) { event.preventDefault(); change(value => reorderFolder(value, dragged.id, folder.id!)); return; } if (dragged?.type !== 'bookmark') return;
        event.preventDefault(); setDropTarget(null); setDraggingBookmark(false); change(value => moveBookmark(value, dragged.id, spaceId, folder.id, null));
      }}><Icon name={folder.id === null ? 'bookmark' : 'folder'} /><span>{folder.name}</span><small>{spaceBookmarks.filter(item => item.folderId === folder.id).length}</small></button>)}</nav><button className="new-folder" onClick={() => setEditor({ kind: 'folder' })}><Icon name="plus" size={18} />新建文件夹</button></aside>
      <section className="content" aria-labelledby="content-title"><h1 id="content-title" className="sr-only">{searching ? '搜索结果' : folderName}</h1>
        <div className="content-heading"><div className="view-control" role="group" aria-label="展示模式"><button aria-label="图标视图" title="文件夹使用图标视图" aria-pressed={view === 'grid'} onClick={() => setFolderView('grid')}><Icon name="grid" size={16} /></button><button aria-label="列表视图" title="文件夹使用列表视图" aria-pressed={view === 'list'} onClick={() => setFolderView('list')}><Icon name="list" size={18} /></button></div><div className="navigation-actions">{!searching && <button className="new-group-button" onClick={() => setEditor({ kind: 'group' })}><Icon name="plus" size={14} />新建分组</button>}<button className="button add-bookmark" aria-label="添加书签" title="添加书签" onClick={() => setEditor({ kind: 'bookmark', groupId: null })}><Icon name="plus" size={18} />添加书签</button></div></div>
        {searching && <p className="search-summary">在{scope === 'space' ? `「${space.name}」Space` : `「${folderName}」`}中找到 {visible.length} 个结果</p>}
        <div className="bookmark-scroll" onDragEnd={() => setDropTarget(null)}>
          {searching ? visible.length ? <div className={`bookmarks ${view}`} aria-label="搜索结果">{visible.map(item => bookmarkCard(item))}</div> : <div className="empty-state"><Icon name="search" size={36} /><h2>没有找到匹配的网站</h2><p>试试其他名称、URL，或调整搜索范围。</p><button className="button" onClick={() => setQuery('')}>清空搜索</button></div>
            : <>{currentGroups.map(groupSection)}{ungrouped.length > 0 && groupSection(null)}{!currentGroups.length && !ungrouped.length && <div className="empty-state"><Icon name="folder" size={36} /><h2>文件夹还是空的</h2><p>添加书签，或创建分组整理网站。</p><button className="button" onClick={() => setEditor({ kind: 'bookmark', groupId: null })}>添加第一个书签</button></div>}
              {draggingBookmark && currentGroups.length > 0 && !ungrouped.length && <div className={`ungrouped-drop ${dropTarget === 'ungrouped' ? 'drop-active' : ''}`} onDragOver={event => { dragOver(event); if (event.dataTransfer.types.includes(DRAG_TYPE)) setDropTarget('ungrouped'); }} onDrop={event => onSectionDrop(event, null)}>拖到此处移入未分组</div>}</>}
        </div>
      </section>
    </main>
    <div className={`toast ${notice ? 'visible' : ''}`} role="status" aria-live="polite">{notice}{undo && <button ref={undoButton} onClick={() => { if (change(value => { const deletedAt = (value as NavData & { tombstones?: { id: string; deletedAt: number }[] }).tombstones?.find(item => item.id === undo.id)?.deletedAt ?? 0; return restoreBookmark(value, { ...undo, updatedAt: Math.max(Date.now(), deletedAt + 1) }); })) { setUndo(null); setNotice('已撤销删除'); } }}>撤销</button>}</div>
    {bookmarkMenu && menuBookmark && <BookmarkContextMenu key={bookmarkMenu.id} x={bookmarkMenu.x} y={bookmarkMenu.y} name={menuBookmark.name} hasUrl={!!menuUrl && validUrl(menuUrl)} onAction={action => { void bookmarkAction(action, bookmarkMenu.id); }} onClose={closeBookmarkMenu} />}
    {manage && <div className="management-backdrop" onClick={() => setManage(null)} onKeyDown={event => { if (event.key === 'Escape') setManage(null); }}><div className="action-menu management-menu" style={{ left: manage.x, top: manage.y }} role="menu" aria-label={manage.kind === 'space' ? 'Space 操作' : '文件夹操作'}>
      <button autoFocus onClick={() => { setEditor(manage.kind === 'space' ? { kind: 'space', spaceId: manage.id } : { kind: 'folder', folderId: manage.id }); }}>编辑</button>
      {([-1, 1] as const).map(direction => <button key={direction} onClick={() => change(value => {
        const peers = manage.kind === 'space' ? value.spaces : value.folders.filter(item => item.spaceId === value.folders.find(folder => folder.id === manage.id)?.spaceId);
        const neighbor = peers[peers.findIndex(item => item.id === manage.id) + direction];
        if (!neighbor) return value;
        const reorder = manage.kind === 'space' ? reorderSpace : reorderFolder;
        return direction === -1 ? reorder(value, manage.id, neighbor.id) : reorder(value, neighbor.id, manage.id);
      })}>{direction === -1 ? '前移' : '后移'}</button>)}
      <button className="danger-text" onClick={() => setEditor(manage.kind === 'space' ? { kind: 'deleteSpace', spaceId: manage.id } : { kind: 'deleteFolder', folderId: manage.id })}>删除</button>
    </div></div>}
    {editor && <NavigationDialog editor={editor} data={data} spaceId={spaceId} folderId={folderId} onClose={() => setEditor(null)} onSave={saveDialog} />}
  </div>;
}
