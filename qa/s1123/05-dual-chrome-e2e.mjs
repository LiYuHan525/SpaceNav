import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTestDirUrl, getCredentials } from './auth-helper.mjs';

const scratchDir = 'C:\\Users\\79969\\.gemini\\antigravity-ide\\brain\\4b77c37b-f392-416a-8ab1-04d23dd2ec30\\scratch';
const profileA = path.join(scratchDir, 'chrome-profile-a');
const profileB = path.join(scratchDir, 'chrome-profile-b');
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function connectCDP(port) {
  let attempts = 0;
  while (attempts < 30) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find(p => p.url.includes('127.0.0.1:4174') || p.type === 'page');
      if (page && page.webSocketDebuggerUrl) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = reject;
        });

        let id = 1;
        const callbacks = new Map();
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data);
          if (msg.id && callbacks.has(msg.id)) {
            const cb = callbacks.get(msg.id);
            callbacks.delete(msg.id);
            if (msg.error) cb.reject(new Error(msg.error.message));
            else cb.resolve(msg.result);
          }
        };

        const send = (method, params = {}) => new Promise((resolve, reject) => {
          const msgId = id++;
          callbacks.set(msgId, { resolve, reject });
          ws.send(JSON.stringify({ id: msgId, method, params }));
        });

        const evaluate = async (expression) => {
          const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
          return result.result?.value;
        };

        return {
          evaluate,
          close: () => ws.close(),
        };
      }
    } catch {
      // Browser still booting up
    }
    attempts++;
    await sleep(500);
  }
  throw new Error(`Failed to connect to CDP on port ${port}`);
}

async function launchChrome(profileDir, port) {
  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-sync',
    '--headless=new',
    'http://127.0.0.1:4174/?focus=true',
  ];
  const proc = spawn(chromePath, args, { stdio: 'ignore' });
  return proc;
}

async function waitForSyncStatus(cdp, expectedStatus = 'success', timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const raw = await cdp.evaluate(`localStorage.getItem('spaceNavSyncStatus')`);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed.status === expectedStatus) return parsed;
      } catch {}
    }
    await sleep(500);
  }
  return null;
}

async function runDualChromeE2E() {
  console.log('=== [S11.2.3] Section VI: Two Independent Chrome Profile Clients Acceptance ===\n');
  const creds = getCredentials();
  const testDir = getTestDirUrl();

  console.log('Spawning Chrome Client A (Port 9223) with isolated profile-a...');
  const procA = await launchChrome(profileA, 9223);

  console.log('Spawning Chrome Client B (Port 9224) with isolated profile-b...');
  const procB = await launchChrome(profileB, 9224);

  let cdpA, cdpB;
  try {
    cdpA = await connectCDP(9223);
    console.log('Connected to Chrome Client A via CDP');
    cdpB = await connectCDP(9224);
    console.log('Connected to Chrome Client B via CDP');

    await sleep(2000);

    // 1. Reset & Verify independent local storage
    await cdpA.evaluate(`localStorage.clear();`);
    await cdpB.evaluate(`localStorage.clear();`);
    const storageCheckA = await cdpA.evaluate(`localStorage.getItem('spaceNavWebDavConfig')`);
    const storageCheckB = await cdpB.evaluate(`localStorage.getItem('spaceNavWebDavConfig')`);
    assert.equal(storageCheckA, null);
    assert.equal(storageCheckB, null);
    console.log('1. Both Chrome profiles verified initially empty and isolated.');

    const configObj = {
      serverUrl: testDir,
      username: creds.user,
      password: creds.pass,
      autoSync: true,
    };

    // 2. Configure Client A & Reload
    console.log('\n2. Configuring WebDAV on Client A & reloading to initialize sync...');
    await cdpA.evaluate(`
      localStorage.setItem('spaceNavWebDavConfig', JSON.stringify(${JSON.stringify(configObj)}));
      location.reload();
    `);
    // Reconnect CDP A after reload
    await sleep(2000);
    cdpA.close();
    cdpA = await connectCDP(9223);

    const initialSyncA = await waitForSyncStatus(cdpA, 'success', 10000);
    console.log('   Client A startup sync status:', initialSyncA?.status, initialSyncA?.message);
    assert.ok(initialSyncA, 'Client A initial sync must succeed');

    // 3. Add synthetic bookmark in Client A
    console.log('\n3. Client A adds synthetic bookmark bm-chrome-a-01...');
    await cdpA.evaluate(`
      (() => {
        const raw = localStorage.getItem('spaceNavData');
        const data = JSON.parse(raw);
        const now = Date.now();
        data.bookmarks.push({
          id: 'bm-chrome-a-01',
          spaceId: data.spaces[0].id,
          folderId: null,
          groupId: null,
          name: 'Chrome A Synthetic Bookmark',
          externalUrl: 'https://chrome-a.test',
          order: 999,
          createdAt: now,
          updatedAt: now,
        });
        data.preferences.updatedAt = now;
        localStorage.setItem('spaceNavData', JSON.stringify(data));
        localStorage.removeItem('spaceNavLastSyncTime');
        location.reload();
      })()
    `);

    await sleep(2000);
    cdpA.close();
    cdpA = await connectCDP(9223);

    const syncStatusA = await waitForSyncStatus(cdpA, 'success', 10000);
    console.log('   Client A sync status after add:', syncStatusA?.status, syncStatusA?.message);

    // 4. Configure Client B & Reload to pull from real WebDAV
    console.log('\n4. Configuring WebDAV on Client B & reloading to pull from real WebDAV...');
    await cdpB.evaluate(`
      localStorage.setItem('spaceNavWebDavConfig', JSON.stringify(${JSON.stringify(configObj)}));
      location.reload();
    `);
    await sleep(2000);
    cdpB.close();
    cdpB = await connectCDP(9224);

    const initialSyncB = await waitForSyncStatus(cdpB, 'success', 10000);
    console.log('   Client B startup pull status:', initialSyncB?.status, initialSyncB?.message);

    const bookmarksB = await cdpB.evaluate(`
      (() => {
        const raw = localStorage.getItem('spaceNavData');
        if (!raw) return [];
        return JSON.parse(raw).bookmarks.map(b => b.name);
      })()
    `);
    const hasBmFromA = bookmarksB.includes('Chrome A Synthetic Bookmark');
    console.log('   Client B bookmarks count:', bookmarksB.length);
    console.log('   -> Client B received Chrome A Bookmark:', hasBmFromA);
    assert.ok(hasBmFromA, 'Client B must have received Client A bookmark across real WebDAV');

    // 5. Client B adds synthetic bookmark
    console.log('\n5. Client B adds synthetic bookmark bm-chrome-b-01 and pushes...');
    await cdpB.evaluate(`
      (() => {
        const raw = localStorage.getItem('spaceNavData');
        const data = JSON.parse(raw);
        const now = Date.now();
        data.bookmarks.push({
          id: 'bm-chrome-b-01',
          spaceId: data.spaces[0].id,
          folderId: null,
          groupId: null,
          name: 'Chrome B Synthetic Bookmark',
          externalUrl: 'https://chrome-b.test',
          order: 1000,
          createdAt: now,
          updatedAt: now,
        });
        data.preferences.updatedAt = now;
        localStorage.setItem('spaceNavData', JSON.stringify(data));
        localStorage.removeItem('spaceNavLastSyncTime');
        location.reload();
      })()
    `);

    await sleep(2000);
    cdpB.close();
    cdpB = await connectCDP(9224);

    const syncStatusB = await waitForSyncStatus(cdpB, 'success', 10000);
    console.log('   Client B push status:', syncStatusB?.status, syncStatusB?.message);

    // 6. Client A syncs to receive B modifications
    console.log('\n6. Client A syncs to receive Client B modifications...');
    await cdpA.evaluate(`
      localStorage.removeItem('spaceNavLastSyncTime');
      location.reload();
    `);
    await sleep(2000);
    cdpA.close();
    cdpA = await connectCDP(9223);

    await waitForSyncStatus(cdpA, 'success', 10000);
    const bookmarksA = await cdpA.evaluate(`
      (() => {
        const raw = localStorage.getItem('spaceNavData');
        if (!raw) return [];
        return JSON.parse(raw).bookmarks.map(b => b.name);
      })()
    `);
    const hasBmFromB = bookmarksA.includes('Chrome B Synthetic Bookmark');
    console.log('   Client A bookmarks count:', bookmarksA.length);
    console.log('   -> Client A received Chrome B Bookmark:', hasBmFromB);
    assert.ok(hasBmFromB, 'Client A must have received Client B bookmark across real WebDAV');

    console.log('\n=== Dual Chrome Client Real Synchronization: PASS ===\n');

  } finally {
    if (cdpA) cdpA.close();
    if (cdpB) cdpB.close();
    procA.kill();
    procB.kill();
  }
}

runDualChromeE2E().catch(err => {
  console.error('\nDual Chrome E2E Error:', err);
  process.exit(1);
});
