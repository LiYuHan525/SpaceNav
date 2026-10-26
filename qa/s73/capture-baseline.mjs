import { connectCDP } from './cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baselineDir = path.join(__dirname, 'baseline');

async function main() {
  const cdp = await connectCDP();
  console.log('Connected to CDP');

  // Set standard 1440x900 viewport
  await cdp.setViewport(1440, 900);
  await new Promise(r => setTimeout(r, 300));

  // 1. ocean-glass without wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
    document.body.removeAttribute('data-wallpaper');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'ocean-glass-nowallpaper-1440.png'));
  console.log('Captured ocean-glass nowallpaper');

  // 2. graphite-glass without wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'graphite-glass-nowallpaper-1440.png'));
  console.log('Captured graphite-glass nowallpaper');

  // 3. warm-gray without wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'warm-gray';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'warm-gray-nowallpaper-1440.png'));
  console.log('Captured warm-gray nowallpaper');

  // 4. ocean-glass with wallpaper enabled
  // We can create a synthetic gradient / wallpaper if no image is loaded
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'true';
    document.documentElement.style.setProperty('--wallpaper-image', 'url("data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'1920\\' height=\\'1080\\'><defs><linearGradient id=\\'g\\' x1=\\'0%\\' y1=\\'0%\\' x2=\\'100%\\' y2=\\'100%\\'><stop offset=\\'0%\\' stop-color=\\'%231a4a6e\\'/><stop offset=\\'50%\\' stop-color=\\'%230d2238\\'/><stop offset=\\'100%\\' stop-color=\\'%232d6a78\\'/></linearGradient></defs><rect width=\\'100%\\' height=\\'100%\\' fill=\\'url(%23g)\\'/></svg>")');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'ocean-glass-wallpaper-1440.png'));
  console.log('Captured ocean-glass wallpaper');

  // 5. graphite-glass with wallpaper
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.wallpaper = 'true';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'graphite-glass-wallpaper-1440.png'));
  console.log('Captured graphite-glass wallpaper');

  // 6. ocean-glass list view
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
    const listBtn = document.querySelector('.view-control button[aria-label="列表视图"]');
    if (listBtn) listBtn.click();
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'ocean-glass-list-view.png'));
  console.log('Captured ocean-glass list view');

  // 7. ocean-glass search dropdown open
  await cdp.evaluate(`
    const input = document.querySelector('.search-row input');
    if (input) {
      input.focus();
      input.value = '云南';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'ocean-glass-search-dropdown.png'));
  console.log('Captured ocean-glass search dropdown');

  // 8. ocean-glass settings panel open
  await cdp.evaluate(`
    const input = document.querySelector('.search-row input');
    if (input) {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const summary = document.querySelector('.settings-info summary');
    if (summary) summary.click();
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'ocean-glass-settings.png'));
  console.log('Captured ocean-glass settings');

  // 9. ocean-glass context menu
  await cdp.evaluate(`
    const details = document.querySelector('.settings-info');
    if (details) details.removeAttribute('open');
    const card = document.querySelector('.bookmark-card');
    if (card) {
      const rect = card.getBoundingClientRect();
      card.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 50,
        clientY: rect.top + 20
      }));
    }
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(baselineDir, 'ocean-glass-context-menu.png'));
  console.log('Captured ocean-glass context menu');

  // Reset to grid
  await cdp.evaluate(`
    const gridBtn = document.querySelector('.view-control button[aria-label="图标视图"]');
    if (gridBtn) gridBtn.click();
  `);

  // Clean up
  await cdp.evaluate(`
    const details = document.querySelector('.settings-info');
    if (details) details.removeAttribute('open');
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);

  cdp.close();
  console.log('Done capturing baseline screenshots');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
