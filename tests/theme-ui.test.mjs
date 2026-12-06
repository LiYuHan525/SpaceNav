import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const bootstrap = await readFile(new URL('../public/theme-init.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const palette = selector => Object.fromEntries([...css.slice(css.indexOf(selector)).split('}')[0].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]]));
const defaults = palette(':root,');
const rgb = hex => hex.replace('#', '').match(/\w\w/g).map(v => parseInt(v, 16));
const luminance = color => color.map(c => { c /= 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }).reduce((v, c, i) => v + c * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);

test('early theme boot accepts only supported preferences and tolerates inaccessible storage', () => {
  assert.ok(html.indexOf('src="/theme-init.js"') < html.indexOf('<body>'));
  assert.ok(/<script src="\/theme-init\.js"><\/script>/.test(html), 'early bootstrap is an external CSP-compatible script');
  for (const stored of ['warm-gray', 'graphite-glass', 'ocean-glass', 'deep-indigo', 'invalid', null]) {
    const document = { documentElement: { dataset: {} } };
    vm.runInNewContext(bootstrap, { document, localStorage: { getItem: () => stored } });
    assert.equal(document.documentElement.dataset.theme, ['warm-gray', 'graphite-glass', 'ocean-glass', 'deep-indigo'].includes(stored) ? stored : 'ocean-glass');
  }
  const document = { documentElement: { dataset: {} } };
  vm.runInNewContext(bootstrap, { document, localStorage: { getItem() { throw new Error('blocked'); } } });
  assert.equal(document.documentElement.dataset.theme, 'ocean-glass');
});

test('primary, hint and status text meet AA on light and dark surfaces', () => {
  for (const theme of ['ocean-glass', 'graphite-glass', 'warm-gray', 'deep-indigo']) {
    const p = { ...defaults, ...palette(`[data-theme="${theme}"]`) };
    for (const text of ['--text-primary', '--text-secondary', '--text-muted', '--status-error', '--status-success']) {
      for (const surface of ['--app-bg', '--dialog-bg', '--dropdown-bg']) {
        assert.ok(contrast(rgb(p[text]), rgb(p[surface])) >= 4.5, `${theme} ${text} / ${surface}`);
      }
    }
  }
});

test('themes keep bookmark tag colors un-overridden', () => {
  assert.ok(!/\[data-theme="deep-indigo"\][^{]*\.tag/.test(css));
  assert.ok(!bootstrap.includes('forest-green'));
});
