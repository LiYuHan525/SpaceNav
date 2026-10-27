import { connectCDP } from '../s73/cdp-helper.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
mkdirSync(__dirname, { recursive: true });

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function collectPageMetrics(cdp) {
  await cdp.send('Performance.enable');
  const rawMetrics = await cdp.send('Performance.getMetrics');
  const metricMap = {};
  for (const m of rawMetrics.metrics) {
    metricMap[m.name] = m.value;
  }

  const timing = await cdp.evaluate(`
    (() => {
      const [nav] = performance.getEntriesByType('navigation');
      const paints = performance.getEntriesByType('paint');
      const fcp = paints.find(p => p.name === 'first-contentful-paint')?.startTime ?? 0;
      const fp = paints.find(p => p.name === 'first-paint')?.startTime ?? 0;
      const memory = performance.memory ? {
        usedJSHeapSize: performance.memory.usedJSHeapSize,
        totalJSHeapSize: performance.memory.totalJSHeapSize,
      } : null;
      return {
        domInteractive: nav ? nav.domInteractive : 0,
        domContentLoaded: nav ? nav.domContentLoadedEventEnd : 0,
        domComplete: nav ? nav.domComplete : 0,
        loadEventEnd: nav ? nav.loadEventEnd : 0,
        duration: nav ? nav.duration : 0,
        firstPaint: fp,
        fcp,
        memory,
        nodeCount: document.querySelectorAll('*').length,
      };
    })()
  `);

  return { metricMap, timing };
}

async function runBenchmark() {
  console.log('Connecting to Chrome CDP on port 9222...');
  const cdp = await connectCDP();
  console.log('Connected! Starting SpaceNav S8.1 Performance Baseline Measurements...\n');

  const results = {
    timestamp: new Date().toISOString(),
    environment: {
      url: 'http://127.0.0.1:4174/?focus=true',
      browser: await cdp.evaluate('navigator.userAgent'),
      devicePixelRatio: await cdp.evaluate('window.devicePixelRatio'),
    },
    baselineStartup: null,
    resolutions: {},
    themes: {},
    bookmarkScaling: {},
    searchLatency: {},
    wallpaperImpact: {},
    memoryLeaks: {},
    contentSignatureCost: {},
  };

  // ----------------------------------------------------
  // 1. Initial Page Startup & Rendering (Default State)
  // ----------------------------------------------------
  console.log('--- 1. Measuring Initial Startup & Load Timing ---');
  await cdp.setViewport(1920, 1080);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(1000);

  const startupMetrics = await collectPageMetrics(cdp);
  results.baselineStartup = {
    fcpMs: startupMetrics.timing.fcp,
    firstPaintMs: startupMetrics.timing.firstPaint,
    domInteractiveMs: startupMetrics.timing.domInteractive,
    domContentLoadedMs: startupMetrics.timing.domContentLoaded,
    domCompleteMs: startupMetrics.timing.domComplete,
    totalDurationMs: startupMetrics.timing.duration,
    jsHeapUsedMB: +(startupMetrics.metricMap.JSHeapUsedSize / (1024 * 1024)).toFixed(2),
    scriptDurationMs: +(startupMetrics.metricMap.ScriptDuration * 1000).toFixed(2),
    layoutDurationMs: +(startupMetrics.metricMap.LayoutDuration * 1000).toFixed(2),
    recalcStyleDurationMs: +(startupMetrics.metricMap.RecalcStyleDuration * 1000).toFixed(2),
    taskDurationMs: +(startupMetrics.metricMap.TaskDuration * 1000).toFixed(2),
    nodeCount: startupMetrics.timing.nodeCount,
  };
  console.log('Startup Metrics:', results.baselineStartup);

  // ----------------------------------------------------
  // 2. Viewport & Resolution Benchmarks (1440x900, 1920x1080, 4K)
  // ----------------------------------------------------
  console.log('\n--- 2. Measuring Resolution & Viewport Impact ---');
  const viewports = [
    { name: '1440x900@1x', w: 1440, h: 900, dpr: 1 },
    { name: '1920x1080@1x', w: 1920, h: 1080, dpr: 1 },
    { name: '3840x2160@1x_4K_Native', w: 3840, h: 2160, dpr: 1 },
    { name: '1920x1080@2x_4K_DPR2', w: 1920, h: 1080, dpr: 2 },
  ];

  for (const vp of viewports) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vp.w,
      height: vp.h,
      deviceScaleFactor: vp.dpr,
      mobile: false,
    });
    await sleep(300);

    // Force layout / reflow and measure time
    const tStart = performance.now();
    const renderStats = await cdp.evaluate(`
      (() => {
        const t0 = performance.now();
        // Force relayout
        document.body.style.display = 'none';
        void document.body.offsetHeight;
        document.body.style.display = '';
        void document.body.offsetHeight;
        const relayoutMs = performance.now() - t0;
        return { relayoutMs };
      })()
    `);
    const totalMs = performance.now() - tStart;

    results.resolutions[vp.name] = {
      relayoutMs: +renderStats.relayoutMs.toFixed(2),
      roundTripMs: +totalMs.toFixed(2),
    };
    console.log(`Resolution ${vp.name}:`, results.resolutions[vp.name]);
  }

  // Restore 1920x1080@1x
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // ----------------------------------------------------
  // 3. Themes & Liquid Glass Backdrop-Filter Impact
  // ----------------------------------------------------
  console.log('\n--- 3. Measuring Theme & Glass Filter Impact ---');
  const themes = ['warm-gray', 'ocean-glass', 'graphite-glass'];
  for (const th of themes) {
    const themeBench = await cdp.evaluate(`
      (async () => {
        document.documentElement.dataset.theme = '${th}';
        const t0 = performance.now();
        // Trigger style recalc and layout
        document.body.style.transform = 'translateZ(0)';
        void document.body.offsetHeight;
        document.body.style.transform = '';
        void document.body.offsetHeight;
        const recalcMs = performance.now() - t0;
        return { recalcMs };
      })()
    `);
    results.themes[th] = {
      styleRecalcMs: +themeBench.recalcMs.toFixed(2),
    };
    console.log(`Theme ${th}:`, results.themes[th]);
  }
  await cdp.evaluate(`document.documentElement.dataset.theme = 'ocean-glass';`);

  // ----------------------------------------------------
  // 4. Wallpaper & Blur Impact
  // ----------------------------------------------------
  console.log('\n--- 4. Measuring Wallpaper & Blur Impact ---');
  const wallpaperCases = [
    { name: 'none', enabled: false, blur: 0 },
    { name: '1080p_blur0', enabled: true, blur: 0 },
    { name: '1080p_blur12', enabled: true, blur: 12 },
    { name: '4K_blur12', enabled: true, blur: 12, is4k: true },
    { name: '4K_blur24', enabled: true, blur: 24, is4k: true },
  ];

  for (const wp of wallpaperCases) {
    const wpStats = await cdp.evaluate(`
      (() => {
        const root = document.documentElement;
        root.dataset.wallpaper = '${wp.enabled ? 'true' : 'false'}';
        root.style.setProperty('--app-bg-blur', '${wp.blur}px');
        if (${wp.enabled}) {
          root.style.setProperty('--wallpaper-image', 'url("data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'${wp.is4k ? '3840' : '1920'}\\' height=\\'${wp.is4k ? '2160' : '1080'}\\'><rect width=\\'100%\\' height=\\'100%\\' fill=\\'%23134e4a\\'/></svg>")');
        } else {
          root.style.removeProperty('--wallpaper-image');
        }
        const t0 = performance.now();
        void document.body.offsetHeight;
        return { timeMs: performance.now() - t0 };
      })()
    `);
    results.wallpaperImpact[wp.name] = {
      recalcMs: +wpStats.timeMs.toFixed(2),
    };
    console.log(`Wallpaper ${wp.name}:`, results.wallpaperImpact[wp.name]);
  }

  // ----------------------------------------------------
  // 5. Bookmark Volume Scaling (100, 500, 1000 Bookmarks)
  // ----------------------------------------------------
  console.log('\n--- 5. Measuring Bookmark Volume Scaling (100, 500, 1000) ---');
  // We can inject mock datasets via navigation state or measure pure rendering & filtering
  const scalingResults = await cdp.evaluate(`
    (async () => {
      // Benchmark searchBookmarks logic with 100, 500, 1000 bookmarks
      const generateBookmarks = (count) => {
        const list = [];
        for (let i = 0; i < count; i++) {
          list.push({
            id: 'mock_' + i,
            spaceId: 'work',
            folderId: i % 2 === 0 ? 'f_main' : 'f_secondary',
            groupId: i % 4 === 0 ? 'g1' : (i % 4 === 1 ? 'g2' : null),
            name: '应用平台 ' + i + ' Dashboard ' + (i % 5 === 0 ? 'GitHub' : 'GitLab'),
            icon: 'auto',
            color: 'blue',
            internalUrl: 'http://192.168.1.' + (i % 250) + ':8080/app',
            externalUrl: 'https://example' + i + '.com/app/login',
            order: i,
            updatedAt: Date.now(),
          });
        }
        return list;
      };

      const runFilter = (bmarks, query) => {
        const q = query.toLowerCase().trim();
        const t0 = performance.now();
        const results = bmarks.filter(b => {
          return b.name.toLowerCase().includes(q) ||
            (b.internalUrl && b.internalUrl.toLowerCase().includes(q)) ||
            (b.externalUrl && b.externalUrl.toLowerCase().includes(q));
        });
        const duration = performance.now() - t0;
        return { count: results.length, duration };
      };

      // Measure contentSignature generation cost
      const runContentSignature = (bmarks) => {
        const t0 = performance.now();
        const sig = bmarks.map(b => \`\${b.id}:\${b.name}:\${b.folderId}:\${b.groupId}:\${b.order}:\${b.internalUrl}:\${b.externalUrl}:\${b.updatedAt}\`).join(',');
        const duration = performance.now() - t0;
        return { length: sig.length, duration };
      };

      const out = {};
      for (const count of [100, 500, 1000]) {
        const list = generateBookmarks(count);
        // Run 20 search filter trials
        let filterTotal = 0;
        for (let t = 0; t < 20; t++) {
          filterTotal += runFilter(list, 'github').duration;
        }
        // Run 20 signature trials
        let sigTotal = 0;
        for (let t = 0; t < 20; t++) {
          sigTotal += runContentSignature(list).duration;
        }
        out[count] = {
          avgFilterMs: +(filterTotal / 20).toFixed(3),
          avgSignatureMs: +(sigTotal / 20).toFixed(3),
          rawSignatureLength: runContentSignature(list).length,
        };
      }
      return out;
    })()
  `);
  results.bookmarkScaling = scalingResults;
  console.log('Bookmark Scaling Benchmarks:', results.bookmarkScaling);

  // ----------------------------------------------------
  // 6. Search Input Keystroke Latency & App Re-render Cost
  // ----------------------------------------------------
  console.log('\n--- 6. Measuring Search Input Keystroke Latency ---');
  const searchInputLatency = await cdp.evaluate(`
    (async () => {
      const input = document.querySelector('.search-row input');
      if (!input) return null;

      const keys = ['g', 'i', 't', 'h', 'u', 'b', '.', 'c', 'o', 'm'];
      let text = '';
      const measurements = [];

      for (const char of keys) {
        text += char;
        const t0 = performance.now();
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        // Force synchronous paint/layout check
        void document.body.offsetHeight;
        const latency = performance.now() - t0;
        measurements.push(latency);
        await new Promise(r => setTimeout(r, 16));
      }

      // Clear input
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      const avg = measurements.reduce((a, b) => a + b, 0) / measurements.length;
      const max = Math.max(...measurements);
      const longTasks = measurements.filter(m => m > 50).length;

      return {
        keystrokes: measurements.map(m => +m.toFixed(2)),
        avgMs: +avg.toFixed(2),
        maxMs: +max.toFixed(2),
        longTaskCount: longTasks,
      };
    })()
  `);
  results.searchLatency = searchInputLatency;
  console.log('Search Latency:', results.searchLatency);

  // ----------------------------------------------------
  // 7. Memory & Event Listener Leak Check (Repetitive Actions)
  // ----------------------------------------------------
  console.log('\n--- 7. Measuring Memory & Listener Leak over 30 Cycles ---');
  const memoryCheck = await cdp.evaluate(`
    (async () => {
      const initialNodes = document.querySelectorAll('*').length;
      const initialHeap = performance.memory ? performance.memory.usedJSHeapSize : 0;

      const spaces = Array.from(document.querySelectorAll('.space-pill'));
      const folders = Array.from(document.querySelectorAll('.folder-item'));

      // Cycle through spaces and folders 30 times
      for (let i = 0; i < 30; i++) {
        if (spaces.length > 1) {
          const s = spaces[i % spaces.length];
          s.click();
        }
        if (folders.length > 1) {
          const f = folders[i % folders.length];
          f.click();
        }
        // Toggle theme
        document.documentElement.dataset.theme = i % 2 === 0 ? 'ocean-glass' : 'graphite-glass';
        await new Promise(r => setTimeout(r, 10));
      }

      // Return to original state
      if (spaces[0]) spaces[0].click();
      document.documentElement.dataset.theme = 'ocean-glass';
      await new Promise(r => setTimeout(r, 200));

      const finalNodes = document.querySelectorAll('*').length;
      const finalHeap = performance.memory ? performance.memory.usedJSHeapSize : 0;

      return {
        initialNodes,
        finalNodes,
        nodeDelta: finalNodes - initialNodes,
        initialHeapMB: +(initialHeap / (1024 * 1024)).toFixed(2),
        finalHeapMB: +(finalHeap / (1024 * 1024)).toFixed(2),
        heapDeltaMB: +((finalHeap - initialHeap) / (1024 * 1024)).toFixed(2),
      };
    })()
  `);
  results.memoryLeaks = memoryCheck;
  console.log('Memory & Resource Leak Check:', results.memoryLeaks);

  // Save raw baseline benchmark data to JSON
  const outFile = path.join(__dirname, 'baseline-metrics.json');
  writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nBaseline benchmark saved to: ${outFile}`);

  cdp.close();
}

runBenchmark().catch(err => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
