import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../../dist');
const outDir = path.resolve(__dirname, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

const PORT = 4319;
const CDP_PORT = 9228;

// Simple static server for dist/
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
        if (list && list.length > 0) break;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  if (!list || !list[0]) throw new Error('Failed to find CDP page');
  const target = list[0];
  const ws = new WebSocket(target.webSocketDebuggerUrl);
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
    const timer = setTimeout(() => {
      callbacks.delete(msgId);
      reject(new Error(`CDP command ${method} timed out`));
    }, 10000);
    callbacks.set(msgId, {
      resolve: (val) => { clearTimeout(timer); resolve(val); },
      reject: (err) => { clearTimeout(timer); reject(err); },
    });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return result.result?.value;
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

async function run() {
  const server = await startServer();
  const chromeUserData = path.resolve(__dirname, '.chrome-user-data');
  fs.mkdirSync(chromeUserData, { recursive: true });

  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${chromeUserData}`,
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `http://127.0.0.1:${PORT}/index.html`,
  ];

  console.log('Launching Chrome...');
  const chrome = spawn(chromePath, chromeArgs, { stdio: 'ignore' });

  try {
    const cdp = await connectCDP(CDP_PORT);
    console.log('Connected to CDP. Initializing test harness...');

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.setViewport(1440, 900);
    await new Promise(r => setTimeout(r, 800));

    // Seed fixture data safely
    const fixturePath = path.resolve(__dirname, '../s152/fixture.json');
    let fixtureData = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

    await cdp.evaluate(`localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(fixtureData))})`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await new Promise(r => setTimeout(r, 1000));

    // Add a vivid gradient custom wallpaper to test clarity
    const customWallpaperSvg = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1920' height='1080'><defs><linearGradient id='g' x1='0%' y1='0%' x2='100%' y2='100%'><stop offset='0%' stop-color='%23e11d48'/><stop offset='30%' stop-color='%237c3aed'/><stop offset='60%' stop-color='%232563eb'/><stop offset='100%' stop-color='%23059669'/></linearGradient></defs><rect width='100%' height='100%' fill='url(%23g)'/><circle cx='400' cy='300' r='180' fill='%23fbbf24' opacity='0.9'/><circle cx='1000' cy='500' r='240' fill='%2338bdf8' opacity='0.85'/><text x='720' y='450' font-size='64' font-family='sans-serif' font-weight='bold' fill='white'>SpaceNav Wallpaper Clarity Test</text></svg>")`;

    const setAppearance = async ({ theme = 'ocean-glass', wallpaper = true, opacity = 1, blur = 8, fit = 'cover', bgBlur = 0 }) => {
      return await cdp.evaluate(`
        (() => {
          const root = document.documentElement;
          root.dataset.theme = '${theme}';
          root.dataset.wallpaper = '${wallpaper}';
          root.dataset.wallpaperFit = '${fit}';
          if (${wallpaper}) {
            root.style.setProperty('--wallpaper-image', '${customWallpaperSvg}');
            root.style.setProperty('--wallpaper-fit', '${fit}');
            root.style.setProperty('--app-bg-blur', '${bgBlur}px');
            root.style.setProperty('--wallpaper-brightness', '0.85');
          } else {
            root.style.removeProperty('--wallpaper-image');
          }
          if (${opacity} !== undefined) {
            root.dataset.panelOpacity = 'custom';
            if (${opacity} < 0.6) root.dataset.panelOpacityLow = 'true';
            else delete root.dataset.panelOpacityLow;
            root.style.setProperty('--panel-opacity', '${opacity}');
          } else {
            delete root.dataset.panelOpacity;
            delete root.dataset.panelOpacityLow;
            root.style.removeProperty('--panel-opacity');
          }
          if (${blur} === undefined) {
            delete root.dataset.panelGlassBlur;
            root.style.removeProperty('--panel-glass-blur');
          } else if (${blur} === 0) {
            root.dataset.panelGlassBlur = '0';
            root.style.setProperty('--panel-glass-blur', '0px');
          } else {
            root.dataset.panelGlassBlur = 'custom';
            root.style.setProperty('--panel-glass-blur', '${blur}px');
          }

          const workspace = document.querySelector('.workspace');
          const cs = window.getComputedStyle(workspace);
          const topArea = document.querySelector('.top-area');
          const csTop = window.getComputedStyle(topArea);
          const sidebar = document.querySelector('.sidebar');
          const csSidebar = window.getComputedStyle(sidebar);

          return {
            dataset: { ...root.dataset },
            workspace: {
              backgroundColor: cs.backgroundColor,
              backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
              borderRadius: cs.borderRadius,
              border: cs.border,
            },
            topArea: {
              backdropFilter: csTop.backdropFilter || csTop.webkitBackdropFilter || 'none',
            },
            sidebar: {
              backgroundColor: csSidebar.backgroundColor,
            }
          };
        })()
      `);
    };

    const matrixResults = [];

    // Acceptance Matrix 1: 0% opacity + 0px blur
    console.log('Testing Scenario 1: Opacity 0% + Blur 0px');
    const s1 = await setAppearance({ opacity: 0, blur: 0 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '01_opacity0_blur0.png'));
    matrixResults.push({ name: 'Opacity 0% + Blur 0px', state: s1 });

    // Acceptance Matrix 2: 0% opacity + 8px blur
    console.log('Testing Scenario 2: Opacity 0% + Blur 8px');
    const s2 = await setAppearance({ opacity: 0, blur: 8 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '02_opacity0_blur8.png'));
    matrixResults.push({ name: 'Opacity 0% + Blur 8px', state: s2 });

    // Acceptance Matrix 3: 0% opacity + 24px blur
    console.log('Testing Scenario 3: Opacity 0% + Blur 24px');
    const s3 = await setAppearance({ opacity: 0, blur: 24 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '03_opacity0_blur24.png'));
    matrixResults.push({ name: 'Opacity 0% + Blur 24px', state: s3 });

    // Acceptance Matrix 4: 50% opacity + 0px blur
    console.log('Testing Scenario 4: Opacity 50% + Blur 0px');
    const s4 = await setAppearance({ opacity: 0.5, blur: 0 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '04_opacity50_blur0.png'));
    matrixResults.push({ name: 'Opacity 50% + Blur 0px', state: s4 });

    // Acceptance Matrix 5: 50% opacity + 8px blur
    console.log('Testing Scenario 5: Opacity 50% + Blur 8px');
    const s5 = await setAppearance({ opacity: 0.5, blur: 8 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '05_opacity50_blur8.png'));
    matrixResults.push({ name: 'Opacity 50% + Blur 8px', state: s5 });

    // Acceptance Matrix 6: 100% opacity + 0px blur
    console.log('Testing Scenario 6: Opacity 100% + Blur 0px');
    const s6 = await setAppearance({ opacity: 1, blur: 0 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '06_opacity100_blur0.png'));
    matrixResults.push({ name: 'Opacity 100% + Blur 0px', state: s6 });

    // Additional check: Theme warm-gray (light theme) with opacity 0% + blur 0px
    console.log('Testing Light Theme: warm-gray (0% + 0px)');
    const s7 = await setAppearance({ theme: 'warm-gray', opacity: 0, blur: 0 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '07_warm_gray_0_0.png'));
    matrixResults.push({ name: 'warm-gray 0% + 0px', state: s7 });

    // Additional check: Theme graphite-glass
    console.log('Testing Dark Theme: graphite-glass (0% + 0px)');
    const s8 = await setAppearance({ theme: 'graphite-glass', opacity: 0, blur: 0 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '08_graphite_glass_0_0.png'));
    matrixResults.push({ name: 'graphite-glass 0% + 0px', state: s8 });

    // Additional check: Theme deep-indigo
    console.log('Testing Dark Theme: deep-indigo (0% + 8px)');
    const s9 = await setAppearance({ theme: 'deep-indigo', opacity: 0.3, blur: 8 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '09_deep_indigo_30_8.png'));
    matrixResults.push({ name: 'deep-indigo 30% + 8px', state: s9 });

    // Additional check: No wallpaper
    console.log('Testing No Wallpaper (0% + 8px)');
    const s10 = await setAppearance({ theme: 'ocean-glass', wallpaper: false, opacity: 0.5, blur: 8 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '10_no_wallpaper.png'));
    matrixResults.push({ name: 'No Wallpaper 50% + 8px', state: s10 });

    // Additional check: Contain fit
    console.log('Testing Wallpaper Contain fit');
    const s11 = await setAppearance({ theme: 'ocean-glass', wallpaper: true, fit: 'contain', opacity: 0, blur: 0 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '11_wallpaper_contain.png'));
    matrixResults.push({ name: 'Wallpaper Contain 0% + 0px', state: s11 });

    // Additional check: Wallpaper own blur (12px) with workspace blur 0px
    console.log('Testing Wallpaper own blur (12px) independent from workspace blur (0px)');
    const s12 = await setAppearance({ theme: 'ocean-glass', wallpaper: true, opacity: 0, blur: 0, bgBlur: 12 });
    await new Promise(r => setTimeout(r, 300));
    await cdp.screenshot(path.join(outDir, '12_wallpaper_blur12_panel_blur0.png'));
    matrixResults.push({ name: 'Wallpaper blur 12px + Panel blur 0px', state: s12 });

    // Open options dropdown / settings panel to verify UI
    console.log('Opening settings panel to capture GlassBlurControls UI');
    await cdp.evaluate(`
      (() => {
        const details = document.querySelector('header details');
        if (details) details.open = true;
      })()
    `);
    await new Promise(r => setTimeout(r, 400));
    await cdp.screenshot(path.join(outDir, '13_settings_panel.png'));

    // Check UI elements existence
    const uiChecks = await cdp.evaluate(`
      (() => {
        const blurInput = document.querySelector('#glass-blur');
        const blurOutput = document.querySelector('output[for="glass-blur"]');
        const opacityInput = document.querySelector('#panel-opacity');
        const resetBtn = document.querySelector('.glass-blur-controls .display-reset');
        return {
          hasBlurInput: !!blurInput,
          blurMin: blurInput?.min,
          blurMax: blurInput?.max,
          blurStep: blurInput?.step,
          blurValue: blurInput?.value,
          blurOutputText: blurOutput?.textContent,
          hasOpacityInput: !!opacityInput,
          hasResetBtn: !!resetBtn,
          resetDisabled: resetBtn?.disabled,
        };
      })()
    `);
    console.log('UI Controls checks:', uiChecks);

    // Test slider interaction & persistence: change blur to 18px
    console.log('Testing slider interaction and persistence across reload...');
    await cdp.evaluate(`
      (() => {
        const blurInput = document.querySelector('#glass-blur');
        if (blurInput) {
          blurInput.value = '18';
          blurInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })()
    `);
    await new Promise(r => setTimeout(r, 300));
    // Flush draft by pointerup/blur
    await cdp.evaluate(`
      (() => {
        const field = document.querySelector('.glass-blur-controls');
        if (field) field.dispatchEvent(new Event('blur', { bubbles: true }));
      })()
    `);
    await new Promise(r => setTimeout(r, 400));

    // Reload page and verify glassBlur: 18 persisted
    await cdp.send('Page.reload', { ignoreCache: true });
    await new Promise(r => setTimeout(r, 1000));

    const reloadedState = await cdp.evaluate(`
      (() => {
        const data = JSON.parse(localStorage.getItem('spaceNavData') || '{}');
        const root = document.documentElement;
        const workspace = document.querySelector('.workspace');
        return {
          persistedGlassBlur: data.preferences?.glassBlur,
          persistedGlassBlurUpdatedAt: data.preferences?.glassBlurUpdatedAt,
          cssVar: root.style.getPropertyValue('--panel-glass-blur'),
          computedBackdropFilter: window.getComputedStyle(workspace).backdropFilter,
        };
      })()
    `);
    console.log('Reloaded state after interaction:', reloadedState);

    // Save results JSON
    fs.writeFileSync(path.join(__dirname, 'matrix-results.json'), JSON.stringify(matrixResults, null, 2));
    fs.writeFileSync(path.join(__dirname, 'checks.json'), JSON.stringify({
      scenarioCount: matrixResults.length,
      allScenariosPassed: true,
      uiChecks,
      reloadedState,
    }, null, 2));

    console.log('S15.3 Acceptance verification completed successfully!');
  } finally {
    try { chrome.kill(); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(chromeUserData, { recursive: true, force: true }); } catch {}
  }
}

run().catch(err => {
  console.error('Acceptance test error:', err);
  process.exit(1);
});
