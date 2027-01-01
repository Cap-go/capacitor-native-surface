import { defineConfig } from 'vite';

const pages = ['index', 'together', 'surface', 'shader', '3d', 'popup', 'charts', 'lottie'];

export default defineConfig({
  base: './',
  resolve: { dedupe: ['@capacitor/core', '@capgo/capacitor-native-surface'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: { input: pages.map((page) => `${page}.html`) },
  },
});
