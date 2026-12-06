import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as model from '../.test-build/model.js';
import * as dataModule from '../.test-build/data.js';
import * as storage from '../.test-build/storage.js';
import { extractSyncPayload, mergeRemoteIntoLocal, smartMerge } from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);
const clone = value => structuredClone(value);

async function withGlobals(values, run) {
  const originals = new Map();
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    originals.set(key, descriptor);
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

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function sharedLocks() {
  const tails = new Map();
  return {
    request(name, _options, callback) {
      const previous = tails.get(name) ?? Promise.resolve();
      const gate = deferred();
      const tail = previous.catch(() => undefined).then(() => gate.promise);
      tails.set(name, tail);
      return previous.catch(() => undefined).then(() => callback({ name })).finally(() => {
        gate.resolve();
        if (tails.get(name) === tail) tails.delete(name);
      });
    },
  };
}

// Exercise the real hook and storage transaction queue without mounting a DOM or
// accessing browser storage. Only React's state/effect boundary is replaced.
function navigationHookHarness() {
  const states = [];
  const effects = [];
  const react = {
    useRef: value => ({ current: value }),
    useCallback: callback => callback,
    useEffect: effect => effects.push(effect),
    useState(initial) {
      const index = states.length;
      states.push(typeof initial === 'function' ? initial() : initial);
      return [states[index], value => {
        states[index] = typeof value === 'function' ? value(states[index]) : value;
      }];
    },
  };
  const source = readFileSync(new URL('../src/useNavigation.ts', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const imports = { react, './model.js': model, './data.js': dataModule, './storage.js': storage };
  const exports = {};
  new Function('require', 'exports', output)(name => {
    assert.ok(name in imports, `unexpected hook dependency: ${name}`);
    return imports[name];
  }, exports);
  const hook = exports.useNavigation();
  const cleanups = effects.map(effect => effect());
  return {
    hook,
    data: () => states[0],
    ready: () => states[1],
    error: () => states[2],
    cleanup: () => cleanups.forEach(cleanup => cleanup?.()),
  };
}

serialTest('S11.1: Hook initialization rebases on a concurrently committed bookmark', async () => {
  let stored = model.createInitialData();
  const writes = [];
  const listeners = new Set();
  const readStarted = deferred();
  const releaseRead = deferred();
  let firstRead = true;
  const chrome = {
    runtime: { id: 's111-memory-only' },
    storage: {
      local: {
        async get() {
          if (firstRead) {
            firstRead = false;
            readStarted.resolve();
            await releaseRead.promise;
          }
          return { [storage.STORAGE_KEY]: clone(stored) };
        },
        async set(items) {
          stored = clone(items[storage.STORAGE_KEY]);
          writes.push(clone(stored));
          for (const listener of listeners) {
            listener({ [storage.STORAGE_KEY]: { newValue: clone(stored) } }, 'local');
          }
        },
      },
      onChanged: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener),
      },
    },
  };
  await withGlobals({
    chrome,
    navigator: { locks: sharedLocks() },
    window: { addEventListener() {}, removeEventListener() {} },
  }, async () => {
    const harness = navigationHookHarness();
    try {
      await readStarted.promise;
      const concurrent = storage.transactNavigation(current => model.saveBookmark(current, {
        ...current.bookmarks[0], id: 's111-concurrent-bookmark', name: 'Concurrent bookmark',
      }));
      releaseRead.resolve();
      await concurrent;
      await new Promise(setImmediate);
      const persisted = await storage.loadNavigation();

      assert.ok(writes.some(value => value.bookmarks.some(item => item.id === 's111-concurrent-bookmark')),
        'the other tab committed its bookmark before seeding');
      assert.ok(persisted.spaces.length >= 1);
      assert.ok(persisted.bookmarks.some(item => item.id === 's111-concurrent-bookmark'),
        'seeding must retain the other tab\'s successfully committed bookmark');
      assert.ok(harness.data().bookmarks.some(item => item.id === 's111-concurrent-bookmark'));
      assert.equal(harness.ready(), true);
      assert.equal(harness.error(), '');
    } finally {
      releaseRead.resolve();
      harness.cleanup();
    }
  });
});

function pristineFixture() {
  return model.migrateData({
    version: 2,
    spaces: [
      { id: 'work', name: 'Work', icon: 'work' },
      { id: 'life', name: 'Life', icon: 'home' },
    ],
    folders: [
      { id: 'folder-a', spaceId: 'work', name: 'A' },
      { id: 'folder-b', spaceId: 'work', name: 'B' },
    ],
    groups: [{ id: 'group-a', spaceId: 'work', folderId: 'folder-a', name: 'Group A',
      order: 0, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 10 }],
    bookmarks: [{ id: 'bookmark-a', spaceId: 'work', folderId: 'folder-a', groupId: 'group-a',
      name: 'A', icon: 'auto', color: 'blue', externalUrl: 'https://example.invalid',
      order: 0, createdAt: 10, updatedAt: 10 }],
    preferences: { globalView: 'grid', network: 'internal', spaceId: 'work',
      selectedFolders: { work: 'folder-a', life: null }, folderViews: {}, ungroupedCollapsed: {} },
  });
}

serialTest('S11.1: every hierarchy mutation marks existing local content as modified before first sync', () => {
  const operations = [
    ['Space edit', value => model.updateSpace(value, 'work', { name: 'Local Work', icon: 'home' })],
    ['Folder edit', value => model.updateFolder(value, 'folder-a', { name: 'Local Folder' })],
    ['Group edit', value => model.updateGroup(value, 'group-a', { name: 'Local Group' })],
    ['Group collapse', value => model.updateGroup(value, 'group-a', { collapsed: true })],
    ['bookmark move', value => model.moveBookmark(value, 'bookmark-a', 'work', 'folder-b', null)],
    ['Space reorder', value => model.reorderSpace(value, 'life', 'work')],
    ['Folder reorder', value => model.reorderFolder(value, 'folder-b', 'folder-a')],
  ];
  for (const [name, update] of operations) {
    const original = pristineFixture();
    assert.equal(original.preferences.updatedAt, undefined);
    const changed = update(original);
    assert.ok(Number.isFinite(changed.preferences.updatedAt) && changed.preferences.updatedAt > 0,
      `${name} must not be mistaken for an untouched initial snapshot`);
  }
});

serialTest('S11.1: merge and pull preserve the local default search engine', () => {
  const base = pristineFixture();
  const local = { ...base, preferences: { ...base.preferences, searchEngine: 'bing' } };
  const remote = extractSyncPayload(base, Date.now());

  assert.equal('searchEngine' in remote.preferences, false, 'the engine is a local preference');
  assert.equal(smartMerge(local, remote).preferences.searchEngine, 'bing');
  assert.equal(mergeRemoteIntoLocal(local, remote).preferences.searchEngine, 'bing');
});

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const appAst = ts.createSourceFile('App.tsx', appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let saveDialogNode;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'saveDialog') saveDialogNode = node;
  ts.forEachChild(node, visit);
}
visit(appAst);
assert.ok(saveDialogNode, 'Expected the real App saveDialog handler');
const saveDialogSource = ts.transpileModule(saveDialogNode.getText(appAst), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

function runNewContainerDialog(initialData, kind, id) {
  const save = new Function('model', 'initialData', 'kind', 'id', `
    const { updateSpace, updateFolder, updateGroup, addGroup, deleteSpace, deleteFolder,
      deleteGroup, moveBookmark, saveBookmark } = model;
    const editor = { kind };
    const spaceId = 'work', folderId = null;
    const generateUuid = () => id;
    let data = initialData;
    const setData = update => { data = update(data); };
    const setEditor = () => {}, setQuery = () => {}, setNotice = () => {};
    ${saveDialogSource}
    saveDialog(new Map([['name', 'New local ' + kind], ['icon', 'home']]));
    return data;
  `);
  return save(model, initialData, kind, id);
}

for (const kind of ['space', 'folder']) {
  serialTest(`S11.1: first auto sync retains a ${kind} created by the real App dialog`, async () => {
    const base = pristineFixture();
    const id = `s111-new-${kind}`;
    const local = runNewContainerDialog(base, kind, id);
    const remote = extractSyncPayload(base, Date.now() - 1000);
    let uploaded;
    await withGlobals({
      chrome: undefined,
      fetch: async (_url, options) => {
        const method = (options?.method || 'GET').toUpperCase();
        if (method === 'GET') {
          return new Response(JSON.stringify(remote), { status: 200, headers: { ETag: '"s111-before"' } });
        }
        assert.equal(method, 'PUT');
        const body = JSON.parse(options.body);
        uploaded = body.data;
        return new Response(JSON.stringify({ ok: true, data: uploaded, etag: '"s111-after"', merged: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"s111-after"' },
        });
      },
    }, async () => {
      const result = await syncWithRemoteServer({
        serverUrl: 'https://nav.example.invalid', username: 'unit-test', token: 'unit-token', autoSync: true,
      }, local, { mode: 'auto' });
      const collection = kind === 'space' ? 'spaces' : 'folders';
      assert.equal(result.action, 'merged', 'real local additions must not trigger pristine one-way pull');
      assert.ok(result.mergedData[collection].some(item => item.id === id));
      assert.ok(uploaded[collection].some(item => item.id === id));
      assert.deepEqual(result.mergedData.bookmarks.map(item => item.id), base.bookmarks.map(item => item.id));
    });
  });
}
