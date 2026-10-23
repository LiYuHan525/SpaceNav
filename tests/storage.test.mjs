import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY, loadNavigation, saveNavigation, subscribeNavigation } from '../.test-build/storage.js';
import { createInitialData } from '../.test-build/model.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);
const jsonClone = (value) => JSON.parse(JSON.stringify(value));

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

function extensionMocks({ get = async () => ({}), set = async () => {} } = {}) {
  const listeners = new Set();
  const calls = { get: [], set: [], added: [], removed: [] };
  const chrome = {
    runtime: {
      id: 'test-extension-id',
      getURL(path) { return `chrome-extension://test-extension-id/${path}`; },
    },
    storage: {
      local: {
        async get(keys) { calls.get.push(keys); return get(keys); },
        async set(items) { calls.set.push(items); return set(items); },
      },
      onChanged: {
        addListener(listener) { calls.added.push(listener); listeners.add(listener); },
        removeListener(listener) { calls.removed.push(listener); listeners.delete(listener); },
      },
    },
  };
  return { chrome, calls, listeners };
}

function memoryStorage(initialValue = null, setItem = undefined) {
  let value = initialValue;
  const calls = { get: [], set: [] };
  return {
    calls,
    storage: {
      getItem(key) { calls.get.push(key); return value; },
      setItem(key, nextValue) {
        calls.set.push([key, nextValue]);
        if (setItem) return setItem(key, nextValue);
        value = nextValue;
      },
    },
  };
}

serialTest('loads and saves the existing v2 payload through extension storage', async () => {
  const expected = createInitialData();
  const api = extensionMocks({ get: async () => ({ [STORAGE_KEY]: expected }) });

  await withGlobals({ chrome: api.chrome }, async () => {
    const actual = await loadNavigation();
    assert.deepEqual(actual, expected);
    await saveNavigation(actual);
  });

  assert.deepEqual(api.calls.get, [[STORAGE_KEY, 'spaces', 'folders', 'bookmarks', 'views', 'spaceId', 'selectedFolders', 'network']]);
  assert.deepEqual(api.calls.set, [{ [STORAGE_KEY]: expected }]);
});

serialTest('migrates legacy split extension keys and preference keys', async () => {
  const legacy = {
    spaces: [
      { id: 'work', name: 'Work', icon: 'work' },
      { id: 'life', name: 'Life', icon: 'home' },
    ],
    folders: [{ id: 'dev', spaceId: 'work', name: 'Development' }],
    bookmarks: [{
      id: 'legacy-bookmark', spaceId: 'work', folderId: 'dev', groupId: 'old-group',
      name: 'Legacy', icon: 'L', color: 'blue', url: 'https://example.com',
    }],
    views: { 'work:dev': 'list' },
    spaceId: 'life',
    selectedFolders: { work: 'dev', life: null },
    network: 'external',
  };
  const api = extensionMocks({ get: async () => legacy });

  const data = await withGlobals({ chrome: api.chrome }, () => loadNavigation());

  assert.equal(data.version, 2);
  assert.deepEqual(data.spaces.map((item) => item.id), ['work', 'life']);
  assert.equal(data.bookmarks[0].id, 'legacy-bookmark');
  assert.equal(data.bookmarks[0].groupId, null);
  assert.equal(data.bookmarks[0].internalUrl, 'https://example.com');
  assert.equal(data.bookmarks[0].externalUrl, 'https://example.com');
  assert.equal(data.preferences.spaceId, 'life');
  assert.equal(data.preferences.selectedFolders.work, 'dev');
  assert.equal(data.preferences.folderViews['work:dev'], 'list');
  assert.equal(data.preferences.network, 'external');
  assert.deepEqual(api.calls.set, []);
});

serialTest('propagates extension storage read failures without writing a fallback', async () => {
  const failure = new Error('storage read failed');
  const api = extensionMocks({
    get: async () => { throw failure; },
    set: async () => { throw new Error('unexpected write'); },
  });

  await withGlobals({ chrome: api.chrome }, async () => {
    await assert.rejects(loadNavigation(), (reason) => reason === failure);
  });

  assert.deepEqual(api.calls.set, []);
});

serialTest('rejects a future extension payload without overwriting it', async () => {
  const future = { version: 99, spaces: [], folders: [], groups: [], bookmarks: [], preferences: {} };
  const api = extensionMocks({ get: async () => ({ [STORAGE_KEY]: future }) });

  await withGlobals({ chrome: api.chrome }, async () => {
    await assert.rejects(loadNavigation(), Error);
  });

  assert.deepEqual(api.calls.set, []);
});

serialTest('round-trips data through the localStorage fallback', async () => {
  const mock = memoryStorage();
  await withGlobals({ chrome: undefined, localStorage: mock.storage }, async () => {
    const initial = await loadNavigation();
    assert.equal(initial.version, 2);
    await saveNavigation(initial);
    const loaded = await loadNavigation();
    assert.deepEqual(jsonClone(loaded), jsonClone(initial));
  });

  assert.deepEqual(mock.calls.get, [STORAGE_KEY, STORAGE_KEY]);
  assert.equal(mock.calls.set.length, 1);
  assert.equal(mock.calls.set[0][0], STORAGE_KEY);
  assert.deepEqual(JSON.parse(mock.calls.set[0][1]), jsonClone(createInitialData()));
});

serialTest('propagates localStorage quota failures', async () => {
  const quotaError = new Error('quota exceeded');
  quotaError.name = 'QuotaExceededError';
  const mock = memoryStorage(null, () => { throw quotaError; });

  await withGlobals({ chrome: undefined, localStorage: mock.storage }, async () => {
    await assert.rejects(saveNavigation(createInitialData()), (reason) => reason === quotaError);
  });

  assert.equal(mock.calls.set.length, 1);
  assert.equal(mock.calls.set[0][0], STORAGE_KEY);
});

serialTest('subscribes to local extension changes and removes the same listener on cleanup', async () => {
  const api = extensionMocks();
  const received = [];
  const changed = { version: 2, id: 'external-update' };

  await withGlobals({ chrome: api.chrome }, async () => {
    const unsubscribe = subscribeNavigation((value) => received.push(value));
    assert.equal(api.listeners.size, 1);
    const listener = [...api.listeners][0];

    listener({ [STORAGE_KEY]: { newValue: changed } }, 'sync');
    listener({ otherKey: { newValue: changed } }, 'local');
    listener({ [STORAGE_KEY]: { newValue: null } }, 'local');
    assert.deepEqual(received, [null]);

    listener({ [STORAGE_KEY]: { newValue: changed } }, 'local');
    assert.deepEqual(received, [null, changed]);
    unsubscribe();
  });

  assert.equal(api.listeners.size, 0);
  assert.equal(api.calls.added.length, 1);
  assert.deepEqual(api.calls.removed, api.calls.added);
});
