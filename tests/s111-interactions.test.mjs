import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { folderKey } from '../.test-build/model.js';

const appPath = fileURLToPath(new URL('../src/App.tsx', import.meta.url));
const appSource = readFileSync(appPath, 'utf8');
const appAst = ts.createSourceFile(appPath, appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findFunctionSource(name) {
  let match;
  const visit = node => {
    if (!match && ts.isFunctionDeclaration(node) && node.name?.text === name) match = node;
    if (!match) ts.forEachChild(node, visit);
  };
  visit(appAst);
  assert.ok(match, `Expected App.tsx to declare ${name}`);
  return match.getText(appAst);
}

function findSearchScopeHandlerSource() {
  let match;
  const visit = node => {
    if (!match && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(appAst) === 'select') {
      const attrs = node.attributes.properties;
      const isSearchScope = attrs.some(attr => ts.isJsxAttribute(attr)
        && attr.name.getText(appAst) === 'aria-label'
        && ts.isStringLiteral(attr.initializer)
        && attr.initializer.text === '搜索范围');
      const onChange = attrs.find(attr => ts.isJsxAttribute(attr) && attr.name.getText(appAst) === 'onChange');
      if (isSearchScope && onChange && ts.isJsxExpression(onChange.initializer) && onChange.initializer.expression) {
        match = onChange.initializer.expression.getText(appAst);
      }
    }
    if (!match) ts.forEachChild(node, visit);
  };
  visit(appAst);
  assert.ok(match, 'Expected to find the search scope onChange handler in App.tsx');
  return match;
}

const navigationFunctions = ts.transpile(
  `${findFunctionSource('changeSpace')}\n${findFunctionSource('selectFolder')}`,
  { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
);

function makeData(spaceId = 'space-a') {
  return {
    version: 2,
    spaces: [{ id: 'space-a' }, { id: 'space-b' }],
    folders: [
      { id: 'folder-a', spaceId: 'space-a' },
      { id: 'folder-b', spaceId: 'space-b' },
    ],
    groups: [
      { id: 'group-a', spaceId: 'space-a', folderId: 'folder-a', collapsed: true },
      { id: 'group-b', spaceId: 'space-b', folderId: 'folder-b', collapsed: true },
      { id: 'group-b-root', spaceId: 'space-b', folderId: null, collapsed: true },
    ],
    bookmarks: [],
    tags: [],
    preferences: {
      spaceId,
      selectedFolders: { 'space-a': 'folder-a', 'space-b': 'folder-b' },
      folderViews: {},
      ungroupedCollapsed: {
        [folderKey('space-a', 'folder-a')]: true,
        [folderKey('space-b', 'folder-b')]: true,
        [folderKey('space-b', null)]: true,
      },
    },
  };
}

function makeNavigationHarness(initialData) {
  const factory = new Function('folderKey', 'initialData', `
    let data = structuredClone(initialData);
    let spaceId = data.preferences.spaceId;
    let preferences = data.preferences;
    const effects = { queries: [], notices: [] };
    const change = update => {
      data = update(data);
      preferences = data.preferences;
      spaceId = preferences.spaceId;
    };
    const setQuery = value => effects.queries.push(value);
    const setNotice = value => effects.notices.push(value);
    ${navigationFunctions}
    return { changeSpace, selectFolder, getData: () => data, getEffects: () => effects };
  `);
  return factory(folderKey, initialData);
}

function collapsedState(data) {
  return {
    groups: data.groups.map(({ id, collapsed }) => [id, collapsed]),
    ungroupedCollapsed: data.preferences.ungroupedCollapsed,
  };
}

test('S11.1: changing Space preserves collapse state in the destination', () => {
  const harness = makeNavigationHarness(makeData());
  const before = collapsedState(harness.getData());

  harness.changeSpace('space-b');

  const after = harness.getData();
  assert.equal(after.preferences.spaceId, 'space-b');
  assert.deepEqual(collapsedState(after), before);
  assert.deepEqual(harness.getEffects(), { queries: [''], notices: [''] });
});

test('S11.1: selecting a folder preserves its group and ungrouped collapse state', () => {
  const harness = makeNavigationHarness(makeData('space-b'));
  const before = collapsedState(harness.getData());

  harness.selectFolder('folder-b');

  const after = harness.getData();
  assert.equal(after.preferences.selectedFolders['space-b'], 'folder-b');
  assert.deepEqual(collapsedState(after), before);
});

test('S11.1: selecting uncategorized preserves its collapse state', () => {
  const harness = makeNavigationHarness(makeData('space-b'));
  const before = collapsedState(harness.getData());

  harness.selectFolder(null);

  const after = harness.getData();
  assert.equal(after.preferences.selectedFolders['space-b'], null);
  assert.deepEqual(collapsedState(after), before);
});

test('S11.1: changing search scope clears a stale explicit result selection', () => {
  const handlerSource = findSearchScopeHandlerSource();
  const handlerJs = ts.transpile(`const handler = (${handlerSource});`, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.None,
  });
  const makeHandler = new Function('setScope', 'setSelectedIndex', 'setHasExplicitSelection', `${handlerJs}\nreturn handler;`);
  let scope = 'space';
  let selectedIndex = 2;
  let hasExplicitSelection = true;
  const handler = makeHandler(
    value => { scope = value; },
    value => { selectedIndex = value; },
    value => { hasExplicitSelection = value; },
  );

  handler({ target: { value: 'folder' } });

  assert.equal(scope, 'folder');
  assert.equal(selectedIndex, -1);
  assert.equal(hasExplicitSelection, false);
});

const keyHandlerJs = ts.transpile(findFunctionSource('onKey'), {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.None,
});

function makeKeyHandlerHarness() {
  const calls = [];
  class FakeHTMLElement {
    constructor(isInput = false) {
      this.isContentEditable = false;
      this.isInput = isInput;
    }
    matches(selector) {
      return this.isInput && selector.split(',').includes('input');
    }
    focus() { calls.push('focus'); }
    select() { calls.push('select'); }
    blur() { calls.push('blur'); }
  }

  const searchInput = new FakeHTMLElement(true);
  const body = new FakeHTMLElement(false);
  const bookmark = { id: 'bookmark-result' };
  const factory = new Function(
    'HTMLElement', 'searchRef', 'query', 'searchResults', 'navItems',
    'hasExplicitSelection', 'selectedIndex', 'currentEngine', 'editor',
    'showWebDav', 'manage', 'bookmarkMenu', 'isDropdownOpen',
    'setIsDropdownOpen', 'setHasExplicitSelection', 'setSelectedIndex', 'setQuery',
    'openBookmarkResult', 'navigateDirectUrl', 'openSearchEngine', 'resolveEnterAction',
    `${keyHandlerJs}\nreturn onKey;`,
  );
  const onKey = factory(
    FakeHTMLElement,
    { current: searchInput },
    'query',
    [bookmark],
    [{ kind: 'bookmark', bookmark }, { kind: 'engine', engine: 'google' }],
    true,
    0,
    'google',
    null,
    false,
    null,
    null,
    true,
    () => calls.push('setIsDropdownOpen'),
    () => calls.push('setHasExplicitSelection'),
    () => calls.push('setSelectedIndex'),
    () => calls.push('setQuery'),
    () => calls.push('openBookmarkResult'),
    () => calls.push('navigateDirectUrl'),
    () => calls.push('openSearchEngine'),
    params => params.isComposing ? { action: 'noop' } : { action: 'open-bookmark', bookmark },
  );
  return { onKey, calls, searchInput, body };
}

test('S11.1: IME keydown events leave browser defaults, result selection, and navigation untouched', () => {
  const cases = [
    { key: 'ArrowDown', target: 'search', isComposing: true },
    { key: 'ArrowUp', target: 'search', isComposing: true },
    { key: 'Enter', target: 'search', isComposing: true },
    { key: 'k', target: 'body', ctrlKey: true, isComposing: true },
    { key: 'ArrowDown', target: 'search', keyCode: 229 },
    { key: 'Enter', target: 'search', keyCode: 229 },
    { key: 'k', target: 'body', ctrlKey: true, keyCode: 229 },
  ];

  for (const keyCase of cases) {
    const harness = makeKeyHandlerHarness();
    const event = {
      ...keyCase,
      target: keyCase.target === 'search' ? harness.searchInput : harness.body,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    };

    harness.onKey(event);

    assert.equal(event.defaultPrevented, false, `${keyCase.key} must retain its browser default`);
    assert.equal(event.propagationStopped, false, `${keyCase.key} must not stop propagation`);
    assert.deepEqual(harness.calls, [], `${keyCase.key} must not change selection or navigate`);
  }
});
