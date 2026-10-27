import { connectCDP } from '../s73/cdp-helper.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function generateActiveFolderDataset(totalBookmarks) {
  const spaces = [
    { id: 'cmii', name: 'CMII', icon: 'work' },
    { id: 'personal', name: '个人 Space', icon: 'home' },
  ];

  const folders = [
    { id: 'f_active', spaceId: 'cmii', name: '全量书签' },
  ];

  const groups = [
    { id: 'g_main', spaceId: 'cmii', folderId: 'f_active', name: '核心系统', order: 0, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 1 },
  ];

  const bookmarks = [];
  for (let i = 0; i < totalBookmarks; i++) {
    bookmarks.push({
      id: `b_${totalBookmarks}_${i}`,
      spaceId: 'cmii',
      folderId: 'f_active',
      groupId: 'g_main',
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
      spaceId: 'cmii',
      selectedFolders: { cmii: 'f_active', personal: null },
      network: 'internal',
      theme: 'ocean-glass',
      globalView: 'grid',
      globalListColumns: 4,
      globalListDensity: 'normal',
      globalShowUrl: true,
      folderViews: { 'cmii:f_active': 'grid' },
      ungroupedCollapsed: {},
    },
  };
}

async function runRealKeystrokeBenchmark() {
  console.log('Connecting to Chrome CDP...');
  const cdp = await connectCDP();

  const backup = await cdp.evaluate(`(() => localStorage.getItem('spaceNavData'))()`);
  const results = {};

  try {
    for (const count of [100, 500, 1000]) {
      console.log(`\n========================================`);
      console.log(`Measuring REAL CDP Keystroke Latency with ${count} Bookmarks`);
      console.log(`========================================`);

      const dataset = generateActiveFolderDataset(count);
      await cdp.evaluate(`localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(dataset))});`);
      await cdp.send('Page.reload', { ignoreCache: true });

      // Wait until all cards are rendered
      while (true) {
        await sleep(50);
        const cardCount = await cdp.evaluate(`document.querySelectorAll('.bookmark-item').length`);
        if (cardCount === count) break;
      }
      await sleep(300);

      // Focus search input
      await cdp.evaluate(`
        (() => {
          const input = document.querySelector('.search-row input');
          input.focus();
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()
      `);
      await sleep(100);

      // Listen for Long Tasks during typing
      await cdp.evaluate(`
        (() => {
          window.__longTasks = [];
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              window.__longTasks.push({ duration: entry.duration, startTime: entry.startTime });
            }
          });
          observer.observe({ entryTypes: ['longtask'] });
        })()
      `);

      // Measure per-keystroke time for typing 'k8s 100'
      const testChars = ['k', '8', 's', ' ', '1', '0', '0'];
      const keystrokeTimes = [];

      for (const char of testChars) {
        const t0 = performance.now();
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: char });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp' });
        // Wait for next frame / layout
        await cdp.evaluate(`new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))`);
        const elapsed = performance.now() - t0;
        keystrokeTimes.push(+elapsed.toFixed(2));
      }

      const longTasks = await cdp.evaluate(`window.__longTasks || []`);
      const avgMs = +(keystrokeTimes.reduce((a, b) => a + b, 0) / keystrokeTimes.length).toFixed(2);
      const maxMs = +Math.max(...keystrokeTimes).toFixed(2);

      console.log(`Keystroke durations: [${keystrokeTimes.join(', ')}] ms`);
      console.log(`Avg Keystroke Latency: ${avgMs}ms, Max: ${maxMs}ms`);
      console.log(`Long Tasks (>50ms): ${longTasks.length}`, longTasks);

      results[count] = {
        bookmarkCount: count,
        keystrokeTimes,
        avgMs,
        maxMs,
        longTasksCount: longTasks.length,
        longTasks,
      };
    }
  } finally {
    console.log('\nRestoring user data...');
    await cdp.evaluate(`
      (() => {
        if (${JSON.stringify(backup)} !== null) {
          localStorage.setItem('spaceNavData', ${JSON.stringify(backup)});
        } else {
          localStorage.removeItem('spaceNavData');
        }
      })()
    `);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(400);
    console.log('Restoration complete.');
  }

  const outFile = path.join(__dirname, 'real-keystroke-results.json');
  writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nReal keystroke results saved to: ${outFile}`);

  cdp.close();
}

runRealKeystrokeBenchmark().catch(err => {
  console.error(err);
  process.exit(1);
});
