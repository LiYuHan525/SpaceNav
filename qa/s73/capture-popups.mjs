import { connectCDP } from './cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const refinedDir = path.join(__dirname, 'refined');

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
  await cdp.setViewport(1440, 900);
  await new Promise(r => setTimeout(r, 400));

  // 1. Settings Drawer
  const settingsBtn = await getElementRect(cdp, '.settings-info summary');
  if (settingsBtn) {
    console.log('Clicking settings button at', settingsBtn.x, settingsBtn.y);
    await cdp.clickAt(settingsBtn.x, settingsBtn.y);
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(refinedDir, 'ocean-glass-settings-panel.png'));
    console.log('Captured settings panel');
    // Close settings
    await cdp.clickAt(settingsBtn.x, settingsBtn.y);
    await new Promise(r => setTimeout(r, 300));
  }

  // 2. Search Autocomplete
  const searchInput = await getElementRect(cdp, '.search-row input');
  if (searchInput) {
    console.log('Focusing search input at', searchInput.x, searchInput.y);
    await cdp.clickAt(searchInput.x, searchInput.y);
    await new Promise(r => setTimeout(r, 200));
    await cdp.typeText('云南');
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(refinedDir, 'ocean-glass-search-dropdown-active.png'));
    console.log('Captured search dropdown active');
    
    // Clear search
    await cdp.evaluate(`
      const input = document.querySelector('.search-row input');
      if (input) {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    `);
    await cdp.clickAt(100, 100); // click outside
    await new Promise(r => setTimeout(r, 300));
  }

  // 3. Bookmark Context Menu
  const bookmarkCard = await getElementRect(cdp, '.bookmark-card');
  if (bookmarkCard) {
    console.log('Right clicking bookmark card at', bookmarkCard.x, bookmarkCard.y);
    await cdp.rightClickAt(bookmarkCard.x, bookmarkCard.y);
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(refinedDir, 'ocean-glass-context-menu-active.png'));
    console.log('Captured context menu active');
    await cdp.clickAt(100, 100); // dismiss
    await new Promise(r => setTimeout(r, 300));
  }

  // 4. Add Bookmark Dialog
  const addBtn = await getElementRect(cdp, '.content-heading .add-bookmark');
  if (addBtn) {
    console.log('Clicking add bookmark at', addBtn.x, addBtn.y);
    await cdp.clickAt(addBtn.x, addBtn.y);
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(refinedDir, 'ocean-glass-dialog.png'));
    console.log('Captured bookmark dialog');
    const cancelBtn = await getElementRect(cdp, 'dialog .dialog-actions button:not(.primary)');
    if (cancelBtn) {
      await cdp.clickAt(cancelBtn.x, cancelBtn.y);
      await new Promise(r => setTimeout(r, 300));
    }
  }

  // 5. Display Settings Popover
  const displayBtn = await getElementRect(cdp, '.view-control button[aria-label="文件夹展示设置"]');
  if (displayBtn) {
    console.log('Clicking display settings at', displayBtn.x, displayBtn.y);
    await cdp.clickAt(displayBtn.x, displayBtn.y);
    await new Promise(r => setTimeout(r, 500));
    await cdp.screenshot(path.join(refinedDir, 'ocean-glass-display-popover.png'));
    console.log('Captured display popover');
    await cdp.clickAt(100, 100); // dismiss
    await new Promise(r => setTimeout(r, 300));
  }

  cdp.close();
  console.log('Done capturing popup screenshots');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
