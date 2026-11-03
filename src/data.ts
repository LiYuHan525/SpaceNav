import type { WallpaperSettings } from './wallpaperModel.js';
export type { WallpaperRef, WallpaperSettings, WallpaperFit, WallpaperDisplaySettings } from './wallpaperModel.js';
export type Network = 'internal' | 'external';
export type View = 'grid' | 'list';
export type ViewMode = View | 'inherit';
export type ListColumns = 'auto' | 1 | 2 | 3 | 4;
export type ListDensity = 'compact' | 'standard';
export interface DisplayOverrides {
  view?: ViewMode;
  listColumns?: ListColumns;
  listDensity?: ListDensity;
  showUrl?: boolean;
}
export interface DisplayOptions {
  view: View;
  listColumns: ListColumns;
  listDensity: ListDensity;
  showUrl: boolean;
}
export type FolderView = ViewMode | (DisplayOverrides & { updatedAt?: number });
export type DisplayScope =
  | { kind: 'global' }
  | { kind: 'space'; spaceId: string }
  | { kind: 'folder'; spaceId: string; folderId: string | null }
  | { kind: 'group'; spaceId: string; folderId: string | null; groupId: string };
export interface DisplayPatch {
  view?: ViewMode | null;
  listColumns?: ListColumns | null;
  listDensity?: ListDensity | null;
  showUrl?: boolean | null;
}
export interface Space extends DisplayOverrides { id: string; name: string; icon: string; displayUpdatedAt?: number }
export interface Folder { id: string; spaceId: string; name: string }
export interface Group extends DisplayOverrides {
  id: string; spaceId: string; folderId: string | null; name: string;
  order: number; collapsed: boolean; view: ViewMode; createdAt: number; updatedAt: number;
}
export interface BookmarkTag {
  id: string;
  spaceId: string;
  name: string;
  color: string;
  createdAt?: number;
  updatedAt?: number;
}
export interface Bookmark {
  id: string;
  spaceId: string;
  folderId: string | null;
  name: string;
  icon: string;
  color: string;
  internalUrl?: string;
  externalUrl?: string;
  groupId?: string | null;
  tagId?: string | null;
  order?: number;
  createdAt?: number;
  updatedAt?: number;
}
export interface Tombstone {
  id: string;
  type: 'space' | 'folder' | 'group' | 'bookmark' | 'tag';
  deletedAt: number;
}

export const TAG_COLORS = [
  { id: 'blue', name: '蓝色' },
  { id: 'cyan', name: '青绿' },
  { id: 'green', name: '绿色' },
  { id: 'purple', name: '紫色' },
  { id: 'orange', name: '橙色' },
  { id: 'red', name: '红色' },
  { id: 'amber', name: '黄色' },
  { id: 'gray', name: '灰色' },
] as const;

export type TagColor = typeof TAG_COLORS[number]['id'];

export type SearchEngine = 'google' | 'bing';

export interface SearchEngineItem {
  id: SearchEngine;
  name: string;
  url: (query: string) => string;
}

export const SEARCH_ENGINES: Record<SearchEngine, SearchEngineItem> = {
  google: {
    id: 'google',
    name: 'Google',
    url: q => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  bing: {
    id: 'bing',
    name: '必应',
    url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  },
};

export type AppTheme = 'warm-gray' | 'ocean-glass' | 'graphite-glass' | 'deep-indigo';
export const DEFAULT_THEME: AppTheme = 'ocean-glass';

export interface ThemeMeta {
  id: AppTheme;
  name: string;
  previewBg: string;
  primaryColor: string;
  accentColor: string;
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'ocean-glass',
    name: '深海青液态玻璃',
    previewBg: 'linear-gradient(135deg, #253D40 0%, #17252E 50%, #30484A 100%)',
    primaryColor: '#E4ECEA',
    accentColor: '#78B8AD',
  },
  {
    id: 'graphite-glass',
    name: '石墨液态玻璃',
    previewBg: 'linear-gradient(135deg, #353B42 0%, #222832 50%, #41464B 100%)',
    primaryColor: '#E3E6E8',
    accentColor: '#92A9BB',
  },
  {
    id: 'warm-gray',
    name: '暖灰护眼',
    previewBg: '#F1F0EB',
    primaryColor: '#35443D',
    accentColor: '#648A76',
  },
  {
    id: 'deep-indigo',
    name: '深海靛蓝',
    previewBg: 'linear-gradient(135deg, #293554 0%, #101627 55%, #1B2540 100%)',
    primaryColor: '#ECF1FF',
    accentColor: '#91A8F2',
  },
];

export interface NavData {
  version: 2;
  spaces: Space[];
  folders: Folder[];
  groups: Group[];
  bookmarks: Bookmark[];
  tags?: BookmarkTag[];
  tombstones?: Tombstone[];
  preferences: {
    globalView: View; network: Network; spaceId: string;
    globalListColumns?: ListColumns;
    globalListDensity?: ListDensity;
    globalShowUrl?: boolean;
    displayUpdatedAt?: number;
    selectedFolders: Record<string, string | null>;
    folderViews: Record<string, FolderView>;
    ungroupedCollapsed?: Record<string, boolean>;
    theme?: AppTheme;
    themeUpdatedAt?: number;
    panelOpacity?: number;
    panelOpacityUpdatedAt?: number;
    glassBlur?: number;
    glassBlurUpdatedAt?: number;
    wallpaper?: WallpaperSettings;
    wallpaperPublished?: WallpaperSettings;
    wallpaperDestination?: string;
    searchEngine?: SearchEngine;
    updatedAt?: number;
  };
}

export const initialSpaces: Space[] = [
  { id: 'work', name: '工作', icon: 'work' },
  { id: 'life', name: '生活', icon: 'home' },
  { id: 'study', name: '学习', icon: 'book' },
];

export const initialFolders: Folder[] = [
  { id: 'dev', spaceId: 'work', name: '开发工具' },
  { id: 'server', spaceId: 'work', name: '服务器管理' },
  { id: 'daily', spaceId: 'work', name: '常用网站' },
  { id: 'design', spaceId: 'work', name: '设计资源' },
  { id: 'reading', spaceId: 'life', name: '阅读与发现' },
  { id: 'courses', spaceId: 'study', name: '在线课程' },
];

export const initialGroups: Group[] = [];

export const initialBookmarks: Bookmark[] = [
  { id: 'github', spaceId: 'work', folderId: null, name: 'GitHub', icon: 'GH', color: 'ink', externalUrl: 'https://github.com' },
  { id: 'gitlab', spaceId: 'work', folderId: null, name: 'GitLab', icon: 'GL', color: 'orange', externalUrl: 'https://gitlab.com' },
  { id: 'jenkins', spaceId: 'work', folderId: null, name: 'Jenkins', icon: 'J', color: 'red', internalUrl: 'http://jenkins.local', externalUrl: 'https://www.jenkins.io' },
  { id: 'nas', spaceId: 'work', folderId: null, name: 'NAS', icon: 'NAS', color: 'blue', internalUrl: 'http://nas.local' },
  { id: 'portainer', spaceId: 'work', folderId: null, name: 'Portainer', icon: 'P', color: 'cyan', internalUrl: 'http://portainer.local', externalUrl: 'https://www.portainer.io' },
  { id: 'grafana', spaceId: 'work', folderId: null, name: 'Grafana', icon: 'G', color: 'orange', internalUrl: 'http://grafana.local', externalUrl: 'https://grafana.com' },
  { id: 'chatgpt', spaceId: 'work', folderId: null, name: 'ChatGPT', icon: 'AI', color: 'green', externalUrl: 'https://chatgpt.com' },
  { id: 'google', spaceId: 'work', folderId: null, name: 'Google', icon: 'G', color: 'blue', externalUrl: 'https://www.google.com' },
  { id: 'notion', spaceId: 'work', folderId: null, name: 'Notion', icon: 'N', color: 'ink', externalUrl: 'https://www.notion.so' },
  { id: 'feishu', spaceId: 'work', folderId: null, name: '飞书', icon: '飞', color: 'cyan', externalUrl: 'https://www.feishu.cn' },
  { id: 'mdn', spaceId: 'work', folderId: 'dev', name: 'MDN Web Docs', icon: 'M', color: 'ink', externalUrl: 'https://developer.mozilla.org' },
  { id: 'vite', spaceId: 'work', folderId: 'dev', name: 'Vite', icon: 'V', color: 'purple', externalUrl: 'https://vite.dev' },
  { id: 'react', spaceId: 'work', folderId: 'dev', name: 'React', icon: 'R', color: 'cyan', externalUrl: 'https://react.dev' },
  { id: 'server-nas', spaceId: 'work', folderId: 'server', name: '服务器面板', icon: 'S', color: 'blue', internalUrl: 'http://192.168.1.10:8080' },
  { id: 'calendar', spaceId: 'work', folderId: 'daily', name: 'Google 日历', icon: '31', color: 'blue', externalUrl: 'https://calendar.google.com' },
  { id: 'figma', spaceId: 'work', folderId: 'design', name: 'Figma', icon: 'F', color: 'purple', externalUrl: 'https://www.figma.com' },
  { id: 'bilibili', spaceId: 'life', folderId: null, name: '哔哩哔哩', icon: '哔', color: 'cyan', externalUrl: 'https://www.bilibili.com' },
  { id: 'douban', spaceId: 'life', folderId: null, name: '豆瓣', icon: '豆', color: 'green', externalUrl: 'https://www.douban.com' },
  { id: 'sspai', spaceId: 'life', folderId: 'reading', name: '少数派', icon: '少', color: 'red', externalUrl: 'https://sspai.com' },
  { id: 'wiki', spaceId: 'study', folderId: null, name: 'Wikipedia', icon: 'W', color: 'ink', externalUrl: 'https://www.wikipedia.org' },
  { id: 'coursera', spaceId: 'study', folderId: 'courses', name: 'Coursera', icon: 'C', color: 'blue', externalUrl: 'https://www.coursera.org' },
];

// With one configured address, both network modes use that address.
export function resolveUrl(bookmark: Bookmark, network: Network): string | undefined {
  return network === 'internal'
    ? bookmark.internalUrl || bookmark.externalUrl
    : bookmark.externalUrl || bookmark.internalUrl;
}
