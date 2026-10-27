import { connectCDP } from './cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, 's732');
mkdirSync(outDir, { recursive: true });

async function getElementRect(cdp, selector) {
  return await cdp.evaluate(`
    (() => {
      const el = document.querySelector('${selector}');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height };
    })()
  `);
}

async function main() {
  const cdp = await connectCDP();
  console.log('Connected to CDP for S7.3.2 verification capture');

  // Hard reload to guarantee fresh css
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 600));

  await cdp.setViewport(1440, 900);
  await new Promise(r => setTimeout(r, 300));

  // 1. ocean-glass without wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
    const gridBtn = document.querySelector('.view-control button[aria-label="图标网格"]');
    if (gridBtn) gridBtn.click();
    const searchInput = document.querySelector('.search-row input');
    if (searchInput) { searchInput.value = ''; searchInput.dispatchEvent(new Event('input', { bubbles: true })); }
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(outDir, 'ocean-glass-nowallpaper.png'));
  console.log('1. Captured ocean-glass nowallpaper');

  // 2. ocean-glass with wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'true';
    document.documentElement.style.setProperty('--wallpaper-image', 'url("data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'1920\\' height=\\'1080\\'><defs><linearGradient id=\\'g\\' x1=\\'0%\\' y1=\\'0%\\' x2=\\'100%\\' y2=\\'100%\\'><stop offset=\\'0%\\' stop-color=\\'%23164e63\\'/><stop offset=\\'40%\\' stop-color=\\'%23082f49\\'/><stop offset=\\'100%\\' stop-color=\\'%23134e4a\\'/></linearGradient></defs><rect width=\\'100%\\' height=\\'100%\\' fill=\\'url(%23g)\\'/></svg>")');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(outDir, 'ocean-glass-wallpaper.png'));
  console.log('2. Captured ocean-glass wallpaper');

  // 3. graphite-glass without wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(outDir, 'graphite-glass-nowallpaper.png'));
  console.log('3. Captured graphite-glass nowallpaper');

  // 4. graphite-glass with wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.wallpaper = 'true';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(outDir, 'graphite-glass-wallpaper.png'));
  console.log('4. Captured graphite-glass wallpaper');

  // 5. ocean-glass search dropdown open
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 300));
  const searchBox = await getElementRect(cdp, '.search-row input');
  if (searchBox) {
    await cdp.clickAt(searchBox.x, searchBox.y);
    await new Promise(r => setTimeout(r, 100));
    await cdp.typeText('云南');
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(outDir, 'ocean-glass-search-panel.png'));
    console.log('5. Captured ocean-glass search panel');
  }

  // 6. ocean-glass settings panel (drawer)
  await cdp.evaluate(`
    const input = document.querySelector('.search-row input');
    if (input) {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `);
  await cdp.clickAt(100, 100);
  await new Promise(r => setTimeout(r, 200));
  const cogBox = await getElementRect(cdp, '.settings-info summary');
  if (cogBox) {
    await cdp.clickAt(cogBox.x, cogBox.y);
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(outDir, 'ocean-glass-settings-panel.png'));
    console.log('6. Captured ocean-glass settings panel');
    // close settings
    await cdp.clickAt(cogBox.x, cogBox.y);
    await new Promise(r => setTimeout(r, 300));
  }

  // 7. ocean-glass list view (4 columns)
  await cdp.evaluate(`
    const listBtn = document.querySelector('.view-control button[aria-label="列表视图"]');
    if (listBtn) listBtn.click();
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(outDir, 'ocean-glass-list-view.png'));
  console.log('7. Captured ocean-glass list view');

  // 8. ocean-glass right-click bookmark context menu
  const cardBox = await getElementRect(cdp, '.bookmark-card');
  if (cardBox) {
    await cdp.rightClickAt(cardBox.x, cardBox.y);
    await new Promise(r => setTimeout(r, 400));
    await cdp.screenshot(path.join(outDir, 'ocean-glass-context-menu.png'));
    console.log('8. Captured ocean-glass context menu');
    // Dismiss context menu
    await cdp.clickAt(10, 10);
    await new Promise(r => setTimeout(r, 300));
  }

  // 9. ocean-glass Add Bookmark Dialog
  const addBtnBox = await getElementRect(cdp, '.content-heading .add-bookmark');
  if (addBtnBox) {
    await cdp.clickAt(addBtnBox.x, addBtnBox.y);
    await new Promise(r => setTimeout(r, 400));
    await cdp.screenshot(path.join(outDir, 'ocean-glass-dialog.png'));
    console.log('9. Captured ocean-glass dialog');
    // Close dialog
    const cancelBtn = await getElementRect(cdp, 'dialog .dialog-actions button:not(.primary)');
    if (cancelBtn) {
      await cdp.clickAt(cancelBtn.x, cancelBtn.y);
      await new Promise(r => setTimeout(r, 300));
    }
  }

  // Reset to default grid view & ocean-glass
  await cdp.evaluate(`
    const gridBtn = document.querySelector('.view-control button[aria-label="图标网格"]');
    if (gridBtn) gridBtn.click();
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);

  cdp.close();
  console.log('All S7.3.2 verification captures complete');
}

main().catch(err => {
  console.error('Error during capture:', err);
  process.exit(1);
});
