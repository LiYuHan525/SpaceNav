import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  computeSha256,
  generateSnapshotFilename,
  serializeSnapshot,
  validateSnapshotRecord,
  computeSnapshotDiff,
  SNAPSHOT_FORMAT_VERSION,
} from '../.test-build/historySnapshot.js';
import { extractSyncPayload } from '../.test-build/syncMerge.js';
import { syncWithRemoteServer } from '../.test-build/apiClient.js';
import {
  createInitialData,
  saveBookmark,
  removeBookmark,
} from '../.test-build/model.js';
import {
  createManualServerSnapshot,
  listServerHistorySnapshots,
  restoreServerHistorySnapshot,
  saveServerNavigation,
} from '../.server-build/server/dataStore.js';

const testConn = {
  serverUrl: 'https://nav.example.test',
  username: 'testuser',
  token: 'testtoken',
  autoSync: true,
};

test('S19-1 ~ 3: 快照生成 - 序列化、元数据统计与 SHA-256 计算', async () => {
  const initial = createInitialData();
  const payload = extractSyncPayload(initial, 100);

  const { record, filename, json, hash } = await serializeSnapshot(payload, 'manual', new Date('2026-11-02T08:00:00Z'));
  assert.equal(record.metadata.formatVersion, SNAPSHOT_FORMAT_VERSION);
  assert.equal(record.metadata.spaceCount, payload.spaces.length);
  assert.equal(record.metadata.bookmarkCount, payload.bookmarks.length);
  assert.equal(record.metadata.reason, 'manual');
  assert.ok(filename.endsWith('.json'));
  assert.ok(hash.length === 64, 'SHA-256 hex length should be 64');

  const verifyHash = await computeSha256(JSON.stringify(payload));
  assert.equal(hash, verifyHash);
  assert.ok(json.length > 0);
});

test('S19-4 ~ 7: 快照文件名唯一性与凭证隔离', async () => {
  const fileA = generateSnapshotFilename(new Date());
  const fileB = generateSnapshotFilename(new Date());
  assert.notEqual(fileA.filename, fileB.filename, 'Random entropy must avoid collisions');
  assert.ok(!fileA.filename.includes('testuser'), 'Filename must not contain credentials');
  assert.ok(!fileA.filename.includes('password'), 'Filename must not contain credentials');
});

test('S19-8 ~ 10: 快照 SHA-256 完整性验证与敏感数据排除', async () => {
  const initial = createInitialData();
  const payload = extractSyncPayload(initial, 100);
  const { json } = await serializeSnapshot(payload, 'manual');

  const validRes = await validateSnapshotRecord(json);
  assert.equal(validRes.valid, true);
  assert.ok(validRes.record);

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

  assert.equal('searchEngine' in tamperedObj.data.preferences, false);
  assert.equal('pinyinCache' in tamperedObj.data, false);
  assert.equal('password' in tamperedObj, false);
});

test('S19-14 ~ 18: 同步合并保持现有语义与 Tombstone 保留', async () => {
  let base = createInitialData();
  base = saveBookmark(base, { id: 'bm-1', spaceId: 'work', folderId: null, name: 'BM1', externalUrl: 'https://1.test' });
  base = saveBookmark(base, { id: 'bm-2', spaceId: 'work', folderId: null, name: 'BM2', externalUrl: 'https://2.test' });

  const deviceA = removeBookmark(base, 'bm-1');
  assert.ok(deviceA.tombstones?.some(t => t.id === 'bm-1'));

  const deviceB = saveBookmark(structuredClone(base), { id: 'bm-3', spaceId: 'work', folderId: null, name: 'BM3', externalUrl: 'https://3.test' });

  let serverData = extractSyncPayload(deviceA, Date.now());
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (_url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    if (method === 'GET') {
      return new Response(JSON.stringify(serverData), { status: 200, headers: { ETag: '"v1"' } });
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init.body));
      serverData = body.data;
      return new Response(JSON.stringify({ ok: true, data: serverData, etag: '"v2"', merged: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"v2"' },
      });
    }
    return new Response(null, { status: 404 });
  };

  try {
    const syncRes = await syncWithRemoteServer(testConn, deviceB, { mode: 'auto' });
    assert.equal(syncRes.status, 'success');
    assert.ok(!syncRes.mergedData.bookmarks.some(b => b.id === 'bm-1'), 'Deleted BM1 must not resurrect');
    assert.ok(syncRes.mergedData.bookmarks.some(b => b.id === 'bm-2'));
    assert.ok(syncRes.mergedData.bookmarks.some(b => b.id === 'bm-3'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('S19-19 ~ 23: 快照列表、差异预览与壁纸资源状态识别', async () => {
  const current = createInitialData();
  const snapshotData = structuredClone(extractSyncPayload(current, 100));
  snapshotData.bookmarks.push({
    id: 'revived-bm',
    spaceId: 'work',
    folderId: null,
    name: '快照特有书签',
    externalUrl: 'https://revived.test',
  });
  snapshotData.bookmarks[0] = { ...snapshotData.bookmarks[0], name: 'Modified In Snapshot' };

  const diff = computeSnapshotDiff(current, snapshotData);
  assert.equal(diff.diff.addedBookmarks, 1);
  assert.equal(diff.diff.modifiedBookmarks, 1);
  assert.equal(diff.diff.unchangedBookmarks, current.bookmarks.length - 1);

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

test('S19-24 ~ 29: 服务端安全完整恢复 - 恢复前自动备份、Tombstone 清理与时间戳刷新', async (t) => {
  const userDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spacenav-hist-restore-'));
  t.after(async () => {
    await fs.rm(userDir, { recursive: true, force: true });
  });

  // Initial state with 'revived-old-bm'
  let oldData = createInitialData();
  oldData = saveBookmark(oldData, {
    id: 'revived-old-bm',
    spaceId: 'work',
    folderId: null,
    name: '待恢复的旧书签',
    externalUrl: 'https://old.test',
  });
  await saveServerNavigation(userDir, oldData, { mode: 'replace' });
  const manualSnap = await createManualServerSnapshot(userDir);

  // Later state: delete 'revived-old-bm' (creates tombstone) and add 'bm-current-1'
  let current = removeBookmark(oldData, 'revived-old-bm');
  current = saveBookmark(current, {
    id: 'bm-current-1',
    spaceId: 'work',
    folderId: null,
    name: '当前新书签',
    externalUrl: 'https://new.test',
  });
  const deletedTs = current.tombstones.find(item => item.id === 'revived-old-bm').deletedAt;
  await saveServerNavigation(userDir, current, { mode: 'replace' });

  const restoreResult = await restoreServerHistorySnapshot(userDir, manualSnap.filename);
  assert.ok(restoreResult.backupSnapshotId, 'Must create pre-restore backup snapshot before overwrite');
  assert.ok(!restoreResult.restoredData.tombstones?.some(item => item.id === 'revived-old-bm'), 'Tombstone for restored bookmark must be purged');
  const revived = restoreResult.restoredData.bookmarks.find(b => b.id === 'revived-old-bm');
  assert.ok(revived, 'Restored bookmark must exist');
  assert.ok(revived.updatedAt >= deletedTs, 'Restored bookmark timestamp must be refreshed to avoid re-deletion');

  const snapshots = await listServerHistorySnapshots(userDir);
  assert.ok(snapshots.some(s => s.reason === 'pre-restore'));
});
