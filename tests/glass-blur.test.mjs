import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { DEFAULT_GLASS_BLUR, previewGlassBlur, sanitizeGlassBlur, updateGlassBlur } from '../.test-build/glassBlur.js';
import { STORAGE_KEY, loadNavigation, transactNavigation } from '../.test-build/storage.js';
import { extractSyncPayload, mergeRemoteIntoLocal, reconcileSyncResult, smartMerge, syncWebDav } from '../.test-build/webdav.js';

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

const webDavConfig = {
  serverUrl: 'https://dav.example.test/SpaceNav/',
  username: 'blur-test-user',
  password: 'blur-test-password',
  autoSync: false,
};

test('glass blur sanitizes optional legacy values without supplying one during migration', () => {
  assert.equal(DEFAULT_GLASS_BLUR, 8);
  assert.equal(sanitizeGlassBlur(undefined), undefined);
  assert.equal(sanitizeGlassBlur(null), undefined);
  assert.equal(sanitizeGlassBlur('8'), undefined);
  assert.equal(sanitizeGlassBlur(NaN), undefined);
  assert.equal(sanitizeGlassBlur(Infinity), undefined);
  assert.equal(sanitizeGlassBlur(-5), 0);
  assert.equal(sanitizeGlassBlur(0), 0);
  assert.equal(sanitizeGlassBlur(8.4), 8);
  assert.equal(sanitizeGlassBlur(16), 16);
  assert.equal(sanitizeGlassBlur(24), 24);
  assert.equal(sanitizeGlassBlur(30), 24);

  const initial = createInitialData();
  assert.equal(initial.preferences.glassBlur, 8);

  const legacy = migrateData({
    ...initial,
    preferences: { ...initial.preferences, glassBlur: undefined, glassBlurUpdatedAt: undefined },
  });
  assert.equal('glassBlur' in legacy.preferences, false);
  assert.equal('glassBlurUpdatedAt' in legacy.preferences, false);

  const restored = migrateData({
    ...legacy,
    preferences: { ...legacy.preferences, glassBlur: 14, glassBlurUpdatedAt: 42 },
  });
  assert.equal(restored.preferences.glassBlur, 14);
  assert.equal(restored.preferences.glassBlurUpdatedAt, 42);

  const invalid = migrateData({
    ...legacy,
    preferences: { ...legacy.preferences, glassBlur: NaN, glassBlurUpdatedAt: Infinity },
  });
  assert.equal('glassBlur' in invalid.preferences, false);
  assert.equal('glassBlurUpdatedAt' in invalid.preferences, false);
});

test('glass blur updates clamp, use a monotonic independent revision, and no-op on invalid or equal inputs', () => {
  const originalNow = Date.now;
  Date.now = () => 2000;
  try {
    let data = createInitialData();
    data = updateGlassBlur(data, 12);
    assert.equal(data.preferences.glassBlur, 12);
    assert.equal(data.preferences.glassBlurUpdatedAt, 2000);
    assert.equal(data.preferences.updatedAt, 2000);

    const same = updateGlassBlur(data, 12);
    assert.strictEqual(same, data);
    assert.equal(same.preferences.glassBlurUpdatedAt, 2000);
    assert.strictEqual(updateGlassBlur(data, NaN), data);
    assert.strictEqual(updateGlassBlur(data, Infinity), data);

    data = updateGlassBlur(data, 50);
    assert.equal(data.preferences.glassBlur, 24);
    assert.equal(data.preferences.glassBlurUpdatedAt, 2001);

    data = updateGlassBlur(data, -10);
    assert.equal(data.preferences.glassBlur, 0);
    assert.equal(data.preferences.glassBlurUpdatedAt, 2002);

    const reset = updateGlassBlur(data, undefined);
    assert.equal('glassBlur' in reset.preferences, false);
    assert.equal(reset.preferences.glassBlurUpdatedAt, 2003);
    assert.strictEqual(updateGlassBlur(reset, undefined), reset);
  } finally {
    Date.now = originalNow;
  }
});

test('glass blur serializes and merges by its own revision without changing theme, opacity, or display merge policy', () => {
  const sender = updateGlassBlur(createInitialData(), 0);
  sender.preferences.panelOpacity = 0.5;
  sender.preferences.panelOpacityUpdatedAt = 15;
  sender.preferences.theme = 'warm-gray';
  sender.preferences.themeUpdatedAt = 10;
  sender.preferences.displayUpdatedAt = 20;

  const payload = extractSyncPayload(sender, 100);
  assert.equal(payload.preferences.glassBlur, 0);
  assert.equal(payload.preferences.glassBlurUpdatedAt, sender.preferences.glassBlurUpdatedAt);
  assert.equal(payload.preferences.panelOpacity, 0.5);
  assert.equal(payload.preferences.panelOpacityUpdatedAt, 15);
  assert.equal(payload.preferences.theme, 'warm-gray');
  assert.equal(payload.preferences.themeUpdatedAt, 10);
  assert.equal(payload.preferences.displayUpdatedAt, 20);

  const receiver = createInitialData();
  const synced = smartMerge(receiver, payload);
  assert.equal(synced.preferences.glassBlur, 0);
  assert.equal(synced.preferences.glassBlurUpdatedAt, sender.preferences.glassBlurUpdatedAt);
  assert.equal(synced.preferences.panelOpacity, 0.5);
  assert.equal(synced.preferences.theme, 'warm-gray');
  assert.equal(synced.preferences.displayUpdatedAt, 20);
  assert.equal(smartMerge(synced, extractSyncPayload(synced, 200)).preferences.glassBlur, 0);
});

test('reset blur syncs as an omitted value with a revision and defeats an older remote setting', () => {
  const originalNow = Date.now;
  Date.now = () => 6000;
  try {
    let reset = updateGlassBlur(createInitialData(), 16);
    reset = updateGlassBlur(reset, undefined);
    const resetRevision = reset.preferences.glassBlurUpdatedAt;
    const resetPayload = extractSyncPayload(reset, 6001);
    assert.equal('glassBlur' in resetPayload.preferences, false);
    assert.equal(resetPayload.preferences.glassBlurUpdatedAt, resetRevision);

    const legacyRemote = extractSyncPayload(createInitialData(), 1);
    legacyRemote.preferences.glassBlur = 20;
    delete legacyRemote.preferences.glassBlurUpdatedAt;
    const merged = smartMerge(reset, legacyRemote);
    assert.equal('glassBlur' in merged.preferences, false);
    assert.equal(merged.preferences.glassBlurUpdatedAt, resetRevision);

    const olderRemote = extractSyncPayload(createInitialData(), 2);
    olderRemote.preferences.glassBlur = 18;
    olderRemote.preferences.glassBlurUpdatedAt = resetRevision - 1;
    const secondDevice = smartMerge(createInitialData(), resetPayload);
    assert.equal('glassBlur' in secondDevice.preferences, false);
    assert.equal(secondDevice.preferences.glassBlurUpdatedAt, resetRevision);
    assert.equal(smartMerge(reset, olderRemote).preferences.glassBlurUpdatedAt, resetRevision);
  } finally {
    Date.now = originalNow;
  }
});

serialTest('chrome.storage.local transactions persist blur presets, reset revision, and preserve bookmarks/folders', async () => {
  const memory = new Map();
  const writes = [];
  const chrome = {
    runtime: { id: 'test-blur-extension' },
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
    for (const value of [0, 8, 16, 24]) {
      await transactNavigation(current => updateGlassBlur(current, value));
      const reread = await loadNavigation();
      assert.equal(reread.preferences.glassBlur, value);
    }

    const beforeReset = await loadNavigation();
    assert.equal(beforeReset.preferences.glassBlur, 24);
    await transactNavigation(current => updateGlassBlur(current, undefined));
    const afterReset = await loadNavigation();
    assert.equal('glassBlur' in afterReset.preferences, false);
    const resetRevision = afterReset.preferences.glassBlurUpdatedAt;
    assert.ok(typeof resetRevision === 'number' && resetRevision > 0);

    // Identical reset does not duplicate writes
    await transactNavigation(current => updateGlassBlur(current, undefined), { skipUnchanged: true });
    assert.equal(memory.get(STORAGE_KEY).preferences.glassBlurUpdatedAt, resetRevision);
  });

  assert.equal(writes.length, 5, 'four value updates plus one reset are persisted through chrome.storage.local');
});

test('previewGlassBlur controls DOM attributes and CSS custom properties', () => {
  const root = {
    dataset: {},
    style: {
      properties: new Map(),
      setProperty(key, val) { this.properties.set(key, val); },
      removeProperty(key) { this.properties.delete(key); },
    },
  };

  const document = { documentElement: root };
  withGlobals({ document }, () => {
    // 0: zero glass blur
    previewGlassBlur(0);
    assert.equal(root.dataset.panelGlassBlur, '0');
    assert.equal(root.style.properties.get('--panel-glass-blur'), '0px');

    // 16: custom glass blur
    previewGlassBlur(16);
    assert.equal(root.dataset.panelGlassBlur, 'custom');
    assert.equal(root.style.properties.get('--panel-glass-blur'), '16px');

    // undefined: restore default
    previewGlassBlur(undefined);
    assert.equal('panelGlassBlur' in root.dataset, false);
    assert.equal(root.style.properties.has('--panel-glass-blur'), false);
  });
});
