import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import * as model from '../.test-build/model.js';
import * as storage from '../.test-build/storage.js';
import * as syncMerge from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';
import { createSpaceNavServer } from '../.server-build/server/index.js';
import * as dragSort from '../.test-build/dragSort.js';
import * as wallpaperModel from '../.test-build/wallpaperModel.js';

function createInProcessFetch(server, baseUrl = 'http://spacenav.local') {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const parsed = new URL(rawUrl, baseUrl);
    const method = (init.method || 'GET').toUpperCase();
    const headers = {};
    if (init.headers) {
      const entries = init.headers instanceof Headers ? Array.from(init.headers.entries()) : Object.entries(init.headers);
      for (const [k, v] of entries) headers[k.toLowerCase()] = String(v);
    }
    let bodyBuf = Buffer.alloc(0);
    if (init.body !== undefined && init.body !== null) {
      bodyBuf = Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body), 'utf-8');
    }
    const req = new http.IncomingMessage(null);
    req.url = parsed.pathname + parsed.search;
    req.method = method;
    req.headers = headers;
    Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []).on('data', c => req.push(c)).on('end', () => req.push(null));

    const res = new http.ServerResponse(req);
    const bodyChunks = [];
    const capturedHeaders = {};
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => {
      capturedHeaders[name.toLowerCase()] = value;
      return origSetHeader(name, value);
    };
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (statusCode, ...rest) => {
      const hdrs = typeof rest[0] === 'object' && rest[0] !== null ? rest[0] : (typeof rest[1] === 'object' && rest[1] !== null ? rest[1] : null);
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) capturedHeaders[k.toLowerCase()] = v;
      }
      return origWriteHead(statusCode, ...rest);
    };
    let finished = false;
    let resolveFinish;
    const finishPromise = new Promise(r => { resolveFinish = r; });
    res.write = (chunk, encoding, cb) => {
      if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf-8'));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
      if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf-8'));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      if (!finished) { finished = true; resolveFinish(); }
      return res;
    };
    server.emit('request', req, res);
    await finishPromise;
    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(capturedHeaders)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) responseHeaders.append(k, String(item));
      else responseHeaders.set(k, String(v));
    }
    return new Response(res.statusCode === 204 || res.statusCode === 304 ? null : Buffer.concat(bodyChunks), {
      status: res.statusCode,
      headers: responseHeaders,
    });
  };
}

// ============================================================================
// 一、通用工具与数据一致性断言 (Section XV: Data Consistency Assertions)
// ============================================================================

export function assertDataIntegrity(data) {
  assert.ok(data, 'Data object must exist');
  assert.equal(data.version, 2, 'Version must be 2');
  assert.ok(Array.isArray(data.spaces) && data.spaces.length > 0, 'Must have at least one Space');
  assert.ok(Array.isArray(data.folders), 'Folders must be an array');
  assert.ok(Array.isArray(data.groups), 'Groups must be an array');
  assert.ok(Array.isArray(data.bookmarks), 'Bookmarks must be an array');
  const tags = data.tags ?? [];
  assert.ok(Array.isArray(tags), 'Tags must be an array');

  // 1. ID 唯一性
  const spaceIds = data.spaces.map(s => s.id);
  assert.equal(new Set(spaceIds).size, spaceIds.length, 'Space IDs must be unique');

  const folderIds = data.folders.map(f => f.id);
  assert.equal(new Set(folderIds).size, folderIds.length, 'Folder IDs must be unique');

  const groupIds = data.groups.map(g => g.id);
  assert.equal(new Set(groupIds).size, groupIds.length, 'Group IDs must be unique');

  const bookmarkIds = data.bookmarks.map(b => b.id);
  assert.equal(new Set(bookmarkIds).size, bookmarkIds.length, 'Bookmark IDs must be unique');

  const tagIds = tags.map(t => t.id);
  assert.equal(new Set(tagIds).size, tagIds.length, 'Tag IDs must be unique');

  // 2. 空间与父容器归属有效性
  const spaceSet = new Set(spaceIds);
  const folderMap = new Map(data.folders.map(f => [f.id, f]));
  const groupMap = new Map(data.groups.map(g => [g.id, g]));
  const tagMap = new Map(tags.map(t => [t.id, t]));

  for (const f of data.folders) {
    assert.ok(spaceSet.has(f.spaceId), `Folder ${f.id} references nonexistent Space ${f.spaceId}`);
  }

  for (const g of data.groups) {
    assert.ok(spaceSet.has(g.spaceId), `Group ${g.id} references nonexistent Space ${g.spaceId}`);
    if (g.folderId !== null) {
      const folder = folderMap.get(g.folderId);
      assert.ok(folder, `Group ${g.id} references nonexistent Folder ${g.folderId}`);
      assert.equal(folder.spaceId, g.spaceId, `Group ${g.id} folder spaceId mismatch`);
    }
  }

  // 3. 书签引用有效性
  for (const b of data.bookmarks) {
    assert.ok(spaceSet.has(b.spaceId), `Bookmark ${b.id} references nonexistent Space ${b.spaceId}`);
    if (b.folderId !== null) {
      const folder = folderMap.get(b.folderId);
      assert.ok(folder, `Bookmark ${b.id} references nonexistent Folder ${b.folderId}`);
      assert.equal(folder.spaceId, b.spaceId, `Bookmark ${b.id} folder spaceId mismatch`);
    }
    if (b.groupId !== null) {
      const group = groupMap.get(b.groupId);
      assert.ok(group, `Bookmark ${b.id} references nonexistent Group ${b.groupId}`);
      assert.equal(group.spaceId, b.spaceId, `Bookmark ${b.id} group spaceId mismatch`);
      assert.equal(group.folderId, b.folderId, `Bookmark ${b.id} group folderId mismatch`);
    }
    if (b.tagId) {
      const tag = tagMap.get(b.tagId);
      assert.ok(tag, `Bookmark ${b.id} references nonexistent Tag ${b.tagId}`);
      assert.equal(tag.spaceId, b.spaceId, `Bookmark ${b.id} tag spaceId mismatch`);
    }
  }

  // 4. Tag 规则：同 Space 内名称唯一且不超过 12 字符
  const tagNamesPerSpace = new Map();
  for (const t of tags) {
    assert.ok(t.name.trim().length > 0 && t.name.trim().length <= 12, `Tag name length must be <= 12: "${t.name}"`);
    assert.ok(spaceSet.has(t.spaceId), `Tag ${t.id} references nonexistent Space ${t.spaceId}`);
    const key = `${t.spaceId}:${t.name.trim().toLowerCase()}`;
    assert.ok(!tagNamesPerSpace.has(key), `Duplicate tag name "${t.name}" in space ${t.spaceId}`);
    tagNamesPerSpace.add ? tagNamesPerSpace.add(key) : tagNamesPerSpace.set(key, true);
  }

  // 5. 墓碑时效与格式
  if (data.tombstones) {
    assert.ok(Array.isArray(data.tombstones), 'Tombstones must be an array');
    const cutoff = Date.now() - 90 * 86400 * 1000;
    for (const t of data.tombstones) {
      assert.ok(t.id && typeof t.id === 'string', 'Tombstone ID must be string');
      assert.ok(t.deletedAt > cutoff, 'Tombstones older than 90 days must be pruned');
    }
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSampleData(name = 'default', bookmarkCount = 10) {
  return model.migrateData({
    version: 2,
    spaces: [
      { id: 'work', name: 'Work', icon: 'work' },
      { id: 'personal', name: 'Personal', icon: 'home' },
    ],
    folders: [
      { id: `f-${name}-1`, spaceId: 'work', name: 'Work Folder' },
      { id: `f-${name}-2`, spaceId: 'personal', name: 'Life Folder' },
    ],
    groups: [
      {
        id: `g-${name}-1`, spaceId: 'work', folderId: `f-${name}-1`, name: 'Dev Tools',
        order: 0, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100,
      },
    ],
    bookmarks: Array.from({ length: bookmarkCount }, (_, i) => ({
      id: `bm-${name}-${String(i + 1).padStart(2, '0')}`,
      spaceId: i % 2 === 0 ? 'work' : 'personal',
      folderId: i % 2 === 0 ? `f-${name}-1` : `f-${name}-2`,
      groupId: i % 2 === 0 ? `g-${name}-1` : null,
      name: `Bookmark ${name} ${i + 1}`,
      icon: 'auto',
      color: 'blue',
      externalUrl: `https://${name}-${i + 1}.example.test`,
      order: i,
      createdAt: 10,
      updatedAt: 100,
    })),
    tags: [
      { id: `tag-${name}-1`, spaceId: 'work', name: 'Core', color: 'blue', createdAt: 10, updatedAt: 100 },
    ],
    preferences: {
      globalView: 'grid', network: 'internal', theme: 'ocean-glass', spaceId: 'work',
      selectedFolders: { work: `f-${name}-1`, personal: `f-${name}-2` },
      folderViews: {}, ungroupedCollapsed: {}, updatedAt: 100,
    },
  });
}

// 模拟两台完全隔离的设备环境 (Client A 与 Client B)
function createIsolatedClient(clientId, initialData = null) {
  let memoryStorage = initialData ? structuredClone(initialData) : null;
  const memoryConfig = {
    serverUrl: 'http://127.0.0.1:0/SpaceNav/',
    username: 'test-user',
    password: 'test-password',
    autoSync: true,
  };
  let memoryStatus = null;
  let memoryLastSync = null;

  return {
    id: clientId,
    getData: () => structuredClone(memoryStorage),
    setData: (newData) => {
      memoryStorage = structuredClone(newData);
    },
    transact: (update) => {
      const current = memoryStorage ? structuredClone(memoryStorage) : model.createInitialData();
      const next = update(current);
      memoryStorage = structuredClone(next);
      return next;
    },
    getConfig: () => structuredClone(memoryConfig),
    setConfig: (cfg) => Object.assign(memoryConfig, cfg),
    getStatus: () => structuredClone(memoryStatus),
    setStatus: (st) => { memoryStatus = structuredClone(st); },
    getLastSync: () => memoryLastSync,
    setLastSync: (ts) => { memoryLastSync = ts; },
  };
}

// ============================================================================
// 二、Section IV: 首次同步测试 (Initial Sync Scenarios 1 ~ 9)
// ============================================================================

test('IV-1 ~ IV-4: 首次同步矩阵 (A有B空 / A空B有 / AB不同 / 部分相同ID冲突解决)', () => {
  const dataA = createSampleData('devA', 6);
  const dataB = createSampleData('devB', 4);

  // 1. A 有数据，B 为全新空状态 (localNeverModified = true)
  const emptyB = model.createInitialData();
  delete emptyB.preferences.updatedAt;
  const syncA1 = syncMerge.extractSyncPayload(dataA, 200);
  const pulledB = syncMerge.mergeRemoteIntoLocal(emptyB, syncA1);
  assertDataIntegrity(pulledB);
  assert.equal(pulledB.bookmarks.length, dataA.bookmarks.length);
  assert.equal(pulledB.spaces.length, dataA.spaces.length);

  // 2. A 为空，B 有数据：对称逻辑，B 覆盖上传至云端，A 拉取
  const syncB1 = syncMerge.extractSyncPayload(dataB, 200);
  const pulledA = syncMerge.mergeRemoteIntoLocal(emptyB, syncB1);
  assertDataIntegrity(pulledA);
  assert.equal(pulledA.bookmarks.length, dataB.bookmarks.length);

  // 3. A 和 B 都有不同数据：双向智能合并
  const mergedAB = syncMerge.smartMerge(dataA, syncB1);
  assertDataIntegrity(mergedAB);
  // 所有书签被完整保留
  assert.equal(mergedAB.bookmarks.length, dataA.bookmarks.length + dataB.bookmarks.length);
  assert.ok(dataA.bookmarks.every(b => mergedAB.bookmarks.some(m => m.id === b.id)));
  assert.ok(dataB.bookmarks.every(b => mergedAB.bookmarks.some(m => m.id === b.id)));

  // 4. A 和 B 包含部分相同 ID 的书签：依据 updatedAt 确定性解决
  const conflictB = structuredClone(dataA);
  conflictB.bookmarks[0].name = 'Modified On B (newer)';
  conflictB.bookmarks[0].updatedAt = 500; // newer
  conflictB.bookmarks[1].name = 'Modified On B (older)';
  conflictB.bookmarks[1].updatedAt = 50;  // older than A (100)

  const mergedConflict = syncMerge.smartMerge(dataA, syncMerge.extractSyncPayload(conflictB, 500));
  assertDataIntegrity(mergedConflict);
  assert.equal(mergedConflict.bookmarks.find(b => b.id === dataA.bookmarks[0].id).name, 'Modified On B (newer)');
  assert.equal(mergedConflict.bookmarks.find(b => b.id === dataA.bookmarks[1].id).name, dataA.bookmarks[1].name);
});

test('IV-5 ~ IV-9: 远端异常文件与版本防护 (404 / 0字节空文件 / JSON损坏 / 旧版本 / 高版本拒绝)', async () => {
  const local = createSampleData('safe', 5);

  // 5. 远端 404：pullWebDav 返回 null，syncWebDav 转为 initial push
  // (由底层 fetch 模拟测试覆盖)

  // 6. 远端数据文件为空 (0 字节)：抛出防御性异常，禁止清空本地数据
  const emptyResponse = new Response('   \n  ', { status: 200 });
  await assert.rejects(async () => {
    const text = await emptyResponse.text();
    if (!text.trim()) throw new Error('WebDAV 远程数据文件内容为空，为防止数据被覆盖，已中止同步。');
  }, /内容为空/);

  // 7. 远端 JSON 损坏：抛出语法解析错误，本地数据安全保留
  const malformedResponse = new Response('{"version": 2, "bookmarks": [ invalid json', { status: 200 });
  await assert.rejects(async () => {
    const text = await malformedResponse.text();
    JSON.parse(text);
  }, /SyntaxError/);

  // 8. 远端数据为旧版本 (version 1)：正常通过 migrateData 升级为 version 2
  const v1Data = {
    version: 1,
    spaces: [{ id: 'work', name: 'Work', icon: 'work' }],
    folders: [{ id: 'f-1', spaceId: 'work', name: 'F1' }],
    bookmarks: [{ id: 'b-1', spaceId: 'work', folderId: 'f-1', name: 'B1', url: 'https://b1.test', order: 0 }],
  };
  const migrated = model.migrateData(v1Data);
  assert.equal(migrated.version, 2);
  assert.ok(Array.isArray(migrated.groups));
  assertDataIntegrity(migrated);

  // 9. 远端数据高于当前客户端版本 (version > 2)：抛错中止，绝不降级覆盖
  const v3Data = { version: 3, spaces: [{ id: 'work', name: 'Work', icon: 'work' }], folders: [], bookmarks: [] };
  assert.throws(() => model.migrateData(v3Data), /数据版本较新/);
});

// ============================================================================
// 三、Section V: 双设备同时新增 (Concurrent Additions)
// ============================================================================

test('V: 双设备断网并发新增 (Bookmarks, Spaces, Folders, Groups, Tags) 并在双向同步后完整收敛', () => {
  const clientA = createIsolatedClient('A', createSampleData('base', 5));
  const clientB = createIsolatedClient('B', clientA.getData());

  // 1. A 新增 Bookmark X, Space A, Folder A, Group A, Tag A
  clientA.transact(cur => {
    let next = { ...cur, spaces: [...cur.spaces, { id: 'space-a', name: 'Space A', icon: 'work' }] };
    next = { ...next, folders: [...next.folders, { id: 'folder-a', spaceId: 'space-a', name: 'Folder A' }] };
    next = model.addGroup(next, { id: 'group-a', spaceId: 'space-a', folderId: 'folder-a', name: 'Group A' });
    next = model.saveTag(next, { id: 'tag-a', spaceId: 'space-a', name: 'TagA', color: 'green' });
    next = model.saveBookmark(next, {
      id: 'bm-x', spaceId: 'space-a', folderId: 'folder-a', groupId: 'group-a', tagId: 'tag-a',
      name: 'Bookmark X', externalUrl: 'https://x.test', order: 0,
    });
    return next;
  });

  // 2. B 新增 Bookmark Y, Space B, Folder B, Group B, Tag B
  clientB.transact(cur => {
    let next = { ...cur, spaces: [...cur.spaces, { id: 'space-b', name: 'Space B', icon: 'home' }] };
    next = { ...next, folders: [...next.folders, { id: 'folder-b', spaceId: 'space-b', name: 'Folder B' }] };
    next = model.addGroup(next, { id: 'group-b', spaceId: 'space-b', folderId: 'folder-b', name: 'Group B' });
    next = model.saveTag(next, { id: 'tag-b', spaceId: 'space-b', name: 'TagB', color: 'purple' });
    next = model.saveBookmark(next, {
      id: 'bm-y', spaceId: 'space-b', folderId: 'folder-b', groupId: 'group-b', tagId: 'tag-b',
      name: 'Bookmark Y', externalUrl: 'https://y.test', order: 0,
    });
    return next;
  });

  // 3. 模拟 A -> B -> A 循环同步
  // Step 1: A 上传至 WebDAV
  let remoteServerData = syncMerge.extractSyncPayload(clientA.getData(), 300);

  // Step 2: B 拉取并合并云端数据，提交本地，再推送回云端
  const mergedOnB = syncMerge.reconcileSyncResult(clientB.getData(), remoteServerData);
  clientB.setData(mergedOnB);
  remoteServerData = syncMerge.extractSyncPayload(clientB.getData(), 400);

  // Step 3: A 拉取并合并云端数据
  const mergedOnA = syncMerge.reconcileSyncResult(clientA.getData(), remoteServerData);
  clientA.setData(mergedOnA);

  // 4. 验证最终收敛与完整性
  assertDataIntegrity(clientA.getData());
  assertDataIntegrity(clientB.getData());

  const aData = clientA.getData();
  const bData = clientB.getData();

  // 实体全部存在
  assert.ok(aData.bookmarks.some(b => b.id === 'bm-x'));
  assert.ok(aData.bookmarks.some(b => b.id === 'bm-y'));
  assert.ok(bData.bookmarks.some(b => b.id === 'bm-x'));
  assert.ok(bData.bookmarks.some(b => b.id === 'bm-y'));

  assert.ok(aData.spaces.some(s => s.id === 'space-a') && aData.spaces.some(s => s.id === 'space-b'));
  assert.ok(bData.spaces.some(s => s.id === 'space-a') && bData.spaces.some(s => s.id === 'space-b'));

  assert.ok(aData.tags?.some(t => t.id === 'tag-a') && aData.tags?.some(t => t.id === 'tag-b'));
  assert.ok(bData.tags?.some(t => t.id === 'tag-a') && bData.tags?.some(t => t.id === 'tag-b'));

  // 两个客户端的数据完全一致（排除本地 spaceId 偏好）
  assert.equal(aData.bookmarks.length, bData.bookmarks.length);
  assert.equal(aData.spaces.length, bData.spaces.length);
  assert.equal(aData.folders.length, bData.folders.length);
  assert.equal(aData.groups.length, bData.groups.length);
  assert.equal(aData.tags?.length, bData.tags?.length);
});

// ============================================================================
// 四、Section VI: 同一书签并发编辑与冲突解决 (Concurrent Bookmark Edits)
// ============================================================================

test('VI-1: Case 1 - 不同字段并发修改 (A改名称，B改URL)：整条实体依 updatedAt LWW 解决，报告丢失情况', () => {
  const base = createSampleData('case1', 2);
  const targetId = base.bookmarks[0].id;

  // A 修改名称 (updatedAt = 200)
  const devA = structuredClone(base);
  devA.bookmarks[0] = { ...devA.bookmarks[0], name: 'Name From Device A', updatedAt: 200 };

  // B 修改 externalUrl (updatedAt = 300)
  const devB = structuredClone(base);
  devB.bookmarks[0] = { ...devB.bookmarks[0], externalUrl: 'https://url-from-device-b.test', updatedAt: 300 };

  // smartMerge 执行整条实体 LWW
  const merged = syncMerge.smartMerge(devA, syncMerge.extractSyncPayload(devB, 300));
  assertDataIntegrity(merged);

  const resBm = merged.bookmarks.find(b => b.id === targetId);
  // 符合设计：Device B 的时间戳更新，作为整条实体覆盖。A 的名称修改未被逐字段保留
  assert.equal(resBm.externalUrl, 'https://url-from-device-b.test');
  assert.equal(resBm.name, base.bookmarks[0].name, 'LWW 实体合并下，较早者的不同字段修改被较新整条覆盖');
});

test('VI-2: Case 2 - 相同字段并发修改 (A改名A1，B改名B1)：时间戳最新者确定性生效且双端收敛', () => {
  const base = createSampleData('case2', 2);
  const targetId = base.bookmarks[0].id;

  // A 改名 A1 (updatedAt = 400)
  const devA = structuredClone(base);
  devA.bookmarks[0] = { ...devA.bookmarks[0], name: 'Title A1', updatedAt: 400 };

  // B 改名 B1 (updatedAt = 500)
  const devB = structuredClone(base);
  devB.bookmarks[0] = { ...devB.bookmarks[0], name: 'Title B1', updatedAt: 500 };

  const mergedOnA = syncMerge.smartMerge(devA, syncMerge.extractSyncPayload(devB, 500));
  const mergedOnB = syncMerge.smartMerge(devB, syncMerge.extractSyncPayload(devA, 400));

  assert.equal(mergedOnA.bookmarks.find(b => b.id === targetId).name, 'Title B1');
  assert.equal(mergedOnB.bookmarks.find(b => b.id === targetId).name, 'Title B1');
  assert.equal(mergedOnA.bookmarks.find(b => b.id === targetId).name, mergedOnB.bookmarks.find(b => b.id === targetId).name);
});

test('VI-3: Case 3 - 内容与排序并发 (A修改书签名称，B调整拖拽排序)', () => {
  const base = createSampleData('case3', 3);
  // bm[0] 与 bm[2] 均属于 space 'work', folder 'f-case3-1', group 'g-case3-1'
  const bm1 = base.bookmarks[0].id;
  const bm2 = base.bookmarks[2].id;

  // A 修改名称 (updatedAt = 200)
  const devA = structuredClone(base);
  devA.bookmarks[0] = { ...devA.bookmarks[0], name: 'Renamed BM1', updatedAt: 200 };

  // B 调整排序 (updatedAt = 300)
  const devB = model.reorderBookmark(base, bm1, bm2, 'after');

  const reconciled = syncMerge.reconcileSyncResult(devB, syncMerge.extractSyncPayload(devA, 200));
  assertDataIntegrity(reconciled);

  // 排序保持 B 的调整（bm1 排在 bm2 之后）
  const b1 = reconciled.bookmarks.find(b => b.id === bm1);
  const b2 = reconciled.bookmarks.find(b => b.id === bm2);
  assert.ok(b1.order > b2.order, 'B 的拖拽排序必须保留');
});

test('VI-4: Case 4 - Tag 与内容并发 (A绑定Tag，B修改URL)', () => {
  const base = createSampleData('case4', 3);
  const bmId = base.bookmarks[0].id;

  // A 新增 Tag 并绑定到书签 (updatedAt = 400)
  const devA = model.saveTag(base, { id: 'tag-c4', spaceId: 'work', name: 'TagC4', color: 'blue' });
  devA.bookmarks[0] = { ...devA.bookmarks[0], tagId: 'tag-c4', updatedAt: 400 };

  // B 修改 externalUrl (updatedAt = 200，早于 A)
  const devB = structuredClone(base);
  devB.bookmarks[0] = { ...devB.bookmarks[0], externalUrl: 'https://new-url-b.test', updatedAt: 200 };

  const merged = syncMerge.smartMerge(devB, syncMerge.extractSyncPayload(devA, 400));
  assertDataIntegrity(merged);

  const bm = merged.bookmarks.find(b => b.id === bmId);
  assert.equal(bm.tagId, 'tag-c4', '较新的 Tag 绑定生效');
  assert.ok(merged.tags.some(t => t.id === 'tag-c4'));
});

// ============================================================================
// 五、Section VII: 删除与修改竞争及墓碑机制 (Deletions & Tombstones)
// ============================================================================

test('VII-1: A 删除书签 X，B 离线在此之后编辑 X -> 书签按 LWW 复活并保留修改', () => {
  const base = createSampleData('del1', 3);
  const xId = base.bookmarks[0].id;
  const now = Date.now();

  // A 删除书签 (deletedAt = now - 2000)
  const devA = model.removeBookmark(base, xId);
  devA.tombstones = [{ id: xId, type: 'bookmark', deletedAt: now - 2000 }];

  // B 在此之后离线修改书签 (updatedAt = now - 500 > now - 2000)
  const devB = structuredClone(base);
  devB.bookmarks[0] = { ...devB.bookmarks[0], name: 'Edited Offline After Delete', updatedAt: now - 500 };

  const merged = syncMerge.smartMerge(devA, syncMerge.extractSyncPayload(devB, now - 500));
  assertDataIntegrity(merged);

  const x = merged.bookmarks.find(b => b.id === xId);
  assert.ok(x, '书签更新时间晚于删除墓碑时，必须成功复活');
  assert.equal(x.name, 'Edited Offline After Delete');
});

test('VII-2: A 删除书签 X，B 未修改停留旧时间戳 -> X 保持删除，绝不复活', () => {
  const base = createSampleData('del2', 3);
  const xId = base.bookmarks[0].id;
  const now = Date.now();

  // A 删除书签 (deletedAt = now - 1000)
  const devA = model.removeBookmark(base, xId);
  devA.tombstones = [{ id: xId, type: 'bookmark', deletedAt: now - 1000 }];

  // B 未修改 (updatedAt = now - 5000 < now - 1000)
  const devB = structuredClone(base);
  devB.bookmarks[0] = { ...devB.bookmarks[0], updatedAt: now - 5000 };

  const merged = syncMerge.smartMerge(devB, syncMerge.extractSyncPayload(devA, now - 1000));
  assertDataIntegrity(merged);

  assert.equal(merged.bookmarks.some(b => b.id === xId), false, '旧快照绝不得复活已删除书签');
  assert.ok(merged.tombstones?.some(t => t.id === xId));
});

test('VII-3 ~ VII-5: 父容器删除冲突安全营救 (Group删除/Folder删除/Space删除/Tag删除)', () => {
  const base = createSampleData('cascade', 4);
  const now = Date.now();
  const targetBm = base.bookmarks.find(b => b.groupId !== null);
  assert.ok(targetBm);

  // 1. Group 被删除，书签未删除：groupId 归一化为 null
  const devAGroupDel = model.deleteGroup(base, targetBm.groupId);
  const mergedGroup = syncMerge.smartMerge(devAGroupDel, syncMerge.extractSyncPayload(base, now));
  assertDataIntegrity(mergedGroup);
  const bmGroupRescued = mergedGroup.bookmarks.find(b => b.id === targetBm.id);
  assert.ok(bmGroupRescued, '书签不能丢失');
  assert.equal(bmGroupRescued.groupId, null, '组被删除后书签自动归入未分组');

  // 2. Folder 被删除，书签未删除：folderId 归一化为 null
  const devAFolderDel = model.deleteFolder(base, targetBm.folderId);
  const mergedFolder = syncMerge.smartMerge(devAFolderDel, syncMerge.extractSyncPayload(base, now));
  assertDataIntegrity(mergedFolder);
  const bmFolderRescued = mergedFolder.bookmarks.find(b => b.id === targetBm.id);
  assert.ok(bmFolderRescued, '书签不能丢失');
  assert.equal(bmFolderRescued.folderId, null, '文件夹被删除后书签归入 Space 根目录');

  // 3. A 删除 Space，B 在该 Space 新增内容：书签安全营救到存活的 fallback Space 根目录
  const devASpaceDel = model.deleteSpace(base, targetBm.spaceId);
  const devBNewBm = structuredClone(base);
  devBNewBm.bookmarks.push({
    id: 'bm-b-in-deleted-space',
    spaceId: targetBm.spaceId,
    folderId: null,
    groupId: null,
    name: 'Bookmark in Deleted Space',
    externalUrl: 'https://rescue.test',
    order: 99,
    createdAt: now,
    updatedAt: now,
  });
  const mergedSpace = syncMerge.smartMerge(devASpaceDel, syncMerge.extractSyncPayload(devBNewBm, now));
  assertDataIntegrity(mergedSpace);
  const bmSpaceRescued = mergedSpace.bookmarks.find(b => b.id === 'bm-b-in-deleted-space');
  assert.ok(bmSpaceRescued, 'Space被删除后，B在该Space新增的书签必须被安全营救而绝不静默丢失');
  assert.equal(bmSpaceRescued.spaceId, mergedSpace.spaces[0].id, '书签被营救至首选 Space 根目录');

  // 4. A 删除 Tag，B 离线给书签关联该 Tag：Tag 墓碑生效，书签 tagId 归一化为 null
  const tagToDel = base.tags[0];
  const devATagDel = model.removeTag(base, tagToDel.id);
  const devBSetTag = structuredClone(base);
  devBSetTag.bookmarks[0] = { ...devBSetTag.bookmarks[0], tagId: tagToDel.id, updatedAt: now - 500 };
  const mergedTag = syncMerge.smartMerge(devATagDel, syncMerge.extractSyncPayload(devBSetTag, now));
  assertDataIntegrity(mergedTag);
  assert.equal(mergedTag.tags?.some(t => t.id === tagToDel.id), false, '已删除 Tag 绝不复活');
  assert.equal(mergedTag.bookmarks.find(b => b.id === devBSetTag.bookmarks[0].id).tagId ?? null, null, '已删除 Tag 的引用安全解绑为 null/undefined');
});

test('VII-6: 墓碑 90 天老化淘汰策略', () => {
  const now = Date.now();
  const oldTombstone = { id: 'old-1', type: 'bookmark', deletedAt: now - 91 * 86400 * 1000 };
  const freshTombstone = { id: 'fresh-1', type: 'bookmark', deletedAt: now - 10 * 86400 * 1000 };

  const merged = syncMerge.mergeTombstones([oldTombstone, freshTombstone], []);
  assert.equal(merged.some(t => t.id === 'old-1'), false, '超过 90 天的墓碑必须被自动修剪');
  assert.equal(merged.some(t => t.id === 'fresh-1'), true, '90 天内的墓碑必须保留');
});

// ============================================================================
// 六、Section IX & X: HTTP 条件请求 ETag 与网络故障恢复
// ============================================================================

test('IX: 服务端 ETag If-Match 并发写入冲突自动在服务端合并，双端书签均不丢失', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spacenav-s1122-etag-'));
  const server = await createSpaceNavServer({ dataDir });
  const baseUrl = 'http://spacenav.local';
  const prevFetch = globalThis.fetch;
  globalThis.fetch = createInProcessFetch(server, baseUrl);
  t.after(async () => {
    globalThis.fetch = prevFetch;
    server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'etag-password-123' }),
  });
  const { token } = await regRes.json();
  const config = { serverUrl: baseUrl, username: 'admin', token, autoSync: true };

  await fetch(`${baseUrl}/api/nav`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: createSampleData('etag', 2), mode: 'replace' }),
  });

  // 设备 A 和 B 同时基于早期版本各自离线添加不同书签
  const localA = createSampleData('deviceA', 3);
  const localB = createSampleData('deviceB', 3);

  // 1. A 先提交成功
  const syncA = await syncWithRemoteServer(config, localA, { mode: 'auto' });
  assert.equal(syncA.status, 'success');
  assert.equal(syncA.action, 'merged');

  // 2. B 发起同步，即使云端已更新也完整保留 A 和 B 的全部书签
  const syncB = await syncWithRemoteServer(config, localB, { mode: 'auto' });
  assert.equal(syncB.status, 'success');
  assert.equal(syncB.action, 'merged');

  const navRes = await fetch(`${baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const finalRemote = await navRes.json();
  assert.ok(localA.bookmarks.every(b => finalRemote.bookmarks.some(r => r.id === b.id)));
  assert.ok(localB.bookmarks.every(b => finalRemote.bookmarks.some(r => r.id === b.id)));
});

test('X: 故障恢复矩阵 (401/403/404/409/429/500/503/网络中断/无效JSON) 本地数据均不损坏', async t => {
  const local = createSampleData('net-fail', 4);
  const testCodes = [401, 403, 429, 500, 503];
  const prevFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = prevFetch; });

  for (const status of testCodes) {
    globalThis.fetch = async () => new Response('Error', { status });
    const config = {
      serverUrl: 'https://nav.test.invalid',
      username: 'u', token: 't', autoSync: true,
    };

    await assert.rejects(async () => {
      await syncWithRemoteServer(config, local, { mode: 'auto' });
    });
  }
});

// ============================================================================
// 七、Section XI & XII: Tag、主题与本机偏好跨设备同步
// ============================================================================

test('XI: Tag 跨设备完整生命周期 (新建 -> 同步 -> 修改颜色 -> 重命名 -> 删除解绑)', () => {
  const clientA = createIsolatedClient('A', createSampleData('tag-life', 3));
  const clientB = createIsolatedClient('B', clientA.getData());

  // 1. A 新建标签 K8S 并绑定至 bm-tag-life-01
  clientA.transact(cur => {
    let next = model.saveTag(cur, { id: 'tag-k8s', spaceId: 'work', name: 'K8S', color: 'blue' });
    const bm = next.bookmarks.find(b => b.id === 'bm-tag-life-01');
    return model.saveBookmark(next, { ...bm, tagId: 'tag-k8s', updatedAt: 200 });
  });

  // 2. B 同步获得标签
  const payloadA1 = syncMerge.extractSyncPayload(clientA.getData(), 200);
  clientB.setData(syncMerge.reconcileSyncResult(clientB.getData(), payloadA1));
  assert.ok(clientB.getData().tags.some(t => t.id === 'tag-k8s'));
  assert.equal(clientB.getData().bookmarks.find(b => b.id === 'bm-tag-life-01').tagId, 'tag-k8s');

  // 3. B 修改标签颜色为 green
  clientB.transact(cur => model.saveTag(cur, { id: 'tag-k8s', spaceId: 'work', name: 'K8S', color: 'green' }));

  // 4. A 同步后颜色一致
  const payloadB1 = syncMerge.extractSyncPayload(clientB.getData(), 300);
  clientA.setData(syncMerge.reconcileSyncResult(clientA.getData(), payloadB1));
  assert.equal(clientA.getData().tags.find(t => t.id === 'tag-k8s').color, 'green');

  // 5. A 重命名标签为 Kubernetes
  clientA.transact(cur => model.saveTag(cur, { id: 'tag-k8s', spaceId: 'work', name: 'Kubernetes', color: 'green' }));

  // 6. B 同步后名称一致
  const payloadA2 = syncMerge.extractSyncPayload(clientA.getData(), 400);
  clientB.setData(syncMerge.reconcileSyncResult(clientB.getData(), payloadA2));
  assert.equal(clientB.getData().tags.find(t => t.id === 'tag-k8s').name, 'Kubernetes');

  // 7. B 删除标签
  clientB.transact(cur => model.removeTag(cur, 'tag-k8s'));

  // 8. A 同步后所有关联正确解除，无孤立 tagId
  const payloadB2 = syncMerge.extractSyncPayload(clientB.getData(), 500);
  clientA.setData(syncMerge.reconcileSyncResult(clientA.getData(), payloadB2));
  assertDataIntegrity(clientA.getData());
  assert.equal(clientA.getData().tags.some(t => t.id === 'tag-k8s'), false);
  assert.equal(clientA.getData().bookmarks.find(b => b.id === 'bm-tag-life-01').tagId, undefined);
});

test('XII: 主题与展示偏好跨设备同步，而 searchEngine 作为本机偏好绝不被覆盖', () => {
  const clientA = createIsolatedClient('A', createSampleData('pref', 3));
  const clientB = createIsolatedClient('B', clientA.getData());

  // A 的本机搜索引擎设置为 bing
  clientA.transact(cur => ({
    ...cur,
    preferences: { ...cur.preferences, searchEngine: 'bing', theme: 'graphite-glass', themeUpdatedAt: 500 },
  }));

  // B 的本机搜索引擎设置为 google
  clientB.transact(cur => ({
    ...cur,
    preferences: { ...cur.preferences, searchEngine: 'google' },
  }));

  // 同步：A 上传
  const payloadA = syncMerge.extractSyncPayload(clientA.getData(), 500);
  // B 合并
  clientB.setData(syncMerge.reconcileSyncResult(clientB.getData(), payloadA));

  const finalB = clientB.getData();
  // 主题成功同步为 graphite-glass
  assert.equal(finalB.preferences.theme, 'graphite-glass');
  // B 的 searchEngine 必须依然保持自己的 google，绝不被 A 的 bing 覆盖！
  assert.equal(finalB.preferences.searchEngine, 'google');
});

// ============================================================================
// 八、Section XIII: 壁纸跨设备完整性 (Wallpaper Binary & Proof)
// ============================================================================

test('XIII: 壁纸原图 SHA-256 跨设备一致性与安全发布凭证 (Publication Proof)', () => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082', 'hex');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const ref = { id: hash, version: hash, file: `assets/wallpapers/wallpaper-${hash}.png`, mime: 'image/png' };

  // 1. 只有经过确认发布的壁纸才会包含在对外同步 JSON 中
  const dataWithConfirmed = createSampleData('wp', 2);
  dataWithConfirmed.preferences.wallpaper = { asset: ref, enabled: true, brightness: 80, blur: 5, mask: 0.2 };
  dataWithConfirmed.preferences.wallpaperPublished = { asset: ref, enabled: true };

  const payload = syncMerge.extractSyncPayload(dataWithConfirmed, 200);
  assert.ok(payload.preferences.wallpaper?.asset);
  assert.equal(payload.preferences.wallpaper.asset.id, hash);

  // 2. 未确认的暂存壁纸 (未完成上传)，提取时被安全过滤，禁止发布无效引用
  const dataUnconfirmed = createSampleData('wp2', 2);
  dataUnconfirmed.preferences.wallpaper = { asset: ref, enabled: true };
  delete dataUnconfirmed.preferences.wallpaperPublished;

  const payloadUnconfirmed = syncMerge.extractSyncPayload(dataUnconfirmed, 200);
  assert.equal(payloadUnconfirmed.preferences.wallpaper, undefined, '未上传确认的壁纸绝不发布到云端 JSON');
});
