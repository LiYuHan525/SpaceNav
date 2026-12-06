import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as pinyinIndex from '../.test-build/pinyinIndex.js';
import * as persistedIndex from '../.test-build/pinyinIndexStorage.js';
import * as storage from '../.test-build/storage.js';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { extractSyncPayload } from '../.test-build/syncMerge.js';
import { searchBookmarks } from '../.test-build/search.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function deferred() {
  let resolve, reject;
  const promise = new Promise((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

function nativeMockLocks() {
  const tails = new Map();
  const requests = [];
  return {
    requests,
    request(name, options, callback) {
      requests.push({ name, options });
      const previous = tails.get(name) ?? Promise.resolve();
      let release;
      const gate = new Promise(resolve => { release = resolve; });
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

function extensionStorage(data, options = {}) {
  const values = { [storage.STORAGE_KEY]: clone(data), ...(options.initialValues ?? {}) };
  const listeners = new Set();
  const calls = { get: [], set: [], added: [], removed: [] };
  const chrome = {
    runtime: { id: 'pinyin-persistence-test' },
    storage: {
      local: {
        async get(keys) {
          calls.get.push(clone(keys));
          await options.beforeGet?.(keys, calls.get.length);
          const requested = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(values);
          const result = {};
          for (const key of requested) if (key in values) result[key] = clone(values[key]);
          return result;
        },
        async set(items) {
          calls.set.push(clone(items));
          await options.beforeSet?.(items, calls.set.length);
          const changes = {};
          for (const [key, value] of Object.entries(items)) {
            const oldValue = clone(values[key]);
            values[key] = clone(value);
            changes[key] = { ...(oldValue !== undefined ? { oldValue } : {}), newValue: clone(value) };
          }
          for (const listener of listeners) listener(changes, 'local');
        },
      },
      onChanged: {
        addListener(listener) { calls.added.push(listener); listeners.add(listener); },
        removeListener(listener) { calls.removed.push(listener); listeners.delete(listener); },
      },
    },
  };
  return {
    chrome,
    calls,
    listeners,
    read: key => clone(values[key]),
  };
}

function bookmark(id, name, options = {}) {
  return {
    id,
    spaceId: options.spaceId ?? 'work',
    folderId: options.folderId ?? null,
    name,
    icon: 'auto',
    color: 'blue',
    externalUrl: options.externalUrl ?? 'https://unit.test/first',
    order: options.order ?? 0,
    ...(options.tagId !== undefined ? { tagId: options.tagId } : {}),
  };
}

function navData(bookmarks) {
  return migrateData({ ...createInitialData(), bookmarks });
}

function generatedEntry(name) {
  const known = { '甲': 'jia', '乙': 'yi', '丙': 'bing', '丁': 'ding', '新甲': 'xinjia', '新乙': 'xinyi' };
  const fullPinyin = known[name] ?? 'mingcheng';
  return {
    sourceName: name,
    normalizedName: name.toLowerCase(),
    fullPinyin,
    initials: fullPinyin[0],
    syllableOffsets: fullPinyin ? [0] : [],
  };
}

function mockedPinyinModule({ loadPinyinModule = async () => {}, indexBookmarkName = generatedEntry } = {}) {
  let loads = 0;
  const generated = [];
  return {
    dependency: {
      async loadPinyinModule() { loads++; return loadPinyinModule(); },
      indexBookmarkName(name) { generated.push(name); return indexBookmarkName(name); },
    },
    get loads() { return loads; },
    generated,
  };
}

function loadPinyinStorage(generator) {
  const source = readFileSync(new URL('../src/pinyinIndexStorage.ts', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const dependencies = {
    './pinyinIndex.js': pinyinIndex,
    './pinyinGenerator.js': generator,
    './storage.js': storage,
  };
  new Function('require', 'module', 'exports', output)(name => {
    assert.ok(name in dependencies, `unexpected import: ${name}`);
    return dependencies[name];
  }, module, module.exports);
  return module.exports;
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setImmediate(resolve));
  }
}

function lockNames(locks) {
  return locks.requests.map(request => request.name);
}

serialTest('a missing cache is generated and persisted under the real Nav snapshot lock', async () => {
  const item = bookmark('cache-a', '甲');
  const originalNav = navData([item]);
  const api = extensionStorage(originalNav);
  const locks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const index = await indexModule.refreshPinyinIndex([item]);
    assert.deepEqual(index.get(pinyinIndex.bookmarkSearchKey(item)), generatedEntry(item.name));
    assert.deepEqual(api.read(storage.STORAGE_KEY), clone(originalNav));
  });

  const stored = api.read(persistedIndex.PINYIN_INDEX_KEY);
  assert.equal(stored.version, persistedIndex.PINYIN_INDEX_VERSION);
  assert.deepEqual(Object.keys(stored.entries), [pinyinIndex.bookmarkSearchKey(item)]);
  assert.equal(generator.loads, 1);
  assert.deepEqual(generator.generated, ['甲']);
  assert.deepEqual(api.calls.set.map(Object.keys), [[persistedIndex.PINYIN_INDEX_KEY]]);
  assert.deepEqual(lockNames(locks), ['spacenav:navigation-data']);
});

serialTest('a complete cache is read once, reused after URL/tag/order changes, and searches stay in memory', async () => {
  const item = bookmark('cache-full', '甲');
  const key = pinyinIndex.bookmarkSearchKey(item);
  const cached = persistedIndex.serializePinyinIndex(new Map([[key, generatedEntry(item.name)]]));
  const api = extensionStorage(navData([item]), { initialValues: { [persistedIndex.PINYIN_INDEX_KEY]: cached } });
  const locks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const restored = await indexModule.refreshPinyinIndex([item]);
    const editedNonNameFields = { ...item, externalUrl: 'https://unit.test/second', tagId: 'tag-1', order: 9 };
    const reused = await indexModule.refreshPinyinIndex([editedNonNameFields]);
    assert.deepEqual(reused.get(key), restored.get(key));

    const readsBeforeSearch = api.calls.get.length;
    const hits = searchBookmarks([editedNonNameFields], {
      query: 'jia', scope: 'space', spaceId: item.spaceId, folderId: null, index: reused,
    });
    assert.deepEqual(hits.map(value => value.id), [item.id]);
    assert.equal(api.calls.get.length, readsBeforeSearch, 'queries do not read extension storage');
  });

  assert.equal(generator.loads, 0, 'a complete cache does not load the pinyin generator');
  assert.deepEqual(generator.generated, []);
  assert.deepEqual(api.calls.set, []);
  assert.deepEqual(lockNames(locks), []);
});

serialTest('cache validation accepts offset zero and rejects malformed entries and old versions', async () => {
  const item = bookmark('cache-validation', '甲');
  const key = pinyinIndex.bookmarkSearchKey(item);
  const valid = generatedEntry(item.name); // Its first syllable boundary is offset 0.
  const validStored = persistedIndex.serializePinyinIndex(new Map([[key, valid]]));
  assert.equal(validStored.entries[key].syllableOffsets[0], 0);
  assert.equal(persistedIndex.decodePinyinIndex(validStored, [item]).size, 1);

  const malformed = persistedIndex.serializePinyinIndex(new Map([[key, { ...valid, syllableOffsets: [-1] }]]));
  assert.equal(persistedIndex.decodePinyinIndex(malformed, [item]).size, 0);
  const wrongVersion = { ...validStored, version: persistedIndex.PINYIN_INDEX_VERSION + 1 };
  assert.equal(persistedIndex.decodePinyinIndex(wrongVersion, [item]).size, 0);

  const api = extensionStorage(navData([item]), { initialValues: { [persistedIndex.PINYIN_INDEX_KEY]: malformed } });
  const locks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);
  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const repaired = await indexModule.refreshPinyinIndex([item]);
    assert.equal(repaired.get(key).sourceName, item.name);
  });
  assert.equal(persistedIndex.decodePinyinIndex(api.read(persistedIndex.PINYIN_INDEX_KEY), [item]).size, 1);
  assert.deepEqual(generator.generated, ['甲']);
});

serialTest('deleted bookmarks are pruned and equal IDs in separate spaces use separate cache keys', async () => {
  const kept = bookmark('kept', '甲');
  const deleted = bookmark('deleted', '乙');
  const keptKey = pinyinIndex.bookmarkSearchKey(kept);
  const deletedKey = pinyinIndex.bookmarkSearchKey(deleted);
  const initialCache = persistedIndex.serializePinyinIndex(new Map([
    [keptKey, generatedEntry(kept.name)],
    [deletedKey, generatedEntry(deleted.name)],
  ]));
  const api = extensionStorage(navData([kept]), { initialValues: { [persistedIndex.PINYIN_INDEX_KEY]: initialCache } });
  const locks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    await indexModule.refreshPinyinIndex([kept]);
  });
  const pruned = api.read(persistedIndex.PINYIN_INDEX_KEY);
  assert.deepEqual(Object.keys(pruned.entries), [keptKey]);
  assert.deepEqual(generator.generated, []);

  const sameIdA = bookmark('shared-id', '甲', { spaceId: 'space-a' });
  const sameIdB = bookmark('shared-id', '乙', { spaceId: 'space-b' });
  const keyA = pinyinIndex.bookmarkSearchKey(sameIdA);
  const keyB = pinyinIndex.bookmarkSearchKey(sameIdB);
  assert.notEqual(keyA, keyB);
  const multiSpace = persistedIndex.serializePinyinIndex(new Map([
    [keyA, generatedEntry(sameIdA.name)],
    [keyB, generatedEntry(sameIdB.name)],
  ]));
  const decoded = persistedIndex.decodePinyinIndex(multiSpace, [sameIdA, sameIdB]);
  assert.equal(decoded.size, 2);
  assert.equal(decoded.get(keyA).sourceName, sameIdA.name);
  assert.equal(decoded.get(keyB).sourceName, sameIdB.name);
});

serialTest('cache writes do not notify navigation subscribers, alter NavData, or enter WebDAV payloads', async () => {
  const item = bookmark('isolated', '甲');
  const originalNav = navData([item]);
  const config = { serverUrl: 'https://dav.test/', username: 'u', password: 'p', autoSync: true };
  const status = { lastSyncTime: 123, status: 'idle', message: 'idle' };
  const api = extensionStorage(originalNav, { initialValues: {
    spaceNavWebDavConfig: config,
    spaceNavSyncStatus: status,
    spaceNavLastSyncTime: 123,
  } });
  const locks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);
  const received = [];

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const unsubscribe = storage.subscribeNavigation(value => received.push(value));
    await indexModule.refreshPinyinIndex([item]);
    unsubscribe();

    const navAfter = await storage.loadNavigation();
    assert.deepEqual(navAfter, originalNav);
    const payload = extractSyncPayload(navAfter, 456);
    const serializedPayload = JSON.stringify(payload);
    assert.equal(serializedPayload.includes(persistedIndex.PINYIN_INDEX_KEY), false);
    assert.equal(serializedPayload.includes('fullPinyin'), false);
    assert.equal(serializedPayload.includes('syllableOffsets'), false);
  });

  assert.deepEqual(received, [], 'cache-only storage events are ignored by navigation subscribers');
  assert.deepEqual(api.calls.set.map(Object.keys), [[persistedIndex.PINYIN_INDEX_KEY]]);
  assert.deepEqual(api.read('spaceNavWebDavConfig'), config);
  assert.deepEqual(api.read('spaceNavSyncStatus'), status);
  assert.equal(api.read('spaceNavLastSyncTime'), 123);
});

serialTest('cache read and write failures leave NavData unchanged and do not retain the navigation lock', async () => {
  const item = bookmark('failure', '甲');
  const originalNav = navData([item]);
  const readFailure = new Error('cache read failed');
  const readApi = extensionStorage(originalNav, {
    beforeGet: keys => { if (keys === persistedIndex.PINYIN_INDEX_KEY) throw readFailure; },
  });
  const readLocks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);

  await withGlobals({ chrome: readApi.chrome, navigator: { locks: readLocks } }, async () => {
    await assert.rejects(indexModule.refreshPinyinIndex([item]), error => error === readFailure);
    assert.deepEqual(await storage.loadNavigation(), originalNav);
  });
  assert.deepEqual(readApi.calls.set, []);

  const writeFailure = new Error('cache write failed');
  const writeApi = extensionStorage(originalNav, {
    beforeSet: items => { if (persistedIndex.PINYIN_INDEX_KEY in items) throw writeFailure; },
  });
  const writeLocks = nativeMockLocks();
  const writeIndexModule = loadPinyinStorage(mockedPinyinModule().dependency);
  await withGlobals({ chrome: writeApi.chrome, navigator: { locks: writeLocks } }, async () => {
    await assert.rejects(writeIndexModule.refreshPinyinIndex([item]), error => error === writeFailure);
    assert.deepEqual(await storage.loadNavigation(), originalNav);
  });
  assert.deepEqual(lockNames(writeLocks), [
    'spacenav:navigation-data',
    'spacenav:navigation-data',
  ]);
  assert.equal(writeApi.read(persistedIndex.PINYIN_INDEX_KEY), undefined);
});

serialTest('concurrent cache misses for different bookmarks merge with read-modify-write under the Nav lock', async () => {
  const first = bookmark('parallel-a', '甲');
  const second = bookmark('parallel-b', '乙');
  const firstReadsReady = deferred();
  const releaseInitialReads = deferred();
  let initialCacheReads = 0;
  const api = extensionStorage(navData([first, second]), {
    beforeGet: async keys => {
      if (keys !== persistedIndex.PINYIN_INDEX_KEY) return;
      initialCacheReads++;
      if (initialCacheReads <= 2) {
        if (initialCacheReads === 2) firstReadsReady.resolve();
        await releaseInitialReads.promise;
      }
    },
  });
  const locks = nativeMockLocks();
  const generator = mockedPinyinModule();
  const indexModule = loadPinyinStorage(generator.dependency);

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const firstRefresh = indexModule.refreshPinyinIndex([first]);
    const secondRefresh = indexModule.refreshPinyinIndex([second]);
    await firstReadsReady.promise;
    releaseInitialReads.resolve();
    await Promise.all([firstRefresh, secondRefresh]);
  });

  const stored = api.read(persistedIndex.PINYIN_INDEX_KEY);
  assert.deepEqual(Object.keys(stored.entries).sort(), [
    pinyinIndex.bookmarkSearchKey(first),
    pinyinIndex.bookmarkSearchKey(second),
  ].sort());
  assert.deepEqual(generator.generated.sort(), ['乙', '甲'].sort());
  assert.deepEqual(lockNames(locks), ['spacenav:navigation-data', 'spacenav:navigation-data']);
});

serialTest('delayed A-to-B-to-C generation cannot publish an obsolete name over the latest Nav snapshot', async () => {
  const a = bookmark('changing-name', '甲');
  const b = bookmark('changing-name', '新甲');
  const c = bookmark('changing-name', '新乙');
  const gates = [];
  const generator = mockedPinyinModule({
    loadPinyinModule: () => {
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    },
  });
  const api = extensionStorage(navData([a]));
  const locks = nativeMockLocks();
  const indexModule = loadPinyinStorage(generator.dependency);

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const refreshA = indexModule.refreshPinyinIndex([a]);
    await waitFor(() => gates.length === 1, 'A did not start generation');
    await storage.transactNavigation(current => ({ ...current, bookmarks: [b] }));
    const refreshB = indexModule.refreshPinyinIndex([b]);
    await waitFor(() => gates.length === 2, 'B did not start generation');
    await storage.transactNavigation(current => ({ ...current, bookmarks: [c] }));
    const refreshC = indexModule.refreshPinyinIndex([c]);
    await waitFor(() => gates.length === 3, 'C did not start generation');

    gates[2].resolve();
    const resultC = await refreshC;
    gates[1].resolve();
    const resultB = await refreshB;
    gates[0].resolve();
    const resultA = await refreshA;

    const key = pinyinIndex.bookmarkSearchKey(c);
    for (const result of [resultA, resultB, resultC]) assert.equal(result.get(key)?.sourceName, c.name);
  });

  const stored = api.read(persistedIndex.PINYIN_INDEX_KEY);
  const key = pinyinIndex.bookmarkSearchKey(c);
  assert.deepEqual(Object.keys(stored.entries), [key]);
  assert.equal(stored.entries[key].sourceName, c.name);
  assert.deepEqual(generator.generated, ['新乙', '新甲', '甲']);
});

serialTest('Chrome key-order normalization does not rewrite a valid partial cache when dictionary loading keeps failing', async () => {
  const first = bookmark('partial-a', '甲');
  const second = bookmark('partial-b', '乙');
  const missing = bookmark('partial-c', '丙');
  const firstKey = pinyinIndex.bookmarkSearchKey(first);
  const secondKey = pinyinIndex.bookmarkSearchKey(second);
  const partial = persistedIndex.serializePinyinIndex(new Map([
    [firstKey, generatedEntry(first.name)],
    [secondKey, generatedEntry(second.name)],
  ]));
  const api = extensionStorage(navData([first, second, missing]), {
    initialValues: { [persistedIndex.PINYIN_INDEX_KEY]: partial },
  });
  const baseGet = api.chrome.storage.local.get.bind(api.chrome.storage.local);
  const sortKeysRecursively = value => {
    if (Array.isArray(value)) return value.map(sortKeysRecursively);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeysRecursively(value[key])]));
    }
    return value;
  };
  api.chrome.storage.local.get = async keys => sortKeysRecursively(await baseGet(keys));

  const failure = new Error('dictionary unavailable');
  const generator = mockedPinyinModule({ loadPinyinModule: async () => { throw failure; } });
  const indexModule = loadPinyinStorage(generator.dependency);
  const originalNav = navData([first, second, missing]);
  const locks = nativeMockLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    await assert.rejects(indexModule.refreshPinyinIndex([first, second, missing]), error => error === failure);
    await assert.rejects(indexModule.refreshPinyinIndex([first, second, missing]), error => error === failure);
    assert.deepEqual(await storage.loadNavigation(), originalNav);
  });

  assert.equal(generator.loads, 2);
  assert.deepEqual(generator.generated, []);
  assert.deepEqual(api.calls.set, [], 'valid partial entries are unchanged, so no cache write or onChanged retry is emitted');
  assert.deepEqual(api.read(persistedIndex.PINYIN_INDEX_KEY), clone(partial));
  const restored = persistedIndex.decodePinyinIndex(api.read(persistedIndex.PINYIN_INDEX_KEY), [first, second, missing]);
  assert.equal(restored.size, 2);
  assert.equal(restored.get(firstKey).sourceName, first.name);
  assert.equal(restored.get(secondKey).sourceName, second.name);
});
