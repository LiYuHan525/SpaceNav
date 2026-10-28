import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const mainPath = fileURLToPath(new URL('../src/main.tsx', import.meta.url));
const mainSource = readFileSync(mainPath, 'utf8');
const mainAst = ts.createSourceFile(mainPath, mainSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const renderStatement = [...mainAst.statements].reverse().find(ts.isExpressionStatement);
assert.ok(renderStatement, 'Expected main.tsx to end with createRoot render statement');
const renderJs = ts.transpile(renderStatement.getText(mainAst), {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.None,
  jsx: ts.JsxEmit.React,
});

function runStartup({ pathname, search, hash }) {
  const replacements = [];
  const renders = [];
  const container = { id: 'root' };
  const context = {
    location: {
      pathname,
      search,
      hash,
      replace(value) { replacements.push(value); },
    },
    document: { getElementById(id) { return id === 'root' ? container : null; } },
    createRoot(element) {
      assert.strictEqual(element, container);
      return { render(node) { renders.push(node); } };
    },
    React: {
      StrictMode: { name: 'StrictMode' },
      createElement(type, props, ...children) { return { type, props, children }; },
    },
    App: { name: 'App' },
  };

  vm.runInNewContext(renderJs, context, { filename: mainPath });
  return { replacements, renders };
}

test('startup: renders App directly into root without replacing location', () => {
  const result = runStartup({ pathname: '/newtab', search: '', hash: '' });

  assert.deepEqual(result.replacements, []);
  assert.equal(result.renders.length, 1);
  assert.equal(result.renders[0].type.name, 'StrictMode');
});

test('startup: preserves browser address bar focus by not hijacking location on any query/hash', () => {
  const result = runStartup({ pathname: '/newtab', search: '?q=hello', hash: '#direct' });

  assert.deepEqual(result.replacements, []);
  assert.equal(result.renders.length, 1);
  assert.equal(result.renders[0].type.name, 'StrictMode');
});

test('startup: main.tsx contains no location.replace or focus=true hack', () => {
  assert.ok(!mainSource.includes('location.replace'), 'main.tsx must not call location.replace');
  assert.ok(!mainSource.includes('focus=true'), 'main.tsx must not append focus=true');
});
