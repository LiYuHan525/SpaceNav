import test from 'node:test';
import assert from 'node:assert/strict';
import { createGlassBlurDraft } from '../.test-build/glassBlurDraft.js';

function harness(initial = 8) {
  const preview = [], saved = [], timers = new Map();
  let id = 0;
  const draft = createGlassBlurDraft(initial, {
    preview: v => preview.push(v),
    commit: v => saved.push(v),
    schedule: fn => {
      timers.set(++id, fn);
      return id;
    },
    cancel: id => timers.delete(id),
  });
  return {
    draft,
    preview,
    saved,
    timers,
    tick: () => {
      for (const [id, fn] of [...timers]) {
        timers.delete(id);
        fn();
      }
    },
  };
}

test('glass blur input previews every change without a NavData write; debounce commits only latest', () => {
  const h = harness();
  for (const v of [0, 4, 12, 20]) h.draft.change(v);
  assert.deepEqual(h.preview, [0, 4, 12, 20]);
  assert.deepEqual(h.saved, []);
  assert.equal(h.timers.size, 1);
  h.tick();
  assert.deepEqual(h.saved, [20]);
  assert.equal(h.timers.size, 0);
});

test('pointerup/blur/close/unmount flush commits final blur once and clears timer', () => {
  for (const lifecycle of ['pointerup', 'blur', 'close', 'unmount', 'pagehide']) {
    const h = harness();
    h.draft.change(4);
    h.draft.flush();
    h.draft.flush();
    h.tick();
    assert.deepEqual(h.saved, [4], lifecycle);
    assert.equal(h.timers.size, 0);
  }
});

test('identical input and returning to saved blur cause no commit', () => {
  const h = harness();
  h.draft.change(8);
  assert.equal(h.timers.size, 0);
  h.draft.change(0);
  h.draft.change(8);
  h.draft.flush();
  h.tick();
  assert.deepEqual(h.saved, []);
});

test('incoming preferences cannot discard a pending local blur draft; reset persists clearing', () => {
  const h = harness();
  h.draft.change(16);
  h.draft.receive(4);
  assert.equal(h.preview.at(-1), 16);
  h.draft.flush();
  assert.deepEqual(h.saved, [16]);
  h.draft.receive(16);
  h.draft.change(undefined);
  h.draft.flush();
  assert.deepEqual(h.saved, [16, undefined]);
  h.draft.receive(24);
  assert.equal(h.preview.at(-1), 24);
});
