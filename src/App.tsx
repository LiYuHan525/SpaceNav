import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent } from 'react';
import { BookmarkContextMenu } from './BookmarkContextMenu';
import type { BookmarkAction } from './BookmarkContextMenu';
import type { Bookmark, DisplayPatch, DisplayScope, Group, NavData, SearchEngine } from './data';
import { resolveUrl, SEARCH_ENGINES } from './data';
import { FEATURES } from './features';
import { GroupSection } from './GroupSection';
import { Icon } from './Icon';
import { generateUuid } from './id';
import { NavigationDialog } from './NavigationDialog';
import type { Editor } from './NavigationDialog';
import { SettingsDialog } from './SettingsDialog';
import type { SettingsTab } from './SettingsDialog';
import { bookmarkDropTarget } from './bookmarkDrop';
import { applySortDrop, canSortDrop } from './dragSort';
import type { SortDrag, SortTarget } from './dragSort';
import {
  addGroup,
  deleteFolder,
  deleteGroup,
  deleteSpace,
  duplicateBookmark,
  folderKey,
  getDisplayOverrides,
  moveBookmark,
  removeBookmark,
  removeTag,
  reorderFolder,
  reorderGroup,
  reorderSpace,
  resolveDisplay,
  restoreBookmark,
  saveBookmark,
  saveTag,
  updateDisplay,
  updateFolder,
  updateGroup,
  updateSpace,
  validUrl,
} from './model';
import type { SearchScope } from './search';
import { resolveDirectUrl, resolveEnterAction, searchBookmarks } from './search';
import {
  isExtension,
  isServerMode,
  loadLastSyncTime,
  loadServerConnection,
  loadSyncStatus,
  saveLastSyncTime,
  saveServerConnection,
  saveSyncStatus,
  SERVER_CONNECTION_KEY,
  setServerMode,
  STORAGE_KEY,
} from './storage';
import {
  downloadExtensionPackage,
  fetchServerSession,
  normalizeServerUrl,
  setActiveRemoteConnection,
  syncWithRemoteServer,
  type PublicUser,
} from './apiClient';
import {
  checkForExtensionUpdate,
  dismissUpdateVersion,
  getDismissedUpdateVersion,
  shouldShowUpdateBadge,
  type ExtensionUpdateState,
} from './extensionUpdate';
import { LockScreen } from './LockScreen';
import { SpaceLockDialog } from './SpaceLockDialog';
import type { SpaceLockAction } from './SpaceLockDialog';
import { loadSpaceLocks, saveSpaceLocks, verifySpacePassword } from './spaceLock';
import { VaultDialog } from './VaultDialog';
import { generateTotpCode } from './totp';
import { resolveExtensionFavicon, syncAllBookmarkFavicons } from './faviconSync';
import { matchVaultEntriesForBookmark, type VaultEntry } from './vault';
import { loadLocalVaultCache, markVaultEntryUsed, syncVaultWithServer, VAULT_CACHE_KEY, VAULT_META_KEY, type VaultSyncMeta } from './vaultClient';
import { useNavigation } from './useNavigation';
import { usePinyinIndex } from './usePinyinIndex';
import { useWallpaper } from './useWallpaper';
import { reconcileSyncResult } from './syncMerge';

const DRAG_TYPE = 'application/x-spacenav';
const FOLDER_TONES = ['blue', 'emerald', 'amber', 'purple', 'cyan', 'rose', 'orange', 'indigo'] as const;
type DragItem = { type: 'group' | 'bookmark' | 'space' | 'folder'; id: string };
type FolderFilter = 'all' | string | null;

function readDrag(event: DragEvent): DragItem | null {
  try {
    const item = JSON.parse(event.dataTransfer.getData(DRAG_TYPE));
    return ['group', 'bookmark', 'space', 'folder'].includes(item.type) && typeof item.id === 'string' ? item : null;
  } catch {
    return null;
  }
}

function dragOver(event: DragEvent) {
  if (event.dataTransfer.types.includes(DRAG_TYPE)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }
}

function startDrag(event: DragEvent, item: DragItem) {
  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
  event.dataTransfer.effectAllowed = 'move';
}

const sortOrder = <T extends { order?: number }>(items: T[]) =>
  [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

function formatHost(url?: string): string {
  if (!url) return '未配置地址';
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

const SiteIcon = memo(function SiteIcon({ bookmark, url }: { bookmark: Bookmark; url?: string }) {
  const [failed, setFailed] = useState(false);
  const [prevSource, setPrevSource] = useState<string | undefined>(undefined);
  const [extResolvedUrl, setExtResolvedUrl] = useState<string | null>(null);

  const useExtFavicon = bookmark.icon === 'auto' && Boolean(url) && isExtension();
  useEffect(() => {
    if (!useExtFavicon || !url) {
      setExtResolvedUrl(null);
      return;
    }
    let active = true;
    void resolveExtensionFavicon(url).then(resolved => {
      if (active) setExtResolvedUrl(resolved);
    });
    return () => {
      active = false;
    };
  }, [useExtFavicon, url]);

  let source: string | undefined;
  if (useExtFavicon) {
    source = extResolvedUrl ?? undefined;
  } else if (bookmark.icon === 'auto' && url && isServerMode()) {
    source = `/api/favicon?url=${encodeURIComponent(url)}`;
  }
  if (prevSource !== source) {
    setPrevSource(source);
    setFailed(false);
  }
  const hasFavicon = Boolean(source && !failed);
  const fallback = bookmark.icon === 'auto' ? bookmark.name.slice(0, 2).toUpperCase() : bookmark.icon;
  return (
    <span className={`site-icon ${bookmark.color}${hasFavicon ? ' has-favicon' : ''}`} aria-hidden="true">
      {hasFavicon ? <img src={source} alt="" onError={() => setFailed(true)} /> : fallback}
    </span>
  );
});

function renderHighlight(text: string, q: string) {
  if (!q.trim()) return text;
  const qTrim = q.trim();
  const index = text.toLowerCase().indexOf(qTrim.toLowerCase());
  if (index === -1) return text;
  return (
    <>
      {text.slice(0, index)}
      <span className="search-highlight">{text.slice(index, index + qTrim.length)}</span>
      {text.slice(index + qTrim.length)}
    </>
  );
}

function WorkspaceApp({
  currentUser,
  onLockSession,
}: {
  currentUser?: PublicUser | null;
  onLockSession?: () => void;
}) {
  const { data, setData, ready, error: storageError, retry, discardPending } = useNavigation();
  const wallpaper = useWallpaper(data, setData, ready);
  const { spaces, folders, groups, bookmarks, preferences } = data;
  const { spaceId, network } = preferences;
  const theme = preferences.theme ?? 'ocean-glass';

  useEffect(() => {
    if (!ready) return;
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('spacenav_theme', theme);
    } catch {}
  }, [theme, ready]);

  const [openInNewTab, setOpenInNewTab] = useState<boolean>(() => {
    try {
      return localStorage.getItem('spacenav_open_in_new_tab') === 'true';
    } catch {
      return false;
    }
  });
  const updateOpenInNewTab = useCallback((next: boolean) => {
    setOpenInNewTab(next);
    try {
      localStorage.setItem('spacenav_open_in_new_tab', next ? 'true' : 'false');
    } catch {}
  }, []);

  const [spaceLocks, setSpaceLocks] = useState<Record<string, string>>(() => loadSpaceLocks());
  const [unlockedSpaces, setUnlockedSpaces] = useState<Record<string, boolean>>({});
  const [lockAction, setLockAction] = useState<SpaceLockAction | null>(null);
  const [unlockInput, setUnlockInput] = useState('');
  const [unlockError, setUnlockError] = useState('');

  const isSpaceLocked = useCallback(
    (id: string) => Boolean(spaceLocks[id]) && !unlockedSpaces[id],
    [spaceLocks, unlockedSpaces],
  );
  const currentSpaceLocked = isSpaceLocked(spaceId);

  const [isEditing, setIsEditing] = useState(false);
  const [vaultDialog, setVaultDialog] = useState<{ initialBookmark?: Bookmark } | null>(() =>
    typeof window !== 'undefined' && window.location.hash === '#vault' ? {} : null,
  );
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [vaultMeta, setVaultMeta] = useState<VaultSyncMeta>({ etag: null, dirty: false, lastSyncedAt: null });
  const [vaultMode, setVaultMode] = useState<'server-web' | 'server-remote' | 'local'>('local');
  const [vaultServerUser, setVaultServerUser] = useState<string | undefined>(undefined);
  const [extUpdate, setExtUpdate] = useState<ExtensionUpdateState | null>(null);
  const [dismissedExtVersion, setDismissedExtVersion] = useState<string | null>(() => getDismissedUpdateVersion());
  const [extUpdateDownloading, setExtUpdateDownloading] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    loadLocalVaultCache().then(({ state, meta }) => {
      if (!active) return;
      setVaultEntries(state.entries);
      setVaultMeta(meta);
    });
    syncVaultWithServer().then(res => {
      if (!active) return;
      setVaultEntries(res.state.entries);
      setVaultMeta(res.meta);
      setVaultMode(res.mode);
      setVaultServerUser(res.username ?? currentUser?.username);
    });
    if (isExtension()) {
      const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
        if (area === 'local' && changes[VAULT_CACHE_KEY]) {
          loadLocalVaultCache().then(({ state, meta }) => {
            if (!active) return;
            setVaultEntries(state.entries);
            setVaultMeta(meta);
          });
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => {
        active = false;
        chrome.storage.onChanged.removeListener(listener);
      };
    }
    return () => {
      active = false;
    };
  }, [ready, currentUser?.username]);

  useEffect(() => {
    if (!ready || !isExtension() || bookmarks.length === 0) return;
    const timer = window.setTimeout(() => {
      void syncAllBookmarkFavicons(bookmarks);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [ready, bookmarks]);

  const [dropFolderId, setDropFolderId] = useState<string | null | undefined>(undefined);
  const [folderFilter, setFolderFilter] = useState<FolderFilter>('all');
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('space');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState('');
  const [undo, setUndo] = useState<Bookmark | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (undo) undoButton.current?.focus({ preventScroll: true });
  }, [undo]);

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
  const selectedItemRef = useRef<HTMLDivElement | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [hasExplicitSelection, setHasExplicitSelection] = useState(false);
  const initialFocusDone = useRef(false);

  const [settingsConfig, setSettingsConfig] = useState<{
    tab: SettingsTab;
    displayScope?: DisplayScope;
    groupId?: string | null;
  } | null>(null);

  const openSettings = useCallback((tab: SettingsTab = 'general', displayScope?: DisplayScope, groupId?: string | null) => {
    closeBookmarkMenu();
    setManage(null);
    setSettingsConfig({ tab, displayScope, groupId });
  }, [closeBookmarkMenu]);

  const space = spaces.find(item => item.id === spaceId) ?? spaces[0];
  const currentFolders = useMemo(() => folders.filter(item => item.spaceId === spaceId), [folders, spaceId]);
  const folderId: string | null = folderFilter === 'all' ? null : folderFilter;
  const folderName = folderId ? (currentFolders.find(item => item.id === folderId)?.name ?? '未分类') : '未分类';
  const effectiveSearchScope: SearchScope = folderFilter === 'all' ? 'space' : scope;
  const searching = query.trim().length > 0;

  useEffect(() => {
    if (ready && !initialFocusDone.current && !editor && !settingsConfig) {
      initialFocusDone.current = true;
      searchRef.current?.focus({ preventScroll: true });
    }
  }, [ready, editor, settingsConfig]);

  useEffect(() => {
    if (folderFilter !== 'all' && folderFilter !== null && !currentFolders.some(f => f.id === folderFilter)) {
      setFolderFilter('all');
    }
  }, [folderFilter, currentFolders]);

  const spaceBookmarks = useMemo(() => bookmarks.filter(item => item.spaceId === spaceId), [bookmarks, spaceId]);
  const menuBookmark = bookmarks.find(item => item.id === bookmarkMenu?.id);
  const menuUrl = menuBookmark ? resolveUrl(menuBookmark, network) : undefined;

  const currentEngine: SearchEngine = preferences.searchEngine ?? 'google';
  const engineList = useMemo<SearchEngine[]>(
    () => (currentEngine === 'bing' ? ['bing', 'google'] : ['google', 'bing']),
    [currentEngine],
  );

  const directUrl = useMemo(() => resolveDirectUrl(query), [query]);
  const visibleBookmarks = useMemo(
    () => bookmarks.filter(b => !isSpaceLocked(b.spaceId)),
    [bookmarks, isSpaceLocked],
  );
  const searchIndex = usePinyinIndex(visibleBookmarks, ready);
  const searchResults = useMemo(
    () => searchBookmarks(visibleBookmarks, {
      query,
      scope: effectiveSearchScope,
      spaceId,
      folderId,
      tags: data.tags,
      index: searchIndex,
    }),
    [visibleBookmarks, query, effectiveSearchScope, spaceId, folderId, data.tags, searchIndex],
  );

  const resultIdentity = searchResults.map(bookmark => JSON.stringify([bookmark.spaceId, bookmark.id])).join('|');
  useEffect(() => {
    setSelectedIndex(-1);
    setHasExplicitSelection(false);
  }, [resultIdentity]);

  type SearchNavTarget =
    | { kind: 'url'; url: string }
    | { kind: 'bookmark'; bookmark: Bookmark }
    | { kind: 'engine'; engine: SearchEngine };

  const navItems = useMemo<SearchNavTarget[]>(() => {
    const items: SearchNavTarget[] = [];
    if (directUrl) items.push({ kind: 'url', url: directUrl });
    for (const b of searchResults) items.push({ kind: 'bookmark', bookmark: b });
    for (const eng of engineList) items.push({ kind: 'engine', engine: eng });
    return items;
  }, [directUrl, searchResults, engineList]);

  function navigateDirectUrl(url: string, event?: React.MouseEvent | React.KeyboardEvent | MouseEvent | KeyboardEvent | { ctrlKey?: boolean; metaKey?: boolean }) {
    if (openInNewTab || (event && (event.ctrlKey || event.metaKey))) {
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
    if (openInNewTab || (event && (event.ctrlKey || event.metaKey))) {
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
  }

  const prevSpaceIdRef = useRef(spaceId);
  useEffect(() => {
    if (prevSpaceIdRef.current !== spaceId) {
      prevSpaceIdRef.current = spaceId;
      setUnlockedSpaces({});
      setIsEditing(false);
    }
    setQuery('');
    setFolderFilter('all');
    setScope('space');
    setSelectedIndex(-1);
    setHasExplicitSelection(false);
    setUnlockInput('');
    setUnlockError('');
  }, [spaceId]);

  useEffect(() => {
    closeBookmarkMenu();
  }, [spaceId, folderFilter, query, editor, closeBookmarkMenu]);

  useEffect(() => {
    if (bookmarkMenu && !menuBookmark) closeBookmarkMenu();
  }, [bookmarkMenu, menuBookmark, closeBookmarkMenu]);

  useEffect(() => {
    if (searching && hasExplicitSelection) {
      selectedItemRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, searching, hasExplicitSelection]);

  useEffect(() => {
    function handleOutside(event: Event) {
      const target = event.target as Node | null;
      if (!target) return;
      const allOpenDetails = document.querySelectorAll<HTMLDetailsElement>('details[open]');
      for (const el of allOpenDetails) {
        if (!el.contains(target)) el.removeAttribute('open');
      }
    }
    window.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('click', handleOutside, true);
    return () => {
      window.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('click', handleOutside, true);
    };
  }, []);

  // Server Auto-sync (for Chrome Extension connected to SpaceNav Server)
  const initialLoadedRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);
  const syncInProgressRef = useRef(false);
  const syncQueuedRef = useRef(false);

  const syncPreferencesKey = useMemo(() => [
    preferences.network,
    preferences.theme ?? 'ocean-glass',
    preferences.panelOpacity,
    preferences.panelOpacityUpdatedAt,
    preferences.glassBlur,
    preferences.glassBlurUpdatedAt,
    JSON.stringify(preferences.wallpaper),
    preferences.wallpaperPublished,
    preferences.wallpaperDestination,
    preferences.globalView,
    preferences.globalListColumns,
    preferences.globalListDensity,
    preferences.globalShowUrl,
    preferences.displayUpdatedAt,
    JSON.stringify(preferences.folderViews),
    JSON.stringify(preferences.ungroupedCollapsed),
  ].join(':'), [
    preferences.network,
    preferences.theme,
    preferences.panelOpacity,
    preferences.panelOpacityUpdatedAt,
    preferences.glassBlur,
    preferences.glassBlurUpdatedAt,
    preferences.wallpaper,
    preferences.wallpaperPublished,
    preferences.wallpaperDestination,
    preferences.globalView,
    preferences.globalListColumns,
    preferences.globalListDensity,
    preferences.globalShowUrl,
    preferences.displayUpdatedAt,
    preferences.folderViews,
    preferences.ungroupedCollapsed,
  ]);

  const contentSignature = useMemo(() => [
    spaces.map(s => `${s.id}:${s.name}:${s.icon}:${JSON.stringify(getDisplayOverrides(s))}:${s.displayUpdatedAt ?? 0}`).join(','),
    folders.map(f => `${f.id}:${f.spaceId}:${f.name}`).join(','),
    groups.map(g => `${g.id}:${g.name}:${g.order}:${g.collapsed}:${JSON.stringify(getDisplayOverrides(g))}:${g.updatedAt}`).join(','),
    bookmarks.map(b => `${b.id}:${b.name}:${b.folderId}:${b.groupId}:${b.tagId}:${b.order}:${b.internalUrl}:${b.externalUrl}:${b.updatedAt}`).join(','),
    (data.tags ?? []).map(t => `${t.id}:${t.spaceId}:${t.name}:${t.color}:${t.updatedAt}`).join(','),
    syncPreferencesKey,
    (data.tombstones ?? []).length,
  ].join('|'), [spaces, folders, groups, bookmarks, data.tags, syncPreferencesKey, data.tombstones]);

  useEffect(() => {
    if (!isExtension()) return;
    const syncRemoteCtx = () => {
      void loadServerConnection().then(conn => {
        setActiveRemoteConnection(conn ? { serverUrl: conn.serverUrl, token: conn.token, username: conn.username } : null);
      });
    };
    syncRemoteCtx();
    const onStorage = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && SERVER_CONNECTION_KEY in changes) syncRemoteCtx();
    };
    window.addEventListener('spacenav:server-connection', syncRemoteCtx);
    chrome.storage?.onChanged?.addListener(onStorage);
    return () => {
      window.removeEventListener('spacenav:server-connection', syncRemoteCtx);
      chrome.storage?.onChanged?.removeListener(onStorage);
    };
  }, []);

  useEffect(() => {
    if (!isExtension() || isServerMode()) return;
    let active = true;
    const runVersionCheck = () => {
      void loadServerConnection()
        .then(conn => {
          if (!active || !conn?.serverUrl || !conn?.token) return;
          return checkForExtensionUpdate({ serverUrl: conn.serverUrl, token: conn.token }).then(state => {
            if (active) setExtUpdate(state);
          });
        })
        .catch(() => undefined);
    };
    runVersionCheck();
    window.addEventListener('online', runVersionCheck);
    window.addEventListener('spacenav:server-connection', runVersionCheck);
    return () => {
      active = false;
      window.removeEventListener('online', runVersionCheck);
      window.removeEventListener('spacenav:server-connection', runVersionCheck);
    };
  }, []);

  const handleDownloadExtUpdate = useCallback(async () => {
    if (extUpdateDownloading) return;
    setExtUpdateDownloading(true);
    try {
      const conn = await loadServerConnection();
      const overrideConn = conn?.serverUrl && conn?.token
        ? { serverUrl: normalizeServerUrl(conn.serverUrl), token: conn.token }
        : undefined;
      const { filename, blob } = await downloadExtensionPackage(overrideConn);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`已下载新版插件 ${filename}，解压原位覆盖旧目录后在 chrome://extensions 点击「重新加载」即可`);
    } catch (err: unknown) {
      setNotice(err instanceof Error ? err.message : '下载新版插件失败');
    } finally {
      setExtUpdateDownloading(false);
    }
  }, [extUpdateDownloading]);

  const showExtUpdateBadge = shouldShowUpdateBadge(extUpdate, dismissedExtVersion);

  useEffect(() => {
    if (!ready || isServerMode()) return;

    function runSync(skipCooldown: boolean) {
      if (syncInProgressRef.current) {
        syncQueuedRef.current = true;
        return;
      }
      void loadServerConnection().then(conn => {
        if (!conn || !conn.autoSync || !conn.serverUrl || !conn.token) return;
        setActiveRemoteConnection({ serverUrl: conn.serverUrl, token: conn.token, username: conn.username });
        void loadLastSyncTime().then(lastSync => {
          if (!skipCooldown && lastSync && Date.now() - lastSync < 15000) return;
          void loadSyncStatus().then(status => {
            syncInProgressRef.current = true;
            void syncWithRemoteServer(conn, data, { mode: 'auto', lastEtag: status?.etag })
              .then(res => {
                void saveLastSyncTime(res.timestamp);
                void saveSyncStatus({ lastSyncTime: res.timestamp, status: 'success', message: res.message, etag: res.etag });
                if (res.mergedData) setData(current => reconcileSyncResult(current, res.mergedData!));
              })
              .catch(err => {
                void saveSyncStatus({ lastSyncTime: lastSync ?? Date.now(), status: 'error', message: err instanceof Error ? err.message : String(err) });
              })
              .finally(() => {
                syncInProgressRef.current = false;
                if (syncQueuedRef.current) {
                  syncQueuedRef.current = false;
                  if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
                  syncTimerRef.current = window.setTimeout(() => runSync(true), 500);
                }
              });
          });
        });
      });
    }

    if (!initialLoadedRef.current) {
      initialLoadedRef.current = true;
      runSync(false);
      return;
    }

    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => runSync(true), 2500);

    const onWake = () => { runSync(true); };
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    window.addEventListener('spacenav:server-connection', onWake);

    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
      window.removeEventListener('spacenav:server-connection', onWake);
    };
  }, [ready, contentSignature]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      const target = event.target;
      const isInput = target instanceof HTMLElement && (target.matches('input,textarea,select') || target.isContentEditable);

      if (target === searchRef.current) {
        const isShortcutModifier = (event.ctrlKey || event.altKey) && !event.metaKey;
        if (isShortcutModifier && !event.isComposing) {
          const num = parseInt(event.key, 10);
          if (!isNaN(num) && num >= 1 && num <= searchResults.length) {
            event.preventDefault();
            event.stopPropagation();
            const targetBookmark = searchResults[num - 1];
            if (targetBookmark) openBookmarkResult(targetBookmark, event);
            return;
          }
        }

        const totalNavItems = navItems.length;
        if (event.key === 'ArrowDown') {
          if (totalNavItems > 0) {
            event.preventDefault();
            setHasExplicitSelection(true);
            setSelectedIndex(prev => (prev < 0 ? 0 : (prev + 1) % totalNavItems));
          }
          return;
        }

        if (event.key === 'ArrowUp') {
          if (totalNavItems > 0) {
            event.preventDefault();
            setHasExplicitSelection(true);
            setSelectedIndex(prev => (prev <= 0 ? totalNavItems - 1 : (prev - 1) % totalNavItems));
          }
          return;
        }

        if (event.key === 'Enter') {
          if (event.isComposing) return;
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

          if (resolution.action === 'noop') return;
          event.preventDefault();
          if (resolution.action === 'open-bookmark') openBookmarkResult(resolution.bookmark, event);
          else if (resolution.action === 'navigate-url') navigateDirectUrl(resolution.url, event);
          else if (resolution.action === 'search-engine') openSearchEngine(resolution.engine, resolution.query);
          return;
        }

        if (event.key === 'Escape') {
          event.preventDefault();
          if (query.length > 0) {
            setQuery('');
            setSelectedIndex(-1);
            setHasExplicitSelection(false);
          } else {
            searchRef.current?.blur();
          }
          return;
        }
      }

      const isInteractive = target instanceof HTMLElement && (
        target.matches('a, button, summary') && !target.matches('.space-tab, .folder-chip')
      );
      const hasModal = !!(editor || settingsConfig || manage || bookmarkMenu);
      const canFocusSearch = !isInput && !isInteractive && !hasModal;

      if (canFocusSearch && !event.isComposing) {
        if (
          (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) ||
          ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !event.altKey)
        ) {
          event.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
          return;
        }
        if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-9]$/.test(event.key)) {
          const targetSpace = spaces[Number(event.key) - 1];
          if (targetSpace) {
            event.preventDefault();
            changeSpace(targetSpace.id);
            return;
          }
        }
      }

      if (event.key === 'Escape' && !editor) {
        const allOpenDetails = document.querySelectorAll<HTMLDetailsElement>('details[open]');
        for (const el of allOpenDetails) el.removeAttribute('open');
      }
    }

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor, settingsConfig, manage, bookmarkMenu, searchResults, selectedIndex, hasExplicitSelection, navItems, query, network, currentEngine, spaces]);

  useEffect(() => {
    if (!notice) {
      setUndo(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setNotice('');
      setUndo(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function change(update: (value: NavData) => NavData) {
    try {
      setData(update);
      return true;
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  function setPreference(patch: Partial<NavData['preferences']>) {
    setData(previous => ({
      ...previous,
      preferences: {
        ...previous.preferences,
        ...patch,
        updatedAt: Math.max(Date.now(), (previous.preferences.updatedAt ?? 0) + 1, patch.updatedAt ?? 0),
      },
    }));
  }

  function changeSpace(id: string) {
    change(value => ({
      ...value,
      preferences: { ...value.preferences, spaceId: id },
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

  function selectFolderFilter(next: FolderFilter) {
    setFolderFilter(next);
    if (next === 'all') {
      setScope('space');
    } else {
      selectFolder(next);
    }
  }

  function changeDisplay(displayScope: DisplayScope, patch: DisplayPatch) {
    change(value => updateDisplay(value, displayScope, patch));
  }

  function openManage(event: React.MouseEvent | React.KeyboardEvent, kind: 'space' | 'folder', id: string) {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setManage({
      kind,
      id,
      x: Math.min(rect.left, window.innerWidth - 190),
      y: Math.min(rect.bottom + 4, window.innerHeight - 230),
    });
  }

  function closeMenu(event: React.MouseEvent) {
    event.currentTarget.closest('details')?.removeAttribute('open');
  }

  function closeOnEscape(event: React.KeyboardEvent) {
    if (event.key === 'Escape') event.currentTarget.closest('details')?.removeAttribute('open');
  }

  function saveDialog(form: FormData, destination?: { spaceId: string; folderId: string | null }) {
    if (!editor) return;
    const name = String(form.get('name') ?? '').trim();
    const id = generateUuid();
    const targetFolderId = editor.kind === 'bookmark' && editor.folderId !== undefined ? editor.folderId : folderId;

    setData(current => {
      let next = current;
      if (editor.kind === 'space') {
        if (!name) throw new Error('请输入名称。');
        next = editor.spaceId
          ? updateSpace(current, editor.spaceId, { name, icon: String(form.get('icon') ?? 'work') })
          : {
              ...current,
              spaces: [...current.spaces, { id, name, icon: String(form.get('icon') ?? 'work') }],
              preferences: { ...current.preferences, spaceId: id, updatedAt: Date.now() },
            };
      } else if (editor.kind === 'folder') {
        if (!name) throw new Error('请输入名称。');
        if (!current.spaces.some(item => item.id === spaceId)) throw new Error('Space 已不存在。');
        next = editor.folderId
          ? updateFolder(current, editor.folderId, { name })
          : {
              ...current,
              folders: [...current.folders, { id, spaceId, name }],
              preferences: {
                ...current.preferences,
                selectedFolders: { ...current.preferences.selectedFolders, [spaceId]: id },
                updatedAt: Date.now(),
              },
            };
      } else if (editor.kind === 'deleteSpace') {
        next = deleteSpace(current, editor.spaceId);
      } else if (editor.kind === 'deleteFolder') {
        next = deleteFolder(current, editor.folderId, form.get('deleteBookmarks') === 'delete');
      } else if (editor.kind === 'group') {
        next = editor.groupId ? updateGroup(current, editor.groupId, { name }) : addGroup(current, { id, spaceId, folderId: targetFolderId, name });
      } else if (editor.kind === 'deleteGroup') {
        next = deleteGroup(current, editor.groupId);
      } else if (editor.kind === 'move') {
        if (!destination) throw new Error('请选择目标文件夹。');
        next = moveBookmark(current, editor.bookmarkId, destination.spaceId, destination.folderId, String(form.get('groupId') ?? '') || null);
      } else if (editor.kind === 'bookmark') {
        const previous = current.bookmarks.find(item => item.id === editor.bookmarkId);
        if (editor.bookmarkId && !previous) throw new Error('书签已不存在。');
        const tagId = String(form.get('tagId') ?? '') || null;
        next = saveBookmark(current, {
          ...previous,
          id: previous?.id ?? id,
          spaceId: previous?.spaceId ?? spaceId,
          folderId: previous ? previous.folderId : targetFolderId,
          name,
          groupId: String(form.get('groupId') ?? '') || null,
          tagId,
          internalUrl: String(form.get('internalUrl') ?? '').trim() || undefined,
          externalUrl: String(form.get('externalUrl') ?? '').trim() || undefined,
          icon: String(form.get('icon') ?? '').trim() || 'auto',
          color: previous?.color ?? 'blue',
        });
      }
      return next;
    });
    setEditor(null);
    setQuery('');
    setNotice(editor.kind === 'deleteGroup' ? '分组已删除，所有书签已保留并移入未分组。' : '已保存');
  }

  function beginSortDrag(event: DragEvent, item: SortDrag) {
    setSettingsConfig(null);
    event.stopPropagation();
    event.dataTransfer.clearData();
    startDrag(event, item);
    sortDragRef.current = item;
    setSortDrag(item);
    setSortTarget(null);
    if (item.type === 'bookmark') suppressedBookmarkClick.current = { id: item.id, until: Infinity };
  }

  function endSortDrag() {
    if (suppressedBookmarkClick.current) suppressedBookmarkClick.current.until = Date.now() + 250;
    sortDragRef.current = null;
    setSortDrag(null);
    setSortTarget(null);
    setDropFolderId(undefined);
  }

  useEffect(() => {
    endSortDrag();
  }, [spaceId, folderFilter, query, isEditing]);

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

  function navigationDragOver(event: DragEvent, allowBookmarkDrop = false) {
    if (sortDragRef.current) {
      if (!allowBookmarkDrop || sortDragRef.current.type !== 'bookmark') {
        event.dataTransfer.dropEffect = 'none';
        return;
      }
    }
    dragOver(event);
  }

  function onFolderDragOver(event: DragEvent, targetFolderId: string | null) {
    navigationDragOver(event, true);
    if (sortDragRef.current?.type !== 'group' && event.dataTransfer.types.includes(DRAG_TYPE)) {
      setDropFolderId(targetFolderId);
    }
  }

  function onFolderDrop(event: DragEvent, targetFolderId: string | null) {
    setDropFolderId(undefined);
    const dragged = readDrag(event);
    if (dragged?.type === 'folder' && targetFolderId !== null) {
      event.preventDefault();
      event.stopPropagation();
      change(value => reorderFolder(value, dragged.id, targetFolderId));
    } else if (dragged?.type === 'bookmark') {
      event.preventDefault();
      event.stopPropagation();
      change(value => moveBookmark(value, dragged.id, spaceId, targetFolderId, null));
      endSortDrag();
    }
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
    setSortTarget(previous => (previous?.id === target?.id && previous?.edge === target?.edge ? previous : target));
  }

  function onSectionDrop(event: DragEvent, groupId: string | null) {
    event.preventDefault();
    event.stopPropagation();
    const dragged = sortDragRef.current;
    const payload = readDrag(event);
    const target = sectionSortTarget(event, groupId);
    if (dragged && payload?.type === dragged.type && payload.id === dragged.id && target && applySortDrop(data, dragged, target) !== data) {
      change(value => applySortDrop(value, dragged, target));
    }
    endSortDrag();
  }

  function moveGroupBy(group: Group, direction: -1 | 1) {
    const folderGroups = sortOrder(groups.filter(item => item.spaceId === group.spaceId && item.folderId === group.folderId));
    const index = folderGroups.findIndex(item => item.id === group.id);
    const neighbor = folderGroups[index + direction];
    if (!neighbor) return;
    change(value => (direction === -1 ? reorderGroup(value, group.id, neighbor.id) : reorderGroup(value, neighbor.id, group.id)));
  }

  function openBookmarkMenu(event: React.MouseEvent | React.KeyboardEvent, id: string) {
    event.preventDefault();
    event.stopPropagation();
    const card = event.currentTarget as HTMLElement;
    bookmarkTrigger.current = card.querySelector<HTMLElement>('.bookmark-card');
    const rect = card.getBoundingClientRect();
    const pointer = 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0);
    setBookmarkMenu({ id, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom });
  }

  async function bookmarkAction(action: BookmarkAction, id: string, vaultEntryId?: string) {
    closeBookmarkMenu(true);
    const bookmark = bookmarks.find(item => item.id === id);
    if (!bookmark) {
      setNotice('书签已不存在。');
      return;
    }
    if (action === 'edit') {
      setEditor({ kind: 'bookmark', bookmarkId: id, folderId: bookmark.folderId, groupId: bookmark.groupId ?? null });
    } else if (action === 'add-vault') {
      setVaultDialog({ initialBookmark: bookmark });
    } else if (action === 'open-vault') {
      setVaultDialog({});
    } else if (action === 'copy-username' || action === 'copy-password' || action === 'copy-totp') {
      const matched =
        (vaultEntryId ? vaultEntries.find(e => e.id === vaultEntryId) : undefined)
        ?? matchVaultEntriesForBookmark(vaultEntries, bookmark)[0]?.entry;
      if (!matched) {
        setNotice('未找到关联的网站密码记录');
        return;
      }
      if (action === 'copy-totp') {
        const totp = matched.totpSecret ? generateTotpCode(matched.totpSecret) : null;
        if (!totp) {
          setNotice('该凭证未配置有效的 2FA 密钥');
          return;
        }
        try {
          await navigator.clipboard.writeText(totp.code);
          void markVaultEntryUsed(matched.id);
          setNotice(`已复制 2FA 验证码 ${totp.formatted}（剩余 ${totp.remainingSeconds}s）`);
        } catch {
          setNotice('复制失败，请打开密码库查看验证码');
        }
        return;
      }
      const value = action === 'copy-username' ? matched.username : matched.password;
      if (!value) {
        setNotice(action === 'copy-username' ? '该凭证未填写账号' : '该凭证未填写密码');
        return;
      }
      try {
        await navigator.clipboard.writeText(value);
        void markVaultEntryUsed(matched.id);
        const label = matched.username ? `「${matched.username}」` : `「${bookmark.name}」`;
        setNotice(action === 'copy-username' ? `已复制 ${label} 账号` : `已复制 ${label} 密码`);
      } catch {
        setNotice('复制失败，请打开密码库手动复制');
      }
    } else if (action === 'move') {
      setEditor({ kind: 'move', bookmarkId: id });
    } else if (action === 'duplicate') {
      const newId = generateUuid();
      if (change(value => duplicateBookmark(value, id, newId))) setNotice('已复制书签');
    } else if (action === 'delete') {
      if (change(value => removeBookmark(value, id))) {
        setUndo(bookmark);
        setNotice(`已删除「${bookmark.name}」`);
      }
    } else {
      const url = resolveUrl(bookmark, network);
      if (!url || !validUrl(url)) {
        setNotice('请先配置有效的网站地址。');
        return;
      }
      if (action === 'open') window.location.assign(url);
      else if (action === 'open-tab') window.open(url, '_blank', 'noopener,noreferrer');
      else {
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(url);
          } else {
            const ta = document.createElement('textarea');
            ta.value = url;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            if (!ok) throw new Error('execCommand copy failed');
          }
          setNotice('已复制当前 URL');
        } catch {
          setNotice('复制 URL 失败，请检查浏览器剪贴板权限后重试。');
        }
      }
    }
  }

  function renderBookmarkCard(bookmark: Bookmark, mode: 'grid' | 'list') {
    const selectedUrl = resolveUrl(bookmark, network);
    const url = selectedUrl && validUrl(selectedUrl) ? selectedUrl : undefined;
    const tag = (data.tags ?? []).find(t => t.id === bookmark.tagId && t.spaceId === bookmark.spaceId);
    const tagBadge = tag ? <span className={`bookmark-tag tag-color-${tag.color}`} title={tag.name}>{tag.name}</span> : null;
    const isDragging = sortDrag?.type === 'bookmark' && sortDrag.id === bookmark.id;
    const dropEdge = sortDrag?.type === 'bookmark' && sortTarget?.id === bookmark.id ? sortTarget.edge : undefined;

    const cardContent = (
      <>
        <SiteIcon bookmark={bookmark} url={url} />
        <span className="bookmark-text">
          <span className="bookmark-name">{bookmark.name}</span>
          <span className={`bookmark-url ${url ? '' : 'unavailable-text'}`} title={url}>{url ? formatHost(url) : '未配置地址'}</span>
          {mode === 'grid' && tagBadge}
        </span>
        {mode === 'list' && tagBadge}
      </>
    );

    return (
      <div
        key={bookmark.id}
        className={`bookmark-item ${isDragging ? 'is-dragging' : ''} ${isEditing ? 'is-editing' : ''}`}
        data-bookmark-id={bookmark.id}
        data-drop-edge={dropEdge}
        draggable={isEditing}
        onClickCapture={event => {
          const suppressed = suppressedBookmarkClick.current;
          if (suppressed?.id === bookmark.id && Date.now() < suppressed.until) {
            event.preventDefault();
            event.stopPropagation();
            suppressedBookmarkClick.current = null;
          }
        }}
        onContextMenu={event => openBookmarkMenu(event, bookmark.id)}
        onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openBookmarkMenu(event, bookmark.id);
        }}
        onDragStart={event => {
          if (!isEditing || (event.target as HTMLElement).closest('button')) {
            event.preventDefault();
            return;
          }
          beginSortDrag(event, { type: 'bookmark', id: bookmark.id });
        }}
        onDragEnd={endSortDrag}
      >
        {isEditing ? (
          <button
            type="button"
            className="bookmark-card"
            title={`点击编辑「${bookmark.name}」`}
            onClick={() => setEditor({ kind: 'bookmark', bookmarkId: bookmark.id, folderId: bookmark.folderId, groupId: bookmark.groupId ?? null })}
          >
            {cardContent}
          </button>
        ) : url ? (
          <a
            className="bookmark-card"
            href={url}
            target={openInNewTab ? '_blank' : undefined}
            rel={openInNewTab ? 'noopener noreferrer' : undefined}
            title={`${bookmark.name}\n${url}`}
          >
            {cardContent}
          </a>
        ) : (
          <button
            type="button"
            className="bookmark-card unavailable"
            title={`${bookmark.name}（未配置可用地址，点击编辑）`}
            onClick={() => setEditor({ kind: 'bookmark', bookmarkId: bookmark.id, folderId: bookmark.folderId, groupId: bookmark.groupId ?? null })}
          >
            {cardContent}
          </button>
        )}
        {isEditing && (
          <button
            type="button"
            className="bookmark-delete-btn"
            aria-label={`删除 ${bookmark.name}`}
            title={`删除 ${bookmark.name}`}
            onClick={event => {
              event.stopPropagation();
              void bookmarkAction('delete', bookmark.id);
            }}
          >
            ×
          </button>
        )}
      </div>
    );
  }

  const displayedFolders = useMemo(() => {
    const all = [{ id: null as string | null, name: '未分类' }, ...currentFolders];
    if (folderFilter === 'all') return all;
    if (folderFilter === null) return [all[0]];
    const found = currentFolders.find(f => f.id === folderFilter);
    return found ? [found] : [all[0]];
  }, [currentFolders, folderFilter]);

  if (!ready) {
    return (
      <div className="load-state" role="status">
        {storageError ? (
          <>
            <p>{storageError}</p>
            <button type="button" className="button" onClick={retry}>重试读取</button>
          </>
        ) : '正在读取本地导航…'}
      </div>
    );
  }

  const hasAnyBookmarkInSpace = spaceBookmarks.length > 0;

  return (
    <div
      className={`app-shell ${isEditing ? 'editing-mode' : ''}`}
      onDragOver={event => {
        if (sortDragRef.current && !event.defaultPrevented) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'none';
        }
      }}
      onDrop={event => {
        if (sortDragRef.current) {
          event.preventDefault();
          endSortDrag();
        }
      }}
    >
      {/* Top bar: Spaces on left, utility controls on right */}
      <header className="top-bar">
        <nav className="space-tabs" aria-label="Space 工作空间">
          {spaces.map(item => {
            const active = item.id === spaceId;
            return (
              <div key={item.id} className="space-tab-wrap">
                <button
                  type="button"
                  className={`space-tab ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  aria-description="右键或 Shift+F10 管理 Space"
                  draggable={isEditing}
                  onDragStart={event => {
                    if (!isEditing) { event.preventDefault(); return; }
                    startDrag(event, { type: 'space', id: item.id });
                  }}
                  onDragOver={navigationDragOver}
                  onDrop={event => {
                    const dragged = readDrag(event);
                    if (dragged?.type === 'space') {
                      event.preventDefault();
                      change(value => reorderSpace(value, dragged.id, item.id));
                    }
                  }}
                  onContextMenu={event => openManage(event, 'space', item.id)}
                  onKeyDown={event => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openManage(event, 'space', item.id);
                  }}
                  onClick={() => changeSpace(item.id)}
                >
                  <span>{item.name}</span>
                  {spaceLocks[item.id] && (
                    <span className="space-tab-lock" title={unlockedSpaces[item.id] ? '已解锁' : '已加锁'}>
                      <Icon name={unlockedSpaces[item.id] ? 'unlock' : 'lock'} size={12} />
                    </span>
                  )}
                </button>
                {isEditing && (
                  <button
                    type="button"
                    className="inline-manage-btn"
                    aria-label={`管理 ${item.name}`}
                    title={`管理 ${item.name}`}
                    onClick={event => openManage(event, 'space', item.id)}
                  >
                    ⋯
                  </button>
                )}
              </div>
            );
          })}
          {isEditing && (
            <button type="button" className="space-add-btn" onClick={() => setEditor({ kind: 'space' })}>
              + Space
            </button>
          )}
        </nav>

        <div className="top-bar-right">
          {spaceLocks[spaceId] && !currentSpaceLocked && (
            <button
              type="button"
              className="icon-pill-btn"
              title="立即锁定当前 Space"
              aria-label="立即锁定当前 Space"
              onClick={() => {
                setUnlockedSpaces(prev => {
                  const next = { ...prev };
                  delete next[spaceId];
                  return next;
                });
                setIsEditing(false);
                setNotice('已锁定当前 Space');
              }}
            >
              <Icon name="lock" size={16} />
            </button>
          )}
          <div className="network-segmented" role="group" aria-label="网络模式">
            <button
              type="button"
              aria-pressed={network === 'internal'}
              onClick={() => setPreference({ network: 'internal' })}
            >
              内网
            </button>
            <button
              type="button"
              aria-pressed={network === 'external'}
              onClick={() => setPreference({ network: 'external' })}
            >
              外网
            </button>
          </div>
          {showExtUpdateBadge && extUpdate?.latestVersion && (
            <span className="ext-update-pill" role="status">
              <button
                type="button"
                className="ext-update-pill-main"
                disabled={extUpdateDownloading}
                title={`发现插件新版本 v${extUpdate.latestVersion}（当前 v${extUpdate.currentVersion ?? '?'}），点击下载最新压缩包`}
                onClick={() => void handleDownloadExtUpdate()}
              >
                <span className="ext-update-dot" aria-hidden="true" />
                {extUpdateDownloading ? '下载中…' : `新版 v${extUpdate.latestVersion}`}
              </button>
              <button
                type="button"
                className="ext-update-pill-close"
                title="忽略此版本提醒"
                aria-label="忽略此版本提醒"
                onClick={() => {
                  dismissUpdateVersion(extUpdate.latestVersion!);
                  setDismissedExtVersion(extUpdate.latestVersion!);
                }}
              >
                ×
              </button>
            </span>
          )}
          <button
            type="button"
            className={`edit-toggle-btn ${isEditing ? 'active' : ''}`}
            aria-pressed={isEditing}
            onClick={() => setIsEditing(prev => !prev)}
          >
            {isEditing ? '完成' : '编辑'}
          </button>
          <button
            type="button"
            className="icon-pill-btn"
            title="密码库"
            aria-label="密码库"
            onClick={() => {
              setVaultDialog({});
              syncVaultWithServer().then(res => {
                setVaultEntries(res.state.entries);
                setVaultMeta(res.meta);
                setVaultMode(res.mode);
                setVaultServerUser(res.username ?? currentUser?.username);
              });
            }}
          >
            <Icon name="key" size={16} />
          </button>
          <button
            type="button"
            className="icon-pill-btn"
            title="设置"
            aria-label="设置"
            onClick={() => openSettings('general')}
          >
            <Icon name="settings" size={16} />
          </button>
        </div>
      </header>

      {storageError && (
        <div className="storage-error" role="alert">
          <span>{storageError}</span>
          <div className="storage-error-actions">
            <button type="button" onClick={retry}>重试保存</button>
            <button
              type="button"
              onClick={() => {
                if (window.confirm('放弃本页所有尚未保存的修改并重新读取本地数据？已保存的数据不会删除。')) {
                  discardPending();
                  setUndo(null);
                  setNotice('');
                  setEditor(null);
                }
              }}
            >
              放弃未保存更改
            </button>
          </div>
        </div>
      )}

      <main className="focus-container">
        {/* Search box */}
        <div className="search-wrapper">
          <div className="search-box">
            <span className="search-icon"><Icon name="search" size={17} /></span>
            <input
              ref={searchRef}
              aria-label="搜索书签"
              placeholder={effectiveSearchScope === 'space' ? `搜索「${space.name}」的网站，或直接输入网址` : `搜索「${folderName}」的网站`}
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                setSelectedIndex(-1);
                setHasExplicitSelection(false);
              }}
            />
            {query && (
              <button
                type="button"
                className="clear-search-btn"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery('');
                  setSelectedIndex(-1);
                  setHasExplicitSelection(false);
                  searchRef.current?.focus();
                }}
              >
                <Icon name="close" size={15} />
              </button>
            )}
            {folderFilter !== 'all' && (
              <select
                className="search-scope-select"
                aria-label="搜索范围"
                value={scope}
                onChange={event => {
                  setScope(event.target.value as SearchScope);
                  setSelectedIndex(-1);
                  setHasExplicitSelection(false);
                }}
              >
                <option value="space">当前 Space</option>
                <option value="folder">当前文件夹</option>
              </select>
            )}
            {!query && <kbd className="search-kbd" title="按 / 或 Ctrl+K 聚焦">/</kbd>}
          </div>
        </div>

        {/* Search Results or Workspace (Left Folders + Right Bookmarks) */}
        {searching ? (
          <div className="search-results-card" role="listbox" aria-label="搜索结果">
            {directUrl && (() => {
              const itemIndex = navItems.findIndex(item => item.kind === 'url');
              const isSelected = hasExplicitSelection && selectedIndex === itemIndex;
              return (
                <div
                  key="direct-url-action"
                  ref={el => { if (isSelected) selectedItemRef.current = el; }}
                  className={`search-result-row ${isSelected ? 'selected' : ''}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => { setSelectedIndex(itemIndex); setHasExplicitSelection(true); }}
                  onClick={e => navigateDirectUrl(directUrl, e)}
                >
                  <span className="result-badge-icon"><Icon name="link" size={14} /></span>
                  <div className="result-info">
                    <div className="result-title">访问 <strong>{directUrl}</strong></div>
                    <div className="result-meta">直接打开网址</div>
                  </div>
                  {(!hasExplicitSelection || isSelected) && <kbd className="result-enter">↵ 访问</kbd>}
                </div>
              );
            })()}

            {searchResults.map((b, index) => {
              const itemIndex = navItems.findIndex(item => item.kind === 'bookmark' && item.bookmark.id === b.id);
              const isSelected = hasExplicitSelection && selectedIndex === itemIndex;
              const bFolder = folders.find(f => f.id === b.folderId)?.name ?? '未分类';
              const resolved = resolveUrl(b, network);
              const tag = (data.tags ?? []).find(t => t.id === b.tagId && t.spaceId === b.spaceId);

              return (
                <div
                  key={b.id}
                  ref={el => { if (isSelected) selectedItemRef.current = el; }}
                  className={`search-result-row ${isSelected ? 'selected' : ''}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => { setSelectedIndex(itemIndex); setHasExplicitSelection(true); }}
                  onClick={e => openBookmarkResult(b, e)}
                >
                  <SiteIcon bookmark={b} url={resolved} />
                  <div className="result-info">
                    <div className="result-title">
                      <span>{renderHighlight(b.name, query.trim())}</span>
                      {tag && <span className={`bookmark-tag tag-color-${tag.color}`}>{tag.name}</span>}
                    </div>
                    <div className="result-meta">
                      <span>{bFolder}</span>
                      <span>·</span>
                      <span>{resolved ? renderHighlight(formatHost(resolved), query.trim()) : '未配置有效地址'}</span>
                    </div>
                  </div>
                  <div className="result-right">
                    {index < 9 && <span className="result-shortcut">Ctrl+{index + 1}</span>}
                    {isSelected && <kbd className="result-enter">↵ 打开</kbd>}
                  </div>
                </div>
              );
            })}

            {searchResults.length === 0 && query.trim() && (() => {
              const trimmed = query.trim();
              const openPrefilled = () => setEditor({
                kind: 'bookmark',
                folderId,
                groupId: null,
                ...(directUrl ? { initialUrl: directUrl } : { initialName: trimmed }),
              });
              return (
                <div
                  className="search-result-row search-create-row"
                  role="button"
                  tabIndex={0}
                  onClick={openPrefilled}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openPrefilled();
                    }
                  }}
                >
                  <span className="result-badge-icon">+</span>
                  <div className="result-info">
                    <div className="result-title">未找到匹配书签，点击新建「{trimmed}」</div>
                    <div className="result-meta">添加到当前空间「{folderName}」</div>
                  </div>
                </div>
              );
            })()}

            <div className="search-engine-divider">
              {engineList.map(engId => {
                const itemIndex = navItems.findIndex(item => item.kind === 'engine' && item.engine === engId);
                const isSelected = hasExplicitSelection && selectedIndex === itemIndex;
                const item = SEARCH_ENGINES[engId];
                const isDefault = engId === currentEngine;
                return (
                  <div
                    key={engId}
                    ref={el => { if (isSelected) selectedItemRef.current = el; }}
                    className={`search-result-row engine-row ${isSelected ? 'selected' : ''}`}
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => { setSelectedIndex(itemIndex); setHasExplicitSelection(true); }}
                    onClick={() => openSearchEngine(engId, query)}
                  >
                    <span className="result-engine-badge">{engId === 'google' ? 'G' : 'b'}</span>
                    <div className="result-info">
                      <div className="result-title">用 {item.name} 搜索 “{query.trim()}”</div>
                    </div>
                    {isSelected ? (
                      <kbd className="result-enter">↵ 搜索</kbd>
                    ) : isDefault && !hasExplicitSelection && !directUrl ? (
                      <kbd className="result-enter">↵ 搜索</kbd>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : currentSpaceLocked ? (
          <section className="space-lock-screen" aria-label="Space 已锁定">
            <div className="space-lock-card">
              <div className="space-lock-icon">
                <Icon name="lock" size={26} />
              </div>
              <h2 className="space-lock-title">「{spaces.find(s => s.id === spaceId)?.name ?? 'Space'}」已锁定</h2>
              <p className="space-lock-desc">输入密码以查看并访问此 Space 中的书签</p>
              <form
                className="space-lock-form"
                onSubmit={async event => {
                  event.preventDefault();
                  const stored = spaceLocks[spaceId];
                  if (!stored) return;
                  const ok = await verifySpacePassword(spaceId, unlockInput, stored);
                  if (!ok) {
                    setUnlockError('密码不正确，请重试');
                    return;
                  }
                  setUnlockedSpaces(prev => ({ ...prev, [spaceId]: true }));
                  setUnlockInput('');
                  setUnlockError('');
                }}
              >
                <input
                  type="password"
                  className="space-lock-input"
                  value={unlockInput}
                  onChange={e => {
                    setUnlockInput(e.target.value);
                    if (unlockError) setUnlockError('');
                  }}
                  placeholder="输入密码解锁"
                  autoFocus
                />
                <button type="submit" className="primary-btn space-lock-submit">解锁</button>
              </form>
              {unlockError && <p className="form-error space-lock-error" role="alert">{unlockError}</p>}
            </div>
          </section>
        ) : (
          <div className="focus-workspace">
            <aside className="folder-sidebar" aria-label="文件夹筛选">
              <button
                type="button"
                className={`folder-chip ${folderFilter === 'all' ? 'active' : ''}`}
                data-folder-tone="accent"
                onClick={() => selectFolderFilter('all')}
              >
                <span className="folder-chip-main">
                  <span className="folder-chip-dot" aria-hidden="true" />
                  <span className="folder-chip-label">全部</span>
                </span>
                <span className="folder-chip-count">{spaceBookmarks.length}</span>
              </button>
              <button
                type="button"
                className={`folder-chip ${folderFilter === null ? 'active' : ''}`}
                data-folder-tone="muted"
                data-drop-target={dropFolderId === null ? 'true' : undefined}
                onDragOver={event => onFolderDragOver(event, null)}
                onDragLeave={() => setDropFolderId(prev => (prev === null ? undefined : prev))}
                onDrop={event => onFolderDrop(event, null)}
                onClick={() => selectFolderFilter(null)}
              >
                <span className="folder-chip-main">
                  <span className="folder-chip-dot" aria-hidden="true" />
                  <span className="folder-chip-label">未分类</span>
                </span>
                <span className="folder-chip-count">{spaceBookmarks.filter(b => b.folderId === null).length}</span>
              </button>
              {currentFolders.map((folder, index) => {
                const count = spaceBookmarks.filter(b => b.folderId === folder.id).length;
                const tone = FOLDER_TONES[index % FOLDER_TONES.length];
                return (
                <div key={folder.id} className="folder-chip-wrap">
                  <button
                    type="button"
                    className={`folder-chip ${folderFilter === folder.id ? 'active' : ''}`}
                    data-folder-tone={tone}
                    data-drop-target={dropFolderId === folder.id ? 'true' : undefined}
                    draggable={isEditing}
                    onDragStart={event => {
                      if (!isEditing) { event.preventDefault(); return; }
                      startDrag(event, { type: 'folder', id: folder.id });
                    }}
                    onDragOver={event => onFolderDragOver(event, folder.id)}
                    onDragLeave={() => setDropFolderId(prev => (prev === folder.id ? undefined : prev))}
                    onDrop={event => onFolderDrop(event, folder.id)}
                    onContextMenu={event => openManage(event, 'folder', folder.id)}
                    onKeyDown={event => {
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openManage(event, 'folder', folder.id);
                    }}
                    onClick={() => selectFolderFilter(folder.id)}
                  >
                    <span className="folder-chip-main">
                      <span className="folder-chip-dot" aria-hidden="true" />
                      <span className="folder-chip-label">{folder.name}</span>
                    </span>
                    <span className="folder-chip-count">{count}</span>
                  </button>
                  {isEditing && (
                    <button
                      type="button"
                      className="inline-manage-btn"
                      aria-label={`管理文件夹 ${folder.name}`}
                      onClick={event => openManage(event, 'folder', folder.id)}
                    >
                      ⋯
                    </button>
                  )}
                </div>
                );
              })}
              {isEditing && (
                <button type="button" className="folder-add-btn" onClick={() => setEditor({ kind: 'folder' })}>
                  + 新建文件夹
                </button>
              )}
            </aside>

            <div className="folder-sections">
            {!hasAnyBookmarkInSpace && !isEditing ? (
              <div className="empty-state">
                <p>「{space.name}」还没有网站</p>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => setEditor({ kind: 'bookmark', folderId, groupId: null })}
                >
                  添加第一个书签
                </button>
              </div>
            ) : (
              displayedFolders.map(folder => {
                const folderBookmarks = sortOrder(spaceBookmarks.filter(item => item.folderId === folder.id));
                if (folderBookmarks.length === 0 && !isEditing && folderFilter === 'all') return null;

                const display = resolveDisplay(data, spaceId, folder.id);
                const folderGroups = sortOrder(groups.filter(item => item.spaceId === spaceId && item.folderId === folder.id));
                const ungrouped = folderBookmarks.filter(item => !item.groupId);
                const fKey = folderKey(spaceId, folder.id);
                const folderIdx = folder.id ? currentFolders.findIndex(f => f.id === folder.id) : -1;
                const sectionTone = folderIdx >= 0 ? FOLDER_TONES[folderIdx % FOLDER_TONES.length] : 'muted';

                return (
                  <section key={folder.id ?? 'uncategorized'} className="folder-section" data-folder-tone={sectionTone}>
                    <div className="folder-section-header">
                      <h2 className="folder-section-title">
                        <span className="folder-chip-dot" aria-hidden="true" />
                        <span>{folder.name}</span>
                      </h2>
                      {isEditing && (
                        <div className="folder-section-tools">
                          <button
                            type="button"
                            className="folder-tool-link"
                            onClick={() => openSettings('display', { kind: 'folder', spaceId, folderId: folder.id })}
                          >
                            显示设置
                          </button>
                          {folder.id && (
                            <>
                              <button
                                type="button"
                                className="folder-tool-link"
                                onClick={() => setEditor({ kind: 'folder', folderId: folder.id! })}
                              >
                                重命名
                              </button>
                              <button
                                type="button"
                                className="folder-tool-link danger-text"
                                onClick={() => setEditor({ kind: 'deleteFolder', folderId: folder.id! })}
                              >
                                删除
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {FEATURES.groups && folderGroups.length > 0 ? (
                      <>
                        {folderGroups.map((group, idx) => (
                          <GroupSection
                            key={group.id}
                            group={group}
                            items={folderBookmarks.filter(item => item.groupId === group.id)}
                            collapsed={group.collapsed}
                            display={resolveDisplay(data, spaceId, folder.id, group.id)}
                            sortDrag={sortDrag}
                            sortTarget={sortTarget}
                            isFirstGroup={idx === 0}
                            isLastGroup={idx === folderGroups.length - 1}
                            isEditing={isEditing}
                            onToggleCollapse={() => change(value => updateGroup(value, group.id, { collapsed: !value.groups.find(item => item.id === group.id)?.collapsed }))}
                            onBeginSortDrag={beginSortDrag}
                            onEndSortDrag={endSortDrag}
                            onSectionDragOver={onSectionDragOver}
                            onSectionDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSortTarget(null); }}
                            onSectionDrop={onSectionDrop}
                            onAddBookmark={gId => setEditor({ kind: 'bookmark', folderId: folder.id, groupId: gId })}
                            onOpenDisplaySettings={gId => openSettings('display', { kind: 'group', spaceId, folderId: folder.id, groupId: gId }, gId)}
                            onRenameGroup={gId => setEditor({ kind: 'group', groupId: gId })}
                            onMoveGroup={moveGroupBy}
                            onDeleteGroup={gId => setEditor({ kind: 'deleteGroup', groupId: gId })}
                            renderBookmark={renderBookmarkCard}
                            onCloseMenu={closeMenu}
                            onCloseOnEscape={closeOnEscape}
                          />
                        ))}
                        {ungrouped.length > 0 && (
                          <GroupSection
                            group={null}
                            items={ungrouped}
                            collapsed={ungroupedCollapsed[fKey] ?? false}
                            display={display}
                            sortDrag={sortDrag}
                            sortTarget={sortTarget}
                            isFirstGroup={false}
                            isLastGroup={true}
                            isEditing={isEditing}
                            onToggleCollapse={() => change(value => ({ ...value, preferences: { ...value.preferences, ungroupedCollapsed: { ...value.preferences.ungroupedCollapsed, [fKey]: !value.preferences.ungroupedCollapsed?.[fKey] } } }))}
                            onBeginSortDrag={beginSortDrag}
                            onEndSortDrag={endSortDrag}
                            onSectionDragOver={onSectionDragOver}
                            onSectionDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSortTarget(null); }}
                            onSectionDrop={onSectionDrop}
                            onAddBookmark={() => setEditor({ kind: 'bookmark', folderId: folder.id, groupId: null })}
                            onOpenDisplaySettings={() => {}}
                            onRenameGroup={() => {}}
                            onMoveGroup={() => {}}
                            onDeleteGroup={() => {}}
                            renderBookmark={renderBookmarkCard}
                            onCloseMenu={closeMenu}
                            onCloseOnEscape={closeOnEscape}
                          />
                        )}
                      </>
                    ) : (
                      <div
                        className={`bookmarks ${display.view}`}
                        style={{ '--list-column-limit': display.listColumns === 'auto' ? 4 : display.listColumns } as CSSProperties}
                        data-density={display.listDensity}
                        data-show-url={display.showUrl}
                        onDragOver={event => onSectionDragOver(event, null)}
                        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSortTarget(null); }}
                        onDrop={event => onSectionDrop(event, null)}
                      >
                        {folderBookmarks.map(item => renderBookmarkCard(item, display.view))}
                        <button
                          type="button"
                          className={`bookmark-add-tile ${isEditing ? 'is-editing' : ''}`}
                          title={`添加到「${folder.name}」`}
                          aria-label={`添加书签到 ${folder.name}`}
                          onClick={() => setEditor({ kind: 'bookmark', folderId: folder.id, groupId: null })}
                        >
                          <span className="bookmark-add-icon"><Icon name="plus" size={18} /></span>
                          <span className="bookmark-add-label">添加</span>
                        </button>
                      </div>
                    )}
                  </section>
                );
              })
            )}
            </div>
          </div>
        )}
      </main>

      {/* Toast with Undo */}
      <div className={`toast ${notice ? 'visible' : ''}`} role="status" aria-live="polite">
        <span>{notice}</span>
        {undo && (
          <button
            ref={undoButton}
            type="button"
            onClick={() => {
              if (change(value => {
                const deletedAt = (value as NavData & { tombstones?: { id: string; deletedAt: number }[] }).tombstones?.find(item => item.id === undo.id)?.deletedAt ?? 0;
                return restoreBookmark(value, { ...undo, updatedAt: Math.max(Date.now(), deletedAt + 1) });
              })) {
                setUndo(null);
                setNotice('已撤销删除');
              }
            }}
          >
            撤销
          </button>
        )}
      </div>

      {/* Context Menu */}
      {bookmarkMenu && menuBookmark && (
        <BookmarkContextMenu
          key={bookmarkMenu.id}
          x={bookmarkMenu.x}
          y={bookmarkMenu.y}
          name={menuBookmark.name}
          hasUrl={!!menuUrl && validUrl(menuUrl)}
          vaultMatches={matchVaultEntriesForBookmark(vaultEntries, menuBookmark).map(m => ({
            id: m.entry.id,
            title: m.entry.title,
            username: m.entry.username,
            hasTotp: Boolean(m.entry.totpSecret),
          }))}
          onAction={(action, entryId) => { void bookmarkAction(action, bookmarkMenu.id, entryId); }}
          onClose={closeBookmarkMenu}
        />
      )}

      {/* Space / Folder Manage Menu */}
      {manage && (
        <div
          className="management-backdrop"
          onClick={() => setManage(null)}
          onKeyDown={event => { if (event.key === 'Escape') setManage(null); }}
        >
          <div
            className="action-menu management-menu"
            style={{ left: manage.x, top: manage.y }}
            role="menu"
            aria-label={manage.kind === 'space' ? 'Space 操作' : '文件夹操作'}
          >
            <button
              type="button"
              autoFocus
              onClick={() => {
                setEditor(manage.kind === 'space' ? { kind: 'space', spaceId: manage.id } : { kind: 'folder', folderId: manage.id });
                setManage(null);
              }}
            >
              编辑
            </button>
            {([-1, 1] as const).map(direction => (
              <button
                key={direction}
                type="button"
                onClick={() => {
                  change(value => {
                    const peers = manage.kind === 'space'
                      ? value.spaces
                      : value.folders.filter(item => item.spaceId === value.folders.find(folder => folder.id === manage.id)?.spaceId);
                    const neighbor = peers[peers.findIndex(item => item.id === manage.id) + direction];
                    if (!neighbor) return value;
                    const reorder = manage.kind === 'space' ? reorderSpace : reorderFolder;
                    return direction === -1 ? reorder(value, manage.id, neighbor.id) : reorder(value, neighbor.id, manage.id);
                  });
                  setManage(null);
                }}
              >
                {direction === -1 ? '前移' : '后移'}
              </button>
            ))}
            <button
              type="button"
              className="danger-text"
              onClick={() => {
                setEditor(manage.kind === 'space' ? { kind: 'deleteSpace', spaceId: manage.id } : { kind: 'deleteFolder', folderId: manage.id });
                setManage(null);
              }}
            >
              删除
            </button>
            {manage.kind === 'space' && (() => {
              const targetSpace = spaces.find(s => s.id === manage.id);
              if (!targetSpace) return null;
              const hasLock = Boolean(spaceLocks[manage.id]);
              return (
                <>
                  <div className="menu-divider" />
                  {!hasLock ? (
                    <button
                      type="button"
                      onClick={() => {
                        setLockAction({ mode: 'set', spaceId: targetSpace.id, spaceName: targetSpace.name });
                        setManage(null);
                      }}
                    >
                      设置密码锁
                    </button>
                  ) : (
                    <>
                      {unlockedSpaces[manage.id] && (
                        <button
                          type="button"
                          onClick={() => {
                            setUnlockedSpaces(prev => {
                              const next = { ...prev };
                              delete next[manage.id];
                              return next;
                            });
                            setManage(null);
                            setNotice(`已锁定「${targetSpace.name}」`);
                          }}
                        >
                          立即锁定
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setLockAction({ mode: 'change', spaceId: targetSpace.id, spaceName: targetSpace.name });
                          setManage(null);
                        }}
                      >
                        修改密码
                      </button>
                      <button
                        type="button"
                        className="danger-text"
                        onClick={() => {
                          setLockAction({ mode: 'remove', spaceId: targetSpace.id, spaceName: targetSpace.name });
                          setManage(null);
                        }}
                      >
                        移除密码锁
                      </button>
                    </>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Navigation Dialog */}
      {editor && (
        <NavigationDialog
          editor={editor}
          data={data}
          spaceId={spaceId}
          folderId={folderId}
          onClose={() => setEditor(null)}
          onSave={saveDialog}
          onSaveTag={tag => setData(prev => saveTag(prev, tag))}
          onDeleteTag={tagId => {
            setData(prev => removeTag(prev, tagId));
            setNotice('标签已删除');
          }}
        />
      )}

      {lockAction && (
        <SpaceLockDialog
          action={lockAction}
          currentHash={spaceLocks[lockAction.spaceId]}
          onClose={() => setLockAction(null)}
          onApply={nextHash => {
            const targetId = lockAction.spaceId;
            setSpaceLocks(prev => {
              const next = { ...prev };
              if (nextHash) next[targetId] = nextHash;
              else delete next[targetId];
              saveSpaceLocks(next);
              return next;
            });
            if (nextHash) {
              setUnlockedSpaces(prev => ({ ...prev, [targetId]: true }));
              setNotice(lockAction.mode === 'set' ? `已为「${lockAction.spaceName}」设置密码锁` : '密码已更新');
            } else {
              setUnlockedSpaces(prev => {
                const next = { ...prev };
                delete next[targetId];
                return next;
              });
              setNotice(`已移除「${lockAction.spaceName}」密码锁`);
            }
            setLockAction(null);
          }}
        />
      )}

      {vaultDialog && (
        <VaultDialog
          entries={vaultEntries}
          syncMeta={vaultMeta}
          syncMode={vaultMode}
          serverUsername={vaultServerUser}
          bookmarks={bookmarks}
          initialBookmark={vaultDialog.initialBookmark}
          onStateChange={(nextEntries, nextMeta) => {
            setVaultEntries(nextEntries);
            setVaultMeta(nextMeta);
          }}
          onNotify={msg => setNotice(msg)}
          onClose={() => {
            setVaultDialog(null);
            if (typeof window !== 'undefined' && window.location.hash === '#vault') {
              window.history.replaceState(null, '', window.location.pathname + window.location.search);
            }
          }}
        />
      )}

      {/* Settings Dialog */}
      {settingsConfig && (
        <SettingsDialog
          initialTab={settingsConfig.tab}
          initialDisplayScope={settingsConfig.displayScope}
          groupId={settingsConfig.groupId}
          data={data}
          spaceId={spaceId}
          folderId={folderId}
          theme={theme}
          wallpaper={wallpaper}
          openInNewTab={openInNewTab}
          onOpenInNewTabChange={updateOpenInNewTab}
          onThemeChange={nextTheme => {
            const updatedAt = Math.max(Date.now(), (preferences.updatedAt ?? 0) + 1, (preferences.themeUpdatedAt ?? 0) + 1);
            setPreference({ theme: nextTheme, themeUpdatedAt: updatedAt, updatedAt });
          }}
          onSearchEngineChange={engId => setPreference({ searchEngine: engId, updatedAt: Date.now() })}
          onDisplayChange={changeDisplay}
          onApplyData={updated => setData(current => isServerMode() ? updated : reconcileSyncResult(current, updated))}
          onWallpaperSync={() => wallpaper.syncWithServer()}
          currentUser={currentUser}
          extensionUpdate={extUpdate}
          onExtensionUpdateChecked={setExtUpdate}
          onLockSession={onLockSession}
          onNotify={msg => setNotice(msg)}
          onClose={() => setSettingsConfig(null)}
        />
      )}
    </div>
  );
}

async function clearUnauthenticatedExtensionData(): Promise<void> {
  if (!isExtension()) return;
  try {
    await chrome.storage.local.remove([STORAGE_KEY, VAULT_CACHE_KEY, VAULT_META_KEY]);
  } catch {}
}

export default function App() {
  const ext = isExtension();
  const [authState, setAuthState] = useState<'checking' | 'locked' | 'ready'>('checking');
  const [sessionMeta, setSessionMeta] = useState<{ initialized: boolean; allowRegistration: boolean }>({
    initialized: true,
    allowRegistration: false,
  });
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);

  useEffect(() => {
    let active = true;

    const lockExtensionSession = async () => {
      await saveServerConnection(null);
      setActiveRemoteConnection(null);
      await clearUnauthenticatedExtensionData();
      if (!active) return;
      setCurrentUser(null);
      setAuthState('locked');
    };

    if (ext) {
      loadServerConnection().then(async conn => {
        if (!active) return;
        if (!conn || !conn.serverUrl || !conn.token) {
          await clearUnauthenticatedExtensionData();
          if (!active) return;
          setActiveRemoteConnection(null);
          setCurrentUser(null);
          setAuthState('locked');
          return;
        }

        setActiveRemoteConnection({
          serverUrl: conn.serverUrl,
          token: conn.token,
          username: conn.username,
        });
        setCurrentUser({
          id: conn.username,
          username: conn.username,
          role: conn.role ?? 'user',
          createdAt: 0,
        });
        setAuthState('ready');

        // Verify token validity with server in background (tolerates temporary offline)
        const session = await fetchServerSession(conn.serverUrl, conn.token).catch(() => null);
        if (!active) return;
        if (session && session.serverMode && !session.authenticated) {
          await lockExtensionSession();
        } else if (session?.authenticated && session.user) {
          setCurrentUser(session.user);
        }
      });

      const handleAuthRequired = () => {
        void lockExtensionSession();
      };
      const handleStorageChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
        if (area !== 'local' || !changes[SERVER_CONNECTION_KEY]) return;
        const nextConn = changes[SERVER_CONNECTION_KEY].newValue as { serverUrl?: string; token?: string; username?: string; role?: 'admin' | 'user' } | undefined;
        if (!nextConn?.serverUrl || !nextConn?.token) {
          setActiveRemoteConnection(null);
          setCurrentUser(null);
          setAuthState('locked');
        } else {
          setActiveRemoteConnection({
            serverUrl: nextConn.serverUrl,
            token: nextConn.token,
            username: nextConn.username,
          });
          setCurrentUser({
            id: nextConn.username ?? 'user',
            username: nextConn.username ?? 'user',
            role: nextConn.role ?? 'user',
            createdAt: 0,
          });
          setAuthState('ready');
        }
      };

      window.addEventListener('spacenav:auth-required', handleAuthRequired);
      chrome.storage.onChanged.addListener(handleStorageChange);
      return () => {
        active = false;
        window.removeEventListener('spacenav:auth-required', handleAuthRequired);
        chrome.storage.onChanged.removeListener(handleStorageChange);
      };
    }

    fetchServerSession().then(session => {
      if (!active) return;
      if (session.serverMode) {
        setServerMode(true);
        setSessionMeta({
          initialized: session.initialized,
          allowRegistration: session.allowRegistration,
        });
        setCurrentUser(session.user);
        setAuthState(session.authenticated ? 'ready' : 'locked');
      } else {
        setServerMode(false);
        setAuthState('ready');
      }
    });
    const handleAuthRequired = () => {
      setCurrentUser(null);
      setAuthState('locked');
    };
    window.addEventListener('spacenav:auth-required', handleAuthRequired);
    return () => {
      active = false;
      window.removeEventListener('spacenav:auth-required', handleAuthRequired);
    };
  }, [ext]);

  if (authState === 'checking') {
    return <div className="app-shell" aria-busy="true" />;
  }

  if (authState === 'locked') {
    return (
      <LockScreen
        initialized={sessionMeta.initialized}
        allowRegistration={sessionMeta.allowRegistration}
        extensionMode={ext}
        onUnlocked={user => {
          setCurrentUser(user);
          setSessionMeta(prev => ({ ...prev, initialized: true }));
          setAuthState('ready');
        }}
      />
    );
  }

  return (
    <WorkspaceApp
      currentUser={currentUser}
      onLockSession={() => {
        if (ext) {
          void (async () => {
            await saveServerConnection(null);
            setActiveRemoteConnection(null);
            await clearUnauthenticatedExtensionData();
            setCurrentUser(null);
            setAuthState('locked');
          })();
          return;
        }
        setCurrentUser(null);
        setAuthState('locked');
      }}
    />
  );
}
