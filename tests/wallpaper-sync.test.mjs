import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createInitialData } from '../.test-build/model.js';
import { extractSyncPayload, mergeRemoteIntoLocal, pullWebDav, resolveWebDavUrls, retainNewerDisplay, smartMerge, syncWebDav } from '../.test-build/webdav.js';
import { wallpaperDestinationKey, WALLPAPER_DEFAULTS } from '../.test-build/wallpaperModel.js';
import { downloadWallpaper, syncWallpaperAsset, uploadWallpaper } from '../.test-build/wallpaperSync.js';

const config = { serverUrl: 'https://dav.example.test/SpaceNav/', username: 'user', password: 'password', autoSync: true };
const targetDirUrl = resolveWebDavUrls(config).targetDirUrl;
const destination = wallpaperDestinationKey(targetDirUrl, config.username);
const asset = character => {
  const id = character.repeat(64);
  return { id, version: id, file: `assets/wallpapers/wallpaper-${id}.png`, mime: 'image/png' };
};
const oldAsset = asset('1');
const pendingAsset = asset('2');
const remoteAsset = asset('3');
const settings = (ref, updatedAt, patch = {}) => ({ ...WALLPAPER_DEFAULTS, enabled: !!ref, ...(ref ? { asset: ref } : {}), brightness: .75, blur: 6, overlay: .3, updatedAt, ...patch });
const published = settings(oldAsset, 10);
const pending = settings(pendingAsset, 20);
const pendingData = () => {
  const data = createInitialData();
  Object.assign(data.preferences, { wallpaper: pending, wallpaperPublished: published, wallpaperDestination: destination, updatedAt: 20 });
  return data;
};
const remotePayload = wallpaper => {
  const payload = extractSyncPayload(createInitialData(), 10);
  if (wallpaper) payload.preferences.wallpaper = structuredClone(wallpaper);
  return payload;
};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const pngId = createHash('sha256').update(pngBytes).digest('hex');
const pngRef = { id: pngId, version: pngId, file: `assets/wallpapers/wallpaper-${pngId}.png`, mime: 'image/png' };
const pngBlob = () => new Blob([pngBytes], { type: 'image/png' });

const jpegBytes = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const jpegId = createHash('sha256').update(jpegBytes).digest('hex');
const jpegRef = { id: jpegId, version: jpegId, file: `assets/wallpapers/wallpaper-${jpegId}.jpg`, mime: 'image/jpeg' };
const jpegBlob = () => new Blob([jpegBytes], { type: 'image/jpeg' });

const webpBytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const webpId = createHash('sha256').update(webpBytes).digest('hex');
const webpRef = { id: webpId, version: webpId, file: `assets/wallpapers/wallpaper-${webpId}.webp`, mime: 'image/webp' };
const webpBlob = () => new Blob([webpBytes], { type: 'image/webp' });
function mockImageDecoder(t) {
  const previous = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  t.after(() => {
    if (previous === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = previous;
  });
}
function cacheDependencies(initial = null) {
  let cached = initial;
  const uploadedTo = new Set();
  const calls = { puts: 0, uploads: 0, downloads: 0, marks: 0 };
  return {
    calls,
    get cached() { return cached; },
    deps: {
      getWallpaperBlob: async () => cached,
      putWallpaperBlob: async (_ref, blob) => { calls.puts++; cached = blob; },
      isWallpaperUploaded: async (_ref, target) => uploadedTo.has(target),
      markWallpaperUploaded: async (_ref, target) => { calls.marks++; uploadedTo.add(target); },
      uploadWallpaper: async () => { calls.uploads++; },
      downloadWallpaper: async () => { calls.downloads++; return pngBlob(); },
    },
  };
}

test('JSON publishes only the last confirmed wallpaper and excludes local bookkeeping', () => {
  const data = pendingData();
  const payload = extractSyncPayload(data, 123);
  assert.deepEqual(payload.preferences.wallpaper, published);
  assert.equal('wallpaperPublished' in payload.preferences, false);
  assert.equal('wallpaperDestination' in payload.preferences, false);
  assert.equal('blob' in payload.preferences.wallpaper, false);
  assert.equal('dataUrl' in payload.preferences.wallpaper, false);

  delete data.preferences.wallpaperPublished;
  assert.equal('wallpaper' in extractSyncPayload(data).preferences, false, 'an unuploaded first image must not be published');
  data.preferences.wallpaperPublished = published;
  data.preferences.wallpaper = settings(oldAsset, 21, { brightness: .5 });
  assert.deepEqual(extractSyncPayload(data).preferences.wallpaper, data.preferences.wallpaper, 'controls on a confirmed asset can sync immediately');
});

test('disabling a pending wallpaper publishes the safe asset and current disable revision', () => {
  const data = pendingData();
  data.preferences.wallpaper = { ...pending, enabled: false, updatedAt: 30 };
  const safe = extractSyncPayload(data).preferences.wallpaper;
  assert.equal(safe.enabled, false);
  assert.equal(safe.updatedAt, 30);
  assert.deepEqual(safe.asset, oldAsset);
  delete data.preferences.wallpaperPublished;
  assert.equal(extractSyncPayload(data).preferences.wallpaper.asset, undefined);
  assert.equal(extractSyncPayload(data).preferences.wallpaper.enabled, false);
});

test('wallpaper merge keeps pending local edits while retaining the actual safe remote snapshot', () => {
  for (const merge of [smartMerge, mergeRemoteIntoLocal]) {
    const data = pendingData();
    const merged = merge(data, remotePayload(published));
    assert.deepEqual(merged.preferences.wallpaper, pending);
    assert.deepEqual(merged.preferences.wallpaperPublished, published);
    assert.equal(merged.preferences.wallpaperDestination, destination);
    assert.deepEqual(extractSyncPayload(merged).preferences.wallpaper, published);

    const incoming = settings(remoteAsset, 30, { brightness: .6 });
    const newer = merge(data, remotePayload(incoming));
    assert.deepEqual(newer.preferences.wallpaper, incoming);
    assert.deepEqual(newer.preferences.wallpaperPublished, incoming);
  }
});

test('late sync results preserve a newer pending wallpaper without restoring removed bookmarks', () => {
  const current = pendingData();
  const incoming = createInitialData();
  incoming.bookmarks = incoming.bookmarks.slice(1);
  Object.assign(incoming.preferences, { wallpaper: published, wallpaperPublished: published, wallpaperDestination: destination });
  const retained = retainNewerDisplay(current, incoming);
  assert.deepEqual(retained.preferences.wallpaper, pending);
  assert.deepEqual(retained.preferences.wallpaperPublished, published);
  assert.equal(retained.bookmarks, incoming.bookmarks);
});

test('changing WebDAV destination clears publication proof before a JSON push', async t => {
  const data = pendingData();
  data.preferences.wallpaperDestination = 'https://old.example.test/SpaceNav/';
  data.preferences.wallpaper = published;
  let stored;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.method, 'PUT');
    stored = JSON.parse(options.body);
    return new Response(null, { status: 204 });
  });
  const result = await syncWebDav(config, data, { mode: 'push' });
  assert.equal('wallpaper' in stored.preferences, false);
  assert.deepEqual(result.mergedData.preferences.wallpaper, published);
  assert.equal(result.mergedData.preferences.wallpaperPublished, undefined);
  assert.equal(result.mergedData.preferences.wallpaperDestination, destination);
  assert.deepEqual(data.preferences.wallpaperPublished, published, 'sync must not mutate its input');
});

test('pulling metadata adopts the remote wallpaper as safe for the current destination', async t => {
  const data = createInitialData();
  Object.assign(data.preferences, { wallpaper: settings(oldAsset, 1), wallpaperPublished: settings(oldAsset, 1), wallpaperDestination: 'https://old.example.test/' });
  const remote = settings(remoteAsset, 30);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(remotePayload(remote)), { status: 200, headers: { ETag: '"remote"' } }));
  const result = await syncWebDav(config, data, { mode: 'pull' });
  assert.deepEqual(result.mergedData.preferences.wallpaper, remote);
  assert.deepEqual(result.mergedData.preferences.wallpaperPublished, remote);
  assert.equal(result.mergedData.preferences.wallpaperDestination, destination);
});

test('invalid remote wallpaper paths are sanitized before binary download can be scheduled', async t => {
  const invalid = settings({ ...remoteAsset, file: 'https://untrusted.example.test/picture.png' }, 30);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(remotePayload(invalid)), { status: 200 }));
  const pulled = await pullWebDav(config);
  assert.equal(pulled.data.preferences.wallpaper.asset, undefined);
  assert.equal(pulled.data.preferences.wallpaper.enabled, false);
});

test('bookmark JSON sync completes during delayed binary upload and retains the old safe reference', { timeout: 2000 }, async t => {
  const data = pendingData();
  data.bookmarks[0] = { ...data.bookmarks[0], name: 'Bookmark edited while image uploads', updatedAt: 20 };
  const cache = cacheDependencies(pngBlob());
  const started = deferred();
  const release = deferred();
  let transferFinished = false;
  cache.deps.uploadWallpaper = async () => { cache.calls.uploads++; started.resolve(); await release.promise; };
  const transfer = syncWallpaperAsset(config, pending, cache.deps).then(result => { transferFinished = true; return result; });
  await started.promise;
  let stored;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'GET') return new Response(JSON.stringify(remotePayload(published)), { status: 200, headers: { ETag: '"before-image"' } });
    assert.equal(options.method, 'PUT');
    stored = JSON.parse(options.body);
    return new Response(null, { status: 204 });
  });
  try {
    const result = await syncWebDav(config, data, { mode: 'auto' });
    assert.equal(result.status, 'success');
    assert.equal(result.action, 'merged');
    assert.equal(transferFinished, false);
    assert.deepEqual(stored.preferences.wallpaper, published);
    assert.equal(stored.bookmarks[0].name, 'Bookmark edited while image uploads');
  } finally { release.resolve(); }
  assert.deepEqual((await transfer).uploaded, pending);
  assert.deepEqual(data.preferences.wallpaperPublished, published, 'the worker returns an acknowledgement rather than mutating metadata');
});

test('failed binary upload retains the local cache and last safe JSON reference', async t => {
  const data = pendingData();
  const cache = cacheDependencies(pngBlob());
  const cached = cache.cached;
  cache.deps.uploadWallpaper = async () => { throw new Error('Upload unavailable'); };
  const result = await syncWallpaperAsset(config, pending, cache.deps);
  assert.equal(result.uploaded, undefined);
  assert.equal(result.error, 'Upload unavailable');
  assert.equal(cache.cached, cached);
  assert.equal(cache.calls.marks, 0);
  let stored;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    stored = JSON.parse(options.body);
    return new Response(null, { status: 204 });
  });
  await syncWebDav(config, data, { mode: 'push' });
  assert.deepEqual(stored.preferences.wallpaper, published);
});

test('a second device downloads an uncached remote image once and reuses it offline', async () => {
  const remote = settings(remoteAsset, 30);
  const cache = cacheDependencies();
  const first = await syncWallpaperAsset(config, remote, cache.deps);
  assert.deepEqual(first.uploaded, remote);
  assert.equal(cache.calls.downloads, 1);
  assert.equal(cache.calls.puts, 1);
  assert.equal(cache.calls.marks, 1);
  assert.equal(cache.calls.uploads, 0);
  cache.deps.downloadWallpaper = async () => { throw new Error('Offline'); };
  cache.deps.uploadWallpaper = async () => { throw new Error('Offline'); };
  const second = await syncWallpaperAsset(config, remote, cache.deps);
  assert.deepEqual(second.uploaded, remote);
  assert.equal(second.error, undefined);
  assert.equal(cache.calls.puts, 1);
});

test('upload markers are destination-specific and concurrent transfers recheck under the lock', { timeout: 2000 }, async () => {
  const cache = cacheDependencies(pngBlob());
  const started = deferred();
  const release = deferred();
  cache.deps.uploadWallpaper = async () => { cache.calls.uploads++; started.resolve(); await release.promise; };
  const first = syncWallpaperAsset(config, pending, cache.deps);
  await started.promise;
  const changedControls = { ...pending, brightness: .4, updatedAt: 21 };
  const second = syncWallpaperAsset(config, changedControls, cache.deps);
  release.resolve();
  const results = await Promise.all([first, second]);
  assert.equal(cache.calls.uploads, 1);
  assert.equal(cache.calls.marks, 1);
  assert.deepEqual(results[0].uploaded, pending);
  assert.deepEqual(results[1].uploaded, changedControls);
  await syncWallpaperAsset({ ...config, serverUrl: 'https://other.example.test/SpaceNav/' }, pending, cache.deps);
  assert.equal(cache.calls.uploads, 2, 'a new server needs its own completed upload');
  await syncWallpaperAsset({ ...config, username: 'another-account' }, pending, cache.deps);
  assert.equal(cache.calls.uploads, 3, 'a different account on the same server needs its own completed upload');
});

test('a failed download never stores or acknowledges a missing remote asset', async () => {
  const cache = cacheDependencies();
  cache.deps.downloadWallpaper = async () => { throw new Error('Image missing'); };
  const result = await syncWallpaperAsset(config, pending, cache.deps);
  assert.equal(result.error, 'Image missing');
  assert.equal(result.uploaded, undefined);
  assert.equal(cache.calls.puts, 0);
  assert.equal(cache.calls.marks, 0);
});

test('binary PUT uses canonical paths, real MIME, auth, and creates missing asset directories', async t => {
  mockImageDecoder(t);
  const calls = [];
  let puts = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    if (options.method === 'MKCOL') return new Response(null, { status: 201 });
    puts++;
    return new Response(null, { status: puts === 1 ? 409 : 201 });
  });
  await uploadWallpaper(config, pngRef, pngBlob());
  assert.deepEqual(calls.map(call => [call.options.method, call.url]), [
    ['PUT', targetDirUrl + pngRef.file],
    ['MKCOL', targetDirUrl],
    ['MKCOL', targetDirUrl + 'assets/'],
    ['MKCOL', targetDirUrl + 'assets/wallpapers/'],
    ['PUT', targetDirUrl + pngRef.file],
  ]);
  for (const call of calls) {
    assert.equal(call.options.headers.Authorization, 'Basic ' + btoa('user:password'));
    assert.ok(call.options.signal instanceof AbortSignal);
  }
  assert.equal(calls[0].options.headers['Content-Type'], 'image/png');
  assert.equal(calls[0].options.body instanceof Blob, true);
  assert.deepEqual(Buffer.from(await calls[0].options.body.arrayBuffer()), pngBytes);
});

test('binary GET validates bytes and normalizes a generic server MIME before caching', async t => {
  mockImageDecoder(t);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), targetDirUrl + pngRef.file);
    assert.equal(options.method, 'GET');
    assert.equal(options.cache, 'no-cache');
    assert.equal(options.headers.Authorization, 'Basic ' + btoa('user:password'));
    return new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
  });
  const blob = await downloadWallpaper(config, pngRef);
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), pngBytes);
});

test('binary transports reject traversal, remote URLs, and noncanonical extensions without fetching', async t => {
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetches++; throw new Error('must not fetch'); });
  for (const file of ['../picture.png', 'https://evil.example.test/picture.png', `assets/wallpapers/../wallpaper-${pngId}.png`, pngRef.file + '?x=1', pngRef.file + '#fragment', pngRef.file.replace('.png', '.svg')]) {
    const invalid = { ...pngRef, file };
    await assert.rejects(() => uploadWallpaper(config, invalid, pngBlob()));
    await assert.rejects(() => downloadWallpaper(config, invalid));
  }
  assert.equal(fetches, 0);
});

test('download rejects corrupt content, unsupported MIME, and unavailable images', async t => {
  mockImageDecoder(t);
  for (const response of [
    new Response('<html>error</html>', { status: 200, headers: { 'Content-Type': 'image/png' } }),
    new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 401 }),
  ]) {
    const mocked = t.mock.method(globalThis, 'fetch', async () => response);
    await assert.rejects(() => downloadWallpaper(config, pngRef));
    mocked.mock.restore();
  }
});
test('changing only the WebDAV account also requires new publication proof', async t => {
  const data = pendingData();
  data.preferences.wallpaper = published;
  let stored;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    stored = JSON.parse(options.body);
    return new Response(null, { status: 204 });
  });
  const changed = { ...config, username: 'another-account' };
  const result = await syncWebDav(changed, data, { mode: 'push' });
  assert.equal(stored.preferences.wallpaper, undefined);
  assert.equal(result.mergedData.preferences.wallpaperPublished, undefined);
  assert.equal(result.mergedData.preferences.wallpaperDestination, wallpaperDestinationKey(targetDirUrl, changed.username));
});

test('binary download aborts a stalled request after twenty seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  t.mock.method(globalThis, 'fetch', async (_url, options) => new Promise((_resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const download = downloadWallpaper(config, pngRef);
  const rejected = assert.rejects(download, /同步超时/);
  assert.ok(signal instanceof AbortSignal);
  t.mock.timers.tick(19_999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  await rejected;
});

test('a cache write failure never acknowledges a downloaded image', async () => {
  const cache = cacheDependencies();
  cache.deps.putWallpaperBlob = async () => { throw new Error('Cache unavailable'); };
  const result = await syncWallpaperAsset(config, pending, cache.deps);
  assert.equal(result.error, 'Cache unavailable');
  assert.equal(result.uploaded, undefined);
  assert.equal(cache.calls.marks, 0);
});
test('oversized Content-Length is rejected before reading or caching the wallpaper body', async t => {
  let reads = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull() { reads++; throw new Error('Oversized body must not be read'); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  t.mock.method(globalThis, 'fetch', async () => new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'image/png', 'Content-Length': String(15 * 1024 * 1024 + 1) },
  }));
  const cache = cacheDependencies();
  cache.deps.downloadWallpaper = downloadWallpaper;
  const result = await syncWallpaperAsset(config, settings(pngRef, 30), cache.deps);
  assert.match(result.error, /15 MB/);
  assert.equal(result.uploaded, undefined);
  assert.equal(reads, 0);
  assert.equal(cancelled, true);
  assert.equal(cache.calls.puts, 0);
  assert.equal(cache.calls.marks, 0);
});

test('streamed wallpaper bytes are capped even when Content-Length understates the body', async t => {
  let reads = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      reads++;
      if (reads === 1) controller.enqueue(new Uint8Array(15 * 1024 * 1024));
      else if (reads === 2) controller.enqueue(new Uint8Array(1));
      else throw new Error('Download must stop at the byte limit');
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  t.mock.method(globalThis, 'fetch', async () => new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'image/png', 'Content-Length': '1' },
  }));
  const cache = cacheDependencies();
  cache.deps.downloadWallpaper = downloadWallpaper;
  const result = await syncWallpaperAsset(config, settings(pngRef, 30), cache.deps);
  assert.match(result.error, /15 MB/);
  assert.equal(result.uploaded, undefined);
  assert.equal(reads, 2);
  assert.equal(cancelled, true);
  assert.equal(cache.calls.puts, 0);
  assert.equal(cache.calls.marks, 0);
});

test('plain bookmark push, initialization, and identical sync do not add wallpaper bookkeeping', async t => {
  for (const scenario of [
    { mode: 'push', action: 'pushed' },
    { mode: 'auto', action: 'pushed', missing: true },
    { mode: 'auto', action: 'identical' },
  ]) {
    const data = createInitialData();
    data.preferences.updatedAt = 20;
    const stored = JSON.stringify(extractSyncPayload(data, 10));
    const mocked = t.mock.method(globalThis, 'fetch', async (_url, options) => {
      if (options.method === 'GET') return new Response(scenario.missing ? null : stored, { status: scenario.missing ? 404 : 200 });
      assert.equal(options.method, 'PUT');
      assert.equal('wallpaperDestination' in JSON.parse(options.body).preferences, false);
      return new Response(null, { status: 204 });
    });
    const result = await syncWebDav(config, data, { mode: scenario.mode });
    assert.equal(result.action, scenario.action);
    assert.equal(result.mergedData, undefined);
    assert.equal('wallpaperDestination' in data.preferences, false);
    mocked.mock.restore();
  }
});

test('a fresh device binds its first remote wallpaper to the active destination', async t => {
  const remote = settings(remoteAsset, 30);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(remotePayload(remote)), { status: 200 }));
  const result = await syncWebDav(config, createInitialData(), { mode: 'pull' });
  assert.deepEqual(result.mergedData.preferences.wallpaper, remote);
  assert.deepEqual(result.mergedData.preferences.wallpaperPublished, remote);
  assert.equal(result.mergedData.preferences.wallpaperDestination, destination);
});
test('a concurrent metadata retry binds a newly discovered remote wallpaper to the destination', async t => {
  const data = createInitialData();
  data.preferences.updatedAt = 20;
  data.bookmarks[0] = { ...data.bookmarks[0], name: 'Concurrent local bookmark edit', updatedAt: 20 };
  const remote = settings(remoteAsset, 30);
  let gets = 0;
  let puts = 0;
  let stored;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'GET') {
      gets++;
      return new Response(JSON.stringify(remotePayload(gets === 1 ? undefined : remote)), {
        status: 200, headers: { ETag: gets === 1 ? '"before"' : '"after"' },
      });
    }
    puts++;
    assert.equal(options.headers['If-Match'], puts === 1 ? '"before"' : '"after"');
    stored = JSON.parse(options.body);
    return new Response(null, { status: puts === 1 ? 412 : 204 });
  });
  const result = await syncWebDav(config, data, { mode: 'auto' });
  assert.equal(gets, 2);
  assert.equal(puts, 2);
  assert.deepEqual(result.mergedData.preferences.wallpaperPublished, remote);
  assert.equal(result.mergedData.preferences.wallpaperDestination, destination);
  assert.deepEqual(stored.preferences.wallpaper, remote);
  assert.equal(stored.bookmarks[0].name, 'Concurrent local bookmark edit');
});

test('WebDAV 上传与下载 JPEG 和 WebP 原图保持原始字节与扩展名一致', async t => {
  mockImageDecoder(t);
  const uploads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    uploads.push({ url: String(url), options });
    if (options.method === 'MKCOL') return new Response(null, { status: 201 });
    if (options.method === 'PUT') return new Response(null, { status: 201 });
    if (options.method === 'GET') {
      const isJpeg = String(url).endsWith('.jpg');
      const body = isJpeg ? jpegBytes : webpBytes;
      const type = isJpeg ? 'image/jpeg' : 'image/webp';
      return new Response(body, { status: 200, headers: { 'Content-Type': type } });
    }
    return new Response(null, { status: 404 });
  });

  // 1. JPEG upload & download
  await uploadWallpaper(config, jpegRef, jpegBlob());
  assert.equal(uploads[0].options.headers['Content-Type'], 'image/jpeg');
  assert.ok(uploads[0].url.endsWith(`assets/wallpapers/wallpaper-${jpegId}.jpg`));
  assert.deepEqual(Buffer.from(await uploads[0].options.body.arrayBuffer()), jpegBytes);

  const downloadedJpeg = await downloadWallpaper(config, jpegRef);
  assert.equal(downloadedJpeg.type, 'image/jpeg');
  assert.deepEqual(Buffer.from(await downloadedJpeg.arrayBuffer()), jpegBytes);

  // 2. WebP upload & download
  uploads.length = 0;
  await uploadWallpaper(config, webpRef, webpBlob());
  assert.equal(uploads[0].options.headers['Content-Type'], 'image/webp');
  assert.ok(uploads[0].url.endsWith(`assets/wallpapers/wallpaper-${webpId}.webp`));
  assert.deepEqual(Buffer.from(await uploads[0].options.body.arrayBuffer()), webpBytes);

  const downloadedWebp = await downloadWallpaper(config, webpRef);
  assert.equal(downloadedWebp.type, 'image/webp');
  assert.deepEqual(Buffer.from(await downloadedWebp.arrayBuffer()), webpBytes);
});

test('断网恢复后可正常重试壁纸同步', async () => {
  const cache = cacheDependencies(jpegBlob());
  let networkOnline = false;
  cache.deps.uploadWallpaper = async () => {
    if (!networkOnline) throw new Error('Network offline');
    cache.calls.uploads++;
  };
  const targetSetting = settings(jpegRef, 30);

  // 1st attempt fails due to network
  const failed = await syncWallpaperAsset(config, targetSetting, cache.deps);
  assert.equal(failed.error, 'Network offline');
  assert.equal(failed.uploaded, undefined);
  assert.equal(cache.calls.uploads, 0);
  assert.equal(cache.calls.marks, 0);

  // Network recovers, 2nd attempt succeeds
  networkOnline = true;
  const recovered = await syncWallpaperAsset(config, targetSetting, cache.deps);
  assert.deepEqual(recovered.uploaded, targetSetting);
  assert.equal(recovered.error, undefined);
  assert.equal(cache.calls.uploads, 1);
  assert.equal(cache.calls.marks, 1);
});

test('三套主题（warm-gray, ocean-glass, graphite-glass）与壁纸同步互不干扰', () => {
  for (const theme of ['warm-gray', 'ocean-glass', 'graphite-glass']) {
    const data = pendingData();
    data.preferences.theme = theme;
    data.preferences.themeUpdatedAt = 50;

    const payload = extractSyncPayload(data, 100);
    assert.equal(payload.preferences.theme, theme);
    assert.deepEqual(payload.preferences.wallpaper, published);

    const remote = remotePayload(published);
    remote.preferences.theme = theme;
    remote.preferences.themeUpdatedAt = 60;
    const merged = smartMerge(data, remote);
    assert.equal(merged.preferences.theme, theme);
    assert.deepEqual(merged.preferences.wallpaper, pending);
  }
});