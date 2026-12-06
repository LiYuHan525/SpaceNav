import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialData, migrateData, reorderBookmark, reorderGroup } from '../.test-build/model.js';
import { initializeNavigation, STORAGE_KEY, transactNavigation } from '../.test-build/storage.js';

import * as syncMerge from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);

function sortData() {
  return migrateData({
    version: 2,
    spaces: [{ id: 'work', name: 'Work', icon: 'work', view: 'inherit' }],
    folders: [],
    groups: [
      { id: 'g-a', spaceId: 'work', folderId: null, name: 'A', order: 0, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100 },
      { id: 'g-b', spaceId: 'work', folderId: null, name: 'B', order: 1, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100 },
      { id: 'g-c', spaceId: 'work', folderId: null, name: 'C', order: 2, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100 },
    ],
    bookmarks: ['a', 'b', 'c'].map((id, order) => ({
      id,
      spaceId: 'work',
      folderId: null,
      groupId: null,
      name: id,
      icon: 'auto',
      color: 'blue',
      externalUrl: `https://${id}.example.test`,
      order,
      createdAt: 10,
      updatedAt: 100,
    })),
    preferences: {
      globalView: 'grid',
      network: 'internal',
      spaceId: 'work',
      selectedFolders: { work: null },
      folderViews: {},
      ungroupedCollapsed: {},
    },
  });
}

const idsInOrder = items => [...items]
  .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
  .map(item => item.id);

function response(status, body, etag = null) {
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: status === 201 ? 'Created' : 'OK',
    headers: { get: name => name.toLowerCase() === 'etag' ? etag : null },
    json: async () => structuredClone(body),
  };
}

async function withRemote(initialPayload, run) {
  const originalFetch = globalThis.fetch;
  let remotePayload = structuredClone(initialPayload);
  let putCount = 0;
  globalThis.fetch = async (_input, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET') {
      return remotePayload
        ? response(200, remotePayload, `"remote-${putCount}"`)
        : response(404, { error: 'not found' });
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);
      remotePayload = body.data;
      putCount += 1;
      return response(200, { ok: true, data: remotePayload, etag: `"remote-${putCount}"`, merged: false }, `"remote-${putCount}"`);
    }
    throw new Error(`Unexpected HTTP method: ${method}`);
  };

  try {
    return await run({
      get payload() { return structuredClone(remotePayload); },
      get putCount() { return putCount; },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const syncTest = (name, run) => test(name, { concurrency: false }, run);
const config = {
  serverUrl: 'https://nav.example.test',
  username: 'test-user',
  token: 'test-token',
  autoSync: false,
};

syncTest('auto sync merges a sort from a pristine local seed over stale remote order', async () => {
  const remoteBase = sortData();
  const localBase = structuredClone(remoteBase);
  assert.equal(localBase.preferences.updatedAt, undefined);

  const localSorted = reorderBookmark(
    reorderGroup(localBase, 'g-a', 'g-c'),
    'a',
    'c',
  );
  assert.ok(localSorted.preferences.updatedAt > 0, 'a real sort marks the local data as modified');
  assert.deepEqual(idsInOrder(localSorted.groups), ['g-b', 'g-a', 'g-c']);
  assert.deepEqual(idsInOrder(localSorted.bookmarks), ['b', 'a', 'c']);

  const staleRemote = syncMerge.extractSyncPayload(remoteBase, 200);
  await withRemote(staleRemote, async server => {
    const result = await syncWithRemoteServer(config, localSorted, { mode: 'auto' });

    assert.equal(result.action, 'merged', 'the first-sync pristine-local path must not pull over a local sort');
    assert.ok(result.mergedData);
    assert.equal(server.putCount, 1);
    assert.deepEqual(idsInOrder(result.mergedData.groups), ['g-b', 'g-a', 'g-c']);
    assert.deepEqual(idsInOrder(result.mergedData.bookmarks), ['b', 'a', 'c']);
    assert.deepEqual(idsInOrder(server.payload.groups), ['g-b', 'g-a', 'g-c']);
    assert.deepEqual(idsInOrder(server.payload.bookmarks), ['b', 'a', 'c']);
  });
});

syncTest('a second pristine device pulls the synced group and bookmark order', async () => {
  const secondDevice = sortData();
  const firstDevice = reorderBookmark(
    reorderGroup(structuredClone(secondDevice), 'g-a', 'g-c'),
    'a',
    'c',
  );
  const uploaded = syncMerge.extractSyncPayload(firstDevice, 500);

  await withRemote(uploaded, async () => {
    const result = await syncWithRemoteServer(config, secondDevice, { mode: 'auto' });

    assert.equal(result.action, 'pulled');
    assert.ok(result.mergedData);
    assert.deepEqual(idsInOrder(result.mergedData.groups), ['g-b', 'g-a', 'g-c']);
    assert.deepEqual(idsInOrder(result.mergedData.bookmarks), ['b', 'a', 'c']);
  });
});

syncTest('same-clock successive reorders remain newer as one container when smart-merging', () => {
  const originalNow = Date.now;
  Date.now = () => 1234;
  try {
    const base = sortData();
    const firstGroups = reorderGroup(base, 'g-a', 'g-c');
    const secondGroups = reorderGroup(firstGroups, 'g-c', 'g-b');
    const firstBookmarks = reorderBookmark(base, 'a', 'c');
    const secondBookmarks = reorderBookmark(firstBookmarks, 'c', 'b');

    assert.ok(secondGroups.preferences.updatedAt > firstGroups.preferences.updatedAt);
    assert.ok(secondBookmarks.preferences.updatedAt > firstBookmarks.preferences.updatedAt);
    assert.equal(new Set(secondGroups.groups.map(group => group.updatedAt)).size, 1);
    assert.equal(new Set(secondBookmarks.bookmarks.map(bookmark => bookmark.updatedAt)).size, 1);
    assert.ok(secondGroups.groups[0].updatedAt > firstGroups.groups[0].updatedAt);
    assert.ok(secondBookmarks.bookmarks[0].updatedAt > firstBookmarks.bookmarks[0].updatedAt);

    const staleRemote = syncMerge.extractSyncPayload(base, 100);
    const mergedGroups = syncMerge.smartMerge(secondGroups, staleRemote);
    const mergedBookmarks = syncMerge.smartMerge(secondBookmarks, staleRemote);
    assert.deepEqual(idsInOrder(mergedGroups.groups), ['g-c', 'g-b', 'g-a']);
    assert.deepEqual(idsInOrder(mergedBookmarks.bookmarks), ['c', 'b', 'a']);
  } finally {
    Date.now = originalNow;
  }
});

serialTest('already-correct sort drops preserve object identity and the modification timestamp', () => {
  const data = sortData();
  assert.equal(data.preferences.updatedAt, undefined);
  assert.strictEqual(reorderGroup(data, 'g-b', 'g-c'), data);
  assert.strictEqual(reorderBookmark(data, 'b', 'c'), data);
  assert.equal(data.preferences.updatedAt, undefined);
});

function withGlobals(values, run) {
  const originals = new Map();
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    originals.set(key, descriptor);
    Object.defineProperty(globalThis, key, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      writable: true,
      value,
    });
  }
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    });
}

function extensionStorage(initial) {
  let value = initial === undefined ? undefined : structuredClone(initial);
  const calls = { get: [], set: [] };
  const chrome = {
    runtime: { id: 'spacenav-sort-sync-test' },
    storage: {
      local: {
        async get(keys) {
          calls.get.push(keys);
          return value === undefined ? {} : { [STORAGE_KEY]: structuredClone(value) };
        },
        async set(items) {
          calls.set.push(structuredClone(items));
          value = structuredClone(items[STORAGE_KEY]);
        },
      },
    },
  };
  return { chrome, calls, read: () => value === undefined ? undefined : structuredClone(value) };
}

serialTest('skipUnchanged avoids a no-op write while initialization still persists the seed', async () => {
  const api = extensionStorage();
  const navigatorMock = {
    locks: {
      request(_name, _options, work) { return Promise.resolve(work()); },
    },
  };

  await withGlobals({ chrome: api.chrome, navigator: navigatorMock }, async () => {
    await transactNavigation(current => current, { skipUnchanged: true });
    assert.equal(api.calls.set.length, 0);

    await initializeNavigation();
    assert.equal(api.calls.set.length, 1);
    assert.deepEqual(api.read(), createInitialData());
  });
});

serialTest('replaying an already-committed drag sort produces no additional storage write', async () => {
  const api = extensionStorage(sortData());
  const navigatorMock = { locks: { request(_name, _options, work) { return Promise.resolve(work()); } } };
  await withGlobals({ chrome: api.chrome, navigator: navigatorMock }, async () => {
    const sorted = await transactNavigation(current => reorderBookmark(current, 'a', 'c', 'after'), { skipUnchanged: true });
    assert.equal(api.calls.set.length, 1);
    assert.deepEqual(idsInOrder(sorted.bookmarks), ['b', 'c', 'a']);

    // The transaction reloads/migrates storage before replaying the action. An
    // identical target must remain a no-op even with fresh object references.
    const replayed = await transactNavigation(current => reorderBookmark(current, 'a', 'c', 'after'), { skipUnchanged: true });
    assert.equal(api.calls.set.length, 1);
    assert.deepEqual(replayed, sorted);

    const groupsSorted = await transactNavigation(current => reorderGroup(current, 'g-a', 'g-c', 'after'), { skipUnchanged: true });
    assert.equal(api.calls.set.length, 2);
    assert.deepEqual(idsInOrder(groupsSorted.groups), ['g-b', 'g-c', 'g-a']);
    const groupsReplayed = await transactNavigation(current => reorderGroup(current, 'g-a', 'g-c', 'after'), { skipUnchanged: true });
    assert.equal(api.calls.set.length, 2);
    assert.deepEqual(groupsReplayed, groupsSorted);
    assert.deepEqual(groupsReplayed.bookmarks, sorted.bookmarks);
  });
});
