import { defineConfig } from 'vite';

export default defineConfig({
  // Статична збірка для GitHub Pages: відносні шляхи (сайт живе в підкаталозі репозиторію)
  base: process.env.VITE_STATIC === '1' ? './' : '/',
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.KDT_API ?? 'http://127.0.0.1:8000', changeOrigin: true } },
  },
  // MapLibre 6 завантажує модульний воркер відносно свого файлу — не перепаковувати його.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  build: { chunkSizeWarningLimit: 3000 },
});
