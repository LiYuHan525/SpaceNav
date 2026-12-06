import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as model from '../.test-build/model.js';
import * as storage from '../.test-build/storage.js';
import * as webdav from '../.test-build/syncMerge.js';
import * as historySnapshot from '../.test-build/historySnapshot.js';
import { DEFAULT_PANEL_OPACITY } from '../.test-build/panelOpacity.js';
import { DEFAULT_GLASS_BLUR } from '../.test-build/glassBlur.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../');

// ============================================================================
// Phase 1: S20.0 — Pre-Release Configuration & MV3 Audit
// ============================================================================

test('S20.0: Version alignment between package.json and manifest.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/manifest.json'), 'utf8'));

  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package.json version must be valid semver');
  assert.equal(manifest.version, pkg.version, 'manifest.json version must match package.json version');
  assert.equal(manifest.manifest_version, 3, 'Must be Chrome Manifest V3');
  assert.equal(manifest.chrome_url_overrides?.newtab, 'index.html');
});

test('S20.0: Chrome MV3 Permissions & CSP Audit', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/manifest.json'), 'utf8'));

  // Ensure no over-privileged permissions (activeTab & tabs required for popup vault & quick bookmarking)
  assert.deepEqual(manifest.permissions, ['storage', 'favicon', 'activeTab', 'tabs']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://*/*']);
  assert.equal(manifest.host_permissions, undefined, 'Must not claim permanent all-host permissions');

  // Verify CSP forbids external script execution
  const csp = manifest.content_security_policy?.extension_pages;
  assert.ok(csp, 'CSP must be declared');
  assert.ok(csp.includes("script-src 'self'"), 'Scripts restricted to self');
  assert.ok(!csp.includes("'unsafe-eval'"), 'Must not allow eval');
  assert.ok(!csp.includes('http:'), 'Must not allow remote HTTP scripts in CSP');
  assert.ok(!csp.includes('https:'), 'Must not allow remote HTTPS scripts in CSP');
});

// ============================================================================
// Phase 2: S20.1 — Installation, Upgrade & Data Compatibility
// ============================================================================

test('S20.1: Fresh installation initialization produces valid version 2 schema with required defaults', () => {
  const initial = model.createInitialData();

  assert.equal(initial.version, 2);
  assert.ok(Array.isArray(initial.spaces) && initial.spaces.length >= 1);
  assert.ok(Array.isArray(initial.folders));
  assert.ok(Array.isArray(initial.groups));
  assert.ok(Array.isArray(initial.bookmarks) && initial.bookmarks.length >= 1);

  // Default display and appearance preferences
  assert.equal(initial.preferences.panelOpacity, DEFAULT_PANEL_OPACITY);
  assert.equal(initial.preferences.glassBlur, DEFAULT_GLASS_BLUR);
  assert.equal(initial.preferences.globalView, 'grid');
  assert.equal(initial.preferences.theme, 'ocean-glass');
});

test('S20.1: In-place migration from legacy Version 1 schema preserves all content and backfills defaults', () => {
  // Synthesize legacy v1 data (no groups, legacy views object, no tags, no panelOpacity/glassBlur)
  const legacyV1Data = {
    version: 1,
    spaces: [
      { id: 'work', name: '工作空间', icon: 'briefcase' },
      { id: 'personal', name: '个人空间', icon: 'home' },
    ],
    folders: [
      { id: 'f-1', spaceId: 'work', name: '研发管理' },
    ],
    bookmarks: [
      {
        id: 'bm-legacy-1',
        spaceId: 'work',
        folderId: 'f-1',
        name: '楚雄集中管控平台',
        url: 'https://chuxiong.test',
        order: 0,
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'bm-legacy-2',
        spaceId: 'personal',
        folderId: null,
        name: '个人记事本',
        internalUrl: 'http://192.168.1.10:8080/notes',
        order: 1,
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
    views: { 'work:f-1': 'list' },
    preferences: {
      network: 'internal',
      theme: 'graphite-glass',
      spaceId: 'work',
      selectedFolders: { work: 'f-1' },
    },
  };

  const migrated = model.migrateData(legacyV1Data);

  assert.equal(migrated.version, 2, 'Version must be upgraded to 2');
  assert.equal(migrated.spaces.length, 2);
  assert.equal(migrated.folders.length, 1);
  assert.ok(Array.isArray(migrated.groups), 'Groups array initialized');
  assert.equal(migrated.bookmarks.length, 2);

  // Content preservation
  const bm1 = migrated.bookmarks.find(b => b.id === 'bm-legacy-1');
  assert.equal(bm1.name, '楚雄集中管控平台');
  assert.equal(bm1.externalUrl, 'https://chuxiong.test');
  assert.equal(bm1.internalUrl, 'https://chuxiong.test'); // fallback from url
  assert.equal(bm1.groupId, null);

  // Preferences backfill & fallback
  assert.equal(migrated.preferences.theme, 'graphite-glass');
  assert.equal(migrated.preferences.network, 'internal');
  assert.equal(migrated.preferences.folderViews['work:f-1'], 'list');
  const effectiveOpacity = migrated.preferences.panelOpacity ?? DEFAULT_PANEL_OPACITY;
  assert.equal(effectiveOpacity, DEFAULT_PANEL_OPACITY);
  const effectiveBlur = migrated.preferences.glassBlur ?? DEFAULT_GLASS_BLUR;
  assert.equal(effectiveBlur, DEFAULT_GLASS_BLUR);
});

test('S20.1: Migration idempotency: repeatedly migrating already-migrated data produces identical result', () => {
  const initial = model.createInitialData();
  const migratedOnce = model.migrateData(initial);
  const migratedTwice = model.migrateData(migratedOnce);

  assert.deepEqual(migratedOnce, migratedTwice, 'migrateData must be strictly idempotent');
});

test('S20.1: Safety bounds: rejects future unsupported versions (>2) and corrupted objects safely', () => {
  // Future version
  assert.throws(() => {
    model.migrateData({ version: 3, spaces: [{ id: 's', name: 'S' }] });
  }, /数据版本较新/);

  // Missing groups in v2 format throws format error
  assert.throws(() => {
    model.migrateData({ version: 2, spaces: 'invalid' });
  }, /(分组数据格式无效|导航数据格式无效)/);

  // Empty spaces
  assert.throws(() => {
    model.migrateData({ version: 1, spaces: [] });
  }, /导航数据格式无效/);
});

test('S20.1: Hierarchy repair on orphaned entities during migration', () => {
  const corruptData = {
    version: 2,
    spaces: [{ id: 'work', name: '工作' }],
    folders: [
      { id: 'f-valid', spaceId: 'work', name: '有效目录' },
      { id: 'f-orphan', spaceId: 'nonexistent-space', name: '孤立目录' },
    ],
    groups: [
      { id: 'g-valid', spaceId: 'work', folderId: 'f-valid', name: '有效组' },
      { id: 'g-orphan-folder', spaceId: 'work', folderId: 'nonexistent-folder', name: '组目录悬挂' },
    ],
    bookmarks: [
      { id: 'bm-valid', spaceId: 'work', folderId: 'f-valid', groupId: 'g-valid', name: 'B1', externalUrl: 'https://b1.test' },
      { id: 'bm-orphan-group', spaceId: 'work', folderId: 'f-valid', groupId: 'nonexistent-group', name: 'B2', externalUrl: 'https://b2.test' },
    ],
    preferences: {},
  };

  // Orphan folder to nonexistent space throws to protect data
  assert.throws(() => {
    model.migrateData(corruptData);
  }, /文件夹引用了不存在的 Space/);

  // If space is valid but group is orphaned, migrateData safely resets groupId to null
  const fixFolder = {
    ...corruptData,
    folders: [{ id: 'f-valid', spaceId: 'work', name: '有效目录' }],
  };
  const repaired = model.migrateData(fixFolder);
  const bm2 = repaired.bookmarks.find(b => b.id === 'bm-orphan-group');
  assert.equal(bm2.groupId, null, 'Orphaned groupId must be safely reset to null without dropping bookmark');
});

// ============================================================================
// Phase 3: S20.2 — WebDAV Synchronization & Recovery Invariants
// ============================================================================

test('S20.2: extractSyncPayload strictly strips machine-local settings and includes synced preferences', () => {
  const local = model.createInitialData();
  local.preferences.searchEngine = 'bing'; // machine-local
  local.preferences.spaceId = 'work'; // machine-local
  local.preferences.selectedFolders = { work: 'f-1' }; // machine-local
  local.preferences.panelOpacity = 0.88;
  local.preferences.glassBlur = 14;

  const payload = webdav.extractSyncPayload(local, 1730000000000);

  assert.equal(payload.version, 2);
  assert.equal(payload.updatedAt, 1730000000000);
  assert.equal(payload.preferences.searchEngine, undefined, 'searchEngine must not enter WebDAV payload');
  assert.equal(payload.preferences.spaceId, undefined, 'spaceId must not enter WebDAV payload');
  assert.equal(payload.preferences.selectedFolders, undefined, 'selectedFolders must not enter WebDAV payload');
  assert.equal(payload.preferences.panelOpacity, 0.88, 'panelOpacity must be synced');
  assert.equal(payload.preferences.glassBlur, 14, 'glassBlur must be synced');
});

test('S20.2: smartMerge retains local searchEngine machine preference on remote pull', () => {
  const local = model.createInitialData();
  local.preferences.searchEngine = 'google';

  const remote = model.createInitialData();
  const remotePayload = webdav.extractSyncPayload(remote, 2000);

  const merged = webdav.mergeRemoteIntoLocal(local, remotePayload);
  assert.equal(merged.preferences.searchEngine, 'google', 'Local searchEngine must be preserved after pull');
});
