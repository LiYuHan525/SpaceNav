import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Exercise the real hook/handler with React and persistence boundaries replaced.
// This is a unit test, not a DOM or Chrome extension test.
function loadSource(file, mocks) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output)(name => {
    assert.ok(name in mocks, `unexpected dependency ${name}`); return mocks[name];
  }, module, module.exports);
  return module.exports;
}
const asset = { id: 'a'.repeat(64), version: 'a'.repeat(64), file: `assets/wallpapers/wallpaper-${'a'.repeat(64)}.png`, mime: 'image/png' };
const snapshot = { enabled: true, asset, brightness: .75, blur: 6, overlay: .3, updatedAt: 10 };
const config = { serverUrl: 'http://127.0.0.1/SpaceNav/', username: 'qa', password: 'qa', autoSync: false };

test('manual pull passes the newly received wallpaper after applying metadata, without publishing', async t => {
  const events = [];
  const oldWindow = globalThis.window;
  globalThis.window = { confirm: () => true };
  t.after(() => { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow; });
  let index = 0, finish;
  const done = new Promise(resolve => { finish = resolve; });
  const state = [config.serverUrl, 'qa', 'qa', false, null, null, false, null, true];
  const element = (type, props) => ({ type, props });
  const received = { preferences: { wallpaper: snapshot } };
  const { WebDavDialog } = loadSource('WebDavDialog.tsx', {
    react: { useEffect() {}, useRef: () => ({ current: null }), useState: () => [state[index++], () => {}] },
    'react/jsx-runtime': { jsx: element, jsxs: element }, './Icon.js': { Icon() {} },
    './storage.js': { saveWebDavConfig: async () => {}, saveLastSyncTime: async () => {}, saveSyncStatus: async () => {} },
    './webdav.js': { hasWebDavPermission: async () => true, syncWebDav: async (_config, _data, options) => {
      assert.equal(options.mode, 'pull'); return { mergedData: received, timestamp: 20, message: 'done', etag: 'qa' };
    } },
  });
  const tree = WebDavDialog({ data: { preferences: {} }, onClose() {}, onApplyData: data => { assert.equal(data, received); events.push('apply'); },
    onWallpaperSync: (...args) => events.push(args), onNotify: () => finish() });
  const find = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button' && node.props.children === '从云端下载覆盖本地') return node;
    for (const child of [node.props?.children].flat(Infinity)) { const found = find(child); if (found) return found; }
  };
  find(tree).props.onClick();
  await done;
  assert.equal(events.length, 2);
  assert.equal(events[0], 'apply');
  assert.deepEqual(events[1], [config, snapshot, false]);
});

test('manual wallpaper download uses the explicit remote snapshot even before React rerenders', async () => {
  const calls = []; let resolveAck, publications = 0;
  const acknowledged = new Promise(resolve => { resolveAck = resolve; });
  const data = { preferences: {} };
  const { useWallpaper } = loadSource('useWallpaper.ts', {
    react: { useEffect() {}, useRef: value => ({ current: value }), useState: value => [value, () => {}], useCallback: fn => fn },
    './wallpaperModel': { WALLPAPER_DEFAULTS: {}, wallpaperDestinationKey: () => 'qa', wallpaperAssetKey: value => value.id,
      acknowledgeWallpaper: value => value },
    './wallpaperCache': { pruneWallpaperCache: async () => { resolveAck(); } },
    './wallpaperImage': {}, './wallpaperSync': { syncWallpaperAsset: async (_config, value) => { calls.push(value); return { uploaded: value }; } },
    './storage': { loadWebDavConfig: async () => config, transactNavigation: async update => update(data) },
    './webdav': { resolveWebDavUrls: () => ({ targetDirUrl: config.serverUrl }), syncWebDav: async () => { publications++; return {}; } },
    './dragSort': {},
  });
  const wallpaper = useWallpaper(data, () => {}, true);
  wallpaper.requestSync(config, false, snapshot);
  await acknowledged;
  await new Promise(setImmediate);
  assert.deepEqual(calls, [snapshot]);
  assert.equal(publications, 0, 'pull must not publish JSON');
});
