import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../../dist');
const outDir = path.resolve(__dirname, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

const PORT = 4322;
const CDP_PORT = 9232;

function startServer() {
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
    server.listen(PORT, '127.0.0.1', () => {
      console.log(`Static server running at http://127.0.0.1:${PORT}`);
      resolve(server);
    });
  });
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

  return { ws, send };
}

function findChromePath() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'chrome';
}

async function run() {
  const server = await startServer();
  const chromePath = findChromePath();
  const userDataDir = path.resolve(__dirname, '.chrome-user-data');

  const chromeProc = spawn(chromePath, [
    `--remote-debugging-port=${CDP_PORT}`,
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--hide-scrollbars',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,900',
    `http://127.0.0.1:${PORT}/index.html`
  ], { stdio: 'ignore' });

  try {
    const { ws, send } = await connectCDP(CDP_PORT);
    console.log('Connected to CDP');

    await send('Page.enable');
    await send('Runtime.enable');
    await send('DOM.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await new Promise(r => setTimeout(r, 1200));

    // 1. Open settings details menu
    await send('Runtime.evaluate', {
      expression: `(() => {
        const details = document.querySelector('.settings-info');
        if (details) details.setAttribute('open', '');
      })()`
    });
    await new Promise(r => setTimeout(r, 400));

    const s1 = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(outDir, 'before_01_settings_dropdown_open.png'), Buffer.from(s1.data, 'base64'));
    console.log('Captured before_01_settings_dropdown_open.png');

    // Close details
    await send('Runtime.evaluate', {
      expression: `(() => {
        const details = document.querySelector('.settings-info');
        if (details) details.removeAttribute('open');
      })()`
    });
    await new Promise(r => setTimeout(r, 200));

    // 2. Open Folder display popover
    await send('Runtime.evaluate', {
      expression: `(() => {
        const btn = document.querySelector('button[aria-label="文件夹展示设置"]');
        if (btn) btn.click();
      })()`
    });
    await new Promise(r => setTimeout(r, 400));
    const s2 = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(outDir, 'before_02_folder_display_popover.png'), Buffer.from(s2.data, 'base64'));
    console.log('Captured before_02_folder_display_popover.png');

    // Click outside or press Esc to close popover
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' });
    await new Promise(r => setTimeout(r, 200));

    // 3. Open Group display popover
    await send('Runtime.evaluate', {
      expression: `(() => {
        const trigger = document.querySelector('.group-menu-trigger');
        if (trigger) {
          trigger.closest('details').setAttribute('open', '');
          const setBtn = trigger.closest('details').querySelector('.group-action-menu button');
          if (setBtn) setBtn.click();
        }
      })()`
    });
    await new Promise(r => setTimeout(r, 400));
    const s3 = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(outDir, 'before_03_group_display_popover.png'), Buffer.from(s3.data, 'base64'));
    console.log('Captured before_03_group_display_popover.png');

    // Press Esc
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' });
    await new Promise(r => setTimeout(r, 200));

    // 4. Open WebDAV Dialog
    await send('Runtime.evaluate', {
      expression: `(() => {
        const btn = document.querySelector('.sync-tool-button');
        if (btn) btn.click();
      })()`
    });
    await new Promise(r => setTimeout(r, 400));
    const s4 = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(outDir, 'before_04_webdav_dialog.png'), Buffer.from(s4.data, 'base64'));
    console.log('Captured before_04_webdav_dialog.png');

    ws.close();
  } finally {
    chromeProc.kill('SIGKILL');
    server.close();
    console.log('Done before screenshots capture.');
  }
}

run().catch(err => {
  console.error('Error running capture:', err);
  process.exit(1);
});
