import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const model = await import('../.test-build/model.js');
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const appAst = ts.createSourceFile('App.tsx', appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function extractFunction(name) {
  let found;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      found = node;
    }
    if (!found) ts.forEachChild(node, visit);
  }
  visit(appAst);
  assert.ok(found, `Expected App.tsx function ${name}`);
  return ts.transpileModule(found.getText(appAst), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
}

const navDragOverSrc = extractFunction('navigationDragOver');
const folderDragOverSrc = extractFunction('onFolderDragOver');
const folderDropSrc = extractFunction('onFolderDrop');

function createDragEnv(initialData) {
  const fn = new Function('model', 'initialData', 'src', `
    const { moveBookmark, reorderFolder } = model;
    const DRAG_TYPE = 'application/x-spacenav';
    let data = initialData;
    const spaceId = 'work';
    const sortDragRef = { current: null };
    let dropFolderId = undefined;
    let endSortCalled = 0;

    const dragOver = (event) => {
      if (event.dataTransfer.types.includes(DRAG_TYPE)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }
    };
    const setDropFolderId = (val) => { dropFolderId = typeof val === 'function' ? val(dropFolderId) : val; };
    const endSortDrag = () => { endSortCalled += 1; sortDragRef.current = null; dropFolderId = undefined; };
    const change = (updater) => { data = updater(data); return true; };
    const readDrag = (event) => {
      try {
        const raw = event.dataTransfer.getData(DRAG_TYPE);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    };

    ${navDragOverSrc}
    ${folderDragOverSrc}
    ${folderDropSrc}

    return {
      setSortDrag: (v) => { sortDragRef.current = v; },
      onFolderDragOver,
      onFolderDrop,
      navigationDragOver,
      getState: () => ({ data, dropFolderId, endSortCalled, sortDrag: sortDragRef.current }),
    };
  `);
  return fn(model, initialData);
}

test('Dragging a bookmark onto a folder chip allows drop, highlights folder, and moves bookmark cleanly', () => {
  const base = model.createInitialData();
  const folder = base.folders.find(f => f.spaceId === 'work');
  assert.ok(folder, 'Expected default work folder');
  const bookmark = {
    id: 'bm-drag-1',
    spaceId: 'work',
    folderId: null,
    groupId: null,
    name: 'Drag Me',
    externalUrl: 'https://drag.example.com',
    order: 0,
    updatedAt: 1000,
  };
  const env = createDragEnv({ ...base, bookmarks: [...base.bookmarks, bookmark] });

  // 1. Simulate dragging a bookmark (`sortDragRef.current` set) over target folder chip
  env.setSortDrag({ type: 'bookmark', id: bookmark.id });
  let prevented = false;
  let stopped = false;
  const payload = JSON.stringify({ type: 'bookmark', id: bookmark.id });
  const dragOverEvent = {
    dataTransfer: {
      types: ['application/x-spacenav'],
      dropEffect: 'uninitialized',
      getData: () => payload,
    },
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  };

  env.onFolderDragOver(dragOverEvent, folder.id);
  assert.equal(prevented, true, 'Folder dragover must call preventDefault for bookmark drags');
  assert.equal(dragOverEvent.dataTransfer.dropEffect, 'move');
  assert.equal(env.getState().dropFolderId, folder.id);

  // 2. Drop onto folder chip
  let dropPrevented = false;
  let dropStopped = false;
  const dropEvent = {
    dataTransfer: {
      types: ['application/x-spacenav'],
      getData: (t) => (t === 'application/x-spacenav' ? payload : ''),
    },
    preventDefault: () => { dropPrevented = true; },
    stopPropagation: () => { dropStopped = true; },
  };
  env.onFolderDrop(dropEvent, folder.id);

  assert.equal(dropPrevented, true);
  assert.equal(dropStopped, true);
  assert.equal(env.getState().endSortCalled, 1);
  assert.equal(env.getState().dropFolderId, undefined);
  const moved = env.getState().data.bookmarks.find(b => b.id === bookmark.id);
  assert.equal(moved.folderId, folder.id);

  // 3. Group drags must still be rejected by folder chips
  env.setSortDrag({ type: 'group', id: 'grp-1' });
  let groupPrevented = false;
  const groupDragEvent = {
    dataTransfer: { types: ['application/x-spacenav'], dropEffect: 'uninitialized' },
    preventDefault: () => { groupPrevented = true; },
  };
  env.onFolderDragOver(groupDragEvent, folder.id);
  assert.equal(groupPrevented, false);
  assert.equal(groupDragEvent.dataTransfer.dropEffect, 'none');
});
