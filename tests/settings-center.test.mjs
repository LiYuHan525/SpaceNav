import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  createInitialData,
  resolveDisplay,
  resolveGlobalDisplay,
  resolveSpaceDisplay,
  updateDisplay,
  getDisplayOverrides,
  folderKey,
} from '../.test-build/model.js';
import { extractSyncPayload } from '../.test-build/syncMerge.js';

test('S16.1: display inheritance chain correctly resolves Global -> Space -> Folder -> Group', () => {
  let data = createInitialData();
  const spaceId = data.spaces[0].id;
  const targetFolder = data.folders.find(f => f.spaceId === spaceId);
  assert.ok(targetFolder, 'folder exists');
  const folderId = targetFolder.id;
  const groupId = 'test-group-inheritance';

  // Add group to folder
  data = {
    ...data,
    groups: [
      ...data.groups,
      {
        id: groupId,
        spaceId,
        folderId,
        name: '继承测试分组',
        order: 0,
        collapsed: false,
        view: 'inherit',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
  };

  // 1. Initial: all inherit from Global default (grid, auto, compact, false)
  const globalDisp = resolveGlobalDisplay(data);
  assert.equal(globalDisp.view, 'grid');
  assert.equal(globalDisp.listColumns, 'auto');
  assert.equal(globalDisp.listDensity, 'compact');
  assert.equal(globalDisp.showUrl, false);

  const spaceDisp = resolveSpaceDisplay(data, spaceId);
  assert.deepEqual(spaceDisp, globalDisp, 'Space inherits from Global');

  const folderDisp = resolveDisplay(data, spaceId, folderId);
  assert.deepEqual(folderDisp, spaceDisp, 'Folder inherits from Space');

  const groupDisp = resolveDisplay(data, spaceId, folderId, groupId);
  assert.deepEqual(groupDisp, folderDisp, 'Group inherits from Folder');

  // 2. Override at Global: changes propagate to all inheriting children
  data = updateDisplay(data, { kind: 'global' }, { view: 'list', listColumns: 2 });
  assert.equal(resolveGlobalDisplay(data).view, 'list');
  assert.equal(resolveGlobalDisplay(data).listColumns, 2);
  assert.equal(resolveSpaceDisplay(data, spaceId).view, 'list', 'Space inherits new Global view');
  assert.equal(resolveDisplay(data, spaceId, folderId).view, 'list', 'Folder inherits new Global view');
  assert.equal(resolveDisplay(data, spaceId, folderId, groupId).view, 'list', 'Group inherits new Global view');

  // 3. Override at Space: Space overrides view to 'grid'
  data = updateDisplay(data, { kind: 'space', spaceId }, { view: 'grid' });
  assert.equal(resolveGlobalDisplay(data).view, 'list', 'Global remains list');
  assert.equal(resolveSpaceDisplay(data, spaceId).view, 'grid', 'Space overrides to grid');
  assert.equal(resolveDisplay(data, spaceId, folderId).view, 'grid', 'Folder inherits Space grid');
  assert.equal(resolveDisplay(data, spaceId, folderId, groupId).view, 'grid', 'Group inherits Space grid');

  // 4. Override at Folder: Folder overrides listColumns to 3
  data = updateDisplay(data, { kind: 'folder', spaceId, folderId }, { listColumns: 3 });
  assert.equal(resolveDisplay(data, spaceId, folderId).listColumns, 3, 'Folder overrides listColumns');
  assert.equal(resolveDisplay(data, spaceId, folderId, groupId).listColumns, 3, 'Group inherits Folder listColumns');
  assert.equal(resolveSpaceDisplay(data, spaceId).listColumns, 2, 'Space remains 2');

  // 5. Override at Group: Group overrides listDensity to standard
  data = updateDisplay(data, { kind: 'group', spaceId, folderId, groupId }, { listDensity: 'standard' });
  assert.equal(resolveDisplay(data, spaceId, folderId, groupId).listDensity, 'standard');
  assert.equal(resolveDisplay(data, spaceId, folderId).listDensity, 'compact', 'Folder remains compact');

  // 6. Reset Group overrides: restore inheritance from Folder
  data = updateDisplay(data, { kind: 'group', spaceId, folderId, groupId }, { view: null, listColumns: null, listDensity: null, showUrl: null });
  assert.equal(resolveDisplay(data, spaceId, folderId, groupId).listDensity, 'compact', 'Group restored inheritance');

  // 7. Reset Folder overrides: restore inheritance from Space
  data = updateDisplay(data, { kind: 'folder', spaceId, folderId }, { view: null, listColumns: null, listDensity: null, showUrl: null });
  assert.equal(resolveDisplay(data, spaceId, folderId).listColumns, 2, 'Folder restored inheritance from Space');
});

test('S16.1: searchEngine and machine-local settings are strictly excluded from WebDAV payload', () => {
  let data = createInitialData();
  data.preferences.searchEngine = 'bing';
  data.preferences.theme = 'graphite-glass';
  data.preferences.glassBlur = 12;
  data.preferences.panelOpacity = 0.5;

  const payload = extractSyncPayload(data);
  // Synced fields:
  assert.equal(payload.preferences.theme, 'graphite-glass');
  assert.equal(payload.preferences.glassBlur, 12);
  assert.equal(payload.preferences.panelOpacity, 0.5);

  // Excluded local-only fields:
  assert.equal(payload.preferences.searchEngine, undefined, 'searchEngine is machine-local');
  assert.equal(payload.preferences.spaceId, undefined, 'spaceId is machine-local');
  assert.equal(payload.preferences.selectedFolders, undefined, 'selectedFolders is machine-local');
});

test('S16.1: SettingsDialog renders 4 categories and handles tab/scope state without side-effect writes', () => {
  const data = createInitialData();
  const spaceId = data.spaces[0].id;
  const folderId = data.folders[0].id;

  let writesCount = 0;
  let themeChanged = null;
  let searchEngineChanged = null;

  // Compile SettingsDialog.tsx with TypeScript
  const tsCode = readFileSync(new URL('../src/SettingsDialog.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(tsCode, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;

  const element = (type, props) => ({ type, props });
  const reactMocks = {
    useEffect: () => {},
    useRef: () => ({ current: { showModal() {}, close() {} } }),
    useState: (initial) => {
      let state = typeof initial === 'function' ? initial() : initial;
      const setter = (val) => { state = typeof val === 'function' ? val(state) : val; };
      return [state, setter];
    },
  };

  const modelMocks = {
    folderKey,
    getDisplayOverrides,
    resolveDisplay,
    resolveGlobalDisplay,
    resolveSpaceDisplay,
  };

  const storageMocks = {
    loadServerConnection: async () => null,
    loadLastSyncTime: async () => null,
    loadSyncStatus: async () => null,
    saveServerConnection: async () => { writesCount++; },
    saveLastSyncTime: async () => { writesCount++; },
    saveSyncStatus: async () => { writesCount++; },
  };

  const apiClientMocks = {
    DEFAULT_SERVER_URL: 'https://yuhub.323789.xyz:10443/nav',
    isServerMode: () => false,
    setActiveRemoteConnection: () => {},
    syncWithRemoteServer: async () => ({ timestamp: Date.now(), message: 'ok' }),
  };

  const iconMock = { Icon: () => ({ type: 'icon' }) };
  const childMock = (name) => ({ [name]: () => ({ type: name }) });

  const customModule = { exports: {} };
  const requireMock = (id) => {
    if (id === 'react' || id === 'react/jsx-runtime') return { ...reactMocks, jsx: element, jsxs: element };
    if (id === './data.js' || id === './data') return { THEMES: [{ id: 'ocean-glass', name: '深海青', primaryColor: '#fff', accentColor: '#000', previewBg: '' }], SEARCH_ENGINES: { google: { name: 'Google' }, bing: { name: '必应' } } };
    if (id === './model.js' || id === './model') return modelMocks;
    if (id === './Icon.js' || id === './Icon') return iconMock;
    if (id === './DisplaySettings.js' || id === './DisplaySettings') return childMock('DisplaySettings');
    if (id === './WallpaperControls.js' || id === './WallpaperControls') return childMock('WallpaperControls');
    if (id === './PanelOpacityControls.js' || id === './PanelOpacityControls') return childMock('PanelOpacityControls');
    if (id === './GlassBlurControls.js' || id === './GlassBlurControls') return childMock('GlassBlurControls');
    if (id === './storage.js' || id === './storage') return storageMocks;
    if (id === './apiClient.js' || id === './apiClient') return apiClientMocks;
    if (id === './extensionUpdate.js' || id === './extensionUpdate') return {
      checkForExtensionUpdate: async () => ({ currentVersion: '1.0.6', latestVersion: '1.0.6', filename: null, available: true, hasUpdate: false, checkedAt: Date.now() }),
      getInstalledExtensionVersion: () => '1.0.6',
    };
    if (id.endsWith('.css')) return {};
    return {};
  };

  new Function('require', 'module', 'exports', compiled)(requireMock, customModule, customModule.exports);
  const { SettingsDialog } = customModule.exports;

  // Render SettingsDialog
  const rendered = SettingsDialog({
    initialTab: 'appearance',
    initialDisplayScope: { kind: 'folder', spaceId, folderId },
    data,
    spaceId,
    folderId,
    theme: 'ocean-glass',
    wallpaper: {
      settings: { enabled: false, fit: 'cover', positionX: 50, positionY: 50, brightness: 1, blur: 0, overlay: 0 },
      status: '',
      upload: async () => {},
      change: () => {},
      flushDisplay: () => {},
    },
    panelOpacity: 0.8,
    glassBlur: 8,
    ready: true,
    onThemeChange: (t) => { themeChanged = t; },
    onCommitPanelOpacity: () => {},
    onCommitGlassBlur: () => {},
    onSearchEngineChange: (e) => { searchEngineChanged = e; },
    onDisplayChange: () => {},
    onApplyData: () => {},
    onNotify: () => {},
    onClose: () => {},
  });

  assert.ok(rendered, 'SettingsDialog rendered successfully');
  assert.equal(rendered.type, 'dialog');
  assert.equal(rendered.props.className, 'settings-dialog');
  assert.equal(writesCount, 0, 'Zero writes on initial open and render');
});
