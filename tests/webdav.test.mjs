import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveWebDavUrls,
  encodeBasicAuth,
  extractSyncPayload,
  mergeRemoteIntoLocal,
  mergeTombstones,
  smartMerge,
  WebDavPreconditionError,
} from '../.test-build/webdav.js';
import { createInitialData, removeBookmark, deleteFolder } from '../.test-build/model.js';

test('resolveWebDavUrls formats paths, supports HTTP/HTTPS, and defaults to /SpaceNav/', () => {
  const httpsConfig = {
    serverUrl: 'https://dav.jianguoyun.com/dav/',
    remoteDir: '/SpaceNav/',
    username: 'user',
    password: 'pwd',
    autoSync: true,
  };
  const httpsUrls = resolveWebDavUrls(httpsConfig);
  assert.equal(httpsUrls.targetFileUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/spacenav-data.json');
  assert.equal(httpsUrls.targetDirUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/');
  assert.equal(httpsUrls.originPattern, 'https://dav.jianguoyun.com/*');

  // HTTP URL support
  const httpConfig = {
    serverUrl: 'http://192.168.1.100:5005',
    remoteDir: 'CustomDir',
    username: 'admin',
    password: 'pwd',
    autoSync: false,
  };
  const httpUrls = resolveWebDavUrls(httpConfig);
  assert.equal(httpUrls.targetFileUrl, 'http://192.168.1.100:5005/CustomDir/spacenav-data.json');
  assert.equal(httpUrls.originPattern, 'http://192.168.1.100:5005/*');

  // Unified single URL with directory
  const unifiedConfig = {
    serverUrl: 'https://dav.jianguoyun.com/dav/SpaceNav/',
    username: 'user',
    password: 'pwd',
    autoSync: true,
  };
  const unifiedUrls = resolveWebDavUrls(unifiedConfig);
  assert.equal(unifiedUrls.targetFileUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/spacenav-data.json');
  assert.equal(unifiedUrls.targetDirUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/');
  assert.equal(unifiedUrls.originPattern, 'https://dav.jianguoyun.com/*');

  // Unified single URL without trailing slash
  const unifiedNoSlash = {
    serverUrl: 'https://dav.jianguoyun.com/dav/SpaceNav',
    username: 'user',
    password: 'pwd',
    autoSync: true,
  };
  const noSlashUrls = resolveWebDavUrls(unifiedNoSlash);
  assert.equal(noSlashUrls.targetFileUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/spacenav-data.json');
  assert.equal(noSlashUrls.targetDirUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/');

  // Unified single URL directly pointing to JSON file
  const jsonUrlConfig = {
    serverUrl: 'https://dav.jianguoyun.com/dav/SpaceNav/spacenav-data.json',
    username: 'user',
    password: 'pwd',
    autoSync: true,
  };
  const jsonUrls = resolveWebDavUrls(jsonUrlConfig);
  assert.equal(jsonUrls.targetFileUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/spacenav-data.json');
  assert.equal(jsonUrls.targetDirUrl, 'https://dav.jianguoyun.com/dav/SpaceNav/');

  // Default directory when empty or root domain
  const emptyDirConfig = {
    serverUrl: 'https://nas.example.com',
    remoteDir: '',
    username: 'u',
    password: 'p',
    autoSync: true,
  };
  assert.equal(resolveWebDavUrls(emptyDirConfig).targetFileUrl, 'https://nas.example.com/SpaceNav/spacenav-data.json');
  assert.throws(() => resolveWebDavUrls({ serverUrl: '', username: '', password: '', autoSync: false }), /不能为空/);
});

test('encodeBasicAuth encodes ASCII and UTF-8 credentials safely', () => {
  assert.equal(encodeBasicAuth('user', 'pass'), btoa('user:pass'));
  const encoded = encodeBasicAuth('admin', '密码123!@#');
  assert.ok(typeof encoded === 'string' && encoded.length > 0);
});

test('extractSyncPayload includes network mode and excludes machine-local preferences', () => {
  const data = createInitialData();
  data.preferences.network = 'external';
  data.preferences.spaceId = 'life';
  data.preferences.selectedFolders = { work: 'dev' };

  const payload = extractSyncPayload(data, 1234567890);
  assert.equal(payload.version, 2);
  assert.equal(payload.updatedAt, 1234567890);
  assert.deepEqual(payload.spaces, data.spaces);
  assert.deepEqual(payload.bookmarks, data.bookmarks);
  assert.equal(payload.preferences.network, 'external'); // Synced across devices
  assert.equal(payload.preferences.theme, 'ocean-glass'); // Synced across devices
  assert.equal('spaceId' in payload.preferences, false); // Machine-local
  assert.equal('selectedFolders' in payload.preferences, false); // Machine-local
});

test('mergeRemoteIntoLocal updates content while preserving local space/folder location', () => {
  const local = createInitialData();
  local.preferences.network = 'internal';
  local.preferences.spaceId = 'life';
  local.preferences.selectedFolders = { life: 'reading' };

  const remote = {
    version: 2,
    updatedAt: 9999999999,
    spaces: [
      { id: 'life', name: '生活空间', icon: 'home' },
      { id: 'work', name: '工作空间', icon: 'work' },
    ],
    folders: [
      { id: 'reading', spaceId: 'life', name: '读书笔记' },
    ],
    groups: [],
    bookmarks: [
      { id: 'b1', spaceId: 'life', folderId: 'reading', name: '测试书签', icon: 'auto', color: 'blue', externalUrl: 'https://example.com' },
    ],
    preferences: {
      globalView: 'list',
      network: 'external',
      folderViews: { 'life:reading': 'grid' },
      ungroupedCollapsed: {},
    },
  };

  const merged = mergeRemoteIntoLocal(local, remote);
  assert.equal(merged.spaces[0].name, '生活空间');
  assert.equal(merged.bookmarks.length, 1);
  assert.equal(merged.bookmarks[0].name, '测试书签');
  assert.equal(merged.preferences.network, 'external'); // Remote network preference synced
  assert.equal(merged.preferences.spaceId, 'life'); // Preserved current space
  assert.equal(merged.preferences.selectedFolders.life, 'reading'); // Preserved current folder
  assert.equal(merged.preferences.globalView, 'list'); // Remote shared view adopted
});

test('smartMerge preserves distinct bookmarks added on two different devices', () => {
  const base = createInitialData();

  // Device A adds Bookmark A
  const local = {
    ...base,
    bookmarks: [
      ...base.bookmarks,
      { id: 'bm-device-a', spaceId: 'work', folderId: null, name: '设备A书签', icon: 'A', color: 'blue', externalUrl: 'https://a.example.com', updatedAt: 100 },
    ],
  };

  // Device B adds Bookmark B
  const remote = {
    version: 2,
    updatedAt: 200,
    spaces: base.spaces,
    folders: base.folders,
    groups: base.groups,
    bookmarks: [
      ...base.bookmarks,
      { id: 'bm-device-b', spaceId: 'work', folderId: null, name: '设备B书签', icon: 'B', color: 'green', externalUrl: 'https://b.example.com', updatedAt: 200 },
    ],
    preferences: {
      globalView: 'grid',
      network: 'external',
      folderViews: {},
    },
  };

  const merged = smartMerge(local, remote);
  assert.ok(merged.bookmarks.some(b => b.id === 'bm-device-a'), 'Device A bookmark must be preserved');
  assert.ok(merged.bookmarks.some(b => b.id === 'bm-device-b'), 'Device B bookmark must be preserved');
});

test('smartMerge resolves concurrent edit on the same bookmark using latest updatedAt', () => {
  const base = createInitialData();
  const targetId = 'github';

  const local = {
    ...base,
    bookmarks: base.bookmarks.map(b => b.id === targetId ? { ...b, name: 'GitHub (本地旧修改)', updatedAt: 500 } : b),
  };

  const remote = {
    version: 2,
    updatedAt: 1000,
    spaces: base.spaces,
    folders: base.folders,
    groups: base.groups,
    bookmarks: base.bookmarks.map(b => b.id === targetId ? { ...b, name: 'GitHub (云端最新修改)', updatedAt: 1000 } : b),
    preferences: {
      globalView: 'grid',
      network: 'external',
      folderViews: {},
    },
  };

  const merged = smartMerge(local, remote);
  const github = merged.bookmarks.find(b => b.id === targetId);
  assert.equal(github.name, 'GitHub (云端最新修改)');
});

test('smartMerge respects tombstones so deleted bookmarks do not resurrect across devices', () => {
  let deviceA = createInitialData();
  const bookmarkToDelete = 'gitlab';

  // Device A deletes gitlab bookmark
  deviceA = removeBookmark(deviceA, bookmarkToDelete);
  assert.equal(deviceA.bookmarks.some(b => b.id === bookmarkToDelete), false);
  assert.ok(deviceA.tombstones?.some(t => t.id === bookmarkToDelete));

  // Device B still has gitlab bookmark
  const deviceBPayload = extractSyncPayload(createInitialData(), 100);

  // Sync Device A with Device B remote data
  const merged = smartMerge(deviceA, deviceBPayload);
  assert.equal(
    merged.bookmarks.some(b => b.id === bookmarkToDelete),
    false,
    'Deleted bookmark must NOT resurrect after sync',
  );
  assert.ok(merged.tombstones?.some(t => t.id === bookmarkToDelete));
});

test('mergeTombstones unifies deletion markers and keeps newest deletedAt', () => {
  const now = Date.now();
  const local = [
    { id: 'b1', type: 'bookmark', deletedAt: now - 5000 },
    { id: 'b2', type: 'bookmark', deletedAt: now - 3000 },
  ];
  const remote = [
    { id: 'b2', type: 'bookmark', deletedAt: now - 1000 },
    { id: 'b3', type: 'bookmark', deletedAt: now - 4000 },
  ];
  const unified = mergeTombstones(local, remote);
  assert.equal(unified.length, 3);
  const b2 = unified.find(t => t.id === 'b2');
  assert.equal(b2.deletedAt, now - 1000);
});

test('WebDavPreconditionError is an instance of Error with correct name', () => {
  const err = new WebDavPreconditionError('Conflict');
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'WebDavPreconditionError');
  assert.equal(err.message, 'Conflict');
});
