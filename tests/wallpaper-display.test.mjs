import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { extractSyncPayload, reconcileSyncResult, smartMerge } from '../.test-build/webdav.js';
import {
  acknowledgeWallpaper,
  sanitizeWallpaper,
  updateWallpaper,
  WALLPAPER_DEFAULTS,
} from '../.test-build/wallpaperModel.js';
import { syncWallpaperAsset } from '../.test-build/wallpaperSync.js';

const config = {
  serverUrl: 'https://dav.example.test/SpaceNav/',
  username: 'wallpaper-display-test',
  password: 'test-password',
  autoSync: true,
};

function asset(character) {
  const id = character.repeat(64);
  return { id, version: id, file: 'assets/wallpapers/wallpaper-' + id + '.png', mime: 'image/png' };
}

const imageA = asset('a');
const imageB = asset('b');

function settings(ref, updatedAt, patch = {}) {
  return {
    ...WALLPAPER_DEFAULTS,
    enabled: !!ref,
    ...(ref ? { asset: ref } : {}),
    updatedAt,
    ...patch,
  };
}

function dataWithWallpaper(current, published = current) {
  const data = createInitialData();
  data.preferences.wallpaper = current;
  if (published) data.preferences.wallpaperPublished = published;
  else delete data.preferences.wallpaperPublished;
  data.preferences.updatedAt = current.updatedAt;
  data.preferences.theme = 'graphite-glass';
  return data;
}

test('migration fills display defaults for legacy current and published wallpaper settings', () => {
  const legacy = createInitialData();
  legacy.preferences.wallpaper = {
    enabled: true,
    asset: imageA,
    brightness: .6,
    blur: 8,
    overlay: .2,
    updatedAt: 12,
  };
  legacy.preferences.wallpaperPublished = {
    enabled: true,
    asset: imageA,
    brightness: .6,
    blur: 8,
    overlay: .2,
    updatedAt: 12,
  };

  const migrated = migrateData(legacy);
  for (const key of ['wallpaper', 'wallpaperPublished']) {
    assert.equal(migrated.preferences[key].fit, 'cover');
    assert.equal(migrated.preferences[key].positionX, 50);
    assert.equal(migrated.preferences[key].positionY, 50);
  }
  assert.deepEqual(migrated.preferences.wallpaper.asset, imageA);
  assert.equal(migrated.preferences.wallpaper.brightness, .6);
});

test('sanitizer accepts zero, clamps positions, and defaults invalid display values safely', () => {
  const bounded = sanitizeWallpaper({
    ...settings(imageA, 10),
    fit: 'contain',
    positionX: 0,
    positionY: 140,
  });
  assert.equal(bounded.fit, 'contain');
  assert.equal(bounded.positionX, 0);
  assert.equal(bounded.positionY, 100);

  const low = sanitizeWallpaper({ ...settings(imageA, 10), positionX: -1, positionY: 0 });
  assert.equal(low.positionX, 0);
  assert.equal(low.positionY, 0);

  const invalid = sanitizeWallpaper({
    ...settings(imageA, 10),
    fit: 'stretch',
    positionX: Number.NaN,
    positionY: '75',
  });
  assert.equal(invalid.fit, 'cover');
  assert.equal(invalid.positionX, 50);
  assert.equal(invalid.positionY, 50);
});

test('setting the current display values is a no-op and does not advance timestamps', () => {
  const current = settings(imageA, 41, { fit: 'cover', positionX: 50, positionY: 50 });
  const data = dataWithWallpaper(current);
  data.preferences.updatedAt = 57;

  const unchanged = updateWallpaper(data, { fit: 'cover', positionX: 50, positionY: 50 });

  assert.strictEqual(unchanged, data);
  assert.equal(unchanged.preferences.wallpaper.updatedAt, 41);
  assert.equal(unchanged.preferences.updatedAt, 57);
});

test('display reset changes only fit and position while preserving wallpaper and theme settings', () => {
  const current = settings(imageA, 20, {
    fit: 'contain',
    positionX: 0,
    positionY: 100,
    brightness: .42,
    blur: 13,
    overlay: .65,
  });
  const data = dataWithWallpaper(current, settings(imageA, 19));

  const reset = updateWallpaper(data, { fit: 'cover', positionX: 50, positionY: 50 });
  const next = reset.preferences.wallpaper;

  assert.equal(next.fit, 'cover');
  assert.equal(next.positionX, 50);
  assert.equal(next.positionY, 50);
  assert.equal(next.enabled, true);
  assert.deepEqual(next.asset, imageA);
  assert.equal(next.brightness, .42);
  assert.equal(next.blur, 13);
  assert.equal(next.overlay, .65);
  assert.equal(reset.preferences.theme, 'graphite-glass');
  assert.ok(next.updatedAt > current.updatedAt);
});

test('replacing the image keeps its display placement and other visual controls', () => {
  const current = settings(imageA, 20, {
    fit: 'contain',
    positionX: 17,
    positionY: 83,
    brightness: .55,
    blur: 9,
    overlay: .4,
  });
  const data = dataWithWallpaper(current, settings(imageA, 19));

  const replaced = updateWallpaper(data, { asset: imageB, enabled: true });

  assert.deepEqual(replaced.preferences.wallpaper.asset, imageB);
  assert.equal(replaced.preferences.wallpaper.fit, 'contain');
  assert.equal(replaced.preferences.wallpaper.positionX, 17);
  assert.equal(replaced.preferences.wallpaper.positionY, 83);
  assert.equal(replaced.preferences.wallpaper.brightness, .55);
  assert.equal(replaced.preferences.wallpaper.blur, 9);
  assert.equal(replaced.preferences.wallpaper.overlay, .4);
  assert.deepEqual(replaced.preferences.wallpaperPublished.asset, imageA);
});

test('sync payload carries confirmed placement and smart merge adopts a newer remote placement', () => {
  const localSettings = settings(imageA, 10, { fit: 'cover', positionX: 25, positionY: 70 });
  const local = dataWithWallpaper(localSettings);
  const payload = extractSyncPayload(local, 100);

  assert.deepEqual(payload.preferences.wallpaper, localSettings);
  assert.equal('wallpaperPublished' in payload.preferences, false);
  assert.equal('wallpaperDestination' in payload.preferences, false);

  const remoteSettings = settings(imageA, 20, { fit: 'contain', positionX: 0, positionY: 100 });
  const remote = extractSyncPayload(dataWithWallpaper(remoteSettings), 200);
  const merged = smartMerge(local, remote);

  assert.deepEqual(merged.preferences.wallpaper, remoteSettings);
});

test('reconcile preserves a local placement edit made while an older sync result is in flight', () => {
  const before = settings(imageA, 10, { fit: 'cover', positionX: 50, positionY: 50 });
  const current = dataWithWallpaper(before);
  current.preferences.updatedAt = 10;

  const incoming = structuredClone(current);
  incoming.preferences.wallpaper = settings(imageA, 11, { fit: 'cover', positionX: 50, positionY: 50 });
  incoming.preferences.wallpaperPublished = incoming.preferences.wallpaper;
  incoming.preferences.updatedAt = 11;
  incoming.bookmarks[0] = { ...incoming.bookmarks[0], name: 'Remote bookmark edit', updatedAt: 9999999999999 };

  const edited = updateWallpaper(current, { fit: 'contain', positionX: 0, positionY: 100 });
  const reconciled = reconcileSyncResult(edited, incoming);

  assert.equal(reconciled.preferences.wallpaper.fit, 'contain');
  assert.equal(reconciled.preferences.wallpaper.positionX, 0);
  assert.equal(reconciled.preferences.wallpaper.positionY, 100);
  assert.equal(reconciled.bookmarks[0].name, 'Remote bookmark edit');
});

test('acknowledging an upload of the same asset publishes the latest placement', () => {
  const snapshot = settings(imageA, 10, { fit: 'cover', positionX: 50, positionY: 50 });
  const current = settings(imageA, 20, { fit: 'contain', positionX: 0, positionY: 100 });
  const data = dataWithWallpaper(current, undefined);

  const acknowledged = acknowledgeWallpaper(data, snapshot, 'https://dav.example.test/SpaceNav/|wallpaper-display-test');

  assert.deepEqual(acknowledged.preferences.wallpaperPublished, current);
  assert.deepEqual(acknowledged.preferences.wallpaper, current);
});

test('changing only display settings does not repeat the binary upload', async () => {
  const uploadedDestinations = new Set();
  const calls = { uploads: 0, downloads: 0, marks: 0 };
  const blob = new Blob(['image bytes']);
  const deps = {
    getWallpaperBlob: async () => blob,
    putWallpaperBlob: async () => {},
    isWallpaperUploaded: async (_ref, destination) => uploadedDestinations.has(destination),
    markWallpaperUploaded: async (_ref, destination) => {
      calls.marks++;
      uploadedDestinations.add(destination);
    },
    uploadWallpaper: async () => { calls.uploads++; },
    downloadWallpaper: async () => {
      calls.downloads++;
      return blob;
    },
  };

  const initial = settings(imageA, 10, { fit: 'cover', positionX: 50, positionY: 50 });
  const changed = settings(imageA, 11, { fit: 'contain', positionX: 0, positionY: 100 });
  const first = await syncWallpaperAsset(config, initial, deps);
  const second = await syncWallpaperAsset(config, changed, deps);

  assert.deepEqual(first.uploaded, initial);
  assert.deepEqual(second.uploaded, changed);
  assert.equal(calls.uploads, 1);
  assert.equal(calls.downloads, 0);
  assert.equal(calls.marks, 1);
});
