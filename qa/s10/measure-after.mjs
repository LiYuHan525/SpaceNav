import { connectCDP } from '../s73/cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, 'screenshots');
mkdirSync(outDir, { recursive: true });

async function measureAtViewport(cdp, width, height, mode = 'list') {
  await cdp.setViewport(width, height);
  await new Promise(r => setTimeout(r, 200));

  // Set mode
  await cdp.evaluate(`
    (() => {
      const modeBtn = document.querySelector('.view-control button[aria-label="${mode === 'grid' ? '图标视图' : '列表视图'}"]');
      if (modeBtn && modeBtn.getAttribute('aria-pressed') !== 'true') {
        modeBtn.click();
      }
    })()
  `);
  await new Promise(r => setTimeout(r, 200));

  const metrics = await cdp.evaluate(`
    (() => {
      const appShell = document.querySelector('.app-shell');
      const topArea = document.querySelector('.top-area');
      const workspace = document.querySelector('.workspace');
      const sidebar = document.querySelector('.sidebar');
      const content = document.querySelector('.content');
      const scroll = document.querySelector('.bookmark-scroll');
      const bookmarks = document.querySelector('.bookmarks');
      const firstCard = document.querySelector('.bookmark-card');

      const appRect = appShell ? appShell.getBoundingClientRect() : null;
      const topRect = topArea ? topArea.getBoundingClientRect() : null;
      const wsRect = workspace ? workspace.getBoundingClientRect() : null;
      const sbRect = sidebar ? sidebar.getBoundingClientRect() : null;
      const ctRect = content ? content.getBoundingClientRect() : null;
      const scRect = scroll ? scroll.getBoundingClientRect() : null;
      const bmRect = bookmarks ? bookmarks.getBoundingClientRect() : null;
      const cardRect = firstCard ? firstCard.getBoundingClientRect() : null;

      const bmStyle = bookmarks ? window.getComputedStyle(bookmarks) : null;
      const gridCols = bmStyle ? bmStyle.gridTemplateColumns : '';
      const colCount = gridCols ? gridCols.split(' ').filter(Boolean).length : 0;

      const hasHScroll = document.documentElement.scrollWidth > window.innerWidth;

      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        dpr: window.devicePixelRatio,
        hasHScroll,
        scrollWidth: document.documentElement.scrollWidth,
        appShell: appRect ? { width: appRect.width, left: appRect.left, right: appRect.right } : null,
        topArea: topRect ? { width: topRect.width, left: topRect.left, right: topRect.right } : null,
        workspace: wsRect ? { width: wsRect.width, left: wsRect.left, right: wsRect.right } : null,
        sidebar: sbRect ? { width: sbRect.width } : null,
        content: ctRect ? { width: ctRect.width } : null,
        scroll: scRect ? { width: scRect.width } : null,
        bookmarks: bmRect ? { width: bmRect.width } : null,
        card: cardRect ? { width: cardRect.width, height: cardRect.height } : null,
        colCount,
        gridCols,
        topWsWidthDiff: (topRect && wsRect) ? Math.abs(wsRect.width - topRect.width) : 0,
        topWsLeftDiff: (topRect && wsRect) ? Math.abs(topRect.left - wsRect.left) : 0
      };
    })()
  `);

  return metrics;
}

async function main() {
  const cdp = await connectCDP();
  console.log('Connected to CDP for S10 after-measurement');

  // Hard reload to load fresh built css
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 600));

  const viewports = [2560, 1920, 1600, 1440, 1280, 1024, 800];
  const results = [];

  console.log('\n--- Measuring After S10 Optimization (List Mode) ---');
  for (const w of viewports) {
    const m = await measureAtViewport(cdp, w, 900, 'list');
    results.push({ ...m, mode: 'list' });
    const screenPath = path.join(outDir, `after_${w}_list.png`);
    await cdp.screenshot(screenPath);
    console.log(`Viewport ${w}px: app=${m.appShell?.width.toFixed(1)}px, top=${m.topArea?.width.toFixed(1)}px, ws=${m.workspace?.width.toFixed(1)}px, diff=${m.topWsWidthDiff.toFixed(1)}px, sb=${m.sidebar?.width.toFixed(1)}px, scroll=${m.scroll?.width.toFixed(1)}px, cardWidth=${m.card?.width.toFixed(1)}px, cols=${m.colCount}, hScroll=${m.hasHScroll}`);
  }

  console.log('\n--- Measuring After S10 Optimization (Grid Mode) ---');
  for (const w of [2560, 1920, 1440, 800]) {
    const m = await measureAtViewport(cdp, w, 900, 'grid');
    results.push({ ...m, mode: 'grid' });
    const screenPath = path.join(outDir, `after_${w}_grid.png`);
    await cdp.screenshot(screenPath);
    console.log(`Grid Viewport ${w}px: app=${m.appShell?.width.toFixed(1)}px, top=${m.topArea?.width.toFixed(1)}px, ws=${m.workspace?.width.toFixed(1)}px, cardWidth=${m.card?.width.toFixed(1)}px, cols=${m.colCount}, hScroll=${m.hasHScroll}`);
  }

  writeFileSync(path.join(__dirname, 'optimized_metrics.json'), JSON.stringify(results, null, 2));
  console.log('\nSaved optimized_metrics.json');
}

main().catch(console.error);
