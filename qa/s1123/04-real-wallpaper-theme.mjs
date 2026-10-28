import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getTestDirUrl, getCredentials, assertSafeUrl } from './auth-helper.mjs';
import * as model from '../../.test-build/model.js';
import * as webdav from '../../.test-build/webdav.js';
import * as wallpaperSync from '../../.test-build/wallpaperSync.js';
import * as wallpaperModel from '../../.test-build/wallpaperModel.js';

// Setup image decoder shim for Node runtime
if (!globalThis.createImageBitmap) {
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
}

function getClientConfig() {
  const creds = getCredentials();
  return {
    serverUrl: getTestDirUrl(),
    username: creds.user,
    password: creds.pass,
    autoSync: true,
  };
}

async function runThemeAndWallpaperTests() {
  console.log('=== [S11.2.3] Section IX: Real Theme & Wallpaper Synchronization Acceptance ===\n');
  const config = getClientConfig();
  console.log('WebDAV Endpoint for Assets:', config.serverUrl);

  const reportResults = {};

  // --------------------------------------------------------------------------
  // 1. Theme Synchronization & Local SearchEngine Isolation
  // --------------------------------------------------------------------------
  console.log('--- 1. Theme Switch & SearchEngine Isolation ---');
  let dataA = model.createInitialData();
  dataA.preferences.searchEngine = 'bing';
  dataA.preferences.theme = 'ocean-glass';
  dataA.preferences.themeUpdatedAt = Date.now();
  dataA.preferences.updatedAt = Date.now();

  let dataB = model.createInitialData();
  dataB.preferences.searchEngine = 'google';
  dataB.preferences.theme = 'warm-gray';
  dataB.preferences.themeUpdatedAt = Date.now() - 10000;
  dataB.preferences.updatedAt = Date.now() - 10000;

  // A pushes ocean-glass
  console.log('  1.1 Client A sets theme: ocean-glass (searchEngine: bing) and pushes...');
  const pushResA = await webdav.syncWebDav(config, dataA, { mode: 'push' });
  assert.equal(pushResA.status, 'success');

  // B pulls from WebDAV
  console.log('  1.2 Client B syncs and verifies theme update...');
  const syncResB = await webdav.syncWebDav(config, dataB, { mode: 'auto' });
  dataB = webdav.reconcileSyncResult(dataB, syncResB.mergedData || dataB);

  assert.equal(dataB.preferences.theme, 'ocean-glass', 'B must receive theme ocean-glass from A');
  assert.equal(dataB.preferences.searchEngine, 'google', 'B searchEngine must remain local (google)');
  console.log('      Client B theme is now:', dataB.preferences.theme, '| searchEngine:', dataB.preferences.searchEngine);

  // B switches to graphite-glass
  console.log('  1.3 Client B sets theme: graphite-glass and syncs...');
  dataB.preferences.theme = 'graphite-glass';
  dataB.preferences.themeUpdatedAt = Date.now();
  dataB.preferences.updatedAt = Date.now();
  await webdav.syncWebDav(config, dataB, { mode: 'auto' });

  // A syncs
  console.log('  1.4 Client A syncs to receive theme update...');
  const syncResA = await webdav.syncWebDav(config, dataA, { mode: 'auto' });
  dataA = webdav.reconcileSyncResult(dataA, syncResA.mergedData || dataA);
  assert.equal(dataA.preferences.theme, 'graphite-glass', 'A must receive theme graphite-glass from B');
  assert.equal(dataA.preferences.searchEngine, 'bing', 'A searchEngine must remain local (bing)');
  console.log('      Client A theme is now:', dataA.preferences.theme, '| searchEngine:', dataA.preferences.searchEngine);

  // A modifies display settings (columns & density)
  console.log('  1.5 Client A modifies display density and columns...');
  dataA.preferences.globalListDensity = 'compact';
  dataA.preferences.globalListColumns = 3;
  dataA.preferences.displayUpdatedAt = Date.now();
  dataA.preferences.updatedAt = Date.now();
  await webdav.syncWebDav(config, dataA, { mode: 'auto' });

  // B syncs
  const syncResB2 = await webdav.syncWebDav(config, dataB, { mode: 'auto' });
  dataB = webdav.reconcileSyncResult(dataB, syncResB2.mergedData || dataB);
  assert.equal(dataB.preferences.globalListDensity, 'compact');
  assert.equal(dataB.preferences.globalListColumns, 3);
  console.log('      Client B display settings matched: compact, 3 columns');
  console.log('  -> Theme & Preference Synchronization: PASS\n');
  reportResults.themeAndPreferences = 'PASS';

  // --------------------------------------------------------------------------
  // 2. Wallpaper Binary Upload, Download & Byte-for-Byte SHA-256 Integrity
  // --------------------------------------------------------------------------
  console.log('--- 2. Real Wallpaper Binary Upload, Download & SHA-256 Verification ---');

  const testImages = [
    {
      type: 'JPEG',
      mime: 'image/jpeg',
      ext: 'jpg',
      bytes: Buffer.from('ffd8ffe000104a46494600010101004800480000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffc0000b080001000101011100ffc4001f0000010501010101010100000000000000000102030405060708090a0bffda0008010100003f007f00ffd9', 'hex'),
    },
    {
      type: 'PNG',
      mime: 'image/png',
      ext: 'png',
      bytes: Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082', 'hex'),
    },
    {
      type: 'WebP',
      mime: 'image/webp',
      ext: 'webp',
      bytes: Buffer.from('524946461a000000574542505650384c0d0000002f00000010071011118888fe0700', 'hex'),
    },
  ];

  for (const img of testImages) {
    const originalHash = createHash('sha256').update(img.bytes).digest('hex');
    const ref = {
      id: originalHash,
      version: originalHash,
      file: `assets/wallpapers/wallpaper-${originalHash}.${img.ext}`,
      mime: img.mime,
      sha256: originalHash,
      size: img.bytes.length,
    };
    const uploadBlob = new Blob([img.bytes], { type: img.mime });

    console.log(`  2.${testImages.indexOf(img) + 1} Testing ${img.type} [SHA-256: ${originalHash.slice(0, 16)}... | Size: ${img.bytes.length} bytes]`);

    // Upload
    console.log(`      Uploading ${img.type} to real WebDAV...`);
    await wallpaperSync.uploadWallpaper(config, ref, uploadBlob);
    console.log(`      Upload succeeded.`);

    // Download
    console.log(`      Downloading ${img.type} from real WebDAV...`);
    const downloadedBlob = await wallpaperSync.downloadWallpaper(config, ref);
    const downloadedBuffer = Buffer.from(await downloadedBlob.arrayBuffer());
    const downloadedHash = createHash('sha256').update(downloadedBuffer).digest('hex');

    assert.equal(downloadedHash, originalHash, `${img.type} downloaded hash must match original byte-for-byte`);
    assert.equal(downloadedBuffer.length, img.bytes.length, `${img.type} size must match exactly (no compression or transcoding)`);
    console.log(`      Downloaded bytes verified! SHA-256 match: TRUE (No transcoding/compression)`);
  }
  console.log('  -> Wallpaper Formats (JPEG, PNG, WebP) Binary Transfer: PASS\n');
  reportResults.wallpaperBinaryIntegrity = 'PASS';

  // --------------------------------------------------------------------------
  // 3. Wallpaper Publication Proof Guard (Pre-upload Isolation)
  // --------------------------------------------------------------------------
  console.log('--- 3. Wallpaper Publication Proof Guard ---');
  // Verify that an unconfirmed/failed asset is never published to remote JSON
  const validHex64 = 'a'.repeat(64);
  const dummyPendingAsset = {
    id: validHex64,
    version: validHex64,
    file: `assets/wallpapers/wallpaper-${validHex64}.png`,
    mime: 'image/png',
  };

  const localStateWithPending = {
    ...dataA,
    preferences: {
      ...dataA.preferences,
      wallpaper: {
        enabled: true,
        asset: dummyPendingAsset,
        blur: 10,
        brightness: 80,
      },
      // Note: wallpaperPublished is NOT set because upload hasn't succeeded!
    },
  };

  const extractedPayload = webdav.extractSyncPayload(localStateWithPending);
  assert.equal(
    extractedPayload.preferences.wallpaper,
    undefined,
    'Unpublished wallpaper asset MUST NOT be published in extracted remote sync payload',
  );
  console.log('  3.1 Unconfirmed wallpaper omitted from remote payload: PASS (Publication Proof Guard)');

  // Now simulate successful publication
  const confirmedAsset = testImages[0];
  const confirmedHash = createHash('sha256').update(confirmedAsset.bytes).digest('hex');
  const confirmedRef = {
    id: confirmedHash,
    version: confirmedHash,
    file: `assets/wallpapers/wallpaper-${confirmedHash}.jpg`,
    mime: confirmedAsset.mime,
  };

  const confirmedSettings = {
    enabled: true,
    asset: confirmedRef,
    blur: 15,
    brightness: 0.9,
    overlay: 0.3,
    updatedAt: 100,
  };

  const localStateConfirmed = {
    ...dataA,
    preferences: {
      ...dataA.preferences,
      wallpaper: confirmedSettings,
      wallpaperPublished: confirmedSettings, // Proof acquired!
    },
  };

  const confirmedPayload = webdav.extractSyncPayload(localStateConfirmed);
  assert.ok(confirmedPayload.preferences.wallpaper, 'Confirmed wallpaper must be published in payload');
  assert.equal(confirmedPayload.preferences.wallpaper.asset.id, confirmedHash);
  console.log('  3.2 Confirmed wallpaper included in remote payload after proof: PASS');
  console.log('  -> Publication Proof Guard: PASS\n');
  reportResults.publicationProofGuard = 'PASS';

  console.log('=== Theme & Wallpaper Synchronization Acceptance Completed Successfully ===\n');
  return reportResults;
}

runThemeAndWallpaperTests().catch(err => {
  console.error('\nTheme/Wallpaper Fatal Error:', err);
  process.exit(1);
});
