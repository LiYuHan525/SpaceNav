// Runs before CSS/app startup; external script is compatible with Manifest V3 CSP.
(() => {
  let theme = 'ocean-glass';
  try {
    const cached = localStorage.getItem('spacenav_theme');
    if (['warm-gray', 'ocean-glass', 'graphite-glass', 'deep-indigo'].includes(cached)) theme = cached;
  } catch { /* Storage can be unavailable before navigation data loads. */ }
  document.documentElement.dataset.theme = theme;
})();
