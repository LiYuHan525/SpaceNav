import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../.test-build/model.js';
import * as storage from '../.test-build/storage.js';
import * as syncMerge from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';
import * as dragSort from '../.test-build/dragSort.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function withGlobals(values, run) {
  const originals = new Map();
  for (const [key, value] of Object.entries(values)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    return await run();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function createMockChromeStorage(initialData) {
  const memory = new Map([[storage.STORAGE_KEY, structuredClone(initialData)]]);
  const listeners = new Set();
  return {
    memory,
    chrome: {
      runtime: { id: 'test-extension' },
      storage: {
        local: {
          async get(keys) {
            const requested = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(
              requested.filter(k => memory.has(k)).map(k => [k, structuredClone(memory.get(k))]),
            );
          },
          async set(items) {
            for (const [k, v] of Object.entries(items)) {
              memory.set(k, structuredClone(v));
              for (const listener of listeners) {
                listener({ [k]: { newValue: structuredClone(v) } }, 'local');
              }
            }
          },
          async remove(keys) {
            const requested = Array.isArray(keys) ? keys : [keys];
            for (const k of requested) memory.delete(k);
          },
        },
        onChanged: {
          addListener(fn) { listeners.add(fn); },
          removeListener(fn) { listeners.delete(fn); },
        },
      },
    },
  };
}

function createBaseData(count = 20) {
  return model.migrateData({
    version: 2,
    spaces: [{ id: 'work', name: 'Work', icon: 'work' }],
    folders: [{ id: 'f-1', spaceId: 'work', name: 'General' }],
    groups: [{
      id: 'g-1', spaceId: 'work', folderId: 'f-1', name: 'Main',
      order: 0, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100,
    }],
    bookmarks: Array.from({ length: count }, (_, index) => ({
      id: `bm-${String(index + 1).padStart(2, '0')}`,
      spaceId: 'work', folderId: 'f-1', groupId: 'g-1',
      name: `Bookmark ${index + 1}`, icon: 'auto', color: 'blue',
      externalUrl: `https://example${index + 1}.test`, order: index,
      createdAt: 10, updatedAt: 100,
    })),
    preferences: {
      globalView: 'grid', network: 'internal', spaceId: 'work',
      selectedFolders: { work: 'f-1' }, folderViews: {}, updatedAt: 100,
    },
  });
}

const testConfig = {
  serverUrl: 'https://nav.test.invalid',
  username: 'test-user',
  token: 'test-token',
  autoSync: true,
};

function okPutResponse(options, etag = '"etag-2"') {
  const body = JSON.parse(String(options.body));
  return new Response(JSON.stringify({ ok: true, data: body.data, etag, merged: false }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ETag: etag },
  });
}

test('Case 1: GET 等待期间新增书签 - 原有 20 个书签保留，新增 X 保留，本地 21 个书签且持久化一致', async () => {
  const initial = createBaseData(20);
  const { memory, chrome } = createMockChromeStorage(initial);
  const getStarted = deferred();
  const releaseGet = deferred();

  const remotePayload = syncMerge.extractSyncPayload(initial, 100);
  remotePayload.preferences.network = 'external'; // causes mergedData

  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      getStarted.resolve();
      await releaseGet.promise;
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      return okPutResponse(options, '"etag-2"');
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    const syncPromise = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });
    await getStarted.promise;

    // Locally add bookmark X while GET is in flight
    const addedBookmark = {
      id: 'bookmark-x',
      spaceId: 'work',
      folderId: 'f-1',
      groupId: 'g-1',
      name: 'Bookmark X Added During Sync',
      icon: 'auto',
      color: 'green',
      externalUrl: 'https://new-x.test',
      order: 20,
      createdAt: 200,
      updatedAt: 200,
    };
    await storage.transactNavigation(current => model.saveBookmark(current, addedBookmark));

    // Release GET response
    releaseGet.resolve();
    const res = await syncPromise;
    assert.ok(res.mergedData, 'Expected mergedData from sync');

    // Apply sync result using reconcileSyncResult
    const finalData = await storage.transactNavigation(current =>
      syncMerge.reconcileSyncResult(current, res.mergedData),
    );

    assert.equal(finalData.bookmarks.length, 21, 'Must contain all 20 base bookmarks + new bookmark X');
    const x = finalData.bookmarks.find(b => b.id === 'bookmark-x');
    assert.ok(x, 'Bookmark X must be preserved');
    assert.equal(x.name, 'Bookmark X Added During Sync');
    assert.equal(x.externalUrl, 'https://new-x.test');
    assert.equal(x.spaceId, 'work');
    assert.equal(x.folderId, 'f-1');

    // Verify storage matches
    const stored = memory.get(storage.STORAGE_KEY);
    assert.equal(stored.bookmarks.length, 21);
    assert.ok(stored.bookmarks.some(b => b.id === 'bookmark-x'));
  });
});

test('Case 2: GET 等待期间编辑书签 - 本地修改 A -> B 不被旧快照无条件覆盖，未上传修改不丢弃', async () => {
  const initial = createBaseData(5);
  const { chrome } = createMockChromeStorage(initial);
  const getStarted = deferred();
  const releaseGet = deferred();

  const remotePayload = syncMerge.extractSyncPayload(initial, 100);
  remotePayload.preferences.network = 'external';

  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      getStarted.resolve();
      await releaseGet.promise;
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      return okPutResponse(options, '"etag-2"');
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    const syncPromise = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });
    await getStarted.promise;

    // Locally edit bm-01 name to 'Locally Renamed B' with fresh timestamp
    await storage.transactNavigation(current => {
      const bm = current.bookmarks.find(b => b.id === 'bm-01');
      return model.saveBookmark(current, { ...bm, name: 'Locally Renamed B', updatedAt: 300 });
    });

    releaseGet.resolve();
    const res = await syncPromise;
    assert.ok(res.mergedData);

    const finalData = await storage.transactNavigation(current =>
      syncMerge.reconcileSyncResult(current, res.mergedData),
    );

    const bm1 = finalData.bookmarks.find(b => b.id === 'bm-01');
    assert.equal(bm1.name, 'Locally Renamed B', 'Local edit must not be overwritten by stale remote snapshot');
  });
});

test('Case 3: GET 等待期间删除书签 - X 不得错误复活，删除墓碑保持有效', async () => {
  const initial = createBaseData(5);
  const { chrome } = createMockChromeStorage(initial);
  const getStarted = deferred();
  const releaseGet = deferred();

  // Remote snapshot still contains bm-01
  const remotePayload = syncMerge.extractSyncPayload(initial, 100);
  remotePayload.preferences.network = 'external';

  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      getStarted.resolve();
      await releaseGet.promise;
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      return okPutResponse(options, '"etag-2"');
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    const syncPromise = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });
    await getStarted.promise;

    // Locally delete bm-01 while GET is pending
    await storage.transactNavigation(current => model.removeBookmark(current, 'bm-01'));

    releaseGet.resolve();
    const res = await syncPromise;
    assert.ok(res.mergedData);

    const finalData = await storage.transactNavigation(current =>
      syncMerge.reconcileSyncResult(current, res.mergedData),
    );

    assert.equal(finalData.bookmarks.some(b => b.id === 'bm-01'), false, 'Deleted bookmark must NOT resurrect');
    assert.ok(
      finalData.tombstones?.some(t => t.id === 'bm-01' && t.type === 'bookmark'),
      'Tombstone for bm-01 must remain present',
    );
  });
});

test('Case 4: GET 等待期间新增 Tag - 标签保留，书签 tagId 仍然有效，不产生孤立引用', async () => {
  const initial = createBaseData(5);
  const { chrome } = createMockChromeStorage(initial);
  const getStarted = deferred();
  const releaseGet = deferred();

  const remotePayload = syncMerge.extractSyncPayload(initial, 100);
  remotePayload.preferences.network = 'external';

  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      getStarted.resolve();
      await releaseGet.promise;
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      return okPutResponse(options, '"etag-2"');
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    const syncPromise = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });
    await getStarted.promise;

    // Locally add K8S tag and bind it to bm-01
    await storage.transactNavigation(current => {
      const withTag = model.saveTag(current, { id: 'tag-k8s', spaceId: 'work', name: 'K8S', color: 'blue' });
      const bm = withTag.bookmarks.find(b => b.id === 'bm-01');
      return model.saveBookmark(withTag, { ...bm, tagId: 'tag-k8s', updatedAt: 250 });
    });

    releaseGet.resolve();
    const res = await syncPromise;
    assert.ok(res.mergedData);

    const finalData = await storage.transactNavigation(current =>
      syncMerge.reconcileSyncResult(current, res.mergedData),
    );

    const tag = finalData.tags?.find(t => t.id === 'tag-k8s');
    assert.ok(tag, 'Tag K8S must be retained');
    assert.equal(tag.name, 'K8S');

    const bm1 = finalData.bookmarks.find(b => b.id === 'bm-01');
    assert.equal(bm1.tagId, 'tag-k8s', 'bm-01 must retain tagId reference');
  });
});

test('Case 5: PUT 等待期间本地新增 - X 保留，X 不被错误覆盖，后续同步能够上传 X', async () => {
  const initial = createBaseData(5);
  initial.preferences.theme = 'warm-gray';
  initial.preferences.themeUpdatedAt = 200;
  const { chrome } = createMockChromeStorage(initial);
  const putStarted = deferred();
  const releasePut = deferred();
  const uploadedBodies = [];

  const remotePayload = syncMerge.extractSyncPayload(createBaseData(5), 100);
  remotePayload.preferences.theme = 'ocean-glass';
  remotePayload.preferences.themeUpdatedAt = 100;

  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      const parsed = JSON.parse(options.body);
      uploadedBodies.push(parsed.data);
      putStarted.resolve();
      await releasePut.promise;
      return okPutResponse(options, `"etag-${uploadedBodies.length + 1}"`);
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    const syncPromise = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });
    await putStarted.promise;

    // While PUT of version A is waiting, user adds bookmark X
    const newBookmarkX = {
      id: 'bm-put-new',
      spaceId: 'work',
      folderId: 'f-1',
      groupId: 'g-1',
      name: 'Bookmark Added During PUT',
      icon: 'auto',
      color: 'purple',
      externalUrl: 'https://put-new.test',
      order: 10,
      createdAt: 300,
      updatedAt: 300,
    };
    await storage.transactNavigation(current => model.saveBookmark(current, newBookmarkX));

    // Release the first PUT
    releasePut.resolve();
    const res = await syncPromise;
    assert.ok(res.mergedData);

    // Apply sync result
    const localAfterSync1 = await storage.transactNavigation(current =>
      syncMerge.reconcileSyncResult(current, res.mergedData),
    );

    // X is preserved locally
    assert.ok(localAfterSync1.bookmarks.some(b => b.id === 'bm-put-new'));

    // Now trigger the subsequent sync cycle
    const subsequentSync = await syncWithRemoteServer(testConfig, localAfterSync1, { mode: 'auto' });
    assert.equal(subsequentSync.status, 'success');

    // The second PUT uploaded the payload containing bm-put-new
    assert.ok(uploadedBodies.length >= 2, 'Subsequent sync must trigger another upload');
    const lastUpload = uploadedBodies[uploadedBodies.length - 1];
    assert.ok(
      lastUpload.bookmarks.some(b => b.id === 'bm-put-new'),
      'Second upload payload must include the newly added bookmark',
    );
  });
});

test('Case 6: 多标签页竞争 - 两个页面并发操作，无旧状态回写，无重复 ID', async () => {
  const initial = createBaseData(5);
  const { memory, chrome } = createMockChromeStorage(initial);
  const getStarted = deferred();
  const releaseGet = deferred();

  const remotePayload = syncMerge.extractSyncPayload(initial, 100);
  remotePayload.preferences.network = 'external';

  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      getStarted.resolve();
      await releaseGet.promise;
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      return okPutResponse(options, '"etag-2"');
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    // Tab A starts sync with initial snapshot
    const tabASync = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });
    await getStarted.promise;

    // Tab B adds a bookmark in the shared storage
    await storage.transactNavigation(current => model.saveBookmark(current, {
      id: 'bm-from-tab-b',
      spaceId: 'work',
      folderId: 'f-1',
      groupId: 'g-1',
      name: 'Created by Tab B',
      icon: 'auto',
      color: 'red',
      externalUrl: 'https://tab-b.test',
      order: 9,
      createdAt: 200,
      updatedAt: 200,
    }));

    // Tab A's remote request ends
    releaseGet.resolve();
    const resA = await tabASync;
    assert.ok(resA.mergedData);

    // Tab A applies sync result
    const tabAFinal = await storage.transactNavigation(current =>
      syncMerge.reconcileSyncResult(current, resA.mergedData),
    );

    // Check shared storage
    const stored = memory.get(storage.STORAGE_KEY);
    assert.ok(stored.bookmarks.some(b => b.id === 'bm-from-tab-b'), 'Tab B bookmark must not be lost');
    assert.equal(stored.bookmarks.length, 6);

    // Check no duplicate IDs
    const ids = stored.bookmarks.map(b => b.id);
    assert.equal(new Set(ids).size, ids.length, 'No duplicate bookmark IDs');
  });
});

test('Case 7: 同步失败 (401, 409, 412, 500, 网络超时) - 已提交的本地数据不丢失，错误状态正确反馈', async () => {
  const initial = createBaseData(5);
  const failureStatuses = [401, 409, 412, 500, 'network_error'];

  for (const fail of failureStatuses) {
    const { memory, chrome } = createMockChromeStorage(initial);
    const customFetch = async () => {
      if (fail === 'network_error') throw new TypeError('Failed to fetch');
      return new Response('Error', { status: typeof fail === 'number' ? fail : 500 });
    };

    await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
      // Locally add a bookmark
      await storage.transactNavigation(current => model.saveBookmark(current, {
        id: `bm-fail-test-${fail}`,
        spaceId: 'work',
        folderId: 'f-1',
        groupId: 'g-1',
        name: `Bookmark during ${fail}`,
        icon: 'auto',
        color: 'gray',
        externalUrl: 'https://fail.test',
        order: 8,
        createdAt: 200,
        updatedAt: 200,
      }));

      const currentBeforeSync = memory.get(storage.STORAGE_KEY);
      assert.ok(currentBeforeSync.bookmarks.some(b => b.id === `bm-fail-test-${fail}`));

      // Sync fails
      await assert.rejects(async () => {
        await syncWithRemoteServer(testConfig, currentBeforeSync, { mode: 'auto' });
      });

      // App error handler records status but never overwrites local storage
      const currentAfterSync = memory.get(storage.STORAGE_KEY);
      assert.ok(
        currentAfterSync.bookmarks.some(b => b.id === `bm-fail-test-${fail}`),
        `Local bookmark must not be lost after sync failure ${fail}`,
      );
      assert.equal(currentAfterSync.bookmarks.length, 6);
    });
  }
});

test('Case 8: 重叠同步 - 自动同步与手动同步并发，不出现迟到结果回滚，本地新增完整保留', async () => {
  const initial = createBaseData(5);
  const { memory, chrome } = createMockChromeStorage(initial);

  const getARelease = deferred();
  const getBRelease = deferred();

  const remotePayload = syncMerge.extractSyncPayload(initial, 100);
  remotePayload.preferences.network = 'external';

  let callCount = 0;
  const customFetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      callCount++;
      const currentCall = callCount;
      if (currentCall === 1) {
        // Auto sync A
        await getARelease.promise;
      } else {
        // Manual sync B
        await getBRelease.promise;
      }
      return new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { ETag: '"etag-1"' },
      });
    }
    if (method === 'PUT') {
      return okPutResponse(options, '"etag-2"');
    }
    return new Response(null, { status: 405 });
  };

  await withGlobals({ chrome, navigator: {}, fetch: customFetch }, async () => {
    // 1. Auto-sync A starts
    const syncA = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });

    // 2. Manual sync B starts
    const syncB = syncWithRemoteServer(testConfig, initial, { mode: 'auto' });

    // 3. User adds bookmark C
    await storage.transactNavigation(current => model.saveBookmark(current, {
      id: 'bm-overlap-c',
      spaceId: 'work',
      folderId: 'f-1',
      groupId: 'g-1',
      name: 'Bookmark C Concurrent Addition',
      icon: 'auto',
      color: 'orange',
      externalUrl: 'https://overlap.test',
      order: 11,
      createdAt: 250,
      updatedAt: 250,
    }));

    // Network finishes out of order: B finishes before A
    getBRelease.resolve();
    const resB = await syncB;
    await storage.transactNavigation(current => syncMerge.reconcileSyncResult(current, resB.mergedData));

    // Later, A finishes
    getARelease.resolve();
    const resA = await syncA;
    await storage.transactNavigation(current => syncMerge.reconcileSyncResult(current, resA.mergedData));

    const finalStored = memory.get(storage.STORAGE_KEY);
    assert.ok(
      finalStored.bookmarks.some(b => b.id === 'bm-overlap-c'),
      'Bookmark C must survive out-of-order overlapping sync completion',
    );
    assert.equal(finalStored.bookmarks.length, 6);
  });
});
