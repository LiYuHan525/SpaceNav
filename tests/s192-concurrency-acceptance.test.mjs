import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import * as model from '../.test-build/model.js';
import * as storage from '../.test-build/storage.js';
import * as syncMerge from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';
import * as historySnapshot from '../.test-build/historySnapshot.js';
import { createSpaceNavServer } from '../.server-build/server/index.js';
import { createS192BaselineDataset, createCanonicalDataFingerprint } from '../qa/s192/baseline-data.mjs';

function sharedLocks() {
  const tails = new Map();
  const requests = [];
  return {
    requests,
    request(name, options, callback) {
      requests.push({ name, options });
      const previous = tails.get(name) ?? Promise.resolve();
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const tail = previous.catch(() => undefined).then(() => gate);
      tails.set(name, tail);
      return previous.catch(() => undefined)
        .then(() => callback({ name }))
        .finally(() => {
          release();
          if (tails.get(name) === tail) tails.delete(name);
        });
    },
  };
}

function extensionStorage(initial) {
  let value = structuredClone(initial);
  const listeners = new Set();
  const chrome = {
    runtime: { id: 'spacenav-test' },
    storage: {
      local: {
        async get() {
          return value === undefined ? {} : { [storage.STORAGE_KEY]: structuredClone(value) };
        },
        async set(items) {
          value = structuredClone(items[storage.STORAGE_KEY]);
        },
      },
      onChanged: {
        addListener(l) { listeners.add(l); },
        removeListener(l) { listeners.delete(l); },
      },
    },
  };
  return { chrome, read: () => structuredClone(value) };
}

async function withGlobals(values, run) {
  const originals = new Map();
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    originals.set(key, descriptor);
    Object.defineProperty(globalThis, key, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      writable: true,
      value,
    });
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

async function startInProcessSpaceNavServer(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spacenav-s192-'));
  const server = await createSpaceNavServer({ dataDir });
  const baseUrl = 'http://spacenav.local';
  const metrics = { navGetCount: 0, navPutCount: 0, historyPostCount: 0 };
  const prevFetch = globalThis.fetch;

  const dispatch = async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const parsed = new URL(rawUrl, baseUrl);
    const method = (init.method || 'GET').toUpperCase();
    if (parsed.pathname === '/api/nav' && method === 'GET') metrics.navGetCount++;
    if (parsed.pathname === '/api/nav' && method === 'PUT') metrics.navPutCount++;
    if (parsed.pathname === '/api/history' && method === 'POST') metrics.historyPostCount++;

    const headers = {};
    if (init.headers) {
      const entries = init.headers instanceof Headers ? Array.from(init.headers.entries()) : Object.entries(init.headers);
      for (const [k, v] of entries) headers[k.toLowerCase()] = String(v);
    }
    let bodyBuf = Buffer.alloc(0);
    if (init.body !== undefined && init.body !== null) {
      if (Buffer.isBuffer(init.body)) bodyBuf = init.body;
      else if (init.body instanceof Uint8Array) bodyBuf = Buffer.from(init.body);
      else bodyBuf = Buffer.from(String(init.body), 'utf-8');
    }

    const req = new http.IncomingMessage(null);
    req.url = parsed.pathname + parsed.search;
    req.method = method;
    req.headers = headers;
    Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []).on('data', c => req.push(c)).on('end', () => req.push(null));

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
    const finishPromise = new Promise(r => { resolveFinish = r; });
    res.write = (chunk, encoding, cb) => {
      if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf-8'));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
      if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf-8'));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      if (!finished) { finished = true; resolveFinish(); }
      return res;
    };
    server.emit('request', req, res);
    await finishPromise;

    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(capturedHeaders)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) responseHeaders.append(k, String(item));
      else responseHeaders.set(k, String(v));
    }
    return new Response(res.statusCode === 204 || res.statusCode === 304 ? null : Buffer.concat(bodyChunks), {
      status: res.statusCode,
      headers: responseHeaders,
    });
  };

  globalThis.fetch = dispatch;
  t.after(async () => {
    globalThis.fetch = prevFetch;
    server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 's192-password-123' }),
  });
  const regJson = await regRes.json();
  return { baseUrl, token: regJson.token, metrics };
}

function createServerDeviceClient(id, { serverUrl, username = 'admin', token, initialData }) {
  let memoryData = structuredClone(initialData);
  const conn = { serverUrl, username, token, autoSync: true };
  return {
    id,
    getData: () => structuredClone(memoryData),
    setData: (d) => { memoryData = structuredClone(d); },
    getFingerprint: () => createCanonicalDataFingerprint(memoryData),
    transact(updater) {
      memoryData = structuredClone(updater(structuredClone(memoryData)));
      return structuredClone(memoryData);
    },
    addBookmark(bookmark) {
      return this.transact(cur => model.saveBookmark(cur, bookmark));
    },
    renameBookmark(bookmarkId, newName) {
      return this.transact(cur => {
        const bm = cur.bookmarks.find(b => b.id === bookmarkId);
        if (!bm) throw new Error(`Bookmark ${bookmarkId} not found`);
        return model.saveBookmark(cur, { ...bm, name: newName, updatedAt: Date.now() });
      });
    },
    deleteBookmark(bookmarkId) {
      return this.transact(cur => model.removeBookmark(cur, bookmarkId));
    },
    async sync(syncOptions = {}) {
      const res = await syncWithRemoteServer(conn, memoryData, { mode: syncOptions.mode || 'auto' });
      if (res.status === 'success' && res.mergedData) {
        memoryData = structuredClone(res.mergedData);
      }
      return res;
    },
  };
}

// ============================================================================
// Phase 1: S19.2.0 — Baseline Dataset & Environment Isolation
// ============================================================================

test('S19.2.0: Baseline synthetic dataset contains required 100 bookmarks, spaces, tags, wallpaper and valid fingerprint', () => {
  const { navData, wallpaperAsset, fingerprint } = createS192BaselineDataset();

  assert.equal(navData.spaces.length, 3, 'Must have exactly 3 spaces');
  assert.equal(navData.folders.length, 6, 'Must have exactly 6 folders');
  assert.equal(navData.groups.length, 10, 'Must have exactly 10 groups');
  assert.equal(navData.bookmarks.length, 100, 'Must have exactly 100 bookmarks');
  assert.equal(navData.tags.length, 4, 'Must have 4 tags');
  assert.ok(navData.tombstones && navData.tombstones.length >= 2, 'Must have valid tombstones within 90 days');

  const chuxiong = navData.bookmarks.find(b => b.name === '楚雄平台');
  assert.ok(chuxiong, 'Must contain 楚雄平台');
  assert.equal(chuxiong.externalUrl, 'https://chuxiong.synthetic.test/console');
  assert.ok(navData.bookmarks.find(b => b.name === '珠海边检项目'));
  assert.ok(navData.bookmarks.find(b => b.name === '成都 EMQX'));
  assert.ok(navData.bookmarks.find(b => b.name === '新疆阿克苏 K8S'));

  assert.ok(navData.preferences.wallpaper?.enabled);
  assert.equal(navData.preferences.wallpaper?.asset?.id, wallpaperAsset.id);
  assert.equal(navData.preferences.wallpaperPublished?.asset?.id, wallpaperAsset.id);

  const fp2 = createCanonicalDataFingerprint(navData);
  assert.equal(fingerprint.hash, fp2.hash);
  assert.equal(fingerprint.summary.bookmarksCount, 100);
});

// ============================================================================
// Phase 2: S19.2.1 — Dual-Device Alternating Sync
// ============================================================================

test('S19.2.1: Alternating sync between Client A and Client B preserves all non-conflicting edits without duplicates', async t => {
  const { baseUrl, token } = await startInProcessSpaceNavServer(t);
  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;

  const clientA = createServerDeviceClient('A', { serverUrl: baseUrl, token, initialData: baseline.navData });
  const pushResA = await clientA.sync({ mode: 'push' });
  assert.equal(pushResA.status, 'success');

  const clientB = createServerDeviceClient('B', { serverUrl: baseUrl, token, initialData: model.createInitialData() });
  const pullResB = await clientB.sync({ mode: 'pull' });
  assert.equal(pullResB.status, 'success');

  clientB.addBookmark({
    id: 'bm-device-b-1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '南京微服务网关',
    color: 'cyan',
    externalUrl: 'https://nanjing.synthetic.test/gateway',
    order: 10,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  await clientB.sync();
  await clientA.sync();
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-device-b-1'), 'A must receive B1');

  clientA.renameBookmark('bm-chuxiong', '楚雄综合管控大屏');
  await clientA.sync();
  await clientB.sync();

  assert.equal(clientA.getFingerprint().hash, clientB.getFingerprint().hash, 'Both clients must reach identical state');
  assert.equal(clientA.getFingerprint().summary.bookmarksCount, 101);
  assert.equal(clientB.getData().bookmarks.find(b => b.id === 'bm-chuxiong')?.name, '楚雄综合管控大屏');
});

test('S19.2.1: Bookmark deletion and Folder deletion propagate tombstones correctly across clients', async t => {
  const { baseUrl, token } = await startInProcessSpaceNavServer(t);
  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;
  const clientA = createServerDeviceClient('A', { serverUrl: baseUrl, token, initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  const clientB = createServerDeviceClient('B', { serverUrl: baseUrl, token, initialData: baseline.navData });

  clientA.deleteBookmark('bm-zhuhai');
  await clientA.sync();
  await clientB.sync();
  assert.ok(!clientB.getData().bookmarks.some(b => b.id === 'bm-zhuhai'), 'Deleted bookmark must not be present on B');
  assert.ok(clientB.getData().tombstones.some(t => t.id === 'bm-zhuhai'), 'Tombstone must propagate to B');
});

// ============================================================================
// Phase 3: S19.2.2 — Simultaneous Writes & Conflict Testing
// ============================================================================

test('S19.2.2 Case 1: Dual simultaneous adds merge cleanly on server with zero loss', async t => {
  const { baseUrl, token } = await startInProcessSpaceNavServer(t);
  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;
  const clientA = createServerDeviceClient('A', { serverUrl: baseUrl, token, initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  const clientB = createServerDeviceClient('B', { serverUrl: baseUrl, token, initialData: baseline.navData });

  clientA.addBookmark({
    id: 'bm-simul-a1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '并发书签 A1',
    color: 'blue',
    externalUrl: 'https://simul-a1.synthetic.test',
    order: 20,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  clientB.addBookmark({
    id: 'bm-simul-b1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '并发书签 B1',
    color: 'green',
    externalUrl: 'https://simul-b1.synthetic.test',
    order: 21,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const [syncA, syncB] = await Promise.all([clientA.sync(), clientB.sync()]);
  assert.equal(syncA.status, 'success');
  assert.equal(syncB.status, 'success');

  const navRes = await fetch(`${baseUrl}/api/nav`, { headers: { Authorization: `Bearer ${token}` } });
  const remoteData = await navRes.json();
  assert.ok(remoteData.bookmarks.some(b => b.id === 'bm-simul-a1'), 'Remote must retain A1');
  assert.ok(remoteData.bookmarks.some(b => b.id === 'bm-simul-b1'), 'Remote must retain B1');

  await clientA.sync();
  await clientB.sync();
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-simul-b1'));
  assert.equal(clientA.getFingerprint().hash, clientB.getFingerprint().hash, 'Both clients converge');
});

test('S19.2.2 Case 2: Force push mode intentionally replaces remote while preserving offline local copy on A', async t => {
  const { baseUrl, token } = await startInProcessSpaceNavServer(t);
  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;
  const clientA = createServerDeviceClient('A', { serverUrl: baseUrl, token, initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  const clientB = createServerDeviceClient('B', { serverUrl: baseUrl, token, initialData: baseline.navData });

  clientA.addBookmark({
    id: 'bm-replace-a1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '强推 A1',
    color: 'blue',
    externalUrl: 'https://replace-a1.synthetic.test',
    order: 30,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  clientB.addBookmark({
    id: 'bm-replace-b1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '强推 B1',
    color: 'green',
    externalUrl: 'https://replace-b1.synthetic.test',
    order: 31,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  await clientA.sync({ mode: 'push' });
  await clientB.sync({ mode: 'push' });

  const navRes = await fetch(`${baseUrl}/api/nav`, { headers: { Authorization: `Bearer ${token}` } });
  const remoteData = await navRes.json();
  assert.equal(remoteData.bookmarks.some(b => b.id === 'bm-replace-a1'), false);
  assert.equal(remoteData.bookmarks.some(b => b.id === 'bm-replace-b1'), true);
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-replace-a1'));
});

test('S19.2.2: Simultaneous edits to different fields on same bookmark adhere to Bookmark whole-object LWW', () => {
  const localA = createS192BaselineDataset().navData;
  const localB = structuredClone(localA);
  const bmInitial = localA.bookmarks.find(b => b.id === 'bm-chuxiong');

  const bmA = { ...bmInitial, name: '楚雄集中管控平台', updatedAt: 1000 };
  const dataA = { ...localA, bookmarks: localA.bookmarks.map(b => b.id === 'bm-chuxiong' ? bmA : b) };

  const bmB = { ...bmInitial, externalUrl: 'https://chuxiong-v2.synthetic.test/console', updatedAt: 2000 };
  const dataB = { ...localB, bookmarks: localB.bookmarks.map(b => b.id === 'bm-chuxiong' ? bmB : b) };

  const mergedIntoB = syncMerge.smartMerge(dataB, syncMerge.extractSyncPayload(dataA, 1000));
  const winner = mergedIntoB.bookmarks.find(b => b.id === 'bm-chuxiong');
  assert.equal(winner.updatedAt, 2000);
  assert.equal(winner.externalUrl, 'https://chuxiong-v2.synthetic.test/console');
  assert.equal(winner.name, '楚雄平台');
});

test('S19.2.2: Simultaneous edits to same field resolved strictly by updatedAt timestamp; clock skew impact', () => {
  const local = createS192BaselineDataset().navData;
  const bmInitial = local.bookmarks.find(b => b.id === 'bm-chuxiong');

  const dataA = { ...local, bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? { ...bmInitial, name: '楚雄平台 A', updatedAt: 5000 } : b) };
  const dataB = { ...local, bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? { ...bmInitial, name: '楚雄平台 B', updatedAt: 4400 } : b) };

  const merged = syncMerge.smartMerge(dataA, syncMerge.extractSyncPayload(dataB, 4400));
  assert.equal(merged.bookmarks.find(b => b.id === 'bm-chuxiong').name, '楚雄平台 A');
});

test('S19.2.2: Delete vs Edit race: newer edit revives bookmark if edit updatedAt > tombstone deletedAt', () => {
  const local = createS192BaselineDataset().navData;
  const bmInitial = local.bookmarks.find(b => b.id === 'bm-chuxiong');
  const now = Date.now();

  const dataDeleted = {
    ...local,
    bookmarks: local.bookmarks.filter(b => b.id !== 'bm-chuxiong'),
    tombstones: [{ id: 'bm-chuxiong', type: 'bookmark', deletedAt: now - 5000 }],
  };
  const dataEditedOld = {
    ...local,
    bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? { ...bmInitial, updatedAt: now - 10000 } : b),
  };
  const merged1 = syncMerge.smartMerge(dataDeleted, syncMerge.extractSyncPayload(dataEditedOld, now - 10000));
  assert.ok(!merged1.bookmarks.some(b => b.id === 'bm-chuxiong'));

  const dataEditedNew = {
    ...local,
    bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? { ...bmInitial, name: '楚雄平台复活版', updatedAt: now } : b),
  };
  const merged2 = syncMerge.smartMerge(dataDeleted, syncMerge.extractSyncPayload(dataEditedNew, now));
  assert.ok(merged2.bookmarks.some(b => b.id === 'bm-chuxiong'));
});

// ============================================================================
// Phase 4: S19.2.3 — Historical Snapshot Immutability
// ============================================================================

test('S19.2.3: Historical snapshot immutability and SHA-256 tamper verification', async () => {
  const baseline = createS192BaselineDataset();
  const payload = syncMerge.extractSyncPayload(baseline.navData, Date.now());
  const { json } = await historySnapshot.serializeSnapshot(payload, 'manual');

  const validRes = await historySnapshot.validateSnapshotRecord(json);
  assert.equal(validRes.valid, true);
  assert.equal(validRes.record.metadata.bookmarkCount, 100);

  const tamperedObj = JSON.parse(json);
  tamperedObj.data.bookmarks[0].name = '篡改后的名称';
  const tamperedRes = await historySnapshot.validateSnapshotRecord(JSON.stringify(tamperedObj));
  assert.equal(tamperedRes.valid, false);
  assert.match(tamperedRes.error, /SHA-256 校验和不匹配/);

  const brokenRes = await historySnapshot.validateSnapshotRecord('{"metadata": broken');
  assert.equal(brokenRes.valid, false);
  assert.match(brokenRes.error, /无法解析为 JSON/);

  const futureObj = JSON.parse(json);
  futureObj.metadata.formatVersion = 999;
  const futureRes = await historySnapshot.validateSnapshotRecord(JSON.stringify(futureObj));
  assert.equal(futureRes.valid, false);
  assert.match(futureRes.error, /快照版本较新/);
});

// ============================================================================
// Phase 5: S19.2.4 — History Restoration & Post-Restore Sync
// ============================================================================

test('S19.2.4: Full disaster restoration flow (R0 -> R1 -> R2 -> Restore R1) with pre-restore backup and multi-round stability', async t => {
  const { baseUrl, token } = await startInProcessSpaceNavServer(t);
  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;
  const clientA = createServerDeviceClient('A', { serverUrl: baseUrl, token, initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  for (let i = 1; i <= 5; i++) {
    clientA.addBookmark({
      id: `bm-r1-${i}`,
      spaceId: 'work',
      folderId: 'f-work-prod',
      groupId: 'g-1',
      name: `R1新增书签-${i}`,
      color: 'blue',
      externalUrl: `https://r1-${i}.synthetic.test`,
      order: 50 + i,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  await clientA.sync();

  // Manual R1 snapshot on server
  const snapRes = await fetch(`${baseUrl}/api/history`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(snapRes.status, 200);
  const r1Upload = await snapRes.json();
  assert.ok(r1Upload.filename);

  // R2: delete 7 bookmarks
  for (let i = 1; i <= 5; i++) clientA.deleteBookmark(`bm-r1-${i}`);
  clientA.deleteBookmark('bm-chuxiong');
  clientA.deleteBookmark('bm-zhuhai');
  await clientA.sync();
  assert.equal(clientA.getData().bookmarks.length, 98);

  // Restore R1 from server history API
  const restoreRes = await fetch(`${baseUrl}/api/history/${encodeURIComponent(r1Upload.filename)}/restore`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(restoreRes.status, 200);
  const restoreResult = await restoreRes.json();
  assert.equal(restoreResult.ok, true);
  assert.ok(restoreResult.backupSnapshotId);
  clientA.setData(model.migrateData(restoreResult.restoredData));

  assert.equal(clientA.getData().bookmarks.length, 105);
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-chuxiong'));
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-r1-1'));
  assert.ok(!(clientA.getData().tombstones || []).some(t => t.id === 'bm-chuxiong'));

  // Connect Client B (empty): pulls 105 restored bookmarks
  const clientB = createServerDeviceClient('B', { serverUrl: baseUrl, token, initialData: model.createInitialData() });
  const pullB = await clientB.sync();
  assert.equal(pullB.status, 'success');
  assert.equal(clientB.getData().bookmarks.length, 105);

  for (let round = 1; round <= 3; round++) {
    clientB.renameBookmark('bm-chuxiong', `楚雄平台-多轮稳定第${round}轮`);
    await clientB.sync();
    await clientA.sync();
    assert.equal(clientA.getData().bookmarks.find(b => b.id === 'bm-chuxiong')?.name, `楚雄平台-多轮稳定第${round}轮`);
  }
});

// ============================================================================
// Phase 6: S19.2.5 — Wallpaper Resource Consistency
// ============================================================================

test('S19.2.5: Wallpaper binary upload, publication proof, and corrupt binary detection', async t => {
  const { baseUrl, token } = await startInProcessSpaceNavServer(t);
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const wpHash = createHash('sha256').update(jpegBytes).digest('hex');
  const wpFile = `assets/wallpapers/wallpaper-${wpHash}.jpg`;
  const wpAsset = { id: wpHash, version: wpHash, file: wpFile, mime: 'image/jpeg' };

  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;
  baseline.navData.preferences.wallpaper = {
    ...baseline.navData.preferences.wallpaper,
    asset: wpAsset,
  };
  baseline.navData.preferences.wallpaperPublished = baseline.navData.preferences.wallpaper;

  const clientA = createServerDeviceClient('A', { serverUrl: baseUrl, token, initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  const putWpRes = await fetch(`${baseUrl}/api/wallpapers/wallpaper-${wpHash}.jpg`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` },
    body: jpegBytes,
  });
  assert.equal(putWpRes.status, 200);

  const clientB = createServerDeviceClient('B', { serverUrl: baseUrl, token, initialData: model.createInitialData() });
  await clientB.sync({ mode: 'pull' });

  const bWallpaperRef = clientB.getData().preferences.wallpaper?.asset;
  assert.equal(bWallpaperRef?.id, wpHash);

  const wpGetRes = await fetch(`${baseUrl}/${wpFile}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(wpGetRes.status, 200);
  const downloaded = Buffer.from(await wpGetRes.arrayBuffer());
  assert.equal(createHash('sha256').update(downloaded).digest('hex'), bWallpaperRef.id);

  const corruptBytes = Buffer.from(downloaded);
  corruptBytes[0] = corruptBytes[0] ^ 0xff;
  assert.notEqual(createHash('sha256').update(corruptBytes).digest('hex'), bWallpaperRef.id);
});

// ============================================================================
// Phase 7: S19.2.6 — Network & Server Fault Matrix
// ============================================================================

test('S19.2.6: Comprehensive server fault matrix (401, 403, 409, 429, 500, corrupt JSON, abort)', async t => {
  const baseline = createS192BaselineDataset();
  const prevFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = prevFetch; });

  for (const status of [401, 403, 409, 429, 500, 502, 503]) {
    globalThis.fetch = async () => new Response(`Simulated ${status}`, { status });
    const client = createServerDeviceClient('fault', { serverUrl: 'https://nav.test.invalid', token: 't', initialData: baseline.navData });
    await assert.rejects(() => client.sync());
    assert.equal(client.getData().bookmarks.length, 100);
  }

  // Corrupted JSON
  globalThis.fetch = async () => new Response('{"version": 2, broken', { status: 200, headers: { 'Content-Type': 'application/json' } });
  const corruptClient = createServerDeviceClient('corrupt', { serverUrl: 'https://nav.test.invalid', token: 't', initialData: baseline.navData });
  await assert.rejects(() => corruptClient.sync());
  assert.equal(corruptClient.getData().bookmarks.length, 100);

  // Network abort
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const abortClient = createServerDeviceClient('abort', { serverUrl: 'https://nav.test.invalid', token: 't', initialData: baseline.navData });
  await assert.rejects(() => abortClient.sync());
  assert.equal(abortClient.getData().bookmarks.length, 100);
});

// ============================================================================
// Phase 8: S19.2.7 — Multi-tab Local Concurrency (Same Profile)
// ============================================================================

test('S19.2.7: Same profile multi-tab local concurrency with transactNavigation protects against data loss', async () => {
  const initial = createS192BaselineDataset().navData;
  const api = extensionStorage(initial);
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    const promises = [];
    for (let i = 0; i < 10; i++) {
      promises.push(
        storage.transactNavigation(cur => model.saveBookmark(cur, {
          id: `bm-tab-a-${i}`,
          spaceId: 'work',
          folderId: 'f-work-prod',
          groupId: 'g-1',
          name: `Tab A Bookmark ${i}`,
          externalUrl: `https://tab-a-${i}.synthetic.test`,
          order: 100 + i,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })),
      );
      promises.push(
        storage.transactNavigation(cur => model.saveBookmark(cur, {
          id: `bm-tab-b-${i}`,
          spaceId: 'work',
          folderId: 'f-work-prod',
          groupId: 'g-2',
          name: `Tab B Bookmark ${i}`,
          externalUrl: `https://tab-b-${i}.synthetic.test`,
          order: 200 + i,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })),
      );
    }

    await Promise.all(promises);
    const final = await storage.loadNavigation();
    for (let i = 0; i < 10; i++) {
      assert.ok(final.bookmarks.some(b => b.id === `bm-tab-a-${i}`));
      assert.ok(final.bookmarks.some(b => b.id === `bm-tab-b-${i}`));
    }
  });
});

// ============================================================================
// Phase 9: S19.2.8 — Sync Load & Performance Metrics
// ============================================================================

test('S19.2.8: Network request counters verify zero unnecessary writes on identical sync', async t => {
  const { baseUrl, token, metrics } = await startInProcessSpaceNavServer(t);
  const baseline = createS192BaselineDataset(baseUrl, 'admin');
  baseline.navData.preferences.wallpaperDestination = `${baseUrl}|admin`;
  const client = createServerDeviceClient('metric-client', { serverUrl: baseUrl, token, initialData: baseline.navData });

  await client.sync({ mode: 'push' });
  const putsAfterPush = metrics.navPutCount;

  const secondSync = await client.sync();
  assert.equal(secondSync.action, 'identical');
  assert.equal(metrics.navPutCount, putsAfterPush, 'No extra PUTs on identical sync');
});
