import assert from 'node:assert/strict';
import test from 'node:test';
import { migrateData, resolveDisplay, resolveGlobalDisplay, updateDisplay } from '../.test-build/model.js';
import {
  extractSyncPayload,
  mergeRemoteIntoLocal,
  retainNewerDisplay,
  smartMerge,
} from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';

const config = {
  serverUrl: 'https://nav.example.test',
  username: 'display-test-user',
  token: 'display-test-token',
  autoSync: false,
};
const defaults = { view: 'grid', listColumns: 'auto', listDensity: 'compact', showUrl: false };
const scopes = [
  { kind: 'global' },
  { kind: 'space', spaceId: 'work' },
  { kind: 'folder', spaceId: 'work', folderId: 'dev' },
  { kind: 'group', spaceId: 'work', folderId: 'dev', groupId: 'g-dev' },
];
const clear = { view: null, listColumns: null, listDensity: null, showUrl: null };

function fixture() {
  return migrateData({
    version: 2,
    spaces: [
      { id: 'work', name: 'Work', icon: 'work', view: 'inherit' },
      { id: 'life', name: 'Life', icon: 'home', view: 'inherit' },
    ],
    folders: [
      { id: 'dev', spaceId: 'work', name: 'Development' },
      { id: 'docs', spaceId: 'work', name: 'Documents' },
    ],
    groups: [
      { id: 'g-dev', spaceId: 'work', folderId: 'dev', name: 'Development', order: 2, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 10 },
      { id: 'g-next', spaceId: 'work', folderId: 'dev', name: 'Next', order: 0, collapsed: true, view: 'inherit', createdAt: 1, updatedAt: 10 },
    ],
    bookmarks: [
      { id: 'b-dev', spaceId: 'work', folderId: 'dev', groupId: 'g-dev', name: 'Dev', icon: 'auto', color: 'blue', externalUrl: 'https://dev.example.test', order: 3, createdAt: 1, updatedAt: 10 },
      { id: 'b-next', spaceId: 'work', folderId: 'dev', groupId: 'g-next', name: 'Next', icon: 'auto', color: 'green', externalUrl: 'https://next.example.test', order: 0, createdAt: 1, updatedAt: 10 },
      { id: 'b-root', spaceId: 'work', folderId: null, groupId: null, name: 'Root', icon: 'auto', color: 'blue', internalUrl: 'http://root.example.test', order: 5, createdAt: 1, updatedAt: 10 },
    ],
    preferences: {
      globalView: 'grid', network: 'internal', spaceId: 'work',
      selectedFolders: { work: 'dev', life: null },
      folderViews: { 'work:docs': 'list' },
      ungroupedCollapsed: { 'work:dev': true },
    },
  });
}

function withOverrides() {
  const data = fixture();
  Object.assign(data.preferences, {
    globalView: 'list', globalListColumns: 4, globalListDensity: 'standard', globalShowUrl: true, displayUpdatedAt: 10,
  });
  Object.assign(data.spaces[0], { view: 'list', listColumns: 3, listDensity: 'standard', showUrl: true, displayUpdatedAt: 10 });
  data.preferences.folderViews['work:dev'] = { view: 'list', listColumns: 2, listDensity: 'standard', showUrl: true, updatedAt: 10 };
  Object.assign(data.groups[0], { view: 'list', listColumns: 1, listDensity: 'standard', showUrl: true });
  return data;
}

const displayAtScopes = data => [
  resolveGlobalDisplay(data),
  resolveDisplay(data, 'work', null),
  resolveDisplay(data, 'work', 'dev'),
  resolveDisplay(data, 'work', 'dev', 'g-dev'),
];

function assertContentUnchanged(actual, expected) {
  assert.deepEqual(actual.bookmarks, expected.bookmarks, 'bookmark IDs, locations, URLs, and order are unchanged');
  assert.deepEqual(actual.folders, expected.folders);
  const groupContent = data => data.groups.map(({ id, spaceId, folderId, name, order, collapsed, createdAt }) => ({ id, spaceId, folderId, name, order, collapsed, createdAt }));
  assert.deepEqual(groupContent(actual), groupContent(expected), 'group identity and order are unchanged');
  assert.deepEqual(actual.spaces.map(({ id }) => id), expected.spaces.map(({ id }) => id));
}

function response(status, body, etag) {
  return {
    status, ok: status >= 200 && status < 300, statusText: 'OK',
    headers: { get: name => name.toLowerCase() === 'etag' ? etag : null },
    json: async () => structuredClone(body),
  };
}

async function withRemote(initialPayload, run) {
  const originalFetch = globalThis.fetch;
  let payload = structuredClone(initialPayload);
  let putCount = 0;
  globalThis.fetch = async (input, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET') return payload
      ? response(200, payload, `"display-${putCount}"`)
      : response(404, { error: 'not found' }, null);
    if (method === 'PUT') {
      const parsed = JSON.parse(init.body);
      payload = parsed.data;
      putCount += 1;
      const etag = `"display-${putCount}"`;
      return response(200, { ok: true, data: payload, etag, merged: false }, etag);
    }
    throw new Error(`Unexpected HTTP method: ${method}`);
  };
  try {
    await run({
      get payload() { return structuredClone(payload); },
      get putCount() { return putCount; },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('Server sync retains per-field display inheritance and strips machine-local secrets in extractSyncPayload', { concurrency: false }, async () => {
  let data = updateDisplay(fixture(), scopes[0], { view: 'list', listColumns: 4, listDensity: 'compact', showUrl: true });
  data = updateDisplay(data, scopes[1], { listColumns: 3 });
  data = updateDisplay(data, scopes[2], { listDensity: 'standard' });
  data = updateDisplay(data, scopes[3], { showUrl: false });
  Object.assign(data.preferences, {
    searchEngine: 'bing', browserToken: 'machine-secret',
  });

  const payload = extractSyncPayload(data, 100);
  assert.equal(payload.version, 2);
  assert.equal(payload.updatedAt, 100);
  assert.deepEqual(Object.keys(payload.preferences).sort(), [
    'displayUpdatedAt', 'folderViews', 'globalListColumns', 'globalListDensity', 'globalShowUrl', 'globalView', 'network', 'theme', 'ungroupedCollapsed',
  ].sort());
  const payloadText = JSON.stringify(payload);
  for (const secret of [config.username, config.token, 'machine-secret', 'searchEngine', 'selectedFolders', 'browserToken']) {
    assert.equal(payloadText.includes(secret), false, `${secret} stays local`);
  }

  await withRemote(undefined, async () => {
    const pushed = await syncWithRemoteServer(config, data, { mode: 'push' });
    const pulled = await syncWithRemoteServer(config, fixture(), { mode: 'pull' });
    assert.equal(pushed.etag, '"display-1"');
    assert.equal(pulled.etag, '"display-1"');
    assert.equal(pulled.mergedData.preferences.folderViews['work:docs'], 'list', 'legacy folder strings remain strings');
    const secondDevice = fixture();
    secondDevice.preferences.spaceId = 'life';
    const merged = mergeRemoteIntoLocal(secondDevice, extractSyncPayload(pulled.mergedData, 100));
    assert.equal(merged.preferences.spaceId, 'life');
    assert.equal(merged.preferences.selectedFolders.work, 'dev');
    assert.deepEqual(displayAtScopes(merged), [
      { view: 'list', listColumns: 4, listDensity: 'compact', showUrl: true },
      { view: 'list', listColumns: 3, listDensity: 'compact', showUrl: true },
      { view: 'list', listColumns: 3, listDensity: 'standard', showUrl: true },
      { view: 'list', listColumns: 3, listDensity: 'standard', showUrl: false },
    ]);
    assertContentUnchanged(merged, data);
  });
});

test('smart merge protects newer local display edits while retaining existing remote Space metadata policy', () => {
  const stale = withOverrides();
  let local = structuredClone(stale);
  for (const scope of scopes) local = updateDisplay(local, scope, { view: 'grid', listColumns: 4, listDensity: 'compact', showUrl: false });
  const remote = extractSyncPayload(stale, Date.now() + 100000);
  remote.spaces[0] = { ...remote.spaces[0], name: 'Remote name', icon: 'remote-icon' };
  const merged = smartMerge(local, remote);
  assert.deepEqual(displayAtScopes(merged), displayAtScopes(local));
  assert.equal(merged.preferences.displayUpdatedAt, local.preferences.displayUpdatedAt);
  assert.deepEqual(merged.preferences.folderViews['work:dev'], local.preferences.folderViews['work:dev']);
  assert.equal(merged.spaces[0].displayUpdatedAt, local.spaces[0].displayUpdatedAt);
  assert.equal(merged.spaces[0].name, 'Remote name');
  assert.equal(merged.spaces[0].icon, 'remote-icon');
  assertContentUnchanged(merged, stale);
});

test('display clears at every scope survive stale remote data and sync to a second device', { concurrency: false }, async () => {
  const stale = withOverrides();
  let cleared = structuredClone(stale);
  for (const scope of scopes) cleared = updateDisplay(cleared, scope, clear);
  const stalePayload = extractSyncPayload(stale, 100);
  const pulledOverClears = mergeRemoteIntoLocal(cleared, stalePayload);
  assert.deepEqual(displayAtScopes(pulledOverClears).slice(0, 3), scopes.slice(0, 3).map(() => defaults));

  await withRemote(stalePayload, async server => {
    const result = await syncWithRemoteServer(config, cleared, { mode: 'auto' });
    assert.equal(result.action, 'merged');
    assert.equal(server.putCount, 1);
    assert.deepEqual(displayAtScopes(result.mergedData), scopes.map(() => defaults));
    const space = server.payload.spaces.find(item => item.id === 'work');
    const group = server.payload.groups.find(item => item.id === 'g-dev');
    for (const key of ['listColumns', 'listDensity', 'showUrl']) {
      assert.equal(key in space, false, `Space ${key} override was cleared`);
      assert.equal(key in group, false, `Group ${key} override was cleared`);
    }
    assert.ok(space.displayUpdatedAt > 10);
    assert.deepEqual(Object.keys(server.payload.preferences.folderViews['work:dev']), ['updatedAt']);
    assert.ok(server.payload.preferences.folderViews['work:dev'].updatedAt > 10);
    assert.equal(group.view, 'inherit');
    const secondDevice = await syncWithRemoteServer(config, fixture(), { mode: 'auto' });
    assert.equal(secondDevice.action, 'pulled');
    assert.deepEqual(displayAtScopes(secondDevice.mergedData), scopes.map(() => defaults));
    assertContentUnchanged(secondDevice.mergedData, stale);
  });
});

test('newer remote configs clear absent optional fields instead of reusing older local overrides', () => {
  const local = withOverrides();
  const fresh = fixture();
  fresh.preferences.displayUpdatedAt = 20;
  fresh.spaces[0].displayUpdatedAt = 20;
  fresh.preferences.folderViews['work:dev'] = { updatedAt: 20 };
  fresh.groups[0].updatedAt = 20;
  const remote = extractSyncPayload(fresh, 20);
  for (const merge of [smartMerge, mergeRemoteIntoLocal]) {
    const merged = merge(local, remote);
    assert.deepEqual(displayAtScopes(merged), scopes.map(() => defaults));
    for (const key of ['globalListColumns', 'globalListDensity', 'globalShowUrl']) assert.equal(key in merged.preferences, false);
    assert.deepEqual(merged.preferences.folderViews['work:dev'], { updatedAt: 20 });
    assertContentUnchanged(merged, local);
  }
});

test('individual override fields can be cleared without discarding sibling fields across server sync', { concurrency: false }, async () => {
  const parent = { view: 'grid', listColumns: 4, listDensity: 'compact', showUrl: false };
  const own = { view: 'list', listColumns: 2, listDensity: 'standard', showUrl: true };
  for (const scope of scopes.slice(1)) {
    let data = updateDisplay(fixture(), scopes[0], parent);
    data = updateDisplay(data, scope, own);
    for (const field of Object.keys(own)) {
      const previous = data;
      data = updateDisplay(data, scope, { [field]: null });
      await withRemote(extractSyncPayload(previous, 100), async () => {
        const result = await syncWithRemoteServer(config, data, { mode: 'auto' });
        const secondDevice = await syncWithRemoteServer(config, fixture(), { mode: 'auto' });
        const expected = { ...own };
        for (const clearedField of Object.keys(own).slice(0, Object.keys(own).indexOf(field) + 1)) expected[clearedField] = parent[clearedField];
        assert.deepEqual(resolveDisplay(result.mergedData, 'work', 'dev', scope.kind === 'group' ? 'g-dev' : undefined), expected, `${scope.kind}: clear ${field}`);
        assert.deepEqual(resolveDisplay(secondDevice.mergedData, 'work', 'dev', scope.kind === 'group' ? 'g-dev' : undefined), expected, `${scope.kind}: downloaded clear ${field}`);
        assertContentUnchanged(secondDevice.mergedData, previous);
      });
    }
  }
});

test('legacy payloads and equal display timestamps retain the existing remote winner policy', { concurrency: false }, async () => {
  const local = fixture();
  local.preferences.globalView = 'grid';
  local.spaces[0].view = 'grid';
  local.preferences.folderViews['work:dev'] = 'grid';
  const legacy = extractSyncPayload(fixture(), 100);
  legacy.preferences.globalView = 'list';
  legacy.spaces[0].view = 'list';
  legacy.preferences.folderViews['work:dev'] = 'list';
  await withRemote(legacy, async () => {
    const pulled = await syncWithRemoteServer(config, fixture(), { mode: 'pull' });
    assert.ok(pulled.mergedData);
    assert.equal(pulled.mergedData.preferences.folderViews['work:dev'], 'list');
    const remotePayload = extractSyncPayload(pulled.mergedData, 100);
    for (const merge of [smartMerge, mergeRemoteIntoLocal]) {
      const merged = merge(local, remotePayload);
      assert.deepEqual(resolveDisplay(merged, 'work', 'dev'), { ...defaults, view: 'list' });
      assert.equal(merged.preferences.globalView, 'list');
      assert.equal(merged.spaces[0].view, 'list');
      assert.equal(merged.preferences.folderViews['work:dev'], 'list');
    }
  });

  const tiedLocal = withOverrides();
  const tiedRemote = fixture();
  tiedRemote.preferences.displayUpdatedAt = 10;
  tiedRemote.spaces[0].displayUpdatedAt = 10;
  tiedRemote.preferences.folderViews['work:dev'] = { updatedAt: 10 };
  for (const merge of [smartMerge, mergeRemoteIntoLocal]) {
    const merged = merge(tiedLocal, extractSyncPayload(tiedRemote, 100000));
    assert.deepEqual(displayAtScopes(merged), scopes.map(() => defaults));
    assert.equal(merged.preferences.folderViews['work:docs'], 'list');
  }
});

test('display edits and clears made while an earlier sync result is pending survive its completion', async () => {
  for (const patch of [{ view: 'grid', listColumns: 4, listDensity: 'compact', showUrl: false }, clear]) {
    const beforeRequest = withOverrides();
    const incoming = structuredClone(beforeRequest);
    incoming.spaces[0].name = 'Downloaded Space';
    incoming.folders[0].name = 'Downloaded folder';
    incoming.bookmarks[0].name = 'Downloaded bookmark';
    incoming.preferences.network = 'external';
    incoming.preferences.theme = 'graphite-glass';
    let finishRequest;
    const pendingResult = new Promise(resolve => { finishRequest = resolve; });
    let current = beforeRequest;
    for (const scope of scopes) current = updateDisplay(current, scope, patch);
    finishRequest(incoming);
    const result = retainNewerDisplay(current, await pendingResult);

    assert.deepEqual(displayAtScopes(result), displayAtScopes(current));
    assert.equal(result.spaces[0].name, 'Downloaded Space');
    assert.equal(result.folders[0].name, 'Downloaded folder');
    assert.equal(result.bookmarks[0].name, 'Downloaded bookmark');
    assert.equal(result.preferences.network, 'external');
    assert.equal(result.preferences.theme, 'graphite-glass');
    assert.equal(result.preferences.displayUpdatedAt, current.preferences.displayUpdatedAt);
    assert.deepEqual(result.preferences.folderViews['work:dev'], current.preferences.folderViews['work:dev']);
    assert.equal(result.spaces[0].displayUpdatedAt, current.spaces[0].displayUpdatedAt);
    assert.strictEqual(result.groups[0], current.groups[0], 'Group display edits use the existing record timestamp policy');
    assert.strictEqual(result.bookmarks, incoming.bookmarks);
    assert.strictEqual(result.folders, incoming.folders);
    assert.equal(result.preferences.updatedAt, current.preferences.updatedAt);
    if (patch === clear) {
      for (const key of ['globalListColumns', 'globalListDensity', 'globalShowUrl']) assert.equal(key in result.preferences, false);
      assert.deepEqual(Object.keys(result.preferences.folderViews['work:dev']), ['updatedAt']);
      for (const key of ['listColumns', 'listDensity', 'showUrl']) assert.equal(key in result.spaces[0], false);
    }
  }
});

test('display reconciliation keeps newer incoming revisions and preserves unchanged result identity', () => {
  const old = withOverrides();
  let fresh = structuredClone(old);
  for (const scope of scopes) fresh = updateDisplay(fresh, scope, clear);
  assert.strictEqual(retainNewerDisplay(old, fresh), fresh, 'newer incoming configuration wins');
  const same = structuredClone(old);
  assert.strictEqual(retainNewerDisplay(old, same), same, 'equal revisions are unchanged');

  const changedMetadata = structuredClone(old);
  changedMetadata.groups[0].name = 'Local non-display edit';
  changedMetadata.groups[0].updatedAt = 100;
  changedMetadata.spaces[0].name = 'Local name';
  changedMetadata.preferences.updatedAt = 100;
  assert.strictEqual(retainNewerDisplay(changedMetadata, old), old, 'unrelated edits do not trigger display reconciliation');
});

test('display reconciliation does not resurrect deleted resources or overwrite a relocated Group', () => {
  let current = withOverrides();
  for (const scope of scopes) current = updateDisplay(current, scope, clear);
  const incoming = fixture();
  incoming.spaces = incoming.spaces.filter(space => space.id !== 'work');
  incoming.folders = [];
  incoming.groups = [];
  incoming.bookmarks = [];
  incoming.preferences.folderViews = {};
  incoming.tombstones = [
    { id: 'work', type: 'space', deletedAt: Date.now() },
    { id: 'dev', type: 'folder', deletedAt: Date.now() },
    { id: 'g-dev', type: 'group', deletedAt: Date.now() },
  ];
  const result = retainNewerDisplay(current, incoming);
  assert.deepEqual(result.spaces, incoming.spaces);
  assert.deepEqual(result.folders, []);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.bookmarks, []);
  assert.deepEqual(result.preferences.folderViews, {});
  assert.strictEqual(result.tombstones, incoming.tombstones);

  const moved = withOverrides();
  moved.groups[0].folderId = 'docs';
  moved.bookmarks[0].groupId = null;
  const reconciledMove = retainNewerDisplay(current, moved);
  assert.strictEqual(reconciledMove.groups[0], moved.groups[0], 'a newer local display revision does not move an incoming Group back');
  assert.equal(reconciledMove.groups[0].folderId, 'docs');
});
