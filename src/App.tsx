import { useWallpaper } from './useWallpaper';
import { usePinyinIndex } from './usePinyinIndex';
import { WallpaperControls } from './WallpaperControls';
import { PanelOpacityControls } from './PanelOpacityControls';
import { updatePanelOpacity } from './panelOpacity';
import { GlassBlurControls } from './GlassBlurControls';
import { updateGlassBlur } from './glassBlur';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkContextMenu } from './BookmarkContextMenu';
import type { BookmarkAction } from './BookmarkContextMenu';
import type { CSSProperties, DragEvent } from 'react';
import type { Bookmark, DisplayPatch, DisplayScope, Group, NavData, ViewMode, SearchEngine } from './data';
import { resolveUrl, THEMES, SEARCH_ENGINES } from './data';
import type { SearchScope } from './search';
import { searchBookmarks, resolveDirectUrl, resolveEnterAction } from './search';
import { addGroup, deleteGroup, deleteSpace, deleteFolder, duplicateBookmark, folderKey, moveBookmark, removeBookmark, removeTag, reorderGroup, reorderSpace, reorderFolder, restoreBookmark, getDisplayOverrides, resolveDisplay, resolveGlobalDisplay, resolveSpaceDisplay, updateDisplay, saveBookmark, saveTag, updateGroup, updateSpace, updateFolder, validUrl } from './model';
import { Icon } from './Icon';
import { DisplaySettings } from './DisplaySettings';
import { DisplaySettingsPopover } from './DisplaySettingsPopover';
import { NavigationDialog } from './NavigationDialog';
import type { Editor } from './NavigationDialog';
import { WebDavDialog } from './WebDavDialog';
import { isExtension, loadLastSyncTime, loadSyncStatus, loadWebDavConfig, saveLastSyncTime, saveSyncStatus } from './storage';
import { reconcileSyncResult, syncWebDav } from './webdav';
import { useNavigation } from './useNavigation';

import { bookmarkDropTarget } from './bookmarkDrop';
import { applySortDrop, canSortDrop } from './dragSort';
import type { SortDrag, SortTarget } from './dragSort';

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
type DisplayMenuScope = Extract<DisplayScope, { kind: 'folder' | 'group' }>;
const sortOrder = <T extends { order?: number }>(items: T[]) => [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

const SiteIcon = memo(function SiteIcon({ bookmark, url }: { bookmark: Bookmark; url?: string }) {
  const [failed, setFailed] = useState(false);
  let source: string | undefined;
  if (bookmark.icon === 'auto' && url && isExtension()) {
    const favicon = new URL(chrome.runtime.getURL('/_favicon/'));
    favicon.searchParams.set('pageUrl', url); favicon.searchParams.set('size', '32'); source = favicon.href;
  }
  useEffect(() => { setFailed(false); }, [source]);
  return <span className={`site-icon ${bookmark.color}`} aria-hidden="true">{source && !failed ? <img src={source} alt="" onError={() => setFailed(true)} /> : bookmark.icon === 'auto' ? bookmark.name.slice(0, 2).toUpperCase() : bookmark.icon}</span>;
});
function renderHighlight(text: string, q: string) {
  if (!q.trim()) return text;
  const qTrim = q.trim();
  const index = text.toLowerCase().indexOf(qTrim.toLowerCase());
  if (index === -1) return text;
  const before = text.slice(0, index);
  const match = text.slice(index, index + qTrim.length);
  const after = text.slice(index + qTrim.length);
  return <>{before}<span className="search-highlight">{match}</span>{after}</>;
}

export default function App() {
  const { data, setData, ready, error: storageError, retry, discardPending } = useNavigation();
  const wallpaper = useWallpaper(data, setData, ready);
  const { spaces, folders, groups, bookmarks, preferences } = data;
  const { spaceId, network, selectedFolders } = preferences;
  const theme = preferences.theme ?? 'ocean-glass';
  const commitPanelOpacity = useCallback((value: number | undefined) => setData(current => updatePanelOpacity(current, value)), [setData]);
  const commitGlassBlur = useCallback((value: number | undefined) => setData(current => updateGlassBlur(current, value)), [setData]);

  useEffect(() => {
    if (!ready) return;
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('spacenav_theme', theme);
    } catch {}
  }, [theme, ready]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('space');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [showWebDav, setShowWebDav] = useState(false);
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
  const [sortDrag, setSortDrag] = useState<SortDrag | null>(null);
  const sortDragRef = useRef<SortDrag | null>(null);
  const [sortTarget, setSortTarget] = useState<SortTarget | null>(null);
  const suppressedBookmarkClick = useRef<{ id: string; until: number } | null>(null);
  const ungroupedCollapsed = preferences.ungroupedCollapsed ?? {};
  const searchRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const selectedItemRef = useRef<HTMLDivElement | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [hasExplicitSelection, setHasExplicitSelection] = useState(false);
  const activeSpaceRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const [displayMenu, setDisplayMenu] = useState<{ scope: DisplayMenuScope; anchor: HTMLElement } | null>(null);
  const displayAnchor = useRef<HTMLElement | null>(null);
  const closeDisplayMenu = useCallback((restoreFocus = true) => {
    setDisplayMenu(null);
    if (restoreFocus) displayAnchor.current?.focus({ preventScroll: true });
  }, []);
  const folderId = selectedFolders[spaceId] ?? null;
  const space = spaces.find(item => item.id === spaceId) ?? spaces[0];
  const currentFolders = folders.filter(item => item.spaceId === spaceId);
  const folderName = currentFolders.find(item => item.id === folderId)?.name ?? '未分类';
  const key = folderKey(spaceId, folderId);
  const globalDisplay = resolveGlobalDisplay(data);
  const folderDisplay = resolveDisplay(data, spaceId, folderId);
  const view = folderDisplay.view;
  const searching = query.trim().length > 0;
  const spaceBookmarks = useMemo(() => bookmarks.filter(item => item.spaceId === spaceId), [bookmarks, spaceId]);
  const currentFolderBookmarks = useMemo(() => sortOrder(spaceBookmarks.filter(item => item.folderId === folderId)), [spaceBookmarks, folderId]);
  const currentGroups = useMemo(() => sortOrder(groups.filter(item => item.spaceId === spaceId && item.folderId === folderId)), [groups, spaceId, folderId]);
  const ungrouped = useMemo(() => currentFolderBookmarks.filter(item => !item.groupId), [currentFolderBookmarks]);
  const menuBookmark = bookmarks.find(item => item.id === bookmarkMenu?.id);
  const menuUrl = menuBookmark ? resolveUrl(menuBookmark, network) : undefined;
  const displayScope = displayMenu?.scope;
  const displayGroup = displayScope?.kind === 'group' ? groups.find(group => group.id === displayScope.groupId) : undefined;
  const displayLabel = displayScope?.kind === 'group' ? `分组 · ${displayGroup?.name ?? ''}` : `文件夹 · ${folders.find(folder => folder.id === displayScope?.folderId)?.name ?? '未分类'}`;
  useEffect(() => { setDisplayMenu(null); }, [spaceId, folderId, editor, showWebDav]);
  useEffect(() => { if (displayScope?.kind === 'group' && !displayGroup) setDisplayMenu(null); }, [displayScope, displayGroup]);

  const currentEngine: SearchEngine = preferences.searchEngine ?? 'google';
  const engineList: SearchEngine[] = currentEngine === 'bing' ? ['bing', 'google'] : ['google', 'bing'];

  const directUrl = useMemo(() => resolveDirectUrl(query), [query]);
  const searchIndex = usePinyinIndex(bookmarks, ready);
  const searchResults = useMemo(
    () => searchBookmarks(bookmarks, { query, scope, spaceId, folderId, tags: data.tags, index: searchIndex }),
    [bookmarks, query, scope, spaceId, folderId, data.tags, searchIndex],
  );

  // Async cache restoration/repair can add or reorder results while the query stays the same.
  const resultIdentity = searchResults.map(bookmark => JSON.stringify([bookmark.spaceId, bookmark.id])).join('|');
  useEffect(() => { setSelectedIndex(-1); setHasExplicitSelection(false); }, [resultIdentity]);

  type SearchNavTarget =
    | { kind: 'url'; url: string }
    | { kind: 'bookmark'; bookmark: Bookmark }
    | { kind: 'engine'; engine: SearchEngine };

  const navItems = useMemo<SearchNavTarget[]>(() => {
    const items: SearchNavTarget[] = [];
    if (directUrl) {
      items.push({ kind: 'url', url: directUrl });
    }
    for (const b of searchResults) {
      items.push({ kind: 'bookmark', bookmark: b });
    }
    for (const eng of engineList) {
      items.push({ kind: 'engine', engine: eng });
    }
    return items;
  }, [directUrl, searchResults, engineList]);

  function navigateDirectUrl(url: string, event?: React.MouseEvent | React.KeyboardEvent | MouseEvent | KeyboardEvent | { ctrlKey?: boolean; metaKey?: boolean }) {
    setIsDropdownOpen(false);
    if (event && (event.ctrlKey || event.metaKey)) {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      window.location.assign(url);
    }
  }

  function openBookmarkResult(bookmark: Bookmark, event?: React.MouseEvent | React.KeyboardEvent | MouseEvent | KeyboardEvent | { ctrlKey?: boolean; metaKey?: boolean }) {
    const url = resolveUrl(bookmark, network);
    if (!url || !validUrl(url)) {
      setNotice('请先配置有效的网站地址。');
      return;
    }
    setIsDropdownOpen(false);
    if (event && (event.ctrlKey || event.metaKey)) {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      window.location.assign(url);
    }
  }

  function openSearchEngine(engineId: SearchEngine, q: string) {
    const trimmed = q.trim();
    if (!trimmed) return;
    const engine = SEARCH_ENGINES[engineId] ?? SEARCH_ENGINES.google;
    window.open(engine.url(trimmed), '_blank', 'noopener,noreferrer');
    setIsDropdownOpen(false);
  }

  useEffect(() => {
    setQuery('');
    setIsDropdownOpen(false);
    setSelectedIndex(-1);
    setHasExplicitSelection(false);
  }, [spaceId]);

  useEffect(() => { closeBookmarkMenu(); }, [spaceId, folderId, query, editor, closeBookmarkMenu]);
  useEffect(() => { if (bookmarkMenu && !menuBookmark) closeBookmarkMenu(); }, [bookmarkMenu, menuBookmark, closeBookmarkMenu]);
  useEffect(() => { activeSpaceRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [spaceId, ready]);

  useEffect(() => {
    if (isDropdownOpen && hasExplicitSelection) {
      selectedItemRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, isDropdownOpen, hasExplicitSelection]);

  useEffect(() => {
    function handleOutside(event: Event) {
      const target = event.target as Node | null;
      if (!target) return;
      if (searchContainerRef.current && !searchContainerRef.current.contains(target)) {
        setIsDropdownOpen(false);
      }
      const allOpenDetails = document.querySelectorAll<HTMLDetailsElement>('details[open]');
      for (const el of allOpenDetails) {
        if (!el.contains(target)) {
          el.removeAttribute('open');
        }
      }
    }
    window.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('click', handleOutside, true);
    return () => {
      window.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('click', handleOutside, true);
    };
  }, []);

  const initialLoadedRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);
  const syncInProgressRef = useRef(false);
  const syncQueuedRef = useRef(false);

  const contentSignature = useMemo(() => [
    spaces.map(s => `${s.id}:${s.name}:${s.icon}:${JSON.stringify(getDisplayOverrides(s))}:${s.displayUpdatedAt ?? 0}`).join(','),
    folders.map(f => `${f.id}:${f.spaceId}:${f.name}`).join(','),
    groups.map(g => `${g.id}:${g.name}:${g.order}:${g.collapsed}:${JSON.stringify(getDisplayOverrides(g))}:${g.updatedAt}`).join(','),
    bookmarks.map(b => `${b.id}:${b.name}:${b.folderId}:${b.groupId}:${b.tagId}:${b.order}:${b.internalUrl}:${b.externalUrl}:${b.updatedAt}`).join(','),
    (data.tags ?? []).map(t => `${t.id}:${t.spaceId}:${t.name}:${t.color}:${t.updatedAt}`).join(','),
    preferences.network,
    preferences.theme ?? 'ocean-glass',
    JSON.stringify([preferences.panelOpacity, preferences.panelOpacityUpdatedAt]),
    JSON.stringify([preferences.glassBlur, preferences.glassBlurUpdatedAt]),
    JSON.stringify([preferences.wallpaper, preferences.wallpaperPublished, preferences.wallpaperDestination]),
    preferences.globalView,
    JSON.stringify([preferences.globalListColumns, preferences.globalListDensity, preferences.globalShowUrl, preferences.displayUpdatedAt]),
    JSON.stringify(preferences.folderViews),
    JSON.stringify(preferences.ungroupedCollapsed),
    (data.tombstones ?? []).length,
  ].join('|'), [spaces, folders, groups, bookmarks, data.tags, preferences, data.tombstones]);

  useEffect(() => {
    if (!ready) return;
    if (!initialLoadedRef.current) {
      initialLoadedRef.current = true;
      loadWebDavConfig().then(config => {
        if (config && config.autoSync && config.serverUrl && config.username) {
          loadLastSyncTime().then(lastSync => {
            if (lastSync && Date.now() - lastSync < 15000) return;
            loadSyncStatus().then(status => {
              syncInProgressRef.current = true;
              syncWebDav(config, data, { mode: 'auto', lastSyncTime: lastSync ?? undefined, lastEtag: status?.etag })
                .then(res => {
                  saveLastSyncTime(res.timestamp);
                  saveSyncStatus({ lastSyncTime: res.timestamp, status: 'success', message: res.message, etag: res.etag });
                  if (res.mergedData) {
                    setData(current => reconcileSyncResult(current, res.mergedData!));
                  }
                })
                .catch(err => {
                  saveSyncStatus({ lastSyncTime: lastSync ?? Date.now(), status: 'error', message: err instanceof Error ? err.message : String(err) });
                })
                .finally(() => {
                  syncInProgressRef.current = false;
                  if (syncQueuedRef.current) {
                    syncQueuedRef.current = false;
                    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
                    syncTimerRef.current = window.setTimeout(triggerSync, 500);
                  }
                });
            });
          });
        }
      });
      return;
    }

    function triggerSync() {
      if (syncInProgressRef.current) {
        syncQueuedRef.current = true;
        return;
      }
      loadWebDavConfig().then(config => {
        if (config && config.autoSync && config.serverUrl && config.username) {
          loadLastSyncTime().then(lastSync => {
            loadSyncStatus().then(status => {
              syncInProgressRef.current = true;
              syncWebDav(config, data, { mode: 'auto', lastSyncTime: lastSync ?? undefined, lastEtag: status?.etag })
                .then(res => {
                  saveLastSyncTime(res.timestamp);
                  saveSyncStatus({ lastSyncTime: res.timestamp, status: 'success', message: res.message, etag: res.etag });
                  if (res.mergedData) {
                    setData(current => reconcileSyncResult(current, res.mergedData!));
                  }
                })
                .catch(err => {
                  saveSyncStatus({ lastSyncTime: lastSync ?? Date.now(), status: 'error', message: err instanceof Error ? err.message : String(err) });
                })
                .finally(() => {
                  syncInProgressRef.current = false;
                  if (syncQueuedRef.current) {
                    syncQueuedRef.current = false;
                    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
                    syncTimerRef.current = window.setTimeout(triggerSync, 500);
                  }
                });
            });
          });
        }
      });
    }

    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(triggerSync, 2500);

    const onWake = () => { triggerSync(); };
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    window.addEventListener('spacenav:webdav-config', onWake);

    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
      window.removeEventListener('spacenav:webdav-config', onWake);
    };
  }, [ready, contentSignature]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      const target = event.target;
      const isInput = target instanceof HTMLElement && (target.matches('input,textarea,select') || target.isContentEditable);

      // Search input specific shortcuts
      if (target === searchRef.current) {
        // Number shortcuts Ctrl+1..9 or Alt+1..9 inside search input to open result
        const isShortcutModifier = (event.ctrlKey || event.altKey) && !event.metaKey;
        if (isShortcutModifier && !event.isComposing) {
          const num = parseInt(event.key, 10);
          if (!isNaN(num) && num >= 1 && num <= searchResults.length) {
            event.preventDefault();
            event.stopPropagation();
            const targetBookmark = searchResults[num - 1];
            if (targetBookmark) {
              openBookmarkResult(targetBookmark, event);
            }
            return;
          }
        }

        const totalNavItems = navItems.length;

        // ArrowUp / ArrowDown navigation inside search input
        if (event.key === 'ArrowDown') {
          if (totalNavItems > 0) {
            event.preventDefault();
            setIsDropdownOpen(true);
            setHasExplicitSelection(true);
            setSelectedIndex(prev => (prev < 0 ? 0 : (prev + 1) % totalNavItems));
          }
          return;
        }

        if (event.key === 'ArrowUp') {
          if (totalNavItems > 0) {
            event.preventDefault();
            setIsDropdownOpen(true);
            setHasExplicitSelection(true);
            setSelectedIndex(prev => (prev <= 0 ? totalNavItems - 1 : (prev - 1) % totalNavItems));
          }
          return;
        }

        // Pressing Enter inside search input (handles priority 1..5, Alt+Enter, direct URL, engines)
        if (event.key === 'Enter') {
          if (event.isComposing) {
            return;
          }

          const selectedTarget = hasExplicitSelection && selectedIndex >= 0 && selectedIndex < navItems.length
            ? (() => {
                const item = navItems[selectedIndex];
                if (item.kind === 'bookmark') return { kind: 'bookmark' as const, bookmark: item.bookmark };
                if (item.kind === 'url') return { kind: 'direct-url' as const, url: item.url };
                if (item.kind === 'engine') return { kind: 'engine' as const, engineId: item.engine };
                return undefined;
              })()
            : undefined;

          const resolution = resolveEnterAction({
            query,
            hasExplicitSelection,
            selectedItem: selectedTarget,
            altKey: event.altKey,
            isComposing: event.isComposing,
            currentEngine,
          });

          if (resolution.action === 'noop') {
            return;
          }

          event.preventDefault();
          if (resolution.action === 'open-bookmark') {
            openBookmarkResult(resolution.bookmark, event);
            return;
          }
          if (resolution.action === 'navigate-url') {
            navigateDirectUrl(resolution.url, event);
            return;
          }
          if (resolution.action === 'search-engine') {
            openSearchEngine(resolution.engine, resolution.query);
            return;
          }
          return;
        }

        // Esc: 首次清空搜索关键词，再次关闭面板并退出搜索。
        if (event.key === 'Escape') {
          event.preventDefault();
          if (query.length > 0) {
            setQuery('');
            setSelectedIndex(-1);
            setHasExplicitSelection(false);
            setIsDropdownOpen(false);
          } else {
            setIsDropdownOpen(false);
            searchRef.current?.blur();
          }
          return;
        }
      }

      // Global shortcuts: / or Ctrl+K to focus search bar
      const isInteractive = target instanceof HTMLElement && (
        target.matches('a, button, summary') &&
        !target.matches('.space-pill, .folder-item')
      );
      const hasModal = !!(editor || showWebDav || manage || bookmarkMenu);
      const canFocusSearch = !isInput && !isInteractive && !hasModal;

      if (canFocusSearch && !event.isComposing) {
        if (
          (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) ||
          ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !event.altKey)
        ) {
          event.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
          if (query.trim()) setIsDropdownOpen(true);
          return;
        }
      }

      // Esc outside search input closes dialogs/menus
      if (event.key === 'Escape' && !editor) {
        if (isDropdownOpen) {
          event.preventDefault();
          setIsDropdownOpen(false);
          return;
        }
        const allOpenDetails = document.querySelectorAll<HTMLDetailsElement>('details[open]');
        for (const el of allOpenDetails) {
          el.removeAttribute('open');
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor, showWebDav, manage, bookmarkMenu, searchResults, selectedIndex, hasExplicitSelection, navItems, isDropdownOpen, query, network, currentEngine]);
  useEffect(() => {
    if (!notice) { setUndo(null); return; }
    const timer = window.setTimeout(() => { setNotice(''); setUndo(null); }, 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function change(update: (value: NavData) => NavData) {
    try { setData(update); return true; }
    catch (reason) { setNotice(reason instanceof Error ? reason.message : String(reason)); return false; }
  }
  function setPreference(patch: Partial<NavData['preferences']>) { setData(previous => ({ ...previous, preferences: { ...previous.preferences, ...patch, updatedAt: Math.max(Date.now(), (previous.preferences.updatedAt ?? 0) + 1, patch.updatedAt ?? 0) } })); }
  function changeSpace(id: string) {
    change(value => ({
      ...value,
      preferences: {
        ...value.preferences,
        spaceId: id,
      },
    }));
    setQuery('');
    setNotice('');
  }
  function selectFolder(id: string | null) {
    change(value => ({
      ...value,
      preferences: {
        ...value.preferences,
        selectedFolders: { ...value.preferences.selectedFolders, [spaceId]: id },
      },
    }));
  }
  function changeDisplay(scope: DisplayScope, patch: DisplayPatch) { change(value => updateDisplay(value, scope, patch)); }
  function setFolderView(mode: ViewMode) { changeDisplay({ kind: 'folder', spaceId, folderId }, { view: mode }); }
  function openDisplayMenu(scope: DisplayMenuScope, anchor: HTMLElement) {
    if (displayMenu?.anchor === anchor) { closeDisplayMenu(); return; }
    displayAnchor.current = anchor;
    closeBookmarkMenu(); setManage(null); setDisplayMenu({ scope, anchor });
  }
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
      next = editor.spaceId ? updateSpace(data, editor.spaceId, { name, icon: String(form.get('icon') ?? 'work') }) : { ...data, spaces: [...data.spaces, { id, name, icon: String(form.get('icon') ?? 'work') }], preferences: { ...data.preferences, spaceId: id, updatedAt: Date.now() } };
    } else if (editor.kind === 'folder') {
      if (!name) throw new Error('请输入名称。');
      if (!data.spaces.some(item => item.id === spaceId)) throw new Error('Space 已不存在。');
      next = editor.folderId ? updateFolder(data, editor.folderId, { name }) : { ...data, folders: [...data.folders, { id, spaceId, name }], preferences: { ...data.preferences, selectedFolders: { ...data.preferences.selectedFolders, [spaceId]: id }, updatedAt: Date.now() } };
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
      const tagId = String(form.get('tagId') ?? '') || null;
      next = saveBookmark(data, {
        ...previous, id: previous?.id ?? id, spaceId: previous?.spaceId ?? spaceId, folderId: previous ? previous.folderId : folderId,
        name, groupId: String(form.get('groupId') ?? '') || null,
        tagId,
        internalUrl: String(form.get('internalUrl') ?? '').trim() || undefined,
        externalUrl: String(form.get('externalUrl') ?? '').trim() || undefined,
        icon: String(form.get('icon') ?? '').trim() || 'auto', color: previous?.color ?? 'blue',
      });
    }
    return next;
    }); setEditor(null); setQuery('');
    setNotice(editor.kind === 'deleteGroup' ? '分组已删除，所有书签已保留并移入未分组。' : '已保存');
  }

  function beginSortDrag(event: DragEvent, item: SortDrag) {
    setDisplayMenu(null);
    event.stopPropagation(); event.dataTransfer.clearData(); startDrag(event, item);
    sortDragRef.current = item; setSortDrag(item); setSortTarget(null);
    if (item.type === 'bookmark') suppressedBookmarkClick.current = { id: item.id, until: Infinity };
  }
  function endSortDrag() {
    if (suppressedBookmarkClick.current) suppressedBookmarkClick.current.until = Date.now() + 250;
    sortDragRef.current = null; setSortDrag(null); setSortTarget(null);
  }
  useEffect(() => { endSortDrag(); }, [spaceId, folderId, query]);
  useEffect(() => {
    const cancelOutsideDrop = (event: globalThis.DragEvent) => {
      if (!sortDragRef.current || event.defaultPrevented) return;
      event.preventDefault();
      if (event.type === 'drop') endSortDrag();
      else if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };
    document.addEventListener('dragover', cancelOutsideDrop);
    document.addEventListener('drop', cancelOutsideDrop);
    return () => {
      document.removeEventListener('dragover', cancelOutsideDrop);
      document.removeEventListener('drop', cancelOutsideDrop);
    };
  }, []);
  function navigationDragOver(event: DragEvent) {
    if (sortDragRef.current) { event.dataTransfer.dropEffect = 'none'; return; }
    dragOver(event);
  }
  function sectionSortTarget(event: DragEvent, groupId: string | null): SortTarget | null {
    const dragged = sortDragRef.current;
    if (!dragged) return null;
    if (dragged.type === 'group') {
      if (!groupId || !canSortDrop(data, dragged, groupId)) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      return { id: groupId, edge: event.clientY < (rect.top + rect.bottom) / 2 ? 'before' : 'after' };
    }
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('.bookmarks .bookmark-item')];
    const target = bookmarkDropTarget(cards.map(card => {
      const { left, right, top, bottom } = card.getBoundingClientRect();
      return { id: card.dataset.bookmarkId!, left, right, top, bottom };
    }), event.clientX, event.clientY);
    return target && canSortDrop(data, dragged, target.id) ? target : null;
  }
  function onSectionDragOver(event: DragEvent, groupId: string | null) {
    const target = sectionSortTarget(event, groupId);
    event.dataTransfer.dropEffect = target ? 'move' : 'none';
    if (target) event.preventDefault();
    setSortTarget(previous => previous?.id === target?.id && previous?.edge === target?.edge ? previous : target);
  }
  function onSectionDrop(event: DragEvent, groupId: string | null) {
    event.preventDefault(); event.stopPropagation();
    const dragged = sortDragRef.current;
    const payload = readDrag(event);
    const target = sectionSortTarget(event, groupId);
    if (dragged && payload?.type === dragged.type && payload.id === dragged.id && target && applySortDrop(data, dragged, target) !== data) {
      change(value => applySortDrop(value, dragged, target));
    }
    endSortDrag();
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
    const tag = (data.tags ?? []).find(t => t.id === bookmark.tagId && t.spaceId === bookmark.spaceId);
    const tagBadge = tag ? <span className={`bookmark-tag tag-color-${tag.color}`} title={tag.name}>{tag.name}</span> : null;
    const details = mode === 'grid' ? (
      <>
        <SiteIcon bookmark={bookmark} url={url} />
        <span className="bookmark-text">
          <span className="bookmark-name">{bookmark.name}</span>
          <span className={`bookmark-url ${url ? '' : 'unavailable-text'}`} title={url}>{url || '请编辑有效地址'}</span>
          {tagBadge}
        </span>
      </>
    ) : (
      <>
        <SiteIcon bookmark={bookmark} url={url} />
        <span className="bookmark-text">
          <span className="bookmark-name">{bookmark.name}</span>
          <span className={`bookmark-url ${url ? '' : 'unavailable-text'}`} title={url}>{url || '请编辑有效地址'}</span>
        </span>
        {tagBadge}
        <span className="open-indicator" aria-hidden="true">↗</span>
      </>
    );
    return <div key={bookmark.id} className={`bookmark-item ${sortDrag?.type === 'bookmark' && sortDrag.id === bookmark.id ? 'is-dragging' : ''}`} data-bookmark-id={bookmark.id} data-drop-edge={sortDrag?.type === 'bookmark' && sortTarget?.id === bookmark.id ? sortTarget.edge : undefined} draggable={true}
      onClickCapture={event => {
        const suppressed = suppressedBookmarkClick.current;
        if (suppressed?.id === bookmark.id && Date.now() < suppressed.until) { event.preventDefault(); event.stopPropagation(); suppressedBookmarkClick.current = null; }
      }}
      onContextMenu={event => openBookmarkMenu(event, bookmark.id)}
      onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openBookmarkMenu(event, bookmark.id); }}
      onDragStart={event => {
        if ((event.target as HTMLElement).closest('details,button,input,select')) { event.preventDefault(); return; }
        beginSortDrag(event, { type: 'bookmark', id: bookmark.id });
      }}
      onDragEnd={endSortDrag}>
      {url ? <a className="bookmark-card" href={url} title={`${bookmark.name}\n${url}`}>{details}</a> : <button className="bookmark-card unavailable" title={bookmark.name} onClick={() => setEditor({ kind: 'bookmark', bookmarkId: bookmark.id, groupId: bookmark.groupId ?? null })}>{details}</button>}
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
    const items = group ? currentFolderBookmarks.filter(item => item.groupId === group.id) : ungrouped;
    const collapsed = group?.collapsed ?? ungroupedCollapsed[key] ?? false;
    const display = resolveDisplay(data, spaceId, folderId, group?.id);
    const mode = display.view;
    return <section key={id} className={`bookmark-group ${sortDrag?.type === 'group' && sortDrag.id === id ? 'is-dragging' : ''}`} data-group-id={id} data-sort-edge={sortDrag?.type === 'group' && sortTarget?.id === id ? sortTarget.edge : undefined}
      onDragOver={event => onSectionDragOver(event, group?.id ?? null)}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSortTarget(null); }}
      onDrop={event => onSectionDrop(event, group?.id ?? null)}>
      <div className="group-heading">
        <button className="group-toggle" aria-expanded={!collapsed} aria-label={`${collapsed ? '展开' : '折叠'} ${group?.name ?? '未分组'}`} onClick={() => group ? change(value => updateGroup(value, group.id, { collapsed: !value.groups.find(item => item.id === group.id)?.collapsed })) : change(value => ({ ...value, preferences: { ...value.preferences, ungroupedCollapsed: { ...value.preferences.ungroupedCollapsed, [key]: !value.preferences.ungroupedCollapsed?.[key] } } }))}>
          <span className={`group-chevron ${collapsed ? 'collapsed' : ''}`} aria-hidden="true">▾</span><span className="group-name">{group?.name ?? '未分组'}</span><span className="group-count">{items.length}</span>
        </button>
        <div className="group-actions">{group && <button className="group-drag" draggable title="拖动分组排序" aria-label={`拖动分组 ${group.name}`} onDragStart={event => beginSortDrag(event, { type: 'group', id: group.id })} onDragEnd={endSortDrag}>⠿</button>}{group && <button className="icon-button" aria-label={`在 ${group?.name ?? '未分组'} 添加书签`} title="添加书签" onClick={() => setEditor({ kind: 'bookmark', groupId: group?.id ?? null })}><Icon name="plus" size={16} /></button>}
          {group && <details onKeyDown={closeOnEscape}><summary className="group-menu-trigger" title="分组操作" aria-label={`${group.name} 分组操作`}>⋯</summary><div className="action-menu group-action-menu">
            <button onClick={event => { const anchor = event.currentTarget.closest('details')!.querySelector<HTMLElement>('summary')!; closeMenu(event); openDisplayMenu({ kind: 'group', spaceId, folderId, groupId: group.id }, anchor); }}>展示设置…</button>
            <button onClick={event => { closeMenu(event); setEditor({ kind: 'group', groupId: group.id }); }}>重命名</button>
            <button disabled={currentGroups[0]?.id === group.id} onClick={event => { closeMenu(event); moveGroupBy(group, -1); }}>上移</button>
            <button disabled={currentGroups[currentGroups.length - 1]?.id === group.id} onClick={event => { closeMenu(event); moveGroupBy(group, 1); }}>下移</button>
            <button className="danger-text" onClick={event => { closeMenu(event); setEditor({ kind: 'deleteGroup', groupId: group.id }); }}>删除分组</button>
          </div></details>}
        </div>
      </div>
      {!collapsed && (items.length ? <div className={`bookmarks ${mode}`} style={{ '--list-column-limit': display.listColumns === 'auto' ? 4 : display.listColumns } as CSSProperties} data-density={display.listDensity} data-show-url={display.showUrl} aria-label={`${group?.name ?? '未分组'} 的书签`}>{items.map(item => bookmarkCard(item, mode))}</div> : <div className="group-empty">暂无书签 <button onClick={() => setEditor({ kind: 'bookmark', groupId: group?.id ?? null })}>添加书签</button></div>)}
    </section>;
  }

  const renderedBookmarkGroups = useMemo(() => {
    return (
      <>
        {currentGroups.map(groupSection)}
        {ungrouped.length > 0 && groupSection(null)}
        {!currentGroups.length && !ungrouped.length && (
          <div className="empty-state">
            <Icon name="folder" size={36} />
            <h2>文件夹还是空的</h2>
            <p>添加书签，或创建分组整理网站。</p>
            <button className="button" onClick={() => setEditor({ kind: 'bookmark', groupId: null })}>
              添加第一个书签
            </button>
          </div>
        )}
      </>
    );
  }, [
    currentGroups,
    ungrouped,
    currentFolderBookmarks,
    sortDrag,
    sortTarget,
    network,
    data,
    spaceId,
    folderId,
    view,
    key,
    ungroupedCollapsed,
  ]);

  if (!ready) return <div className="load-state" role="status">{storageError ? <><p>{storageError}</p><button className="button" onClick={retry}>重试读取</button></> : '正在读取本地导航…'}</div>;
  return <div className="app-shell" onDragOver={event => {
    if (sortDragRef.current && !event.defaultPrevented) { event.preventDefault(); event.dataTransfer.dropEffect = 'none'; }
  }} onDrop={event => {
    if (sortDragRef.current) { event.preventDefault(); endSortDrag(); }
  }}>
    <header className="top-area"><div className="top-row">
      <div className="space-strip"><nav aria-label="Space 工作空间" className="spaces">{spaces.map(item => <button key={item.id} ref={item.id === spaceId ? activeSpaceRef : undefined} className={`space-pill ${item.id === spaceId ? 'active' : ''}`} aria-label={item.name} aria-description="右键或 Shift+F10 管理 Space，拖动排序" draggable onDragStart={event => startDrag(event, { type: 'space', id: item.id })} onDragOver={navigationDragOver} onDrop={event => { const dragged = readDrag(event); if (dragged?.type === 'space') { event.preventDefault(); change(value => reorderSpace(value, dragged.id, item.id)); } }} onContextMenu={event => openManage(event, 'space', item.id)} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openManage(event, 'space', item.id); }} aria-pressed={item.id === spaceId} onClick={() => changeSpace(item.id)} title={item.name}><Icon name={item.icon} size={18} />{item.id === spaceId && <span>{item.name}</span>}</button>)}</nav><button className="add-space" aria-label="新建 Space" onClick={() => setEditor({ kind: 'space' })}><Icon name="plus" /></button></div>
      <div className="search-container" ref={searchContainerRef}>
        <div className={`search-row ${isDropdownOpen && searching ? 'dropdown-active' : ''}`}>
          <Icon name="search" />
          <input
            ref={searchRef}
            aria-label="搜索书签"
            placeholder={scope === 'space' ? `搜索「${space.name}」的全部书签 (/ 或 Ctrl+K)` : `搜索「${folderName}」的书签 (/ 或 Ctrl+K)`}
            value={query}
            onClick={() => { if (query.trim()) setIsDropdownOpen(true); }}
            onFocus={() => { if (query.trim()) setIsDropdownOpen(true); }}
            onChange={event => {
              setQuery(event.target.value);
              setSelectedIndex(-1);
              setHasExplicitSelection(false);
              setIsDropdownOpen(true);
            }}
          />
          {query && (
            <button
              className="clear-search"
              aria-label="清空搜索"
              onClick={() => {
                setQuery('');
                setSelectedIndex(-1);
                setHasExplicitSelection(false);
                setIsDropdownOpen(false);
                searchRef.current?.focus();
              }}
            >
              <Icon name="close" size={16} />
            </button>
          )}
          <select aria-label="搜索范围" value={scope} onChange={event => { setScope(event.target.value as SearchScope); setSelectedIndex(-1); setHasExplicitSelection(false); }}>
            <option value="space">当前 Space</option>
            <option value="folder">当前文件夹</option>
          </select>
          <kbd title={directUrl ? `按 Enter 访问 ${directUrl}，/ 或 Ctrl+K 聚焦，Alt+Enter 直接联网搜索` : "按 Enter 打开当前选中书签或搜索，/ 或 Ctrl+K 聚焦，Alt+Enter 直接联网搜索"}>↵</kbd>
        </div>
        {isDropdownOpen && searching && (
          <div className="search-dropdown-menu" role="listbox" aria-label="搜索结果">
            {directUrl && (
              <>
                <div className="dropdown-section-header">
                  <span>快捷直达</span>
                  <span className="section-count">↵ 直接访问</span>
                </div>
                {(() => {
                  const itemIndex = navItems.findIndex(item => item.kind === 'url');
                  const isSelected = hasExplicitSelection && selectedIndex === itemIndex;
                  return (
                    <div
                      key="direct-url-action"
                      ref={el => { if (isSelected) selectedItemRef.current = el; }}
                      className={`search-dropdown-item search-dropdown-engine-item ${isSelected ? 'selected' : ''}`}
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => {
                        setSelectedIndex(itemIndex);
                        setHasExplicitSelection(true);
                      }}
                      onClick={e => navigateDirectUrl(directUrl, e)}
                    >
                      <div className="item-icon-wrapper search-engine-badge" data-engine="url">
                        <Icon name="link" size={14} />
                      </div>
                      <div className="item-info">
                        <div className="item-title">
                          访问 <strong>{directUrl}</strong>
                        </div>
                        <div className="item-subtitle">
                          <span className="item-url">直接在当前标签页打开</span>
                        </div>
                      </div>
                      <div className="item-meta">
                        {(!hasExplicitSelection || isSelected) && (
                          <span className="dropdown-enter-hint"><kbd>↵</kbd> 访问</span>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </>
            )}

            {searchResults.length > 0 && (
              <>
                <div className="dropdown-section-header">
                  <span>搜索结果</span>
                  <span className="section-count">{searchResults.length} 个结果</span>
                </div>
                {searchResults.map((b, index) => {
                  const itemIndex = navItems.findIndex(item => item.kind === 'bookmark' && item.bookmark.id === b.id);
                  const isSelected = hasExplicitSelection && selectedIndex === itemIndex;
                  const bFolder = folders.find(f => f.id === b.folderId)?.name ?? '未分类';
                  const bGroup = groups.find(g => g.id === b.groupId)?.name ?? '未分组';
                  const pathStr = `${bFolder} / ${bGroup}`;
                  const resolved = resolveUrl(b, network);
                  return (
                    <div
                      key={b.id}
                      ref={el => { if (isSelected) selectedItemRef.current = el; }}
                      className={`search-dropdown-item ${isSelected ? 'selected' : ''}`}
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => {
                        setSelectedIndex(itemIndex);
                        setHasExplicitSelection(true);
                      }}
                      onClick={e => openBookmarkResult(b, e)}
                    >
                      <div className="item-icon-wrapper">
                        <SiteIcon bookmark={b} url={resolved} />
                      </div>
                      <div className="item-info">
                        <div className="item-title">
                          <span className="item-title-text">{renderHighlight(b.name, query.trim())}</span>
                          {(() => {
                            const tag = (data.tags ?? []).find(t => t.id === b.tagId && t.spaceId === b.spaceId);
                            return tag ? <span className={`bookmark-tag tag-color-${tag.color}`}>{tag.name}</span> : null;
                          })()}
                        </div>
                        <div className="item-subtitle">
                          <span className="item-path">{pathStr}</span>
                          <span className="item-sep">·</span>
                          <span className="item-url" title={resolved || '未配置有效地址'}>
                            {resolved ? renderHighlight(resolved, query.trim()) : '未配置有效地址'}
                          </span>
                        </div>
                      </div>
                      <div className="item-meta">
                        {isSelected && (
                          <span className="dropdown-enter-hint"><kbd>↵</kbd> 打开</span>
                        )}
                        {index < 9 && (
                          <span className="dropdown-shortcut" title={`按 Ctrl+${index + 1} 或 Alt+${index + 1} 直接打开`}>Ctrl+{index + 1}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            )}

            {searchResults.length === 0 && !directUrl ? (
              <div className="search-dropdown-empty">
                <Icon name="search" size={13} />
                <span>使用 Google / Bing 搜索</span>
                <span className="section-count">↵ / Alt+↵</span>
              </div>
            ) : (
              <div className="dropdown-section-header">
                <span>使用 Google / Bing 搜索</span>
                <span className="section-count">Alt+↵ 联网搜索</span>
              </div>
            )}
            {engineList.map((engId) => {
              const itemIndex = navItems.findIndex(item => item.kind === 'engine' && item.engine === engId);
              const isSelected = hasExplicitSelection && selectedIndex === itemIndex;
              const item = SEARCH_ENGINES[engId];
              const isDefault = engId === currentEngine;
              return (
                <div
                  key={engId}
                  ref={el => { if (isSelected) selectedItemRef.current = el; }}
                  className={`search-dropdown-item search-dropdown-engine-item ${isSelected ? 'selected' : ''}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => {
                    setSelectedIndex(itemIndex);
                    setHasExplicitSelection(true);
                  }}
                  onClick={() => openSearchEngine(engId, query)}
                >
                  <div className="item-icon-wrapper search-engine-badge" data-engine={engId}>
                    {engId === 'google' ? 'G' : 'b'}
                  </div>
                  <div className="item-info">
                    <div className="item-title">
                      在 <strong>{item.name}</strong> 搜索「{query.trim()}」
                    </div>
                    <div className="item-subtitle">
                      <span className="item-url">{item.url(query.trim())}</span>
                    </div>
                  </div>
                  <div className="item-meta">
                    {isSelected ? (
                      <span className="dropdown-enter-hint"><kbd>↵</kbd> 搜索</span>
                    ) : isDefault && !hasExplicitSelection && !directUrl ? (
                      <span className="dropdown-enter-hint" title="默认搜索引擎，按 Enter 或 Alt+Enter 搜索"><kbd>↵</kbd> 搜索</span>
                    ) : isDefault ? (
                      <span className="dropdown-shortcut" title="默认搜索引擎，按 Alt+Enter 直接打开">默认 · Alt+↵</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="top-tools"><div className="network-control" role="group" aria-label="网络模式"><button aria-label="内网" title="内网" aria-pressed={network === 'internal'} onClick={() => setPreference({ network: 'internal' })}>内</button><button aria-label="外网" title="外网" aria-pressed={network === 'external'} onClick={() => setPreference({ network: 'external' })}>外</button></div><button type="button" className="sync-tool-button" title="WebDAV 云同步" aria-label="WebDAV 云同步" onClick={() => setShowWebDav(true)}><Icon name="cloud" size={16} /></button><details ref={settingsRef} className="settings-info" onKeyDown={closeOnEscape}><summary aria-label="设置" title="设置"><Icon name="settings" /></summary><div className="settings-panel">
        <strong>外观与主题</strong>
        <div className="theme-options-grid" role="radiogroup" aria-label="主题选择">
          {THEMES.map(t => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={theme === t.id}
              className={`theme-option-card ${theme === t.id ? 'active' : ''}`}
              onClick={() => { const updatedAt = Math.max(Date.now(), (preferences.updatedAt ?? 0) + 1, (preferences.themeUpdatedAt ?? 0) + 1); setPreference({ theme: t.id, themeUpdatedAt: updatedAt, updatedAt }); }}
              title={t.name}
            >
              <div className="theme-preview-palette" style={{ background: t.previewBg }}>
                <span className="palette-dot" style={{ background: t.primaryColor }} />
                <span className="palette-dot" style={{ background: t.accentColor }} />
              </div>
              <span className="theme-name">{t.name}</span>
            </button>
          ))}
        </div>
        <PanelOpacityControls value={preferences.panelOpacity} revision={preferences.panelOpacityUpdatedAt} theme={theme} hasWallpaper={wallpaper.settings.enabled && !!wallpaper.settings.asset} ready={ready} onCommit={commitPanelOpacity} />
        <GlassBlurControls value={preferences.glassBlur} revision={preferences.glassBlurUpdatedAt} ready={ready} onCommit={commitGlassBlur} />
        <strong>默认搜索引擎</strong>
        <div className="search-engine-options-grid" role="radiogroup" aria-label="默认搜索引擎">
          {(['google', 'bing'] as const).map(engId => (
            <button
              key={engId}
              type="button"
              role="radio"
              aria-checked={currentEngine === engId}
              className={`search-engine-card ${currentEngine === engId ? 'active' : ''}`}
              onClick={() => setPreference({ searchEngine: engId, updatedAt: Date.now() })}
              title={`设为默认搜索引擎：${SEARCH_ENGINES[engId].name}`}
            >
              <span className="search-engine-badge" data-engine={engId}>{engId === 'google' ? 'G' : 'b'}</span>
              <span className="search-engine-name">{SEARCH_ENGINES[engId].name}</span>
            </button>
          ))}
        </div>
        <WallpaperControls settings={wallpaper.settings} status={wallpaper.status} onUpload={wallpaper.upload} onChange={wallpaper.change} onCommit={wallpaper.flushDisplay} />
        <strong>默认展示设置</strong>
        <DisplaySettings label="全局默认" overrides={globalDisplay} effective={globalDisplay} onChange={patch => changeDisplay({ kind: 'global' }, patch)} />
        <DisplaySettings label={`Space · ${space.name}`} overrides={getDisplayOverrides(space)} effective={resolveSpaceDisplay(data, spaceId)} inherited={globalDisplay} inheritLabel="全局" onChange={patch => changeDisplay({ kind: 'space', spaceId }, patch)} />
        <button type="button" className="webdav-open-button" onClick={event => { closeMenu(event); setShowWebDav(true); }}><Icon name="cloud" size={14} /> WebDAV 云同步设置</button></div></details></div>
    </div></header>
    {storageError && <div className="storage-error" role="alert">{storageError}<button onClick={retry}>重试保存</button><button onClick={() => { if (window.confirm('放弃本页所有尚未保存的修改并重新读取本地数据？已保存的数据不会删除。')) { discardPending(); setUndo(null); setNotice(''); setEditor(null); } }}>放弃未保存更改</button></div>}
    <main className="workspace">
      <aside className="sidebar" aria-label="当前 Space 的目录"><div className="sidebar-caption">目录 <span>{currentFolders.length + 1}</span></div><nav aria-label="文件夹" className="folder-list">{[{ id: null, name: '未分类' }, ...currentFolders].map(folder => <button key={folder.id ?? 'uncategorized'} className={`folder-item ${folderId === folder.id ? 'active' : ''}`} aria-current={folderId === folder.id ? 'page' : undefined} title={folder.id ? folder.name + ' · 右键管理，拖动排序' : '未分类（Space 根目录）'} draggable={folder.id !== null} onDragStart={event => { if (folder.id) startDrag(event, { type: 'folder', id: folder.id }); }} onContextMenu={event => { if (folder.id) openManage(event, 'folder', folder.id); }} onKeyDown={event => { if (folder.id && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) openManage(event, 'folder', folder.id); }} onClick={() => selectFolder(folder.id)} onDragOver={navigationDragOver} onDrop={event => {
        const dragged = readDrag(event); if (dragged?.type === 'folder' && folder.id) { event.preventDefault(); change(value => reorderFolder(value, dragged.id, folder.id!)); return; } if (dragged?.type === 'bookmark' || dragged?.type === 'group') { event.preventDefault(); endSortDrag(); }
      }}><Icon name={folder.id === null ? 'bookmark' : 'folder'} /><span>{folder.name}</span><small>{spaceBookmarks.filter(item => item.folderId === folder.id).length}</small></button>)}</nav><button className="new-folder" onClick={() => setEditor({ kind: 'folder' })}><Icon name="plus" size={18} />新建文件夹</button></aside>
      <section className="content" aria-labelledby="content-title"><h1 id="content-title" className="sr-only">{folderName}</h1>
        <div className="content-heading"><div className="view-control" role="group" aria-label="展示模式"><button aria-label="图标视图" title="文件夹使用图标视图" aria-pressed={view === 'grid'} onClick={() => setFolderView('grid')}><Icon name="grid" size={16} /></button><button aria-label="列表视图" title="文件夹使用列表视图" aria-pressed={view === 'list'} onClick={() => setFolderView('list')}><Icon name="list" size={18} /></button><button aria-label="文件夹展示设置" title="展示设置" aria-haspopup="dialog" aria-expanded={displayMenu?.scope.kind === 'folder'} onClick={event => openDisplayMenu({ kind: 'folder', spaceId, folderId }, event.currentTarget)}><Icon name="sliders" size={17} /></button></div><div className="navigation-actions"><button className="new-group-button" onClick={() => setEditor({ kind: 'group' })}><Icon name="plus" size={14} />新建分组</button><button className="button add-bookmark" aria-label="添加书签" title="添加书签" onClick={() => setEditor({ kind: 'bookmark', groupId: null })}><Icon name="plus" size={18} />添加书签</button></div></div>
        <div className="bookmark-scroll">
          {renderedBookmarkGroups}
        </div>
      </section>
    </main>
    <div className={`toast ${notice ? 'visible' : ''}`} role="status" aria-live="polite">{notice}{undo && <button ref={undoButton} onClick={() => { if (change(value => { const deletedAt = (value as NavData & { tombstones?: { id: string; deletedAt: number }[] }).tombstones?.find(item => item.id === undo.id)?.deletedAt ?? 0; return restoreBookmark(value, { ...undo, updatedAt: Math.max(Date.now(), deletedAt + 1) }); })) { setUndo(null); setNotice('已撤销删除'); } }}>撤销</button>}</div>
    {displayMenu && displayScope && <DisplaySettingsPopover anchor={displayMenu.anchor} label={displayLabel}
      overrides={getDisplayOverrides(displayScope.kind === 'group' ? displayGroup : preferences.folderViews[folderKey(displayScope.spaceId, displayScope.folderId)])}
      effective={resolveDisplay(data, displayScope.spaceId, displayScope.folderId, displayScope.kind === 'group' ? displayScope.groupId : undefined)}
      inherited={displayScope.kind === 'group' ? resolveDisplay(data, displayScope.spaceId, displayScope.folderId) : resolveSpaceDisplay(data, displayScope.spaceId)}
      inheritLabel={displayScope.kind === 'group' ? '文件夹' : 'Space'} onChange={patch => changeDisplay(displayScope, patch)} onClose={closeDisplayMenu} />}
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
    {editor && <NavigationDialog editor={editor} data={data} spaceId={spaceId} folderId={folderId} onClose={() => setEditor(null)} onSave={saveDialog} onSaveTag={tag => setData(prev => saveTag(prev, tag))} onDeleteTag={tagId => { setData(prev => removeTag(prev, tagId)); setNotice('标签已删除'); }} />}
    {showWebDav && <WebDavDialog onWallpaperSync={(config, snapshot, forcePublish = true) => wallpaper.requestSync(config, forcePublish, snapshot)} data={data} onClose={() => setShowWebDav(false)} onApplyData={updated => setData(current => reconcileSyncResult(current, updated))} onNotify={msg => setNotice(msg)} />}
  </div>;
}
