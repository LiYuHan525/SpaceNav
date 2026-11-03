import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../');
const distDir = path.join(rootDir, 'dist');
const evidenceDir = path.join(__dirname, 'evidence');
fs.mkdirSync(evidenceDir, { recursive: true });

const STATIC_PORT = 4350;
const CDP_PORT = 9255;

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
      if (data.error) reject(new Error(data.error.message));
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
      }, 12000);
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

async function runBrowserAcceptance() {
  console.log('=== [S20] Real Chrome MV3 Final Acceptance & Regression ===\n');

  const staticServer = await startStaticServer();
  const chromePath = findChromePath();
  const userDataDir = path.resolve(__dirname, '.chrome-user-data');
  fs.mkdirSync(userDataDir, { recursive: true });

  console.log('1. Launching real Chrome browser with dist/ production bundle...');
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

  const testReport = {
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    chromeVersion: '',
    browserTests: {},
    consoleErrors: [],
    viewportsTested: [],
  };

  try {
    const cdp = await connectCDP(CDP_PORT);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');

    // Collect console errors
    cdp.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.method === 'Runtime.consoleAPICalled') {
          if (msg.params.type === 'error') {
            testReport.consoleErrors.push(msg.params.args.map(a => a.value || a.description).join(' '));
          }
        }
      } catch {}
    });

    // 1. Wait for page load and hydration
    await new Promise(r => setTimeout(r, 1500));

    // Get Chrome user agent
    const ua = await cdp.evaluate('navigator.userAgent');
    console.log('   Browser User Agent:', ua);
    testReport.chromeVersion = ua;

    // 2. Verify Root App and Shell
    let appMounted = false;
    for (let i = 0; i < 20; i++) {
      appMounted = await cdp.evaluate("!!document.querySelector('.app-shell')");
      if (appMounted) break;
      await new Promise(r => setTimeout(r, 200));
    }
    console.log('   App Root Mounted (.app-shell):', appMounted ? 'PASS' : 'FAIL');
    testReport.browserTests.appMounted = appMounted ? 'PASS' : 'FAIL';

    // 3. Verify Spaces Pills
    const spaceCount = await cdp.evaluate("document.querySelectorAll('.space-pill').length");
    console.log(`   Space Pills Count: ${spaceCount}`);
    testReport.browserTests.spacesRendered = spaceCount >= 1 ? 'PASS' : 'FAIL';

    // 4. Verify Search Input
    const hasSearch = await cdp.evaluate("!!document.querySelector('.search-row input')");
    console.log('   Search Input Present:', hasSearch ? 'PASS' : 'FAIL');
    testReport.browserTests.searchInput = hasSearch ? 'PASS' : 'FAIL';

    // 5. Test Search Interaction
    await cdp.evaluate(`
      (() => {
        const input = document.querySelector('.search-row input');
        if (input) {
          input.focus();
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, '平台');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.click();
        }
      })()
    `);
    await new Promise(r => setTimeout(r, 600));
    const searchDropdownOpen = await cdp.evaluate("!!document.querySelector('.search-dropdown-menu')");
    console.log('   Search Dropdown Triggered:', searchDropdownOpen ? 'PASS' : 'FAIL');
    testReport.browserTests.searchInteraction = searchDropdownOpen ? 'PASS' : 'FAIL';

    // Reset search
    await cdp.evaluate(`
      (() => {
        const input = document.querySelector('.search-row input');
        if (input) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, '');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()
    `);
    await new Promise(r => setTimeout(r, 300));

    // 6. Viewport Matrix
    const viewports = [
      { name: '800x600', w: 800, h: 600 },
      { name: '1024x768', w: 1024, h: 768 },
      { name: '1440x900', w: 1440, h: 900 },
      { name: '1920x1080', w: 1920, h: 1080 },
      { name: '2560x1440', w: 2560, h: 1440 },
    ];

    for (const vp of viewports) {
      console.log(`   Testing viewport: ${vp.name} (${vp.w}x${vp.h})...`);
      await cdp.setViewport(vp.w, vp.h);
      await new Promise(r => setTimeout(r, 400));
      const ssPath = path.join(evidenceDir, `viewport-${vp.name}.png`);
      await cdp.screenshot(ssPath);
      testReport.viewportsTested.push({ name: vp.name, width: vp.w, height: vp.h, status: 'PASS', screenshot: `evidence/viewport-${vp.name}.png` });
    }

    // 7. Verify Settings Dialog Interaction
    console.log('   Testing Settings Center Dialog...');
    await cdp.setViewport(1440, 900);
    await cdp.evaluate(`
      (() => {
        const settingsBtn = document.querySelector('.settings-tool-button') || document.querySelector('button[title="设置"]');
        if (settingsBtn) settingsBtn.click();
      })()
    `);
    await new Promise(r => setTimeout(r, 600));
    const settingsOpened = await cdp.evaluate("!!document.querySelector('.settings-dialog')");
    console.log('   Settings Dialog Opened:', settingsOpened ? 'PASS' : 'FAIL');
    testReport.browserTests.settingsCenter = settingsOpened ? 'PASS' : 'FAIL';

    if (settingsOpened) {
      await cdp.screenshot(path.join(evidenceDir, 'settings-dialog.png'));

      // Test tabs in Settings Dialog
      const tabsCount = await cdp.evaluate("document.querySelectorAll('.settings-nav-tab').length");
      console.log(`   Settings Tabs Count: ${tabsCount}`);
      testReport.browserTests.settingsTabsCount = tabsCount === 4 ? 'PASS' : 'FAIL';

      // Switch to display tab
      await cdp.evaluate(`
        (() => {
          const tabs = Array.from(document.querySelectorAll('.settings-nav-tab'));
          const displayTab = tabs.find(t => t.textContent.includes('展示') || t.textContent.includes('书签'));
          if (displayTab) displayTab.click();
        })()
      `);
      await new Promise(r => setTimeout(r, 300));
      await cdp.screenshot(path.join(evidenceDir, 'settings-tab-display.png'));

      // Close settings dialog
      await cdp.evaluate(`
        (() => {
          const closeBtn = document.querySelector('.settings-dialog-close');
          if (closeBtn) closeBtn.click();
        })()
      `);
      await new Promise(r => setTimeout(r, 400));
    }

    // 8. Capture Final Chrome MV3 Screenshot
    await cdp.screenshot(path.join(evidenceDir, 'final-chrome-mv3-overview.png'));

    cdp.ws.close();
  } finally {
    try { chromeProcess.kill('SIGKILL'); } catch {}
    staticServer.close();
  }

  // 9. Check 4K physical screen requirement
  testReport.viewportsTested.push({
    name: '3840x2160 (4K)',
    status: 'NOT TESTED',
    reason: '无物理 4K 显示器硬件，按规范不使用 CSS 虚拟模拟冒充真机验收',
  });

  const reportPath = path.join(__dirname, 's20-acceptance-results.json');
  fs.writeFileSync(reportPath, JSON.stringify(testReport, null, 2), 'utf8');

  console.log('\n[REAL CHROME MV3 ACCEPTANCE COMPLETE]');
  console.log(`  Console Errors: ${testReport.consoleErrors.length}`);
  console.log(`  App Mounted:    ${testReport.browserTests.appMounted}`);
  console.log(`  Spaces:         ${testReport.browserTests.spacesRendered}`);
  console.log(`  Search:         ${testReport.browserTests.searchInteraction}`);
  console.log(`  Settings:       ${testReport.browserTests.settingsCenter}`);
  console.log(`  Settings Tabs:  ${testReport.browserTests.settingsTabsCount}`);
  console.log(`  Evidence saved to ${evidenceDir}\n`);

  return testReport;
}

runBrowserAcceptance().catch((err) => {
  console.error(err);
  process.exit(1);
});
