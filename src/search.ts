import type { Bookmark, BookmarkTag, SearchEngine } from './data.js';
import { bookmarkSearchKey, buildBookmarkPinyinIndex, getPinyinMatchPriority } from './pinyinIndex.js';
import type { BookmarkSearchIndex } from './pinyinIndex.js';
export { buildBookmarkPinyinIndex } from './pinyinIndex.js';

export type SearchScope = 'space' | 'folder';

export interface SearchOptions {
  query: string;
  scope: SearchScope;
  spaceId: string;
  folderId: string | null;
  tags?: BookmarkTag[];
  index?: BookmarkSearchIndex;
}

/**
 * 匹配优先级排序：
 * 1. 名称完全匹配
 * 2. 名称前缀匹配
 * 3. 名称包含匹配
 * 4. URL 匹配（internalUrl 或 externalUrl 包含）
 * 5. 标签匹配（Bookmark tagId 对应的 tag name 匹配或包含）
 * 6. 不匹配
 */
export function getBookmarkMatchPriority(b: Bookmark, q: string, tags?: BookmarkTag[]): number {
  if (!q) return 6;
  const nameLower = b.name.toLowerCase();
  if (nameLower === q) return 1;
  if (nameLower.startsWith(q)) return 2;
  if (nameLower.includes(q)) return 3;
  const iUrl = b.internalUrl?.toLowerCase() ?? '';
  const eUrl = b.externalUrl?.toLowerCase() ?? '';
  if (iUrl.includes(q) || eUrl.includes(q)) return 4;
  if (b.tagId && tags) {
    const tag = tags.find(t => t.id === b.tagId && t.spaceId === b.spaceId);
    if (tag && tag.name.toLowerCase().includes(q)) return 5;
  }
  return 6;
}

/**
 * 搜索指定范围内的书签并按匹配程度稳定排序
 */
export function searchBookmarks(bookmarks: Bookmark[], options: SearchOptions): Bookmark[] {
  const q = options.query.trim().toLowerCase();
  if (!q) return [];

  // 1. 范围筛选（当前 Space 或当前文件夹，包含未分组与所有 Group）
  const inScope = bookmarks.filter(b => {
    if (b.spaceId !== options.spaceId) return false;
    if (options.scope === 'folder' && b.folderId !== options.folderId) return false;
    return true;
  });

  // 2. 匹配与稳定排序（相同优先级保持原有书签顺序）
  const nameIndex = options.index ?? buildBookmarkPinyinIndex(bookmarks);
  const withPriority = inScope
    .map((b, index) => {
      const originalPriority = getBookmarkMatchPriority(b, q, options.tags);
      const name = nameIndex.get(bookmarkSearchKey(b));
      // Keep the existing raw-name/URL/Tag priority API; insert pinyin between names and URLs.
      const priority = originalPriority <= 3 ? originalPriority
        : (name && getPinyinMatchPriority(name, q)) ?? originalPriority + 6;
      return { b, index, priority };
    })
    .filter(item => item.priority <= 11);

  withPriority.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.index - b.index;
  });

  return withPriority.map(item => item.b);
}

/**
 * 智能解析搜索框输入是否为直接访问的 URL。
 * 
 * 规则：
 * 1. 显式 http://、https:// 保留原协议。
 * 2. 无协议的普通公网域名默认补 https://。
 * 3. 无协议的 localhost、IP 地址（IPv4/IPv6）、.local 域名默认补 http://。
 * 4. 拒绝包含空格、单字词（如 docker）、非法端口、非 http/https 协议（如 javascript:, data:, file:, chrome: 等）。
 */
export function resolveDirectUrl(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // 内部包含空格或其他空白字符的文本一律不作为 URL
  if (/\s/.test(trimmed)) return null;

  // 检查是否包含显式协议头（注意避免将 host:port 中的冒号数字误判为协议）
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(?!\d)/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    // 仅允许 http 和 https 协议，拒绝 javascript:, data:, file:, chrome:, ftp: 等
    if (scheme !== 'http' && scheme !== 'https') {
      return null;
    }
    // 必须有双斜杠 //
    if (!trimmed.toLowerCase().startsWith(`${scheme}://`)) {
      return null;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (!parsed.hostname) return null;
      if (parsed.port) {
        const portNum = Number(parsed.port);
        if (portNum < 1 || portNum > 65535) return null;
      }
      return parsed.href;
    } catch {
      return null;
    }
  }

  // 无协议情况：提取主机部分（截取第一个 /、?、# 之前的部分）
  const firstSlashOrQuery = trimmed.search(/[/?#]/);
  const hostPart = firstSlashOrQuery === -1 ? trimmed : trimmed.slice(0, firstSlashOrQuery);

  // 1. IPv6 地址：[::1] 或 [::1]:8443
  if (hostPart.startsWith('[')) {
    const closeBracket = hostPart.indexOf(']');
    if (closeBracket === -1) return null;
    const ipStr = hostPart.slice(1, closeBracket);
    if (!ipStr.includes(':') || !/^[0-9a-fA-F:]+$/.test(ipStr)) return null;
    const portPart = hostPart.slice(closeBracket + 1);
    if (portPart) {
      if (!/^:\d+$/.test(portPart)) return null;
      const portNum = Number(portPart.slice(1));
      if (portNum < 1 || portNum > 65535) return null;
    }
    try {
      const parsed = new URL(`http://${trimmed}`);
      if (!parsed.hostname) return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  // 拆分 host 和 port
  let hostname = hostPart;
  let port: string | null = null;
  const colonIdx = hostPart.indexOf(':');
  if (colonIdx !== -1) {
    hostname = hostPart.slice(0, colonIdx);
    port = hostPart.slice(colonIdx + 1);
    if (!/^\d+$/.test(port)) return null;
    const portNum = Number(port);
    if (portNum < 1 || portNum > 65535) return null;
  }

  // 2. localhost（可带端口及路径）
  if (hostname.toLowerCase() === 'localhost') {
    try {
      const parsed = new URL(`http://${trimmed}`);
      if (parsed.hostname !== 'localhost') return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  // 3. IPv4 地址（d.d.d.d，四段 0-255）
  const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = [ipv4Match[1], ipv4Match[2], ipv4Match[3], ipv4Match[4]].map(Number);
    if (octets.every(n => n >= 0 && n <= 255)) {
      try {
        const parsed = new URL(`http://${trimmed}`);
        if (!parsed.hostname) return null;
        return parsed.href;
      } catch {
        return null;
      }
    }
    return null;
  }

  // 4. .local 局域网域名（如 nas.local, printer.local:8080）
  const lowerHostname = hostname.toLowerCase();
  if (lowerHostname.endsWith('.local')) {
    const prefix = lowerHostname.slice(0, -6);
    if (prefix.length > 0 && /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/.test(prefix)) {
      try {
        const parsed = new URL(`http://${trimmed}`);
        if (!parsed.hostname) return null;
        return parsed.href;
      } catch {
        return null;
      }
    }
    return null;
  }

  // 5. 普通公网域名（如 github.com, github.com/login）
  const labels = lowerHostname.split('.');
  if (labels.length < 2) return null;
  const tld = labels[labels.length - 1];
  if (!/^[a-zA-Z]{2,}$/.test(tld)) return null;
  for (const label of labels) {
    if (!label || !/^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label)) return null;
  }

  try {
    const parsed = new URL(`https://${trimmed}`);
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export interface EnterResolutionParams {
  query: string;
  hasExplicitSelection: boolean;
  selectedItem?: { kind: 'bookmark'; bookmark: Bookmark } | { kind: 'direct-url'; url: string } | { kind: 'engine'; engineId: SearchEngine };
  altKey: boolean;
  isComposing: boolean;
  currentEngine: SearchEngine;
}

export type EnterResolutionResult =
  | { action: 'noop' }
  | { action: 'open-bookmark'; bookmark: Bookmark }
  | { action: 'navigate-url'; url: string }
  | { action: 'search-engine'; engine: SearchEngine; query: string };

/**
 * 确定在搜索框中按下 Enter 键时的执行动作，严格遵循优先级：
 * 1. 用户通过方向键或鼠标明确选中某个搜索结果时，Enter 执行该项。
 * 2. 没有明确选择项时，如果输入可识别为 URL，则直接在当前标签页导航。
 * 3. 否则使用当前默认 Google / Bing，在新标签页搜索关键词。
 * 4. Alt+Enter 始终使用默认搜索引擎搜索原始输入内容，忽略 URL 自动访问规则。
 * 5. 中文输入法正在组合输入时，不执行 Enter 导航。
 */
export function resolveEnterAction(params: EnterResolutionParams): EnterResolutionResult {
  // 5. 中文输入法正在组合输入时，不执行 Enter 导航
  if (params.isComposing) {
    return { action: 'noop' };
  }

  const trimmed = params.query.trim();

  // 4. Alt+Enter 始终使用默认搜索引擎搜索原始输入内容，忽略 URL 自动访问规则
  if (params.altKey) {
    if (!trimmed) return { action: 'noop' };
    return { action: 'search-engine', engine: params.currentEngine, query: trimmed };
  }

  // 1. 用户通过方向键或鼠标明确选中某个搜索结果时，Enter 执行该项
  if (params.hasExplicitSelection && params.selectedItem) {
    if (params.selectedItem.kind === 'bookmark') {
      return { action: 'open-bookmark', bookmark: params.selectedItem.bookmark };
    }
    if (params.selectedItem.kind === 'direct-url') {
      return { action: 'navigate-url', url: params.selectedItem.url };
    }
    if (params.selectedItem.kind === 'engine') {
      if (!trimmed) return { action: 'noop' };
      return { action: 'search-engine', engine: params.selectedItem.engineId, query: trimmed };
    }
  }

  // 2. 没有明确选择项时，如果输入可识别为 URL，则直接在当前标签页导航
  const directUrl = resolveDirectUrl(trimmed);
  if (directUrl) {
    return { action: 'navigate-url', url: directUrl };
  }

  // 3. 否则使用当前默认 Google / Bing，在新标签页搜索关键词
  if (!trimmed) return { action: 'noop' };
  return { action: 'search-engine', engine: params.currentEngine, query: trimmed };
}
