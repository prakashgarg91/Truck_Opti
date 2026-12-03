// Experiment only (not an app change): same app build, but manualChunks as a function
// that keeps React/react-dom/scheduler/zustand out of three-vendor and keeps the
// @babel helpers out of pdf-vendor. Output goes to E:/scratch/exp-dist, not the repo.
const FE = 'file:///E:/scratch/truckopti-perf/frontend/node_modules';
const { defineConfig } = await import(`${FE}/vite/dist/node/index.js`);
const react = (await import(`${FE}/@vitejs/plugin-react/dist/index.js`)).default;
const STUB = '\0pwa-stub';
const pwaStub = {
  name: 'pwa-stub',
  enforce: 'pre',
  resolveId(id) { if (id === 'virtual:pwa-register') return STUB; return null; },
  load(id) { if (id === STUB) return 'export function registerSW(){ return () => {} }'; return null; },
};
const manual = (id) => {
  if (!id.includes('node_modules')) return undefined;
  if (/node_modules\/(three|@react-three|its-fine|react-use-measure|@use-gesture|suspend-react|react-reconciler)\//.test(id)) return 'three-vendor';
  if (/node_modules\/(jspdf|html2canvas|fflate|pako|iobuffer|fast-png)\//.test(id)) return 'pdf-vendor';
  if (/node_modules\/(leaflet|react-leaflet)\//.test(id)) return 'map-vendor';
  if (/node_modules\/(xlsx-js-style|papaparse)\//.test(id)) return 'excel-vendor';
  if (/node_modules\/@electric-sql\/pglite\//.test(id)) return 'pglite-vendor';
  if (/node_modules\/(lucide-react|react-hot-toast)\//.test(id)) return 'ui-vendor';
  if (/node_modules\/@tanstack\//.test(id)) return 'query-vendor';
  return undefined;
};
export default defineConfig({
  root: 'E:/scratch/truckopti-perf/frontend',
  logLevel: 'silent',
  plugins: [react(), pwaStub],
  build: {
    outDir: 'E:/scratch/exp-dist',
    emptyOutDir: true,
    rollupOptions: { output: { manualChunks: manual } },
  },
});
