import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addGroup, deleteFolder, deleteGroup, deleteSpace, migrateData, moveBookmark,
  reorderFolder, reorderGroup, reorderSpace, resolveDisplay, saveBookmark,
  updateDisplay, updateFolder, updateGroup, updateSpace,
} from '../.test-build/model.js';

// Synthetic in-memory fixtures only. This suite never loads storage or user data.
const bookmark = (id, spaceId, folderId, groupId, order, tagId) => ({
  id, spaceId, folderId, groupId, name: 'Shared bookmark', icon: 'B', color: 'blue',
  internalUrl: 'http://inside.example/' + id, externalUrl: 'https://outside.example/' + id,
  order, createdAt: 10, updatedAt: 20, ...(tagId ? { tagId } : {}),
});
const group = (id, spaceId, folderId, order, overrides = {}) => ({
  id, spaceId, folderId, order, name: 'Shared group', collapsed: false,
  view: 'inherit', createdAt: 10, updatedAt: 20, ...overrides,
});
function fixture() {
  return migrateData({
    version: 2,
    spaces: [
      { id: 'a', name: 'Shared Space', icon: 'work', view: 'list' },
      { id: 'b', name: 'Shared Space', icon: 'home', view: 'grid' },
      { id: 'a:peer', name: 'Prefix peer', icon: 'work' },
    ],
    folders: [
      { id: 'a-folder', spaceId: 'a', name: 'Shared folder' },
      { id: 'b-folder', spaceId: 'b', name: 'Shared folder' },
      { id: 'a-second', spaceId: 'a', name: 'Second folder' },
      { id: 'prefix-folder', spaceId: 'a:peer', name: 'Prefix folder' },
    ],
    groups: [
      group('a-group', 'a', 'a-folder', 40, { collapsed: true, view: 'grid', listColumns: 2 }),
      group('a-empty', 'a', 'a-folder', 90, { view: 'list', showUrl: true }),
      group('a-root-group', 'a', null, 10),
      group('b-group', 'b', 'b-folder', 20, { view: 'list', listDensity: 'standard' }),
    ],
    // Intentionally interleaved array order differs from each container's manual order.
    bookmarks: [
      bookmark('a-late', 'a', 'a-folder', 'a-group', 8, 'a-tag'),
      bookmark('b-item', 'b', 'b-folder', 'b-group', 3, 'b-tag'),
      bookmark('a-root', 'a', null, null, 12, 'a-tag'),
      bookmark('a-early', 'a', 'a-folder', 'a-group', 2, 'a-tag'),
      bookmark('a-loose', 'a', 'a-folder', null, 5),
      bookmark('a-root-grouped', 'a', null, 'a-root-group', 70),
      bookmark('a-second-item', 'a', 'a-second', null, 1),
      bookmark('prefix-item', 'a:peer', 'prefix-folder', null, 4),
    ],
    tags: [
      { id: 'a-tag', spaceId: 'a', name: 'Shared tag', color: 'blue', createdAt: 10, updatedAt: 20 },
      { id: 'b-tag', spaceId: 'b', name: 'Shared tag', color: 'green', createdAt: 10, updatedAt: 20 },
    ],
    preferences: {
      globalView: 'grid', network: 'external', theme: 'graphite-glass', spaceId: 'a',
      selectedFolders: { a: 'a-folder', b: 'b-folder', 'a:peer': 'prefix-folder' },
      folderViews: {
        'a:uncategorized': { view: 'list', listColumns: 3, showUrl: true },
        'a:a-folder': { view: 'grid', listColumns: 2, showUrl: false },
        'a:a-second': 'list',
        'b:b-folder': { view: 'list', listDensity: 'standard', showUrl: true },
        'a:peer:prefix-folder': { view: 'list', listColumns: 4 },
      },
      ungroupedCollapsed: {
        'a:uncategorized': true, 'a:a-folder': false, 'a:a-second': true,
        'b:b-folder': true, 'a:peer:prefix-folder': true,
      },
    },
  });
}
const byId = (items, id) => items.find(item => item.id === id);
const configuration = ({ updatedAt, ...rest }) => rest;
const orderedIds = items => [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(item => item.id);
const tombstoneIds = data => (data.tombstones ?? []).map(item => item.type + ':' + item.id).sort();
function content(item) {
  const { folderId, groupId, order, updatedAt, ...rest } = item;
  return rest;
}
function assertReferences(data) {
  const resources = [...data.spaces, ...data.folders, ...data.groups, ...data.bookmarks, ...data.tags];
  assert.equal(new Set(resources.map(item => item.id)).size, resources.length);
  for (const item of [...data.folders, ...data.groups, ...data.bookmarks, ...data.tags]) {
    assert.ok(byId(data.spaces, item.spaceId), item.id + ' has its Space');
    if (item.folderId != null) {
      const folder = byId(data.folders, item.folderId);
      assert.equal(folder?.spaceId, item.spaceId, item.id + ' has a folder in its Space');
    }
    if (item.groupId) {
      const parent = byId(data.groups, item.groupId);
      assert.equal(parent?.spaceId, item.spaceId, item.id + ' has a group in its Space');
      assert.equal(parent?.folderId, item.folderId, item.id + ' has a group in its folder');
    }
    if (item.tagId) assert.equal(byId(data.tags, item.tagId)?.spaceId, item.spaceId);
  }
  assert.ok(byId(data.spaces, data.preferences.spaceId));
  for (const [spaceId, folderId] of Object.entries(data.preferences.selectedFolders)) {
    assert.ok(byId(data.spaces, spaceId));
    if (folderId !== null) assert.equal(byId(data.folders, folderId)?.spaceId, spaceId);
  }
  const migrated = migrateData(data);
  const serializedModel = value => {
    const serialized = JSON.parse(JSON.stringify(value));
    if (!serialized.tombstones?.length) delete serialized.tombstones;
    return serialized;
  };
  assert.deepEqual(serializedModel(migrated), serializedModel(data),
    'migration preserves every serializable field (empty tombstones are optional)');
  assert.deepEqual(migrateData(migrated), migrated, 'canonical migration is idempotent');
}
function assertOtherSpacePreserved(before, after, spaceId = 'b') {
  for (const kind of ['spaces', 'folders', 'groups', 'bookmarks', 'tags']) {
    const belongs = item => kind === 'spaces' ? item.id === spaceId : item.spaceId === spaceId;
    assert.deepEqual(after[kind].filter(belongs), before[kind].filter(belongs), kind + ' of another Space');
  }
  assert.equal(after.preferences.selectedFolders[spaceId], before.preferences.selectedFolders[spaceId]);
  for (const key of [spaceId + ':uncategorized', spaceId + ':' + (spaceId === 'b' ? 'b-folder' : 'prefix-folder')]) {
    assert.deepEqual(after.preferences.folderViews[key], before.preferences.folderViews[key]);
    assert.equal(after.preferences.ungroupedCollapsed[key], before.preferences.ungroupedCollapsed[key]);
  }
}

test('S11.1: edits identify same-named Space, Folder and Group by ID without changing descendants or peer settings', () => {
  const before = fixture();
  const snapshot = structuredClone(before);
  let next = updateSpace(before, 'a', { name: '  Renamed Space  ', icon: 'briefcase' });
  next = updateFolder(next, 'a-folder', { name: '  Renamed folder  ' });
  next = updateGroup(next, 'a-group', { name: '  Renamed group  ', collapsed: false });
  assert.equal(byId(next.spaces, 'a').name, 'Renamed Space');
  assert.equal(byId(next.folders, 'a-folder').name, 'Renamed folder');
  assert.equal(byId(next.groups, 'a-group').name, 'Renamed group');
  assert.equal(byId(next.groups, 'a-group').collapsed, false);
  assert.equal(byId(next.groups, 'a-empty'), byId(before.groups, 'a-empty'));
  assert.deepEqual(next.bookmarks, before.bookmarks);
  assert.deepEqual(configuration(next.preferences), configuration(before.preferences));
  assert.deepEqual(resolveDisplay(next, 'a', 'a-folder', 'a-group'), resolveDisplay(before, 'a', 'a-folder', 'a-group'));
  assertOtherSpacePreserved(before, next);
  assert.deepEqual(before, snapshot, 'all edits leave the input immutable');
  assertReferences(next);
});

test('S11.1: empty Group creation and Group deletion preserve every bookmark and unrelated group', () => {
  const before = fixture();
  const snapshot = structuredClone(before);
  let next = addGroup(before, { id: 'new-empty', spaceId: 'a', folderId: 'a-folder', name: '  Empty  ' });
  const created = byId(next.groups, 'new-empty');
  assert.equal(created.name, 'Empty');
  assert.equal(created.order, 91);
  assert.equal(created.collapsed, false);
  assert.equal(created.view, 'inherit');
  assert.equal(next.bookmarks, before.bookmarks);
  next = deleteGroup(next, 'a-group');
  assert.equal(byId(next.groups, 'a-group'), undefined);
  assert.ok(byId(next.groups, 'new-empty'), 'empty groups remain present');
  assert.equal(next.bookmarks.length, before.bookmarks.length);
  for (const original of before.bookmarks) {
    const changed = byId(next.bookmarks, original.id);
    if (original.groupId === 'a-group') {
      assert.equal(changed.groupId, null);
      assert.equal(changed.folderId, original.folderId);
      assert.deepEqual(content(changed), content(original));
      assert.equal(changed.order, original.order, 'deletion does not introduce a new ordering rule');
    } else assert.deepEqual(changed, original);
  }
  assert.deepEqual(next.tags, before.tags);
  assert.deepEqual(next.preferences.folderViews, before.preferences.folderViews);
  assert.deepEqual(next.preferences.ungroupedCollapsed, before.preferences.ungroupedCollapsed);
  assert.deepEqual(tombstoneIds(next), ['group:a-group']);
  assertOtherSpacePreserved(before, next);
  assert.deepEqual(before, snapshot);
  assertReferences(next);
});

test('S11.1: Folder keep mode preserves all content and appends its manual sequence to ungrouped root', () => {
  const before = fixture();
  const snapshot = structuredClone(before);
  const next = deleteFolder(before, 'a-folder');
  assert.equal(next.bookmarks.length, before.bookmarks.length);
  assert.deepEqual(orderedIds(next.bookmarks.filter(item => item.spaceId === 'a' && item.folderId === null && !item.groupId)),
    ['a-root', 'a-early', 'a-loose', 'a-late']);
  for (const original of before.bookmarks) {
    const changed = byId(next.bookmarks, original.id);
    if (original.folderId === 'a-folder') {
      assert.equal(changed.spaceId, 'a');
      assert.equal(changed.folderId, null);
      assert.equal(changed.groupId, null);
      assert.deepEqual(content(changed), content(original));
    } else assert.deepEqual(changed, original);
  }
  assert.deepEqual(tombstoneIds(next), ['folder:a-folder', 'group:a-empty', 'group:a-group']);
  assert.equal(next.preferences.selectedFolders.a, null);
  assert.equal(next.preferences.folderViews['a:a-folder'], undefined);
  assert.equal(next.preferences.ungroupedCollapsed['a:a-folder'], undefined);
  assert.deepEqual(next.preferences.folderViews['a:uncategorized'], before.preferences.folderViews['a:uncategorized']);
  assert.equal(next.preferences.ungroupedCollapsed['a:uncategorized'], true);
  assert.deepEqual(next.tags, before.tags);
  assertOtherSpacePreserved(before, next);
  assert.deepEqual(before, snapshot);
  assertReferences(next);
});

test('S11.1: Folder cascade mode deletes only that folder subtree and records exactly its tombstones', () => {
  const before = fixture();
  const next = deleteFolder(before, 'a-folder', true);
  for (const kind of ['folders', 'groups', 'bookmarks']) {
    assert.deepEqual(next[kind], before[kind].filter(item => kind === 'folders' ? item.id !== 'a-folder' : item.folderId !== 'a-folder'));
  }
  assert.deepEqual(next.tags, before.tags, 'Space tags survive Folder deletion');
  assert.deepEqual(tombstoneIds(next), [
    'bookmark:a-early', 'bookmark:a-late', 'bookmark:a-loose',
    'folder:a-folder', 'group:a-empty', 'group:a-group',
  ]);
  assertOtherSpacePreserved(before, next);
  assertOtherSpacePreserved(before, next, 'a:peer');
  assertReferences(next);
});

test('S11.1: Space cascade removes only its resources, tags and exact folder preferences', () => {
  const before = fixture();
  const snapshot = structuredClone(before);
  const next = deleteSpace(before, 'a');
  for (const kind of ['spaces', 'folders', 'groups', 'bookmarks', 'tags']) {
    assert.deepEqual(next[kind], before[kind].filter(item => kind === 'spaces' ? item.id !== 'a' : item.spaceId !== 'a'));
  }
  assert.deepEqual(tombstoneIds(next), [
    'bookmark:a-early', 'bookmark:a-late', 'bookmark:a-loose', 'bookmark:a-root',
    'bookmark:a-root-grouped', 'bookmark:a-second-item',
    'folder:a-folder', 'folder:a-second', 'group:a-empty', 'group:a-group',
    'group:a-root-group', 'space:a', 'tag:a-tag',
  ]);
  assert.equal(next.preferences.spaceId, 'b');
  assert.equal(Object.hasOwn(next.preferences.selectedFolders, 'a'), false);
  for (const key of ['a:uncategorized', 'a:a-folder', 'a:a-second']) {
    assert.equal(Object.hasOwn(next.preferences.folderViews, key), false);
    assert.equal(Object.hasOwn(next.preferences.ungroupedCollapsed, key), false);
  }
  assertOtherSpacePreserved(before, next);
  assertOtherSpacePreserved(before, next, 'a:peer');
  assert.deepEqual(before, snapshot);
  assertReferences(next);
});

test('S11.1: deleting an inactive Space or Folder retains active navigation and unrelated configuration', () => {
  const before = fixture();
  const withoutSpace = deleteSpace(before, 'b');
  assert.equal(withoutSpace.preferences.spaceId, 'a');
  assert.equal(withoutSpace.preferences.selectedFolders.a, 'a-folder');
  const withoutFolder = deleteFolder(before, 'a-second');
  assert.equal(withoutFolder.preferences.spaceId, 'a');
  assert.equal(withoutFolder.preferences.selectedFolders.a, 'a-folder');
  assert.deepEqual(withoutFolder.preferences.folderViews['a:a-folder'], before.preferences.folderViews['a:a-folder']);
  assert.deepEqual(resolveDisplay(withoutFolder, 'a', 'a-folder', 'a-group'), resolveDisplay(before, 'a', 'a-folder', 'a-group'));
  assertReferences(withoutSpace);
  assertReferences(withoutFolder);
});

test('S11.1: Space, Folder and Group ordering preserve descendant IDs, content and scoped configuration', () => {
  const before = fixture();
  let next = reorderSpace(before, 'a:peer', 'a');
  next = reorderFolder(next, 'a-second', 'a-folder');
  next = reorderGroup(next, 'a-empty', 'a-group');
  assert.deepEqual(next.spaces.map(item => item.id), ['a:peer', 'a', 'b']);
  assert.deepEqual(next.folders.filter(item => item.spaceId === 'a').map(item => item.id), ['a-second', 'a-folder']);
  assert.deepEqual(orderedIds(next.groups.filter(item => item.folderId === 'a-folder')), ['a-empty', 'a-group']);
  assert.deepEqual(next.bookmarks, before.bookmarks);
  assert.deepEqual(next.tags, before.tags);
  assert.deepEqual(next.preferences.folderViews, before.preferences.folderViews);
  assert.deepEqual(next.preferences.ungroupedCollapsed, before.preferences.ungroupedCollapsed);
  assertOtherSpacePreserved(before, next);
  assertReferences(next);
});

test('S11.1: moving across folders or Spaces clears old Group and remaps a same-name Space tag', () => {
  const before = fixture();
  const sameFolder = moveBookmark(before, 'a-early', 'a', 'a-folder', 'a-empty');
  const movedSame = byId(sameFolder.bookmarks, 'a-early');
  assert.equal(movedSame.groupId, 'a-empty');
  assert.equal(movedSame.tagId, 'a-tag');
  const otherFolder = moveBookmark(before, 'a-early', 'a', null, 'a-root-group');
  const movedFolder = byId(otherFolder.bookmarks, 'a-early');
  assert.equal(movedFolder.folderId, null);
  assert.equal(movedFolder.groupId, null);
  assert.equal(movedFolder.tagId, 'a-tag');
  assert.ok(movedFolder.order > byId(otherFolder.bookmarks, 'a-root').order);
  const otherSpace = moveBookmark(before, 'a-early', 'b', 'b-folder', 'b-group');
  const movedSpace = byId(otherSpace.bookmarks, 'a-early');
  assert.equal(movedSpace.spaceId, 'b');
  assert.equal(movedSpace.folderId, 'b-folder');
  assert.equal(movedSpace.groupId, null);
  assert.equal(movedSpace.tagId, 'b-tag');
  for (const next of [sameFolder, otherFolder, otherSpace]) {
    assert.equal(next.bookmarks.length, before.bookmarks.length);
    for (const original of before.bookmarks.filter(item => item.id !== 'a-early')) {
      assert.deepEqual(byId(next.bookmarks, original.id), original);
    }
    assertReferences(next);
  }
});

test('S11.1: invalid hierarchy operations and virtual-root deletion are rejected without mutation', () => {
  const before = fixture();
  const snapshot = structuredClone(before);
  const only = deleteSpace(deleteSpace(before, 'b'), 'a:peer');
  for (const act of [
    () => deleteSpace(before, 'missing'), () => deleteSpace(only, 'a'),
    () => deleteFolder(before, null), () => deleteFolder(before, 'missing'),
    () => deleteGroup(before, 'ungrouped'), () => updateFolder(before, null, { name: 'Root' }),
    () => addGroup(before, { id: 'new', spaceId: 'a', folderId: 'b-folder', name: 'Wrong folder' }),
    () => addGroup(before, { id: 'a-tag', spaceId: 'a', folderId: null, name: 'Duplicate ID' }),
    () => reorderFolder(before, 'a-folder', 'b-folder'),
    () => reorderGroup(before, 'a-group', 'a-root-group'),
    () => updateDisplay(before, { kind: 'group', spaceId: 'b', folderId: 'b-folder', groupId: 'a-group' }, { view: 'list' }),
  ]) assert.throws(act);
  assert.deepEqual(before, snapshot);
  assertReferences(before);
});

test('S11.1: migration repairs invalid folder, Group and tag ownership without dropping bookmarks', () => {
  const before = fixture();
  byId(before.bookmarks, 'a-early').folderId = 'b-folder';
  byId(before.bookmarks, 'a-late').groupId = 'b-group';
  byId(before.bookmarks, 'a-loose').tagId = 'b-tag';
  const next = migrateData(before);
  assert.deepEqual(next.bookmarks.map(item => item.id), before.bookmarks.map(item => item.id));
  assert.equal(byId(next.bookmarks, 'a-early').folderId, null);
  assert.equal(byId(next.bookmarks, 'a-early').groupId, null);
  assert.equal(byId(next.bookmarks, 'a-late').groupId, null);
  assert.equal(byId(next.bookmarks, 'a-loose').tagId, undefined);
  assertReferences(next);
});

test('S11.1: saving an existing bookmark in another Space cannot retain a tag from its previous Space', () => {
  const before = fixture();
  const original = byId(before.bookmarks, 'a-early');
  const snapshot = structuredClone(before);
  for (const tagId of ['a-tag', undefined]) {
    const next = saveBookmark(before, { ...original, spaceId: 'b', folderId: null, groupId: null, tagId });
    const changed = byId(next.bookmarks, original.id);
    assert.equal(changed.id, original.id);
    assert.equal(changed.spaceId, 'b');
    assert.ok(changed.tagId == null, 'invalid or omitted destination tag must not fall back to the old Space tag');
    assert.equal(next.bookmarks.length, before.bookmarks.length);
    assert.equal(changed.internalUrl, original.internalUrl);
    assert.equal(changed.externalUrl, original.externalUrl);
    assert.deepEqual(next.tags, before.tags);
    assertReferences(next);
  }
  assert.deepEqual(before, snapshot);
});
