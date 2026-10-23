import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeNavigation, loadNavigation, STORAGE_KEY, transactNavigation } from '../.test-build/storage.js';
import { createInitialData } from '../.test-build/model.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

async function withGlobals(values, run) {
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
  try {
    return await run();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

function sharedLocks() {
  const tails = new Map();
  const requests = [];
  return {
    requests,
    request(name, options, callback) {
      requests.push({ name, options });
      const previous = tails.get(name) ?? Promise.resolve();
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const tail = previous.catch(() => undefined).then(() => gate);
      tails.set(name, tail);
      return previous.catch(() => undefined)
        .then(() => callback({ name }))
        .finally(() => {
          release();
          if (tails.get(name) === tail) tails.delete(name);
        });
    },
  };
}

function extensionStorage(initial, beforeSet = async () => {}, legacyKeys = false) {
  const listeners = new Set();
  const calls = { get: [], set: [] };
  let value = initial === undefined ? undefined : clone(initial);
  let legacy = legacyKeys;
  const chrome = {
    runtime: { id: 'spacenav-test' },
    storage: {
      local: {
        async get(keys) {
          calls.get.push(keys);
          if (legacy) return clone(value);
          return value === undefined ? {} : { [STORAGE_KEY]: clone(value) };
        },
        async set(items) {
          calls.set.push(clone(items));
          await beforeSet(items, calls.set.length);
          const previous = value;
          value = clone(items[STORAGE_KEY]);
          legacy = false;
          const changes = { [STORAGE_KEY]: { oldValue: clone(previous), newValue: clone(value) } };
          for (const listener of listeners) listener(changes, 'local');
        },
      },
      onChanged: {
        addListener(listener) { listeners.add(listener); },
        removeListener(listener) { listeners.delete(listener); },
      },
    },
  };
  return { chrome, calls, read: () => value === undefined ? undefined : clone(value) };
}

serialTest('initialization persists the default seed through one locked write', async () => {
  const api = extensionStorage();
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const initialized = await initializeNavigation();
    assert.deepEqual(clone(initialized), clone(createInitialData()));
  });

  assert.deepEqual(api.read(), clone(createInitialData()));
  assert.equal(api.calls.set.length, 1);
  assert.deepEqual(locks.requests.map((request) => request.name), ['spacenav:navigation-data']);
});

serialTest('initialization persists a migrated legacy payload under the shared lock', async () => {
  const legacy = {
    spaces: [{ id: 'work', name: 'Work', icon: 'work' }],
    folders: [],
    bookmarks: [{
      id: 'legacy-bookmark', spaceId: 'work', folderId: null,
      name: 'Legacy', icon: 'L', color: 'blue', url: 'https://example.com',
    }],
  };
  const api = extensionStorage(legacy, async () => {}, true);
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const initialized = await initializeNavigation();
    assert.equal(initialized.version, 2);
    assert.equal(initialized.bookmarks[0].internalUrl, 'https://example.com');
    assert.equal(initialized.bookmarks[0].externalUrl, 'https://example.com');
  });

  assert.equal(api.calls.set.length, 1);
  assert.equal(api.read().version, 2);
  assert.equal(api.read().bookmarks[0].id, 'legacy-bookmark');
});

serialTest('initialization and a concurrent update serialize around a deferred read', async () => {
  const api = extensionStorage(createInitialData());
  const getStarted = deferred();
  const releaseGet = deferred();
  const originalGet = api.chrome.storage.local.get.bind(api.chrome.storage.local);
  let delay = true;
  api.chrome.storage.local.get = async (keys) => {
    if (delay) {
      delay = false;
      getStarted.resolve();
      await releaseGet.promise;
    }
    return originalGet(keys);
  };
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const initialize = initializeNavigation();
    await getStarted.promise;
    const concurrentUpdate = transactNavigation((current) => ({
      ...current,
      preferences: { ...current.preferences, network: 'external' },
    }));
    await Promise.resolve();
    assert.equal(api.calls.set.length, 0, 'the initializer has not finished its read');

    releaseGet.resolve();
    await Promise.all([initialize, concurrentUpdate]);
    assert.equal((await loadNavigation()).preferences.network, 'external');
  });

  assert.equal(api.calls.set.length, 2);
});

serialTest('initialization rejects future payloads without writing a seed over them', async () => {
  const future = { version: 99, spaces: [], folders: [], groups: [], bookmarks: [], preferences: {} };
  const api = extensionStorage(future);
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    await assert.rejects(initializeNavigation(), /数据版本较新/);
  });

  assert.equal(api.calls.set.length, 0);
});

serialTest('concurrent tabs serialize a delayed save and rebase the next action on its result', async () => {
  const startedFirstSave = deferred();
  const releaseFirstSave = deferred();
  const api = extensionStorage(createInitialData(), async (_items, sequence) => {
    if (sequence === 1) {
      startedFirstSave.resolve();
      await releaseFirstSave.promise;
    }
  });
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const first = transactNavigation((current) => ({
      ...current,
      preferences: { ...current.preferences, globalView: 'list' },
    }));
    await startedFirstSave.promise;

    const second = transactNavigation((current) => ({
      ...current,
      preferences: { ...current.preferences, network: 'external' },
    }));
    await Promise.resolve();
    assert.equal(api.calls.get.length, 1, 'the second context must wait before reading');

    releaseFirstSave.resolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult.preferences.globalView, 'list');
    assert.equal(secondResult.preferences.globalView, 'list');
    assert.equal(secondResult.preferences.network, 'external');
    assert.equal((await loadNavigation()).preferences.network, 'external');
  });

  assert.equal(api.calls.set.length, 2);
  assert.deepEqual(locks.requests.map((request) => request.name), [
    'spacenav:navigation-data',
    'spacenav:navigation-data',
    'spacenav:navigation-data',
  ]);
});

serialTest('rapid independent actions retain every committed preference update', async () => {
  const api = extensionStorage(createInitialData());
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const updates = await Promise.all([
      transactNavigation((current) => ({
        ...current,
        preferences: { ...current.preferences, globalView: 'list' },
      })),
      transactNavigation((current) => ({
        ...current,
        preferences: { ...current.preferences, network: 'external' },
      })),
      transactNavigation((current) => ({
        ...current,
        preferences: { ...current.preferences, spaceId: 'life' },
      })),
    ]);

    assert.equal(updates.at(-1).preferences.globalView, 'list');
    assert.equal(updates.at(-1).preferences.network, 'external');
    assert.equal(updates.at(-1).preferences.spaceId, 'life');
    const stored = await loadNavigation();
    assert.equal(stored.preferences.globalView, 'list');
    assert.equal(stored.preferences.network, 'external');
    assert.equal(stored.preferences.spaceId, 'life');
  });
});

serialTest('failed transactions reject so callers can keep and retry their pending action', async () => {
  const failure = new Error('quota exceeded');
  let fail = true;
  const api = extensionStorage(createInitialData(), async () => {
    if (fail) throw failure;
  });
  const locks = sharedLocks();
  const update = (current) => ({
    ...current,
    preferences: { ...current.preferences, network: 'external' },
  });

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    await assert.rejects(transactNavigation(update), (reason) => reason === failure);
    fail = false;
    const retried = await transactNavigation(update);
    assert.equal(retried.preferences.network, 'external');
    assert.equal((await loadNavigation()).preferences.network, 'external');
  });
});
