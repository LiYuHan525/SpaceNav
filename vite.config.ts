import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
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
