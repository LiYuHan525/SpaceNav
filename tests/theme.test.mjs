import test from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, DEFAULT_THEME } from '../.test-build/data.js';
import { createInitialData, migrateData } from '../.test-build/model.js';
import { extractSyncPayload, mergeRemoteIntoLocal, smartMerge } from '../.test-build/webdav.js';

test('theme configuration contains the 3 specified themes with metadata', () => {
  assert.equal(DEFAULT_THEME, 'ocean-glass');
  assert.equal(THEMES.length, 3);
  const themeIds = THEMES.map(t => t.id);
  assert.deepEqual(themeIds, ['ocean-glass', 'graphite-glass', 'warm-gray']);

  for (const theme of THEMES) {
    assert.ok(theme.id);
    assert.ok(theme.name);
    assert.ok(theme.previewBg);
    assert.ok(theme.primaryColor);
    assert.ok(theme.accentColor);
  }
});

test('migrateData defaults to ocean-glass when theme is missing or invalid', () => {
  const base = createInitialData();

  // Missing theme
  const noTheme = {
    ...base,
    preferences: {
      ...base.preferences,
      theme: undefined,
    },
  };
  const migratedNoTheme = migrateData(noTheme);
  assert.equal(migratedNoTheme.preferences.theme, 'ocean-glass');

  // Invalid theme
  const invalidTheme = {
    ...base,
    preferences: {
      ...base.preferences,
      theme: 'neon-cyberpunk',
    },
  };
  const migratedInvalid = migrateData(invalidTheme);
  assert.equal(migratedInvalid.preferences.theme, 'ocean-glass');
});

test('migrateData preserves valid themes', () => {
  const base = createInitialData();

  for (const validTheme of ['warm-gray', 'ocean-glass', 'graphite-glass']) {
    const data = {
      ...base,
      preferences: {
        ...base.preferences,
        theme: validTheme,
      },
    };
    const migrated = migrateData(data);
    assert.equal(migrated.preferences.theme, validTheme);
  }
});

test('extractSyncPayload includes theme in synced preferences', () => {
  const data = createInitialData();
  data.preferences.theme = 'warm-gray';
  const payload = extractSyncPayload(data);
  assert.equal(payload.preferences.theme, 'warm-gray');
});

test('mergeRemoteIntoLocal updates local theme to remote theme', () => {
  const local = createInitialData();
  local.preferences.theme = 'ocean-glass';

  const remote = {
    version: 2,
    updatedAt: Date.now(),
    spaces: local.spaces,
    folders: local.folders,
    groups: local.groups,
    bookmarks: local.bookmarks,
    preferences: {
      globalView: 'grid',
      network: 'internal',
      theme: 'graphite-glass',
      folderViews: {},
      ungroupedCollapsed: {},
    },
  };

  const merged = mergeRemoteIntoLocal(local, remote);
  assert.equal(merged.preferences.theme, 'graphite-glass');
});

test('smartMerge syncs theme correctly across devices', () => {
  const local = createInitialData();
  local.preferences.theme = 'ocean-glass';

  const remote = {
    version: 2,
    updatedAt: Date.now(),
    spaces: local.spaces,
    folders: local.folders,
    groups: local.groups,
    bookmarks: local.bookmarks,
    preferences: {
      globalView: 'grid',
      network: 'internal',
      theme: 'warm-gray',
      folderViews: {},
      ungroupedCollapsed: {},
    },
  };

  const merged = smartMerge(local, remote);
  assert.equal(merged.preferences.theme, 'warm-gray');
});
