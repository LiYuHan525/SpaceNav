import test from 'node:test';
import assert from 'node:assert/strict';
import { hashSpacePassword, loadSpaceLocks, saveSpaceLocks, verifySpacePassword } from '../.test-build/spaceLock.js';

function createStorage() {
  const store = new Map();
  return {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
    clear() { store.clear(); },
  };
}

test('spaceLock hashes per-space passwords and verifies correctly', async () => {
  const hashWork = await hashSpacePassword('work', 'secret123');
  const hashLife = await hashSpacePassword('life', 'secret123');
  assert.notEqual(hashWork, 'secret123');
  assert.notEqual(hashWork, hashLife);
  assert.equal(await verifySpacePassword('work', 'secret123', hashWork), true);
  assert.equal(await verifySpacePassword('work', 'wrong', hashWork), false);
  assert.equal(await verifySpacePassword('life', 'secret123', hashWork), false);
});

test('loadSpaceLocks and saveSpaceLocks persist valid hashes safely', () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = createStorage();
  try {
    assert.deepEqual(loadSpaceLocks(), {});
    saveSpaceLocks({ work: 'abc123' });
    assert.deepEqual(loadSpaceLocks(), { work: 'abc123' });
    globalThis.localStorage.setItem('spacenav_space_locks', 'invalid-json');
    assert.deepEqual(loadSpaceLocks(), {});
  } finally {
    globalThis.localStorage = prevStorage;
  }
});
