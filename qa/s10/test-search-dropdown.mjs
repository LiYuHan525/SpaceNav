import { connectCDP } from '../s73/cdp-helper.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, 'screenshots');

async function main() {
  const cdp = await connectCDP();

  for (const w of [1920, 800]) {
    await cdp.setViewport(w, 800);
    await new Promise(r => setTimeout(r, 200));

    const metrics = await cdp.evaluate(`
      (() => {
        const input = document.querySelector('.search-row input');
        if (!input) return null;
        input.focus();
        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        nativeInputValueSetter.call(input, '成都');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);

    await new Promise(r => setTimeout(r, 400));

    const dropdown = await cdp.evaluate(`
      (() => {
        const menu = document.querySelector('.search-dropdown-menu');
        if (!menu) return { exists: false };
        const r = menu.getBoundingClientRect();
        return {
          exists: true,
          width: r.width,
          left: r.left,
          right: r.right,
          fitsViewport: r.left >= 0 && r.right <= window.innerWidth,
          itemsCount: menu.querySelectorAll('.search-dropdown-item').length
        };
      })()
    `);

    console.log(`Dropdown at ${w}px:`, dropdown);
    await cdp.screenshot(path.join(outDir, `search_dropdown_${w}.png`));

    // Clear
    await cdp.evaluate(`
      (() => {
        const input = document.querySelector('.search-row input');
        if (input) {
          const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          nativeInputValueSetter.call(input, '');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()
    `);
    await new Promise(r => setTimeout(r, 200));
  }
}

main().catch(console.error);
