import { defineConfig } from 'vite';

function formatBuildDate(): string {
  // Format as YY.MM.DD in UTC+8 (Asia/Shanghai) so local and CI builds match
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const yy = String(now.getUTCFullYear()).slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  return `${yy}.${mm}.${dd}`;
}

const appVersion =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.npm_package_version ?? '';

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __BUILD_DATE__: JSON.stringify(formatBuildDate()),
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        index: 'index.html',
        popup: 'popup.html',
        background: 'src/background.ts',
      },
      output: {
        entryFileNames: chunkInfo =>
          chunkInfo.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
      },
    },
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3002',
      '/assets/wallpapers': 'http://127.0.0.1:3002',
    },
  },
});
