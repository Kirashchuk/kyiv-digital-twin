import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// Версії для Service Worker: кеш застосунку скидається з кожною збіркою, кеш тайлів — лише з новим знімком будівель.
const tilesMeta = 'public/tiles/buildings/meta.json';
const tilesId = existsSync(tilesMeta)
  ? String(JSON.parse(readFileSync(tilesMeta, 'utf-8')).generated_at ?? 'none').replace(/\D/g, '')
  : 'none';

export default defineConfig({
  // Статична збірка для GitHub Pages: відносні шляхи (сайт живе в підкаталозі репозиторію)
  base: process.env.VITE_STATIC === '1' ? './' : '/',
  define: {
    __BUILD_ID__: JSON.stringify(Date.now().toString(36)),
    __TILES_ID__: JSON.stringify(tilesId),
  },
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.KDT_API ?? 'http://127.0.0.1:8000', changeOrigin: true } },
  },
  // MapLibre 6 завантажує модульний воркер відносно свого файлу — не перепаковувати його.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  build: { chunkSizeWarningLimit: 3000 },
});
