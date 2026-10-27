import test from 'node:test';
import assert from 'node:assert/strict';
import { searchBookmarks, getBookmarkMatchPriority, resolveDirectUrl, resolveEnterAction } from '../.test-build/search.js';
import { SEARCH_ENGINES } from '../.test-build/data.js';
import { migrateData } from '../.test-build/model.js';

const mockBookmarks = [
  {
    id: 'b1',
    spaceId: 'work',
    folderId: 'f1',
    groupId: 'g1',
    name: 'GitHub',
    icon: 'github',
    color: 'blue',
    internalUrl: 'https://github.com/internal',
    externalUrl: 'https://github.com',
    order: 0,
  },
  {
    id: 'b2',
    spaceId: 'work',
    folderId: 'f1',
    groupId: null,
    name: 'GitLab CE',
    icon: 'gitlab',
    color: 'orange',
    internalUrl: 'http://10.0.0.1:8080',
    externalUrl: 'https://gitlab.example.com',
    order: 1,
  },
  {
    id: 'b3',
    spaceId: 'work',
    folderId: 'f1',
    groupId: 'g1',
    name: 'Kubernetes 管理平台',
    icon: 'k8s',
    color: 'blue',
    internalUrl: 'https://10.120.1.2:39999',
    externalUrl: 'https://k8s.example.com',
    order: 2,
  },
  {
    id: 'b4',
    spaceId: 'work',
    folderId: 'f2',
    groupId: null,
    name: '云南设计院 k8s',
    icon: 'k8s',
    color: 'blue',
    internalUrl: 'https://8.137.15.63:39999',
    order: 0,
  },
  {
    id: 'b5',
    spaceId: 'life',
    folderId: 'f3',
    groupId: null,
    name: 'Github Trending',
    icon: 'github',
    color: 'blue',
    externalUrl: 'https://github.com/trending',
    order: 0,
  },
  {
    id: 'b6',
    spaceId: 'work',
    folderId: 'f1',
    groupId: 'g1',
    name: '内部监控系统',
    icon: 'chart',
    color: 'green',
    internalUrl: 'http://192.168.1.50/git-monitor',
    order: 3,
  },
];

test('中文、英文名称匹配且忽略大小写与首尾空格', () => {
  const res1 = searchBookmarks(mockBookmarks, {
    query: '  github  ',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  assert.equal(res1.length, 1);
  assert.equal(res1[0].id, 'b1');

  const res2 = searchBookmarks(mockBookmarks, {
    query: '管理平台',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  assert.equal(res2.length, 1);
  assert.equal(res2[0].id, 'b3');
});

test('内网 URL 和外网 URL 均可被匹配', () => {
  // 匹配 internalUrl 中的 10.120
  const resInternal = searchBookmarks(mockBookmarks, {
    query: '10.120',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  assert.equal(resInternal.length, 1);
  assert.equal(resInternal[0].id, 'b3');

  // 匹配 externalUrl 中的 example.com
  const resExternal = searchBookmarks(mockBookmarks, {
    query: 'gitlab.example.com',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  assert.equal(resExternal.length, 1);
  assert.equal(resExternal[0].id, 'b2');
});

test('当前 Space 搜索范围只包含当前 Space 内的所有书签', () => {
  const resWork = searchBookmarks(mockBookmarks, {
    query: 'git',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  // 包含 work 下的 b1, b2, b6，不包含 life 下的 b5
  const ids = resWork.map(b => b.id);
  assert.ok(ids.includes('b1'));
  assert.ok(ids.includes('b2'));
  assert.ok(ids.includes('b6'));
  assert.ok(!ids.includes('b5'));
});

test('当前文件夹搜索范围仅包含该文件夹内的书签（包含所有分组与未分组）', () => {
  // 文件夹 f1 搜索 k8s：只命中 f1 的 b3，不包含 f2 的 b4
  const resFolder = searchBookmarks(mockBookmarks, {
    query: 'k8s',
    scope: 'folder',
    spaceId: 'work',
    folderId: 'f1',
  });
  assert.equal(resFolder.length, 1);
  assert.equal(resFolder[0].id, 'b3');

  // 当前 Space 搜索 k8s：同时命中 f1 的 b3 和 f2 的 b4
  const resSpace = searchBookmarks(mockBookmarks, {
    query: 'k8s',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  // b4 matches name ('云南设计院 k8s' -> priority 3), b3 matches url ('https://k8s.example.com' -> priority 4)
  assert.deepEqual(resSpace.map(b => b.id), ['b4', 'b3']);
});

test('搜索结果按匹配程度严格排序：完全匹配 > 前缀匹配 > 包含匹配 > URL 匹配', () => {
  const priorityItems = [
    { id: 'p_url', spaceId: 'w', folderId: null, name: '项目文档', internalUrl: 'https://test.com/abc' },
    { id: 'p_exact', spaceId: 'w', folderId: null, name: 'abc' },
    { id: 'p_contains', spaceId: 'w', folderId: null, name: 'my-abc-service' },
    { id: 'p_prefix', spaceId: 'w', folderId: null, name: 'abc-gateway' },
  ];

  const results = searchBookmarks(priorityItems, {
    query: 'abc',
    scope: 'space',
    spaceId: 'w',
    folderId: null,
  });

  assert.deepEqual(results.map(b => b.id), [
    'p_exact',     // 1. 完全匹配
    'p_prefix',    // 2. 前缀匹配
    'p_contains',  // 3. 包含匹配
    'p_url',       // 4. URL 匹配
  ]);
});

test('相同优先级匹配保持原有书签顺序，且不修改原数组', () => {
  const items = [
    { id: 'first', spaceId: 'w', folderId: null, name: 'Git Repo A' },
    { id: 'second', spaceId: 'w', folderId: null, name: 'Git Repo B' },
    { id: 'third', spaceId: 'w', folderId: null, name: 'Git Repo C' },
  ];

  const copyBefore = JSON.parse(JSON.stringify(items));
  const results = searchBookmarks(items, {
    query: 'Git',
    scope: 'space',
    spaceId: 'w',
    folderId: null,
  });

  assert.deepEqual(results.map(b => b.id), ['first', 'second', 'third']);
  assert.deepEqual(items, copyBefore, '原书签数据未被修改');
});

test('空查询返回空数组', () => {
  const results = searchBookmarks(mockBookmarks, {
    query: '   ',
    scope: 'space',
    spaceId: 'work',
    folderId: 'f1',
  });
  assert.deepEqual(results, []);
});

test('搜索引擎仅保留 google 和 bing，并能正确生成搜索 URL', () => {
  assert.deepEqual(Object.keys(SEARCH_ENGINES).sort(), ['bing', 'google']);
  assert.equal(SEARCH_ENGINES.google.name, 'Google');
  assert.equal(SEARCH_ENGINES.bing.name, '必应');
  assert.equal(SEARCH_ENGINES.google.url('hello world'), 'https://www.google.com/search?q=hello%20world');
  assert.equal(SEARCH_ENGINES.bing.url('中文 测试'), 'https://www.bing.com/search?q=%E4%B8%AD%E6%96%87%20%E6%B5%8B%E8%AF%95');
});

test('migrateData 仅接受 google 和 bing 为合法搜索引擎', () => {
  const baseData = {
    version: 2,
    spaces: [{ id: 's1', name: 'Space 1', icon: 'work' }],
    folders: [],
    groups: [],
    bookmarks: [],
  };

  const withGoogle = migrateData({ ...baseData, preferences: { searchEngine: 'google' } });
  assert.equal(withGoogle.preferences.searchEngine, 'google');

  const withBing = migrateData({ ...baseData, preferences: { searchEngine: 'bing' } });
  assert.equal(withBing.preferences.searchEngine, 'bing');

  const withBaidu = migrateData({ ...baseData, preferences: { searchEngine: 'baidu' } });
  assert.equal(withBaidu.preferences.searchEngine, undefined);

  const withGithub = migrateData({ ...baseData, preferences: { searchEngine: 'github' } });
  assert.equal(withGithub.preferences.searchEngine, undefined);
});

test('resolveDirectUrl: 完整 http/https 协议 URL 保留原协议', () => {
  assert.equal(resolveDirectUrl('https://github.com'), 'https://github.com/');
  assert.equal(resolveDirectUrl('http://192.168.1.100:8080'), 'http://192.168.1.100:8080/');
  assert.equal(resolveDirectUrl('https://[::1]:8443'), 'https://[::1]:8443/');
  assert.equal(resolveDirectUrl('https://example.com/path?query=1#frag'), 'https://example.com/path?query=1#frag');
  assert.equal(resolveDirectUrl('   https://github.com   '), 'https://github.com/', '自动去除首尾空格');
});

test('resolveDirectUrl: 无协议的普通公网域名默认补 https://', () => {
  assert.equal(resolveDirectUrl('github.com'), 'https://github.com/');
  assert.equal(resolveDirectUrl('github.com/login'), 'https://github.com/login');
  assert.equal(resolveDirectUrl('sub.domain.co.uk/test?a=1'), 'https://sub.domain.co.uk/test?a=1');
});

test('resolveDirectUrl: IPv4 地址默认补 http://', () => {
  assert.equal(resolveDirectUrl('192.168.1.100:8080'), 'http://192.168.1.100:8080/');
  assert.equal(resolveDirectUrl('127.0.0.1'), 'http://127.0.0.1/');
  assert.equal(resolveDirectUrl('10.0.0.1/dashboard'), 'http://10.0.0.1/dashboard');
  assert.equal(resolveDirectUrl('999.999.999.999'), null, '非法 IPv4');
});

test('resolveDirectUrl: localhost 与 .local 局域网域名默认补 http://', () => {
  assert.equal(resolveDirectUrl('localhost:3000'), 'http://localhost:3000/');
  assert.equal(resolveDirectUrl('localhost'), 'http://localhost/');
  assert.equal(resolveDirectUrl('localhost/app'), 'http://localhost/app');
  assert.equal(resolveDirectUrl('nas.local'), 'http://nas.local/');
  assert.equal(resolveDirectUrl('printer.local:9100/status'), 'http://printer.local:9100/status');
});

test('resolveDirectUrl: IPv6 地址（带方括号及端口）', () => {
  assert.equal(resolveDirectUrl('https://[::1]:8443'), 'https://[::1]:8443/');
  assert.equal(resolveDirectUrl('[::1]:8443'), 'http://[::1]:8443/');
  assert.equal(resolveDirectUrl('[2001:db8::1]'), 'http://[2001:db8::1]/');
  assert.equal(resolveDirectUrl('[invalid-ipv6]'), null);
});

test('resolveDirectUrl: 排除普通单词与关键词搜索', () => {
  assert.equal(resolveDirectUrl('Docker'), null, '单个单词 Docker');
  assert.equal(resolveDirectUrl('docker'), null);
  assert.equal(resolveDirectUrl('github'), null, '单个单词 github');
  assert.equal(resolveDirectUrl('Docker 教程'), null, '带空格的搜索短语');
  assert.equal(resolveDirectUrl('hello world'), null);
});

test('resolveDirectUrl: 排除包含空格或非法端口的输入', () => {
  assert.equal(resolveDirectUrl('github. com'), null, '域名中间带空格');
  assert.equal(resolveDirectUrl('http:// example.com'), null);
  assert.equal(resolveDirectUrl('example.com:999999'), null, '端口超出范围');
  assert.equal(resolveDirectUrl('example.com:0'), null, '端口为 0');
  assert.equal(resolveDirectUrl('example.com:-80'), null, '端口为负数');
});

test('resolveDirectUrl: 拒绝非 http/https 的不安全协议', () => {
  assert.equal(resolveDirectUrl('javascript:alert(1)'), null);
  assert.equal(resolveDirectUrl('data:text/html,<h1>hi</h1>'), null);
  assert.equal(resolveDirectUrl('file:///etc/passwd'), null);
  assert.equal(resolveDirectUrl('chrome://settings'), null);
  assert.equal(resolveDirectUrl('chrome-extension://xyz/options.html'), null);
  assert.equal(resolveDirectUrl('ftp://ftp.example.com'), null);
});

test('resolveEnterAction: 优先级 1 - 用户明确选中搜索结果时执行该项', () => {
  const bookmark = mockBookmarks[0];
  const res = resolveEnterAction({
    query: 'github.com',
    hasExplicitSelection: true,
    selectedItem: { kind: 'bookmark', bookmark },
    altKey: false,
    isComposing: false,
    currentEngine: 'google',
  });
  assert.deepEqual(res, { action: 'open-bookmark', bookmark });

  const resDirect = resolveEnterAction({
    query: 'github.com',
    hasExplicitSelection: true,
    selectedItem: { kind: 'direct-url', url: 'https://github.com/' },
    altKey: false,
    isComposing: false,
    currentEngine: 'google',
  });
  assert.deepEqual(resDirect, { action: 'navigate-url', url: 'https://github.com/' });

  const resEngine = resolveEnterAction({
    query: 'github.com',
    hasExplicitSelection: true,
    selectedItem: { kind: 'engine', engineId: 'bing' },
    altKey: false,
    isComposing: false,
    currentEngine: 'google',
  });
  assert.deepEqual(resEngine, { action: 'search-engine', engine: 'bing', query: 'github.com' });
});

test('resolveEnterAction: 优先级 2 - 有书签结果但未手动选中，输入为 URL 时直接在当前页导航', () => {
  const res = resolveEnterAction({
    query: 'github.com',
    hasExplicitSelection: false,
    selectedItem: undefined,
    altKey: false,
    isComposing: false,
    currentEngine: 'google',
  });
  assert.deepEqual(res, { action: 'navigate-url', url: 'https://github.com/' });

  const resLocal = resolveEnterAction({
    query: '192.168.1.100:8080',
    hasExplicitSelection: false,
    selectedItem: undefined,
    altKey: false,
    isComposing: false,
    currentEngine: 'bing',
  });
  assert.deepEqual(resLocal, { action: 'navigate-url', url: 'http://192.168.1.100:8080/' });
});

test('resolveEnterAction: 优先级 3 - 无明确选中且非 URL 时，使用默认搜索引擎', () => {
  const res1 = resolveEnterAction({
    query: 'Docker 教程',
    hasExplicitSelection: false,
    selectedItem: undefined,
    altKey: false,
    isComposing: false,
    currentEngine: 'google',
  });
  assert.deepEqual(res1, { action: 'search-engine', engine: 'google', query: 'Docker 教程' });

  const res2 = resolveEnterAction({
    query: 'Docker',
    hasExplicitSelection: false,
    selectedItem: undefined,
    altKey: false,
    isComposing: false,
    currentEngine: 'bing',
  });
  assert.deepEqual(res2, { action: 'search-engine', engine: 'bing', query: 'Docker' });
});

test('resolveEnterAction: 优先级 4 - Alt+Enter 始终使用默认搜索引擎搜索原始输入', () => {
  const resUrl = resolveEnterAction({
    query: 'github.com',
    hasExplicitSelection: false,
    selectedItem: undefined,
    altKey: true,
    isComposing: false,
    currentEngine: 'google',
  });
  assert.deepEqual(resUrl, { action: 'search-engine', engine: 'google', query: 'github.com' });

  const resSelected = resolveEnterAction({
    query: 'https://github.com',
    hasExplicitSelection: true,
    selectedItem: { kind: 'bookmark', bookmark: mockBookmarks[0] },
    altKey: true,
    isComposing: false,
    currentEngine: 'bing',
  });
  assert.deepEqual(resSelected, { action: 'search-engine', engine: 'bing', query: 'https://github.com' });
});

test('resolveEnterAction: 优先级 5 - 中文输入法正在组合输入时，不执行导航 (noop)', () => {
  const res = resolveEnterAction({
    query: 'zhongwen',
    hasExplicitSelection: false,
    selectedItem: undefined,
    altKey: false,
    isComposing: true,
    currentEngine: 'google',
  });
  assert.deepEqual(res, { action: 'noop' });
});


