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

export const initialGroups: Group[] = [
  {
    id: 'cmii-group-secondary-platform',
    spaceId: 'cmii',
    folderId: 'cmii-secondary-platform',
    name: '二级平台',
    order: 0,
    collapsed: false,
    view: 'inherit',
    createdAt: 1730000000000,
    updatedAt: 1730000000000,
  },
];

export const cmiiBookmarks: Bookmark[] = [
  { id: 'cmii-bm-xinganmeng', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '兴安盟', icon: 'auto', color: 'blue', externalUrl: 'https://36.138.53.84:39999/#/login', order: 0, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-ynydsjy', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '云南设计院k8', icon: 'auto', color: 'cyan', externalUrl: 'https://8.137.15.63:39999/#/workloads?namespace=ynydsjy', order: 1, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-yn-nujiang', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '云南怒江', icon: 'auto', color: 'green', externalUrl: 'https://36.212.62.124:39999/#/workloads?namespace=yn-nj-fly-260828', order: 2, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-sichuan-2', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '四川二级', icon: 'auto', color: 'orange', externalUrl: 'https://10.120.101.2:39999/#/workloads?namespace=default', order: 3, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-ordos-vpn', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '鄂尔多斯 vpn', icon: 'auto', color: 'purple', externalUrl: 'https://100.122.5.152:39999/#/error?namespace=default', order: 4, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-aks-emqx', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '新建阿克苏emqx', icon: 'auto', color: 'ink', externalUrl: 'http://120.205.80.23:38085/#/authentication', order: 5, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-guangxi-2', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '广西二级', icon: 'auto', color: 'blue', externalUrl: 'https://36.140.221.71:39999/#/workloads?namespace=default', order: 6, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-aks-k8s', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '新疆阿克苏 - Kubernetes Dashboard', icon: 'auto', color: 'cyan', externalUrl: 'https://120.205.80.23:39999/#/search?namespace=xj-aks-uav-260304&q=emqx', order: 7, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-zj-keqiao', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '浙江柯桥', icon: 'auto', color: 'green', externalUrl: 'https://36.140.31.178:39999/#/workloads?namespace=default', order: 8, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-gxyd-zt', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '广西移动展厅', icon: 'auto', color: 'orange', externalUrl: 'https://36.140.190.129:39999/#/workloads?namespace=gxyd', order: 9, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-hainan-qlh', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '海南轻量化', icon: 'auto', color: 'purple', externalUrl: 'https://36.139.47.84:39999/#/overview?namespace=default', order: 10, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-cq-forestry', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '重庆林业', icon: 'auto', color: 'green', externalUrl: 'https://36.139.99.190:39999/#/overview?namespace=default', order: 11, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-shaanxi-qlh', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '陕西轻量化', icon: 'auto', color: 'blue', externalUrl: 'https://36.133.232.218:39999/#/overview?namespace=default', order: 12, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-zhejiang', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '浙江', icon: 'auto', color: 'cyan', externalUrl: 'https://1.116.220.157:39999/#/shell/zjydxfk/cmii-fly-center-b48c9f9f8-wpc72/cmii-fly-center?namespace=zjydxfk', order: 13, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-cc-ga-nacos', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '长春ga nacos', icon: 'auto', color: 'ink', externalUrl: 'http://175.19.138.234:38848/nacos/#/login', order: 14, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-cc-ga', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '长春ga', icon: 'auto', color: 'red', externalUrl: 'https://175.19.138.234:39999/#/overview?namespace=default', order: 15, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-anhui-2', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '安徽2级', icon: 'auto', color: 'orange', externalUrl: 'https://36.212.208.203:39999/#/overview?namespace=default', order: 16, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-ts-police', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '唐山交警', icon: 'auto', color: 'blue', externalUrl: 'https://36.134.58.165:39999/#/overview?namespace=default', order: 17, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-yn-2', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '云南二级平台 - Kubernetes Dashboard', icon: 'auto', color: 'cyan', externalUrl: 'https://39.129.174.66:39999/#/login', order: 18, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-hebei-qlh', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '河北轻量化', icon: 'auto', color: 'purple', externalUrl: 'https://36.139.42.252:39999/#/overview?namespace=default', order: 19, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-hebei-2', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '河北二级平台 - Kubernetes Dashboard', icon: 'auto', color: 'blue', externalUrl: 'https://36.134.83.34:39999/#/overview?namespace=default', order: 20, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-zhuhai-nacos', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '珠海nacos', icon: 'auto', color: 'ink', externalUrl: 'http://36.141.69.163:33500/nacos/#/configeditor?serverId=center&dataId=cmii-uav-integration.yml&group=6.2.0&namespace=&edasAppName=&edasAppId=&searchDataId=inte&searchGroup=&pageSize=10&pageNo=2', order: 21, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-zhuhai-bj', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '珠海边检项目 - Kubernetes Dashboard', icon: 'auto', color: 'cyan', externalUrl: 'https://36.141.69.163:30001/#/overview?namespace=default', order: 22, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-jx-old', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '江西老平台 - Kubernetes Dashboard', icon: 'auto', color: 'orange', externalUrl: 'https://36.138.132.240:30554/#/overview?namespace=jxyd', order: 23, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-jx-rabbit', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '江西rabbit', icon: 'auto', color: 'red', externalUrl: 'http://36.138.132.240:38989/#/', order: 24, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-henan-yd', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '河南移动', icon: 'auto', color: 'blue', externalUrl: 'https://36.133.43.22:39999/#/overview?namespace=default', order: 25, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-zhuhai-pangu', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '珠海pangu', icon: 'auto', color: 'purple', externalUrl: 'http://36.141.69.163:8888/pangu/#/flightMonitor', order: 26, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-shandong', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '山东', icon: 'auto', color: 'cyan', externalUrl: 'https://183.220.196.116:31554/#/overview?namespace=default', order: 27, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-xiongan-pangu', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '雄安 pangu emqx', icon: 'auto', color: 'ink', externalUrl: 'http://144.7.97.70:38085/#/login?to=/dashboard/overview', order: 28, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-mianyang', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '绵阳', icon: 'auto', color: 'green', externalUrl: 'https://36.133.66.183:39999/#/login', order: 29, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-chuxiong', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '楚雄', icon: 'auto', color: 'orange', externalUrl: 'https://36.147.93.146:39999/#/workloads?namespace=yn-cx-03', order: 30, createdAt: 1730000000000, updatedAt: 1730000000000 },
  { id: 'cmii-bm-gd-zs', spaceId: 'cmii', folderId: 'cmii-secondary-platform', groupId: 'cmii-group-secondary-platform', name: '广东中山', icon: 'auto', color: 'blue', externalUrl: 'https://36.137.165.242:39999/#/search?namespace=gd-zs-fly-260630&q=sky-c', order: 31, createdAt: 1730000000000, updatedAt: 1730000000000 },
];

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
