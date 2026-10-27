import { connectCDP } from '../s73/cdp-helper.mjs';

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function testTyping() {
  const cdp = await connectCDP();

  // Test native input dispatch via CDP Input.dispatchKeyEvent vs native value setter
  const res = await cdp.evaluate(`
    (() => {
      const input = document.querySelector('.search-row input');
      input.focus();
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      nativeSetter.call(input, 'github');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { val: input.value };
    })()
  `);
  await sleep(100);

  const dropdownCheck = await cdp.evaluate(`
    (() => {
      const dd = document.querySelector('.search-dropdown-menu');
      return {
        dropdownExists: !!dd,
        dropdownItems: dd ? dd.querySelectorAll('.search-dropdown-item').length : 0,
      };
    })()
  `);
  console.log('React dropdown check with native setter:', dropdownCheck);

  // Now test actual CDP keyboard typing
  await cdp.evaluate(`
    (() => {
      const input = document.querySelector('.search-row input');
      input.focus();
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await sleep(100);

  console.log('Testing typing with cdp.typeText...');
  const t0 = performance.now();
  await cdp.typeText('docker');
  await sleep(150);
  const typeDuration = performance.now() - t0;

  const realDropdownCheck = await cdp.evaluate(`
    (() => {
      const dd = document.querySelector('.search-dropdown-menu');
      return {
        dropdownExists: !!dd,
        dropdownItems: dd ? dd.querySelectorAll('.search-dropdown-item').length : 0,
        text: dd ? dd.textContent.slice(0, 100) : '',
      };
    })()
  `);
  console.log(`CDP typing duration: ${typeDuration.toFixed(2)}ms`, realDropdownCheck);

  // Clear
  await cdp.evaluate(`
    (() => {
      const clearBtn = document.querySelector('.clear-search');
      if (clearBtn) clearBtn.click();
    })()
  `);

  cdp.close();
}

testTyping().catch(console.error);
