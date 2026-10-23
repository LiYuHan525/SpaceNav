import assert from 'node:assert/strict';
import test from 'node:test';
import { migrateData, reorderBookmark, reorderGroup } from '../.test-build/model.js';
import { retainNewerSorts } from '../.test-build/dragSort.js';

const serialTest = (name, run) => test(name, { concurrency: false }, run);

function sortData() {
  return migrateData({
    version: 2,
    spaces: [
      { id: 'work', name: 'Work', icon: 'work', view: 'inherit' },
      { id: 'life', name: 'Life', icon: 'home', view: 'inherit' },
    ],
    folders: [],
    groups: [
      { id: 'g-a', spaceId: 'work', folderId: null, name: 'A', order: 0, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100 },
      { id: 'g-b', spaceId: 'work', folderId: null, name: 'B', order: 1, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100 },
      { id: 'g-c', spaceId: 'work', folderId: null, name: 'C', order: 2, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 100 },
    ],
    bookmarks: ['a', 'b', 'c'].map((id, order) => ({
      id,
      spaceId: 'work',
      folderId: null,
      groupId: null,
      name: id,
      icon: 'auto',
      color: 'blue',
      externalUrl: `https://${id}.example.test`,
      order,
      createdAt: 10,
      updatedAt: 100,
    })),
    preferences: {
      globalView: 'grid',
      network: 'internal',
      spaceId: 'work',
      selectedFolders: { work: null, life: null },
      folderViews: {},
      ungroupedCollapsed: {},
    },
  });
}

const idsInOrder = items => [...items]
  .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
  .map(item => item.id);

serialTest('a delayed sync result retains a newer local group and bookmark drag sort', () => {
  const requestSnapshot = sortData();
  let current = reorderGroup(requestSnapshot, 'g-a', 'g-c');
  current = reorderBookmark(current, 'a', 'c');
  current.bookmarks = current.bookmarks.map(bookmark => bookmark.id === 'a'
    ? { ...bookmark, name: 'Locally edited after sorting' }
    : bookmark);

  const incoming = structuredClone(requestSnapshot);
  incoming.preferences.globalView = 'list';
  incoming.preferences.updatedAt = 5000;
  incoming.bookmarks = incoming.bookmarks.map(bookmark => bookmark.id === 'c'
    ? { ...bookmark, name: 'Remote edit', updatedAt: 5000 }
    : bookmark);
  const expectedTimestamp = Math.max(current.preferences.updatedAt ?? 0, incoming.preferences.updatedAt ?? 0);

  const reconciled = retainNewerSorts(current, incoming);

  assert.notStrictEqual(reconciled, incoming);
  assert.deepEqual(idsInOrder(reconciled.groups), ['g-b', 'g-a', 'g-c']);
  assert.deepEqual(idsInOrder(reconciled.bookmarks), ['b', 'a', 'c']);
  assert.equal(reconciled.bookmarks.find(bookmark => bookmark.id === 'a').name, 'Locally edited after sorting');
  assert.equal(reconciled.bookmarks.find(bookmark => bookmark.id === 'c').name, 'Remote edit');
  assert.equal(reconciled.preferences.globalView, 'list');
  assert.equal(reconciled.preferences.updatedAt, expectedTimestamp);
});

serialTest('a newer incoming remote reorder wins over the older local order', () => {
  const current = sortData();
  let incoming = reorderGroup(structuredClone(current), 'g-a', 'g-c');
  incoming = reorderBookmark(incoming, 'a', 'c');
  incoming.preferences.updatedAt = Math.max(incoming.preferences.updatedAt ?? 0, 5000);

  const reconciled = retainNewerSorts(current, incoming);

  assert.strictEqual(reconciled, incoming);
  assert.deepEqual(idsInOrder(reconciled.groups), ['g-b', 'g-a', 'g-c']);
  assert.deepEqual(idsInOrder(reconciled.bookmarks), ['b', 'a', 'c']);
});

serialTest('remote group and bookmark deletions remain deleted when retaining other local sort positions', () => {
  const base = sortData();
  let current = reorderGroup(structuredClone(base), 'g-a', 'g-c', 'after');
  current = reorderBookmark(current, 'a', 'c', 'after');
  const incoming = structuredClone(base);
  incoming.groups = incoming.groups.filter(group => group.id !== 'g-a');
  incoming.bookmarks = incoming.bookmarks.filter(bookmark => bookmark.id !== 'a');
  incoming.tombstones = [
    { id: 'g-a', type: 'group', deletedAt: 5000 },
    { id: 'a', type: 'bookmark', deletedAt: 5000 },
  ];

  const reconciled = retainNewerSorts(current, incoming);

  assert.ok(reconciled.groups.some(group => group.id === 'g-b'));
  assert.ok(reconciled.groups.some(group => group.id === 'g-c'));
  assert.equal(reconciled.groups.some(group => group.id === 'g-a'), false);
  assert.ok(reconciled.bookmarks.some(bookmark => bookmark.id === 'b'));
  assert.ok(reconciled.bookmarks.some(bookmark => bookmark.id === 'c'));
  assert.equal(reconciled.bookmarks.some(bookmark => bookmark.id === 'a'), false);
  assert.deepEqual(reconciled.tombstones, incoming.tombstones);
});

serialTest('entities moved to another space or normalized group do not override incoming records', () => {
  const incoming = sortData();
  const current = structuredClone(incoming);
  current.groups = current.groups.map(group => group.id === 'g-a'
    ? { ...group, spaceId: 'life', order: 2, updatedAt: 900 }
    : group);
  current.bookmarks = current.bookmarks.map(bookmark => {
    if (bookmark.id === 'a') return { ...bookmark, groupId: 'g-b', order: 2, updatedAt: 900 };
    if (bookmark.id === 'b') return { ...bookmark, spaceId: 'life', order: 0, updatedAt: 900 };
    return bookmark;
  });

  const reconciled = retainNewerSorts(current, incoming);

  assert.strictEqual(reconciled, incoming);
  assert.equal(reconciled.groups.find(group => group.id === 'g-a').spaceId, 'work');
  assert.equal(reconciled.bookmarks.find(bookmark => bookmark.id === 'a').groupId, null);
  assert.equal(reconciled.bookmarks.find(bookmark => bookmark.id === 'b').spaceId, 'work');
});

serialTest('when no order differs, reconciliation returns the incoming object unchanged', () => {
  const incoming = sortData();
  const current = structuredClone(incoming);
  current.bookmarks = current.bookmarks.map(bookmark => ({
    ...bookmark,
    name: `Current ${bookmark.name}`,
    updatedAt: 900,
  }));

  assert.strictEqual(retainNewerSorts(current, incoming), incoming);
});
