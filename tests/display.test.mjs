import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData, deleteFolder, deleteSpace, folderKey, getDisplayOverrides, migrateData, resolveDisplay, resolveGlobalDisplay, resolveSpaceDisplay, resolveView, updateDisplay } from '../.test-build/model.js';
import { initialSpaces } from '../.test-build/data.js';

const future = 4_000_000_000_000;
const globalScope = { kind: 'global' };
const spaceScope = { kind: 'space', spaceId: 's' };
const folderScope = { kind: 'folder', spaceId: 's', folderId: 'f' };
const groupScope = { kind: 'group', spaceId: 's', folderId: 'f', groupId: 'g' };

function fixture() {
  return migrateData({
    version: 2,
    spaces: [{ id: 's', name: 'Space', icon: 'work' }, { id: 'other', name: 'Other', icon: 'home' }],
    folders: [{ id: 'f', spaceId: 's', name: 'Folder' }, { id: 'other-f', spaceId: 'other', name: 'Other folder' }],
    groups: [
      { id: 'g', spaceId: 's', folderId: 'f', name: 'Group', order: 9, collapsed: false, view: 'inherit', createdAt: 20, updatedAt: future + 10 },
      { id: 'root-g', spaceId: 's', folderId: null, name: 'Root group', order: 2, collapsed: true, view: 'inherit', createdAt: 10, updatedAt: 30 },
      { id: 'other-g', spaceId: 'other', folderId: 'other-f', name: 'Other group', order: 6, collapsed: false, view: 'inherit', createdAt: 10, updatedAt: 30 },
    ],
    bookmarks: [
      { id: 'b', spaceId: 's', folderId: 'f', groupId: 'g', name: 'Bookmark', externalUrl: 'https://example.com', order: 7, createdAt: 12, updatedAt: 14 },
      { id: 'root-b', spaceId: 's', folderId: null, groupId: null, name: 'Root bookmark', externalUrl: 'https://example.org', order: 4, createdAt: 11, updatedAt: 13 },
    ],
    preferences: { globalView: 'grid', network: 'internal', spaceId: 's', selectedFolders: { s: 'f', other: null }, folderViews: {}, updatedAt: future },
  });
}

test('old data resolves to compatible defaults without adding overrides', () => {
  const data = createInitialData();
  assert.deepEqual(resolveGlobalDisplay(data), { view: 'grid', listColumns: 'auto', listDensity: 'compact', showUrl: false });
  assert.deepEqual(resolveDisplay(data, 'work', null), resolveGlobalDisplay(data));
  assert.equal(data.preferences.globalListColumns, undefined);
  assert.deepEqual(data.preferences.folderViews, {});
  assert.equal(data.version, 2);
  assert.deepEqual(data.spaces.map(item => item.id), initialSpaces.map(item => item.id));
});

test('each field inherits independently from group through folder, Space and global', () => {
  let data = fixture();
  data = updateDisplay(data, globalScope, { view: 'list', listColumns: 4, listDensity: 'standard', showUrl: true });
  data = updateDisplay(data, spaceScope, { view: 'grid', listColumns: 3 });
  data = updateDisplay(data, folderScope, { listDensity: 'compact', showUrl: false });
  data = updateDisplay(data, groupScope, { listColumns: 2 });
  assert.deepEqual(resolveGlobalDisplay(data), { view: 'list', listColumns: 4, listDensity: 'standard', showUrl: true });
  assert.deepEqual(resolveSpaceDisplay(data, 's'), { view: 'grid', listColumns: 3, listDensity: 'standard', showUrl: true });
  assert.deepEqual(resolveDisplay(data, 's', 'f'), { view: 'grid', listColumns: 3, listDensity: 'compact', showUrl: false });
  assert.deepEqual(resolveDisplay(data, 's', 'f', 'g'), { view: 'grid', listColumns: 2, listDensity: 'compact', showUrl: false });
  assert.equal(resolveView(data, 's', 'f', 'g'), 'grid');
  assert.deepEqual(resolveDisplay(data, 'other', 'other-f', 'g'), resolveGlobalDisplay(data), 'a group from another location must not apply');
});

test('missing fields follow subsequent parent edits and explicit equal values stay explicit', () => {
  let data = fixture();
  data = updateDisplay(data, folderScope, { listColumns: 'auto' });
  data = updateDisplay(data, globalScope, { listColumns: 4, listDensity: 'standard', showUrl: true });
  assert.deepEqual(resolveDisplay(data, 's', 'f', 'g'), { view: 'grid', listColumns: 'auto', listDensity: 'standard', showUrl: true });
  data = updateDisplay(data, folderScope, { listColumns: null });
  assert.equal(resolveDisplay(data, 's', 'f', 'g').listColumns, 4);
  data = updateDisplay(data, globalScope, { listColumns: 2 });
  assert.equal(resolveDisplay(data, 's', 'f', 'g').listColumns, 2);
});

test('clearing one override preserves the other fields and leaves a folder reset marker', () => {
  let data = fixture();
  data = updateDisplay(data, spaceScope, { view: 'list', showUrl: true });
  data = updateDisplay(data, folderScope, { view: 'grid', listColumns: 3, listDensity: 'standard', showUrl: false });
  data = updateDisplay(data, folderScope, { view: 'inherit' });
  let folder = data.preferences.folderViews[folderKey('s', 'f')];
  assert.deepEqual(getDisplayOverrides(folder), { listColumns: 3, listDensity: 'standard', showUrl: false });
  assert.equal(resolveDisplay(data, 's', 'f').view, 'list');
  data = updateDisplay(data, folderScope, { listColumns: null, listDensity: null, showUrl: null });
  folder = data.preferences.folderViews[folderKey('s', 'f')];
  assert.deepEqual(Object.keys(folder), ['updatedAt']);
  assert.ok(folder.updatedAt > future);
  assert.deepEqual(resolveDisplay(data, 's', 'f'), resolveSpaceDisplay(data, 's'));
  assert.deepEqual(migrateData(data).preferences.folderViews[folderKey('s', 'f')], folder);
});

test('Space and group reset only the requested field, retaining required group view', () => {
  let data = fixture();
  data = updateDisplay(data, globalScope, { view: 'list', listColumns: 4, showUrl: true });
  data = updateDisplay(data, spaceScope, { view: 'grid', showUrl: false });
  data = updateDisplay(data, spaceScope, { view: null });
  assert.equal(data.spaces[0].view, undefined);
  assert.equal(data.spaces[0].showUrl, false);
  assert.equal(resolveSpaceDisplay(data, 's').view, 'list');
  data = updateDisplay(data, groupScope, { view: 'grid', listColumns: 1, listDensity: 'standard' });
  data = updateDisplay(data, groupScope, { view: null, listColumns: null });
  assert.deepEqual(getDisplayOverrides(data.groups[0]), { view: 'inherit', listDensity: 'standard' });
  assert.deepEqual(resolveDisplay(data, 's', 'f', 'g'), { view: 'list', listColumns: 4, listDensity: 'standard', showUrl: false });
});

test('null global resets use the defaults while preserving unedited settings', () => {
  let data = fixture();
  data = updateDisplay(data, globalScope, { view: 'list', listColumns: 4, listDensity: 'standard', showUrl: true });
  data = updateDisplay(data, globalScope, { listColumns: null });
  assert.deepEqual(resolveGlobalDisplay(data), { view: 'list', listColumns: 'auto', listDensity: 'standard', showUrl: true });
  data = updateDisplay(data, globalScope, { view: 'inherit', listDensity: null, showUrl: null });
  assert.deepEqual(resolveGlobalDisplay(data), { view: 'grid', listColumns: 'auto', listDensity: 'compact', showUrl: false });
  assert.equal(data.preferences.displayUpdatedAt, data.preferences.updatedAt);
});

test('global edits write only the requested field and clearing removes optional fields', () => {
  let data = updateDisplay(fixture(), globalScope, { view: 'list' });
  assert.equal(Object.hasOwn(data.preferences, 'globalListColumns'), false);
  assert.equal(Object.hasOwn(data.preferences, 'globalListDensity'), false);
  assert.equal(Object.hasOwn(data.preferences, 'globalShowUrl'), false);
  data = updateDisplay(data, globalScope, { listDensity: 'standard' });
  assert.equal(data.preferences.globalListDensity, 'standard');
  assert.equal(Object.hasOwn(data.preferences, 'globalListColumns'), false);
  assert.equal(Object.hasOwn(data.preferences, 'globalShowUrl'), false);
  data = updateDisplay(data, globalScope, { listDensity: null });
  assert.equal(Object.hasOwn(data.preferences, 'globalListDensity'), false);
  assert.equal(resolveGlobalDisplay(data).listDensity, 'compact');
  assert.equal(data.preferences.globalView, 'list');
});

test('legacy folder mode strings survive migration and normalize on the first real edit', () => {
  const raw = fixture();
  raw.preferences.folderViews = { 's:f': 'list', 's:uncategorized': 'inherit', 'other:other-f': 'grid' };
  const data = migrateData(raw);
  assert.deepEqual(data.preferences.folderViews, raw.preferences.folderViews);
  assert.equal(updateDisplay(data, folderScope, { view: 'list' }), data);
  const next = updateDisplay(data, folderScope, { listColumns: 2 });
  assert.deepEqual(getDisplayOverrides(next.preferences.folderViews['s:f']), { view: 'list', listColumns: 2 });
  assert.ok(next.preferences.folderViews['s:f'].updatedAt > future);
  assert.equal(next.preferences.folderViews['other:other-f'], 'grid');
  assert.equal(resolveView(next, 's', 'f'), 'list');
});

test('sanitizer returns only valid setting fields and never metadata', () => {
  assert.deepEqual(getDisplayOverrides('inherit'), { view: 'inherit' });
  assert.deepEqual(getDisplayOverrides({ view: 'list', listColumns: 4, listDensity: 'standard', showUrl: false, updatedAt: 123, displayUpdatedAt: 456, extra: 'ignored' }), { view: 'list', listColumns: 4, listDensity: 'standard', showUrl: false });
  assert.deepEqual(getDisplayOverrides({ view: 'table', listColumns: 5, listDensity: 'dense', showUrl: 1 }), {});
  assert.deepEqual(getDisplayOverrides(null), {});
  assert.deepEqual(getDisplayOverrides(['list']), {});
});

test('migration sanitizes display fields independently and preserves valid metadata', () => {
  const raw = fixture();
  Object.assign(raw.spaces[0], { view: 'list', listColumns: 3, listDensity: 'invalid', showUrl: false, displayUpdatedAt: 123 });
  Object.assign(raw.groups[0], { view: 'table', listColumns: 'auto', listDensity: 'standard', showUrl: true });
  Object.assign(raw.preferences, { globalListColumns: 9, globalListDensity: 'standard', globalShowUrl: false, displayUpdatedAt: 234, folderViews: {
    's:f': { view: 'list', listColumns: 0, listDensity: 'compact', showUrl: true, updatedAt: 345, unexpected: 'discard' },
    's:uncategorized': { updatedAt: 456 },
    'other:other-f': { view: 'table', listColumns: '4', listDensity: 'dense', showUrl: 'yes', updatedAt: NaN },
  } });
  const data = migrateData(raw);
  assert.deepEqual(getDisplayOverrides(data.spaces[0]), { view: 'list', listColumns: 3, showUrl: false });
  assert.equal(data.spaces[0].displayUpdatedAt, 123);
  assert.deepEqual(getDisplayOverrides(data.groups[0]), { view: 'inherit', listColumns: 'auto', listDensity: 'standard', showUrl: true });
  assert.equal(data.preferences.globalListColumns, undefined);
  assert.equal(data.preferences.globalListDensity, 'standard');
  assert.equal(data.preferences.globalShowUrl, false);
  assert.equal(data.preferences.displayUpdatedAt, 234);
  assert.deepEqual(data.preferences.folderViews, { 's:f': { view: 'list', listDensity: 'compact', showUrl: true, updatedAt: 345 }, 's:uncategorized': { updatedAt: 456 } });
  assert.deepEqual(data.spaces.map(item => item.id), raw.spaces.map(item => item.id));
  assert.deepEqual(data.groups.map(item => [item.id, item.order]), raw.groups.map(item => [item.id, item.order]));
  assert.deepEqual(data.bookmarks, raw.bookmarks);
});

test('semantic no-ops return the original data and do not stamp configuration', () => {
  const data = fixture();
  for (const scope of [globalScope, spaceScope, folderScope, groupScope]) {
    assert.equal(updateDisplay(data, scope, {}), data);
    assert.equal(updateDisplay(data, scope, { view: 'inherit' }), data);
    assert.equal(updateDisplay(data, scope, { listColumns: null, listDensity: null, showUrl: null }), data);
  }
  const set = updateDisplay(data, folderScope, { showUrl: false });
  assert.notEqual(set, data, 'an explicit override equal to the parent still freezes that field');
  assert.equal(updateDisplay(set, folderScope, { showUrl: false }), set);
  const reset = updateDisplay(set, folderScope, { showUrl: null });
  assert.equal(updateDisplay(reset, folderScope, { showUrl: null }), reset);
});

test('each real edit is immutable, monotonic, and leaves IDs, order and unrelated arrays untouched', () => {
  const original = fixture();
  let data = updateDisplay(original, groupScope, { listColumns: 2 });
  assert.equal(data.groups[0].updatedAt, data.preferences.updatedAt);
  assert.ok(data.groups[0].updatedAt > original.groups[0].updatedAt);
  assert.equal(data.groups[1], original.groups[1]);
  assert.equal(data.spaces, original.spaces);
  assert.equal(data.folders, original.folders);
  assert.equal(data.bookmarks, original.bookmarks);
  assert.equal(data.preferences.selectedFolders, original.preferences.selectedFolders);
  assert.deepEqual(original.groups[0], fixture().groups[0]);
  for (const scope of [spaceScope, folderScope, globalScope]) {
    const previous = data;
    data = updateDisplay(data, scope, { showUrl: true });
    assert.ok(data.preferences.updatedAt > previous.preferences.updatedAt);
    assert.equal(data.folders, original.folders);
    assert.equal(data.bookmarks, original.bookmarks);
    assert.deepEqual(data.groups.map(item => [item.id, item.order]), original.groups.map(item => [item.id, item.order]));
    assert.deepEqual(data.spaces.map(item => item.id), original.spaces.map(item => item.id));
  }
  assert.equal(data.spaces[0].displayUpdatedAt, data.preferences.folderViews['s:f'].updatedAt - 1);
  assert.equal(data.preferences.displayUpdatedAt, data.preferences.updatedAt);
});

test('invalid references and invalid setting values are rejected without mutation', () => {
  const data = fixture();
  const snapshot = JSON.stringify(data);
  for (const scope of [
    { kind: 'space', spaceId: 'missing' },
    { kind: 'folder', spaceId: 's', folderId: 'other-f' },
    { kind: 'folder', spaceId: 'missing', folderId: null },
    { kind: 'group', spaceId: 's', folderId: 'f', groupId: 'root-g' },
    { kind: 'group', spaceId: 's', folderId: 'f', groupId: 'missing' },
  ]) assert.throws(() => updateDisplay(data, scope, {}));
  for (const patch of [{ view: 'table' }, { listColumns: 0 }, { listColumns: 5 }, { listColumns: '4' }, { listDensity: 'dense' }, { showUrl: 1 }]) {
    assert.throws(() => updateDisplay(data, folderScope, patch));
  }
  assert.equal(JSON.stringify(data), snapshot);
});

test('uncategorized folders participate in inheritance and deletion removes both value forms', () => {
  let data = fixture();
  data = updateDisplay(data, { kind: 'folder', spaceId: 's', folderId: null }, { listColumns: 2 });
  assert.equal(resolveDisplay(data, 's', null, 'root-g').listColumns, 2);
  data.preferences.folderViews['s:f'] = 'list';
  data.preferences.folderViews['other:other-f'] = { listDensity: 'standard', updatedAt: 123 };
  const withoutFolder = deleteFolder(data, 'f');
  assert.equal(withoutFolder.preferences.folderViews['s:f'], undefined);
  assert.equal(withoutFolder.preferences.folderViews['s:uncategorized'].listColumns, 2);
  const withoutSpace = deleteSpace(data, 's');
  assert.deepEqual(withoutSpace.preferences.folderViews, { 'other:other-f': { listDensity: 'standard', updatedAt: 123 } });
});
