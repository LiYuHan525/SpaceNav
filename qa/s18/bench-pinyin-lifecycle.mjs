import { performance } from 'node:perf_hooks';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { generateSyntheticDataset } from './synthetic-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url)).replaceAll('\\', '/');
const root = path.resolve(__dirname, '../..').replaceAll('\\', '/');

const pure = await import(`file:///${root}/.test-build/pinyinIndex.js`);
const storage = await import(`file:///${root}/.test-build/storage.js`);
const model = await import(`file:///${root}/.test-build/model.js`);
const search = await import(`file:///${root}/.test-build/search.js`);

const libraryStart = performance.now();
const library = await import('pinyin-pro');
const libraryImportMs = performance.now() - libraryStart;

const compile = (file) => ts.transpileModule(readFileSync(`${root}/src/${file}`, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

const generatorJs = compile('pinyinGenerator.ts');
const cacheJs = compile('pinyinIndexStorage.ts');

const instantiate = (js, deps) => {
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', js)(
    name => (typeof deps[name] === 'function' ? deps[name]() : deps[name]),
    mod,
    mod.exports
  );
  return mod.exports;
};

const createHarness = () => {
  const counters = { imports: 0, conversions: 0, conversionMs: 0 };
  const generator = instantiate(generatorJs, {
    './pinyinIndex.js': pure,
    'pinyin-pro': () => {
      counters.imports++;
      return {
        pinyin: (...args) => {
          counters.conversions++;
          const t0 = performance.now();
          const val = library.pinyin(...args);
          counters.conversionMs += performance.now() - t0;
          return val;
        }
      };
    }
  });

  const cache = instantiate(cacheJs, {
    './pinyinIndex.js': pure,
    './pinyinGenerator.js': generator,
    './storage.js': storage
  });

  return { counters, cache };
};

const clone = val => (val === undefined ? undefined : JSON.parse(JSON.stringify(val)));
const storageStore = {};
const storageIO = { gets: 0, sets: 0 };

Object.defineProperty(globalThis, 'chrome', {
  configurable: true,
  value: {
    runtime: { id: 's18-audit-harness' },
    storage: {
      local: {
        get: async (keys) => {
          storageIO.gets++;
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) {
            if (k in storageStore) out[k] = clone(storageStore[k]);
          }
          return out;
        },
        set: async (items) => {
          storageIO.sets++;
          for (const [k, v] of Object.entries(items)) {
            storageStore[k] = clone(v);
          }
        }
      }
    }
  }
});

export async function runPinyinAudit() {
  console.log('=== [S18.0] Pinyin Index Persistence & Lifecycle Audit ===\n');
  const results = [];

  for (const count of [100, 500, 1000, 3000]) {
    const nav = generateSyntheticDataset(count);
    const bookmarks = nav.bookmarks;
    storageStore[storage.STORAGE_KEY] = clone(nav);
    delete storageStore['spacenav:pinyin-index'];

    // 1. Initial Cold Generation (Cache Miss)
    let harness = createHarness();
    let t0 = performance.now();
    await harness.cache.refreshPinyinIndex(bookmarks);
    const coldBuildMs = performance.now() - t0;
    const coldCounters = { ...harness.counters };

    const completeCache = clone(storageStore['spacenav:pinyin-index']);
    const cacheSizeBytes = Buffer.byteLength(JSON.stringify(completeCache));

    // 2. Normal Startup (Cache Hit)
    harness = createHarness();
    const ioBefore = { ...storageIO };
    t0 = performance.now();
    const index = await harness.cache.refreshPinyinIndex(bookmarks);
    const hitStartupMs = performance.now() - t0;
    const hitCounters = { ...harness.counters };
    const hitIO = { gets: storageIO.gets - ioBefore.gets, sets: storageIO.sets - ioBefore.sets };

    // 3. Search under cached index (50 queries of pinyin search)
    const queries = ['bj', 'cmii', 'k8s', 'emqx', 'jiankong', 'zhongguo', 'pt', 'grafana', 'gaojing'];
    const searchTimings = [];
    for (const q of queries) {
      t0 = performance.now();
      const res = search.searchBookmarks(bookmarks, {
        query: q,
        scope: 'space',
        spaceId: 'space-0',
        folderId: 'folder-space-0-0',
        index
      });
      searchTimings.push({ query: q, timeMs: performance.now() - t0, count: res.length });
    }
    const avgSearchMs = searchTimings.reduce((acc, c) => acc + c.timeMs, 0) / searchTimings.length;

    // 4. Bookmark URL edit (No name change -> 0 conversions)
    harness = createHarness();
    const editedUrlBookmarks = clone(bookmarks);
    editedUrlBookmarks[0].externalUrl = 'https://updated.example.com/new-path';
    t0 = performance.now();
    await harness.cache.refreshPinyinIndex(editedUrlBookmarks);
    const urlEditMs = performance.now() - t0;
    const urlEditCounters = { ...harness.counters };

    // 5. Bookmark Rename (1 name changed -> exactly 1 conversion)
    harness = createHarness();
    const renamedBookmarks = clone(bookmarks);
    renamedBookmarks[0].name = '全新调度中心重命名测试';
    t0 = performance.now();
    await harness.cache.refreshPinyinIndex(renamedBookmarks);
    const renameMs = performance.now() - t0;
    const renameCounters = { ...harness.counters };

    // 6. Bookmark Add (1 bookmark added -> exactly 1 conversion)
    harness = createHarness();
    const addedBookmarks = clone(renamedBookmarks);
    addedBookmarks.push({
      ...addedBookmarks[0],
      id: 'bm-newly-added-test',
      name: '新增业务监控探针节点'
    });
    t0 = performance.now();
    await harness.cache.refreshPinyinIndex(addedBookmarks);
    const addMs = performance.now() - t0;
    const addCounters = { ...harness.counters };

    // 7. Bookmark Delete (1 bookmark removed -> 0 conversions)
    harness = createHarness();
    const deletedBookmarks = addedBookmarks.filter(b => b.id !== 'bm-newly-added-test');
    t0 = performance.now();
    await harness.cache.refreshPinyinIndex(deletedBookmarks);
    const deleteMs = performance.now() - t0;
    const deleteCounters = { ...harness.counters };

    // 8. Corrupted Index Auto-Repair (1 corrupted entry -> exactly 1 conversion to repair)
    storageStore['spacenav:pinyin-index'] = clone(completeCache);
    const firstKey = pure.bookmarkSearchKey(bookmarks[0]);
    storageStore['spacenav:pinyin-index'].entries[firstKey].syllableOffsets = [-1]; // corrupt offset
    harness = createHarness();
    t0 = performance.now();
    await harness.cache.refreshPinyinIndex(bookmarks);
    const repairMs = performance.now() - t0;
    const repairCounters = { ...harness.counters };

    results.push({
      count,
      cacheSizeBytes,
      cold: { buildMs: coldBuildMs, ...coldCounters },
      hit: { startupMs: hitStartupMs, ...hitCounters, ...hitIO },
      search: { avgMs: avgSearchMs, queries: searchTimings },
      urlEdit: { timeMs: urlEditMs, ...urlEditCounters },
      rename: { timeMs: renameMs, ...renameCounters },
      add: { timeMs: addMs, ...addCounters },
      delete: { timeMs: deleteMs, ...deleteCounters },
      repair: { timeMs: repairMs, ...repairCounters }
    });

    console.log(`[Dataset ${count} bookmarks]`);
    console.log(`  - Cold build: ${coldBuildMs.toFixed(2)}ms (conversions: ${coldCounters.conversions}, imports: ${coldCounters.imports})`);
    console.log(`  - Cache hit startup: ${hitStartupMs.toFixed(2)}ms (conversions: ${hitCounters.conversions}, imports: ${hitCounters.imports}, storage gets: ${hitIO.gets})`);
    console.log(`  - Avg search time: ${avgSearchMs.toFixed(3)}ms`);
    console.log(`  - URL edit: ${urlEditMs.toFixed(2)}ms (conversions: ${urlEditCounters.conversions})`);
    console.log(`  - Rename 1 bookmark: ${renameMs.toFixed(2)}ms (conversions: ${renameCounters.conversions})`);
    console.log(`  - Add 1 bookmark: ${addMs.toFixed(2)}ms (conversions: ${addCounters.conversions})`);
    console.log(`  - Delete 1 bookmark: ${deleteMs.toFixed(2)}ms (conversions: ${deleteCounters.conversions})`);
    console.log(`  - Repair 1 corrupted entry: ${repairMs.toFixed(2)}ms (conversions: ${repairCounters.conversions})`);
    console.log(`  - Cache payload size: ${(cacheSizeBytes / 1024).toFixed(1)} KB\n`);
  }

  const out = {
    timestamp: new Date().toISOString(),
    libraryImportMs,
    results
  };

  writeFileSync(`${__dirname}/pinyin-audit-results.json`, JSON.stringify(out, null, 2));
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runPinyinAudit().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
