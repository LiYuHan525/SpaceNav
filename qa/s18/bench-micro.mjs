import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSyntheticDataset } from './synthetic-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url)).replaceAll('\\', '/');
const root = path.resolve(__dirname, '../..').replaceAll('\\', '/');

const model = await import(`file:///${root}/.test-build/model.js`);
const storage = await import(`file:///${root}/.test-build/storage.js`);

export function runMicroBenchmarks() {
  console.log('=== [S18.0] Internal Micro-Benchmarks: Content Signature, Display Resolution & Transactions ===\n');

  const report = {};

  for (const count of [100, 500, 1000, 3000]) {
    const data = generateSyntheticDataset(count);
    const { spaces, folders, groups, bookmarks, preferences } = data;

    // 1. Benchmark contentSignature computation (from App.tsx lines 244-260)
    const sigRuns = 100;
    const t0Sig = performance.now();
    for (let i = 0; i < sigRuns; i++) {
      const sig = [
        spaces.map(s => `${s.id}:${s.name}:${s.icon}:${JSON.stringify(model.getDisplayOverrides(s))}:${s.displayUpdatedAt ?? 0}`).join(','),
        folders.map(f => `${f.id}:${f.spaceId}:${f.name}`).join(','),
        groups.map(g => `${g.id}:${g.name}:${g.order}:${g.collapsed}:${JSON.stringify(model.getDisplayOverrides(g))}:${g.updatedAt}`).join(','),
        bookmarks.map(b => `${b.id}:${b.name}:${b.folderId}:${b.groupId}:${b.tagId}:${b.order}:${b.internalUrl}:${b.externalUrl}:${b.updatedAt}`).join(','),
        (data.tags ?? []).map(t => `${t.id}:${t.spaceId}:${t.name}:${t.color}:${t.updatedAt}`).join(','),
        preferences.network,
        preferences.theme ?? 'ocean-glass',
        JSON.stringify([preferences.panelOpacity, preferences.panelOpacityUpdatedAt]),
        JSON.stringify([preferences.glassBlur, preferences.glassBlurUpdatedAt]),
        JSON.stringify([preferences.wallpaper, preferences.wallpaperPublished, preferences.wallpaperDestination]),
        preferences.globalView,
        JSON.stringify([preferences.globalListColumns, preferences.globalListDensity, preferences.globalShowUrl, preferences.displayUpdatedAt]),
        JSON.stringify(preferences.folderViews),
        JSON.stringify(preferences.ungroupedCollapsed),
        (data.tombstones ?? []).length,
      ].join('|');
    }
    const sigTotalMs = performance.now() - t0Sig;
    const sigAvgMs = sigTotalMs / sigRuns;

    // 2. Benchmark resolveDisplay computation across groups
    const t0Disp = performance.now();
    const dispRuns = 500;
    for (let i = 0; i < dispRuns; i++) {
      for (const g of groups.slice(0, 10)) {
        model.resolveDisplay(data, g.spaceId, g.folderId, g.id);
      }
    }
    const dispTotalMs = performance.now() - t0Disp;
    const dispAvgPerCallMs = dispTotalMs / (dispRuns * 10);

    // 3. Bookmark filtering & grouping overhead
    const t0Group = performance.now();
    const groupRuns = 200;
    for (let i = 0; i < groupRuns; i++) {
      const spaceBookmarks = bookmarks.filter(b => b.spaceId === 'space-0');
      const folderBookmarks = spaceBookmarks.filter(b => b.folderId === 'folder-space-0-0');
      const ungrouped = folderBookmarks.filter(b => !b.groupId);
      for (const g of groups.filter(g => g.folderId === 'folder-space-0-0')) {
        const items = folderBookmarks.filter(b => b.groupId === g.id);
      }
    }
    const groupTotalMs = performance.now() - t0Group;
    const groupAvgMs = groupTotalMs / groupRuns;

    report[`dataset_${count}`] = {
      count,
      contentSignatureAvgMs: sigAvgMs,
      resolveDisplayAvgMs: dispAvgPerCallMs,
      groupFilteringAvgMs: groupAvgMs
    };

    console.log(`[Dataset ${count}]`);
    console.log(`  - contentSignature avg: ${sigAvgMs.toFixed(3)} ms per evaluation`);
    console.log(`  - resolveDisplay avg: ${dispAvgPerCallMs.toFixed(4)} ms per call`);
    console.log(`  - Group filtering & partitioning: ${groupAvgMs.toFixed(3)} ms per render cycle\n`);
  }

  writeFileSync(`${__dirname}/evidence/micro-benchmark-report.json`, JSON.stringify(report, null, 2));
  return report;
}

runMicroBenchmarks();
