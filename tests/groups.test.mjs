import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addGroup,
  createInitialData,
  deleteGroup,
  duplicateBookmark,
  migrateData,
  moveBookmark,
  removeBookmark,
  reorderBookmark,
  reorderGroup,
  resolveView,
  saveBookmark,
  updateGroup,
} from '../.test-build/model.js';
import { resolveUrl } from '../.test-build/data.js';

const blankData = () => {
  const data = structuredClone(createInitialData());
  data.groups = [];
  data.bookmarks = [];
  return data;
};

const groupInput = (id, folderId = null, spaceId = 'work') => ({
  id,
  spaceId,
  folderId,
  name: id,
});

const bookmarkInput = (id, overrides = {}) => ({
  id,
  spaceId: 'work',
  folderId: null,
  groupId: null,
  name: id,
  icon: id.slice(0, 2).toUpperCase(),
  color: 'blue',
  internalUrl: 'http://example.local',
  ...overrides,
});

const byId = (items, id) => items.find((item) => item.id === id);

function orderedIds(items, ids) {
  return items
    .filter((item) => ids.includes(item.id))
    .sort((a, b) => a.order - b.order)
    .map((item) => item.id);
}

test('createInitialData returns the current versioned model with the stable seed IDs', () => {
  const data = createInitialData();

  assert.equal(data.version, 2);
  assert.ok(data.spaces.some((space) => space.id === 'work'));
  assert.ok(data.spaces.some((space) => space.id === 'life'));
  assert.ok(data.folders.some((folder) => folder.id === 'dev' && folder.spaceId === 'work'));
  assert.ok(['grid', 'list'].includes(data.preferences.globalView));
  assert.ok(['internal', 'external'].includes(data.preferences.network));
  assert.equal(typeof data.preferences.spaceId, 'string');
  assert.equal(typeof data.preferences.selectedFolders, 'object');
  assert.equal(typeof data.preferences.folderViews, 'object');
});

test('groups can be created in uncategorized and folder locations, including empty groups', () => {
  let data = blankData();
  data = addGroup(data, groupInput('group-uncategorized'));
  data = addGroup(data, groupInput('group-dev', 'dev'));

  const uncategorized = byId(data.groups, 'group-uncategorized');
  const folderGroup = byId(data.groups, 'group-dev');
  assert.equal(uncategorized.spaceId, 'work');
  assert.equal(uncategorized.folderId, null);
  assert.equal(folderGroup.spaceId, 'work');
  assert.equal(folderGroup.folderId, 'dev');
  assert.equal(typeof uncategorized.collapsed, 'boolean');
  assert.equal(typeof uncategorized.order, 'number');
  assert.ok(['inherit', 'grid', 'list'].includes(uncategorized.view));
  assert.equal(data.bookmarks.length, 0);
  assert.throws(() => addGroup(data, groupInput('bad-folder', 'missing-folder')));
});

test('group order is scoped to the same Space and folder', () => {
  let data = blankData();
  const scoped = ['work-a', 'work-b', 'work-c'];
  const folderScoped = ['work-dev-a', 'work-dev-b'];
  for (const id of scoped) data = addGroup(data, groupInput(id));
  for (const id of folderScoped) data = addGroup(data, groupInput(id, 'dev'));
  data = addGroup(data, groupInput('life-a', null, 'life'));
  const folderOrderBefore = orderedIds(data.groups, folderScoped);

  data = reorderGroup(data, 'work-c', 'work-a');

  assert.deepEqual(orderedIds(data.groups, scoped), ['work-c', 'work-a', 'work-b']);
  assert.deepEqual(orderedIds(data.groups, folderScoped), folderOrderBefore);
  assert.equal(byId(data.groups, 'life-a').spaceId, 'life');
  assert.throws(() => reorderGroup(data, 'work-c', 'work-dev-a'));
  assert.throws(() => reorderGroup(data, 'work-c', 'life-a'));
});

test('groups can be updated and deleting one keeps its bookmarks uncategorized', () => {
  let data = addGroup(blankData(), groupInput('group-dev', 'dev'));
  data = saveBookmark(data, bookmarkInput('bookmark-in-group', {
    folderId: 'dev',
    groupId: 'group-dev',
  }));
  data = saveBookmark(data, bookmarkInput('bookmark-outside', { folderId: 'dev' }));

  data = updateGroup(data, 'group-dev', { name: 'Tools', collapsed: true, view: 'list' });
  const changed = byId(data.groups, 'group-dev');
  assert.equal(changed.name, 'Tools');
  assert.equal(changed.collapsed, true);
  assert.equal(changed.view, 'list');

  data = deleteGroup(data, 'group-dev');
  assert.equal(byId(data.groups, 'group-dev'), undefined);
  assert.equal(byId(data.bookmarks, 'bookmark-in-group').groupId, null);
  assert.equal(byId(data.bookmarks, 'bookmark-outside').groupId, null);
  assert.equal(data.bookmarks.length, 2);
});

test('folder and group view inheritance resolve independently through the correct folder key', () => {
  let data = blankData();
  data.preferences.globalView = 'list';
  data.spaces = data.spaces.map((space) => space.id === 'work' ? { ...space, view: 'grid' } : space);
  data.preferences.folderViews['work:dev'] = 'list';
  data.preferences.folderViews['work:uncategorized'] = 'inherit';
  data = addGroup(data, groupInput('group-dev', 'dev'));

  assert.equal(resolveView(data, 'work', 'dev'), 'list');
  assert.equal(resolveView(data, 'work', null), 'grid');
  assert.equal(resolveView(data, 'life', null), 'list');
  assert.equal(resolveView(data, 'work', 'dev', 'group-dev'), 'list');

  data = updateGroup(data, 'group-dev', { view: 'grid' });
  assert.equal(resolveView(data, 'work', 'dev', 'group-dev'), 'grid');
});

test('moving a bookmark to another folder or Space clears the supplied group association', () => {
  let data = blankData();
  data = addGroup(data, groupInput('work-dev-group', 'dev'));
  data = addGroup(data, groupInput('work-uncategorized-group'));
  data = addGroup(data, groupInput('life-group', null, 'life'));
  data = saveBookmark(data, bookmarkInput('move-folder', {
    folderId: 'dev',
    groupId: 'work-dev-group',
  }));
  data = saveBookmark(data, bookmarkInput('move-space', {
    folderId: 'dev',
    groupId: 'work-dev-group',
  }));

  data = moveBookmark(data, 'move-folder', 'work', null, 'work-uncategorized-group');
  data = moveBookmark(data, 'move-space', 'life', null, 'life-group');

  assert.deepEqual(
    (({ spaceId, folderId, groupId }) => ({ spaceId, folderId, groupId }))(byId(data.bookmarks, 'move-folder')),
    { spaceId: 'work', folderId: null, groupId: null },
  );
  assert.deepEqual(
    (({ spaceId, folderId, groupId }) => ({ spaceId, folderId, groupId }))(byId(data.bookmarks, 'move-space')),
    { spaceId: 'life', folderId: null, groupId: null },
  );
});

test('same-folder moves validate group location and preserve a valid group association', () => {
  let data = blankData();
  data = addGroup(data, groupInput('dev-a', 'dev'));
  data = addGroup(data, groupInput('dev-b', 'dev'));
  data = addGroup(data, groupInput('life-group', null, 'life'));
  data = saveBookmark(data, bookmarkInput('bookmark', { folderId: 'dev', groupId: 'dev-a' }));

  data = moveBookmark(data, 'bookmark', 'work', 'dev', 'dev-b');
  assert.equal(byId(data.bookmarks, 'bookmark').groupId, 'dev-b');
  assert.throws(() => moveBookmark(data, 'bookmark', 'work', 'dev', 'life-group'));
});

test('reordering bookmarks adopts the target group and is restricted to the same folder', () => {
  let data = blankData();
  data = addGroup(data, groupInput('dev-a', 'dev'));
  data = addGroup(data, groupInput('dev-b', 'dev'));
  for (const [id, groupId] of [['target', 'dev-b'], ['source', 'dev-a'], ['last', 'dev-a']]) {
    data = saveBookmark(data, bookmarkInput(id, { folderId: 'dev', groupId }));
  }

  data = reorderBookmark(data, 'source', 'target');
  assert.deepEqual(orderedIds(data.bookmarks, ['source', 'target', 'last']).slice(0, 2), ['source', 'target']);
  assert.equal(byId(data.bookmarks, 'source').groupId, 'dev-b');
  assert.throws(() => reorderBookmark(data, 'source', 'github'));
});

test('saveBookmark validates URLs and Space, folder, and group references', () => {
  const data = blankData();
  const good = saveBookmark(data, bookmarkInput('valid', { externalUrl: 'https://example.com' }));
  assert.equal(byId(good.bookmarks, 'valid').externalUrl, 'https://example.com');

  assert.throws(() => saveBookmark(data, bookmarkInput('ftp', { internalUrl: 'ftp://example.com' })));
  assert.throws(() => saveBookmark(data, bookmarkInput('script', { internalUrl: 'javascript:alert(1)' })));
  assert.throws(() => saveBookmark(data, bookmarkInput('no-url', { internalUrl: undefined })));
  assert.throws(() => saveBookmark(data, bookmarkInput('bad-folder', { folderId: 'life-folder' })));

  const withGroup = addGroup(data, groupInput('dev-group', 'dev'));
  assert.throws(() => saveBookmark(withGroup, bookmarkInput('bad-group', {
    groupId: 'dev-group',
  })));
});

test('removeBookmark deletes the requested bookmark', () => {
  let data = blankData();
  data = saveBookmark(data, bookmarkInput('remove-me'));
  data = saveBookmark(data, bookmarkInput('keep-me'));
  data = removeBookmark(data, 'remove-me');

  assert.equal(byId(data.bookmarks, 'remove-me'), undefined);
  assert.ok(byId(data.bookmarks, 'keep-me'));
});

test('duplicateBookmark creates a separate bookmark ID while preserving the source', () => {
  let data = blankData();
  data = addGroup(data, groupInput('dev-group', 'dev'));
  data = saveBookmark(data, bookmarkInput('source', {
    folderId: 'dev',
    groupId: 'dev-group',
    internalUrl: 'http://inside.example',
    externalUrl: 'https://outside.example',
  }));
  const original = structuredClone(byId(data.bookmarks, 'source'));

  data = duplicateBookmark(data, 'source', 'copy');

  assert.deepEqual(byId(data.bookmarks, 'source'), original);
  const copy = byId(data.bookmarks, 'copy');
  assert.ok(copy);
  assert.equal(copy.id, 'copy');
  assert.equal(copy.spaceId, original.spaceId);
  assert.equal(copy.folderId, original.folderId);
  assert.equal(copy.groupId, original.groupId);
  assert.equal(copy.internalUrl, original.internalUrl);
  assert.equal(copy.externalUrl, original.externalUrl);
});

test('duplicateBookmark rejects a reused bookmark ID instead of rewriting the source', () => {
  let data = blankData();
  data = saveBookmark(data, bookmarkInput('source'));
  const source = structuredClone(byId(data.bookmarks, 'source'));

  assert.throws(() => duplicateBookmark(data, 'source', 'source'));
  assert.deepEqual(byId(data.bookmarks, 'source'), source);
});

test('duplicateBookmark rejects IDs already used by another resource type', () => {
  let data = blankData();
  data = saveBookmark(data, bookmarkInput('source'));
  assert.throws(() => duplicateBookmark(data, 'source', 'work'));
});

test('reordering and moving preserve only the documented scope and group rules', () => {
  let data = blankData();
  data = addGroup(data, groupInput('work-dev-group', 'dev'));
  data = saveBookmark(data, bookmarkInput('a', { folderId: 'dev', groupId: 'work-dev-group' }));
  data = saveBookmark(data, bookmarkInput('b', { folderId: 'dev', groupId: null }));
  data = saveBookmark(data, bookmarkInput('other-folder', { folderId: 'server' }));
  data = saveBookmark(data, bookmarkInput('life-bookmark', { spaceId: 'life', folderId: null }));

  assert.throws(() => reorderBookmark(data, 'a', 'life-bookmark'));
  assert.throws(() => reorderBookmark(data, 'a', 'other-folder'));
  assert.throws(() => moveBookmark(data, 'a', 'work', 'missing-folder', null));
});

test('legacy root arrays migrate deterministically, preserve stable IDs, and map generic URLs', () => {
  const legacy = {
    spaces: [
      { id: 'work', name: 'Work', icon: 'work' },
      { id: 'life', name: 'Life', icon: 'home' },
    ],
    folders: [{ id: 'dev', spaceId: 'work', name: 'Development' }],
    bookmarks: [
      {
        id: 'legacy-dual', spaceId: 'work', folderId: 'dev', groupId: 'old-group',
        name: 'Dual', icon: 'D', color: 'blue',
        url: 'https://example.com', internalUrl: 'http://example.local',
      },
      {
        id: 'legacy-single', spaceId: 'life', folderId: null, groupId: 'old-group',
        name: 'Single', icon: 'S', color: 'green', url: 'https://single.example',
      },
      {
        id: 'legacy-reverse', spaceId: 'life', folderId: null,
        name: 'Reverse', icon: 'R', color: 'ink',
        url: 'https://generic.example', externalUrl: 'https://dedicated.example',
      },
    ],
    preferences: {
      globalView: 'list',
      network: 'external',
      spaceId: 'life',
      selectedFolders: { work: 'dev', life: null },
      folderViews: { 'work:dev': 'grid' },
    },
  };

  const first = migrateData(structuredClone(legacy));
  const second = migrateData(structuredClone(legacy));

  assert.equal(first.version, 2);
  assert.deepEqual(first.spaces.map((space) => space.id), ['work', 'life']);
  assert.deepEqual(first.folders.map((folder) => folder.id), ['dev']);
  assert.deepEqual(first.bookmarks.map((bookmark) => bookmark.id), ['legacy-dual', 'legacy-single', 'legacy-reverse']);
  assert.deepEqual(first.groups.map((group) => group.id), second.groups.map((group) => group.id));
  assert.deepEqual(first.bookmarks.map((bookmark) => bookmark.id), second.bookmarks.map((bookmark) => bookmark.id));

  const dual = byId(first.bookmarks, 'legacy-dual');
  const single = byId(first.bookmarks, 'legacy-single');
  const reverse = byId(first.bookmarks, 'legacy-reverse');
  assert.equal(dual.internalUrl, 'http://example.local');
  assert.equal(dual.externalUrl, 'https://example.com');
  assert.equal(single.internalUrl, 'https://single.example');
  assert.equal(single.externalUrl, 'https://single.example');
  assert.equal(reverse.internalUrl, 'https://generic.example');
  assert.equal(reverse.externalUrl, 'https://dedicated.example');
  assert.equal(dual.groupId, null);
  assert.equal(single.groupId, null);
  assert.equal('url' in dual, false);
  assert.equal(first.preferences.globalView, 'list');
  assert.equal(first.preferences.network, 'external');
  assert.equal(first.preferences.spaceId, 'life');
  assert.deepEqual(first.preferences.selectedFolders, { work: 'dev', life: null });
  assert.equal(first.preferences.folderViews['work:dev'], 'grid');
});

test('migrateData repairs invalid v2 group references and rejects malformed or future data', () => {
  const input = blankData();
  input.bookmarks = [bookmarkInput('orphan', { groupId: 'missing-group' })];
  const migrated = migrateData(input);
  assert.equal(byId(migrated.bookmarks, 'orphan').groupId, null);

  assert.throws(() => migrateData(null));
  assert.throws(() => migrateData({ version: 2, spaces: 'not-an-array' }));
  assert.throws(() => migrateData({ ...blankData(), version: 99 }));
});

test('migrateData rejects a malformed v2 group collection', () => {
  assert.throws(() => migrateData({ ...blankData(), groups: 'not-an-array' }));
});

test('migrateData rejects a nonnumeric version', () => {
  assert.throws(() => migrateData({ ...blankData(), version: '2' }));
});

test('resolveUrl prefers the requested network and falls back to the only available dedicated URL', () => {
  const both = { internalUrl: 'http://inside.example', externalUrl: 'https://outside.example' };
  const internalOnly = { internalUrl: 'http://inside.example' };
  const externalOnly = { externalUrl: 'https://outside.example' };

  assert.equal(resolveUrl(both, 'internal'), 'http://inside.example');
  assert.equal(resolveUrl(both, 'external'), 'https://outside.example');
  assert.equal(resolveUrl(internalOnly, 'internal'), 'http://inside.example');
  assert.equal(resolveUrl(internalOnly, 'external'), 'http://inside.example');
  assert.equal(resolveUrl(externalOnly, 'internal'), 'https://outside.example');
  assert.equal(resolveUrl(externalOnly, 'external'), 'https://outside.example');
  assert.equal(resolveUrl({}, 'internal'), undefined);
  assert.equal(resolveUrl({}, 'external'), undefined);
});
