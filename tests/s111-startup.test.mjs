import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const mainPath = fileURLToPath(new URL('../src/main.tsx', import.meta.url));
const mainSource = readFileSync(mainPath, 'utf8');
const mainAst = ts.createSourceFile(mainPath, mainSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const startupIf = [...mainAst.statements].reverse().find(ts.isIfStatement);
assert.ok(startupIf, 'Expected main.tsx to end with the startup focus guard');
const startupJs = ts.transpile(startupIf.getText(mainAst), {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.None,
  jsx: ts.JsxEmit.React,
});

function runStartupGuard({ pathname, search, hash }) {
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

  vm.runInNewContext(startupJs, context, { filename: mainPath });
  return { replacements, renders };
}

test('S11.1: startup redirect preserves an existing query and direct-navigation hash', () => {
  const result = runStartupGuard({ pathname: '/newtab', search: '?q=hello&mode=internal', hash: '#direct' });

  assert.deepEqual(result.replacements, ['/newtab?q=hello&mode=internal&focus=true#direct']);
  assert.equal(result.renders.length, 0);
});

test('S11.1: startup redirect preserves a hash when there is no query', () => {
  const result = runStartupGuard({ pathname: '/newtab', search: '', hash: '#direct' });

  assert.deepEqual(result.replacements, ['/newtab?focus=true#direct']);
  assert.equal(result.renders.length, 0);
});

test('S11.1: an existing focus=true query renders directly without replacing location', () => {
  const result = runStartupGuard({ pathname: '/newtab', search: '?focus=true&q=hello', hash: '#direct' });

  assert.deepEqual(result.replacements, []);
  assert.equal(result.renders.length, 1);
  assert.equal(result.renders[0].type.name, 'StrictMode');
});
