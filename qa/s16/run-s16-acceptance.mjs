import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../../dist');
const outDir = path.resolve(__dirname, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

const PORT = 4325;
const CDP_PORT = 9235;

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
    const result = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(filePath, Buffer.from(result.data, 'base64'));
  };

  return { ws, send, evaluate, setViewport, screenshot };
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
  const chromeUserData = path.resolve(__dirname, '.chrome-user-data');
  fs.mkdirSync(chromeUserData, { recursive: true });

  const chromePath = findChromePath();
  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${chromeUserData}`,
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `http://127.0.0.1:${PORT}/index.html`,
  ];

  console.log('Launching Chrome for S16 acceptance...');
  const chromeProc = spawn(chromePath, chromeArgs, { stdio: 'ignore' });

  try {
    const cdp = await connectCDP(CDP_PORT);
    console.log('Connected to CDP. Initializing harness...');

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await cdp.setViewport(1440, 900);
    await new Promise(r => setTimeout(r, 1000));

    // Seed fixture data
    const fixturePath = path.resolve(__dirname, '../s152/fixture.json');
    let fixtureData = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

    await cdp.evaluate(`localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(fixtureData))})`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await new Promise(r => setTimeout(r, 1200));

    // 1. Open Settings Center from header gear button
    await cdp.evaluate(`(() => {
      const btn = document.querySelector('.settings-tool-button');
      if (btn) btn.click();
    })()`);
    await new Promise(r => setTimeout(r, 500));

    await cdp.screenshot(path.join(outDir, '01_settings_overview_appearance.png'));
    console.log('1. Captured 01_settings_overview_appearance.png');

    // 2. Switch to '书签显示' (display) tab
    await cdp.evaluate(`(() => {
      const tabs = Array.from(document.querySelectorAll('.settings-nav-tab'));
      const displayTab = tabs.find(t => t.textContent.includes('书签显示'));
      if (displayTab) displayTab.click();
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '02_settings_display_tab_folder.png'));
    console.log('2. Captured 02_settings_display_tab_folder.png');

    // 3. Switch scope in display tab to '全局默认'
    await cdp.evaluate(`(() => {
      const scopeBtns = Array.from(document.querySelectorAll('.display-scope-btn'));
      const globalBtn = scopeBtns.find(b => b.textContent.includes('全局默认'));
      if (globalBtn) globalBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '03_settings_display_tab_global.png'));
    console.log('3. Captured 03_settings_display_tab_global.png');

    // 4. Switch to '搜索' (search) tab
    await cdp.evaluate(`(() => {
      const tabs = Array.from(document.querySelectorAll('.settings-nav-tab'));
      const searchTab = tabs.find(t => t.textContent.includes('搜索'));
      if (searchTab) searchTab.click();
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '04_settings_search_tab.png'));
    console.log('4. Captured 04_settings_search_tab.png');

    // 5. Switch to '数据与同步' (sync) tab
    await cdp.evaluate(`(() => {
      const tabs = Array.from(document.querySelectorAll('.settings-nav-tab'));
      const syncTab = tabs.find(t => t.textContent.includes('数据与同步'));
      if (syncTab) syncTab.click();
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '05_settings_sync_tab.png'));
    console.log('5. Captured 05_settings_sync_tab.png');

    // 6. Responsive 800px narrow viewport check
    await cdp.setViewport(800, 900);
    await new Promise(r => setTimeout(r, 500));

    await cdp.screenshot(path.join(outDir, '06_narrow_800px.png'));
    console.log('6. Captured 06_narrow_800px.png');

    // Restore viewport to 1440x900
    await cdp.setViewport(1440, 900);
    await new Promise(r => setTimeout(r, 300));

    // 7. Dark theme check (Graphite-glass)
    await cdp.evaluate(`(() => {
      document.documentElement.dataset.theme = 'graphite-glass';
      const tabs = Array.from(document.querySelectorAll('.settings-nav-tab'));
      const appTab = tabs.find(t => t.textContent.includes('外观'));
      if (appTab) appTab.click();
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '07_dark_theme_graphite.png'));
    console.log('7. Captured 07_dark_theme_graphite.png');

    // 8. Light theme check (Warm-gray)
    await cdp.evaluate(`(() => {
      document.documentElement.dataset.theme = 'warm-gray';
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '08_light_theme_warm_gray.png'));
    console.log('8. Captured 08_light_theme_warm_gray.png');

    // 9. Custom wallpaper with panel opacity & blur test
    await cdp.evaluate(`(() => {
      document.documentElement.dataset.theme = 'ocean-glass';
      const root = document.documentElement;
      const customSvg = \`url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1920' height='1080'><defs><linearGradient id='g' x1='0%' y1='0%' x2='100%' y2='100%'><stop offset='0%' stop-color='%231e3a8a'/><stop offset='50%' stop-color='%230f766e'/><stop offset='100%' stop-color='%230369a1'/></linearGradient></defs><rect width='100%' height='100%' fill='url(%23g)'/><circle cx='500' cy='350' r='200' fill='%2338bdf8' opacity='0.7'/></svg>")\`;
      root.style.setProperty('--app-bg-custom', customSvg);
      root.dataset.wallpaper = 'true';
      root.dataset.wallpaperFit = 'cover';
      root.style.setProperty('--panel-opacity', '0.75');
      root.style.setProperty('--panel-glass-blur', '8px');
    })()`);
    await new Promise(r => setTimeout(r, 400));

    await cdp.screenshot(path.join(outDir, '09_custom_wallpaper.png'));
    console.log('9. Captured 09_custom_wallpaper.png');

    // Close settings dialog via Esc
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' });
    await new Promise(r => setTimeout(r, 300));

    // 10. Context Entry Point: Folder toolbar slider icon
    await cdp.evaluate(`(() => {
      const folderBtn = document.querySelector('button[aria-label="文件夹展示设置"]');
      if (folderBtn) folderBtn.click();
    })()`);
    await new Promise(r => setTimeout(r, 500));

    await cdp.screenshot(path.join(outDir, '10_context_entry_folder.png'));
    console.log('10. Captured 10_context_entry_folder.png');

    // Close settings dialog
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' });
    await new Promise(r => setTimeout(r, 300));

    // 11. Context Entry Point: Group ⋯ menu "展示设置…"
    await cdp.evaluate(`(() => {
      const trigger = document.querySelector('.group-menu-trigger');
      if (trigger) {
        trigger.closest('details').setAttribute('open', '');
        const btn = trigger.closest('details').querySelector('.group-action-menu button');
        if (btn) btn.click();
      }
    })()`);
    await new Promise(r => setTimeout(r, 500));

    await cdp.screenshot(path.join(outDir, '11_context_entry_group.png'));
    console.log('11. Captured 11_context_entry_group.png');

    cdp.ws.close();
  } finally {
    chromeProc.kill('SIGKILL');
    server.close();
    console.log('Acceptance run complete.');
  }
}

run().catch(err => {
  console.error('Error running S16 acceptance:', err);
  process.exit(1);
});
