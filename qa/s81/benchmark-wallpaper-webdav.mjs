import { connectCDP } from '../s73/cdp-helper.mjs';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runWallpaperWebDavBenchmark() {
  console.log('Connecting to Chrome CDP...');
  const cdp = await connectCDP();

  const results = {
    timestamp: new Date().toISOString(),
    wallpaper: {},
    webdav: {},
  };

  // 1. Benchmark IndexedDB write & read latency for 1080p and 4K Blobs
  console.log('\n--- 1. Measuring IndexedDB Wallpaper Read/Write Latency ---');
  const idbStats = await cdp.evaluate(`
    (async () => {
      // Helper to open IndexedDB
      const openDB = () => new Promise((resolve, reject) => {
        const req = indexedDB.open('spacenav_wallpapers', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('blobs')) {
            req.result.createObjectStore('blobs', { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

      const db = await openDB();

      // Create 1080p dummy blob (~500KB) and 4K dummy blob (~3.5MB)
      const blob1080 = new Blob([new Uint8Array(500 * 1024).fill(123)], { type: 'image/jpeg' });
      const blob4k = new Blob([new Uint8Array(3500 * 1024).fill(210)], { type: 'image/jpeg' });

      // Measure 1080p Write & Read
      let t0 = performance.now();
      await new Promise((res, rej) => {
        const tx = db.transaction('blobs', 'readwrite');
        tx.objectStore('blobs').put({ key: 'test_1080', blob: blob1080, updatedAt: Date.now() });
        tx.oncomplete = res;
        tx.onerror = rej;
      });
      const write1080Ms = performance.now() - t0;

      t0 = performance.now();
      const read1080Blob = await new Promise((res, rej) => {
        const tx = db.transaction('blobs', 'readonly');
        const req = tx.objectStore('blobs').get('test_1080');
        req.onsuccess = () => res(req.result?.blob);
        req.onerror = rej;
      });
      const read1080Ms = performance.now() - t0;

      // Measure 4K Write & Read
      t0 = performance.now();
      await new Promise((res, rej) => {
        const tx = db.transaction('blobs', 'readwrite');
        tx.objectStore('blobs').put({ key: 'test_4k', blob: blob4k, updatedAt: Date.now() });
        tx.oncomplete = res;
        tx.onerror = rej;
      });
      const write4kMs = performance.now() - t0;

      t0 = performance.now();
      const read4kBlob = await new Promise((res, rej) => {
        const tx = db.transaction('blobs', 'readonly');
        const req = tx.objectStore('blobs').get('test_4k');
        req.onsuccess = () => res(req.result?.blob);
        req.onerror = rej;
      });
      const read4kMs = performance.now() - t0;

      // Cleanup test keys
      await new Promise((res) => {
        const tx = db.transaction('blobs', 'readwrite');
        tx.objectStore('blobs').delete('test_1080');
        tx.objectStore('blobs').delete('test_4k');
        tx.oncomplete = res;
      });

      return {
        write1080Ms: +write1080Ms.toFixed(2),
        read1080Ms: +read1080Ms.toFixed(2),
        write4kMs: +write4kMs.toFixed(2),
        read4kMs: +read4kMs.toFixed(2),
      };
    })()
  `);
  results.wallpaper = idbStats;
  console.log('IndexedDB wallpaper read/write benchmarks:', results.wallpaper);

  // 2. WebDAV Sync Analysis
  console.log('\n--- 2. Analyzing WebDAV AutoSync Behavior ---');
  const webdavConfig = await cdp.evaluate(`
    (() => {
      const cfg = localStorage.getItem('spacenav_webdav_config');
      const syncStatus = localStorage.getItem('spacenav_sync_status');
      const lastSync = localStorage.getItem('spacenav_last_sync_time');
      return { cfg, syncStatus, lastSync };
    })()
  `);
  results.webdav.configState = webdavConfig;
  console.log('WebDAV local state:', results.webdav.configState);

  // Save results
  const outFile = path.join(__dirname, 'wallpaper-webdav-results.json');
  writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nResults saved to: ${outFile}`);

  cdp.close();
}

runWallpaperWebDavBenchmark().catch(console.error);
