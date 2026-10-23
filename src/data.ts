export type Network = 'internal' | 'external';
export type View = 'grid' | 'list';
export type ViewMode = View | 'inherit';
export interface Space { id: string; name: string; icon: string; view?: ViewMode }
export interface Folder { id: string; spaceId: string; name: string }
export interface Group {
  id: string; spaceId: string; folderId: string | null; name: string;
  order: number; collapsed: boolean; view: ViewMode; createdAt: number; updatedAt: number;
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
  order?: number;
  createdAt?: number;
  updatedAt?: number;
}
export interface NavData {
  version: 2;
  spaces: Space[];
  folders: Folder[];
  groups: Group[];
  bookmarks: Bookmark[];
  preferences: {
    globalView: View; network: Network; spaceId: string;
    selectedFolders: Record<string, string | null>;
    folderViews: Record<string, ViewMode>;
    ungroupedCollapsed?: Record<string, boolean>;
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
