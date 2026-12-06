import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { extractSyncPayload } from '../.test-build/syncMerge.js';
import { normalizeServerUrl } from '../.test-build/apiClient.js';
import { WALLPAPER_DEFAULTS, wallpaperFile, wallpaperAssetKey, wallpaperDestinationKey, sameWallpaperAsset, sanitizeWallpaper, safePublishedWallpaper, mergeWallpaperPreferences, updateWallpaper, acknowledgeWallpaper, retainWallpaper } from '../.test-build/wallpaperModel.js';

function asset(character, mime = 'image/png') {
  const id = character.repeat(64);
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
  return { id, version: id, file: `assets/wallpapers/wallpaper-${id}.${extension}`, mime };
}
const a = asset('a');
const b = asset('b');
const c = asset('c');
const setting = (ref, updatedAt, patch = {}) => ({ ...WALLPAPER_DEFAULTS, enabled: !!ref, ...(ref ? { asset: ref } : {}), updatedAt, ...patch });
const destination = wallpaperDestinationKey('https://dav.example.test/SpaceNav/', 'alice');
function dataWith(current, published, target = destination) {
  const data = createInitialData();
  Object.assign(data.preferences, { wallpaper: current, ...(published ? { wallpaperPublished: published } : {}), wallpaperDestination: target, updatedAt: current.updatedAt });
  return data;
}

test('canonical wallpaper paths and content keys accept each supported MIME', () => {
  for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
    const ref = asset('a', mime);
    assert.equal(wallpaperFile(ref), ref.file);
    assert.equal(wallpaperAssetKey(ref), `${ref.id}:${ref.version}`);
  }
  assert.equal(sameWallpaperAsset(a, { ...a }), true);
  assert.equal(sameWallpaperAsset(a, b), false);
  assert.equal(sameWallpaperAsset(a, { ...a, mime: 'image/webp' }), false);
  assert.equal(sameWallpaperAsset(undefined, undefined), true);
});

test('wallpaper paths reject traversal, absolute URLs, encoded variants, query and fragment suffixes', () => {
  for (const file of [
    '../picture.png',
    '/assets/wallpapers/picture.png',
    'https://evil.example.test/picture.png',
    '//evil.example.test/picture.png',
    'file:///C:/picture.png',
    'C:\\picture.png',
    `assets/wallpapers/../wallpaper-${a.id}.png`,
    `assets/wallpapers/%2e%2e/wallpaper-${a.id}.png`,
    a.file.replace('assets/', '%61ssets/'),
    a.file.replace('wallpaper-', 'wallpaper-%61'),
    a.file + '?download=1',
    a.file + '#fragment',
    a.file.replace('.png', '.svg'),
    a.file.replace('/', '\\'),
  ]) {
    const ref = { ...a, file };
    assert.throws(() => wallpaperFile(ref), undefined, file);
    const sanitized = sanitizeWallpaper(setting(ref, 10));
    assert.equal(sanitized.enabled, false, file);
    assert.equal(sanitized.asset, undefined, file);
  }
});

test('MIME prototype names, unsupported types, malformed hashes and mismatched versions are rejected', () => {
  for (const mime of ['toString', '__proto__', 'constructor', 'hasOwnProperty', 'image/svg+xml', 'IMAGE/PNG', '', null]) {
    assert.throws(() => wallpaperFile({ ...a, mime }));
    assert.equal(sanitizeWallpaper(setting({ ...a, mime }, 10)).asset, undefined);
  }
  for (const id of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), '../' + 'a'.repeat(61), '', null]) {
    assert.throws(() => wallpaperFile({ ...a, id, version: id }));
  }
  assert.throws(() => wallpaperFile({ ...a, version: b.id }));
});

test('settings use defaults, clamp controls and disable invalid or absent assets', () => {
  for (const input of [undefined, null, [], 'image', 1, true]) assert.equal(sanitizeWallpaper(input), undefined);
  assert.deepEqual(sanitizeWallpaper({}), WALLPAPER_DEFAULTS);
  assert.deepEqual(sanitizeWallpaper({ enabled: true, brightness: NaN, blur: Infinity, overlay: '0.5', updatedAt: -1 }), WALLPAPER_DEFAULTS);
  const high = sanitizeWallpaper({ enabled: true, asset: a, brightness: 9, blur: 99, overlay: 10, updatedAt: Infinity });
  assert.deepEqual(high, setting(a, 0, { brightness: 1, blur: 24, overlay: .8 }));
  const low = sanitizeWallpaper({ enabled: true, asset: a, brightness: -1, blur: -1, overlay: -1, updatedAt: Number.MAX_VALUE });
  assert.deepEqual(low, setting(a, Number.MAX_SAFE_INTEGER, { brightness: .3, blur: 0, overlay: 0 }));
  assert.equal(sanitizeWallpaper({ enabled: 'true', asset: a }).enabled, false);
});

test('legacy migration keeps navigation IDs and theme while wallpaper remains disabled by default', () => {
  const original = createInitialData();
  original.preferences.theme = 'warm-gray';
  for (const version of [1, 2]) {
    const legacy = structuredClone(original);
    legacy.version = version;
    if (version === 1) delete legacy.groups;
    const restored = migrateData(legacy);
    for (const name of ['spaces', 'folders', 'bookmarks']) assert.deepEqual(restored[name].map(item => item.id), original[name].map(item => item.id));
    assert.equal(restored.preferences.theme, 'warm-gray');
    assert.equal(restored.preferences.wallpaper, undefined);
    assert.equal(restored.preferences.wallpaperPublished, undefined);
    assert.equal((restored.preferences.wallpaper ?? WALLPAPER_DEFAULTS).enabled, false);
  }
});

test('migration preserves valid wallpaper refs and local publication identity without changing IDs', () => {
  const original = dataWith(setting(b, 20), setting(a, 10));
  const restored = migrateData(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(restored.preferences.wallpaper, original.preferences.wallpaper);
  assert.deepEqual(restored.preferences.wallpaperPublished, original.preferences.wallpaperPublished);
  assert.equal(restored.preferences.wallpaperDestination, destination);
  assert.deepEqual(restored.bookmarks.map(item => item.id), original.bookmarks.map(item => item.id));
});

test('disabling wallpaper preserves its cached asset and advances the settings revision monotonically', t => {
  t.mock.method(Date, 'now', () => 1000);
  const current = setting(a, 1100);
  const data = dataWith(current, current);
  data.preferences.updatedAt = 1200;
  const updated = updateWallpaper(data, { enabled: false });
  assert.equal(updated.preferences.wallpaper.enabled, false);
  assert.deepEqual(updated.preferences.wallpaper.asset, a);
  assert.equal(updated.preferences.wallpaper.updatedAt, 1201);
  assert.deepEqual(updated.preferences.wallpaperPublished, updated.preferences.wallpaper);
  assert.equal(data.preferences.wallpaper.enabled, true);
  assert.equal(updateWallpaper(updated, { enabled: false }), updated, 'unchanged controls should not create a revision');
});

test('pending assets never replace the confirmed reference in publishable settings', () => {
  const published = setting(a, 10);
  const data = dataWith(setting(b, 20), published);
  assert.deepEqual(safePublishedWallpaper(data.preferences), published);
  delete data.preferences.wallpaperPublished;
  assert.equal(safePublishedWallpaper(data.preferences), undefined);
  data.preferences.wallpaperPublished = published;
  data.preferences.wallpaper = setting(b, 30, { enabled: false, brightness: .5 });
  const disabled = safePublishedWallpaper(data.preferences);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.asset, a);
  assert.equal(disabled.updatedAt, 30);
  assert.equal(disabled.brightness, .5);
  delete data.preferences.wallpaperPublished;
  assert.equal(safePublishedWallpaper(data.preferences).asset, undefined);
});

test('confirmed image controls are publishable immediately without another binary acknowledgement', () => {
  const data = dataWith(setting(a, 20, { brightness: .5, blur: 0 }), setting(a, 10));
  assert.deepEqual(safePublishedWallpaper(data.preferences), data.preferences.wallpaper);
});

test('equal-revision remote echo preserves a pending local asset while keeping a safe remote snapshot', () => {
  const own = setting(b, 20);
  const echo = setting(a, 20, { brightness: .5 });
  const data = dataWith(own, setting(a, 10));
  const merged = mergeWallpaperPreferences(data.preferences, { wallpaper: echo });
  assert.deepEqual(merged.wallpaper, own);
  assert.deepEqual(merged.wallpaperPublished, echo);
  assert.equal(merged.wallpaperDestination, destination);
  assert.deepEqual(safePublishedWallpaper({ ...data.preferences, ...merged }), echo);
});

test('wallpaper merge adopts newer remote settings and keeps the remote tie policy for confirmed refs', () => {
  const own = setting(a, 20);
  const data = dataWith(own, own);
  const tie = setting(b, 20);
  assert.deepEqual(mergeWallpaperPreferences(data.preferences, { wallpaper: tie }).wallpaper, tie);
  const newer = setting(c, 30);
  assert.deepEqual(mergeWallpaperPreferences(data.preferences, { wallpaper: newer }).wallpaper, newer);
  assert.deepEqual(mergeWallpaperPreferences(data.preferences, {}).wallpaper, own);
});

test('acknowledging obsolete upload A preserves current selection B and a newer confirmed image', () => {
  const current = setting(b, 20);
  const snapshot = setting(a, 10);
  const data = dataWith(current, setting(c, 5));
  const acknowledged = acknowledgeWallpaper(data, snapshot, destination);
  assert.deepEqual(acknowledged.preferences.wallpaper, current);
  assert.deepEqual(acknowledged.preferences.wallpaperPublished, snapshot);
  assert.deepEqual(data.preferences.wallpaperPublished.asset, c);
  const confirmedB = { ...acknowledged, preferences: { ...acknowledged.preferences, wallpaperPublished: current } };
  assert.equal(acknowledgeWallpaper(confirmedB, snapshot, destination), confirmedB, 'late A must not replace confirmed B');
});

test('acknowledging the current asset includes control edits made while upload was in progress', () => {
  const snapshot = setting(a, 10);
  const current = setting(a, 30, { enabled: false, brightness: .5, blur: 12 });
  const acknowledged = acknowledgeWallpaper(dataWith(current, undefined), snapshot, destination);
  assert.deepEqual(acknowledged.preferences.wallpaperPublished, current);
  assert.deepEqual(acknowledged.preferences.wallpaper, current);
});

test('late incoming navigation retains newer local wallpaper and incoming bookmark content', () => {
  const current = dataWith(setting(b, 30), setting(a, 10));
  current.preferences.updatedAt = 50;
  const incoming = dataWith(setting(c, 20), setting(c, 20));
  incoming.bookmarks = incoming.bookmarks.slice(1);
  const retained = retainWallpaper(current, incoming);
  assert.deepEqual(retained.preferences.wallpaper, current.preferences.wallpaper);
  assert.deepEqual(retained.preferences.wallpaperPublished, incoming.preferences.wallpaperPublished);
  assert.equal(retained.preferences.updatedAt, 50);
  assert.equal(retained.bookmarks, incoming.bookmarks);
  assert.deepEqual(incoming.preferences.wallpaper.asset, c);
  const newer = dataWith(setting(c, 40), setting(c, 40));
  assert.equal(retainWallpaper(current, newer), newer);
});

test('retaining pending ties never carries publication proof across destination changes', () => {
  const current = dataWith(setting(b, 20), setting(a, 10));
  const incoming = dataWith(setting(a, 20), undefined, wallpaperDestinationKey('https://other.example.test/SpaceNav/', 'alice'));
  const retained = retainWallpaper(current, incoming);
  assert.deepEqual(retained.preferences.wallpaper, current.preferences.wallpaper);
  assert.equal(retained.preferences.wallpaperPublished, undefined);
  assert.equal(retained.preferences.wallpaperDestination, incoming.preferences.wallpaperDestination);
});

test('extracted JSON includes safe wallpaper settings while omitting binary and local publication bookkeeping', () => {
  const published = setting(a, 10);
  const data = dataWith(setting(b, 20), { ...published, blob: new Blob(['cached pixels']), dataUrl: 'local-binary-marker', uploadedTo: ['local-destination-marker'], lastUsed: 123 });
  data.preferences.wallpaperPublished.asset = { ...a, blob: new Blob(['cached pixels']), uploadedTo: ['local-asset-marker'] };
  const serialized = JSON.stringify(extractSyncPayload(data, 123));
  const parsed = JSON.parse(serialized);
  assert.deepEqual(parsed.preferences.wallpaper, published);
  for (const key of ['wallpaperPublished', 'wallpaperDestination', 'blob', 'dataUrl', 'uploadedTo', 'lastUsed', 'local-binary-marker', 'local-destination-marker', 'local-asset-marker']) assert.equal(serialized.includes(key), false, key);
});

test('destination identity includes the resolved endpoint and account while excluding credentials', () => {
  const config = { serverUrl: 'http://127.0.0.1:3002/', username: 'alice+team@example.test', token: 'do-not-cache-this-token', autoSync: true };
  const key = value => wallpaperDestinationKey(normalizeServerUrl(value.serverUrl), value.username);
  assert.equal(key(config), key({ ...config, serverUrl: config.serverUrl.replace(/\/$/, '') }));
  assert.equal(key(config), key({ ...config, token: 'changed-token' }));
  assert.notEqual(key(config), key({ ...config, username: 'bob' }));
  assert.notEqual(key(config), key({ ...config, serverUrl: 'http://127.0.0.1:3002/other' }));
  assert.notEqual(key(config), key({ ...config, serverUrl: 'https://other.example.test' }));
  assert.equal(key(config).includes(config.token), false);
  assert.equal(key(config).endsWith('|' + encodeURIComponent(config.username)), true);
  assert.notEqual(wallpaperDestinationKey('https://dav.example.test/a|b', 'c'), wallpaperDestinationKey('https://dav.example.test/a', 'b|c'));
});
test('equal desired revisions retain a newer upload acknowledgement after the asset stops pending', () => {
  const pending = dataWith(setting(b, 20), setting(a, 10));
  const incoming = structuredClone(pending);
  incoming.bookmarks = incoming.bookmarks.slice(1);
  const current = acknowledgeWallpaper(pending, pending.preferences.wallpaper, destination);
  assert.equal(sameWallpaperAsset(current.preferences.wallpaper.asset, current.preferences.wallpaperPublished.asset), true);
  assert.equal(current.preferences.wallpaper.updatedAt, incoming.preferences.wallpaper.updatedAt);
  const retained = retainWallpaper(current, incoming);
  assert.equal(retained.preferences.wallpaper, incoming.preferences.wallpaper);
  assert.deepEqual(retained.preferences.wallpaperPublished, current.preferences.wallpaperPublished);
  assert.deepEqual(extractSyncPayload(retained).preferences.wallpaper.asset, b);
  assert.equal(retained.bookmarks, incoming.bookmarks);
  assert.deepEqual(incoming.preferences.wallpaperPublished.asset, a);
});