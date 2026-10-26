import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createInitialData } from '../.test-build/model.js';
import { acknowledgeWallpaper, wallpaperDestinationKey } from '../.test-build/wallpaperModel.js';
import { resolveWebDavUrls, syncWebDav } from '../.test-build/webdav.js';
import { syncWallpaperAsset } from '../.test-build/wallpaperSync.js';

// Real HTTP transport; browser decoding and each device's cache are explicit test doubles.
test('HTTP wallpaper publication waits for binary PUT while bookmarks sync independently', async t => {
  const previousDecoder = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  t.after(() => { if (previousDecoder === undefined) delete globalThis.createImageBitmap; else globalThis.createImageBitmap = previousDecoder; });
  const bytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082', 'hex');
  const id = createHash('sha256').update(bytes).digest('hex');
  const ref = { id, version: id, file: `assets/wallpapers/wallpaper-${id}.png`, mime: 'image/png' };
  const blob = new Blob([bytes], { type: ref.mime });
  let remote, image, failImages = true, failDownloads = false, revision = 0;
  const events = [];
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Basic ${Buffer.from('qa:qa').toString('base64')}`) { res.writeHead(401).end(); return; }
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'MKCOL') { res.writeHead(201).end(); return; }
    if (path === `/SpaceNav/${ref.file}`) {
      if (req.method === 'PUT') {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        events.push({ kind: 'image-put', success: !failImages });
        if (failImages) { res.writeHead(503).end(); return; }
        assert.equal(req.headers['content-type'], ref.mime);
        image = Buffer.concat(chunks); res.writeHead(201).end(); return;
      }
      events.push({ kind: 'image-get', success: !failDownloads });
      res.writeHead(failDownloads ? 503 : image ? 200 : 404, { 'Content-Type': ref.mime });
      res.end(failDownloads ? undefined : image); return;
    }
    if (path !== '/SpaceNav/spacenav-data.json') { res.writeHead(404).end(); return; }
    if (req.method === 'GET') {
      res.writeHead(remote ? 200 : 404, { 'Content-Type': 'application/json', ETag: `"qa-${revision}"` });
      res.end(remote ? JSON.stringify(remote) : undefined); return;
    }
    if (req.headers['if-match'] && req.headers['if-match'] !== `"qa-${revision}"`) { res.writeHead(412).end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    remote = JSON.parse(Buffer.concat(chunks).toString()); revision++;
    events.push({ kind: 'json-put', wallpaper: remote.preferences.wallpaper?.asset?.id });
    res.writeHead(201, { ETag: `"qa-${revision}"` }).end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const config = { serverUrl: `http://127.0.0.1:${server.address().port}/SpaceNav/`, username: 'qa', password: 'qa', autoSync: true };
  const destination = wallpaperDestinationKey(resolveWebDavUrls(config).targetDirUrl, config.username);
  const cache = initial => {
    let value = initial; const uploaded = new Set();
    return {
      getWallpaperBlob: async () => value,
      putWallpaperBlob: async (_ref, next) => { value = next; },
      isWallpaperUploaded: async (_ref, target) => uploaded.has(target),
      markWallpaperUploaded: async (_ref, target) => { uploaded.add(target); },
    };
  };
  let a = createInitialData();
  a.spaces = [{ ...a.spaces[0], id: 'qa', name: 'Synthetic QA' }]; a.folders = []; a.groups = [];
  a.bookmarks = [{ ...a.bookmarks[0], id: 'qa-1', spaceId: 'qa', folderId: null, groupId: undefined, name: 'QA', internalUrl: '', externalUrl: 'https://example.test' }];
  a.preferences = { ...a.preferences, spaceId: 'qa', selectedFolders: {}, updatedAt: 10,
    wallpaper: { enabled: true, asset: ref, brightness: .75, blur: 6, overlay: .3, updatedAt: 10 } };
  const cacheA = cache(blob);
  assert.match((await syncWallpaperAsset(config, a.preferences.wallpaper, cacheA)).error, /503/);
  await syncWebDav(config, a, { mode: 'push' });
  assert.equal(remote.preferences.wallpaper, undefined);
  a.bookmarks.push({ ...a.bookmarks[0], id: 'qa-2', name: 'Another QA', externalUrl: 'https://example.test/2' });
  await syncWebDav(config, a, { mode: 'smart' });
  assert.equal(remote.bookmarks.length, 2); assert.equal(remote.preferences.wallpaper, undefined);

  failImages = false;
  const uploaded = await syncWallpaperAsset(config, a.preferences.wallpaper, cacheA);
  assert.equal(uploaded.error, undefined); assert.deepEqual(image, bytes);
  a = acknowledgeWallpaper(a, uploaded.uploaded, destination);
  await syncWebDav(config, a, { mode: 'smart' });
  const put = events.findIndex(e => e.kind === 'image-put' && e.success);
  const published = events.findIndex(e => e.kind === 'json-put' && e.wallpaper === id);
  assert.ok(put >= 0 && published > put);
  assert.equal(remote.bookmarks.length, 2);
  assert.equal(JSON.stringify(remote).includes('blob:'), false);
  assert.equal('wallpaperPublished' in remote.preferences, false);

  const b = (await syncWebDav(config, createInitialData(), { mode: 'pull' })).mergedData;
  const cacheB = cache(null); failDownloads = true;
  assert.match((await syncWallpaperAsset(config, b.preferences.wallpaper, cacheB)).error, /503/);
  assert.equal(await cacheB.getWallpaperBlob(ref), null);
  failDownloads = false;
  assert.equal((await syncWallpaperAsset(config, b.preferences.wallpaper, cacheB)).error, undefined);
  assert.deepEqual(Buffer.from(await (await cacheB.getWallpaperBlob(ref)).arrayBuffer()), bytes);
  const count = events.filter(e => e.kind === 'image-get').length;
  assert.equal((await syncWallpaperAsset(config, b.preferences.wallpaper, cacheB)).error, undefined);
  assert.equal(events.filter(e => e.kind === 'image-get').length, count);
});
