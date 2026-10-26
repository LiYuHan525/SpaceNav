import { connectCDP } from './cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const refinedDir = path.join(__dirname, 'refined');

async function main() {
  const cdp = await connectCDP();
  console.log('Connected to CDP for refined capture');

  // Reload page to ensure newest bundle is active
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 600));

  // Set standard 1440x900 viewport
  await cdp.setViewport(1440, 900);
  await new Promise(r => setTimeout(r, 300));

  // 1. ocean-glass without wallpaper (1440x900)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-nowallpaper-1440.png'));
  console.log('Captured refined ocean-glass nowallpaper 1440');

  // 2. graphite-glass without wallpaper (1440x900)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'graphite-glass-nowallpaper-1440.png'));
  console.log('Captured refined graphite-glass nowallpaper 1440');

  // 3. warm-gray without wallpaper (1440x900)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'warm-gray';
    document.documentElement.dataset.wallpaper = 'false';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'warm-gray-nowallpaper-1440.png'));
  console.log('Captured refined warm-gray nowallpaper 1440');

  // 4. ocean-glass with default gradient wallpaper (1440x900)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'true';
    document.documentElement.style.setProperty('--wallpaper-image', 'url("data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'1920\\' height=\\'1080\\'><defs><linearGradient id=\\'g\\' x1=\\'0%\\' y1=\\'0%\\' x2=\\'100%\\' y2=\\'100%\\'><stop offset=\\'0%\\' stop-color=\\'%231a4a6e\\'/><stop offset=\\'50%\\' stop-color=\\'%230d2238\\'/><stop offset=\\'100%\\' stop-color=\\'%232d6a78\\'/></linearGradient></defs><rect width=\\'100%\\' height=\\'100%\\' fill=\\'url(%23g)\\'/></svg>")');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-wallpaper-1440.png'));
  console.log('Captured refined ocean-glass wallpaper 1440');

  // 5. graphite-glass with wallpaper (1440x900)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.wallpaper = 'true';
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'graphite-glass-wallpaper-1440.png'));
  console.log('Captured refined graphite-glass wallpaper 1440');

  // 6. ocean-glass list view (1440x900)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'false';
    const listBtn = document.querySelector('.view-control button[aria-label="列表视图"]');
    if (listBtn) listBtn.click();
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-list-view.png'));
  console.log('Captured refined ocean-glass list view');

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
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-search-dropdown.png'));
  console.log('Captured refined ocean-glass search dropdown');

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
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-settings.png'));
  console.log('Captured refined ocean-glass settings');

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
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-context-menu.png'));
  console.log('Captured refined ocean-glass context menu');

  // Reset to grid
  await cdp.evaluate(`
    const gridBtn = document.querySelector('.view-control button[aria-label="图标视图"]');
    if (gridBtn) gridBtn.click();
    document.body.click();
  `);

  // 10. Multi-resolution: 1920x1080
  await cdp.setViewport(1920, 1080);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-1920.png'));
  console.log('Captured refined ocean-glass 1920x1080');

  // 11. Multi-resolution: 3840x2160
  await cdp.setViewport(3840, 2160);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-3840.png'));
  console.log('Captured refined ocean-glass 3840x2160');

  // 12. Narrow window: 600x800
  await cdp.setViewport(600, 800);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-narrow-600.png'));
  console.log('Captured refined ocean-glass narrow 600');

  // Reset to 1440x900 for wallpaper extreme contrast tests
  await cdp.setViewport(1440, 900);
  await new Promise(r => setTimeout(r, 300));

  // 13. Bright wallpaper test (pure bright cream/white)
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.wallpaper = 'true';
    document.documentElement.style.setProperty('--wallpaper-image', 'radial-gradient(circle at 50% 50%, #ffffff 0%, #e6f0fa 100%)');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-bright-wallpaper.png'));
  console.log('Captured bright wallpaper test');

  // 14. Dark wallpaper test (pitch dark starry)
  await cdp.evaluate(`
    document.documentElement.style.setProperty('--wallpaper-image', 'linear-gradient(180deg, #050810 0%, #0a101e 100%)');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-dark-wallpaper.png'));
  console.log('Captured dark wallpaper test');

  // 15. High contrast wallpaper test (checkerboard / harsh split)
  await cdp.evaluate(`
    document.documentElement.style.setProperty('--wallpaper-image', 'linear-gradient(90deg, #ffffff 50%, #000000 50%)');
  `);
  await new Promise(r => setTimeout(r, 400));
  await cdp.screenshot(path.join(refinedDir, 'ocean-glass-high-contrast-wallpaper.png'));
  console.log('Captured high contrast wallpaper test');

  // Reset
  await cdp.evaluate(`
    document.documentElement.dataset.wallpaper = 'false';
  `);

  cdp.close();
  console.log('All refined screenshots captured successfully!');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
