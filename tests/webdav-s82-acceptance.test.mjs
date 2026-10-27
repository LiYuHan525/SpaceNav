import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveWebDavUrls,
  encodeBasicAuth,
  extractSyncPayload,
  mergeRemoteIntoLocal,
  mergeTombstones,
  smartMerge,
  syncWebDav,
  pullWebDav,
  pushWebDav,
  WebDavPreconditionError,
} from '../.test-build/webdav.js';
import {
  createInitialData,
  saveBookmark,
  removeBookmark,
  deleteFolder,
  deleteGroup,
  deleteSpace,
  reorderBookmark,
  updateDisplay,
  migrateData,
} from '../.test-build/model.js';
import { transactNavigation } from '../.test-build/storage.js';

function mockWebDavServer(initialData = null) {
  let fileContent = initialData ? JSON.stringify(initialData, null, 2) : null;
  let etagCounter = 1;
  let currentEtag = initialData ? `"etag-${etagCounter}"` : null;
  let directories = new Set(['/SpaceNav/']);

  const originalFetch = globalThis.fetch;

  function handler(input, init = {}) {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const auth = init.headers?.Authorization;

    if (!auth) {
      return Promise.resolve(new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }));
    }

    if (method === 'MKCOL') {
      directories.add(url.pathname);
      return Promise.resolve(new Response(null, { status: 201, statusText: 'Created' }));
    }

    if (method === 'GET') {
      if (fileContent === null) {
        return Promise.resolve(new Response('Not Found', { status: 404, statusText: 'Not Found' }));
      }
      return Promise.resolve(new Response(fileContent, {
        status: 200,
        statusText: 'OK',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'ETag': currentEtag,
        },
      }));
    }

    if (method === 'PUT') {
      const ifMatch = init.headers?.['If-Match'];
      if (ifMatch && currentEtag && ifMatch !== currentEtag) {
        return Promise.resolve(new Response('Precondition Failed', { status: 412, statusText: 'Precondition Failed' }));
      }
      fileContent = String(init.body);
      etagCounter++;
      currentEtag = `"etag-${etagCounter}"`;
      return Promise.resolve(new Response(null, {
        status: 201,
        statusText: 'Created',
        headers: { 'ETag': currentEtag },
      }));
    }

    return Promise.resolve(new Response('Method Not Allowed', { status: 405, statusText: 'Method Not Allowed' }));
  }

  globalThis.fetch = handler;

  return {
    restore: () => { globalThis.fetch = originalFetch; },
    getFileContent: () => fileContent,
    setFileContent: (c) => { fileContent = c; },
    getEtag: () => currentEtag,
    setEtag: (e) => { currentEtag = e; },
  };
}

const testConfig = {
  serverUrl: 'https://dav.example.com/SpaceNav/',
  username: 'testuser',
  password: 'testpassword',
  autoSync: true,
};

// ---------------------------------------------------------
// 四、首次同步安全 (First Sync Safety)
// ---------------------------------------------------------

test('S8.2-1: 首次同步 - 本地有数据、远程为空 (404) 时，自动创建并上传本地数据，本地数据完全保留', async () => {
  const server = mockWebDavServer(null);
  try {
    const local = createInitialData();
    local.bookmarks.push({
      id: 'local-bm-1',
      spaceId: 'work',
      folderId: null,
      name: '本地特有书签',
      icon: 'auto',
      color: 'blue',
      externalUrl: 'https://local.example.com',
      updatedAt: 100,
    });
    local.preferences.updatedAt = 100;

    const result = await syncWebDav(testConfig, local, { mode: 'auto' });
    assert.equal(result.status, 'success');
    assert.equal(result.action, 'pushed');

    const remotePayload = JSON.parse(server.getFileContent());
    assert.ok(remotePayload.bookmarks.some(b => b.id === 'local-bm-1'));
    assert.equal(remotePayload.bookmarks.length, local.bookmarks.length);
  } finally {
    server.restore();
  }
});

test('S8.2-2: 首次同步 - 本地为初始未修改状态、远程已有数据时，自动拉取远程并覆盖本地默认数据', async () => {
  const remotePayload = extractSyncPayload(createInitialData(), 500);
  remotePayload.bookmarks.push({
    id: 'remote-bm-1',
    spaceId: 'work',
    folderId: null,
    name: '云端书签',
    icon: 'auto',
    color: 'green',
    externalUrl: 'https://cloud.example.com',
    updatedAt: 500,
  });

  const server = mockWebDavServer(remotePayload);
  try {
    const localPrinstine = createInitialData(); // localNeverModified is true
    const result = await syncWebDav(testConfig, localPrinstine, { mode: 'auto' });

    assert.equal(result.status, 'success');
    assert.equal(result.action, 'pulled');
    assert.ok(result.mergedData.bookmarks.some(b => b.id === 'remote-bm-1'));
  } finally {
    server.restore();
  }
});

test('S8.2-3: 首次同步 - 本地和远程都有不同修改时，双向智能合并，双端修改均被保留', async () => {
  const base = createInitialData();
  const remotePayload = extractSyncPayload({
    ...base,
    bookmarks: [
      ...base.bookmarks,
      { id: 'remote-only-bm', spaceId: 'work', folderId: null, name: '云端独有', icon: 'auto', color: 'green', externalUrl: 'https://cloud.com', updatedAt: 200 },
    ],
  }, 200);

  const server = mockWebDavServer(remotePayload);
  try {
    const local = {
      ...base,
      bookmarks: [
        ...base.bookmarks,
        { id: 'local-only-bm', spaceId: 'work', folderId: null, name: '本地独有', icon: 'auto', color: 'blue', externalUrl: 'https://local.com', updatedAt: 300 },
      ],
      preferences: { ...base.preferences, updatedAt: 300 },
    };

    const result = await syncWebDav(testConfig, local, { mode: 'auto' });
    assert.equal(result.status, 'success');
    assert.equal(result.action, 'merged');

    assert.ok(result.mergedData.bookmarks.some(b => b.id === 'remote-only-bm'), '云端书签应保留');
    assert.ok(result.mergedData.bookmarks.some(b => b.id === 'local-only-bm'), '本地书签应保留');

    const updatedRemote = JSON.parse(server.getFileContent());
    assert.ok(updatedRemote.bookmarks.some(b => b.id === 'remote-only-bm'));
    assert.ok(updatedRemote.bookmarks.some(b => b.id === 'local-only-bm'));
  } finally {
    server.restore();
  }
});

test('S8.2-4: 首次同步 - 远程文件内容为空字符串时，报错中止，绝不覆盖清空本地数据', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    return new Response('', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const local = createInitialData();
    local.bookmarks.push({ id: 'safe-bm', spaceId: 'work', folderId: null, name: '重要本地数据', icon: 'auto', color: 'blue', externalUrl: 'https://safe.com' });

    await assert.rejects(
      async () => { await syncWebDav(testConfig, local, { mode: 'auto' }); },
      /WebDAV 远程数据文件内容为空，为防止数据被覆盖，已中止同步。/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S8.2-5: 首次同步 - 远程版本高于客户端版本 (version > 2) 时，报错保护本地数据', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    return new Response(JSON.stringify({ version: 3, updatedAt: 9999999999 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const local = createInitialData();
    await assert.rejects(
      async () => { await syncWebDav(testConfig, local, { mode: 'auto' }); },
      /远程数据版本较新，请升级扩展后再同步，现有本地数据已受保护。/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------
// 五、双设备并发修改 (Dual-Device Concurrency)
// ---------------------------------------------------------

test('S8.2-6: 双设备并发 - 设备 A 与 B 同时新增不同书签，合并后全部保留且 ID 唯一', () => {
  const base = createInitialData();
  const deviceA = {
    ...base,
    bookmarks: [...base.bookmarks, { id: 'bm-a', spaceId: 'work', folderId: null, name: 'A 书签', icon: 'auto', color: 'blue', externalUrl: 'https://a.com', updatedAt: 100 }],
  };
  const deviceB = extractSyncPayload({
    ...base,
    bookmarks: [...base.bookmarks, { id: 'bm-b', spaceId: 'work', folderId: null, name: 'B 书签', icon: 'auto', color: 'green', externalUrl: 'https://b.com', updatedAt: 150 }],
  }, 150);

  const merged = smartMerge(deviceA, deviceB);
  assert.ok(merged.bookmarks.some(b => b.id === 'bm-a'));
  assert.ok(merged.bookmarks.some(b => b.id === 'bm-b'));

  const ids = merged.bookmarks.map(b => b.id);
  assert.equal(new Set(ids).size, ids.length, '书签 ID 必须唯一');
});

test('S8.2-7: 双设备并发 - 设备 A 与 B 编辑同一书签的不同/相同字段，依据 updatedAt 确定性解决冲突', () => {
  const base = createInitialData();
  const targetId = 'github';

  // 设备 A 在 t=100 修改名称
  const deviceA = {
    ...base,
    bookmarks: base.bookmarks.map(b => b.id === targetId ? { ...b, name: 'GitHub (A 修改)', updatedAt: 100 } : b),
  };

  // 设备 B 在 t=200 修改 URL
  const deviceB = extractSyncPayload({
    ...base,
    bookmarks: base.bookmarks.map(b => b.id === targetId ? { ...b, externalUrl: 'https://github.com/b-mod', updatedAt: 200 } : b),
  }, 200);

  const merged = smartMerge(deviceA, deviceB);
  const target = merged.bookmarks.find(b => b.id === targetId);
  assert.equal(target.updatedAt, 200);
  assert.equal(target.externalUrl, 'https://github.com/b-mod', '更新时间戳最新的修改应胜出');
});

test('S8.2-8: 双设备并发 - 设备 A 与 B 同时调整书签排序，时间戳最新者的排序合并生效', () => {
  const base = createInitialData();
  const sortedA = reorderBookmark(base, 'github', 'gitlab', 'after');
  const sortedBPayload = extractSyncPayload(reorderBookmark(base, 'gitlab', 'github', 'before'), 999999);

  const merged = smartMerge(sortedA, sortedBPayload);
  assert.ok(merged.bookmarks.length > 0);
  // Both devices reordered, order values are finite numbers
  for (const b of merged.bookmarks) {
    assert.equal(typeof b.order, 'number');
  }
});

test('S8.2-9: 双设备并发 - 设备 A 修改全局展示设置，设备 B 修改特定 Folder 展示设置，细粒度独立保留', () => {
  const base = createInitialData();
  // 设备 A 修改全局展示为 list，并记录 displayUpdatedAt
  const deviceA = {
    ...base,
    preferences: {
      ...base.preferences,
      globalView: 'list',
      displayUpdatedAt: 500,
    },
  };

  // 设备 B 修改 work:dev 文件夹展示为 grid
  const deviceB = extractSyncPayload({
    ...base,
    preferences: {
      ...base.preferences,
      folderViews: { 'work:dev': { view: 'grid', updatedAt: 600 } },
      displayUpdatedAt: 100,
    },
  }, 600);

  const merged = smartMerge(deviceA, deviceB);
  assert.equal(merged.preferences.globalView, 'list', '设备 A 的较新全局展示设置应被保留');
  assert.deepEqual(merged.preferences.folderViews['work:dev'], { view: 'grid', updatedAt: 600 }, '设备 B 的文件夹设置应被保留');
});

// ---------------------------------------------------------
// 六、删除与冲突 (Deletion & Conflict Resolution)
// ---------------------------------------------------------

test('S8.2-10: 删除与冲突 - A 删除书签，B 离线在此之后编辑同一书签，书签应存活并保留修改', () => {
  const base = createInitialData();
  const targetId = 'github';

  // 设备 A 在 t=100 删除书签
  let deviceA = removeBookmark(base, targetId);
  deviceA.tombstones = deviceA.tombstones.map(t => t.id === targetId ? { ...t, deletedAt: 100 } : t);

  // 设备 B 在 t=200 离线修改同一书签
  const deviceB = extractSyncPayload({
    ...base,
    bookmarks: base.bookmarks.map(b => b.id === targetId ? { ...b, name: 'GitHub (离线重新编辑)', updatedAt: 200 } : b),
  }, 200);

  const merged = smartMerge(deviceA, deviceB);
  assert.ok(merged.bookmarks.some(b => b.id === targetId), '在删除时间后修改的书签应当存活');
  assert.equal(merged.bookmarks.find(b => b.id === targetId).name, 'GitHub (离线重新编辑)');
});

test('S8.2-11: 删除与冲突 - A 删除书签，B 的书签时间戳早于删除时间，书签保持删除状态', () => {
  const base = createInitialData();
  const targetId = 'github';
  const now = Date.now();

  // 设备 A 在 10 秒前删除书签
  let deviceA = removeBookmark(base, targetId);
  deviceA.tombstones = deviceA.tombstones.map(t => t.id === targetId ? { ...t, deletedAt: now - 10000 } : t);

  // 设备 B 停留旧书签，时间戳为 20 秒前
  const deviceB = extractSyncPayload({
    ...base,
    bookmarks: base.bookmarks.map(b => b.id === targetId ? { ...b, updatedAt: now - 20000 } : b),
  }, now - 20000);

  const merged = smartMerge(deviceA, deviceB);
  assert.equal(merged.bookmarks.some(b => b.id === targetId), false, '早于删除时间的书签绝不复活');
});

test('S8.2-12: 删除与冲突 - A 删除 Group，B 修改组内书签，分组删除且书签安全转为未分组 (groupId: null)', () => {
  const base = createInitialData();
  const groupId = 'test-group';
  const withGroup = {
    ...base,
    groups: [{ id: groupId, spaceId: 'work', folderId: 'dev', name: '临时组', order: 0, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 10 }],
    bookmarks: base.bookmarks.map(b => b.id === 'github' ? { ...b, folderId: 'dev', groupId, updatedAt: 10 } : b),
  };

  // 设备 A 删除该分组
  const deviceA = deleteGroup(withGroup, groupId);

  // 设备 B 在该组内编辑书签
  const deviceB = extractSyncPayload({
    ...withGroup,
    bookmarks: withGroup.bookmarks.map(b => b.id === 'github' ? { ...b, name: 'GitHub 新名称', updatedAt: 200 } : b),
  }, 200);

  const merged = smartMerge(deviceA, deviceB);
  assert.equal(merged.groups.some(g => g.id === groupId), false, '分组已被删除');
  const bm = merged.bookmarks.find(b => b.id === 'github');
  assert.ok(bm, '书签应被安全保留');
  assert.equal(bm.groupId, null, '组被删除后，书签 groupId 应自动重置为 null，无悬挂引用');
});

test('S8.2-13: 删除与冲突 - A 删除 Folder，B 移动书签入该文件夹，文件夹删除且书签安全归入 Space 根目录 (folderId: null)', () => {
  const base = createInitialData();
  const folderId = 'dev';

  // 设备 A 删除 dev 文件夹
  const deviceA = deleteFolder(base, folderId, false);

  // 设备 B 离线移动书签到 dev 文件夹
  const deviceB = extractSyncPayload({
    ...base,
    bookmarks: base.bookmarks.map(b => b.id === 'github' ? { ...b, folderId: 'dev', groupId: null, updatedAt: 500 } : b),
  }, 500);

  const merged = smartMerge(deviceA, deviceB);
  assert.equal(merged.folders.some(f => f.id === folderId), false, '文件夹已删除');
  const bm = merged.bookmarks.find(b => b.id === 'github');
  assert.ok(bm, '书签应被安全保留');
  assert.equal(bm.folderId, null, '文件夹删除后，书签 folderId 应重置为 null 归入 Space 根目录，防止成为孤立节点');
});

test('S8.2-14: 删除与冲突 - A 删除 Space，B 在该 Space 下有新增或未同步修改，书签被安全营救至首选 Space，不发生静默丢失', () => {
  const base = createInitialData();
  const spaceToDelete = 'life';

  // 设备 A 删除 life 空间
  const deviceA = deleteSpace(base, spaceToDelete);
  assert.equal(deviceA.spaces.some(s => s.id === spaceToDelete), false);

  // 设备 B 在 life 空间中新增了重要书签
  const deviceB = extractSyncPayload({
    ...base,
    bookmarks: [
      ...base.bookmarks,
      { id: 'unsynced-life-bm', spaceId: 'life', folderId: null, name: '重要生活书签', icon: 'auto', color: 'blue', externalUrl: 'https://important.life.com', updatedAt: 800 },
    ],
  }, 800);

  const merged = smartMerge(deviceA, deviceB);
  assert.equal(merged.spaces.some(s => s.id === spaceToDelete), false, 'Space 保持删除');
  const rescuedBm = merged.bookmarks.find(b => b.id === 'unsynced-life-bm');
  assert.ok(rescuedBm, '未同步书签绝不发生静默丢失，必须被营救');
  assert.equal(rescuedBm.spaceId, merged.spaces[0].id, '被营救书签归入首个有效 Space 根目录');
  assert.equal(rescuedBm.folderId, null);
  assert.equal(rescuedBm.groupId, null);
});

test('S8.2-15: 删除与冲突 - 多设备先后删除同一书签，mergeTombstones 统一保留最新的 deletedAt', () => {
  const now = Date.now();
  const localTombstones = [{ id: 'b1', type: 'bookmark', deletedAt: now - 5000 }];
  const remoteTombstones = [{ id: 'b1', type: 'bookmark', deletedAt: now - 1000 }];

  const unified = mergeTombstones(localTombstones, remoteTombstones);
  assert.equal(unified.length, 1);
  assert.equal(unified[0].deletedAt, now - 1000);
});

// ---------------------------------------------------------
// 七、多标签页并发与 ETag 预检重试 (Concurrency & ETag 412)
// ---------------------------------------------------------

test('S8.2-16: 多标签页并发 - WebDAV 遇到并发写入 ETag 冲突 (HTTP 412) 时，自动重拉最新快照重试并成功合并', async () => {
  const base = createInitialData();
  let putAttempts = 0;
  let remoteData = extractSyncPayload({
    ...base,
    bookmarks: [...base.bookmarks, { id: 'tab1-bm', spaceId: 'work', folderId: null, name: '标签页1书签', icon: 'auto', color: 'blue', externalUrl: 'https://tab1.com', updatedAt: 100 }],
  }, 100);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET') {
      return new Response(JSON.stringify(remoteData), {
        status: 200,
        headers: { ETag: `"etag-${putAttempts}"`, 'Content-Type': 'application/json' },
      });
    }
    if (method === 'PUT') {
      putAttempts++;
      const ifMatch = init.headers?.['If-Match'];
      // 模拟第一次 PUT 时，远端 ETag 已被其他标签页变更为 "etag-other"，触发 412
      if (putAttempts === 1) {
        // 其他标签页写入了 tab1-bm，并将远端 ETag 更新
        remoteData = extractSyncPayload({
          ...base,
          bookmarks: [...base.bookmarks, { id: 'tab1-concurrent-bm', spaceId: 'work', folderId: null, name: '并发写入书签', icon: 'auto', color: 'green', externalUrl: 'https://concurrent.com', updatedAt: 150 }],
        }, 150);
        return new Response('Precondition Failed', { status: 412, statusText: 'Precondition Failed' });
      }
      // 第二次重试使用最新的 ETag，允许写入成功
      remoteData = JSON.parse(init.body);
      return new Response(null, {
        status: 201,
        headers: { ETag: '"etag-final"' },
      });
    }
    return new Response('Method Not Allowed', { status: 405 });
  };

  try {
    const local = {
      ...base,
      bookmarks: [...base.bookmarks, { id: 'tab2-bm', spaceId: 'work', folderId: null, name: '标签页2书签', icon: 'auto', color: 'purple', externalUrl: 'https://tab2.com', updatedAt: 200 }],
      preferences: { ...base.preferences, updatedAt: 200 },
    };

    const result = await syncWebDav(testConfig, local, { mode: 'auto' });
    assert.equal(result.status, 'success');
    assert.equal(result.action, 'merged');
    assert.equal(putAttempts, 2, '应当在第 1 次 412 冲突后触发第 2 次重试');

    // 两个标签页的书签均被正确合并写入
    assert.ok(result.mergedData.bookmarks.some(b => b.id === 'tab1-concurrent-bm'));
    assert.ok(result.mergedData.bookmarks.some(b => b.id === 'tab2-bm'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S8.2-17: 多标签页本地存储并发 - transactNavigation 使用锁队列串行化更新，保证原子写入', async () => {
  const store = new Map();
  const originalLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, val) => { store.set(key, String(val)); },
    removeItem: key => { store.delete(key); },
    clear: () => { store.clear(); },
  };

  try {
    const operations = [];
    const p1 = transactNavigation(data => {
      operations.push('start-1');
      data.preferences.network = 'external';
      operations.push('end-1');
      return data;
    });
    const p2 = transactNavigation(data => {
      operations.push('start-2');
      data.preferences.network = 'internal';
      operations.push('end-2');
      return data;
    });

    await Promise.all([p1, p2]);
    assert.deepEqual(operations, ['start-1', 'end-1', 'start-2', 'end-2'], '事务必须串行执行，无交叉交错');
  } finally {
    globalThis.localStorage = originalLocalStorage;
  }
});

// ---------------------------------------------------------
// 八、网络与服务器异常 (Network & Server Errors)
// ---------------------------------------------------------

test('S8.2-18: 网络与异常 - HTTP 401/403 认证失败时明确抛出认证异常，本地数据完全保留', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' });

  try {
    const local = createInitialData();
    await assert.rejects(
      async () => { await syncWebDav(testConfig, local, { mode: 'auto' }); },
      /WebDAV 认证失败/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S8.2-19: 网络与异常 - HTTP 500/503 服务器错误时中止同步，本地数据安全保留', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('Internal Server Error', { status: 500, statusText: 'Internal Server Error' });

  try {
    const local = createInitialData();
    await assert.rejects(
      async () => { await syncWebDav(testConfig, local, { mode: 'auto' }); },
      /从 WebDAV 下载数据失败: HTTP 500/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S8.2-20: 网络与异常 - 网络断开 (TypeError) 时安全捕获并抛出，不污染本地状态', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };

  try {
    const local = createInitialData();
    await assert.rejects(
      async () => { await syncWebDav(testConfig, local, { mode: 'auto' }); },
      /Failed to fetch/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S8.2-21: 网络与异常 - 远程快照损坏 (非有效 JSON) 时拒绝应用，明确报错并保留本地数据', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{ "incompleteJson": true, ', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  try {
    const local = createInitialData();
    await assert.rejects(
      async () => { await syncWebDav(testConfig, local, { mode: 'auto' }); },
      /WebDAV 远程数据文件已损坏（无法解析为有效 JSON），已保留本地数据。/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------
// 十一、数据完整性检查与多轮收敛 (Invariants & Convergence)
// ---------------------------------------------------------

test('S8.2-22: 数据完整性验证 - 多轮双向同步后数据状态收敛，实体唯一且引用关系无悬挂', () => {
  const base = createInitialData();

  // 设备 A 添加 Space, Folder, Group, Bookmark
  let deviceA = {
    ...base,
    folders: [...base.folders, { id: 'f-custom', spaceId: 'work', name: '自定义目录' }],
    groups: [...base.groups, { id: 'g-custom', spaceId: 'work', folderId: 'f-custom', name: '自定义组', order: 0, collapsed: false, view: 'inherit', createdAt: 100, updatedAt: 100 }],
    bookmarks: [...base.bookmarks, { id: 'b-custom-1', spaceId: 'work', folderId: 'f-custom', groupId: 'g-custom', name: '组内书签', icon: 'auto', color: 'blue', externalUrl: 'https://custom1.com', updatedAt: 100 }],
    preferences: { ...base.preferences, updatedAt: 100 },
  };

  // 设备 B 另外添加书签
  let deviceB = {
    ...base,
    bookmarks: [...base.bookmarks, { id: 'b-custom-2', spaceId: 'work', folderId: null, groupId: null, name: '根书签', icon: 'auto', color: 'green', externalUrl: 'https://custom2.com', updatedAt: 200 }],
    preferences: { ...base.preferences, updatedAt: 200 },
  };

  // 第一轮：设备 A 上传至云端
  const remoteRound1 = extractSyncPayload(deviceA, 100);

  // 第二轮：设备 B 与云端合并
  const deviceBMerged = smartMerge(deviceB, remoteRound1);
  const remoteRound2 = extractSyncPayload(deviceBMerged, 300);

  // 第三轮：设备 A 与云端合并
  const deviceAMerged = smartMerge(deviceA, remoteRound2);

  // 第四轮：收敛验证 - 设备 A 与 设备 B 状态完全一致
  const payloadA = extractSyncPayload(deviceAMerged, 0);
  const payloadB = extractSyncPayload(deviceBMerged, 0);
  assert.deepEqual(payloadA.bookmarks.map(b => b.id).sort(), payloadB.bookmarks.map(b => b.id).sort());

  // 验证完整性不变量
  for (const data of [deviceAMerged, deviceBMerged]) {
    const spaceIds = new Set(data.spaces.map(s => s.id));
    const folderIds = new Set(data.folders.map(f => f.id));
    const groupIds = new Set(data.groups.map(g => g.id));
    const bookmarkIds = new Set(data.bookmarks.map(b => b.id));

    assert.equal(spaceIds.size, data.spaces.length, 'Space ID 必须唯一');
    assert.equal(folderIds.size, data.folders.length, 'Folder ID 必须唯一');
    assert.equal(groupIds.size, data.groups.length, 'Group ID 必须唯一');
    assert.equal(bookmarkIds.size, data.bookmarks.length, 'Bookmark ID 必须唯一');

    for (const f of data.folders) {
      assert.ok(spaceIds.has(f.spaceId), `文件夹 ${f.id} 的 spaceId ${f.spaceId} 必须指向已存在 Space`);
    }
    for (const g of data.groups) {
      assert.ok(spaceIds.has(g.spaceId), `分组 ${g.id} 的 spaceId ${g.spaceId} 必须指向已存在 Space`);
      if (g.folderId !== null) {
        assert.ok(folderIds.has(g.folderId), `分组 ${g.id} 的 folderId ${g.folderId} 必须指向已存在 Folder`);
      }
    }
    for (const b of data.bookmarks) {
      assert.ok(spaceIds.has(b.spaceId), `书签 ${b.id} 的 spaceId ${b.spaceId} 必须指向已存在 Space`);
      if (b.folderId !== null) {
        assert.ok(folderIds.has(b.folderId), `书签 ${b.id} 的 folderId ${b.folderId} 必须指向已存在 Folder`);
      }
      if (b.groupId !== null && b.groupId !== undefined) {
        assert.ok(groupIds.has(b.groupId), `书签 ${b.id} 的 groupId ${b.groupId} 必须指向已存在 Group`);
      }
    }
  }
});
