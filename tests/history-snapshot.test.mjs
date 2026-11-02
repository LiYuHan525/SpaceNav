import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSha256,
  generateSnapshotFilename,
  serializeSnapshot,
  validateSnapshotRecord,
  protectRemoteSnapshotBeforeSync,
  parsePropfindXml,
  listHistorySnapshots,
  fetchHistorySnapshot,
  computeSnapshotDiff,
  executeRestoreSnapshot,
  uploadSnapshotToWebDav,
  resetLastProtectedHashCache,
  SNAPSHOT_FORMAT_VERSION,
} from '../.test-build/historySnapshot.js';
import {
  syncWebDav,
  extractSyncPayload,
  resolveWebDavUrls,
} from '../.test-build/webdav.js';
import {
  createInitialData,
  saveBookmark,
  removeBookmark,
  migrateData,
} from '../.test-build/model.js';

const testConfig = {
  serverUrl: 'https://dav.example.test/SpaceNav/',
  username: 'testuser',
  password: 'testpassword',
  autoSync: true,
  historyEnabled: true,
};

test('S19-1 ~ 3: 快照生成 - 序列化、远端无数据与已有数据', async () => {
  const initial = createInitialData();
  const payload = extractSyncPayload(initial, 100);

  const { record, filename, json, hash } = await serializeSnapshot(payload, 'manual', new Date('2026-11-02T08:00:00Z'));
  assert.equal(record.metadata.formatVersion, SNAPSHOT_FORMAT_VERSION);
  assert.equal(record.metadata.spaceCount, payload.spaces.length);
  assert.equal(record.metadata.bookmarkCount, payload.bookmarks.length);
  assert.equal(record.metadata.reason, 'manual');
  assert.ok(filename.endsWith('.json'));
  assert.ok(hash.length === 64, 'SHA-256 hex length should be 64');

  // Verify hash matches computed
  const verifyHash = await computeSha256(JSON.stringify(payload));
  assert.equal(hash, verifyHash);
});

test('S19-4 ~ 7: 快照去重、唯一性与多设备文件名生成', async () => {
  resetLastProtectedHashCache();
  const initial = createInitialData();
  const payload = extractSyncPayload(initial, 100);

  // Mock server to track uploaded files
  const uploadedFiles = new Map();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    const method = init.method ?? 'GET';
    if (method === 'PUT') {
      uploadedFiles.set(urlStr, init.body);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  try {
    // First time protection: writes snapshot
    const res1 = await protectRemoteSnapshotBeforeSync(testConfig, payload);
    assert.equal(res1.protected, true);
    assert.equal(uploadedFiles.size, 1);

    // Second time protection with identical payload: skipped due to deduplication
    const res2 = await protectRemoteSnapshotBeforeSync(testConfig, payload);
    assert.equal(res2.protected, false);
    assert.equal(uploadedFiles.size, 1, 'Should not upload duplicate snapshot');

    // Filename uniqueness across devices
    const fileA = generateSnapshotFilename(new Date());
    const fileB = generateSnapshotFilename(new Date());
    assert.notEqual(fileA.filename, fileB.filename, 'Random entropy must avoid collisions');
    assert.ok(!fileA.filename.includes('testuser'), 'Filename must not contain credentials');
    assert.ok(!fileA.filename.includes('password'), 'Filename must not contain credentials');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S19-8 ~ 10: 快照 SHA-256 完整性验证与敏感数据排除', async () => {
  const initial = createInitialData();
  const payload = extractSyncPayload(initial, 100);
  const { json } = await serializeSnapshot(payload, 'manual');

  // 1. Valid snapshot parses successfully
  const validRes = await validateSnapshotRecord(json);
  assert.equal(validRes.valid, true);
  assert.ok(validRes.record);

  // 2. Tampered content fails SHA-256 check
  const tamperedObj = JSON.parse(json);
  tamperedObj.data.bookmarks.push({
    id: 'hacked-bm',
    spaceId: 'work',
    name: 'Tampered Bookmark',
    externalUrl: 'https://evil.example.com',
  });
  const tamperedJson = JSON.stringify(tamperedObj);
  const tamperedRes = await validateSnapshotRecord(tamperedJson);
  assert.equal(tamperedRes.valid, false);
  assert.ok(tamperedRes.error?.includes('SHA-256'), 'Should report SHA-256 integrity failure');

  // 3. Excludes machine-local preferences, searchEngine, and pinyin index
  assert.equal('searchEngine' in tamperedObj.data.preferences, false);
  assert.equal('pinyinCache' in tamperedObj.data, false);
  assert.equal('password' in tamperedObj, false);
});

test('S19-11 ~ 13: 同步安全 - 备份失败阻止危险覆盖，本地书签不受影响', async () => {
  resetLastProtectedHashCache();
  let local = createInitialData();
  local = saveBookmark(local, { id: 'bm-local-1', spaceId: 'work', folderId: null, name: '本地重要书签', externalUrl: 'https://local.test' });

  let remote = createInitialData();
  remote = saveBookmark(remote, { id: 'bm-remote-1', spaceId: 'work', folderId: null, name: '云端独立书签', externalUrl: 'https://cloud.test' });
  const remotePayload = extractSyncPayload(remote, 100);

  const originalFetch = globalThis.fetch;
  let remotePutCalls = 0;

  // Mock server where snapshot PUT fails with HTTP 500, simulating failure during backup
  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    const method = init.method ?? 'GET';
    if (method === 'GET') {
      return new Response(JSON.stringify(remotePayload), { status: 200, headers: { ETag: '"remote-v1"' } });
    }
    if (method === 'PUT') {
      if (urlStr.includes('/history/')) {
        // Backup failure
        return new Response('WebDAV Disk Full', { status: 507, statusText: 'Insufficient Storage' });
      }
      remotePutCalls++;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  try {
    // Attempt sync with snapshot protection enabled
    await assert.rejects(
      async () => {
        await syncWebDav(testConfig, local, { mode: 'auto', protectSnapshot: true });
      },
      (err) => {
        assert.ok(err.message.includes('同步前保护远程历史快照失败'));
        return true;
      },
      'Should abort sync when pre-sync backup fails'
    );

    // Ensure main JSON was NOT overwritten!
    assert.equal(remotePutCalls, 0, 'Must NOT push spacenav-data.json when pre-sync protection fails');
    // Local data remains intact
    assert.ok(local.bookmarks.some(b => b.name === '本地重要书签'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S19-14 ~ 18: 同步合并保持现有语义与 Tombstone 保留', async () => {
  resetLastProtectedHashCache();
  let base = createInitialData();
  base = saveBookmark(base, { id: 'bm-1', spaceId: 'work', folderId: null, name: 'BM1', externalUrl: 'https://1.test' });
  base = saveBookmark(base, { id: 'bm-2', spaceId: 'work', folderId: null, name: 'BM2', externalUrl: 'https://2.test' });

  // Device A deletes BM1, creates tombstone
  const deviceA = removeBookmark(base, 'bm-1');
  assert.ok(deviceA.tombstones?.some(t => t.id === 'bm-1'));

  // Device B adds BM3
  const deviceB = saveBookmark(structuredClone(base), { id: 'bm-3', spaceId: 'work', folderId: null, name: 'BM3', externalUrl: 'https://3.test' });

  let serverMainJson = JSON.stringify(extractSyncPayload(deviceA, 200));
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    const method = init.method ?? 'GET';
    if (method === 'GET') {
      return new Response(serverMainJson, { status: 200, headers: { ETag: '"v1"' } });
    }
    if (method === 'PUT') {
      if (!urlStr.includes('/history/')) {
        serverMainJson = init.body;
      }
      return new Response(null, { status: 204, headers: { ETag: '"v2"' } });
    }
    return new Response(null, { status: 404 });
  };

  try {
    const syncRes = await syncWebDav(testConfig, deviceB, { mode: 'auto', protectSnapshot: true });
    assert.equal(syncRes.status, 'success');
    // BM1 should remain deleted via tombstone
    assert.ok(!syncRes.mergedData.bookmarks.some(b => b.id === 'bm-1'), 'Deleted BM1 must not resurrect');
    // BM2 and BM3 must be present
    assert.ok(syncRes.mergedData.bookmarks.some(b => b.id === 'bm-2'));
    assert.ok(syncRes.mergedData.bookmarks.some(b => b.id === 'bm-3'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S19-19 ~ 23: PROPFIND 快照列表解析、排序与差异预览', async () => {
  const samplePropfindXml = `<?xml version="1.0" encoding="utf-8" ?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/SpaceNav/history/</D:href>
    <D:propstat>
      <D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/SpaceNav/history/20261101T080000Z-a1b2c3d4e5f6.json</D:href>
    <D:propstat>
      <D:prop><D:getcontentlength>2048</D:getcontentlength></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/SpaceNav/history/20261102T090000Z-f6e5d4c3b2a1.json</D:href>
    <D:propstat>
      <D:prop><D:getcontentlength>4096</D:getcontentlength></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;

  const items = parsePropfindXml(samplePropfindXml, 'https://dav.example.test/SpaceNav/history/');
  assert.equal(items.length, 2);
  // Sorted descending (newer first)
  assert.equal(items[0].snapshotId, '20261102T090000Z-f6e5d4c3b2a1');
  assert.equal(items[1].snapshotId, '20261101T080000Z-a1b2c3d4e5f6');
  assert.equal(items[0].byteSize, 4096);

  // Diff Preview calculation
  const current = createInitialData();
  const bmOld = current.bookmarks[0];

  const snapshotData = structuredClone(extractSyncPayload(current, 100));
  // Add a new bookmark in snapshot
  snapshotData.bookmarks.push({
    id: 'revived-bm',
    spaceId: 'work',
    folderId: null,
    name: '快照特有书签',
    externalUrl: 'https://revived.test',
  });
  // Modify an existing bookmark
  snapshotData.bookmarks[0] = { ...snapshotData.bookmarks[0], name: 'Modified In Snapshot' };

  const diff = computeSnapshotDiff(current, snapshotData);
  assert.equal(diff.diff.addedBookmarks, 1);
  assert.equal(diff.diff.modifiedBookmarks, 1);
  assert.equal(diff.diff.unchangedBookmarks, current.bookmarks.length - 1);
});

test('S19-24 ~ 29: 安全完整恢复 - 恢复前备份、Tombstone 清理与基线稳定', async () => {
  let current = createInitialData();
  current = saveBookmark(current, { id: 'bm-current-1', spaceId: 'work', folderId: null, name: '当前新书签', externalUrl: 'https://new.test' });

  // Snapshot has an old bookmark that was later deleted in current
  const snapshotData = structuredClone(extractSyncPayload(current, 50));
  const bmToRevive = {
    id: 'revived-old-bm',
    spaceId: 'work',
    folderId: null,
    name: '待恢复的旧书签',
    externalUrl: 'https://old.test',
    updatedAt: 50,
  };
  snapshotData.bookmarks = [bmToRevive];
  // Current has a tombstone for bmToRevive!
  current.tombstones = [{ id: 'revived-old-bm', type: 'bookmark', deletedAt: 80 }];

  const { record: snapshotRecord } = await serializeSnapshot(snapshotData, 'manual');

  let localSavedData = null;
  let preRestoreBackupUploaded = false;
  let pushedNewSpacenavJson = false;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    const method = init.method ?? 'GET';
    if (method === 'PUT') {
      if (urlStr.includes('/history/')) {
        preRestoreBackupUploaded = true;
      } else if (urlStr.endsWith('spacenav-data.json')) {
        pushedNewSpacenavJson = true;
      }
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  try {
    const restoreResult = await executeRestoreSnapshot(
      testConfig,
      current,
      snapshotRecord,
      async (next) => {
        localSavedData = next;
      }
    );

    assert.equal(restoreResult.success, true);
    assert.ok(preRestoreBackupUploaded, 'Must backup current state before destructive restore');
    assert.ok(pushedNewSpacenavJson, 'Must push restored state to WebDAV as authoritative baseline');

    // Tombstone must be purged for revived items!
    assert.ok(!localSavedData.tombstones?.some(t => t.id === 'revived-old-bm'), 'Tombstone for restored bookmark must be purged');
    // Restored bookmark exists
    assert.ok(localSavedData.bookmarks.some(b => b.id === 'revived-old-bm'));
    // Restored bookmark updatedAt has been updated to now
    const restoredBm = localSavedData.bookmarks.find(b => b.id === 'revived-old-bm');
    assert.ok(restoredBm.updatedAt > 80, 'Restored bookmark timestamp must be refreshed to avoid re-deletion');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S19-30 ~ 34: 恢复前备份失败则中止恢复、壁纸资源状态识别', async () => {
  const current = createInitialData();
  const snapshotData = extractSyncPayload(current, 50);
  const { record: snapshotRecord } = await serializeSnapshot(snapshotData, 'manual');

  const originalFetch = globalThis.fetch;
  // Pre-restore backup fails with HTTP 500
  globalThis.fetch = async () => new Response('Internal Server Error', { status: 500 });

  let saveLocalCalled = false;
  try {
    await assert.rejects(
      async () => {
        await executeRestoreSnapshot(
          testConfig,
          current,
          snapshotRecord,
          async () => { saveLocalCalled = true; }
        );
      },
      (err) => {
        assert.ok(err.message.includes('恢复前自动备份当前数据失败'));
        return true;
      }
    );
    assert.equal(saveLocalCalled, false, 'Destructive local write must NOT occur if pre-restore backup fails');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Wallpaper asset indicator in diff preview
  const dataWithWallpaper = structuredClone(snapshotData);
  dataWithWallpaper.preferences.wallpaper = {
    enabled: true,
    asset: { id: 'asset-123', path: 'assets/wallpapers/asset-123.jpg' },
  };
  const diffWithWallpaper = computeSnapshotDiff(current, dataWithWallpaper);
  assert.equal(diffWithWallpaper.wallpaper.enabled, true);
  assert.equal(diffWithWallpaper.wallpaper.hasAsset, true);
  assert.equal(diffWithWallpaper.wallpaper.assetId, 'asset-123');
});
