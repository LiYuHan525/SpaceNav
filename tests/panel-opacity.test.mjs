import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { DEFAULT_PANEL_OPACITY, sanitizePanelOpacity, updatePanelOpacity } from '../.test-build/panelOpacity.js';
import { STORAGE_KEY, loadNavigation, transactNavigation } from '../.test-build/storage.js';
import { extractSyncPayload, mergeRemoteIntoLocal, reconcileSyncResult, smartMerge } from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);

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

const serverConn = {
  serverUrl: 'https://nav.example.test',
  username: 'opacity-test-user',
  token: 'opacity-test-token',
  autoSync: false,
};

test('panel opacity sanitizes optional legacy values without supplying one during migration', () => {
  assert.equal(DEFAULT_PANEL_OPACITY, 0.75);
  assert.equal(sanitizePanelOpacity(undefined), undefined);
  assert.equal(sanitizePanelOpacity(null), undefined);
  assert.equal(sanitizePanelOpacity('0.5'), undefined);
  assert.equal(sanitizePanelOpacity(NaN), undefined);
  assert.equal(sanitizePanelOpacity(Infinity), undefined);
  assert.equal(sanitizePanelOpacity(-2), 0);
  assert.equal(sanitizePanelOpacity(0.05), 0.05);
  assert.equal(sanitizePanelOpacity(0), 0);
  assert.equal(sanitizePanelOpacity(0.2), 0.2);
  assert.equal(sanitizePanelOpacity(0.7), 0.7);
  assert.equal(sanitizePanelOpacity(2), 1);

  const initial = createInitialData();
  assert.equal(initial.preferences.panelOpacity, 0.75);
  const legacy = migrateData({
    ...initial,
    preferences: { ...initial.preferences, panelOpacity: undefined, panelOpacityUpdatedAt: undefined },
  });
  assert.equal('panelOpacity' in legacy.preferences, false);
  assert.equal('panelOpacityUpdatedAt' in legacy.preferences, false);

  const restored = migrateData({
    ...legacy,
    preferences: { ...legacy.preferences, panelOpacity: 0.1, panelOpacityUpdatedAt: 12 },
  });
  assert.equal(restored.preferences.panelOpacity, 0.1);
  assert.equal(restored.preferences.panelOpacityUpdatedAt, 12);
  const invalid = migrateData({
    ...legacy,
    preferences: { ...legacy.preferences, panelOpacity: NaN, panelOpacityUpdatedAt: Infinity },
  });
  assert.equal('panelOpacity' in invalid.preferences, false);
  assert.equal('panelOpacityUpdatedAt' in invalid.preferences, false);
});

test('opacity updates clamp, use a monotonic independent revision, and no-op on invalid or equal inputs', () => {
  const originalNow = Date.now;
  Date.now = () => 1000;
  try {
    let data = createInitialData();
    data = updatePanelOpacity(data, 0.6);
    assert.equal(data.preferences.panelOpacity, 0.6);
    assert.equal(data.preferences.panelOpacityUpdatedAt, 1000);
    assert.equal(data.preferences.updatedAt, 1000);

    const same = updatePanelOpacity(data, 0.6);
    assert.strictEqual(same, data);
    assert.equal(same.preferences.panelOpacityUpdatedAt, 1000);
    assert.strictEqual(updatePanelOpacity(data, NaN), data);
    assert.strictEqual(updatePanelOpacity(data, Infinity), data);

    data = updatePanelOpacity(data, 4);
    assert.equal(data.preferences.panelOpacity, 1);
    assert.equal(data.preferences.panelOpacityUpdatedAt, 1001);

    const reset = updatePanelOpacity(data, undefined);
    assert.equal('panelOpacity' in reset.preferences, false);
    assert.equal(reset.preferences.panelOpacityUpdatedAt, 1002);
    assert.strictEqual(updatePanelOpacity(reset, undefined), reset);
  } finally {
    Date.now = originalNow;
  }
});

test('opacity serializes and merges by its own revision without changing theme or display merge policy', () => {
  const sender = updatePanelOpacity(createInitialData(), 0);
  sender.preferences.theme = 'warm-gray';
  sender.preferences.themeUpdatedAt = 10;
  sender.preferences.displayUpdatedAt = 20;
  const payload = extractSyncPayload(sender, 100);
  assert.equal(payload.preferences.panelOpacity, 0);
  assert.equal(payload.preferences.panelOpacityUpdatedAt, sender.preferences.panelOpacityUpdatedAt);
  assert.equal(payload.preferences.theme, 'warm-gray');
  assert.equal(payload.preferences.themeUpdatedAt, 10);
  assert.equal(payload.preferences.displayUpdatedAt, 20);

  const receiver = createInitialData();
  const synced = smartMerge(receiver, payload);
  assert.equal(synced.preferences.panelOpacity, 0);
  assert.equal(synced.preferences.panelOpacityUpdatedAt, sender.preferences.panelOpacityUpdatedAt);
  assert.equal(synced.preferences.theme, 'warm-gray');
  assert.equal(synced.preferences.displayUpdatedAt, 20);
  assert.equal(smartMerge(synced, extractSyncPayload(synced, 200)).preferences.panelOpacity, 0);
});

test('reset syncs as an omitted value with a revision and defeats an older remote setting', () => {
  const originalNow = Date.now;
  Date.now = () => 5000;
  try {
    let reset = updatePanelOpacity(createInitialData(), 0.6);
    reset = updatePanelOpacity(reset, undefined);
    const resetRevision = reset.preferences.panelOpacityUpdatedAt;
    const resetPayload = extractSyncPayload(reset, 5001);
    assert.equal('panelOpacity' in resetPayload.preferences, false);
    assert.equal(resetPayload.preferences.panelOpacityUpdatedAt, resetRevision);

    const legacyRemote = extractSyncPayload(createInitialData(), 1);
    legacyRemote.preferences.panelOpacity = 0.9;
    delete legacyRemote.preferences.panelOpacityUpdatedAt;
    const merged = smartMerge(reset, legacyRemote);
    assert.equal('panelOpacity' in merged.preferences, false);
    assert.equal(merged.preferences.panelOpacityUpdatedAt, resetRevision);

    const olderRemote = extractSyncPayload(createInitialData(), 2);
    olderRemote.preferences.panelOpacity = 0.8;
    olderRemote.preferences.panelOpacityUpdatedAt = resetRevision - 1;
    const secondDevice = smartMerge(createInitialData(), resetPayload);
    assert.equal('panelOpacity' in secondDevice.preferences, false);
    assert.equal(secondDevice.preferences.panelOpacityUpdatedAt, resetRevision);
    assert.equal(smartMerge(reset, olderRemote).preferences.panelOpacityUpdatedAt, resetRevision);
  } finally {
    Date.now = originalNow;
  }
});

test('late sync reconciliation keeps an opacity edit even when it is the only local revision', () => {
  const current = updatePanelOpacity(createInitialData(), 0.58);
  delete current.preferences.updatedAt;
  const staleResult = structuredClone(createInitialData());
  staleResult.preferences.panelOpacity = 0.33;
  staleResult.preferences.panelOpacityUpdatedAt = current.preferences.panelOpacityUpdatedAt - 1;
  staleResult.preferences.network = 'external';

  const reconciled = reconcileSyncResult(current, staleResult);
  assert.equal(reconciled.preferences.panelOpacity, 0.58);
  assert.equal(reconciled.preferences.panelOpacityUpdatedAt, current.preferences.panelOpacityUpdatedAt);
  assert.equal(reconciled.preferences.network, 'external');
});
serialTest('transactNavigation serializes quick opacity changes, reloads them, and skips equal writes', async () => {
  let stored = JSON.stringify(createInitialData());
  const writes = [];
  const localStorage = {
    getItem(key) {
      assert.equal(key, STORAGE_KEY);
      return stored;
    },
    setItem(key, value) {
      assert.equal(key, STORAGE_KEY);
      writes.push(value);
      stored = value;
    },
  };

  await withGlobals({ chrome: undefined, localStorage, navigator: {} }, async () => {
    const values = [0.61, 0.68, 0.74];
    await Promise.all(values.map(value =>
      transactNavigation(current => updatePanelOpacity(current, value)),
    ));

    const reloaded = await loadNavigation();
    assert.equal(reloaded.preferences.panelOpacity, 0.74);
    assert.ok(reloaded.preferences.panelOpacityUpdatedAt > 0);
    assert.equal(writes.length, values.length);

    const writesBeforeEqual = writes.length;
    const same = await transactNavigation(
      current => updatePanelOpacity(current, 0.74),
      { skipUnchanged: true },
    );
    assert.equal(same.preferences.panelOpacity, 0.74);
    assert.equal(writes.length, writesBeforeEqual);
    assert.equal((await loadNavigation()).preferences.panelOpacity, 0.74);
  });
});

serialTest('Server JSON upload and two-device pull/push preserve opacity without wallpaper uploads', async () => {
  let remoteData = null;
  let putCount = 0;
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    requests.push({ url, method, body: init.body });
    if (method === 'GET') {
      if (!remoteData) return new Response(null, { status: 404 });
      return new Response(JSON.stringify(remoteData), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"opacity-v' + putCount + '"' },
      });
    }
    if (method === 'PUT') {
      putCount += 1;
      const body = JSON.parse(String(init.body));
      remoteData = body.data;
      return new Response(JSON.stringify({ ok: true, data: remoteData, etag: '"opacity-v' + putCount + '"', merged: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"opacity-v' + putCount + '"' },
      });
    }
    throw new Error('Unexpected HTTP request: ' + method);
  };

  try {
    const firstDevice = updatePanelOpacity(createInitialData(), 0.63);
    const firstPush = await syncWithRemoteServer(serverConn, firstDevice, { mode: 'push' });
    assert.equal(firstPush.action, 'pushed');
    assert.equal(remoteData.preferences.panelOpacity, 0.63);
    assert.equal(remoteData.preferences.panelOpacityUpdatedAt, firstDevice.preferences.panelOpacityUpdatedAt);

    const secondDevice = await syncWithRemoteServer(serverConn, createInitialData(), { mode: 'pull' });
    assert.equal(secondDevice.action, 'pulled');
    assert.equal(secondDevice.mergedData.preferences.panelOpacity, 0.63);
    assert.equal(secondDevice.mergedData.preferences.panelOpacityUpdatedAt, firstDevice.preferences.panelOpacityUpdatedAt);

    const changedSecondDevice = updatePanelOpacity(secondDevice.mergedData, 0.82);
    await syncWithRemoteServer(serverConn, changedSecondDevice, { mode: 'push' });
    assert.equal(remoteData.preferences.panelOpacity, 0.82);

    const firstDevicePulled = await syncWithRemoteServer(serverConn, firstDevice, { mode: 'pull' });
    assert.equal(firstDevicePulled.mergedData.preferences.panelOpacity, 0.82);
    assert.equal(
      firstDevicePulled.mergedData.preferences.panelOpacityUpdatedAt,
      changedSecondDevice.preferences.panelOpacityUpdatedAt,
    );

    const puts = requests.filter(request => request.method === 'PUT');
    assert.equal(puts.length, 2);
    assert.ok(puts.every(request => new URL(request.url).pathname.endsWith('/api/nav')));
    assert.ok(puts.every(request => typeof request.body === 'string'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

serialTest('legacy omission retains local opacity and a late pre-reset result cannot revive it', () => {
  const local = updatePanelOpacity(createInitialData(), 0.67);
  const oldRemote = extractSyncPayload(createInitialData(), 1);
  delete oldRemote.preferences.panelOpacity;
  delete oldRemote.preferences.panelOpacityUpdatedAt;
  const pulled = mergeRemoteIntoLocal(local, oldRemote);
  assert.equal(pulled.preferences.panelOpacity, 0.67);
  assert.equal(pulled.preferences.panelOpacityUpdatedAt, local.preferences.panelOpacityUpdatedAt);

  const pendingOldResult = structuredClone(local);
  pendingOldResult.preferences.network = 'external';
  const reset = updatePanelOpacity(local, undefined);
  delete reset.preferences.updatedAt;
  const reconciled = reconcileSyncResult(reset, pendingOldResult);
  assert.equal('panelOpacity' in reconciled.preferences, false);
  assert.equal(reconciled.preferences.panelOpacityUpdatedAt, reset.preferences.panelOpacityUpdatedAt);
  assert.equal(reconciled.preferences.network, 'external');
});

serialTest('same merged and reconciled payloads stay stable when envelope timestamps are ignored', () => {
  const local = updatePanelOpacity(createInitialData(), 0.71);
  const firstPayload = extractSyncPayload(local, 100);
  const merged = smartMerge(local, firstPayload);
  const mergedPayload = extractSyncPayload(merged, 200);
  assert.deepEqual(
    { ...mergedPayload, updatedAt: 0 },
    { ...firstPayload, updatedAt: 0 },
  );

  const reconciled = reconcileSyncResult(local, merged);
  const reconciledPayload = extractSyncPayload(reconciled, 300);
  assert.deepEqual(
    { ...reconciledPayload, updatedAt: 0 },
    { ...firstPayload, updatedAt: 0 },
  );
});
serialTest('chrome.storage.local transactions persist opacity presets, reset revision, and unrelated navigation settings', async () => {
  const initial = createInitialData();
  initial.bookmarks.reverse();
  initial.preferences.theme = 'graphite-glass';
  initial.preferences.themeUpdatedAt = 90;
  initial.preferences.wallpaper = {
    enabled: false,
    fit: 'contain',
    positionX: 25,
    positionY: 65,
    brightness: 0.8,
    blur: 3,
    overlay: 0.1,
    updatedAt: 44,
  };
  const expectedBookmarkOrder = initial.bookmarks.map(bookmark => bookmark.id);
  const memory = new Map([[STORAGE_KEY, structuredClone(initial)]]);
  const writes = [];
  const chrome = {
    runtime: { id: 'panel-opacity-test-extension' },
    storage: {
      local: {
        async get(keys) {
          const requested = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(requested
            .filter(key => memory.has(key))
            .map(key => [key, structuredClone(memory.get(key))]));
        },
        async set(items) {
          writes.push(structuredClone(items));
          for (const [key, value] of Object.entries(items)) memory.set(key, structuredClone(value));
        },
      },
    },
  };

  await withGlobals({ chrome, navigator: {} }, async () => {
    for (const value of [0, 0.05, 0.2, 0.75, 1]) {
      await transactNavigation(current => updatePanelOpacity(current, value));
      const reread = await loadNavigation();
      assert.equal(reread.preferences.panelOpacity, value);
      assert.deepEqual(reread.bookmarks.map(bookmark => bookmark.id), expectedBookmarkOrder);
      assert.equal(reread.preferences.theme, 'graphite-glass');
      assert.equal(reread.preferences.themeUpdatedAt, 90);
      assert.deepEqual(reread.preferences.wallpaper, initial.preferences.wallpaper);
    }

    const beforeReset = await loadNavigation();
    const reset = await transactNavigation(current => updatePanelOpacity(current, undefined));
    assert.equal('panelOpacity' in reset.preferences, false);
    assert.ok(reset.preferences.panelOpacityUpdatedAt > beforeReset.preferences.panelOpacityUpdatedAt);
    const resetRevision = reset.preferences.panelOpacityUpdatedAt;

    const afterReset = await loadNavigation();
    assert.equal('panelOpacity' in afterReset.preferences, false);
    assert.equal(afterReset.preferences.panelOpacityUpdatedAt, resetRevision);
    assert.deepEqual(afterReset.bookmarks.map(bookmark => bookmark.id), expectedBookmarkOrder);
    assert.equal(afterReset.preferences.theme, 'graphite-glass');
    assert.deepEqual(afterReset.preferences.wallpaper, initial.preferences.wallpaper);

    const writesBeforeSameReset = writes.length;
    const sameReset = await transactNavigation(
      current => updatePanelOpacity(current, undefined),
      { skipUnchanged: true },
    );
    assert.equal(sameReset.preferences.panelOpacityUpdatedAt, resetRevision);
    assert.equal(writes.length, writesBeforeSameReset);
    assert.equal(memory.get(STORAGE_KEY).preferences.panelOpacityUpdatedAt, resetRevision);
  });

  assert.equal(writes.length, 6, 'five value updates plus one reset are persisted through chrome.storage.local');
});
