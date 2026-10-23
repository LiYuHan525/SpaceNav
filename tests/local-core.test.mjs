import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addGroup,
  createInitialData,
  deleteGroup,
  deleteFolder,
  deleteSpace,
  duplicateBookmark,
  removeBookmark,
  reorderFolder,
  reorderSpace,
  restoreBookmark,
  saveBookmark,
  updateFolder,
  updateSpace,
} from '../.test-build/model.js';

const blankData = () => {
  const data = structuredClone(createInitialData());
  data.groups = [];
  data.bookmarks = [];
  data.folders = [
    { id: 'work-a', spaceId: 'work', name: 'Work A' },
    { id: 'work-b', spaceId: 'work', name: 'Work B' },
    { id: 'life-a', spaceId: 'life', name: 'Life A' },
  ];
  data.preferences.selectedFolders = { work: 'work-a', life: 'life-a', study: null };
  return data;
};

const group = (id, spaceId = 'work', folderId = null, order = 0) => ({
  id,
  spaceId,
  folderId,
  name: id,
  order,
  collapsed: false,
  view: 'inherit',
  createdAt: 10,
  updatedAt: 10,
});

const bookmark = (id, overrides = {}) => ({
  id,
  spaceId: 'work',
  folderId: null,
  groupId: null,
  name: id,
  icon: 'B',
  color: 'blue',
  internalUrl: 'http://inside.example',
  externalUrl: 'https://outside.example',
  order: 0,
  createdAt: 10,
  updatedAt: 10,
  ...overrides,
});

const byId = (items, id) => items.find((item) => item.id === id);
const folderIds = (data, spaceId) => data.folders
  .filter((folder) => folder.spaceId === spaceId)
  .map((folder) => folder.id);

function assertNoOrphans(data) {
  const resources = [...data.spaces, ...data.folders, ...data.groups, ...data.bookmarks];
  const ids = resources.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, 'resource IDs must be globally unique');

  for (const folder of data.folders) {
    assert.ok(data.spaces.some((space) => space.id === folder.spaceId), `folder ${folder.id} has a Space`);
  }
  for (const groupItem of data.groups) {
    assert.ok(data.spaces.some((space) => space.id === groupItem.spaceId), `group ${groupItem.id} has a Space`);
    if (groupItem.folderId !== null) {
      assert.ok(data.folders.some((folder) => folder.id === groupItem.folderId && folder.spaceId === groupItem.spaceId), `group ${groupItem.id} has a folder`);
    }
  }
  for (const item of data.bookmarks) {
    assert.ok(data.spaces.some((space) => space.id === item.spaceId), `bookmark ${item.id} has a Space`);
    if (item.folderId !== null) {
      assert.ok(data.folders.some((folder) => folder.id === item.folderId && folder.spaceId === item.spaceId), `bookmark ${item.id} has a folder`);
    }
    if (item.groupId) {
      assert.ok(data.groups.some((groupItem) => groupItem.id === item.groupId && groupItem.spaceId === item.spaceId && groupItem.folderId === item.folderId), `bookmark ${item.id} has a group`);
    }
  }
}

test('updateSpace changes editable fields and validates its ID, name, and view', () => {
  const data = blankData();
  const changed = updateSpace(data, 'work', { name: '  Projects  ', icon: 'briefcase', view: 'list' });

  assert.deepEqual(byId(changed.spaces, 'work'), {
    id: 'work', name: 'Projects', icon: 'briefcase', view: 'list',
  });
  assert.equal(byId(data.spaces, 'work').name, '工作');
  assert.throws(() => updateSpace(data, 'missing', { name: 'Missing' }));
  assert.throws(() => updateSpace(data, 'work', { name: '   ' }));
  assert.throws(() => updateSpace(data, 'work', { view: 'compact' }));
});

test('deleteSpace cascades only through that Space and cleans its preferences', () => {
  const data = blankData();
  data.groups = [group('life-group', 'life', 'life-a'), group('work-group', 'work', 'work-a')];
  data.bookmarks = [
    bookmark('life-bookmark', { spaceId: 'life', folderId: 'life-a', groupId: 'life-group' }),
    bookmark('work-bookmark', { folderId: 'work-a', groupId: 'work-group' }),
    bookmark('study-bookmark', { spaceId: 'study' }),
  ];
  data.preferences.spaceId = 'life';
  data.preferences.folderViews = {
    'life:life-a': 'list',
    'life:uncategorized': 'grid',
    'work:work-a': 'list',
  };
  data.preferences.ungroupedCollapsed = {
    'life:life-a': true,
    'life:uncategorized': false,
    'work:work-a': true,
  };

  const changed = deleteSpace(data, 'life');

  assert.deepEqual(changed.spaces.map((space) => space.id), ['work', 'study']);
  assert.deepEqual(changed.folders.map((folder) => folder.id), ['work-a', 'work-b']);
  assert.deepEqual(changed.groups.map((item) => item.id), ['work-group']);
  assert.deepEqual(changed.bookmarks.map((item) => item.id), ['work-bookmark', 'study-bookmark']);
  assert.equal(changed.preferences.spaceId, 'work');
  assert.equal('life' in changed.preferences.selectedFolders, false);
  assert.deepEqual(changed.preferences.folderViews, { 'work:work-a': 'list' });
  assert.deepEqual(changed.preferences.ungroupedCollapsed, { 'work:work-a': true });
  assertNoOrphans(changed);
});

test('deleteSpace rejects a missing Space and protects the final Space', () => {
  const data = blankData();
  assert.throws(() => deleteSpace(data, 'missing'));

  const onlySpace = blankData();
  onlySpace.spaces = [{ id: 'only', name: 'Only', icon: 'work' }];
  onlySpace.folders = [];
  onlySpace.preferences.spaceId = 'only';
  onlySpace.preferences.selectedFolders = { only: null };
  assert.throws(() => deleteSpace(onlySpace, 'only'));
  assert.deepEqual(onlySpace.spaces.map((space) => space.id), ['only']);
});

test('reorderSpace moves the source immediately before the target', () => {
  const data = blankData();
  const changed = reorderSpace(data, 'study', 'work');

  assert.deepEqual(changed.spaces.map((space) => space.id), ['study', 'work', 'life']);
  assert.deepEqual(data.spaces.map((space) => space.id), ['work', 'life', 'study']);
  assert.throws(() => reorderSpace(data, 'missing', 'work'));
  assert.throws(() => reorderSpace(data, 'work', 'missing'));
});

test('updateFolder edits a named folder and rejects missing or virtual-root folders', () => {
  const data = blankData();
  const changed = updateFolder(data, 'work-a', { name: '  Projects  ' });

  assert.equal(byId(changed.folders, 'work-a').name, 'Projects');
  assert.equal(byId(data.folders, 'work-a').name, 'Work A');
  assert.throws(() => updateFolder(data, 'missing', { name: 'Missing' }));
  assert.throws(() => updateFolder(data, null, { name: 'Root' }));
  assert.throws(() => updateFolder(data, 'work-a', { name: '   ' }));
});

test('deleteFolder moves its books to uncategorized and removes folder-specific state', () => {
  const data = blankData();
  data.groups = [
    group('work-a-group', 'work', 'work-a'),
    group('work-b-group', 'work', 'work-b'),
    group('life-group', 'life', 'life-a'),
  ];
  data.bookmarks = [
    bookmark('grouped', { folderId: 'work-a', groupId: 'work-a-group', order: 3 }),
    bookmark('ungrouped', { folderId: 'work-a', order: 4 }),
    bookmark('other-folder', { folderId: 'work-b', groupId: 'work-b-group' }),
    bookmark('work-root'),
    bookmark('life-item', { spaceId: 'life', folderId: 'life-a', groupId: 'life-group' }),
  ];
  data.preferences.folderViews = {
    'work:work-a': 'list',
    'work:work-b': 'grid',
    'work:uncategorized': 'inherit',
    'life:life-a': 'list',
  };
  data.preferences.ungroupedCollapsed = {
    'work:work-a': true,
    'work:work-b': false,
    'work:uncategorized': true,
  };

  const changed = deleteFolder(data, 'work-a');

  assert.equal(byId(changed.folders, 'work-a'), undefined);
  assert.deepEqual(changed.groups.map((item) => item.id), ['work-b-group', 'life-group']);
  assert.deepEqual(
    ['grouped', 'ungrouped'].map((id) => {
      const item = byId(changed.bookmarks, id);
      return [item.spaceId, item.folderId, item.groupId];
    }),
    [['work', null, null], ['work', null, null]],
  );
  assert.ok(byId(changed.bookmarks, 'other-folder'));
  assert.ok(byId(changed.bookmarks, 'life-item'));
  assert.equal(changed.preferences.selectedFolders.work, null);
  assert.equal('work:work-a' in changed.preferences.folderViews, false);
  assert.equal('work:work-a' in changed.preferences.ungroupedCollapsed, false);
  assert.equal(changed.preferences.folderViews['work:uncategorized'], 'inherit');
  assertNoOrphans(changed);
});

test('deleteFolder can cascade only its own books and rejects missing folders and the virtual root', () => {
  const data = blankData();
  data.groups = [group('work-a-group', 'work', 'work-a'), group('work-b-group', 'work', 'work-b')];
  data.bookmarks = [
    bookmark('work-a-item', { folderId: 'work-a', groupId: 'work-a-group' }),
    bookmark('work-b-item', { folderId: 'work-b', groupId: 'work-b-group' }),
    bookmark('work-root'),
  ];

  const changed = deleteFolder(data, 'work-a', true);

  assert.equal(byId(changed.bookmarks, 'work-a-item'), undefined);
  assert.ok(byId(changed.bookmarks, 'work-b-item'));
  assert.ok(byId(changed.bookmarks, 'work-root'));
  assert.deepEqual(changed.groups.map((item) => item.id), ['work-b-group']);
  assert.throws(() => deleteFolder(data, 'missing'));
  assert.throws(() => deleteFolder(data, null));
  assertNoOrphans(changed);
});

test('reorderFolder moves folders before the target within the same Space only', () => {
  const data = blankData();
  data.folders = [
    { id: 'work-1', spaceId: 'work', name: '1' },
    { id: 'work-2', spaceId: 'work', name: '2' },
    { id: 'life-1', spaceId: 'life', name: 'Life 1' },
    { id: 'work-3', spaceId: 'work', name: '3' },
    { id: 'life-2', spaceId: 'life', name: 'Life 2' },
  ];
  const changed = reorderFolder(data, 'work-3', 'work-1');

  assert.deepEqual(folderIds(changed, 'work'), ['work-3', 'work-1', 'work-2']);
  assert.deepEqual(folderIds(changed, 'life'), ['life-1', 'life-2']);
  assert.deepEqual(folderIds(data, 'work'), ['work-1', 'work-2', 'work-3']);
  assert.throws(() => reorderFolder(data, 'work-1', 'life-1'));
  assert.throws(() => reorderFolder(data, 'missing', 'work-1'));
});

test('restoreBookmark restores the same ID, order, and saved fields when its location still exists', () => {
  const data = blankData();
  data.groups = [group('work-a-group', 'work', 'work-a')];
  const saved = bookmark('restore-me', {
    folderId: 'work-a', groupId: 'work-a-group', order: 7, createdAt: 1234, updatedAt: 5678,
  });
  data.bookmarks = [structuredClone(saved)];

  const deleted = removeBookmark(data, saved.id);
  const restored = restoreBookmark(deleted, saved);

  assert.deepEqual(byId(restored.bookmarks, saved.id), saved);
  assertNoOrphans(restored);
});

test('restoreBookmark falls back after folder or group deletion and rejects a missing Space', () => {
  const data = blankData();
  data.groups = [group('work-a-group', 'work', 'work-a')];
  const saved = bookmark('restore-me', { folderId: 'work-a', groupId: 'work-a-group', order: 7 });

  const afterFolderDelete = deleteFolder(removeBookmark({ ...data, bookmarks: [saved] }, saved.id), 'work-a');
  const folderFallback = restoreBookmark(afterFolderDelete, saved);
  assert.deepEqual(
    (({ spaceId, folderId, groupId, order }) => ({ spaceId, folderId, groupId, order }))(byId(folderFallback.bookmarks, saved.id)),
    { spaceId: 'work', folderId: null, groupId: null, order: 7 },
  );
  assertNoOrphans(folderFallback);

  const groupDeleted = deleteGroup(removeBookmark({ ...data, bookmarks: [saved] }, saved.id), 'work-a-group');
  const groupFallback = restoreBookmark(groupDeleted, saved);
  assert.equal(byId(groupFallback.bookmarks, saved.id).folderId, 'work-a');
  assert.equal(byId(groupFallback.bookmarks, saved.id).groupId, null);
  assertNoOrphans(groupFallback);

  const lifeSaved = bookmark('life-restore', { spaceId: 'life', folderId: 'life-a' });
  const afterSpaceDelete = deleteSpace(removeBookmark({ ...data, bookmarks: [lifeSaved] }, lifeSaved.id), 'life');
  assert.throws(() => restoreBookmark(afterSpaceDelete, lifeSaved));
});

test('saveBookmark rejects empty, whitespace-only, and invalid URLs', () => {
  const data = blankData();
  for (const [id, overrides] of [
    ['empty-url', { internalUrl: '', externalUrl: undefined }],
    ['whitespace-url', { internalUrl: '   ', externalUrl: undefined }],
    ['invalid-url', { internalUrl: 'https:// bad.example', externalUrl: undefined }],
    ['unsupported-url', { internalUrl: 'file:///tmp/bookmark', externalUrl: undefined }],
    ['missing-authority', { internalUrl: 'https:example.com', externalUrl: undefined }],
    ['control-url', { internalUrl: 'https://exam\nple.com', externalUrl: undefined }],
  ]) {
    assert.throws(() => saveBookmark(data, bookmark(id, overrides)), id);
  }

  const withValidAlternate = saveBookmark(data, bookmark('valid-alternate', {
    internalUrl: '   ', externalUrl: 'https://valid.example',
  }));
  assert.equal(byId(withValidAlternate.bookmarks, 'valid-alternate').externalUrl, 'https://valid.example');
});

test('saving a bookmark persists only the two supported URL fields', () => {
  const changed = saveBookmark(blankData(), { ...bookmark('only-two'), url: 'https://legacy.example' });
  assert.equal('url' in byId(changed.bookmarks, 'only-two'), false);
});

test('resource IDs stay unique across types and bookmark edits preserve creation time', () => {
  const data = blankData();
  data.bookmarks = [bookmark('taken-bookmark', { createdAt: 1234 })];

  assert.throws(() => addGroup(data, { id: 'work', spaceId: 'work', folderId: null, name: 'Duplicate Space ID' }));
  assert.throws(() => addGroup(data, { id: 'work-a', spaceId: 'work', folderId: null, name: 'Duplicate Folder ID' }));
  assert.throws(() => addGroup(data, { id: 'taken-bookmark', spaceId: 'work', folderId: null, name: 'Duplicate Bookmark ID' }));
  assert.throws(() => saveBookmark(data, bookmark('work')));
  assert.throws(() => restoreBookmark(data, bookmark('work')));

  const edited = saveBookmark(data, bookmark('taken-bookmark', { name: 'Edited', createdAt: 9999 }));
  assert.equal(byId(edited.bookmarks, 'taken-bookmark').name, 'Edited');
  assert.equal(byId(edited.bookmarks, 'taken-bookmark').createdAt, 1234);
});

test('duplicateBookmark gives the copy a fresh creation time', () => {
  const data = blankData();
  data.bookmarks = [bookmark('source', { createdAt: 1234 })];

  const changed = duplicateBookmark(data, 'source', 'copy');

  assert.equal(byId(changed.bookmarks, 'source').createdAt, 1234);
  assert.notEqual(byId(changed.bookmarks, 'copy').createdAt, 1234);
  assert.equal(byId(changed.bookmarks, 'copy').id, 'copy');
});

test('deleting a Space preserves preferences of another Space with a shared ID prefix', () => {
  const data = blankData();
  data.spaces.push({ id: 'work:other', name: 'Other', icon: 'work' });
  data.folders.push({ id: 'other-folder', spaceId: 'work:other', name: 'Other folder' });
  data.preferences.folderViews['work:other:other-folder'] = 'list';
  data.preferences.ungroupedCollapsed = { 'work:other:other-folder': true };
  const next = deleteSpace(data, 'work');
  assert.equal(next.preferences.folderViews['work:other:other-folder'], 'list');
  assert.equal(next.preferences.ungroupedCollapsed['work:other:other-folder'], true);
});

test('folder deletion appends kept bookmarks after existing root items', () => {
  const data = blankData();
  data.bookmarks = [bookmark('moving', { folderId: 'work-a', order: 0 }), bookmark('existing', { order: 0 })];
  const next = deleteFolder(data, 'work-a');
  assert.ok(byId(next.bookmarks, 'moving').order > byId(next.bookmarks, 'existing').order);
});
