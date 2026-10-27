import { connectCDP } from '../s73/cdp-helper.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
mkdirSync(__dirname, { recursive: true });

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function generateDataset(totalBookmarks) {
  const spaces = [
    { id: 'work', name: '工作 Space', icon: 'work' },
    { id: 'personal', name: '个人 Space', icon: 'home' },
  ];

  const folders = [
    { id: 'f_core', spaceId: 'work', name: '核心系统' },
    { id: 'f_sub', spaceId: 'work', name: '日常工具' },
    { id: 'f_personal', spaceId: 'personal', name: '生活娱乐' },
  ];

  const groups = [
    { id: 'g_main', spaceId: 'work', folderId: 'f_core', name: '主系统群', order: 0, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 1 },
    { id: 'g_backup', spaceId: 'work', folderId: 'f_core', name: '备用节点', order: 1, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 1 },
    { id: 'g_sub1', spaceId: 'work', folderId: 'f_sub', name: '微服务', order: 0, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 1 },
  ];

  const bookmarks = [];
  for (let i = 0; i < totalBookmarks; i++) {
    const isWork = i % 10 < 8; // 80% in work space
    const sId = isWork ? 'work' : 'personal';
    let fId = 'f_personal';
    let gId = null;

    if (isWork) {
      if (i % 3 === 0) {
        fId = 'f_core';
        gId = i % 2 === 0 ? 'g_main' : 'g_backup';
      } else {
        fId = 'f_sub';
        gId = i % 4 === 0 ? 'g_sub1' : null;
      }
    }

    bookmarks.push({
      id: `b_${totalBookmarks}_${i}`,
      spaceId: sId,
      folderId: fId,
      groupId: gId,
      name: `云原生服务节点 ${i} - ${i % 3 === 0 ? 'Kubernetes Dashboard' : (i % 3 === 1 ? 'GitLab CI' : 'Grafana Metrics')}`,
      icon: 'auto',
      color: ['blue', 'green', 'orange', 'purple'][i % 4],
      internalUrl: `http://192.168.${1 + (i % 250)}.${1 + (i % 200)}:8080/dashboard/node-${i}`,
      externalUrl: `https://cluster-${i % 20}.cloud.example.com/app/node-${i}`,
      order: i,
      updatedAt: 1730000000000 + i * 1000,
    });
  }

  return {
    version: 2,
    spaces,
    folders,
    groups,
    bookmarks,
    tombstones: [],
    preferences: {
      spaceId: 'work',
      selectedFolders: { work: 'f_core', personal: 'f_personal' },
      network: 'internal',
      theme: 'ocean-glass',
      globalView: 'grid',
      globalListColumns: 4,
      globalListDensity: 'normal',
      globalShowUrl: true,
      folderViews: { 'work:f_core': 'grid', 'work:f_sub': 'list' },
      ungroupedCollapsed: {},
    },
  };
}

async function runScalingBenchmark() {
  console.log('Connecting to Chrome CDP...');
  const cdp = await connectCDP();

  // 1. Back up existing localStorage
  console.log('Backing up existing user data from localStorage...');
  const backup = await cdp.evaluate(`
    (() => {
      return {
        data: localStorage.getItem('spaceNavData'),
        theme: localStorage.getItem('spacenav_theme'),
      };
    })()
  `);

  const results = {
    timestamp: new Date().toISOString(),
    runs: {},
  };

  try {
    for (const count of [100, 500, 1000]) {
      console.log(`\n========================================`);
      console.log(`Testing REAL DOM Rendering with ${count} Bookmarks`);
      console.log(`========================================`);

      const dataset = generateDataset(count);

      // Inject dataset into localStorage
      await cdp.evaluate(`
        (() => {
          localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(dataset))});
        })()
      `);

      // Reload page and measure full render cycle
      const navStart = performance.now();
      await cdp.send('Page.reload', { ignoreCache: true });

      // Wait until React renders the cards
      let renderedCards = 0;
      let waitTime = 0;
      while (waitTime < 10000) {
        await sleep(50);
        waitTime += 50;
        renderedCards = await cdp.evaluate(`document.querySelectorAll('.bookmark-item').length`);
        if (renderedCards > 0) break;
      }
      const initialRenderMs = performance.now() - navStart;
      console.log(`Initial render time: ${initialRenderMs.toFixed(2)}ms (rendered ${renderedCards} cards in active folder)`);

      // Allow settling
      await sleep(500);

      // Collect memory & DOM stats
      const stats = await cdp.evaluate(`
        (() => {
          return {
            totalNodes: document.querySelectorAll('*').length,
            cardCount: document.querySelectorAll('.bookmark-item').length,
            usedHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2) : null,
          };
        })()
      `);
      console.log(`DOM Nodes: ${stats.totalNodes}, Heap: ${stats.usedHeapMB} MB`);

      // Benchmark Search Typing Latency (5 keystrokes)
      console.log(`Measuring search typing latency with ${count} total bookmarks...`);
      const searchPerf = await cdp.evaluate(`
        (async () => {
          const input = document.querySelector('.search-row input');
          if (!input) return null;
          input.focus();

          const chars = ['k', '8', 's', ' ', '1'];
          let query = '';
          const latencies = [];

          for (const ch of chars) {
            query += ch;
            const t0 = performance.now();
            input.value = query;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            // Force synchronous layout to measure full react commit + browser layout
            void document.body.offsetHeight;
            const ms = performance.now() - t0;
            latencies.push(ms);
            await new Promise(r => setTimeout(r, 20));
          }

          // Clear search
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          void document.body.offsetHeight;

          return {
            latencies: latencies.map(n => +n.toFixed(2)),
            avgMs: +(latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2),
            maxMs: +Math.max(...latencies).toFixed(2),
          };
        })()
      `);
      console.log(`Search Keystroke Latency (Avg): ${searchPerf.avgMs}ms, (Max): ${searchPerf.maxMs}ms, individual: [${searchPerf.latencies.join(', ')}]`);

      // Benchmark Space Switching Latency
      console.log(`Measuring Space switching latency...`);
      const spaceSwitchPerf = await cdp.evaluate(`
        (async () => {
          const pills = Array.from(document.querySelectorAll('.space-pill'));
          if (pills.length < 2) return null;
          const target = pills[1]; // Switch to 'personal' space

          const t0 = performance.now();
          target.click();
          void document.body.offsetHeight;
          const switchMs = performance.now() - t0;

          // Switch back to work space
          await new Promise(r => setTimeout(r, 100));
          pills[0].click();
          void document.body.offsetHeight;

          return { switchMs: +switchMs.toFixed(2) };
        })()
      `);
      console.log(`Space switch latency: ${spaceSwitchPerf?.switchMs}ms`);

      // Benchmark Folder Switching Latency (Grid to List mode folder)
      console.log(`Measuring Folder switching latency...`);
      const folderSwitchPerf = await cdp.evaluate(`
        (async () => {
          const folders = Array.from(document.querySelectorAll('.folder-item'));
          if (folders.length < 2) return null;
          const subFolder = folders[1]; // Switch to f_sub (list view)

          const t0 = performance.now();
          subFolder.click();
          void document.body.offsetHeight;
          const switchMs = performance.now() - t0;

          // Switch back to f_core
          await new Promise(r => setTimeout(r, 100));
          folders[0].click();
          void document.body.offsetHeight;

          return { switchMs: +switchMs.toFixed(2) };
        })()
      `);
      console.log(`Folder switch latency: ${folderSwitchPerf?.switchMs}ms`);

      results.runs[count] = {
        totalBookmarks: count,
        renderedCards: stats.cardCount,
        totalDomNodes: stats.totalNodes,
        usedHeapMB: stats.usedHeapMB,
        initialRenderMs: +initialRenderMs.toFixed(2),
        searchAvgMs: searchPerf.avgMs,
        searchMaxMs: searchPerf.maxMs,
        searchLatencies: searchPerf.latencies,
        spaceSwitchMs: spaceSwitchPerf?.switchMs,
        folderSwitchMs: folderSwitchPerf?.switchMs,
      };
    }
  } finally {
    // Restore backup
    console.log('\nRestoring original user data in localStorage...');
    await cdp.evaluate(`
      (() => {
        if (${JSON.stringify(backup.data)} !== null) {
          localStorage.setItem('spaceNavData', ${JSON.stringify(backup.data)});
        } else {
          localStorage.removeItem('spaceNavData');
        }
      })()
    `);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    console.log('Restoration complete.');
  }

  const outFile = path.join(__dirname, 'scaling-benchmark-results.json');
  writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nScaling benchmark results saved to: ${outFile}`);

  cdp.close();
}

runScalingBenchmark().catch(err => {
  console.error('Scaling benchmark failed:', err);
  process.exit(1);
});
