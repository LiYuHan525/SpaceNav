import assert from 'node:assert/strict';
import test from 'node:test';
import { bookmarkDropTarget } from '../.test-build/bookmarkDrop.js';
import { moveBookmark, reorderBookmark } from '../.test-build/model.js';

const rect = (id, left, right, top, bottom) => ({ id, left, right, top, bottom });

const grid108 = [
  rect('a', 0, 108, 0, 124),
  rect('b', 128, 236, 0, 124),
  rect('c', 256, 364, 0, 124),
  rect('d', 0, 108, 136, 260),
];

const listFourColumns = [
  rect('a', 0, 188, 0, 66),
  rect('b', 202, 390, 0, 66),
  rect('c', 404, 592, 0, 66),
  rect('d', 606, 794, 0, 66),
  rect('e', 0, 188, 76, 142),
  rect('f', 202, 390, 76, 142),
  rect('g', 404, 592, 76, 142),
  rect('h', 606, 794, 76, 142),
];

function bookmarkData(ids) {
  return {
    version: 2,
    spaces: [{ id: 'space', name: 'Space', icon: 'work', view: 'inherit' }],
    folders: [],
    groups: [],
    bookmarks: ids.map((id, order) => ({
      id,
      spaceId: 'space',
      folderId: null,
      groupId: null,
      name: id,
      icon: 'auto',
      color: 'blue',
      internalUrl: `https://${id}.example`,
      externalUrl: `https://${id}.example`,
      order,
      createdAt: 0,
      updatedAt: 0,
    })),
    preferences: {
      globalView: 'grid',
      network: 'internal',
      spaceId: 'space',
      selectedFolders: { space: null },
      folderViews: {},
      ungroupedCollapsed: {},
    },
  };
}

function orderOf(data) {
  return [...data.bookmarks]
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    .map(bookmark => bookmark.id);
}

// Mirrors onSectionDrop's conversion from a visual after-edge to the next DOM
// item, then exercises the real model operation used for that insertion.
function applyDrop(data, items, sourceId, x, y) {
  const target = bookmarkDropTarget(items, x, y);
  if (!target) return data;
  const ids = items.map(item => item.id);
  const beforeId = target.edge === 'after' ? ids[ids.indexOf(target.id) + 1] : target.id;
  if (beforeId) return reorderBookmark(data, sourceId, beforeId);
  const bookmark = data.bookmarks.find(item => item.id === target.id);
  return moveBookmark(data, sourceId, bookmark.spaceId, bookmark.folderId, bookmark.groupId ?? null);
}

test('empty item geometry has no drop target', () => {
  assert.equal(bookmarkDropTarget([], 20, 30), null);
});

test('108px grid gaps snap to the adjoining item and nearest row', () => {
  // Each 108px card column has a 20px gap; the second row starts 12px below the first.
  assert.deepEqual(bookmarkDropTarget(grid108, 118, 60), { id: 'b', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(grid108, 246, 60), { id: 'c', edge: 'before' });

  // The vertical whitespace chooses the closer row; an exact tie keeps the earlier row.
  assert.deepEqual(bookmarkDropTarget(grid108, 20, 128), { id: 'a', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(grid108, 20, 129), { id: 'a', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(grid108, 20, 131), { id: 'd', edge: 'before' });
});

test('108px grid handles unused cells on an incomplete final row and outer boundaries', () => {
  assert.deepEqual(bookmarkDropTarget(grid108, 500, 180), { id: 'd', edge: 'after' });
  assert.deepEqual(bookmarkDropTarget(grid108, -100, -100), { id: 'a', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(grid108, 500, 300), { id: 'd', edge: 'after' });
});

test('four-column list geometry snaps in column and row gaps', () => {
  assert.deepEqual(bookmarkDropTarget(listFourColumns, 195, 30), { id: 'b', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(listFourColumns, 397, 30), { id: 'c', edge: 'before' });

  // The list rows are 10px apart; these points fall on opposite sides of the gap.
  assert.deepEqual(bookmarkDropTarget(listFourColumns, 650, 68), { id: 'd', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(listFourColumns, 650, 74), { id: 'h', edge: 'before' });
});

test('four-column list handles points beyond its first and last cells', () => {
  assert.deepEqual(bookmarkDropTarget(listFourColumns, -20, -50), { id: 'a', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(listFourColumns, 820, -50), { id: 'd', edge: 'after' });
  assert.deepEqual(bookmarkDropTarget(listFourColumns, -20, 200), { id: 'e', edge: 'before' });
  assert.deepEqual(bookmarkDropTarget(listFourColumns, 820, 200), { id: 'h', edge: 'after' });
});

test('dropping onto the source bookmark is a model no-op', () => {
  const data = bookmarkData(['a', 'b', 'c']);
  const before = applyDrop(data, grid108.slice(0, 3), 'b', 100, 60);
  assert.strictEqual(before, data);
  assert.deepEqual(orderOf(before), ['a', 'b', 'c']);
});

test('a whitespace target is translated into the expected bookmark order', () => {
  const data = bookmarkData(['a', 'b', 'c', 'd']);
  const afterB = applyDrop(data, grid108, 'a', 246, 60);
  assert.deepEqual(orderOf(afterB), ['b', 'a', 'c', 'd']);

  const afterLast = applyDrop(data, grid108, 'a', 500, 180);
  assert.deepEqual(orderOf(afterLast), ['b', 'c', 'd', 'a']);
});
