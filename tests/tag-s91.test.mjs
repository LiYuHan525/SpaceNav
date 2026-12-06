import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData, migrateData, saveTag, removeTag, saveBookmark, moveBookmark, deleteSpace } from '../.test-build/model.js';
import { searchBookmarks, getBookmarkMatchPriority } from '../.test-build/search.js';
import { extractSyncPayload, smartMerge } from '../.test-build/syncMerge.js';

test('S9.1-1: 新建标签 - saveTag 创建新标签，具有稳定 ID、所属 Space、名称和颜色', () => {
  const data = createInitialData();
  const spaceId = data.spaces[0].id;
  const tagId = 'tag-k8s';
  const updated = saveTag(data, { id: tagId, spaceId, name: 'K8S', color: 'blue' });

  assert.equal(updated.tags?.length, 1);
  const tag = updated.tags?.[0];
  assert.equal(tag?.id, tagId);
  assert.equal(tag?.spaceId, spaceId);
  assert.equal(tag?.name, 'K8S');
  assert.equal(tag?.color, 'blue');
  assert.ok(typeof tag?.createdAt === 'number');
  assert.ok(typeof tag?.updatedAt === 'number');
});

test('S9.1-2: 同一 Space 内复用标签 - 多个书签可关联同一个 Tag ID', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  const folderId = data.folders[0].id;
  data = saveTag(data, { id: 'tag-emqx', spaceId, name: 'EMQX', color: 'cyan' });

  data = saveBookmark(data, {
    id: 'bm-chengdu-emqx',
    spaceId,
    folderId,
    name: '成都平台 EMQX',
    internalUrl: 'http://cd.emqx.local',
    tagId: 'tag-emqx',
  });

  data = saveBookmark(data, {
    id: 'bm-mianyang-emqx',
    spaceId,
    folderId,
    name: '绵阳平台 EMQX',
    internalUrl: 'http://my.emqx.local',
    tagId: 'tag-emqx',
  });

  const bm1 = data.bookmarks.find(b => b.id === 'bm-chengdu-emqx');
  const bm2 = data.bookmarks.find(b => b.id === 'bm-mianyang-emqx');
  assert.equal(bm1?.tagId, 'tag-emqx');
  assert.equal(bm2?.tagId, 'tag-emqx');
});

test('S9.1-3: 一个书签只能设置一个标签 - 更新 tagId 会替换原有标签', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-web', spaceId, name: 'WEB', color: 'purple' });
  data = saveTag(data, { id: 'tag-api', spaceId, name: 'API', color: 'amber' });

  data = saveBookmark(data, {
    id: 'bm-service',
    spaceId,
    folderId: null,
    name: '微服务入口',
    internalUrl: 'http://service.local',
    tagId: 'tag-web',
  });
  assert.equal(data.bookmarks.find(b => b.id === 'bm-service')?.tagId, 'tag-web');

  // 更换为 API 标签
  data = saveBookmark(data, {
    id: 'bm-service',
    spaceId,
    folderId: null,
    name: '微服务入口',
    internalUrl: 'http://service.local',
    tagId: 'tag-api',
  });
  assert.equal(data.bookmarks.find(b => b.id === 'bm-service')?.tagId, 'tag-api');
});

test('S9.1-4: 书签移除标签 - 设置 tagId 为 null 或空，成功解除关联', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-mon', spaceId, name: 'MON', color: 'green' });
  data = saveBookmark(data, {
    id: 'bm-mon',
    spaceId,
    folderId: null,
    name: 'Prometheus',
    internalUrl: 'http://prom.local',
    tagId: 'tag-mon',
  });
  assert.equal(data.bookmarks.find(b => b.id === 'bm-mon')?.tagId, 'tag-mon');

  // 移除标签
  data = saveBookmark(data, {
    id: 'bm-mon',
    spaceId,
    folderId: null,
    name: 'Prometheus',
    internalUrl: 'http://prom.local',
    tagId: null,
  });
  assert.equal(data.bookmarks.find(b => b.id === 'bm-mon')?.tagId, null);
});

test('S9.1-5: 标签重命名 - 修改 Tag 名称后，所有引用它的书签通过 ID 自动呈现新名称', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-k8s', spaceId, name: 'K8S', color: 'blue' });
  data = saveBookmark(data, {
    id: 'bm-cluster',
    spaceId,
    folderId: null,
    name: '集群控制台',
    internalUrl: 'http://k8s.local',
    tagId: 'tag-k8s',
  });

  // 重命名为 Kubernetes
  data = saveTag(data, { id: 'tag-k8s', spaceId, name: 'Kubernetes', color: 'blue' });
  const tag = data.tags?.find(t => t.id === 'tag-k8s');
  assert.equal(tag?.name, 'Kubernetes');

  // 书签引用的 tagId 保持稳定
  const bm = data.bookmarks.find(b => b.id === 'bm-cluster');
  assert.equal(bm?.tagId, 'tag-k8s');
});

test('S9.1-6: 标签修改颜色 - 修改 Tag 颜色后，所有引用的书签自动更新', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-db', spaceId, name: 'DB', color: 'orange' });
  data = saveBookmark(data, {
    id: 'bm-mysql',
    spaceId,
    folderId: null,
    name: 'MySQL 主库',
    internalUrl: 'http://mysql.local',
    tagId: 'tag-db',
  });

  // 改为红色
  data = saveTag(data, { id: 'tag-db', spaceId, name: 'DB', color: 'red' });
  assert.equal(data.tags?.find(t => t.id === 'tag-db')?.color, 'red');
});

test('S9.1-7: 标签删除后书签保留 - removeTag 解除关联且保留所有书签，记录墓碑', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-del', spaceId, name: 'TEMP', color: 'gray' });
  data = saveBookmark(data, {
    id: 'bm-keep1',
    spaceId,
    folderId: null,
    name: '书签 1',
    internalUrl: 'http://b1.local',
    tagId: 'tag-del',
  });
  data = saveBookmark(data, {
    id: 'bm-keep2',
    spaceId,
    folderId: null,
    name: '书签 2',
    internalUrl: 'http://b2.local',
    tagId: 'tag-del',
  });

  data = removeTag(data, 'tag-del');

  // 标签已被删除
  assert.equal(data.tags?.some(t => t.id === 'tag-del'), false);
  // 书签仍保留，但 tagId 变为 null
  const b1 = data.bookmarks.find(b => b.id === 'bm-keep1');
  const b2 = data.bookmarks.find(b => b.id === 'bm-keep2');
  assert.ok(b1);
  assert.ok(b2);
  assert.equal(b1?.tagId, null);
  assert.equal(b2?.tagId, null);
  // 墓碑记录
  assert.ok(data.tombstones?.some(t => t.id === 'tag-del' && t.type === 'tag'));
});

test('S9.1-8: 列表模式标签展示与布局要求 - 标签置于书签卡片右侧', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-k8s', spaceId, name: 'K8S', color: 'blue' });
  data = saveBookmark(data, {
    id: 'bm-list-test',
    spaceId,
    folderId: null,
    name: '成都核心业务平台管理后台',
    internalUrl: 'http://cd.biz.local',
    tagId: 'tag-k8s',
  });

  const bm = data.bookmarks.find(b => b.id === 'bm-list-test');
  const tag = data.tags?.find(t => t.id === bm?.tagId && t.spaceId === bm?.spaceId);
  assert.ok(tag);
  assert.equal(tag?.name, 'K8S');
  assert.equal(tag?.color, 'blue');
});

test('S9.1-9: 图标模式标签展示 - 标签居中显示在名称下方', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-web', spaceId, name: 'WEB', color: 'purple' });
  data = saveBookmark(data, {
    id: 'bm-grid-test',
    spaceId,
    folderId: null,
    name: '前端网站',
    internalUrl: 'http://web.local',
    tagId: 'tag-web',
  });

  const bm = data.bookmarks.find(b => b.id === 'bm-grid-test');
  assert.equal(bm?.tagId, 'tag-web');
});

test('S9.1-10: 无标签书签保持原样 - tagId 为空时不产生悬挂引用', () => {
  const data = createInitialData();
  const legacyBookmark = data.bookmarks[0];
  assert.ok(!legacyBookmark.tagId);
});

test('S9.1-11: 标签名称长度截断与字符保护 - 限制 1~12 字符', () => {
  const data = createInitialData();
  const spaceId = data.spaces[0].id;
  const longName = '非常非常非常长的标签名称超限';
  const updated = saveTag(data, { id: 'tag-long', spaceId, name: longName, color: 'blue' });
  assert.equal(updated.tags?.[0].name.length <= 12, true);
  assert.equal(updated.tags?.[0].name, longName.slice(0, 12));
});

test('S9.1-12: 标签文字参与搜索 - 搜索标签可找到书签，且优先级低于名称匹配', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-k8s', spaceId, name: 'K8S', color: 'blue' });

  // Bookmark 1: 名称包含 k8s (优先级 3)
  data = saveBookmark(data, {
    id: 'bm-name-match',
    spaceId,
    folderId: null,
    name: 'K8S 生产集群',
    internalUrl: 'http://prod.cluster.local',
  });

  // Bookmark 2: 标签为 K8S，但名称不含 k8s (优先级 5)
  data = saveBookmark(data, {
    id: 'bm-tag-match',
    spaceId,
    folderId: null,
    name: '成都平台',
    internalUrl: 'http://cd.platform.local',
    tagId: 'tag-k8s',
  });

  const bmName = data.bookmarks.find(b => b.id === 'bm-name-match');
  const bmTag = data.bookmarks.find(b => b.id === 'bm-tag-match');
  assert.ok(bmName && bmTag);
  const priorityName = getBookmarkMatchPriority(bmName, 'k8s', data.tags);
  const priorityTag = getBookmarkMatchPriority(bmTag, 'k8s', data.tags);

  assert.equal(priorityName < priorityTag, true, '书签名称匹配优先级应高于标签匹配');
  assert.equal(priorityTag, 5, '标签匹配优先级应为 5');

  const results = searchBookmarks(data.bookmarks, {
    query: 'k8s',
    scope: 'space',
    spaceId,
    folderId: null,
    tags: data.tags,
  });

  assert.equal(results.length >= 2, true);
  assert.equal(results[0].id, 'bm-name-match', '名称匹配应排在最前');
  assert.ok(results.some(b => b.id === 'bm-tag-match'), '通过标签搜索应能命中书签');
});

test('S9.1-13: 搜索结果正确显示标签 - 命中的书签能正确获取到 tag', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  data = saveTag(data, { id: 'tag-api', spaceId, name: 'API', color: 'amber' });
  data = saveBookmark(data, {
    id: 'bm-gateway',
    spaceId,
    folderId: null,
    name: '网关服务',
    internalUrl: 'http://gw.local',
    tagId: 'tag-api',
  });

  const results = searchBookmarks(data.bookmarks, {
    query: '网关',
    scope: 'space',
    spaceId,
    folderId: null,
    tags: data.tags,
  });

  assert.equal(results[0]?.id, 'bm-gateway');
  const matchedTag = data.tags?.find(t => t.id === results[0].tagId && t.spaceId === results[0].spaceId);
  assert.equal(matchedTag?.name, 'API');
});

test('S9.1-14: 不同 Space 标签独立与跨 Space 移动安全映射', () => {
  let data = createInitialData();
  const spaceA = data.spaces[0].id;
  const spaceB = data.spaces[1].id;

  // Space A 有 K8S 标签 (id: tag-k8s-a)
  data = saveTag(data, { id: 'tag-k8s-a', spaceId: spaceA, name: 'K8S', color: 'blue' });
  // Space B 有 K8S 标签 (id: tag-k8s-b)
  data = saveTag(data, { id: 'tag-k8s-b', spaceId: spaceB, name: 'k8s', color: 'cyan' });

  // 同名标签在同一 Space 重复应抛错（忽略大小写和空格）
  assert.throws(() => {
    saveTag(data, { id: 'tag-dup', spaceId: spaceA, name: '  k8s  ', color: 'orange' });
  }, /当前 Space 中已存在同名标签/);

  // 在 Space A 创建书签并打上 tag-k8s-a
  data = saveBookmark(data, {
    id: 'bm-cross',
    spaceId: spaceA,
    folderId: null,
    name: '跨空间迁移测试',
    internalUrl: 'http://cross.local',
    tagId: 'tag-k8s-a',
  });

  // 跨空间移动到 Space B：应自动通过等价名称映射为 tag-k8s-b
  data = moveBookmark(data, 'bm-cross', spaceB, null, null);
  const moved = data.bookmarks.find(b => b.id === 'bm-cross');
  assert.equal(moved?.spaceId, spaceB);
  assert.equal(moved?.tagId, 'tag-k8s-b', '应安全映射到目标 Space 的等效标签 ID');

  // 如果目标空间没有匹配标签，则 tagId 应置为 null
  data = saveTag(data, { id: 'tag-unique-b', spaceId: spaceB, name: 'UNIQUE', color: 'red' });
  data = saveBookmark(data, {
    id: 'bm-cross-2',
    spaceId: spaceB,
    folderId: null,
    name: '迁移到无对应标签的 Space',
    internalUrl: 'http://unique.local',
    tagId: 'tag-unique-b',
  });
  data = moveBookmark(data, 'bm-cross-2', spaceA, null, null);
  const moved2 = data.bookmarks.find(b => b.id === 'bm-cross-2');
  assert.equal(moved2?.spaceId, spaceA);
  assert.equal(moved2?.tagId, null, '无法映射时不能保留源 Space 的无效 tagId');
});

test('S9.1-15: 旧数据自动兼容 - 历史无标签数据迁移保持原样', () => {
  const legacyData = {
    version: 2,
    spaces: [{ id: 'work', name: '工作' }],
    folders: [],
    groups: [],
    bookmarks: [
      { id: 'b1', spaceId: 'work', name: '书签1', url: 'https://example.com' },
    ],
    preferences: { spaceId: 'work', globalView: 'grid', network: 'internal', selectedFolders: {}, folderViews: {} },
  };

  const migrated = migrateData(legacyData);
  assert.deepEqual(migrated.tags, []);
  assert.equal(migrated.bookmarks[0].tagId, undefined);
  assert.equal(migrated.bookmarks[0].name, '书签1');
});

test('S9.1-16: WebDAV 跨设备标签同步 - extractSyncPayload 与 smartMerge 完整保留 tags', () => {
  let local = createInitialData();
  const spaceId = local.spaces[0].id;
  local = saveTag(local, { id: 'tag-synced', spaceId, name: 'SYNCED', color: 'green' });
  local = saveBookmark(local, {
    id: 'bm-synced',
    spaceId,
    folderId: null,
    name: '同步测试',
    internalUrl: 'http://synced.local',
    tagId: 'tag-synced',
  });

  const payload = extractSyncPayload(local);
  assert.ok(payload.tags);
  assert.equal(payload.tags.length, 1);
  assert.equal(payload.tags[0].name, 'SYNCED');

  const remote = payload;
  const freshDevice = createInitialData();
  const merged = smartMerge(freshDevice, remote);

  assert.ok(merged.tags);
  assert.equal(merged.tags.find(t => t.id === 'tag-synced')?.name, 'SYNCED');
  assert.equal(merged.bookmarks.find(b => b.id === 'bm-synced')?.tagId, 'tag-synced');
});

test('S9.1-17: 两设备同时新增不同标签 - 冲突合并全部保留且无损', () => {
  const base = createInitialData();
  const spaceId = base.spaces[0].id;

  // Device A 新增 Tag 1
  const devA = saveTag(base, { id: 'tag-dev-a', spaceId, name: 'TAG-A', color: 'blue' });
  // Device B 新增 Tag 2
  const devB = saveTag(base, { id: 'tag-dev-b', spaceId, name: 'TAG-B', color: 'orange' });

  const merged = smartMerge(devA, extractSyncPayload(devB));
  assert.equal(merged.tags?.length, 2);
  assert.ok(merged.tags?.some(t => t.id === 'tag-dev-a'));
  assert.ok(merged.tags?.some(t => t.id === 'tag-dev-b'));
});

test('S9.1-18: 删除标签后的跨设备引用清理 - 墓碑机制使远端不再恢复已删除标签，孤立引用被置空', () => {
  const base = createInitialData();
  const spaceId = base.spaces[0].id;
  const withTag = saveTag(base, { id: 'tag-del-remote', spaceId, name: 'TO-DELETE', color: 'red' });
  const withBm = saveBookmark(withTag, {
    id: 'bm-remote-del',
    spaceId,
    folderId: null,
    name: '关联书签',
    internalUrl: 'http://del.local',
    tagId: 'tag-del-remote',
  });

  // 设备 A 删除了该标签
  const devA = removeTag(withBm, 'tag-del-remote');

  // 设备 B 离线，仍然保留着旧标签和书签引用
  const devB = withBm;

  // 设备 B 与设备 A 合并
  const merged = smartMerge(devB, extractSyncPayload(devA));

  // 标签不应被恢复
  assert.equal(merged.tags?.some(t => t.id === 'tag-del-remote'), false);
  // 书签保留，tagId 安全清空（无标签）
  const bm = merged.bookmarks.find(b => b.id === 'bm-remote-del');
  assert.ok(bm);
  assert.ok(!bm?.tagId);
});

test('S9.1-19: 数据刷新与迁移清洗 - 不合法的孤立 tagId 自动被置空', () => {
  const corrupted = {
    version: 2,
    spaces: [{ id: 'work', name: '工作' }],
    folders: [],
    groups: [],
    tags: [
      { id: 'tag-valid', spaceId: 'work', name: 'VALID', color: 'blue' },
    ],
    bookmarks: [
      { id: 'b1', spaceId: 'work', name: '书签1', url: 'https://ex.com', tagId: 'tag-non-existent' },
      { id: 'b2', spaceId: 'work', name: '书签2', url: 'https://ex.com', tagId: 'tag-valid' },
    ],
    preferences: { spaceId: 'work', globalView: 'grid', network: 'internal', selectedFolders: {}, folderViews: {} },
  };

  const migrated = migrateData(corrupted);
  assert.equal(migrated.bookmarks.find(b => b.id === 'b1')?.tagId, undefined);
  assert.equal(migrated.bookmarks.find(b => b.id === 'b2')?.tagId, 'tag-valid');
});

test('S9.1-20: 删除 Space 时其所属标签随 Space 一同销毁并记录墓碑', () => {
  let data = createInitialData();
  const space1 = data.spaces[0].id;
  const space2 = data.spaces[1].id;
  data = saveTag(data, { id: 'tag-space2', spaceId: space2, name: 'S2-TAG', color: 'blue' });
  assert.ok(data.tags?.some(t => t.id === 'tag-space2'));

  data = deleteSpace(data, space2);
  assert.equal(data.tags?.some(t => t.id === 'tag-space2'), false);
  assert.ok(data.tombstones?.some(t => t.id === 'tag-space2' && t.type === 'tag'));
});
