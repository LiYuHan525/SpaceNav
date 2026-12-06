import test from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, DEFAULT_THEME } from '../.test-build/data.js';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { extractSyncPayload, mergeRemoteIntoLocal, smartMerge, retainNewerDisplay } from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';

test('theme configuration contains the original themes and deep-indigo with metadata', () => {
  assert.equal(DEFAULT_THEME, 'ocean-glass');
  assert.equal(THEMES.length, 4);
  const themeIds = THEMES.map(t => t.id);
  assert.deepEqual(themeIds, ['ocean-glass', 'graphite-glass', 'warm-gray', 'deep-indigo']);

  for (const theme of THEMES) {
    assert.ok(theme.id);
    assert.ok(theme.name);
    assert.ok(theme.previewBg);
    assert.ok(theme.primaryColor);
    assert.ok(theme.accentColor);
  }
});

test('migrateData defaults to ocean-glass when theme is missing or invalid', () => {
  const base = createInitialData();

  // Missing theme
  const noTheme = {
    ...base,
    preferences: {
      ...base.preferences,
      theme: undefined,
    },
  };
  const migratedNoTheme = migrateData(noTheme);
  assert.equal(migratedNoTheme.preferences.theme, 'ocean-glass');

  // Invalid theme
  const invalidTheme = {
    ...base,
    preferences: {
      ...base.preferences,
      theme: 'neon-cyberpunk',
    },
  };
  const migratedInvalid = migrateData(invalidTheme);
  assert.equal(migratedInvalid.preferences.theme, 'ocean-glass');
});

test('migrateData preserves valid themes', () => {
  const base = createInitialData();

  for (const validTheme of ['warm-gray', 'ocean-glass', 'graphite-glass', 'deep-indigo']) {
    const data = {
      ...base,
      preferences: {
        ...base.preferences,
        theme: validTheme,
      },
    };
    const migrated = migrateData(data);
    assert.equal(migrated.preferences.theme, validTheme);
  }
});

test('extractSyncPayload includes theme in synced preferences', () => {
  const data = createInitialData();
  data.preferences.theme = 'warm-gray';
  const payload = extractSyncPayload(data);
  assert.equal(payload.preferences.theme, 'warm-gray');
  assert.equal('themeUpdatedAt' in payload.preferences, false);

  data.preferences.themeUpdatedAt = 123;
  assert.equal(extractSyncPayload(data).preferences.themeUpdatedAt, 123);
});

test('mergeRemoteIntoLocal updates local theme to remote theme', () => {
  const local = createInitialData();
  local.preferences.theme = 'ocean-glass';

  const remote = {
    version: 2,
    updatedAt: Date.now(),
    spaces: local.spaces,
    folders: local.folders,
    groups: local.groups,
    bookmarks: local.bookmarks,
    preferences: {
      globalView: 'grid',
      network: 'internal',
      theme: 'graphite-glass',
      folderViews: {},
      ungroupedCollapsed: {},
    },
  };

  const merged = mergeRemoteIntoLocal(local, remote);
  assert.equal(merged.preferences.theme, 'graphite-glass');
});

test('smartMerge syncs theme correctly across devices', () => {
  const local = createInitialData();
  local.preferences.theme = 'ocean-glass';

  const remote = {
    version: 2,
    updatedAt: Date.now(),
    spaces: local.spaces,
    folders: local.folders,
    groups: local.groups,
    bookmarks: local.bookmarks,
    preferences: {
      globalView: 'grid',
      network: 'internal',
      theme: 'warm-gray',
      folderViews: {},
      ungroupedCollapsed: {},
    },
  };

  const merged = smartMerge(local, remote);
  assert.equal(merged.preferences.theme, 'warm-gray');
});

test('theme survives server upload, download, and merge on a second device', async t => {
  const config = {
    serverUrl: 'https://nav.example.com',
    username: 'user',
    token: 'test-token',
    autoSync: true,
  };
  let storedPayload;
  t.mock.method(globalThis, 'fetch', async (_url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    if (method === 'PUT') {
      const body = JSON.parse(options.body);
      storedPayload = JSON.stringify(body.data);
      return new Response(JSON.stringify({ ok: true, data: body.data, etag: '"theme-v1"', merged: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"theme-v1"' },
      });
    }
    assert.equal(method, 'GET');
    assert.ok(storedPayload, 'a remote payload must have been uploaded first');
    return new Response(storedPayload, {
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: '"theme-v1"' },
    });
  });

  for (const { id: theme } of THEMES) {
    const firstDevice = createInitialData();
    firstDevice.preferences.theme = theme;
    await syncWithRemoteServer(config, firstDevice, { mode: 'push' });
    assert.equal(JSON.parse(storedPayload).preferences.theme, theme);

    const secondDevice = createInitialData();
    secondDevice.preferences.theme = theme === 'warm-gray' ? 'graphite-glass' : 'warm-gray';
    const pulled = await syncWithRemoteServer(config, secondDevice, { mode: 'pull' });
    assert.equal(pulled.action, 'pulled');
    assert.equal(pulled.mergedData.preferences.theme, theme);

    secondDevice.preferences.updatedAt = 100;
    const merged = await syncWithRemoteServer(config, secondDevice, { mode: 'auto' });
    assert.equal(merged.action, 'merged');
    assert.equal(merged.mergedData.preferences.theme, theme);
    assert.equal(JSON.parse(storedPayload).preferences.theme, theme);
  }
});

test('theme revision survives storage migration and invalid revisions are omitted', () => {
  const data = createInitialData();
  Object.assign(data.preferences, { theme: 'warm-gray', themeUpdatedAt: 123 });
  const restored = migrateData(JSON.parse(JSON.stringify(data)));
  assert.equal(restored.preferences.theme, 'warm-gray');
  assert.equal(restored.preferences.themeUpdatedAt, 123);

  for (const invalidRevision of [undefined, null, '123', NaN, Infinity, {}]) {
    const migrated = migrateData({
      ...data,
      preferences: { ...data.preferences, themeUpdatedAt: invalidRevision },
    });
    assert.equal('themeUpdatedAt' in migrated.preferences, false);
  }
});

test('auto sync publishes a newer local theme and updates an older second device', async t => {
  const config = {
    serverUrl: 'https://nav.example.com',
    username: 'user',
    token: 'test-token',
    autoSync: true,
  };
  const original = createInitialData();
  Object.assign(original.preferences, { theme: 'warm-gray', themeUpdatedAt: 10, updatedAt: 10 });
  let storedPayload = JSON.stringify(extractSyncPayload(original, 10));
  t.mock.method(globalThis, 'fetch', async (_url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    if (method === 'PUT') {
      const body = JSON.parse(options.body);
      storedPayload = JSON.stringify(body.data);
      return new Response(JSON.stringify({ ok: true, data: body.data, etag: '"theme-v2"', merged: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"theme-v2"' },
      });
    }
    assert.equal(method, 'GET');
    return new Response(storedPayload, {
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: '"theme-v1"' },
    });
  });

  const firstDevice = structuredClone(original);
  Object.assign(firstDevice.preferences, { theme: 'graphite-glass', themeUpdatedAt: 20, updatedAt: 20 });
  const firstSync = await syncWithRemoteServer(config, firstDevice, { mode: 'auto' });
  assert.equal(firstSync.action, 'merged');
  assert.equal(firstSync.mergedData.preferences.theme, 'graphite-glass');
  assert.equal(firstSync.mergedData.preferences.themeUpdatedAt, 20);
  assert.equal(JSON.parse(storedPayload).preferences.theme, 'graphite-glass');
  assert.equal(JSON.parse(storedPayload).preferences.themeUpdatedAt, 20);

  const secondDevice = structuredClone(original);
  Object.assign(secondDevice.preferences, { theme: 'ocean-glass', themeUpdatedAt: 5 });
  const secondSync = await syncWithRemoteServer(config, secondDevice, { mode: 'auto' });
  assert.equal(secondSync.mergedData.preferences.theme, 'graphite-glass');
  assert.equal(secondSync.mergedData.preferences.themeUpdatedAt, 20);
  assert.equal(JSON.parse(storedPayload).preferences.themeUpdatedAt, 20);
});

test('theme merge preserves remote tie policy and supports legacy payloads without revisions', () => {
  const local = createInitialData();
  local.preferences.theme = 'warm-gray';
  const remote = extractSyncPayload(createInitialData(), 100);
  remote.preferences.theme = 'graphite-glass';

  for (const merge of [smartMerge, mergeRemoteIntoLocal]) {
    const legacy = merge(local, remote);
    assert.equal(legacy.preferences.theme, 'graphite-glass');
    assert.equal('themeUpdatedAt' in legacy.preferences, false);

    local.preferences.themeUpdatedAt = 20;
    const newerLocal = merge(local, remote);
    assert.equal(newerLocal.preferences.theme, 'warm-gray');
    assert.equal(newerLocal.preferences.themeUpdatedAt, 20);

    remote.preferences.themeUpdatedAt = 20;
    const tied = merge(local, remote);
    assert.equal(tied.preferences.theme, 'graphite-glass');
    assert.equal(tied.preferences.themeUpdatedAt, 20);

    delete local.preferences.themeUpdatedAt;
    delete remote.preferences.themeUpdatedAt;
    delete remote.preferences.theme;
    assert.equal(merge(local, remote).preferences.theme, 'warm-gray');
    remote.preferences.theme = 'graphite-glass';
  }
});

test('pending sync results retain newer local theme selections and preserve incoming content', () => {
  const current = createInitialData();
  Object.assign(current.preferences, { theme: 'warm-gray', themeUpdatedAt: 20, updatedAt: 20 });
  const incoming = structuredClone(current);
  Object.assign(incoming.preferences, { theme: 'graphite-glass', themeUpdatedAt: 10, updatedAt: 10 });
  incoming.bookmarks = incoming.bookmarks.slice(1);

  const retained = retainNewerDisplay(current, incoming);
  assert.equal(retained.preferences.theme, 'warm-gray');
  assert.equal(retained.preferences.themeUpdatedAt, 20);
  assert.equal(retained.bookmarks, incoming.bookmarks);
  assert.equal(retained.preferences.updatedAt, 20);

  incoming.preferences.themeUpdatedAt = 20;
  assert.equal(retainNewerDisplay(current, incoming), incoming, 'incoming theme wins equal revisions');
  incoming.preferences.themeUpdatedAt = 30;
  assert.equal(retainNewerDisplay(current, incoming), incoming, 'newer incoming theme remains unchanged');
});
