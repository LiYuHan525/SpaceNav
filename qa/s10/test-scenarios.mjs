import { connectCDP } from '../s73/cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, 'screenshots');
mkdirSync(outDir, { recursive: true });

async function main() {
  const cdp = await connectCDP();
  console.log('Connected to CDP for S10 Scenarios & DPI testing');

  // Hard reload
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 600));

  const dpiScenarios = [
    { name: '4K_maximized_100pct', width: 3840, height: 2160, dpr: 1.0 },
    { name: '4K_maximized_125pct', width: 3072, height: 1728, dpr: 1.25 },
    { name: '4K_maximized_150pct', width: 2560, height: 1440, dpr: 1.5 },
    { name: '4K_half_screen_125pct', width: 1536, height: 1600, dpr: 1.25 },
    { name: '4K_quarter_window', width: 1280, height: 1000, dpr: 1.5 },
    { name: 'standard_1080p_100pct', width: 1920, height: 1080, dpr: 1.0 },
    { name: 'laptop_1440x900_100pct', width: 1440, height: 900, dpr: 1.0 },
    { name: 'narrow_800x600', width: 800, height: 600, dpr: 1.0 },
  ];

  console.log('\n--- 1. Testing High DPI & Window States ---');
  const dpiResults = [];
  for (const s of dpiScenarios) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: s.width,
      height: s.height,
      deviceScaleFactor: s.dpr,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 200));

    const data = await cdp.evaluate(`
      (() => {
        const app = document.querySelector('.app-shell');
        const top = document.querySelector('.top-area');
        const ws = document.querySelector('.workspace');
        const sb = document.querySelector('.sidebar');
        const sc = document.querySelector('.bookmark-scroll');
        const bm = document.querySelector('.bookmarks');
        const appR = app ? app.getBoundingClientRect() : null;
        const topR = top ? top.getBoundingClientRect() : null;
        const wsR = ws ? ws.getBoundingClientRect() : null;
        const sbR = sb ? sb.getBoundingClientRect() : null;
        const bmStyle = bm ? window.getComputedStyle(bm) : null;
        const gridCols = bmStyle ? bmStyle.gridTemplateColumns : '';
        const colCount = gridCols ? gridCols.split(' ').filter(Boolean).length : 0;
        const hasHScroll = document.documentElement.scrollWidth > window.innerWidth;

        return {
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          dpr: window.devicePixelRatio,
          hasHScroll,
          appWidth: appR?.width,
          topWidth: topR?.width,
          wsWidth: wsR?.width,
          sidebarWidth: sbR?.width,
          colCount,
          widthDiff: (topR && wsR) ? Math.abs(wsR.width - topR.width) : 0,
          leftDiff: (topR && wsR) ? Math.abs(wsR.left - topR.left) : 0
        };
      })()
    `);

    dpiResults.push({ scenario: s.name, ...data });
    await cdp.screenshot(path.join(outDir, `scenario_${s.name}.png`));
    console.log(`${s.name} (${s.width}x${s.height}@${s.dpr}x): ws=${data.wsWidth?.toFixed(1)}px, top=${data.topWidth?.toFixed(1)}px, diff=${data.widthDiff?.toFixed(1)}px, sb=${data.sidebarWidth?.toFixed(1)}px, cols=${data.colCount}, hScroll=${data.hasHScroll}`);
  }

  console.log('\n--- 2. Testing Themes with Responsive Layout ---');
  await cdp.setViewport(1920, 1080);
  const themes = ['ocean-glass', 'graphite-glass', 'warm-gray'];
  for (const t of themes) {
    await cdp.evaluate(`
      document.documentElement.dataset.theme = '${t}';
    `);
    await new Promise(r => setTimeout(r, 200));
    await cdp.screenshot(path.join(outDir, `theme_${t}_1920.png`));
    console.log(`Verified theme: ${t}`);
  }

  console.log('\n--- 3. Testing Search Dropdown at 1920px and 800px ---');
  for (const w of [1920, 800]) {
    await cdp.setViewport(w, 800);
    await cdp.evaluate(`
      (() => {
        const input = document.querySelector('.search-row input');
        if (input) {
          input.value = '成都';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('focus', { bubbles: true }));
        }
      })()
    `);
    await new Promise(r => setTimeout(r, 300));
    const dropdownMetrics = await cdp.evaluate(`
      (() => {
        const menu = document.querySelector('.search-dropdown-menu');
        if (!menu) return { exists: false };
        const r = menu.getBoundingClientRect();
        return {
          exists: true,
          left: r.left,
          width: r.width,
          right: r.right,
          fitsInWindow: r.left >= 0 && r.right <= window.innerWidth
        };
      })()
    `);
    await cdp.screenshot(path.join(outDir, `search_dropdown_${w}.png`));
    console.log(`Search dropdown at ${w}px:`, dropdownMetrics);

    // Clear search
    await cdp.evaluate(`
      (() => {
        const input = document.querySelector('.search-row input');
        if (input) {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()
    `);
    await new Promise(r => setTimeout(r, 100));
  }

  writeFileSync(path.join(__dirname, 'scenario_metrics.json'), JSON.stringify(dpiResults, null, 2));
  console.log('\nSaved scenario_metrics.json');
}

main().catch(console.error);
