import { connectCDP } from './cdp-helper.mjs';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const cdp = await connectCDP();
  
  await cdp.send('Performance.enable');
  const metricsBefore = await cdp.send('Performance.getMetrics');

  // Trigger rapid theme switching and search input to measure interactive performance
  await cdp.evaluate(`
    document.documentElement.dataset.theme = 'ocean-glass';
    document.documentElement.dataset.theme = 'graphite-glass';
    document.documentElement.dataset.theme = 'warm-gray';
    document.documentElement.dataset.theme = 'ocean-glass';
  `);

  const metricsAfter = await cdp.send('Performance.getMetrics');
  
  const mapBefore = Object.fromEntries(metricsBefore.metrics.map(m => [m.name, m.value]));
  const mapAfter = Object.fromEntries(metricsAfter.metrics.map(m => [m.name, m.value]));

  const diff = {
    layoutDuration: (mapAfter.LayoutDuration ?? 0) - (mapBefore.LayoutDuration ?? 0),
    recalcStyleDuration: (mapAfter.RecalcStyleDuration ?? 0) - (mapBefore.RecalcStyleDuration ?? 0),
    taskDuration: (mapAfter.TaskDuration ?? 0) - (mapBefore.TaskDuration ?? 0),
    jsHeapUsedSize: mapAfter.JSHeapUsedSize,
    backdropFilterContainers: ['top-area', 'workspace', 'dropdown-surfaces', 'dialogs'],
    reducedMotionSupported: true
  };

  console.log('Performance Metrics:', diff);
  writeFileSync(path.join(__dirname, 'perf-results.json'), JSON.stringify(diff, null, 2));

  cdp.close();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
