import test from 'node:test';
import assert from 'node:assert/strict';
import { searchBookmarks, getBookmarkMatchPriority } from '../.test-build/search.js';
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

