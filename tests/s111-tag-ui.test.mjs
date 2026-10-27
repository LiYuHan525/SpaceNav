import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Execute the actual JSX event handler; no duplicate implementation or user storage.
const dialogPath = fileURLToPath(new URL('../src/NavigationDialog.tsx', import.meta.url));
const dialogSource = readFileSync(dialogPath, 'utf8');
const dialogAst = ts.createSourceFile(dialogPath, dialogSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findManagedTagBlurHandler() {
  const handlers = [];
  const visit = node => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && node.tagName.getText(dialogAst) === 'input') {
      const attributes = node.attributes.properties;
      const isManagedNameInput = attributes.some(attribute => ts.isJsxAttribute(attribute)
        && attribute.name.getText(dialogAst) === 'className'
        && attribute.initializer
        && ts.isStringLiteral(attribute.initializer)
        && attribute.initializer.text.split(/\s+/).includes('tag-manage-name-input'));
      if (isManagedNameInput) {
        const onBlur = attributes.find(attribute => ts.isJsxAttribute(attribute)
          && attribute.name.getText(dialogAst) === 'onBlur');
        assert.ok(onBlur?.initializer && ts.isJsxExpression(onBlur.initializer)
          && onBlur.initializer.expression, 'managed tag input must have an actual onBlur handler');
        handlers.push(onBlur.initializer.expression.getText(dialogAst));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(dialogAst);
  assert.equal(handlers.length, 1, 'extract exactly the managed tag name input handler');
  return handlers[0];
}

const handlerJs = ts.transpileModule('const handler = (' + findManagedTagBlurHandler() + ');', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
const makeHandler = new Function('tag', 'currentSpaceTags', 'onSaveTag', 'setTagActionError',
  handlerJs + '\nreturn handler;');

function harness({ name = 'Original', otherNames = ['Resources'], onSave } = {}) {
  const tag = { id: 'qa-tag', spaceId: 'qa-space', name, color: 'blue', createdAt: 10, updatedAt: 20 };
  const currentSpaceTags = [
    tag,
    ...otherNames.map((otherName, index) => ({
      id: 'qa-peer-' + index, spaceId: 'qa-space', name: otherName, color: 'green',
    })),
  ];
  const effects = { saved: [], error: '' };
  const onBlur = makeHandler(tag, currentSpaceTags,
    value => {
      effects.saved.push(value);
      onSave?.(value);
    },
    message => { effects.error = message; });
  return {
    tag, currentSpaceTags, effects,
    blur(value) {
      const input = { value };
      onBlur({ target: input, currentTarget: input });
      return input;
    },
  };
}

test('S11.1: tag rename rejects a same-Space duplicate regardless of whitespace or case and rolls back the input', () => {
  const ui = harness();
  const originalTags = structuredClone(ui.currentSpaceTags);

  const input = ui.blur('  RESOURCES  ');

  assert.deepEqual(ui.effects.saved, []);
  assert.equal(input.value, ui.tag.name);
  assert.match(ui.effects.error, /同名/);
  assert.deepEqual(ui.currentSpaceTags, originalTags);
});

test('S11.1: a valid tag rename saves the trimmed name and preserves the tag identity and metadata', () => {
  const ui = harness();
  const originalTags = structuredClone(ui.currentSpaceTags);

  ui.blur('  New name  ');

  assert.deepEqual(ui.effects.saved, [{ ...ui.tag, name: 'New name' }]);
  assert.equal(ui.effects.error, '');
  assert.deepEqual(ui.currentSpaceTags, originalTags);
});

test('S11.1: changing only a tag name letter case does not mistake the tag itself for a duplicate', () => {
  const ui = harness({ name: 'Original' });

  ui.blur('ORIGINAL');

  assert.deepEqual(ui.effects.saved, [{ ...ui.tag, name: 'ORIGINAL' }]);
  assert.equal(ui.effects.error, '');
});

test('S11.1: a concurrent tag-save failure stays local, restores the input and reports the failure', () => {
  const failure = new Error('标签已不存在。');
  const ui = harness({ onSave() { throw failure; } });
  let input;

  assert.doesNotThrow(() => { input = ui.blur('New name'); });

  assert.deepEqual(ui.effects.saved, [{ ...ui.tag, name: 'New name' }]);
  assert.equal(input.value, ui.tag.name);
  assert.match(ui.effects.error, /标签已不存在/);
});

test('S11.1: a whitespace-only managed tag name restores its original value without saving', () => {
  const ui = harness();

  const input = ui.blur('   ');

  assert.deepEqual(ui.effects.saved, []);
  assert.equal(input.value, ui.tag.name);
});
