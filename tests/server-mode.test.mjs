import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import zlib from 'node:zlib';

const { createSpaceNavServer } = await import('../.server-build/server/index.js');
const {
  downloadWallpaperFromServer,
  fetchServerNavigation,
  syncWithRemoteServer,
  uploadWallpaperToServer,
} = await import('../.test-build/apiClient.js');
const { createInitialData } = await import('../.test-build/model.js');
const { generateUuid } = await import('../.test-build/id.js');
const { sha256Hex, sha256HexSync } = await import('../.test-build/sha256.js');
const { prepareWallpaper, validateWallpaperBlob } = await import('../.test-build/wallpaperImage.js');
const { acknowledgeWallpaper, updateWallpaper, wallpaperDestinationKey } = await import('../.test-build/wallpaperModel.js');

async function makeTempDir(prefix = 'spacenav-server-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function createInProcessFetch(server, baseUrl = 'http://spacenav.local') {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const parsed = new URL(rawUrl, baseUrl);
    const method = (init.method || 'GET').toUpperCase();

    const headers = {};
    if (init.headers) {
      const entries =
        init.headers instanceof Headers
          ? Array.from(init.headers.entries())
          : Object.entries(init.headers);
      for (const [k, v] of entries) {
        headers[k.toLowerCase()] = String(v);
      }
    }

    let bodyBuf = Buffer.alloc(0);
    if (init.body !== undefined && init.body !== null) {
      if (Buffer.isBuffer(init.body)) bodyBuf = init.body;
      else if (init.body instanceof Blob) bodyBuf = Buffer.from(await init.body.arrayBuffer());
      else if (init.body instanceof Uint8Array) bodyBuf = Buffer.from(init.body);
      else if (init.body instanceof ArrayBuffer) bodyBuf = Buffer.from(init.body);
      else bodyBuf = Buffer.from(String(init.body), 'utf-8');
    }

    const req = new http.IncomingMessage(null);
    req.url = parsed.pathname + parsed.search;
    req.method = method;
    req.headers = headers;
    if (bodyBuf.length > 0) req.push(bodyBuf);
    req.push(null);

    const res = new http.ServerResponse(req);
    const bodyChunks = [];
    const capturedHeaders = {};
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => {
      capturedHeaders[name.toLowerCase()] = value;
      return origSetHeader(name, value);
    };
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (statusCode, ...rest) => {
      const hdrs = typeof rest[0] === 'object' && rest[0] !== null ? rest[0] : (typeof rest[1] === 'object' && rest[1] !== null ? rest[1] : null);
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) capturedHeaders[k.toLowerCase()] = v;
      }
      return origWriteHead(statusCode, ...rest);
    };
    let finished = false;
    let resolveFinish;
    const finishPromise = new Promise((resolve) => {
      resolveFinish = resolve;
    });

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        bodyChunks.push(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf-8'),
        );
      }
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
      }
      if (chunk) {
        bodyChunks.push(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf-8'),
        );
      }
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      if (!finished) {
        finished = true;
        resolveFinish();
      }
      return res;
    };

    server.emit('request', req, res);
    await finishPromise;

    const body = Buffer.concat(bodyChunks);
    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(capturedHeaders)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) responseHeaders.append(k, String(item));
      } else {
        responseHeaders.set(k, String(v));
      }
    }
    const nullBodyStatus = res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD';
    return new Response(nullBodyStatus ? null : body, { status: res.statusCode, headers: responseHeaders });
  };
}

async function startTestServer(dataDir, distDir) {
  const server = await createSpaceNavServer({ dataDir, ...(distDir ? { distDir } : {}) });
  const baseUrl = 'http://spacenav.local';
  const prevFetch = globalThis.fetch;
  const serverFetch = createInProcessFetch(server, baseUrl);
  globalThis.fetch = serverFetch;
  return {
    baseUrl,
    fetch: serverFetch,
    close: async () => {
      globalThis.fetch = prevFetch;
      server.close();
    },
  };
}

function makeScryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

test('Server multi-user auth, CORS, registration toggle, password invalidation, and user isolation', async (t) => {
  const dataDir = await makeTempDir();
  const srv = await startTestServer(dataDir);
  t.after(async () => {
    await srv.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  // 1. Fresh server is uninitialized and blocks protected routes
  const initialSessionRes = await fetch(`${srv.baseUrl}/api/auth/session`);
  assert.equal(initialSessionRes.status, 200);
  const initialSession = await initialSessionRes.json();
  assert.equal(initialSession.serverMode, true);
  assert.equal(initialSession.initialized, false);
  assert.equal(initialSession.authenticated, false);

  const unauthNavRes = await fetch(`${srv.baseUrl}/api/nav`);
  assert.equal(unauthNavRes.status, 401);

  // 2. CORS preflight & Access-Control-Allow-Origin reflection
  const corsRes = await fetch(`${srv.baseUrl}/api/nav`, {
    method: 'OPTIONS',
    headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
  });
  assert.equal(corsRes.status, 204);
  assert.equal(corsRes.headers.get('access-control-allow-origin'), 'chrome-extension://abcdefghijklmnop');
  assert.ok((corsRes.headers.get('access-control-expose-headers') || '').includes('ETag'));

  // 3. First user registered becomes admin
  const regAdminRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'chrome-extension://abcdefghijklmnop' },
    body: JSON.stringify({ username: 'admin', password: 'admin-password-123' }),
  });
  assert.equal(regAdminRes.status, 200);
  assert.equal(regAdminRes.headers.get('access-control-allow-origin'), 'chrome-extension://abcdefghijklmnop');
  const regAdminJson = await regAdminRes.json();
  assert.equal(regAdminJson.ok, true);
  assert.equal(regAdminJson.user.username, 'admin');
  assert.equal(regAdminJson.user.role, 'admin');
  assert.ok(regAdminJson.token);
  const adminCookie = regAdminRes.headers.get('set-cookie').split(';')[0];
  const adminToken = regAdminJson.token;

  // Admin writes a bookmark
  const adminNavData = createInitialData();
  adminNavData.bookmarks.push({
    id: 'bm-admin-1',
    spaceId: adminNavData.spaces[0].id,
    folderId: null,
    groupId: null,
    title: 'Admin Secret Bookmark',
    url: 'https://admin.example.com',
    order: 0,
    updatedAt: 1000,
  });
  adminNavData.preferences.updatedAt = 1000;

  const putAdminNav = await fetch(`${srv.baseUrl}/api/nav`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ data: adminNavData, mode: 'replace' }),
  });
  assert.equal(putAdminNav.status, 200);

  // 4. Default allowRegistration=true allows alice to self-register; admin disabling it blocks public register
  const regAliceRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'alice-password-123' }),
  });
  assert.equal(regAliceRes.status, 200);
  const aliceJson = await regAliceRes.json();
  assert.equal(aliceJson.user.role, 'user');
  const aliceToken = aliceJson.token;

  const disableRegRes = await fetch(`${srv.baseUrl}/api/auth/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ allowRegistration: false }),
  });
  assert.equal(disableRegRes.status, 200);

  const blockRegRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'bob', password: 'bob-password-123' }),
  });
  assert.equal(blockRegRes.status, 400);

  // Alice only gets clean initial bookmarks, cannot see admin's bookmarks, and cannot manage users
  const aliceNavRes = await fetch(`${srv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceNavRes.status, 200);
  const aliceNav = await aliceNavRes.json();
  assert.ok(!aliceNav.bookmarks.some((b) => b.id === 'bm-admin-1'));

  const aliceUsersRes = await fetch(`${srv.baseUrl}/api/auth/users`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceUsersRes.status, 403);

  // 5. Wallpaper upload isolation
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const pngSha = crypto.createHash('sha256').update(pngBytes).digest('hex');
  const wpFilename = `wallpaper-${pngSha}.png`;
  const uploadRes = await fetch(`${srv.baseUrl}/api/wallpapers/${wpFilename}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'image/png',
      Authorization: `Bearer ${adminToken}`,
    },
    body: pngBytes,
  });
  assert.equal(uploadRes.status, 200);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.ok, true);

  const adminWpGet = await fetch(`${srv.baseUrl}/assets/wallpapers/${wpFilename}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminWpGet.status, 200);

  const aliceWpGet = await fetch(`${srv.baseUrl}/assets/wallpapers/${wpFilename}`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceWpGet.status, 404);

  // 6. Changing password invalidates old tokens and cookies, returns fresh token
  const chgRes = await fetch(`${srv.baseUrl}/api/auth/password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ currentPassword: 'admin-password-123', newPassword: 'new-admin-password-456' }),
  });
  assert.equal(chgRes.status, 200);
  const chgJson = await chgRes.json();
  assert.ok(chgJson.token && chgJson.token !== adminToken);

  const oldTokenNav = await fetch(`${srv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(oldTokenNav.status, 401);

  const newTokenNav = await fetch(`${srv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${chgJson.token}` },
  });
  assert.equal(newTokenNav.status, 200);

  // 7. Admin can list and delete alice
  const usersListRes = await fetch(`${srv.baseUrl}/api/auth/users`, {
    headers: { Authorization: `Bearer ${chgJson.token}` },
  });
  assert.equal(usersListRes.status, 200);
  const usersList = await usersListRes.json();
  assert.equal(usersList.users.length, 2);

  const delAliceRes = await fetch(`${srv.baseUrl}/api/auth/users/${aliceJson.user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${chgJson.token}` },
  });
  assert.equal(delAliceRes.status, 200);
  const delAliceJson = await delAliceRes.json();
  assert.equal(delAliceJson.users.length, 1);

  // Alice's token is now rejected
  const deletedAliceNav = await fetch(`${srv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(deletedAliceNav.status, 401);
});

test('Legacy single-user config.json + spacenav-data.json automatically migrates into admin account', async (t) => {
  const dataDir = await makeTempDir('spacenav-legacy-migrate-');
  t.after(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  // Seed legacy layout directly on disk (config.json uses passwordSalt + passwordHash)
  const legacyPassword = 'legacy-secret-password';
  const legacySalt = crypto.randomBytes(16).toString('hex');
  const legacyHash = crypto.scryptSync(legacyPassword, Buffer.from(legacySalt, 'hex'), 64).toString('hex');
  await fs.writeFile(
    path.join(dataDir, 'config.json'),
    JSON.stringify({ passwordSalt: legacySalt, passwordHash: legacyHash, updatedAt: 5000 }),
    'utf-8',
  );
  const legacyData = createInitialData();
  const baseCount = legacyData.bookmarks.length;
  legacyData.bookmarks.push({
    id: 'bm-legacy',
    spaceId: legacyData.spaces[0].id,
    folderId: null,
    groupId: null,
    name: 'Legacy Bookmark',
    externalUrl: 'https://legacy.example.com',
    order: 0,
    updatedAt: 5000,
  });
  legacyData.preferences.updatedAt = 5000;
  await fs.writeFile(path.join(dataDir, 'spacenav-data.json'), JSON.stringify(legacyData), 'utf-8');
  const legacyWpName = `wallpaper-${'a'.repeat(64)}.png`;
  await fs.mkdir(path.join(dataDir, 'wallpapers'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'wallpapers', legacyWpName), Buffer.from([1, 2, 3, 4]));

  const srv = await startTestServer(dataDir);
  t.after(async () => {
    await srv.close();
  });

  const sessionRes = await fetch(`${srv.baseUrl}/api/auth/session`);
  const session = await sessionRes.json();
  assert.equal(session.initialized, true);

  // Login as migrated 'admin' using legacy password
  const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: legacyPassword }),
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.user.username, 'admin');
  assert.equal(loginJson.user.role, 'admin');

  const navRes = await fetch(`${srv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${loginJson.token}` },
  });
  assert.equal(navRes.status, 200);
  const navJson = await navRes.json();
  assert.equal(navJson.bookmarks.length, baseCount + 1);
  assert.ok(navJson.bookmarks.some((b) => b.id === 'bm-legacy' && b.name === 'Legacy Bookmark'));

  const wpRes = await fetch(`${srv.baseUrl}/assets/wallpapers/${legacyWpName}`, {
    headers: { Authorization: `Bearer ${loginJson.token}` },
  });
  assert.equal(wpRes.status, 200);
});

test('Chrome extension bidirectional sync & server history snapshots preserve concurrent edits and tombstones', async (t) => {
  const dataDir = await makeTempDir('spacenav-sync-test-');
  const srv = await startTestServer(dataDir);
  t.after(async () => {
    await srv.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  // Register admin
  const regRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'sync-password-123' }),
  });
  const { token } = await regRes.json();
  const conn = {
    serverUrl: srv.baseUrl,
    username: 'admin',
    token,
    role: 'admin',
    autoSync: true,
  };

  // Device A pushes initial bookmarks
  const t0 = Date.now() - 5000;
  let devA = createInitialData();
  const baseBookmarks = devA.bookmarks.length;
  const spaceId = devA.spaces[0].id;
  devA.bookmarks.push(
    { id: 'bm-1', spaceId, folderId: null, groupId: null, name: 'One', externalUrl: 'https://one.test', order: 0, updatedAt: t0 },
    { id: 'bm-2', spaceId, folderId: null, groupId: null, name: 'Two', externalUrl: 'https://two.test', order: 1, updatedAt: t0 },
  );
  devA.preferences.updatedAt = t0;
  const syncA1 = await syncWithRemoteServer(conn, devA);
  assert.equal(syncA1.status, 'success');
  assert.equal(syncA1.mergedData.bookmarks.length, baseBookmarks + 2);
  devA = syncA1.mergedData;

  // Fresh Device B (never modified locally) pulls automatically
  const devBEmpty = createInitialData();
  const syncB1 = await syncWithRemoteServer(conn, devBEmpty);
  assert.equal(syncB1.action, 'pulled');
  assert.equal(syncB1.mergedData.bookmarks.length, baseBookmarks + 2);
  let devB = syncB1.mergedData;

  // Create a manual server snapshot before destructive changes
  const snapRes = await fetch(`${srv.baseUrl}/api/history`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(snapRes.status, 200);
  const snapJson = await snapRes.json();
  assert.ok(snapJson.filename);

  // Concurrent offline edits: Device A deletes bm-1 (tombstone), Device B adds bm-3
  const tDel = Date.now() - 1000;
  const tAdd = Date.now() - 500;
  devA = {
    ...devA,
    bookmarks: devA.bookmarks.filter((b) => b.id !== 'bm-1'),
    tombstones: [{ id: 'bm-1', type: 'bookmark', deletedAt: tDel }],
    preferences: { ...devA.preferences, updatedAt: tDel },
  };
  devB = {
    ...devB,
    bookmarks: [
      ...devB.bookmarks,
      { id: 'bm-3', spaceId, folderId: null, groupId: null, name: 'Three', externalUrl: 'https://three.test', order: 2, updatedAt: tAdd },
    ],
    preferences: { ...devB.preferences, updatedAt: tAdd },
  };

  // Device A syncs first, then Device B syncs
  await syncWithRemoteServer(conn, devA);
  const syncB2 = await syncWithRemoteServer(conn, devB);
  assert.equal(syncB2.status, 'success');
  assert.ok(!syncB2.mergedData.bookmarks.some((b) => b.id === 'bm-1'));
  assert.ok(syncB2.mergedData.bookmarks.some((b) => b.id === 'bm-2'));
  assert.ok(syncB2.mergedData.bookmarks.some((b) => b.id === 'bm-3'));

  // Restore snapshot -> bm-1 and bm-2 return (bm-3 removed by replace restore)
  const restoreRes = await fetch(`${srv.baseUrl}/api/history/${encodeURIComponent(snapJson.filename)}/restore`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(restoreRes.status, 200);
  const restoreJson = await restoreRes.json();
  assert.ok(restoreJson.restoredData.bookmarks.some((b) => b.id === 'bm-1'));
  assert.ok(restoreJson.restoredData.bookmarks.some((b) => b.id === 'bm-2'));
  assert.ok(!restoreJson.restoredData.bookmarks.some((b) => b.id === 'bm-3'));
});

test('Pure-JS SHA-256 fallback enables HTTP Web UI to prepare and validate wallpapers without crypto.subtle', async () => {
  const samples = [
    new Uint8Array(0),
    new TextEncoder().encode('abc'),
    new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    new Uint8Array(Array.from({ length: 1024 }, (_, i) => (i * 131 + 17) & 0xff)),
  ];
  for (const sample of samples) {
    const expected = crypto.createHash('sha256').update(sample).digest('hex');
    assert.equal(sha256HexSync(sample), expected);
  }

  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origBitmap = globalThis.createImageBitmap;
  try {
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: (arr) => crypto.randomFillSync(arr) },
      configurable: true,
    });
    globalThis.createImageBitmap = async () => ({ width: 1920, height: 1080, close() {} });

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(await sha256Hex(pngBytes), crypto.createHash('sha256').update(pngBytes).digest('hex'));

    const file = new File([pngBytes], 'wallpaper.png', { type: 'image/png' });
    const { ref, blob } = await prepareWallpaper(file);
    await validateWallpaperBlob(ref, blob);
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
    if (origBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = origBitmap;
  }
});

test('Chrome extension wallpaper syncs to Server and HTTP Web UI downloads and validates it', async (t) => {
  const dataDir = await makeTempDir('spacenav-wp-e2e-');
  const srv = await startTestServer(dataDir);
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origBitmap = globalThis.createImageBitmap;

  t.after(async () => {
    await srv.close();
    await fs.rm(dataDir, { recursive: true, force: true });
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
    if (origBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = origBitmap;
  });

  globalThis.createImageBitmap = async () => ({ width: 1280, height: 720, close() {} });

  const regRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'wp-password-123' }),
  });
  assert.equal(regRes.status, 200);
  const { token } = await regRes.json();
  const conn = { serverUrl: srv.baseUrl, username: 'admin', token, autoSync: true };

  // 1. Extension (secure context) prepares, uploads, acknowledges, and syncs a JPEG wallpaper
  const jpegBytes = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 2, 3, 4, 5]);
  const wpFile = new File([jpegBytes], 'hero.jpg', { type: 'image/jpeg' });
  const { ref, blob } = await prepareWallpaper(wpFile);

  await uploadWallpaperToServer(ref, blob, { serverUrl: srv.baseUrl, token });
  const destination = wallpaperDestinationKey(srv.baseUrl, 'admin');
  let extData = updateWallpaper(createInitialData(), { asset: ref, enabled: true, fit: 'cover' });
  extData = acknowledgeWallpaper(extData, extData.preferences.wallpaper, destination);

  const syncRes = await syncWithRemoteServer(conn, extData);
  assert.equal(syncRes.status, 'success');
  assert.ok(syncRes.action === 'pushed' || syncRes.action === 'merged');
  assert.equal(syncRes.mergedData?.preferences.wallpaper?.asset?.id, ref.id);

  // 2. Web UI in non-HTTPS HTTP browser (no crypto.subtle) loads nav JSON and downloads wallpaper
  Object.defineProperty(globalThis, 'crypto', {
    value: { getRandomValues: (arr) => crypto.randomFillSync(arr) },
    configurable: true,
  });

  const webNav = await fetchServerNavigation({ serverUrl: srv.baseUrl, token });
  assert.equal(webNav.data.preferences.wallpaper?.enabled, true);
  assert.equal(webNav.data.preferences.wallpaper?.asset?.id, ref.id);

  const downloaded = await downloadWallpaperFromServer(webNav.data.preferences.wallpaper.asset, {
    serverUrl: srv.baseUrl,
    token,
  });
  const downloadedBytes = new Uint8Array(await downloaded.arrayBuffer());
  assert.deepEqual(downloadedBytes, jpegBytes);
});

function parseZipArchive(zipBuffer) {
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= 0; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP EOCD header missing');
  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 8);
  const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  const files = new Map();
  let ptr = centralOffset;
  for (let i = 0; i < entryCount; i += 1) {
    assert.equal(zipBuffer.readUInt32LE(ptr), 0x02014b50);
    const method = zipBuffer.readUInt16LE(ptr + 10);
    const crc = zipBuffer.readUInt32LE(ptr + 16);
    const compSize = zipBuffer.readUInt32LE(ptr + 20);
    const uncompSize = zipBuffer.readUInt32LE(ptr + 24);
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const localOffset = zipBuffer.readUInt32LE(ptr + 42);
    const name = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    assert.equal(zipBuffer.readUInt32LE(localOffset), 0x04034b50);
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawPayload = zipBuffer.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(rawPayload) : rawPayload;
    assert.equal(data.length, uncompSize);
    assert.equal(zlib.crc32(data) >>> 0, crc);
    files.set(name, data);
  }
  return files;
}

test('Admin server backup endpoint exports full ZIP archive that restores cleanly onto a new server', async (t) => {
  const dataDir = await makeTempDir('spacenav-backup-src-');
  const restoredDir = await makeTempDir('spacenav-backup-dst-');
  const srv = await startTestServer(dataDir);
  t.after(async () => {
    await srv.close();
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(restoredDir, { recursive: true, force: true });
  });

  // Register admin and alice
  const adminReg = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin-backup-pass' }),
  });
  const { token: adminToken, user: adminUser } = await adminReg.json();

  const aliceReg = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'alice-backup-pass' }),
  });
  const { token: aliceToken, user: aliceUser } = await aliceReg.json();
  await fetch(`${srv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });

  // Save a bookmark & wallpaper for admin, plus a favicon cache file and .tmp file that should be excluded
  const adminNavData = createInitialData();
  adminNavData.bookmarks.push({
    id: 'bm-backup-test',
    spaceId: adminNavData.spaces[0].id,
    folderId: null,
    groupId: null,
    name: 'Migrated Site',
    externalUrl: 'https://migrated.example.com',
    order: 0,
    updatedAt: Date.now(),
  });
  await fetch(`${srv.baseUrl}/api/nav`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ data: adminNavData, mode: 'replace' }),
  });

  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 4, 3, 2, 1]);
  const pngSha = crypto.createHash('sha256').update(pngBytes).digest('hex');
  const wpName = `wallpaper-${pngSha}.png`;
  await fetch(`${srv.baseUrl}/api/wallpapers/${wpName}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png', Authorization: `Bearer ${adminToken}` },
    body: pngBytes,
  });

  await fs.mkdir(path.join(dataDir, 'favicons'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'favicons', 'skip.png'), Buffer.from([9, 9, 9]));
  await fs.writeFile(path.join(dataDir, 'users', adminUser.id, 'partial.tmp'), Buffer.from('tmp'));

  // Unauthenticated & non-admin must be blocked
  const anonRes = await fetch(`${srv.baseUrl}/api/admin/backup`);
  assert.equal(anonRes.status, 401);
  const aliceRes = await fetch(`${srv.baseUrl}/api/admin/backup`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceRes.status, 403);

  // Admin downloads full ZIP backup
  const backupRes = await fetch(`${srv.baseUrl}/api/admin/backup`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.headers.get('content-type'), 'application/zip');
  assert.match(backupRes.headers.get('content-disposition') || '', /spacenav-server-backup-.*\.zip/);

  const zipBuf = Buffer.from(await backupRes.arrayBuffer());
  const archive = parseZipArchive(zipBuf);

  assert.ok(archive.has('users.json'));
  assert.ok(archive.has('backup-manifest.json'));
  assert.ok(archive.has(`users/${adminUser.id}/spacenav-data.json`));
  assert.ok(archive.has(`users/${aliceUser.id}/spacenav-data.json`));
  assert.deepEqual(archive.get(`users/${adminUser.id}/wallpapers/${wpName}`), pngBytes);
  assert.ok(!Array.from(archive.keys()).some(k => k.includes('favicons/') || k.endsWith('.tmp')));

  // Extract ZIP directly into a brand-new server dataDir and verify login + bookmarks + wallpaper work!
  for (const [entryPath, content] of archive.entries()) {
    const target = path.join(restoredDir, entryPath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  await srv.close();

  const migratedSrv = await startTestServer(restoredDir);
  t.after(async () => {
    await migratedSrv.close();
  });

  const loginRes = await fetch(`${migratedSrv.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin-backup-pass' }),
  });
  assert.equal(loginRes.status, 200);
  const migratedLogin = await loginRes.json();

  const migratedNavRes = await fetch(`${migratedSrv.baseUrl}/api/nav`, {
    headers: { Authorization: `Bearer ${migratedLogin.token}` },
  });
  const migratedNav = await migratedNavRes.json();
  assert.ok(migratedNav.bookmarks.some(b => b.id === 'bm-backup-test'));

  const migratedWpRes = await fetch(`${migratedSrv.baseUrl}/assets/wallpapers/${wpName}`, {
    headers: { Authorization: `Bearer ${migratedLogin.token}` },
  });
  assert.equal(migratedWpRes.status, 200);
  assert.deepEqual(Buffer.from(await migratedWpRes.arrayBuffer()), pngBytes);
});

test('generateUuid produces valid RFC 4122 v4 UUIDs even when crypto.randomUUID is unavailable over HTTP', () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(generateUuid(), uuidRe);

  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: (arr) => crypto.randomFillSync(arr) },
      configurable: true,
    });
    const first = generateUuid();
    const second = generateUuid();
    assert.match(first, uuidRe);
    assert.match(second, uuidRe);
    assert.notEqual(first, second);
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }
});

test('Authenticated Web users can download the packaged browser extension ZIP', async (t) => {
  const dataDir = await makeTempDir('spacenav-ext-dl-data-');
  const distDir = await makeTempDir('spacenav-ext-dl-dist-');
  await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
  await fs.writeFile(
    path.join(distDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'SpaceNav', version: '1.2.3' }),
    'utf8',
  );
  await fs.writeFile(path.join(distDir, 'index.html'), '<!doctype html><html></html>', 'utf8');
  await fs.writeFile(path.join(distDir, 'assets', 'app.js'), 'console.log("ok");', 'utf8');

  const srv = await startTestServer(dataDir, distDir);
  t.after(async () => {
    await srv.close();
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(distDir, { recursive: true, force: true });
  });

  // Unauthenticated request rejected
  const unauthRes = await fetch(`${srv.baseUrl}/api/extension/download`);
  assert.equal(unauthRes.status, 401);

  // Admin & ordinary logged-in user can download
  await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin-password-123' }),
  });
  const aliceReg = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'alice-password-123' }),
  });
  const { token: aliceToken } = await aliceReg.json();

  const dlRes = await fetch(`${srv.baseUrl}/api/extension/download`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers.get('content-type'), 'application/zip');
  assert.match(dlRes.headers.get('content-disposition') || '', /spacenav-extension-v1\.2\.3\.zip/);

  const entries = parseZipArchive(Buffer.from(await dlRes.arrayBuffer()));
  assert.ok(entries.has('manifest.json'));
  assert.ok(entries.has('index.html'));
  assert.equal(entries.get('assets/app.js').toString('utf8'), 'console.log("ok");');
});
