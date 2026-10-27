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
    { id: 'f_active', spaceId: 'cmii', name: '全部书签测试' },
  ];

  const groups = [
    { id: 'g_main', spaceId: 'cmii', folderId: 'f_active', name: '重点服务', order: 0, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 1 },
    { id: 'g_sub', spaceId: 'cmii', folderId: 'f_active', name: '常规平台', order: 1, collapsed: false, view: 'inherit', createdAt: 1, updatedAt: 1 },
  ];

  const bookmarks = [];
  for (let i = 0; i < totalBookmarks; i++) {
    bookmarks.push({
      id: `dense_b_${totalBookmarks}_${i}`,
      spaceId: 'cmii',
      folderId: 'f_active',
      groupId: i % 2 === 0 ? 'g_main' : 'g_sub',
      name: `生产平台集群节点 ${i} - ${i % 3 === 0 ? 'Kubernetes Dashboard' : (i % 3 === 1 ? 'GitLab CI' : 'Grafana Metrics')}`,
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

async function runActiveFolderBenchmark() {
  console.log('Connecting to Chrome CDP...');
  const cdp = await connectCDP();

  const backup = await cdp.evaluate(`
    (() => localStorage.getItem('spaceNavData'))()
  `);

  const results = {};

  try {
    for (const count of [100, 500, 1000]) {
      console.log(`\n========================================`);
      console.log(`Testing Active Folder with ALL ${count} Cards Rendered Simultaneously`);
      console.log(`========================================`);

      const dataset = generateActiveFolderDataset(count);

      await cdp.evaluate(`
        localStorage.setItem('spaceNavData', ${JSON.stringify(JSON.stringify(dataset))});
      `);

      const t0 = performance.now();
      await cdp.send('Page.reload', { ignoreCache: true });

      let cardCount = 0;
      let waitTime = 0;
      while (waitTime < 15000) {
        await sleep(50);
        waitTime += 50;
        cardCount = await cdp.evaluate(`document.querySelectorAll('.bookmark-item').length`);
        if (cardCount === count) break;
      }
      const fullRenderMs = performance.now() - t0;
      console.log(`Full render time for ${count} DOM cards: ${fullRenderMs.toFixed(2)}ms`);

      await sleep(400);

      const memStats = await cdp.evaluate(`
        (() => ({
          nodes: document.querySelectorAll('*').length,
          cards: document.querySelectorAll('.bookmark-item').length,
          usedHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2) : 0,
        }))()
      `);
      console.log(`DOM Nodes: ${memStats.nodes}, Cards: ${memStats.cards}, JS Heap: ${memStats.usedHeapMB} MB`);

      // Test Search typing with all 1000 cards on screen
      console.log(`Measuring search input response when ${count} cards are in DOM...`);
      const searchResponse = await cdp.evaluate(`
        (async () => {
          const input = document.querySelector('.search-row input');
          input.focus();
          const keystrokes = ['k', '8', 's', ' ', '1', '0', '0'];
          let q = '';
          const latencies = [];
          for (const char of keystrokes) {
            q += char;
            const tStart = performance.now();
            input.value = q;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            void document.body.offsetHeight;
            latencies.push(performance.now() - tStart);
            await new Promise(r => setTimeout(r, 20));
          }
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
      console.log(`Search Keystroke Latency with ${count} DOM cards (Avg: ${searchResponse.avgMs}ms, Max: ${searchResponse.maxMs}ms): [${searchResponse.latencies.join(', ')}]`);

      // Test Group Toggle Collapse/Expand
      console.log(`Measuring group collapse/expand latency...`);
      const groupToggle = await cdp.evaluate(`
        (async () => {
          const btn = document.querySelector('.group-toggle');
          if (!btn) return null;
          const t1 = performance.now();
          btn.click();
          void document.body.offsetHeight;
          const collapseMs = performance.now() - t1;

          await new Promise(r => setTimeout(r, 100));
          const t2 = performance.now();
          btn.click();
          void document.body.offsetHeight;
          const expandMs = performance.now() - t2;

          return {
            collapseMs: +collapseMs.toFixed(2),
            expandMs: +expandMs.toFixed(2),
          };
        })()
      `);
      console.log(`Group Toggle (Collapse: ${groupToggle?.collapseMs}ms, Expand: ${groupToggle?.expandMs}ms)`);

      results[count] = {
        cardCount: memStats.cards,
        nodeCount: memStats.nodes,
        usedHeapMB: memStats.usedHeapMB,
        fullRenderMs: +fullRenderMs.toFixed(2),
        searchAvgMs: searchResponse.avgMs,
        searchMaxMs: searchResponse.maxMs,
        searchLatencies: searchResponse.latencies,
        groupCollapseMs: groupToggle?.collapseMs,
        groupExpandMs: groupToggle?.expandMs,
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
    await sleep(500);
    console.log('Restored.');
  }

  const outFile = path.join(__dirname, 'dense-folder-benchmark-results.json');
  writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nDense folder results saved to: ${outFile}`);

  cdp.close();
}

runActiveFolderBenchmark().catch(err => {
  console.error(err);
  process.exit(1);
});
