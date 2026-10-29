import test from 'node:test';
import assert from 'node:assert/strict';
import { cmiiBookmarks } from '../.test-build/data.js';
import { searchBookmarks } from '../.test-build/search.js';
import {
  bookmarkSearchKey,
  compactPinyinText,
  getPinyinMatchPriority,
} from '../.test-build/pinyinIndex.js';
import { buildBookmarkPinyinIndex, indexBookmarkName, loadPinyinModule } from '../.test-build/pinyinGenerator.js';
await loadPinyinModule();
import { migrateData } from '../.test-build/model.js';
import { extractSyncPayload, smartMerge } from '../.test-build/webdav.js';

function bookmark(id, name, options = {}) {
  return {
    id,
    spaceId: options.spaceId ?? 'space-a',
    folderId: options.folderId ?? 'folder-a',
    name,
    icon: 'auto',
    color: 'blue',
    externalUrl: options.externalUrl ?? 'https://unit.test/landing',
    ...(options.tagId !== undefined ? { tagId: options.tagId } : {}),
    order: options.order ?? 0,
    ...(options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
  };
}

function searchOptions(query, overrides = {}) {
  return {
    query,
    scope: 'space',
    spaceId: 'space-a',
    folderId: 'folder-a',
    ...overrides,
  };
}

function ids(results) {
  return results.map(item => item.id);
}

function makeNavData(bookmarks, updatedAt = 100) {
  return migrateData({
    version: 2,
    spaces: [
      { id: 'space-a', name: 'Space A', icon: 'work' },
      { id: 'space-b', name: 'Space B', icon: 'work' },
    ],
    folders: [
      { id: 'folder-a', spaceId: 'space-a', name: 'Folder A' },
      { id: 'folder-b', spaceId: 'space-a', name: 'Folder B' },
      { id: 'folder-c', spaceId: 'space-b', name: 'Folder C' },
    ],
    groups: [],
    bookmarks,
    tags: [],
    preferences: {
      spaceId: 'space-a',
      selectedFolders: { 'space-a': 'folder-a', 'space-b': 'folder-c' },
      folderViews: {},
      network: 'external',
      updatedAt,
    },
  });
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

test('S14: 常见中文、全拼、首字母、连续中间与末尾截断都能匹配', () => {
  const item = bookmark('cq-forestry', '重庆林业');
  const index = buildBookmarkPinyinIndex([item]);
  const entry = index.get(bookmarkSearchKey(item));

  assert.ok(entry);
  assert.equal(entry.fullPinyin, 'chongqinglinye');
  assert.equal(entry.initials, 'cqly');
  assert.equal(getPinyinMatchPriority(entry, 'chongqinglinye'), 4);
  assert.equal(getPinyinMatchPriority(entry, 'chongqing'), 5);
  assert.equal(getPinyinMatchPriority(entry, 'qinglin'), 6);
  assert.equal(getPinyinMatchPriority(entry, 'cqly'), 7);
  assert.equal(getPinyinMatchPriority(entry, 'cq'), 8);
  assert.equal(getPinyinMatchPriority(entry, 'ly'), 9);

  for (const query of ['重庆', 'chongqing', 'cqly', 'qinglin', 'linye', 'ly']) {
    assert.deepEqual(
      ids(searchBookmarks([item], searchOptions(query, { index }))),
      ['cq-forestry'],
      'query should match: ' + query,
    );
  }
});

test('S14: 四个真实导航名称使用 pinyin-pro 标准读音直接索引', () => {
  const expected = [
    ['cmii-bm-xinganmeng', '兴安盟', 'xinganmeng', 'xam'],
    ['cmii-bm-cq-forestry', '重庆林业', 'chongqinglinye', 'cqly'],
    ['cmii-bm-cc-ga', '长春ga', 'changchunga', 'ccga'],
    ['cmii-bm-aks-k8s', '新疆阿克苏 - Kubernetes Dashboard', 'xinjiangakesukubernetesdashboard', 'xjakskubernetesdashboard'],
  ];

  for (const [id, name, fullPinyin, initials] of expected) {
    const source = cmiiBookmarks.find(item => item.id === id);
    assert.equal(source?.name, name);
    const indexed = indexBookmarkName(source.name);
    assert.equal(indexed.fullPinyin, fullPinyin, name);
    assert.equal(indexed.initials, initials, name);
  }
});

test('S14: 混合空格、连字符、英文和数字在查询与索引中保持连续', () => {
  const item = bookmark('mixed-name', '新疆阿克苏 - K8s 3');
  const indexed = indexBookmarkName(item.name);

  assert.equal(indexed.fullPinyin, 'xinjiangakesuk8s3');
  assert.equal(indexed.initials, 'xjaksk8s3');
  assert.equal(compactPinyinText('  XJ-AKS K8S-3  '), 'xjaksk8s3');

  const index = buildBookmarkPinyinIndex([item]);
  assert.deepEqual(ids(searchBookmarks([item], searchOptions('xinjiang-akesu k8s 3', { index }))), ['mixed-name']);
  assert.deepEqual(ids(searchBookmarks([item], searchOptions('XJ-AKS K8S-3', { index }))), ['mixed-name']);
});

test('S14: 拼音中间命中必须从音节边界开始，避免跨音节误命中', () => {
  const items = [
    bookmark('xian-jian', '西安建委'),
    bookmark('xian-xiangmu', '西安项目'),
    bookmark('zhejiang-keqiao', '浙江柯桥'),
  ];
  const index = buildBookmarkPinyinIndex(items);

  assert.equal(getPinyinMatchPriority(index.get(bookmarkSearchKey(items[0])), 'ianjian'), undefined);
  assert.equal(getPinyinMatchPriority(index.get(bookmarkSearchKey(items[1])), 'iangmu'), undefined);
  assert.equal(getPinyinMatchPriority(index.get(bookmarkSearchKey(items[2])), 'zjxm'), undefined);

  for (const query of ['ianjian', 'iangmu', 'zjxm']) {
    assert.deepEqual(ids(searchBookmarks(items, searchOptions(query, { index }))), []);
  }
});

test('S14: 原文字面相关性优先，拼音同级稳定排序，URL 与标签仍在后且不重复', () => {
  const items = [
    bookmark('url-match', '监控入口', { externalUrl: 'https://example.test/qing' }),
    bookmark('pinyin-second', '重庆地图'),
    bookmark('prefix-match', 'qing gateway'),
    bookmark('tag-match', '标签入口', { tagId: 'tag-qing' }),
    bookmark('contains-second', 'local qing panel'),
    bookmark('exact-match', 'qing'),
    bookmark('pinyin-first', '重庆林业'),
    bookmark('contains-first', 'pre qing post'),
  ];
  const tags = [{ id: 'tag-qing', spaceId: 'space-a', name: 'qing', color: 'blue' }];
  const index = buildBookmarkPinyinIndex(items);
  const results = searchBookmarks(items, { ...searchOptions('qing'), tags, index });

  assert.deepEqual(ids(results), [
    'exact-match',
    'prefix-match',
    'contains-second',
    'contains-first',
    'pinyin-second',
    'pinyin-first',
    'url-match',
    'tag-match',
  ]);
  assert.equal(new Set(ids(results)).size, results.length);
});

test('S14: 标签查询继续限定于书签所属 Space', () => {
  const items = [
    bookmark('tag-a', '平台 A', { spaceId: 'space-a', folderId: 'folder-a', tagId: 'tag-a' }),
    bookmark('cross-space-tag', '平台 B 错误引用', { spaceId: 'space-b', folderId: 'folder-c', tagId: 'tag-a' }),
    bookmark('tag-b', '平台 B', { spaceId: 'space-b', folderId: 'folder-c', tagId: 'tag-b' }),
  ];
  const tags = [
    { id: 'tag-a', spaceId: 'space-a', name: 'alpha', color: 'blue' },
    { id: 'tag-b', spaceId: 'space-b', name: 'beta', color: 'green' },
  ];
  const index = buildBookmarkPinyinIndex(items);

  assert.deepEqual(ids(searchBookmarks(items, {
    ...searchOptions('alpha', { spaceId: 'space-a', folderId: 'folder-a' }),
    tags,
    index,
  })), ['tag-a']);
  assert.deepEqual(ids(searchBookmarks(items, {
    ...searchOptions('alpha', { spaceId: 'space-b', folderId: 'folder-c' }),
    tags,
    index,
  })), []);
  assert.deepEqual(ids(searchBookmarks(items, {
    ...searchOptions('beta', { spaceId: 'space-b', folderId: 'folder-c' }),
    tags,
    index,
  })), ['tag-b']);
});

test('S14: 新增、改名、删除与移动会正确更新索引，未改名条目可复用', () => {
  const first = bookmark('same-id', '重庆林业');
  const stable = bookmark('stable-id', '珠海平台');
  const emptyIndex = buildBookmarkPinyinIndex([]);
  const firstIndex = buildBookmarkPinyinIndex([first, stable], emptyIndex);
  const firstEntry = firstIndex.get(bookmarkSearchKey(first));
  const stableEntry = firstIndex.get(bookmarkSearchKey(stable));

  assert.ok(firstEntry);
  assert.ok(stableEntry);
  assert.equal(emptyIndex.size, 0);
  assert.deepEqual(ids(searchBookmarks([first, stable], searchOptions('cqly', { index: firstIndex }))), ['same-id']);

  const moved = { ...first, folderId: 'folder-b' };
  const movedIndex = buildBookmarkPinyinIndex([moved, stable], firstIndex);
  assert.strictEqual(movedIndex.get(bookmarkSearchKey(moved)), firstEntry);
  assert.deepEqual(ids(searchBookmarks([moved, stable], searchOptions('cqly', {
    scope: 'folder',
    folderId: 'folder-a',
    index: movedIndex,
  }))), []);
  assert.deepEqual(ids(searchBookmarks([moved, stable], searchOptions('cqly', {
    scope: 'folder',
    folderId: 'folder-b',
    index: movedIndex,
  }))), ['same-id']);

  const renamed = { ...moved, name: '兴安盟' };
  const renamedIndex = buildBookmarkPinyinIndex([renamed, stable], movedIndex);
  assert.notStrictEqual(renamedIndex.get(bookmarkSearchKey(renamed)), firstEntry);
  assert.strictEqual(renamedIndex.get(bookmarkSearchKey(stable)), stableEntry);
  assert.deepEqual(ids(searchBookmarks([renamed, stable], searchOptions('cqly', { index: renamedIndex }))), []);
  assert.deepEqual(ids(searchBookmarks([renamed, stable], searchOptions('xam', { index: renamedIndex }))), ['same-id']);

  const deletedIndex = buildBookmarkPinyinIndex([stable], renamedIndex);
  assert.equal(deletedIndex.has(bookmarkSearchKey(renamed)), false);
  assert.deepEqual(ids(searchBookmarks([stable], searchOptions('xam', { index: deletedIndex }))), []);
});

test('S14: 相同 ID 在不同 Space 有独立索引与搜索范围', () => {
  const inA = bookmark('shared-id', '重庆林业', { spaceId: 'space-a', folderId: 'folder-a' });
  const inB = bookmark('shared-id', '兴安盟', { spaceId: 'space-b', folderId: 'folder-c' });
  const items = [inA, inB];
  const index = buildBookmarkPinyinIndex(items);

  assert.equal(index.size, 2);
  assert.notEqual(bookmarkSearchKey(inA), bookmarkSearchKey(inB));
  assert.deepEqual(ids(searchBookmarks(items, searchOptions('cqly', { spaceId: 'space-a', index }))), ['shared-id']);
  assert.deepEqual(ids(searchBookmarks(items, searchOptions('xam', { spaceId: 'space-b', folderId: 'folder-c', index }))), ['shared-id']);
  assert.deepEqual(ids(searchBookmarks(items, searchOptions('cqly', { spaceId: 'space-b', folderId: 'folder-c', index }))), []);
});

test('S14: 远端 smartMerge 改名后用 previousMap 重建索引并淘汰旧拼音', () => {
  const original = bookmark('remote-rename', '重庆林业', { updatedAt: 100 });
  const local = makeNavData([original], 100);
  const previousIndex = buildBookmarkPinyinIndex(local.bookmarks);

  const remoteBookmark = { ...original, name: '兴安盟', updatedAt: 200 };
  const remote = makeNavData([remoteBookmark], 200);
  const merged = smartMerge(local, extractSyncPayload(remote, 200));
  const renamed = merged.bookmarks.find(item => item.id === original.id);

  assert.equal(renamed?.name, '兴安盟');
  const rebuiltIndex = buildBookmarkPinyinIndex(merged.bookmarks, previousIndex);
  assert.notStrictEqual(rebuiltIndex.get(bookmarkSearchKey(renamed)), previousIndex.get(bookmarkSearchKey(original)));
  assert.deepEqual(ids(searchBookmarks(merged.bookmarks, {
    ...searchOptions('cqly', { spaceId: 'space-a', folderId: 'folder-a' }),
    tags: merged.tags,
    index: rebuiltIndex,
  })), []);
  assert.deepEqual(ids(searchBookmarks(merged.bookmarks, {
    ...searchOptions('xam', { spaceId: 'space-a', folderId: 'folder-a' }),
    tags: merged.tags,
    index: rebuiltIndex,
  })), [original.id]);
});

test('S14: 搜索索引保持运行时专用，不进入 WebDAV 数据或序列化内容', () => {
  const item = bookmark('ephemeral-index', '重庆林业', { updatedAt: 100 });
  const data = makeNavData([item], 100);
  const index = buildBookmarkPinyinIndex(data.bookmarks);
  const payload = extractSyncPayload(data, 200);
  const serializedPayload = JSON.stringify(payload);

  assert.equal(index.has(bookmarkSearchKey(item)), true);
  assert.equal(Object.hasOwn(data, 'index'), false);
  assert.equal(Object.hasOwn(payload, 'index'), false);
  assert.doesNotMatch(serializedPayload, /fullPinyin|initials|syllableOffsets/);
  assert.doesNotMatch(serializedPayload, /chongqinglinye/);
});

test('S14: 索引构建与查询不修改输入书签、标签或 previousMap', () => {
  const items = deepFreeze([
    bookmark('frozen-cq', '重庆林业'),
    bookmark('frozen-aks', '新疆阿克苏 - K8s 3'),
  ]);
  const tags = deepFreeze([{ id: 'tag-frozen', spaceId: 'space-a', name: 'k8s', color: 'blue' }]);
  const snapshot = JSON.stringify({ items, tags });
  const previous = buildBookmarkPinyinIndex(items);
  const previousEntries = Array.from(previous.entries());
  const rebuilt = buildBookmarkPinyinIndex(items, previous);

  assert.deepEqual(ids(searchBookmarks(items, {
    ...searchOptions('cqly'),
    tags,
    index: rebuilt,
  })), ['frozen-cq']);
  assert.equal(JSON.stringify({ items, tags }), snapshot);
  assert.deepEqual(Array.from(previous.entries()), previousEntries);
  assert.strictEqual(rebuilt.get(bookmarkSearchKey(items[0])), previous.get(bookmarkSearchKey(items[0])));
});
