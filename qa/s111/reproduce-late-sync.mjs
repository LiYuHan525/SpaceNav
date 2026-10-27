// Risk reproduction for S11.2, not a regression PASS or an acceptance check.
// Run after the test build exists:
//   node qa/s111/reproduce-late-sync.mjs
// Exit 0 with outcome=reproduced means the late result discarded the synthetic
// addition. If every current App updater preserves it, outcome becomes resolved.
// All navigation data, Chrome storage, and HTTP responses exist only in memory.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as model from '../../.test-build/model.js';
import * as storage from '../../.test-build/storage.js';
import * as webdav from '../../.test-build/webdav.js';
import * as dragSort from '../../.test-build/dragSort.js';

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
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

function appAutomaticSyncUpdaters() {
  const source = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const updaters = [];
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'then') {
      const call = node.expression.expression;
      if (ts.isCallExpression(call) && call.expression.getText(ast) === 'syncWebDav') {
        const options = call.arguments[2];
        const isAutomatic = options && ts.isObjectLiteralExpression(options) && options.properties.some(property =>
          ts.isPropertyAssignment(property) && property.name.getText(ast) === 'mode'
          && ts.isStringLiteral(property.initializer) && property.initializer.text === 'auto');
        if (isAutomatic) {
          const findUpdater = child => {
            if (ts.isCallExpression(child) && child.expression.getText(ast) === 'setData') {
              assert.equal(child.arguments.length, 1);
              updaters.push(child.arguments[0].getText(ast));
            }
            ts.forEachChild(child, findUpdater);
          };
          ts.forEachChild(node.arguments[0], findUpdater);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(updaters.length, 'The App automatic-sync updater could not be located.');
  return updaters;
}

function loadUpdater(source, requestSnapshot, result) {
  const output = ts.transpileModule(`const apply = ${source};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const dependencies = { ...model, ...webdav, ...dragSort, data: requestSnapshot, res: result };
  return new Function(...Object.keys(dependencies), `${output}\nreturn apply;`)(...Object.values(dependencies));
}

const addedId = 'synthetic-added-during-sync';
const requestSnapshot = model.migrateData({
  version: 2,
  spaces: [{ id: 'synthetic-space', name: 'Synthetic Space', icon: 'work' }],
  folders: [],
  groups: [],
  bookmarks: Array.from({ length: 21 }, (_, index) => ({
    id: `synthetic-bookmark-${String(index + 1).padStart(2, '0')}`,
    spaceId: 'synthetic-space', folderId: null, groupId: null,
    name: `Synthetic bookmark ${index + 1}`, icon: 'auto', color: 'blue',
    externalUrl: 'https://synthetic.example.invalid', order: index, createdAt: 1, updatedAt: 1,
  })),
  preferences: { globalView: 'grid', network: 'internal', spaceId: 'synthetic-space',
    selectedFolders: { 'synthetic-space': null }, folderViews: {}, updatedAt: 1 },
});
const remoteSnapshot = webdav.extractSyncPayload(requestSnapshot, 2);
// A shared preference difference makes the real sync return mergedData.
remoteSnapshot.preferences.network = 'external';
const memory = new Map([[storage.STORAGE_KEY, structuredClone(requestSnapshot)]]);
const chrome = {
  runtime: { id: 'synthetic-extension' },
  storage: {
    local: {
      async get(keys) {
        const requested = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(requested.filter(key => memory.has(key))
          .map(key => [key, structuredClone(memory.get(key))]));
      },
      async set(items) {
        assert.deepEqual(Object.keys(items), [storage.STORAGE_KEY]);
        memory.set(storage.STORAGE_KEY, structuredClone(items[storage.STORAGE_KEY]));
      },
    },
    onChanged: { addListener() {}, removeListener() {} },
  },
};
const getStarted = deferred();
const releaseGet = deferred();
const targetUrl = 'https://synthetic.example.invalid/SpaceNav/spacenav-data.json';
const fetch = async (url, options) => {
  assert.equal(String(url), targetUrl, 'Only the synthetic endpoint is accepted.');
  if (options.method === 'GET') {
    getStarted.resolve();
    await releaseGet.promise;
    return new Response(JSON.stringify(remoteSnapshot), { status: 200, headers: { ETag: '"synthetic-before"' } });
  }
  assert.equal(options.method, 'PUT');
  const payload = JSON.parse(options.body);
  assert.ok(payload.bookmarks.every(bookmark => bookmark.id.startsWith('synthetic-')));
  return new Response(null, { status: 201, headers: { ETag: '"synthetic-after"' } });
};
const forbidLocalStorage = () => { throw new Error('This reproduction cannot access localStorage.'); };

await withGlobals({
  chrome,
  navigator: {},
  localStorage: { getItem: forbidLocalStorage, setItem: forbidLocalStorage, removeItem: forbidLocalStorage },
  fetch,
}, async () => {
  const syncing = webdav.syncWebDav({
    serverUrl: 'https://synthetic.example.invalid/SpaceNav/',
    username: 'synthetic-user', password: 'synthetic-password', autoSync: true,
  }, requestSnapshot, { mode: 'auto' });
  await getStarted.promise;
  const before = await storage.transactNavigation(current => model.saveBookmark(current, {
    ...current.bookmarks[0], id: addedId, name: 'Synthetic addition while GET is pending',
  }));
  releaseGet.resolve();
  const result = await syncing;
  assert.ok(result.mergedData, 'The synthetic sync must return merged data.');
  assert.ok(before.bookmarks.some(bookmark => bookmark.id === addedId));

  let after;
  let outcome = 'resolved';
  const beforeIds = before.bookmarks.map(bookmark => bookmark.id);
  // Cover both App automatic-sync sites. Report the first one that loses the ID.
  for (const source of appAutomaticSyncUpdaters()) {
    await chrome.storage.local.set({ [storage.STORAGE_KEY]: structuredClone(before) });
    after = await storage.transactNavigation(loadUpdater(source, requestSnapshot, result));
    const afterIds = new Set(after.bookmarks.map(bookmark => bookmark.id));
    const missing = beforeIds.filter(id => !afterIds.has(id));
    if (missing.length) {
      assert.deepEqual(missing, [addedId], 'An unexpected data-loss pattern occurred.');
      outcome = 'reproduced';
      break;
    }
  }
  console.log(JSON.stringify({
    outcome,
    before: { count: before.bookmarks.length, ids: beforeIds },
    after: { count: after.bookmarks.length, ids: after.bookmarks.map(bookmark => bookmark.id) },
  }));
  process.exitCode = 0;
});
