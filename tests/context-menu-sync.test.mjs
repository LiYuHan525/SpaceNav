import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import {
  addGroup,
  createInitialData,
  duplicateBookmark,
  moveBookmark,
  removeBookmark,
  restoreBookmark,
} from '../.test-build/model.js';

const webdavModuleUrl = new URL('../.test-build/webdav.js', import.meta.url);
let webdav;
try {
  await access(webdavModuleUrl);
  webdav = await import(webdavModuleUrl.href);
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const findBookmark = (data, id) => {
  const bookmark = data.bookmarks.find(item => item.id === id);
  assert.ok(bookmark, `expected bookmark ${id} to exist`);
  return bookmark;
};

function assertValidReferences(data) {
  for (const bookmark of data.bookmarks) {
    assert.ok(data.spaces.some(space => space.id === bookmark.spaceId), `${bookmark.id} references a missing Space`);
    if (bookmark.folderId !== null) {
      assert.ok(data.folders.some(folder => folder.id === bookmark.folderId && folder.spaceId === bookmark.spaceId), `${bookmark.id} references a missing or foreign folder`);
    }
    if (bookmark.groupId) {
      assert.ok(data.groups.some(group => group.id === bookmark.groupId && group.spaceId === bookmark.spaceId && group.folderId === bookmark.folderId), `${bookmark.id} references a missing or foreign group`);
    }
  }
}

function bookmarkLocation(bookmark) {
  return {
    id: bookmark.id,
    spaceId: bookmark.spaceId,
    folderId: bookmark.folderId,
    groupId: bookmark.groupId ?? null,
  };
}

function createContextMenuSnapshots() {
  const base = createInitialData();
  const groupId = 'context-menu-group';
  let current = addGroup(base, { id: groupId, spaceId: 'work', folderId: 'dev', name: 'Context menu group' });

  const original = findBookmark(current, 'mdn');
  const copied = duplicateBookmark(current, original.id, 'mdn-copy');
  const copy = findBookmark(copied, 'mdn-copy');
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.id, 'mdn-copy');
  assert.equal(copy.folderId, original.folderId);
  assert.equal(copy.externalUrl, original.externalUrl);
  assertValidReferences(copied);

  // Moving from a folder to the Space root uses a null folder and keeps the copied ID.
  const rootMoved = moveBookmark(copied, copy.id, 'work', null, null);
  assert.deepEqual(bookmarkLocation(findBookmark(rootMoved, copy.id)), {
    id: copy.id, spaceId: 'work', folderId: null, groupId: null,
  });
  assertValidReferences(rootMoved);

  // A folder move and group assignment are separate operations; assigning a group
  // while changing folders is intentionally ignored by the model action.
  current = moveBookmark(rootMoved, copy.id, 'work', 'dev', null);
  const groupMoved = moveBookmark(current, copy.id, 'work', 'dev', groupId);
  assert.deepEqual(bookmarkLocation(findBookmark(groupMoved, copy.id)), {
    id: copy.id, spaceId: 'work', folderId: 'dev', groupId,
  });
  assert.equal(findBookmark(groupMoved, original.id).folderId, original.folderId);
  assertValidReferences(groupMoved);

  const undoSnapshot = structuredClone(findBookmark(groupMoved, copy.id));
  const deleted = removeBookmark(groupMoved, copy.id);
  assert.equal(deleted.bookmarks.some(item => item.id === copy.id), false);
  const restored = restoreBookmark(deleted, undoSnapshot);
  assert.deepEqual(findBookmark(restored, copy.id), undoSnapshot);
  assertValidReferences(restored);

  return { copied, rootMoved, groupMoved, deleted, undoSnapshot, restored };
}

test('context-menu copy, move, delete, and Undo preserve bookmark IDs and valid references', () => {
  const snapshots = createContextMenuSnapshots();
  assert.ok(snapshots.copied.bookmarks.some(item => item.id === 'mdn'));
  assert.ok(snapshots.copied.bookmarks.some(item => item.id === 'mdn-copy'));
  assert.equal(findBookmark(snapshots.rootMoved, 'mdn-copy').folderId, null);
  assert.equal(findBookmark(snapshots.groupMoved, 'mdn-copy').groupId, 'context-menu-group');
  assert.equal(snapshots.deleted.bookmarks.some(item => item.id === 'mdn-copy'), false);
  assert.ok(snapshots.restored.bookmarks.some(item => item.id === 'mdn-copy'));
});

test('WebDAV preserves copy, move, delete, and fresh Undo mutations across upload/download', { skip: !webdav }, async () => {
  const snapshots = createContextMenuSnapshots();
  const deletionTombstone = snapshots.deleted.tombstones?.find(item => item.id === 'mdn-copy' && item.type === 'bookmark');
  assert.ok(deletionTombstone, 'deleting the copied bookmark must create its sync tombstone');

  const undoUpdatedAt = Math.max(Date.now(), deletionTombstone.deletedAt + 1);
  const restored = restoreBookmark(snapshots.deleted, { ...snapshots.undoSnapshot, updatedAt: undoUpdatedAt });
  const deletedPayload = webdav.extractSyncPayload(snapshots.deleted, deletionTombstone.deletedAt);
  const mergedAfterUndo = webdav.smartMerge(restored, deletedPayload);
  assert.deepEqual(bookmarkLocation(findBookmark(mergedAfterUndo, 'mdn-copy')), {
    id: 'mdn-copy', spaceId: 'work', folderId: 'dev', groupId: 'context-menu-group',
  });
  assert.ok(findBookmark(mergedAfterUndo, 'mdn-copy').updatedAt > deletionTombstone.deletedAt);
  assertValidReferences(mergedAfterUndo);

  const roundtrips = [
    { name: 'copy', data: snapshots.copied, location: { id: 'mdn-copy', spaceId: 'work', folderId: 'dev', groupId: null } },
    { name: 'root move', data: snapshots.rootMoved, location: { id: 'mdn-copy', spaceId: 'work', folderId: null, groupId: null } },
    { name: 'group move', data: snapshots.groupMoved, location: { id: 'mdn-copy', spaceId: 'work', folderId: 'dev', groupId: 'context-menu-group' } },
    { name: 'delete', data: snapshots.deleted, location: null, hasTombstone: true },
    { name: 'Undo', data: restored, location: { id: 'mdn-copy', spaceId: 'work', folderId: 'dev', groupId: 'context-menu-group' } },
  ];

  const originalFetch = globalThis.fetch;
  let uploaded;
  const response = (status, body, etag) => ({
    status,
    ok: status >= 200 && status < 300,
    statusText: status === 201 ? 'Created' : 'OK',
    headers: { get: name => name.toLowerCase() === 'etag' ? etag : null },
    json: async () => structuredClone(body),
  });

  globalThis.fetch = async (_input, init = {}) => {
    if (init.method === 'PUT') {
      uploaded = JSON.parse(init.body);
      return response(201, undefined, '"roundtrip-etag"');
    }
    if (init.method === 'GET') {
      return uploaded ? response(200, uploaded, '"roundtrip-etag"') : response(404, undefined, null);
    }
    throw new Error(`Unexpected WebDAV method: ${init.method}`);
  };

  try {
    const config = {
      serverUrl: 'https://dav.example.test',
      remoteDir: '/SpaceNav',
      username: 'test-user',
      password: 'test-password',
      autoSync: false,
    };

    for (const [index, snapshot] of roundtrips.entries()) {
      uploaded = undefined;
      const payload = webdav.extractSyncPayload(snapshot.data, 1730000000000 + index);
      const uploadedEtag = await webdav.pushWebDav(config, payload);
      const pulled = await webdav.pullWebDav(config);

      assert.equal(uploadedEtag, '"roundtrip-etag"', `${snapshot.name}: upload ETag`);
      assert.ok(uploaded, `${snapshot.name}: payload was uploaded`);
      assert.ok(pulled, `${snapshot.name}: payload was downloaded`);
      assert.equal(pulled.etag, '"roundtrip-etag"', `${snapshot.name}: download ETag`);
      assert.equal(uploaded.version, 2, `${snapshot.name}: protocol version`);

      const uploadedCopy = uploaded.bookmarks.find(item => item.id === 'mdn-copy');
      const downloadedCopy = pulled.data.bookmarks.find(item => item.id === 'mdn-copy');
      assert.equal(Boolean(uploadedCopy), Boolean(snapshot.location), `${snapshot.name}: uploaded bookmark presence`);
      assert.equal(Boolean(downloadedCopy), Boolean(snapshot.location), `${snapshot.name}: downloaded bookmark presence`);
      if (snapshot.location) {
        assert.deepEqual(bookmarkLocation(uploadedCopy), snapshot.location, `${snapshot.name}: uploaded location`);
        assert.deepEqual(bookmarkLocation(downloadedCopy), snapshot.location, `${snapshot.name}: downloaded location`);
      }
      if (snapshot.hasTombstone) {
        assert.ok(uploaded.tombstones?.some(item => item.id === 'mdn-copy' && item.type === 'bookmark'), 'delete: uploaded tombstone');
        assert.ok(pulled.data.tombstones?.some(item => item.id === 'mdn-copy' && item.type === 'bookmark'), 'delete: downloaded tombstone');
      }
      assertValidReferences(pulled.data);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
