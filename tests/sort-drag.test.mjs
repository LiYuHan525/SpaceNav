import assert from 'node:assert/strict';
import test from 'node:test';
import { reorderBookmark, reorderGroup } from '../.test-build/model.js';
import { applySortDrop, canSortDrop } from '../.test-build/dragSort.js';

const spaces = [
  { id: 'work', name: 'Work', icon: 'work', view: 'grid' },
  { id: 'life', name: 'Life', icon: 'home', view: 'list' },
];

const folders = [
  { id: 'dev', spaceId: 'work', name: 'Development' },
  { id: 'ops', spaceId: 'work', name: 'Operations' },
];

function group(id, overrides = {}) {
  return {
    id,
    spaceId: 'work',
    folderId: null,
    name: id,
    order: 0,
    collapsed: false,
    view: 'inherit',
    createdAt: 10,
    updatedAt: 20,
    ...overrides,
  };
}

function bookmark(id, overrides = {}) {
  return {
    id,
    spaceId: 'work',
    folderId: null,
    groupId: null,
    name: id,
    icon: id.slice(0, 1).toUpperCase(),
    color: 'blue',
    internalUrl: `https://${id}.internal.example`,
    externalUrl: `https://${id}.example`,
    order: 0,
    createdAt: 10,
    updatedAt: 20,
    ...overrides,
  };
}

function dataWith({ groups = [], bookmarks = [] } = {}) {
  return {
    version: 2,
    spaces: structuredClone(spaces),
    folders: structuredClone(folders),
    groups,
    bookmarks,
    preferences: {
      globalView: 'list',
      network: 'external',
      spaceId: 'work',
      selectedFolders: { work: null, life: null },
      folderViews: {
        'work:uncategorized': 'grid',
        'work:dev': 'list',
        'work:ops': 'inherit',
        'life:uncategorized': 'list',
      },
      ungroupedCollapsed: { 'work:uncategorized': false, 'work:dev': true },
    },
  };
}

const orderedIds = (items, predicate = () => true) => items
  .filter(predicate)
  .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
  .map(item => item.id);

const bookmarksAt = (spaceId, folderId, groupId) => item =>
  item.spaceId === spaceId && item.folderId === folderId && (item.groupId ?? null) === groupId;

const groupsAt = (spaceId, folderId) => item => item.spaceId === spaceId && item.folderId === folderId;

function withoutSortFields(item) {
  const { order, updatedAt, ...content } = item;
  return content;
}

function withoutUpdatedAt(preferences) {
  const { updatedAt, ...configuration } = preferences;
  return configuration;
}

function assertSortUpdatedPreferences(before, after) {
  assert.deepEqual(withoutUpdatedAt(after), withoutUpdatedAt(before));
  assert.equal(typeof after.updatedAt, 'number');
  assert.ok(after.updatedAt > (before.updatedAt ?? 0));
}

test('bookmark sort drag moves first to last and last to first within a group and ungrouped list', () => {
  const data = dataWith({
    groups: [group('tools', { folderId: 'dev', order: 0, view: 'grid' })],
    bookmarks: [
      bookmark('g-a', { folderId: 'dev', groupId: 'tools', order: 0 }),
      bookmark('g-b', { folderId: 'dev', groupId: 'tools', order: 1 }),
      bookmark('g-c', { folderId: 'dev', groupId: 'tools', order: 2 }),
      bookmark('u-a', { order: 0 }),
      bookmark('u-b', { order: 1 }),
      bookmark('u-c', { order: 2 }),
    ],
  });
  const originalBookmarks = structuredClone(data.bookmarks);

  const groupFirstToLast = applySortDrop(data, { type: 'bookmark', id: 'g-a' }, { id: 'g-c', edge: 'after' });
  assert.deepEqual(orderedIds(groupFirstToLast.bookmarks, bookmarksAt('work', 'dev', 'tools')), ['g-b', 'g-c', 'g-a']);

  const groupLastToFirst = applySortDrop(groupFirstToLast, { type: 'bookmark', id: 'g-a' }, { id: 'g-b', edge: 'before' });
  assert.deepEqual(orderedIds(groupLastToFirst.bookmarks, bookmarksAt('work', 'dev', 'tools')), ['g-a', 'g-b', 'g-c']);

  const ungroupedFirstToLast = applySortDrop(data, { type: 'bookmark', id: 'u-a' }, { id: 'u-c', edge: 'after' });
  assert.deepEqual(orderedIds(ungroupedFirstToLast.bookmarks, bookmarksAt('work', null, null)), ['u-b', 'u-c', 'u-a']);

  const ungroupedLastToFirst = applySortDrop(ungroupedFirstToLast, { type: 'bookmark', id: 'u-a' }, { id: 'u-b', edge: 'before' });
  assert.deepEqual(orderedIds(ungroupedLastToFirst.bookmarks, bookmarksAt('work', null, null)), ['u-a', 'u-b', 'u-c']);

  for (const updated of [groupFirstToLast, groupLastToFirst, ungroupedFirstToLast, ungroupedLastToFirst]) {
    for (const item of updated.bookmarks) {
      const original = originalBookmarks.find(value => value.id === item.id);
      assert.deepEqual(withoutSortFields(item), withoutSortFields(original));
    }
  }
});

test('sort drag rejects cross-container targets while the general bookmark reorder API keeps cross-group support', () => {
  const data = dataWith({
    groups: [
      group('dev-a', { folderId: 'dev', order: 0 }),
      group('dev-b', { folderId: 'dev', order: 1 }),
      group('ops-a', { folderId: 'ops', order: 0 }),
      group('root-a', { folderId: null, order: 0 }),
      group('life-a', { spaceId: 'life', folderId: null, order: 0 }),
    ],
    bookmarks: [
      bookmark('source', { folderId: 'dev', groupId: 'dev-a', order: 0 }),
      bookmark('same-folder-other-group', { folderId: 'dev', groupId: 'dev-b', order: 0 }),
      bookmark('other-folder', { folderId: 'ops', groupId: 'ops-a', order: 0 }),
      bookmark('other-space', { spaceId: 'life', groupId: 'life-a', order: 0 }),
    ],
  });

  for (const targetId of ['same-folder-other-group', 'other-folder', 'other-space', 'missing']) {
    assert.equal(canSortDrop(data, { type: 'bookmark', id: 'source' }, targetId), false);
    assert.strictEqual(applySortDrop(data, { type: 'bookmark', id: 'source' }, { id: targetId, edge: 'before' }), data);
  }

  const crossGroup = reorderBookmark(data, 'source', 'same-folder-other-group');
  assert.equal(crossGroup.bookmarks.find(item => item.id === 'source').groupId, 'dev-b');
  assert.deepEqual(orderedIds(crossGroup.bookmarks, bookmarksAt('work', 'dev', 'dev-b')), ['source', 'same-folder-other-group']);

  assert.equal(canSortDrop(data, { type: 'group', id: 'dev-a' }, 'ops-a'), false);
  assert.equal(canSortDrop(data, { type: 'group', id: 'dev-a' }, 'life-a'), false);
  assert.strictEqual(applySortDrop(data, { type: 'group', id: 'dev-a' }, { id: 'ops-a', edge: 'after' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'group', id: 'dev-a' }, { id: 'ungrouped', edge: 'before' }), data);
  assert.equal(canSortDrop(data, { type: 'group', id: 'dev-a' }, 'ungrouped'), false);
});

test('null and missing groupId both identify the ungrouped bookmark list', () => {
  const data = dataWith({
    bookmarks: [
      bookmark('missing-group', { order: 0, groupId: undefined }),
      bookmark('explicit-null', { order: 1, groupId: null }),
      bookmark('explicit-third', { order: 2, groupId: null }),
    ],
  });

  assert.equal(canSortDrop(data, { type: 'bookmark', id: 'missing-group' }, 'explicit-null'), true);
  const sorted = applySortDrop(data, { type: 'bookmark', id: 'missing-group' }, { id: 'explicit-third', edge: 'after' });
  assert.deepEqual(orderedIds(sorted.bookmarks, bookmarksAt('work', null, null)), ['explicit-null', 'explicit-third', 'missing-group']);
  assert.equal(sorted.bookmarks.find(item => item.id === 'missing-group').groupId, undefined);
  assert.equal(sorted.bookmarks.find(item => item.id === 'explicit-null').groupId, null);
});

test('empty and collapsed groups can be reordered without changing their configuration or bookmark arrays', () => {
  const data = dataWith({
    groups: [
      group('empty', { folderId: 'dev', order: 0, view: 'list', collapsed: true, name: 'Empty tools' }),
      group('collapsed', { folderId: 'dev', order: 1, view: 'grid', collapsed: true, name: 'Collapsed tools' }),
      group('expanded', { folderId: 'dev', order: 2, view: 'inherit', collapsed: false }),
    ],
    bookmarks: [bookmark('kept', { folderId: 'dev', groupId: 'expanded', order: 0 })],
  });
  const beforeGroups = structuredClone(data.groups);
  const beforeBookmarks = structuredClone(data.bookmarks);
  const beforePreferences = structuredClone(data.preferences);

  assert.equal(canSortDrop(data, { type: 'group', id: 'empty' }, 'collapsed'), true);
  const sorted = applySortDrop(data, { type: 'group', id: 'empty' }, { id: 'expanded', edge: 'after' });

  assert.deepEqual(orderedIds(sorted.groups, groupsAt('work', 'dev')), ['collapsed', 'expanded', 'empty']);
  for (const item of sorted.groups) {
    const original = beforeGroups.find(value => value.id === item.id);
    assert.deepEqual(withoutSortFields(item), withoutSortFields(original));
  }
  assert.deepEqual(sorted.bookmarks, beforeBookmarks);
  assertSortUpdatedPreferences(beforePreferences, sorted.preferences);
});

test('edge drops that preserve sequence return the exact input and leave nonconsecutive order values intact', () => {
  const data = dataWith({
    groups: [
      group('g-a', { order: 10 }),
      group('g-b', { order: 40 }),
      group('g-c', { order: 90 }),
    ],
    bookmarks: [
      bookmark('a', { order: 10 }),
      bookmark('b', { order: 40 }),
      bookmark('c', { order: 90 }),
    ],
  });
  const original = structuredClone(data);

  assert.strictEqual(applySortDrop(data, { type: 'bookmark', id: 'b' }, { id: 'c', edge: 'before' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'bookmark', id: 'b' }, { id: 'a', edge: 'after' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'group', id: 'g-b' }, { id: 'g-c', edge: 'before' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'group', id: 'g-b' }, { id: 'g-a', edge: 'after' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'bookmark', id: 'b' }, { id: 'b', edge: 'before' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'bookmark', id: 'b' }, { id: 'b', edge: 'after' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'group', id: 'g-b' }, { id: 'g-b', edge: 'before' }), data);
  assert.strictEqual(applySortDrop(data, { type: 'group', id: 'g-b' }, { id: 'g-b', edge: 'after' }), data);

  assert.strictEqual(reorderBookmark(data, 'b', 'c'), data);
  assert.strictEqual(reorderBookmark(data, 'b', 'a', 'after'), data);
  assert.strictEqual(reorderGroup(data, 'g-b', 'g-c'), data);
  assert.strictEqual(reorderGroup(data, 'g-b', 'g-a', 'after'), data);
  assert.deepEqual(data, original);

  const singleton = dataWith({
    groups: [group('only-group', { order: 7 })],
    bookmarks: [bookmark('only-bookmark', { order: 13 })],
  });
  assert.strictEqual(reorderBookmark(singleton, 'only-bookmark', 'only-bookmark', 'after'), singleton);
  assert.strictEqual(reorderGroup(singleton, 'only-group', 'only-group', 'after'), singleton);
});

test('bookmark and group reorder timestamps exceed the prior peer maximum and Date.now', () => {
  const now = Date.now();
  const future = now + 1_000_000;
  const data = dataWith({
    groups: [
      group('g-a', { order: 0, updatedAt: 100 }),
      group('g-b', { order: 1, updatedAt: future }),
      group('g-c', { order: 2, updatedAt: 500 }),
      group('elsewhere', { folderId: 'dev', order: 0, updatedAt: future + 20 }),
    ],
    bookmarks: [
      bookmark('a', { order: 0, updatedAt: 200 }),
      bookmark('b', { order: 1, updatedAt: future + 10 }),
      bookmark('c', { order: 2, updatedAt: 300 }),
      bookmark('elsewhere', { folderId: 'dev', order: 0, updatedAt: future + 30 }),
    ],
  });

  const sortedBookmarks = reorderBookmark(data, 'a', 'c', 'after');
  const bookmarkPeers = sortedBookmarks.bookmarks.filter(item => item.folderId === null);
  const bookmarkTimes = bookmarkPeers.map(item => item.updatedAt);
  assert.ok(bookmarkTimes.every(timestamp => timestamp > future + 10));
  assert.ok(bookmarkTimes.every(timestamp => timestamp > now));
  assert.equal(new Set(bookmarkTimes).size, 1);
  assert.equal(sortedBookmarks.bookmarks.find(item => item.id === 'elsewhere').updatedAt, future + 30);

  const sortedGroups = reorderGroup(data, 'g-a', 'g-c', 'after');
  const groupPeers = sortedGroups.groups.filter(item => item.folderId === null);
  const groupTimes = groupPeers.map(item => item.updatedAt);
  assert.ok(groupTimes.every(timestamp => timestamp > future));
  assert.ok(groupTimes.every(timestamp => timestamp > now));
  assert.equal(new Set(groupTimes).size, 1);
  assert.equal(sortedGroups.groups.find(item => item.id === 'elsewhere').updatedAt, future + 20);
});

test('successive real reorderings remain monotonic when Date.now returns the same value', () => {
  const originalNow = Date.now;
  Date.now = () => 1234;
  try {
    const data = dataWith({
      groups: [group('g-a', { order: 0, updatedAt: 10 }), group('g-b', { order: 1, updatedAt: 20 })],
      bookmarks: [bookmark('a', { order: 0, updatedAt: 30 }), bookmark('b', { order: 1, updatedAt: 40 })],
    });

    const firstBookmarks = reorderBookmark(data, 'a', 'b', 'after');
    const firstBookmarkTime = firstBookmarks.bookmarks.find(item => item.id === 'a').updatedAt;
    const secondBookmarks = reorderBookmark(firstBookmarks, 'b', 'a', 'after');
    const secondBookmarkTime = secondBookmarks.bookmarks.find(item => item.id === 'b').updatedAt;
    assert.ok(firstBookmarkTime > 40);
    assert.ok(secondBookmarkTime > firstBookmarkTime);
    assert.equal(new Set(secondBookmarks.bookmarks.map(item => item.updatedAt)).size, 1);

    const firstGroups = reorderGroup(data, 'g-a', 'g-b', 'after');
    const firstGroupTime = firstGroups.groups.find(item => item.id === 'g-a').updatedAt;
    const secondGroups = reorderGroup(firstGroups, 'g-b', 'g-a', 'after');
    const secondGroupTime = secondGroups.groups.find(item => item.id === 'g-b').updatedAt;
    assert.ok(firstGroupTime > 20);
    assert.ok(secondGroupTime > firstGroupTime);
    assert.equal(new Set(secondGroups.groups.map(item => item.updatedAt)).size, 1);
  } finally {
    Date.now = originalNow;
  }
});

test('mixed Space, folder, and group view configuration survives both sorting paths', () => {
  const data = dataWith({
    groups: [
      group('dev-a', { folderId: 'dev', order: 0, view: 'list', collapsed: true }),
      group('dev-b', { folderId: 'dev', order: 1, view: 'grid', collapsed: false }),
    ],
    bookmarks: [
      bookmark('dev-a', { folderId: 'dev', groupId: 'dev-a', order: 0 }),
      bookmark('dev-b', { folderId: 'dev', groupId: 'dev-a', order: 1 }),
      bookmark('root-a', { order: 0 }),
      bookmark('root-b', { order: 1 }),
    ],
  });
  const preferencesBefore = structuredClone(data.preferences);
  const spacesBefore = structuredClone(data.spaces);
  const groupsBefore = structuredClone(data.groups);

  const bookmarkSorted = applySortDrop(data, { type: 'bookmark', id: 'dev-a' }, { id: 'dev-b', edge: 'after' });
  assertSortUpdatedPreferences(preferencesBefore, bookmarkSorted.preferences);
  assert.deepEqual(bookmarkSorted.spaces, spacesBefore);
  assert.deepEqual(bookmarkSorted.groups, groupsBefore);

  const groupSorted = applySortDrop(bookmarkSorted, { type: 'group', id: 'dev-a' }, { id: 'dev-b', edge: 'after' });
  assertSortUpdatedPreferences(preferencesBefore, groupSorted.preferences);
  assert.deepEqual(groupSorted.spaces, spacesBefore);
  for (const item of groupSorted.groups) {
    assert.deepEqual(withoutSortFields(item), withoutSortFields(groupsBefore.find(value => value.id === item.id)));
  }
});
