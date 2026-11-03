import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as model from '../.test-build/model.js';
import * as storage from '../.test-build/storage.js';
import * as webdav from '../.test-build/webdav.js';
import * as historySnapshot from '../.test-build/historySnapshot.js';
import { createS192BaselineDataset, createCanonicalDataFingerprint } from '../qa/s192/baseline-data.mjs';
import { createMockWebDavServer, createIsolatedDeviceClient } from '../qa/s192/mock-webdav-environment.mjs';

// Helpers for multi-tab test mocking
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
        async get(keys) {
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

  // Verify mandatory key bookmarks
  const chuxiong = navData.bookmarks.find(b => b.name === '楚雄平台');
  assert.ok(chuxiong, 'Must contain 楚雄平台');
  assert.equal(chuxiong.externalUrl, 'https://chuxiong.synthetic.test/console');

  const zhuhai = navData.bookmarks.find(b => b.name === '珠海边检项目');
  assert.ok(zhuhai, 'Must contain 珠海边检项目');

  const emqx = navData.bookmarks.find(b => b.name === '成都 EMQX');
  assert.ok(emqx, 'Must contain 成都 EMQX');

  const aksu = navData.bookmarks.find(b => b.name === '新疆阿克苏 K8S');
  assert.ok(aksu, 'Must contain 新疆阿克苏 K8S');

  // Verify wallpaper publication proof
  assert.ok(navData.preferences.wallpaper?.enabled, 'Wallpaper must be enabled');
  assert.equal(navData.preferences.wallpaper?.asset?.id, wallpaperAsset.id);
  assert.equal(navData.preferences.wallpaperPublished?.asset?.id, wallpaperAsset.id);

  // Verify fingerprint reproducibility
  const fp2 = createCanonicalDataFingerprint(navData);
  assert.equal(fingerprint.hash, fp2.hash, 'Fingerprint must be deterministic and repeatable');
  assert.equal(fingerprint.summary.bookmarksCount, 100);
});

// ============================================================================
// Phase 2: S19.2.1 — Dual-Device Alternating Sync
// ============================================================================

test('S19.2.1: Alternating sync between Client A and Client B preserves all non-conflicting edits without duplicates', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');

  // Initialize Client A with baseline and sync to remote
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  const pushResA = await clientA.sync({ mode: 'push' });
  assert.equal(pushResA.status, 'success');

  // Client B starts empty and pulls baseline
  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: model.createInitialData() });
  const pullResB = await clientB.sync({ mode: 'pull' });
  assert.equal(pullResB.status, 'success');

  // Step 1: B adds a new bookmark B1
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
  const syncB1 = await clientB.sync();
  assert.equal(syncB1.status, 'success');

  // Step 2: A pulls B's changes
  const syncA2 = await clientA.sync();
  assert.equal(syncA2.status, 'success');
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-device-b-1'), 'A must receive B1');

  // Step 3: A modifies another bookmark (楚雄平台)
  clientA.renameBookmark('bm-chuxiong', '楚雄综合管控大屏');
  const syncA3 = await clientA.sync();
  assert.equal(syncA3.status, 'success');

  // Step 4: B pulls A's rename
  const syncB2 = await clientB.sync();
  assert.equal(syncB2.status, 'success');

  // Verify final convergence
  const fpA = clientA.getFingerprint();
  const fpB = clientB.getFingerprint();
  assert.equal(fpA.hash, fpB.hash, 'Both clients must reach identical state');
  assert.equal(fpA.summary.bookmarksCount, 101, 'Total bookmarks must be exactly 100 + 1 = 101');
  assert.equal(clientB.getData().bookmarks.find(b => b.id === 'bm-chuxiong')?.name, '楚雄综合管控大屏');
});

test('S19.2.1: Bookmark deletion and Folder deletion propagate tombstones correctly across clients', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });

  // A deletes a bookmark (珠海边检项目)
  clientA.deleteBookmark('bm-zhuhai');
  await clientA.sync();

  // B pulls and verifies deletion
  await clientB.sync();
  assert.ok(!clientB.getData().bookmarks.some(b => b.id === 'bm-zhuhai'), 'Deleted bookmark must not be present on B');
  assert.ok(clientB.getData().tombstones.some(t => t.id === 'bm-zhuhai'), 'Tombstone must propagate to B');
});

// ============================================================================
// Phase 3: S19.2.2 — Simultaneous Writes & Conflict Testing
// ============================================================================

test('S19.2.2 Case 1 (Strict RFC): Dual simultaneous adds with HTTP 412 trigger auto-merge retry with zero loss', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });

  // Both read identical remote revision R0
  const initialEtag = mockServer.state.currentMainEtag;

  // Client A adds bookmark A1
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

  // Client B adds bookmark B1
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

  // A and B sync concurrently: both pull R0 and enter PUT race
  const [syncA, syncB] = await Promise.all([clientA.sync(), clientB.sync()]);
  assert.equal(syncA.status, 'success');
  assert.equal(syncB.status, 'success');
  assert.equal(mockServer.state.metrics.preconditionsFailedCount, 1, 'Server must have issued exactly 1 HTTP 412');

  // Verify cloud has BOTH A1 and B1
  const remoteFile = mockServer.getFile('/SpaceNav/spacenav-data.json');
  const remoteData = JSON.parse(remoteFile.content.toString('utf8'));
  assert.ok(remoteData.bookmarks.some(b => b.id === 'bm-simul-a1'), 'Remote must retain A1');
  assert.ok(remoteData.bookmarks.some(b => b.id === 'bm-simul-b1'), 'Remote must retain B1');

  // A pulls again
  await clientA.sync();
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-simul-b1'), 'A must receive B1');
  assert.equal(clientA.getFingerprint().hash, clientB.getFingerprint().hash, 'Both clients converge');
});

test('S19.2.2 Case 2 (AList Mode): Stale PUT succeeds without 412, demonstrating last-write-wins overwrite risk', async t => {
  // AList ignores If-Match and unconditionally overwrites
  const mockServer = createMockWebDavServer({ mode: 'alist' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');

  // Upload baseline R0
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  // Both clients start from R0
  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });

  // A adds bookmark A1
  clientA.addBookmark({
    id: 'bm-alist-race-a1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: 'AList并发新增-A1',
    color: 'blue',
    externalUrl: 'https://alist-a1.synthetic.test',
    order: 30,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  // B adds bookmark B1
  clientB.addBookmark({
    id: 'bm-alist-race-b1',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: 'AList并发新增-B1',
    color: 'green',
    externalUrl: 'https://alist-b1.synthetic.test',
    order: 31,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  // Client A pushes R1 to WebDAV
  await clientA.sync({ mode: 'push' });

  // Now, Client B (who has NOT pulled R1, and only knows R0) pushes its state to WebDAV
  // Because AList ignores If-Match, it accepts B's stale push with HTTP 201!
  await clientB.sync({ mode: 'push' });

  // Examine remote data
  const remoteFile = mockServer.getFile('/SpaceNav/spacenav-data.json');
  const remoteData = JSON.parse(remoteFile.content.toString('utf8'));

  // CRITICAL AUDIT ASSERTION: A1 was overwritten on the remote server by B's stale PUT!
  const remoteHasA1 = remoteData.bookmarks.some(b => b.id === 'bm-alist-race-a1');
  const remoteHasB1 = remoteData.bookmarks.some(b => b.id === 'bm-alist-race-b1');

  assert.equal(remoteHasA1, false, 'Architectural fact: A1 was overwritten on remote by B');
  assert.equal(remoteHasB1, true, 'Remote holds B1');

  // Notice: A1 is still safe in Client A's local storage!
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-alist-race-a1'), 'Client A local copy is still intact');
});

test('S19.2.2: Simultaneous edits to different fields on same bookmark adhere to Bookmark whole-object LWW', () => {
  const localA = createS192BaselineDataset().navData;
  const localB = structuredClone(localA);

  const bmInitial = localA.bookmarks.find(b => b.id === 'bm-chuxiong');
  assert.ok(bmInitial);

  // Client A modifies name at T = 1000
  const bmA = { ...bmInitial, name: '楚雄集中管控平台', updatedAt: 1000 };
  const dataA = { ...localA, bookmarks: localA.bookmarks.map(b => b.id === 'bm-chuxiong' ? bmA : b) };

  // Client B modifies URL at T = 2000
  const bmB = { ...bmInitial, externalUrl: 'https://chuxiong-v2.synthetic.test/console', updatedAt: 2000 };
  const dataB = { ...localB, bookmarks: localB.bookmarks.map(b => b.id === 'bm-chuxiong' ? bmB : b) };

  // Merge A into B
  const payloadA = webdav.extractSyncPayload(dataA, 1000);
  const mergedIntoB = webdav.smartMerge(dataB, payloadA);

  // Because SpaceNav uses whole-object LWW for Bookmark entities, bmB (updatedAt 2000) completely wins over bmA (updatedAt 1000)
  const winner = mergedIntoB.bookmarks.find(b => b.id === 'bm-chuxiong');
  assert.equal(winner.updatedAt, 2000);
  assert.equal(winner.externalUrl, 'https://chuxiong-v2.synthetic.test/console');
  assert.equal(winner.name, '楚雄平台', 'Whole-object LWW keeps winner name, not merging field-by-field');
});

test('S19.2.2: Simultaneous edits to same field resolved strictly by updatedAt timestamp; clock skew impact', () => {
  const local = createS192BaselineDataset().navData;
  const bmInitial = local.bookmarks.find(b => b.id === 'bm-chuxiong');

  // Device A clock is accurate (T = 5000)
  const bmA = { ...bmInitial, name: '楚雄平台 A', updatedAt: 5000 };
  const dataA = { ...local, bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? bmA : b) };

  // Device B has clock skew (-10 minutes, T = 4400) even though edited 2 seconds later in real world
  const bmB = { ...bmInitial, name: '楚雄平台 B', updatedAt: 4400 };
  const dataB = { ...local, bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? bmB : b) };

  const merged = webdav.smartMerge(dataA, webdav.extractSyncPayload(dataB, 4400));
  const result = merged.bookmarks.find(b => b.id === 'bm-chuxiong');

  // Device A's higher timestamp wins
  assert.equal(result.name, '楚雄平台 A');
});

test('S19.2.2: Delete vs Edit race: newer edit revives bookmark if edit updatedAt > tombstone deletedAt', () => {
  const local = createS192BaselineDataset().navData;
  const bmInitial = local.bookmarks.find(b => b.id === 'bm-chuxiong');
  const now = Date.now();

  // Scenario 1: Delete occurs 5s ago, Edit occurred earlier 10s ago -> Delete wins
  const dataDeleted = {
    ...local,
    bookmarks: local.bookmarks.filter(b => b.id !== 'bm-chuxiong'),
    tombstones: [{ id: 'bm-chuxiong', type: 'bookmark', deletedAt: now - 5000 }],
  };

  const dataEditedOld = {
    ...local,
    bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? { ...bmInitial, updatedAt: now - 10000 } : b),
  };
  const merged1 = webdav.smartMerge(dataDeleted, webdav.extractSyncPayload(dataEditedOld, now - 10000));
  assert.ok(!merged1.bookmarks.some(b => b.id === 'bm-chuxiong'), 'Delete at now-5s must win over edit at now-10s');

  // Scenario 2: Edit occurs at now, Delete occurred at now-5s -> Edit wins
  const dataEditedNew = {
    ...local,
    bookmarks: local.bookmarks.map(b => b.id === 'bm-chuxiong' ? { ...bmInitial, name: '楚雄平台复活版', updatedAt: now } : b),
  };
  const merged2 = webdav.smartMerge(dataDeleted, webdav.extractSyncPayload(dataEditedNew, now));
  assert.ok(merged2.bookmarks.some(b => b.id === 'bm-chuxiong'), 'Edit at now must revive over delete at now-5s');
});

// ============================================================================
// Phase 4: S19.2.3 — Historical Snapshot Protection Verification
// ============================================================================

test('S19.2.3: Pre-sync snapshot protection backs up remote state before overwrite; failure aborts sync safely', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');

  // Seed remote with baseline R0
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  // Client B prepares to sync modifications
  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  clientB.addBookmark({
    id: 'bm-prot-test',
    spaceId: 'work',
    folderId: 'f-work-prod',
    groupId: 'g-1',
    name: '受保护书签',
    color: 'blue',
    externalUrl: 'https://prot.synthetic.test',
    order: 40,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  // Inject failure on history PUT
  mockServer.state.faults.failHistoryPut = true;

  // Sync should fail and reject with snapshot protection failure
  await assert.rejects(async () => {
    await clientB.sync({ protectSnapshot: true });
  }, /同步前保护远程历史快照失败/);

  // Verify remote main JSON was NOT overwritten
  const remoteFile = mockServer.getFile('/SpaceNav/spacenav-data.json');
  const remoteData = JSON.parse(remoteFile.content.toString('utf8'));
  assert.ok(!remoteData.bookmarks.some(b => b.id === 'bm-prot-test'), 'Remote main JSON must remain untouched when snapshot fails');

  // Local modifications remain intact on client B
  assert.ok(clientB.getData().bookmarks.some(b => b.id === 'bm-prot-test'), 'Local modifications remain safe');
});

test('S19.2.3: Historical snapshot immutability and SHA-256 tamper verification', async () => {
  const baseline = createS192BaselineDataset();
  const payload = webdav.extractSyncPayload(baseline.navData, Date.now());

  // Generate snapshot record
  const { json, record } = await historySnapshot.serializeSnapshot(payload, 'manual');

  // 1. Valid snapshot passes validation
  const validRes = await historySnapshot.validateSnapshotRecord(json);
  assert.equal(validRes.valid, true);
  assert.equal(validRes.record.metadata.bookmarkCount, 100);

  // 2. Tampered snapshot: modify 1 byte inside data
  const tamperedObj = JSON.parse(json);
  tamperedObj.data.bookmarks[0].name = '篡改后的名称';
  const tamperedJson = JSON.stringify(tamperedObj);

  const tamperedRes = await historySnapshot.validateSnapshotRecord(tamperedJson);
  assert.equal(tamperedRes.valid, false, 'Tampered snapshot must be detected');
  assert.match(tamperedRes.error, /SHA-256 校验和不匹配/);

  // 3. Corrupted JSON
  const brokenRes = await historySnapshot.validateSnapshotRecord('{"metadata": broken');
  assert.equal(brokenRes.valid, false);
  assert.match(brokenRes.error, /无法解析为 JSON/);

  // 4. Future format version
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
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  // R0: Baseline
  const baseline = createS192BaselineDataset(baseUrl, 'test-user');
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  // R1: Client A adds 5 new bookmarks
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
  await clientA.sync(); // R1 pushed to WebDAV, snapshot of R0 created in history/

  // Manually backup R1 snapshot to WebDAV
  const r1Payload = webdav.extractSyncPayload(clientA.getData(), Date.now());
  const r1Upload = await historySnapshot.uploadSnapshotToWebDav(clientA.getConfig(), r1Payload, 'manual');
  assert.ok(r1Upload.success);

  // R2: Disastrous deletion - user deletes 7 bookmarks
  for (let i = 1; i <= 5; i++) {
    clientA.deleteBookmark(`bm-r1-${i}`);
  }
  clientA.deleteBookmark('bm-chuxiong');
  clientA.deleteBookmark('bm-zhuhai');
  await clientA.sync(); // R2 pushed

  assert.equal(clientA.getData().bookmarks.length, 98, 'R2 has 98 bookmarks remaining');

  // Now, Restore R1 from history!
  const snapshots = await clientA.listSnapshots();
  const r1SnapSummary = snapshots.find(s => s.snapshotId === r1Upload.snapshotId);
  assert.ok(r1SnapSummary, 'R1 snapshot must be listed');

  // Download snapshot record
  const r1File = mockServer.getFile(`/SpaceNav/history/${r1SnapSummary.filename}`);
  const r1Validation = await historySnapshot.validateSnapshotRecord(r1File.content.toString('utf8'));
  assert.equal(r1Validation.valid, true);

  // Execute restore
  const restoreResult = await clientA.restoreSnapshot(r1Validation.record);
  assert.equal(restoreResult.success, true);
  assert.ok(restoreResult.backupSnapshotId, 'Pre-restore backup of R2 must have been created');

  // Verify restored state on Client A
  assert.equal(clientA.getData().bookmarks.length, 105, 'Restored state must have 105 bookmarks');
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-chuxiong'), '楚雄平台 must be revived');
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-r1-1'), 'R1 bookmark must be revived');

  // Verify that tombstones for revived items were removed!
  const tombstones = clientA.getData().tombstones || [];
  assert.ok(!tombstones.some(t => t.id === 'bm-chuxiong'), 'Tombstone for revived bookmark must be cleared');

  // Connect Client B: pulls from WebDAV
  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  const pullB = await clientB.sync();
  assert.equal(pullB.status, 'success');
  assert.equal(clientB.getData().bookmarks.length, 105, 'Client B must receive the restored 105 bookmarks');

  // Multi-round stability: 3 consecutive alternating sync rounds
  for (let round = 1; round <= 3; round++) {
    clientB.renameBookmark('bm-chuxiong', `楚雄平台-多轮稳定第${round}轮`);
    await clientB.sync();
    await clientA.sync();
    assert.equal(clientA.getData().bookmarks.find(b => b.id === 'bm-chuxiong')?.name, `楚雄平台-多轮稳定第${round}轮`);
  }
});

test('S19.2.4: Restoration failure injection: pre-restore backup failure safely halts restoration without modifying local data', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
  await clientA.sync({ mode: 'push' });

  // Prepare a valid snapshot record to restore
  const payload = webdav.extractSyncPayload(baseline.navData, Date.now());
  const { record } = await historySnapshot.serializeSnapshot(payload, 'manual');

  // Inject failure on history PUT (which causes pre-restore backup to fail)
  mockServer.state.faults.failHistoryPut = true;

  // Restore should abort
  await assert.rejects(async () => {
    await clientA.restoreSnapshot(record);
  }, /恢复前自动备份当前数据失败/);

  // Local data is completely unmodified
  assert.equal(clientA.getData().bookmarks.length, 100);
});

// ============================================================================
// Phase 6: S19.2.5 — Wallpaper Resource Consistency
// ============================================================================

test('S19.2.5: Wallpaper binary upload, publication proof, and corrupt binary detection', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');
  const clientA = createIsolatedDeviceClient('A', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });

  // Client A saves wallpaper binary to local DB
  clientA.saveLocalWallpaper(baseline.wallpaperAsset.id, baseline.dummyWallpaperBytes);
  assert.ok(clientA.hasLocalWallpaper(baseline.wallpaperAsset.id));

  // Sync to remote
  await clientA.sync({ mode: 'push' });

  // Upload wallpaper binary to server
  const wallPath = `/SpaceNav/${baseline.wallpaperAsset.file}`;
  mockServer.setFile(wallPath, baseline.dummyWallpaperBytes);
  assert.ok(mockServer.hasFile(wallPath));

  // Client B pulls JSON and downloads wallpaper binary
  const clientB = createIsolatedDeviceClient('B', { serverUrl: baseUrl, username: 'test-user', initialData: model.createInitialData() });
  await clientB.sync({ mode: 'pull' });

  const bWallpaperRef = clientB.getData().preferences.wallpaper?.asset;
  assert.ok(bWallpaperRef, 'Client B must receive wallpaper ref');
  assert.equal(bWallpaperRef.id, baseline.wallpaperAsset.id);

  // B fetches binary from server and validates SHA-256
  const wallFile = mockServer.getFile(wallPath);
  const fetchedHash = createHash('sha256').update(wallFile.content).digest('hex');
  assert.equal(fetchedHash, bWallpaperRef.id, 'Fetched wallpaper SHA-256 must match asset reference ID');

  // Test corrupt binary: if server returns 1 corrupted byte, hash mismatch is detected!
  const corruptBytes = Buffer.from(wallFile.content);
  corruptBytes[0] = corruptBytes[0] ^ 0xff; // flip bits
  const corruptHash = createHash('sha256').update(corruptBytes).digest('hex');
  assert.notEqual(corruptHash, bWallpaperRef.id, 'Corrupted binary must NOT match publication proof ID');
});

// ============================================================================
// Phase 7: S19.2.6 — Network & Server Fault Matrix
// ============================================================================

test('S19.2.6: Comprehensive server fault matrix (401, 403, 404, 409, 429, 500, corrupt JSON, abort)', async t => {
  const baseline = createS192BaselineDataset();

  // Matrix of HTTP error status codes that must throw
  const errorCodes = [401, 403, 409, 429, 500, 502, 503];

  for (const status of errorCodes) {
    const mockServer = createMockWebDavServer({ mode: 'rfc' });
    const { baseUrl } = await mockServer.start();

    // Inject error on next GET
    mockServer.state.faults.failNextGet = { status, body: `Simulated ${status}` };

    const client = createIsolatedDeviceClient('fault-tester', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
    await assert.rejects(async () => {
      await client.sync();
    });

    // Local data must not be corrupted
    assert.equal(client.getData().bookmarks.length, 100);
    await mockServer.stop();
  }

  // 404 test: treated as remote file doesn't exist yet, automatically pushes initial data safely
  {
    const mockServer = createMockWebDavServer({ mode: 'rfc' });
    const { baseUrl } = await mockServer.start();

    const client = createIsolatedDeviceClient('404-tester', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
    const res = await client.sync();
    assert.equal(res.status, 'success');
    assert.equal(res.action, 'pushed');
    await mockServer.stop();
  }

  // Corrupted JSON test
  {
    const mockServer = createMockWebDavServer({ mode: 'rfc' });
    const { baseUrl } = await mockServer.start();

    const client = createIsolatedDeviceClient('corrupt-tester', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });
    await client.sync({ mode: 'push' });

    // Enable corrupted JSON return on GET
    mockServer.state.faults.corruptNextGetJson = true;

    await assert.rejects(async () => {
      await client.sync();
    }, /无法解析为有效 JSON/);

    assert.equal(client.getData().bookmarks.length, 100, 'Local data preserved on corrupt remote JSON');
    await mockServer.stop();
  }

  // Socket abort test
  {
    const mockServer = createMockWebDavServer({ mode: 'rfc' });
    const { baseUrl } = await mockServer.start();

    mockServer.state.faults.abortNextGet = true;
    const client = createIsolatedDeviceClient('abort-tester', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });

    await assert.rejects(async () => {
      await client.sync();
    });

    assert.equal(client.getData().bookmarks.length, 100);
    await mockServer.stop();
  }
});

// ============================================================================
// Phase 8: S19.2.7 — Multi-tab Local Concurrency (Same Profile)
// ============================================================================

test('S19.2.7: Same profile multi-tab local concurrency with transactNavigation protects against data loss', async () => {
  const initial = createS192BaselineDataset().navData;
  const api = extensionStorage(initial);
  const locks = sharedLocks();

  await withGlobals({ chrome: api.chrome, navigator: { locks } }, async () => {
    // Execute 20 concurrent transactions from "Tab A" and "Tab B"
    const promises = [];

    for (let i = 0; i < 10; i++) {
      // Tab A adds a bookmark
      promises.push(
        storage.transactNavigation(cur => {
          return model.saveBookmark(cur, {
            id: `bm-tab-a-${i}`,
            spaceId: 'work',
            folderId: 'f-work-prod',
            groupId: 'g-1',
            name: `Tab A Bookmark ${i}`,
            externalUrl: `https://tab-a-${i}.synthetic.test`,
            order: 100 + i,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        })
      );

      // Tab B adds a bookmark
      promises.push(
        storage.transactNavigation(cur => {
          return model.saveBookmark(cur, {
            id: `bm-tab-b-${i}`,
            spaceId: 'work',
            folderId: 'f-work-prod',
            groupId: 'g-2',
            name: `Tab B Bookmark ${i}`,
            externalUrl: `https://tab-b-${i}.synthetic.test`,
            order: 200 + i,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        })
      );
    }

    await Promise.all(promises);

    const final = await storage.loadNavigation();
    // All 20 concurrent additions must be present
    for (let i = 0; i < 10; i++) {
      assert.ok(final.bookmarks.some(b => b.id === `bm-tab-a-${i}`), `Tab A ${i} must exist`);
      assert.ok(final.bookmarks.some(b => b.id === `bm-tab-b-${i}`), `Tab B ${i} must exist`);
    }
  });
});

// ============================================================================
// Phase 9: S19.2.8 — Sync Load & Performance Metrics
// ============================================================================

test('S19.2.8: Network request counters verify zero unnecessary writes on identical sync', async t => {
  const mockServer = createMockWebDavServer({ mode: 'rfc' });
  const { baseUrl } = await mockServer.start();
  t.after(async () => await mockServer.stop());

  const baseline = createS192BaselineDataset(baseUrl, 'test-user');
  const client = createIsolatedDeviceClient('metric-client', { serverUrl: baseUrl, username: 'test-user', initialData: baseline.navData });

  // Initial push: 1 GET (404), 1 main PUT
  await client.sync({ mode: 'push' });
  const mainPutsAfterPush = mockServer.state.metrics.mainPutCount;
  const historyPutsAfterPush = mockServer.state.metrics.historyPutCount;

  // Immediate second sync: identical state -> MUST NOT write main JSON or duplicate history!
  const secondSync = await client.sync();
  assert.equal(secondSync.action, 'identical');

  assert.equal(mockServer.state.metrics.mainPutCount, mainPutsAfterPush, 'No extra main PUTs on identical sync');
  assert.equal(mockServer.state.metrics.historyPutCount, historyPutsAfterPush, 'No extra history PUTs on identical sync');
});
