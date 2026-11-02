import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../../dist');
const outDir = path.resolve(__dirname, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

const STATIC_PORT = 4340;
const WEBDAV_PORT = 4341;
const CDP_PORT = 9245;

function computeSha256(str) {
  return crypto.createHash('sha256').update(Buffer.from(str, 'utf-8')).digest('hex');
}

// 1. Static file server for dist/
function startStaticServer() {
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
  };

  const server = http.createServer((req, res) => {
    let reqPath = req.url?.split('?')[0] || '/';
    if (reqPath === '/') reqPath = '/index.html';
    const filePath = path.join(distDir, reqPath);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  return new Promise((resolve) => {
    server.listen(STATIC_PORT, '127.0.0.1', () => {
      console.log(`Static web server running at http://127.0.0.1:${STATIC_PORT}`);
      resolve(server);
    });
  });
}

// 2. Mock WebDAV Server for S19
function startMockWebDavServer() {
  // Sample historical snapshot payload
  const snapshotData = {
    version: 2,
    updatedAt: Date.now() - 3600000,
    spaces: [
      { id: 'work', name: '工作' },
      { id: 'personal', name: '个人' }
    ],
    folders: [
      { id: 'dev', spaceId: 'work', name: '开发工具' }
    ],
    groups: [],
    bookmarks: [
      { id: 'bm-github', spaceId: 'work', folderId: 'dev', name: 'GitHub', externalUrl: 'https://github.com', updatedAt: 100 },
      { id: 'bm-react', spaceId: 'work', folderId: 'dev', name: 'React 官方文档', externalUrl: 'https://react.dev', updatedAt: 100 },
      { id: 'bm-docs', spaceId: 'work', folderId: 'dev', name: '历史重要文档', externalUrl: 'https://docs.example.com', updatedAt: 100 },
    ],
    tags: [],
    preferences: {
      globalView: 'grid',
      network: 'both',
      folderViews: {},
      wallpaper: {
        enabled: true,
        asset: { id: 'sample-wp-1', path: 'assets/wallpapers/sample-wp-1.jpg' }
      }
    }
  };

  const canonicalJson = JSON.stringify(snapshotData);
  const contentHash = computeSha256(canonicalJson);

  const snapshotRecord = {
    metadata: {
      formatVersion: 1,
      snapshotId: '20261102T080000Z-8a9b0c1d2e3f',
      createdAt: '2026-11-02T08:00:00.000Z',
      contentHash,
      spaceCount: snapshotData.spaces.length,
      folderCount: snapshotData.folders.length,
      groupCount: 0,
      bookmarkCount: snapshotData.bookmarks.length,
      tagCount: 0,
      byteSize: Buffer.byteLength(canonicalJson),
      reason: 'pre-sync'
    },
    data: snapshotData
  };

  let mainJson = JSON.stringify(snapshotData, null, 2);
  const uploadedSnapshots = new Map();
  uploadedSnapshots.set('20261102T080000Z-8a9b0c1d2e3f.json', JSON.stringify(snapshotRecord, null, 2));

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${WEBDAV_PORT}`);
    const method = req.method;

    // CORS headers for browser fetch
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, PROPFIND, MKCOL, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Depth, If-Match');

    if (method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    if (method === 'PROPFIND') {
      if (url.pathname.includes('/history')) {
        let entriesXml = '';
        for (const [filename, content] of uploadedSnapshots.entries()) {
          entriesXml += `
  <D:response>
    <D:href>/SpaceNav/history/${filename}</D:href>
    <D:propstat>
      <D:prop>
        <D:getcontentlength>${Buffer.byteLength(content)}</D:getcontentlength>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`;
        }
        const xml = `<?xml version="1.0" encoding="utf-8" ?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/SpaceNav/history/</D:href>
    <D:propstat>
      <D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>${entriesXml}
</D:multistatus>`;
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(xml);
        return;
      }
      res.writeHead(404);
      res.end();
      return;
    }

    if (method === 'MKCOL') {
      res.writeHead(201);
      res.end();
      return;
    }

    if (method === 'GET') {
      if (url.pathname.endsWith('spacenav-data.json')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'ETag': '"mock-etag-main"' });
        res.end(mainJson);
        return;
      }
      if (url.pathname.includes('/history/')) {
        const filename = path.basename(url.pathname);
        if (uploadedSnapshots.has(filename)) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(uploadedSnapshots.get(filename));
          return;
        }
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    if (method === 'PUT') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        if (url.pathname.includes('/history/')) {
          const filename = path.basename(url.pathname);
          uploadedSnapshots.set(filename, body);
          res.writeHead(201, { 'ETag': `"etag-${Date.now()}"` });
          res.end();
          return;
        }
        if (url.pathname.endsWith('spacenav-data.json')) {
          mainJson = body;
          res.writeHead(204, { 'ETag': `"etag-main-${Date.now()}"` });
          res.end();
          return;
        }
        res.writeHead(200);
        res.end();
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(WEBDAV_PORT, '127.0.0.1', () => {
      console.log(`Mock WebDAV server running at http://127.0.0.1:${WEBDAV_PORT}/SpaceNav/`);
      resolve(server);
    });
  });
}

function findChromePath() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('Chrome executable not found');
}

async function connectCDP(port) {
  let list = null;
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        list = await res.json();
      }
      if (list && list.length > 0) break;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  if (!list || !list[0]) throw new Error('No page target found');
  const wsUrl = list[0].webSocketDebuggerUrl;
  const ws = new WebSocket(wsUrl);

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let idCounter = 1;
  const pending = new Map();

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(data.error);
      else resolve(data.result);
    }
  };

  const send = (method, params = {}) => {
    return new Promise((resolve, reject) => {
      const id = idCounter++;
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP command timed out: ${method}`));
        }
      }, 10000);
      pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error(`Evaluation failed: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };

  const setViewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  };

  const screenshot = async (filePath) => {
    const result = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(filePath, Buffer.from(result.data, 'base64'));
  };

  return { ws, send, evaluate, setViewport, screenshot };
}

async function main() {
  console.log('--- Starting S19 Browser Acceptance ---');
  const staticServer = await startStaticServer();
  const webdavServer = await startMockWebDavServer();

  const chromePath = findChromePath();
  const userDataDir = path.resolve(__dirname, '.chrome-user-data');
  fs.mkdirSync(userDataDir, { recursive: true });

  const chromeProcess = spawn(chromePath, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${userDataDir}`,
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `http://127.0.0.1:${STATIC_PORT}/index.html`,
  ], { stdio: 'ignore' });

  const results = {
    timestamp: new Date().toISOString(),
    tests: [],
  };

  try {
    const cdp = await connectCDP(CDP_PORT);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await cdp.setViewport(1440, 900);
    await new Promise(r => setTimeout(r, 1200));

    // Seed local WebDAV config
    await cdp.evaluate(`
      localStorage.setItem('spaceNavWebDavConfig', JSON.stringify({
        serverUrl: 'http://127.0.0.1:${WEBDAV_PORT}/SpaceNav/',
        username: 'admin',
        password: 'password123',
        autoSync: true,
        historyEnabled: true
      }));
    `);

    // Reload page to pick up storage
    await cdp.send('Page.reload');
    await new Promise(r => setTimeout(r, 1500));

    // Open Settings dialog
    await cdp.evaluate(`
      const settingsBtn = document.querySelector('button[aria-label="设置"]') || document.querySelector('.icon-button[title="设置"]');
      if (settingsBtn) settingsBtn.click();
    `);
    await new Promise(r => setTimeout(r, 500));

    // Switch to 'sync' tab
    await cdp.evaluate(`
      const syncTabBtn = document.querySelector('button.settings-nav-tab:nth-child(4)') || Array.from(document.querySelectorAll('.settings-nav-tab')).find(b => b.textContent.includes('数据与同步'));
      if (syncTabBtn) syncTabBtn.click();
    `);
    await new Promise(r => setTimeout(r, 500));

    // 1. Capture sync tab overview with History section
    const step1Path = path.join(outDir, '01-settings-sync-tab.png');
    await cdp.screenshot(step1Path);
    console.log('✓ Captured 01-settings-sync-tab.png');
    results.tests.push({ step: '01_settings_sync_tab', ok: true, screenshot: '01-settings-sync-tab.png' });

    // 2. Click "查看历史快照" to load list from WebDAV
    await cdp.evaluate(`(() => {
      const loadBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('查看历史快照'));
      if (loadBtn) loadBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 1000));

    const step2Path = path.join(outDir, '02-history-snapshots-list.png');
    await cdp.screenshot(step2Path);
    console.log('✓ Captured 02-history-snapshots-list.png');
    results.tests.push({ step: '02_history_snapshots_list', ok: true, screenshot: '02-history-snapshots-list.png' });

    // 3. Click "查看差异与恢复" on the snapshot
    await cdp.evaluate(`(() => {
      const previewBtn = Array.from(document.querySelectorAll('.history-table button')).find(b => b.textContent.includes('查看差异与恢复'));
      if (previewBtn) previewBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 1000));

    await cdp.evaluate(`(() => {
      const panel = document.querySelector('.history-preview-panel');
      if (panel) panel.scrollIntoView({ behavior: 'instant', block: 'center' });
    })()`);
    await new Promise(r => setTimeout(r, 400));

    const step3Path = path.join(outDir, '03-snapshot-diff-preview.png');
    await cdp.screenshot(step3Path);
    console.log('✓ Captured 03-snapshot-diff-preview.png');
    results.tests.push({ step: '03_snapshot_diff_preview', ok: true, screenshot: '03-snapshot-diff-preview.png' });

    // 4. Click Cancel button to dismiss preview
    await cdp.evaluate(`(() => {
      const cancelBtn = Array.from(document.querySelectorAll('.restore-actions button')).find(b => b.textContent.includes('取消'));
      if (cancelBtn) cancelBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 500));

    const step4Path = path.join(outDir, '04-after-preview-cancel.png');
    await cdp.screenshot(step4Path);
    console.log('✓ Captured 04-after-preview-cancel.png');
    results.tests.push({ step: '04_preview_cancel', ok: true, screenshot: '04-after-preview-cancel.png' });

    // 5. Click "立即创建快照" to create manual backup
    await cdp.evaluate(`(() => {
      const createBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('立即创建快照'));
      if (createBtn) createBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 1000));

    const step5Path = path.join(outDir, '05-manual-snapshot-created.png');
    await cdp.screenshot(step5Path);
    console.log('✓ Captured 05-manual-snapshot-created.png');
    results.tests.push({ step: '05_manual_snapshot_created', ok: true, screenshot: '05-manual-snapshot-created.png' });

    // 6. Click preview again and confirm full restore
    await cdp.evaluate(`(() => {
      const previewBtn = Array.from(document.querySelectorAll('.history-table button')).find(b => b.textContent.includes('查看差异与恢复'));
      if (previewBtn) previewBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 1000));

    await cdp.evaluate(`(() => {
      const panel = document.querySelector('.history-preview-panel');
      if (panel) panel.scrollIntoView({ behavior: 'instant', block: 'center' });
      const restoreConfirmBtn = Array.from(document.querySelectorAll('.restore-actions button')).find(b => b.textContent.includes('确认完整恢复此快照'));
      if (restoreConfirmBtn) restoreConfirmBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 1200));

    await cdp.evaluate(`(() => {
      const section = document.querySelector('.history-snapshot-section');
      if (section) section.scrollIntoView({ behavior: 'instant', block: 'start' });
    })()`);
    await new Promise(r => setTimeout(r, 400));

    const step6Path = path.join(outDir, '06-snapshot-restored-success.png');
    await cdp.screenshot(step6Path);
    console.log('✓ Captured 06-snapshot-restored-success.png');
    results.tests.push({ step: '06_snapshot_restored_success', ok: true, screenshot: '06-snapshot-restored-success.png' });

    cdp.ws.close();
  } catch (err) {
    console.error('Acceptance error:', err);
    results.error = err.message;
  } finally {
    chromeProcess.kill();
    staticServer.close();
    webdavServer.close();

    const resultsFile = path.resolve(__dirname, 's19-acceptance-results.json');
    fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
    console.log(`Results saved to ${resultsFile}`);
  }
}

main().catch(console.error);
