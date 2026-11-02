import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateSyntheticDataset } from './synthetic-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../../dist');
const outDir = path.resolve(__dirname, 'evidence');
fs.mkdirSync(outDir, { recursive: true });

const PORT = 4326;
const CDP_PORT = 9246;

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

async function connectCDP(port, targetFilter) {
  let list = null;
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        list = await res.json();
      }
      if (list && list.length > 0) {
        const match = targetFilter ? list.find(targetFilter) : list[0];
        if (match) break;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  const target = targetFilter ? list?.find(targetFilter) : list?.[0];
  if (!target) throw new Error('No page target found');
  const wsUrl = target.webSocketDebuggerUrl;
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
      }, 15000);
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

  return { ws, send, evaluate, setViewport, close: () => ws.close() };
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

function launchChrome(userDataDir, port, url = `http://127.0.0.1:${PORT}/index.html`) {
  const chromePath = findChromePath();
  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    url,
  ];
  return spawn(chromePath, chromeArgs, { stdio: 'ignore' });
}

export async function runBrowserBenchmarkSuite() {
  console.log('=== [S18.0] Browser Startup & Rendering Benchmark Suite ===\n');
  const server = await startServer();
  const userDataDir = path.resolve(__dirname, '.chrome-user-data');
  fs.mkdirSync(userDataDir, { recursive: true });

  const finalReport = {
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      timestamp: new Date().toISOString()
    },
    startup: {},
    rendering: {},
    glassMaterials: {},
    storageIO: {},
    concurrency: {}
  };

  let chromeProc = null;

  try {
    // -------------------------------------------------------------
    // Part 1: Startup Benchmarks across 100, 500, 1000, 3000
    // -------------------------------------------------------------
    console.log('--- 1. Measuring Startup Performance (Cold, Warm, Cache Hit, Cache Miss) ---');
    for (const count of [100, 500, 1000, 3000]) {
      console.log(`\nTesting dataset: ${count} bookmarks...`);
      const dataset = generateSyntheticDataset(count);

      // A. Cold start: kill browser, start fresh with pre-seeded data in localStorage
      const coldTimes = [];
      for (let trial = 0; trial < 3; trial++) {
        // Prepare profile directory with Local Storage
        if (chromeProc) {
          chromeProc.kill();
          await new Promise(r => setTimeout(r, 600));
        }
        chromeProc = launchChrome(userDataDir, CDP_PORT);
        const cdp = await connectCDP(CDP_PORT, t => t.url.includes(`${PORT}`));
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.setViewport(1440, 900);

        // Seed data and reload to measure fresh startup
        await cdp.evaluate(`localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(dataset))});`);
        await cdp.send('Page.reload', { ignoreCache: true });

        // Wait until loaded
        await new Promise(r => setTimeout(r, 1000));
        const perf = await cdp.evaluate(`(() => {
          const nav = performance.getEntriesByType('navigation')[0];
          const fcp = performance.getEntriesByName('first-contentful-paint')[0];
          const domCount = document.querySelectorAll('*').length;
          const bookmarkCards = document.querySelectorAll('.bookmark-item').length;
          return {
            domContentLoaded: nav ? nav.domContentLoadedEventEnd - nav.startTime : 0,
            loadComplete: nav ? nav.loadEventEnd - nav.startTime : 0,
            fcp: fcp ? fcp.startTime : 0,
            domCount,
            bookmarkCards
          };
        })()`);
        coldTimes.push(perf);
        cdp.close();
      }

      // B. Warm start: 5 trials in the running browser
      const warmCdp = await connectCDP(CDP_PORT, t => t.url.includes(`${PORT}`));
      const warmTimes = [];
      for (let trial = 0; trial < 5; trial++) {
        await warmCdp.send('Page.reload', { ignoreCache: false });
        await new Promise(r => setTimeout(r, 800));
        const perf = await warmCdp.evaluate(`(() => {
          const nav = performance.getEntriesByType('navigation')[0];
          const fcp = performance.getEntriesByName('first-contentful-paint')[0];
          return {
            domContentLoaded: nav ? nav.domContentLoadedEventEnd - nav.startTime : 0,
            loadComplete: nav ? nav.loadEventEnd - nav.startTime : 0,
            fcp: fcp ? fcp.startTime : 0
          };
        })()`);
        warmTimes.push(perf);
      }

      // C. Cache Hit vs Cache Miss
      // Cache Miss: remove spacenav:pinyin-index then reload
      await warmCdp.evaluate(`localStorage.removeItem('spacenav:pinyin-index');`);
      await warmCdp.send('Page.reload', { ignoreCache: true });
      await new Promise(r => setTimeout(r, 1000));
      const missPerf = await warmCdp.evaluate(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        return {
          domContentLoaded: nav ? nav.domContentLoadedEventEnd - nav.startTime : 0,
          loadComplete: nav ? nav.loadEventEnd - nav.startTime : 0,
          fcp: fcp ? fcp.startTime : 0
        };
      })()`);

      // Cache Hit: now index is created, reload again
      await warmCdp.send('Page.reload', { ignoreCache: true });
      await new Promise(r => setTimeout(r, 1000));
      const hitPerf = await warmCdp.evaluate(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        return {
          domContentLoaded: nav ? nav.domContentLoadedEventEnd - nav.startTime : 0,
          loadComplete: nav ? nav.loadEventEnd - nav.startTime : 0,
          fcp: fcp ? fcp.startTime : 0
        };
      })()`);

      finalReport.startup[`dataset_${count}`] = {
        count,
        domCount: coldTimes[0].domCount,
        renderedBookmarks: coldTimes[0].bookmarkCards,
        cold: {
          domContentLoaded: coldTimes.map(t => t.domContentLoaded),
          loadComplete: coldTimes.map(t => t.loadComplete),
          fcp: coldTimes.map(t => t.fcp)
        },
        warm: {
          domContentLoaded: warmTimes.map(t => t.domContentLoaded),
          loadComplete: warmTimes.map(t => t.loadComplete),
          fcp: warmTimes.map(t => t.fcp)
        },
        cacheMiss: missPerf,
        cacheHit: hitPerf
      };

      console.log(`Dataset ${count}:`);
      console.log(`  - Cold DCL: ${coldTimes.map(t => t.domContentLoaded.toFixed(1)).join(', ')} ms`);
      console.log(`  - Warm DCL avg: ${(warmTimes.reduce((a, b) => a + b.domContentLoaded, 0) / warmTimes.length).toFixed(1)} ms`);
      console.log(`  - Cache Miss DCL: ${missPerf.domContentLoaded.toFixed(1)} ms, Hit: ${hitPerf.domContentLoaded.toFixed(1)} ms`);

      warmCdp.close();
    }

    // -------------------------------------------------------------
    // Part 2: Bookmark Rendering & View Switch Benchmarks (1000 dataset)
    // -------------------------------------------------------------
    console.log('\n--- 2. Measuring Bookmark Rendering, Layout & View Modes (1000 items) ---');
    const mainDataset = generateSyntheticDataset(1000);
    const renderCdp = await connectCDP(CDP_PORT, t => t.url.includes(`${PORT}`));
    await renderCdp.evaluate(`localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(mainDataset))});`);
    await renderCdp.send('Page.reload', { ignoreCache: true });
    await new Promise(r => setTimeout(r, 1200));

    // Measure view modes: Grid vs List (auto, 1, 2, 3, 4 cols) & densities
    const viewConfigs = [
      { name: 'grid_compact', view: 'grid', cols: 'auto', density: 'compact' },
      { name: 'grid_standard', view: 'grid', cols: 'auto', density: 'standard' },
      { name: 'list_auto', view: 'list', cols: 'auto', density: 'compact' },
      { name: 'list_1col', view: 'list', cols: 1, density: 'compact' },
      { name: 'list_2col', view: 'list', cols: 2, density: 'compact' },
      { name: 'list_3col', view: 'list', cols: 3, density: 'compact' },
      { name: 'list_4col', view: 'list', cols: 4, density: 'compact' },
    ];

    for (const cfg of viewConfigs) {
      const timing = await renderCdp.evaluate(`(() => {
        const t0 = performance.now();
        // Update global display via data update simulation in page
        const raw = localStorage.getItem('spaceNavData');
        const data = JSON.parse(raw);
        data.preferences.globalView = '${cfg.view}';
        data.preferences.globalListColumns = ${typeof cfg.cols === 'string' ? `'${cfg.cols}'` : cfg.cols};
        data.preferences.globalListDensity = '${cfg.density}';
        localStorage.setItem('spaceNavData', JSON.stringify(data));
        window.dispatchEvent(new StorageEvent('storage', { key: 'spaceNavData', newValue: JSON.stringify(data) }));
        const t1 = performance.now();
        return {
          durationMs: t1 - t0,
          domNodes: document.querySelectorAll('*').length
        };
      })()`);
      await new Promise(r => setTimeout(r, 300));
      finalReport.rendering[cfg.name] = timing;
      console.log(`View config [${cfg.name}]: update took ${timing.durationMs.toFixed(3)}ms (DOM nodes: ${timing.domNodes})`);
    }

    // Measure Folder and Space switching latency
    console.log('\n--- Measuring Space & Folder Switching Latency ---');
    const switchTimings = await renderCdp.evaluate(`(() => {
      const results = {};
      
      // 1. Folder switch
      const folderBtns = Array.from(document.querySelectorAll('.folder-pill, .folder-tab'));
      const t0Folder = performance.now();
      if (folderBtns[1]) folderBtns[1].click();
      results.folderSwitchMs = performance.now() - t0Folder;

      // 2. Space switch
      const spaceBtns = Array.from(document.querySelectorAll('.space-pill'));
      const t0Space = performance.now();
      if (spaceBtns[1]) spaceBtns[1].click();
      results.spaceSwitchMs = performance.now() - t0Space;

      return results;
    })()`);
    finalReport.rendering.switching = switchTimings;
    console.log(`Folder switch latency: ${switchTimings.folderSwitchMs.toFixed(3)}ms`);
    console.log(`Space switch latency: ${switchTimings.spaceSwitchMs.toFixed(3)}ms`);

    // -------------------------------------------------------------
    // Part 3: Glass Materials & Backdrop-Filter across Viewports
    // -------------------------------------------------------------
    console.log('\n--- 3. Measuring Glass Materials & Backdrop-Filter Performance ---');
    const viewports = [800, 1440, 1920, 2560];
    const glassCombinations = [
      { name: 'transparent', opacity: 0, blur: 0 },
      { name: 'light_glass', opacity: 20, blur: 6 },
      { name: 'medium_glass', opacity: 50, blur: 12 },
      { name: 'heavy_frosted', opacity: 75, blur: 24 },
    ];

    for (const vp of viewports) {
      await renderCdp.setViewport(vp, 900);
      finalReport.glassMaterials[`vp_${vp}`] = {};

      for (const glass of glassCombinations) {
        const cost = await renderCdp.evaluate(`(() => {
          const t0 = performance.now();
          const root = document.documentElement;
          root.style.setProperty('--panel-opacity', '${glass.opacity}%');
          root.style.setProperty('--panel-glass-blur', '${glass.blur}px');
          // Force layout / style recalc
          const h = document.querySelector('.main-panel')?.offsetHeight;
          const t1 = performance.now();
          return {
            timeMs: t1 - t0,
            height: h
          };
        })()`);
        finalReport.glassMaterials[`vp_${vp}`][glass.name] = cost;
      }
      console.log(`Viewport ${vp}px tested across all 4 glass material levels.`);
    }

    // -------------------------------------------------------------
    // Part 4: Storage I/O Profiling during Typical User Operations
    // -------------------------------------------------------------
    console.log('\n--- 4. Profiling Storage I/O Operations ---');
    const storageStats = await renderCdp.evaluate(`(() => {
      window.__storageAudit = { gets: 0, sets: 0, keys: [] };
      const origGet = localStorage.getItem.bind(localStorage);
      const origSet = localStorage.setItem.bind(localStorage);

      localStorage.getItem = function(key) {
        window.__storageAudit.gets++;
        return origGet(key);
      };

      localStorage.setItem = function(key, val) {
        window.__storageAudit.sets++;
        window.__storageAudit.keys.push(key);
        return origSet(key, val);
      };

      return 'Instrumented';
    })()`);

    // A. Perform search input
    await renderCdp.evaluate(`(() => {
      window.__storageAudit.gets = 0;
      window.__storageAudit.sets = 0;
      window.__storageAudit.keys = [];
      const input = document.querySelector('.search-row input');
      if (input) {
        input.value = 'bj';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await new Promise(r => setTimeout(r, 400));
    const searchIO = await renderCdp.evaluate(`window.__storageAudit`);

    // B. Open Settings Center (Read-only check: MUST have 0 writes!)
    await renderCdp.evaluate(`(() => {
      window.__storageAudit.gets = 0;
      window.__storageAudit.sets = 0;
      window.__storageAudit.keys = [];
      const btn = document.querySelector('.settings-tool-button');
      if (btn) btn.click();
    })()`);
    await new Promise(r => setTimeout(r, 400));
    const openSettingsIO = await renderCdp.evaluate(`window.__storageAudit`);

    // C. Close settings dialog
    await renderCdp.evaluate(`(() => {
      const dialog = document.querySelector('dialog.settings-dialog');
      if (dialog && dialog.close) dialog.close();
    })()`);

    finalReport.storageIO = {
      search: searchIO,
      openSettings: openSettingsIO
    };
    console.log('Search Storage IO: gets =', searchIO.gets, ', sets =', searchIO.sets);
    console.log('Open Settings Storage IO: gets =', openSettingsIO.gets, ', sets =', openSettingsIO.sets, '(MUST BE 0 sets!)');

    renderCdp.close();

    // -------------------------------------------------------------
    // Part 5: Multi-Tab Data Consistency & Synchronization
    // -------------------------------------------------------------
    console.log('\n--- 5. Measuring Multi-Tab Concurrency & Consistency ---');
    // Connect Tab 1 and Tab 2
    const tab1 = await connectCDP(CDP_PORT, t => t.url.includes(`${PORT}`));
    // Create new tab via Target.createTarget
    const targetResult = await tab1.send('Target.createTarget', { url: `http://127.0.0.1:${PORT}/index.html` });
    await new Promise(r => setTimeout(r, 600));
    const tab2 = await connectCDP(CDP_PORT, t => (t.id === targetResult.targetId || t.targetId === targetResult.targetId) && t.type === 'page');
    await new Promise(r => setTimeout(r, 1000));

    // Tab 1 modifies a bookmark name
    const concurrencyTest = await tab1.evaluate(`(() => {
      const raw = localStorage.getItem('spaceNavData');
      const data = JSON.parse(raw);
      data.bookmarks[0].name = '双标签页并发一致性测试书签';
      data.updatedAt = Date.now();
      localStorage.setItem('spaceNavData', JSON.stringify(data));
      window.dispatchEvent(new StorageEvent('storage', { key: 'spaceNavData', newValue: JSON.stringify(data) }));
      return 'Tab1 updated';
    })()`);

    // Wait and verify Tab 2 reflects the change
    await new Promise(r => setTimeout(r, 500));
    const tab2Result = await tab2.evaluate(`(() => {
      const raw = localStorage.getItem('spaceNavData');
      const data = JSON.parse(raw);
      const domName = document.querySelector('.bookmark-item .bookmark-name')?.textContent;
      return {
        storageName: data.bookmarks[0]?.name,
        domName
      };
    })()`);

    finalReport.concurrency = {
      concurrencyTest,
      tab2Result
    };
    console.log('Tab 2 observed storage name:', tab2Result.storageName);

    tab1.close();
    tab2.close();

    // -------------------------------------------------------------
    // Part 6: Wallpaper Resource Lifecycle & Memory Check
    // -------------------------------------------------------------
    console.log('\n--- 6. Measuring Wallpaper Resource Lifecycle & Memory ---');
    const wallCdp = await connectCDP(CDP_PORT, t => t.url.includes(`${PORT}`));
    const wallpaperMetrics = await wallCdp.evaluate(`(async () => {
      const mem = window.performance?.memory ? {
        totalJSHeapSize: window.performance.memory.totalJSHeapSize,
        usedJSHeapSize: window.performance.memory.usedJSHeapSize,
      } : { notSupported: true };

      const root = document.documentElement;
      const initialStyle = {
        wallpaper: root.dataset.wallpaper,
        fit: root.dataset.wallpaperFit,
        image: root.style.getPropertyValue('--wallpaper-image'),
        blur: root.style.getPropertyValue('--app-bg-blur'),
        brightness: root.style.getPropertyValue('--wallpaper-brightness'),
      };

      return { mem, initialStyle };
    })()`);
    finalReport.wallpaper = wallpaperMetrics;
    console.log('Wallpaper lifecycle check completed: Heap =', wallpaperMetrics.mem?.usedJSHeapSize ? (wallpaperMetrics.mem.usedJSHeapSize / 1024 / 1024).toFixed(2) + ' MB' : 'N/A');
    wallCdp.close();

  } finally {
    if (chromeProc) chromeProc.kill();
    server.close();
  }

  // Save report
  fs.writeFileSync(path.join(outDir, 'browser-benchmark-report.json'), JSON.stringify(finalReport, null, 2));
  console.log('\nSaved benchmark report to qa/s18/evidence/browser-benchmark-report.json');
  return finalReport;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runBrowserBenchmarkSuite().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
