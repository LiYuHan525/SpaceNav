import assert from 'node:assert/strict';
import { getTestDirUrl, getCredentials, assertSafeUrl } from './auth-helper.mjs';
import * as model from '../../.test-build/model.js';
import * as webdav from '../../.test-build/webdav.js';

export function assertDataIntegrity(data) {
  assert.ok(data, 'Data object must exist');
  assert.equal(data.version, 2, 'Version must be 2');
  assert.ok(Array.isArray(data.spaces) && data.spaces.length > 0, 'Must have at least one Space');
  assert.ok(Array.isArray(data.folders), 'Folders must be an array');
  assert.ok(Array.isArray(data.groups), 'Groups must be an array');
  assert.ok(Array.isArray(data.bookmarks), 'Bookmarks must be an array');
  const tags = data.tags ?? [];
  assert.ok(Array.isArray(tags), 'Tags must be an array');

  // ID uniqueness
  const spaceIds = data.spaces.map(s => s.id);
  assert.equal(new Set(spaceIds).size, spaceIds.length, 'Space IDs must be unique');

  const folderIds = data.folders.map(f => f.id);
  assert.equal(new Set(folderIds).size, folderIds.length, 'Folder IDs must be unique');

  const groupIds = data.groups.map(g => g.id);
  assert.equal(new Set(groupIds).size, groupIds.length, 'Group IDs must be unique');

  const bookmarkIds = data.bookmarks.map(b => b.id);
  assert.equal(new Set(bookmarkIds).size, bookmarkIds.length, 'Bookmark IDs must be unique');

  const tagIds = tags.map(t => t.id);
  assert.equal(new Set(tagIds).size, tagIds.length, 'Tag IDs must be unique');

  // Ownership validity
  const spaceSet = new Set(spaceIds);
  const folderMap = new Map(data.folders.map(f => [f.id, f]));
  const groupMap = new Map(data.groups.map(g => [g.id, g]));
  const tagMap = new Map(tags.map(t => [t.id, t]));

  for (const f of data.folders) {
    assert.ok(spaceSet.has(f.spaceId), `Folder ${f.id} references nonexistent Space ${f.spaceId}`);
  }

  for (const g of data.groups) {
    assert.ok(spaceSet.has(g.spaceId), `Group ${g.id} references nonexistent Space ${g.spaceId}`);
    if (g.folderId !== null) {
      const folder = folderMap.get(g.folderId);
      assert.ok(folder, `Group ${g.id} references nonexistent Folder ${g.folderId}`);
      assert.equal(folder.spaceId, g.spaceId, `Group ${g.id} folder spaceId mismatch`);
    }
  }

  for (const b of data.bookmarks) {
    assert.ok(spaceSet.has(b.spaceId), `Bookmark ${b.id} references nonexistent Space ${b.spaceId}`);
    if (b.folderId !== null) {
      const folder = folderMap.get(b.folderId);
      assert.ok(folder, `Bookmark ${b.id} references nonexistent Folder ${b.folderId}`);
      assert.equal(folder.spaceId, b.spaceId, `Bookmark ${b.id} folder spaceId mismatch`);
    }
    if (b.groupId !== null) {
      const group = groupMap.get(b.groupId);
      assert.ok(group, `Bookmark ${b.id} references nonexistent Group ${b.groupId}`);
      assert.equal(group.spaceId, b.spaceId, `Bookmark ${b.id} group spaceId mismatch`);
      assert.equal(group.folderId, b.folderId, `Bookmark ${b.id} group folderId mismatch`);
    }
    if (b.tagId) {
      const tag = tagMap.get(b.tagId);
      assert.ok(tag, `Bookmark ${b.id} references nonexistent Tag ${b.tagId}`);
      assert.equal(tag.spaceId, b.spaceId, `Bookmark ${b.id} tag spaceId mismatch`);
    }
  }
}

function createIsolatedClient(clientId, initialData = null) {
  let memoryStorage = initialData ? structuredClone(initialData) : model.createInitialData();
  const creds = getCredentials();
  const config = {
    serverUrl: getTestDirUrl(),
    username: creds.user,
    password: creds.pass,
    autoSync: true,
  };
  let lastSyncTime = null;
  let lastEtag = null;

  return {
    id: clientId,
    getData: () => structuredClone(memoryStorage),
    setData: (newData) => {
      memoryStorage = structuredClone(newData);
    },
    transact: (update) => {
      const current = structuredClone(memoryStorage);
      const next = update(current);
      memoryStorage = structuredClone(next);
      return next;
    },
    getConfig: () => structuredClone(config),
    sync: async (options = {}) => {
      const current = structuredClone(memoryStorage);
      const res = await webdav.syncWebDav(config, current, {
        mode: options.mode ?? 'auto',
        lastSyncTime,
        lastEtag,
      });
      if (res.mergedData) {
        memoryStorage = webdav.reconcileSyncResult(memoryStorage, res.mergedData);
      }
      if (res.etag) lastEtag = res.etag;
      lastSyncTime = res.timestamp;
      return res;
    },
    getLastEtag: () => lastEtag,
    getLastSync: () => lastSyncTime,
  };
}

async function runRealBidirectionalSync() {
  console.log('=== [S11.2.3] Section VII & VIII: Real Bidirectional Sync & Concurrency Acceptance ===\n');
  const testDir = getTestDirUrl();
  console.log('Target WebDAV Test Directory:', testDir);

  const reportResults = {};

  // --------------------------------------------------------------------------
  // Scenario 1: A creates Space, Folder, Group, Bookmark, Tag -> B pulls -> B adds -> A pulls
  // --------------------------------------------------------------------------
  console.log('--- 1. Baseline Dual-Device Sync: A -> WebDAV -> B -> WebDAV -> A ---');
  const clientA = createIsolatedClient('ClientA');
  const clientB = createIsolatedClient('ClientB');

  // Client A creates rich hierarchy
  clientA.transact(cur => {
    const spaceId = 's-work';
    const folderId = 'f-core';
    const groupId = 'g-tools';
    const tagId = 'tag-critical';
    return model.migrateData({
      ...cur,
      spaces: [
        { id: spaceId, name: 'Work Space', icon: 'work' },
        { id: 's-life', name: 'Life Space', icon: 'home' },
      ],
      folders: [
        { id: folderId, spaceId, name: 'Core Projects' },
      ],
      groups: [
        { id: groupId, spaceId, folderId, name: 'Dev Tools', order: 0, collapsed: false, view: 'inherit', createdAt: 100, updatedAt: 100 },
      ],
      tags: [
        { id: tagId, spaceId, name: 'Critical', color: 'red', createdAt: 100, updatedAt: 100 },
      ],
      bookmarks: [
        {
          id: 'bm-a-01',
          spaceId,
          folderId,
          groupId,
          tagId,
          name: 'SpaceNav Repository',
          externalUrl: 'https://github.com/example/spacenav',
          internalUrl: 'http://192.168.50.250:5244',
          order: 0,
          createdAt: 100,
          updatedAt: 100,
        },
      ],
      preferences: {
        ...cur.preferences,
        theme: 'ocean-glass',
        network: 'internal',
        globalView: 'grid',
        updatedAt: 100,
      },
    });
  });

  console.log('  1.1 Client A pushes initial data to real WebDAV...');
  const pushA = await clientA.sync({ mode: 'push' });
  console.log('      Client A sync result:', pushA.action, pushA.status, pushA.message);
  assert.equal(pushA.status, 'success');

  console.log('  1.2 Client B pulls from real WebDAV...');
  const pullB = await clientB.sync({ mode: 'auto' });
  console.log('      Client B sync result:', pullB.action, pullB.status);
  assert.equal(pullB.status, 'success');

  const dataB1 = clientB.getData();
  assertDataIntegrity(dataB1);
  assert.equal(dataB1.bookmarks.length, 1);
  assert.equal(dataB1.bookmarks[0].id, 'bm-a-01');
  assert.equal(dataB1.bookmarks[0].externalUrl, 'https://github.com/example/spacenav');
  assert.equal(dataB1.bookmarks[0].internalUrl, 'http://192.168.50.250:5244');
  assert.equal(dataB1.bookmarks[0].tagId, 'tag-critical');
  assert.equal(dataB1.preferences.theme, 'ocean-glass');

  console.log('  1.3 Client B adds bookmark bm-b-01 and syncs...');
  clientB.transact(cur => {
    return {
      ...cur,
      bookmarks: [
        ...cur.bookmarks,
        {
          id: 'bm-b-01',
          spaceId: 's-work',
          folderId: 'f-core',
          groupId: 'g-tools',
          name: 'AList WebDAV Console',
          externalUrl: 'https://alist.test/dav',
          internalUrl: 'http://192.168.50.250:5244/dav',
          order: 1,
          createdAt: 200,
          updatedAt: 200,
        },
      ],
      preferences: {
        ...cur.preferences,
        updatedAt: 200,
      },
    };
  });
  const pushB = await clientB.sync({ mode: 'auto' });
  console.log('      Client B sync result:', pushB.action, pushB.status);
  assert.equal(pushB.status, 'success');

  console.log('  1.4 Client A syncs to receive B modifications...');
  const syncA2 = await clientA.sync({ mode: 'auto' });
  console.log('      Client A sync result:', syncA2.action, syncA2.status);
  assert.equal(syncA2.status, 'success');

  const finalA = clientA.getData();
  const finalB = clientB.getData();
  assertDataIntegrity(finalA);
  assertDataIntegrity(finalB);

  assert.equal(finalA.bookmarks.length, 2, 'A must have 2 bookmarks');
  assert.equal(finalB.bookmarks.length, 2, 'B must have 2 bookmarks');
  const bmIdsA = finalA.bookmarks.map(b => b.id).sort();
  const bmIdsB = finalB.bookmarks.map(b => b.id).sort();
  assert.deepEqual(bmIdsA, ['bm-a-01', 'bm-b-01']);
  assert.deepEqual(bmIdsB, ['bm-a-01', 'bm-b-01']);
  console.log('  -> Dual-Device Sequential Sync: PASS (Zero loss, full entity convergence)\n');
  reportResults.sequentialSync = 'PASS';

  // --------------------------------------------------------------------------
  // Scenario 2: Concurrent Independent Additions (A adds X, B adds Y)
  // --------------------------------------------------------------------------
  console.log('--- 2. Concurrent Independent Additions (A adds X, B adds Y) ---');
  clientA.transact(cur => ({
    ...cur,
    bookmarks: [
      ...cur.bookmarks,
      {
        id: 'bm-a-02',
        spaceId: 's-work',
        folderId: 'f-core',
        groupId: null,
        name: 'Concurrent Bookmark A',
        externalUrl: 'https://a.test',
        order: 2,
        createdAt: 300,
        updatedAt: 300,
      },
    ],
    preferences: { ...cur.preferences, updatedAt: 300 },
  }));

  clientB.transact(cur => ({
    ...cur,
    bookmarks: [
      ...cur.bookmarks,
      {
        id: 'bm-b-02',
        spaceId: 's-work',
        folderId: 'f-core',
        groupId: null,
        name: 'Concurrent Bookmark B',
        externalUrl: 'https://b.test',
        order: 3,
        createdAt: 310,
        updatedAt: 310,
      },
    ],
    preferences: { ...cur.preferences, updatedAt: 310 },
  }));

  // Both have modified locally without syncing yet
  console.log('  A syncs first...');
  await clientA.sync();
  console.log('  B syncs second...');
  await clientB.sync();
  console.log('  A syncs again to catch up...');
  await clientA.sync();

  const dataA2 = clientA.getData();
  const dataB2 = clientB.getData();
  assertDataIntegrity(dataA2);
  assertDataIntegrity(dataB2);

  const idsA2 = new Set(dataA2.bookmarks.map(b => b.id));
  const idsB2 = new Set(dataB2.bookmarks.map(b => b.id));
  assert.ok(idsA2.has('bm-a-02') && idsA2.has('bm-b-02'), 'A must retain both concurrent additions');
  assert.ok(idsB2.has('bm-a-02') && idsB2.has('bm-b-02'), 'B must retain both concurrent additions');
  console.log('  -> Concurrent Additions Result: PASS (Both distinct entities preserved)\n');
  reportResults.concurrentAdditions = 'PASS';

  // --------------------------------------------------------------------------
  // Scenario 3: LWW Conflict on the Same Bookmark
  // --------------------------------------------------------------------------
  console.log('--- 3. LWW Conflict Resolution on the Same Bookmark ---');
  // Both edit bm-a-01
  clientA.transact(cur => ({
    ...cur,
    bookmarks: cur.bookmarks.map(b => b.id === 'bm-a-01' ? { ...b, name: 'Title by A (Older)', updatedAt: 400 } : b),
    preferences: { ...cur.preferences, updatedAt: 400 },
  }));

  clientB.transact(cur => ({
    ...cur,
    bookmarks: cur.bookmarks.map(b => b.id === 'bm-a-01' ? { ...b, name: 'Title by B (Newer - Winner)', updatedAt: 450 } : b),
    preferences: { ...cur.preferences, updatedAt: 450 },
  }));

  await clientA.sync();
  await clientB.sync();
  await clientA.sync();

  const bmFinalA = clientA.getData().bookmarks.find(b => b.id === 'bm-a-01');
  const bmFinalB = clientB.getData().bookmarks.find(b => b.id === 'bm-a-01');
  assert.equal(bmFinalA.name, 'Title by B (Newer - Winner)', 'Newer updatedAt must win');
  assert.equal(bmFinalB.name, 'Title by B (Newer - Winner)', 'Newer updatedAt must win');
  console.log('  -> LWW Conflict on Same Entity: PASS (Deterministically converged to newer timestamp)\n');
  reportResults.lwwConflict = 'PASS';

  // --------------------------------------------------------------------------
  // Scenario 4: Delete vs Offline Modification (Tombstone & Resurrect)
  // --------------------------------------------------------------------------
  console.log('--- 4. Delete vs Offline Modification (Tombstones) ---');
  const t1 = Date.now() - 3000;
  const t2 = Date.now() - 2000;
  const t3 = Date.now() - 1000;

  // A deletes bm-a-02 at t1
  clientA.transact(cur => {
    return {
      ...cur,
      bookmarks: cur.bookmarks.filter(b => b.id !== 'bm-a-02'),
      tombstones: [
        ...(cur.tombstones || []).filter(t => t.id !== 'bm-a-02'),
        { id: 'bm-a-02', type: 'bookmark', deletedAt: t1 },
      ],
      preferences: { ...cur.preferences, updatedAt: t1 },
    };
  });
  await clientA.sync();

  // B edits bm-a-02 offline with newer ts t2 (> t1)
  clientB.transact(cur => ({
    ...cur,
    bookmarks: cur.bookmarks.map(b => b.id === 'bm-a-02' ? { ...b, name: 'Resurrected Bookmark', updatedAt: t2 } : b),
    preferences: { ...cur.preferences, updatedAt: t2 },
  }));

  await clientB.sync();
  await clientA.sync();

  const resA = clientA.getData().bookmarks.find(b => b.id === 'bm-a-02');
  const resB = clientB.getData().bookmarks.find(b => b.id === 'bm-a-02');
  assert.ok(resA, 'Bookmark must be resurrected because edit ts > delete ts');
  assert.equal(resA.name, 'Resurrected Bookmark');
  assert.equal(resB.name, 'Resurrected Bookmark');
  console.log('  -> Newer Offline Edit Resurrects Deleted Bookmark: PASS');

  // Case B: A deletes bm-a-02 again at t3 (> t2), B does not touch it (t2)
  clientA.transact(cur => {
    return {
      ...cur,
      bookmarks: cur.bookmarks.filter(b => b.id !== 'bm-a-02'),
      tombstones: [
        ...(cur.tombstones || []).filter(t => t.id !== 'bm-a-02'),
        { id: 'bm-a-02', type: 'bookmark', deletedAt: t3 },
      ],
      preferences: { ...cur.preferences, updatedAt: t3 },
    };
  });
  await clientA.sync();
  await clientB.sync();
  await clientA.sync();

  assert.ok(!clientA.getData().bookmarks.some(b => b.id === 'bm-a-02'), 'Must stay deleted in A');
  assert.ok(!clientB.getData().bookmarks.some(b => b.id === 'bm-a-02'), 'Must stay deleted in B');
  console.log('  -> Older Stale Bookmark Does Not Resurrect: PASS\n');
  reportResults.tombstoneSync = 'PASS';
  console.log('  -> Older Stale Bookmark Does Not Resurrect: PASS\n');
  reportResults.tombstoneSync = 'PASS';

  // --------------------------------------------------------------------------
  // Scenario 5: Group Deletion vs Bookmark Addition / Folder Rescue
  // --------------------------------------------------------------------------
  console.log('--- 5. Container Deletion & Bookmark Rescue ---');
  // A deletes group g-tools; B adds a bookmark inside g-tools
  clientA.transact(cur => model.deleteGroup(cur, 'g-tools'));

  clientB.transact(cur => ({
    ...cur,
    bookmarks: [
      ...cur.bookmarks,
      {
        id: 'bm-inside-group',
        spaceId: 's-work',
        folderId: 'f-core',
        groupId: 'g-tools',
        name: 'Inside Deleted Group',
        externalUrl: 'https://inside.test',
        order: 10,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    preferences: { ...cur.preferences, updatedAt: Date.now() },
  }));

  await clientA.sync();
  await clientB.sync();
  await clientA.sync();

  const rescuedBm = clientA.getData().bookmarks.find(b => b.id === 'bm-inside-group');
  assert.ok(rescuedBm, 'Bookmark must NOT be silently lost');
  assert.equal(rescuedBm.groupId, null, 'Group was deleted, groupId must be normalized to null');
  console.log('  -> Group Deletion Rescue: PASS (Bookmark kept, groupId normalized to null)');

  // Tag deletion & unbinding
  clientA.transact(cur => model.removeTag(cur, 'tag-critical'));
  await clientA.sync();
  await clientB.sync();
  await clientA.sync();

  assert.ok(!clientA.getData().tags?.some(t => t.id === 'tag-critical'));
  assert.ok(!clientB.getData().tags?.some(t => t.id === 'tag-critical'));
  const bmWithTag = clientA.getData().bookmarks.find(b => b.id === 'bm-a-01');
  assert.ok(!bmWithTag.tagId, 'Deleted tag reference must be cleared (null or undefined)');
  console.log('  -> Tag Deletion & Unbinding: PASS (Tag removed, bookmark tagId unbound)\n');
  reportResults.containerAndTagRescue = 'PASS';

  // --------------------------------------------------------------------------
  // Scenario 6: GET In-flight Local Addition (R01 Late Sync Regression Guard)
  // --------------------------------------------------------------------------
  console.log('--- 6. In-flight Local Modification During Sync (S11.2.1 R01) ---');
  // Client A has local state, starts sync. While remote response was received, local adds new item
  const remoteData = (await webdav.pullWebDav(clientA.getConfig())).data;

  // Local user adds bookmark right while sync was processing
  const localCurrent = clientA.transact(cur => ({
    ...cur,
    bookmarks: [
      ...cur.bookmarks,
      {
        id: 'bm-late-in-flight',
        spaceId: 's-work',
        folderId: 'f-core',
        groupId: null,
        name: 'In-Flight Added Bookmark',
        externalUrl: 'https://inflight.test',
        order: 99,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    preferences: { ...cur.preferences, updatedAt: Date.now() },
  }));

  // Reconcile incoming with current local
  const mergedInflight = webdav.reconcileSyncResult(localCurrent, model.migrateData({
    ...remoteData,
    preferences: { ...localCurrent.preferences, ...remoteData.preferences },
  }));
  clientA.setData(mergedInflight);
  await clientA.sync(); // push merged state back to cloud
  await clientB.sync(); // B catches up

  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-late-in-flight'));
  assert.ok(clientB.getData().bookmarks.some(b => b.id === 'bm-late-in-flight'));
  console.log('  -> In-Flight Local Additions (R01 Regression Guard): PASS (Zero data overwritten)\n');
  reportResults.inFlightProtection = 'PASS';

  // --------------------------------------------------------------------------
  // Scenario 7: Reversed Order Sequence (B initializes -> A pulls & modifies -> B catches up)
  // --------------------------------------------------------------------------
  console.log('--- 7. Reversed Order Symmetry (B modifies -> syncs -> A pulls -> A modifies -> syncs -> B pulls) ---');
  clientB.transact(cur => ({
    ...cur,
    bookmarks: [
      ...cur.bookmarks,
      {
        id: 'bm-sym-b',
        spaceId: 's-work',
        folderId: 'f-core',
        groupId: null,
        name: 'Symmetric Bookmark from B',
        externalUrl: 'https://sym-b.test',
        order: 100,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    preferences: { ...cur.preferences, updatedAt: Date.now() },
  }));
  await clientB.sync();
  await clientA.sync();
  assert.ok(clientA.getData().bookmarks.some(b => b.id === 'bm-sym-b'), 'A must receive B bookmark');

  clientA.transact(cur => ({
    ...cur,
    bookmarks: [
      ...cur.bookmarks,
      {
        id: 'bm-sym-a',
        spaceId: 's-work',
        folderId: 'f-core',
        groupId: null,
        name: 'Symmetric Bookmark from A',
        externalUrl: 'https://sym-a.test',
        order: 101,
        createdAt: Date.now() + 10,
        updatedAt: Date.now() + 10,
      },
    ],
    preferences: { ...cur.preferences, updatedAt: Date.now() + 10 },
  }));
  await clientA.sync();
  await clientB.sync();
  assert.ok(clientB.getData().bookmarks.some(b => b.id === 'bm-sym-a'), 'B must receive A bookmark');

  // Verify final data parity
  const finalAllA = clientA.getData().bookmarks.map(b => b.id).sort();
  const finalAllB = clientB.getData().bookmarks.map(b => b.id).sort();
  assert.deepEqual(finalAllA, finalAllB);
  console.log('  -> Symmetry & Convergence: PASS (Both ends strictly identical)\n');
  reportResults.symmetry = 'PASS';

  console.log('=== All Bidirectional & Concurrency Acceptance Scenarios Completed ===\n');
  return reportResults;
}

runRealBidirectionalSync().catch(err => {
  console.error('\nSync Acceptance Fatal Error:', err);
  process.exit(1);
});
